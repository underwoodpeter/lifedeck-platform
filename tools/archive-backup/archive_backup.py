#!/usr/bin/env python3
"""Backs up the mail agent's extraction archive (its logs folder) to the LifeDeck archive bucket.

The archive is historical evidence: it is copied, verified and restorable, and nothing else. It is
never imported into LifeDeck, indexed, or given to a model.

  archive_backup.py backup         upload what changed, verify it, rotate if due (daily, launchd)
  archive_backup.py restore DIR    rebuild every file from the bucket into DIR, checking each SHA-256
  archive_backup.py verify         restore into a temporary folder and compare with the files here
  archive_backup.py redact ERASURE_ID TERMS_FILE [--apply]
                                   owner-authorized erasure: find every line holding a term, here and in
                                   every backed-up version; with --apply, redact the lines here and write
                                   the purge plan for the backups (a root break-glass step)

Logs (*.log, *.log.N) only ever grow, so they are uploaded as append-only segments: each run sends
the bytes added since the last run, up to the last complete line. A log is followed by its first
bytes, not its name, so one renamed by rotation (agent.log -> agent.log.1, or launchd_stdout.log ->
launchd_stdout.YYYYMMDD.log) keeps its history; a log whose earlier bytes changed starts a new one.
Every other file (the agent's maps and cursors) is uploaded whole when its SHA-256 changes. Every
upload carries its SHA-256, which S3 checks on arrival, and is read back (HeadObject with checksum)
before it counts. The bucket keeps every version and nothing here can delete one.

Rotation never loses a line: a log past rotate_bytes, fully uploaded, is renamed in place (the
agent keeps writing to the renamed file, which stays backed up), then the agent is restarted with
the configured command so it opens a new one. Rotated files stay on disk; nothing is deleted.

After each run the manifest (archive/<host>/manifest.json: every segment, its offsets and SHA-256,
and each log's SHA-256 up to its last segment) and a status (status/<host>.json) are uploaded; the
LifeDeck daily backup check flags a failed run or none in two days.
"""
import base64, datetime as dt, hashlib, json, os, pathlib, re, socket, subprocess, sys, tempfile

HOME = pathlib.Path.home()
APP = HOME / "Library/Application Support/archive-backup"
CONFIG = APP / "config.json"
STATE = APP / "state.json"
LOG = re.compile(r"\.log(\.\d+)?$")
HEAD = 4096


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def b64(hexdigest):
    return base64.b64encode(bytes.fromhex(hexdigest)).decode()


class S3:
    """The aws CLI, as the archive uploader's profile."""
    def __init__(self, cfg):
        self.bucket, self.profile = cfg["bucket"], cfg.get("profile")

    def run(self, *args):
        cmd = ["aws", *args] + (["--profile", self.profile] if self.profile else [])
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError(f"aws {args[1]}: {r.stderr.strip()[:300]}")
        return json.loads(r.stdout) if r.stdout.strip() else {}

    def put(self, key, data):
        """Uploads bytes with their SHA-256; returns the version id once S3 has the same checksum."""
        digest = sha(data)
        with tempfile.NamedTemporaryFile(delete=False) as f:
            f.write(data)
        try:
            r = self.run("s3api", "put-object", "--bucket", self.bucket, "--key", key, "--body", f.name,
                         "--checksum-algorithm", "SHA256", "--checksum-sha256", b64(digest), "--metadata", f"sha256={digest}")
        finally:
            os.unlink(f.name)
        head = self.run("s3api", "head-object", "--bucket", self.bucket, "--key", key, "--version-id", r["VersionId"], "--checksum-mode", "ENABLED")
        if head.get("ChecksumSHA256") != b64(digest) or head.get("ContentLength") != len(data):
            raise RuntimeError(f"{key}: the uploaded copy doesn't match (SHA-256 or size)")
        return r["VersionId"], digest

    def get(self, key, version=None):
        with tempfile.NamedTemporaryFile(delete=False) as f:
            path = f.name
        try:
            self.run("s3api", "get-object", "--bucket", self.bucket, "--key", key, *(["--version-id", version] if version else []), path)
            return pathlib.Path(path).read_bytes()
        finally:
            os.unlink(path)

    def versions(self, key):
        """Every version of one key, newest first: [(version_id, is_latest)]."""
        r = self.run("s3api", "list-object-versions", "--bucket", self.bucket, "--prefix", key)
        return [(v["VersionId"], v["IsLatest"]) for v in r.get("Versions", []) if v["Key"] == key]


def load(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=1))
    os.replace(tmp, path)


def match(gens, data):
    """The log these bytes continue: its first bytes and everything already uploaded are the same."""
    for gid, g in gens.items():
        if len(data) >= g["end"] and sha(data[:g["headLen"]]) == g["headSha"] and sha(data[:g["end"]]) == g["sha256"]:
            return gid
    return None


def plan_logs(files, gens, settled):
    """What to upload: [(gid, name, start, end)] per log, from {name: bytes}. A log still being
    written stops at its last complete line; a settled one (not written for a day) goes to its end."""
    out, claimed = [], set()
    for name, data in sorted(files.items(), key=lambda kv: -len(kv[1])):
        if not data:
            continue
        gid = match({k: v for k, v in gens.items() if k not in claimed}, data)
        start = gens[gid]["end"] if gid else 0
        end = len(data) if name in settled else data.rfind(b"\n", start) + 1
        if gid:
            claimed.add(gid)
        if end > start:
            out.append((gid, name, start, end))
    return out


def backup(cfg, state, s3, host):
    src = pathlib.Path(cfg["source"]).expanduser()
    gens, whole, problems = state.setdefault("logs", {}), state.setdefault("files", {}), []
    uploaded = 0
    paths = {p.name: p for p in sorted(src.iterdir()) if p.is_file() and not p.name.startswith(".")}
    logs = {n: p.read_bytes() for n, p in paths.items() if LOG.search(n)}
    day_ago = dt.datetime.now().timestamp() - 86400
    settled = {n for n in logs if paths[n].stat().st_mtime < day_ago}
    for gid, name, start, end in plan_logs(logs, gens, settled):
        data = logs[name]
        try:
            if gid is None:
                gid = f"{dt.date.today():%Y%m%d}-{sha(data[:min(len(data), HEAD)])[:12]}"
                gens[gid] = {"name": name, "headLen": 0, "headSha": sha(b""), "end": 0, "sha256": sha(b""), "segments": []}
            g = gens[gid]
            key = f"archive/{host}/logs/{gid}/{start:012d}-{end:012d}.log"
            version, digest = s3.put(key, data[start:end])
            g["segments"].append({"key": key, "version": version, "start": start, "end": end, "sha256": digest, "at": now()})
            g.update(name=name, end=end, sha256=sha(data[:end]), headLen=min(end, HEAD), headSha=sha(data[:min(end, HEAD)]))
            uploaded += end - start
            save(STATE, state)
        except Exception as err:
            problems.append(f"{name}: {err}")
    for name, p in paths.items():
        if LOG.search(name):
            continue
        try:
            data = p.read_bytes()
            if whole.get(name, {}).get("sha256") == sha(data):
                continue
            key = f"archive/{host}/files/{name}"
            version, digest = s3.put(key, data)
            whole[name] = {"key": key, "version": version, "sha256": digest, "size": len(data), "at": now()}
            uploaded += len(data)
            save(STATE, state)
        except Exception as err:
            problems.append(f"{name}: {err}")
    return uploaded, problems


def rotate(cfg, state, logs_dir):
    """Renames a fully uploaded log past rotate_bytes, then restarts the agent so it opens a new
    one. Until it does, it keeps writing to the renamed file, which stays backed up: nothing lost."""
    done = []
    limit = int(cfg.get("rotate_bytes") or 0)
    for name in cfg.get("rotate", []):
        p = logs_dir / name
        if not limit or not p.exists() or p.stat().st_size < limit:
            continue
        data = p.read_bytes()
        gid = match(state.get("logs", {}), data)
        if not gid or state["logs"][gid]["end"] < data.rfind(b"\n") + 1:
            continue  # not all uploaded yet: next run
        target = p.with_name(f"{p.stem}.{dt.date.today():%Y%m%d}{p.suffix}")
        if target.exists():
            continue
        os.rename(p, target)
        done.append(target.name)
        if cfg.get("restart"):
            r = subprocess.run(cfg["restart"], capture_output=True, text=True)
            if r.returncode:
                done.append(f"restart failed ({r.stderr.strip()[:120]}); the agent writes to {target.name} until it restarts")
    return done


def manifest(state, host):
    return {"host": host, "at": now(), "logs": state.get("logs", {}), "files": state.get("files", {})}


def restore(s3, host, out, manifest_version=None):
    """Rebuilds each log from its segments and each file from its version, checking every SHA-256.
    Returns {name: sha256} of what it wrote; raises on any mismatch."""
    m = json.loads(s3.get(f"archive/{host}/manifest.json", manifest_version))
    out.mkdir(parents=True, exist_ok=True)
    written = {}
    for gid, g in m["logs"].items():
        data = bytearray()
        for seg in sorted(g["segments"], key=lambda s: s["start"]):
            if seg["start"] != len(data):
                raise RuntimeError(f"{gid}: a gap before {seg['start']}")
            part = s3.get(seg["key"], seg["version"])
            if sha(part) != seg["sha256"]:
                raise RuntimeError(f"{seg['key']}: SHA-256 doesn't match")
            data += part
        if sha(bytes(data)) != g["sha256"]:
            raise RuntimeError(f"{gid}: the rebuilt log doesn't match its SHA-256")
        name = f"{gid}--{g['name']}"
        (out / name).write_bytes(data)
        written[name] = g["sha256"]
    for name, f in m["files"].items():
        data = s3.get(f["key"], f["version"])
        if sha(data) != f["sha256"]:
            raise RuntimeError(f"{name}: SHA-256 doesn't match")
        (out / name).write_bytes(data)
        written[name] = f["sha256"]
    return m, written


def verify(cfg, s3, host):
    """Restores into a temporary folder; each log must equal the start of a file here, each file
    its latest backed-up version. Prints what it checked."""
    src = pathlib.Path(cfg["source"]).expanduser()
    with tempfile.TemporaryDirectory() as tmp:
        m, written = restore(s3, host, pathlib.Path(tmp))
        local = {p.name: p.read_bytes() for p in src.iterdir() if p.is_file()}
        checked = []
        for gid, g in m["logs"].items():
            here = [n for n, d in local.items() if len(d) >= g["end"] and sha(d[:g["end"]]) == g["sha256"]]
            checked.append((f"{g['name']} ({gid})", g["end"], g["sha256"][:16], here[0] if here else "not on this Mac (rotated away or restored elsewhere)"))
        for name, f in m["files"].items():
            same = name in local and sha(local[name]) == f["sha256"]
            checked.append((name, f["size"], f["sha256"][:16], name if same else "changed here since"))
    for row in checked:
        print("  %-58s %10d  %s  = %s" % row)
    print(f"restored and verified {len(written)} files")


# ── Owner-authorized erasure (redaction) ───────────────────────────────────
# Removing information from the archive is an exception to "nothing here
# deletes": only for an erasure the owner authorized in LifeDeck (its id),
# and only the lines that hold the named terms. The original emails aren't
# here (this is the agent's extraction log), and nothing expires.
# A dry run (the default) changes nothing. --apply rewrites the matching
# spans in the files here as "[erased <id>]" (every other line kept as it
# is), drops the backed-up generations that held them from the manifest, so
# the next backup uploads the redacted files, and writes the purge plan:
# every object version in the bucket that holds a term. The uploader can't
# delete; the account root runs the plan (RUNBOOK -> Mail agent extraction
# archive -> Erasure).
def hits_in(data, terms):
    low = data.decode("utf-8", "replace").lower()
    return [n + 1 for n, line in enumerate(low.split("\n")) if any(t in line for t in terms)]


def redact(cfg, state, s3, host, erasure_id, terms, apply=False):
    if not re.fullmatch(r"era_[0-9A-Z]{26}", erasure_id or ""):
        raise RuntimeError("an erasure id (era_...) from LifeDeck is required: erasure is your decision there first")
    terms = [t.strip().lower() for t in terms if len(t.strip()) >= 4]
    if not terms:
        raise RuntimeError("no terms of at least 4 characters")
    src = pathlib.Path(cfg["source"]).expanduser()
    local = []
    for p in sorted(src.iterdir()):
        if p.is_file():
            lines = hits_in(p.read_bytes(), terms)
            if lines:
                local.append({"file": p.name, "lines": lines})
    purge, generations = [], []
    for gid, g in state.get("logs", {}).items():
        for seg in g["segments"]:
            if hits_in(s3.get(seg["key"], seg["version"]), terms):
                purge.append({"key": seg["key"], "version": seg["version"]})
                generations.append(gid)
    for name, f in state.get("files", {}).items():
        for version, _ in s3.versions(f["key"]):
            if hits_in(s3.get(f["key"], version), terms):
                purge.append({"key": f["key"], "version": version})
    plan = {"erasure": erasure_id, "at": now(), "host": host, "terms": len(terms), "local": local, "purge": purge,
            "generations": sorted(set(generations)), "applied": False,
            "commands": [f"aws s3api delete-object --bucket {cfg['bucket']} --key {p['key']} --version-id {p['version']}  # root only" for p in purge]}
    if apply:
        tag = f"[erased {erasure_id}]".encode()
        for hit in local:
            p = src / hit["file"]
            data = p.read_bytes()
            for t in terms:
                data = re.sub(re.escape(t).encode(), tag, data, flags=re.IGNORECASE)
            p.write_bytes(data)
        for gid in plan["generations"]:
            state.get("logs", {}).pop(gid, None)
        for name, f in list(state.get("files", {}).items()):
            if any(p["key"] == f["key"] for p in purge):
                state["files"].pop(name)      # uploaded again, redacted, on the next run
        plan["applied"] = True
        out = APP / "redactions"
        out.mkdir(parents=True, exist_ok=True)
        (out / f"{erasure_id}.json").write_text(json.dumps(plan, indent=1))
    return plan


def main():
    cfg = load(CONFIG, None)
    if not cfg:
        sys.exit(f"no config: copy config.example.json to {CONFIG}")
    host = cfg.get("host") or socket.gethostname().split(".")[0].lower()
    s3 = S3(cfg)
    cmd = sys.argv[1] if len(sys.argv) > 1 else "backup"
    if cmd == "restore":
        _, written = restore(s3, host, pathlib.Path(sys.argv[2]).expanduser())
        print(f"restored {len(written)} files, each SHA-256 verified, into {sys.argv[2]}")
        return
    if cmd == "verify":
        verify(cfg, s3, host)
        return
    if cmd == "redact":
        state = load(STATE, {})
        terms = pathlib.Path(sys.argv[3]).expanduser().read_text().splitlines()
        plan = redact(cfg, state, s3, host, sys.argv[2], terms, apply="--apply" in sys.argv)
        if plan["applied"]:
            save(STATE, state)
        print(json.dumps({k: v for k, v in plan.items() if k != "commands"}, indent=1))
        print(f"{len(plan['purge'])} backed-up version(s) to purge (root): {APP / 'redactions'}" if plan["applied"] else "dry run: nothing changed")
        return
    state = load(STATE, None)
    if state is None:  # a new or replacement Mac: carry on from the archive's own manifest
        try:
            m = json.loads(s3.get(f"archive/{host}/manifest.json"))
            state = {"logs": m["logs"], "files": m["files"]}
        except RuntimeError:
            state = {}
    status = {"host": host, "at": now(), "ok": False, "lastOkAt": state.get("lastOkAt")}
    try:
        uploaded, problems = backup(cfg, state, s3, host)
        rotated = rotate(cfg, state, pathlib.Path(cfg["source"]).expanduser()) if not problems else []
        s3.put(f"archive/{host}/manifest.json", json.dumps(manifest(state, host), indent=1).encode())
        status.update(ok=not problems, problems=problems, uploaded=uploaded, rotated=rotated,
                      generations=len(state.get("logs", {})), files=len(state.get("files", {})),
                      bytes=sum(g["end"] for g in state.get("logs", {}).values()) + sum(f["size"] for f in state.get("files", {}).values()))
        if status["ok"]:
            state["lastOkAt"] = status["lastOkAt"] = status["at"]
        save(STATE, state)
    except Exception as err:
        status["problems"] = [str(err)]
    try:
        s3.put(f"status/{host}.json", json.dumps(status, indent=1).encode())
    except Exception as err:
        status.setdefault("problems", []).append(f"status not uploaded: {err}")
    print(json.dumps(status))
    sys.exit(0 if status["ok"] else 1)


if __name__ == "__main__":
    main()
