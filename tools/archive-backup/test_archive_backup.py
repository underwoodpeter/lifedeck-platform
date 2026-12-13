"""python3 -m unittest tools/archive-backup/test_archive_backup.py -- the extraction archive's backup:
only new bytes are uploaded, a log renamed by rotation keeps its history, a rewritten log starts a new
one, rotation never loses a line, and a restore matches every SHA-256 or fails. A stand-in for S3."""
import importlib.util, os, pathlib, tempfile, time, unittest

spec = importlib.util.spec_from_file_location("archive_backup", pathlib.Path(__file__).with_name("archive_backup.py"))
ab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ab)


class FakeS3:
    """Versioned, never deletes; put returns once the stored copy's SHA-256 matches."""
    def __init__(self):
        self.objects = {}

    def put(self, key, data):
        versions = self.objects.setdefault(key, [])
        versions.append(bytes(data))
        return str(len(versions)), ab.sha(data)

    def get(self, key, version=None):
        return self.objects[key][int(version) - 1 if version else -1]

    def versions(self, key):
        n = len(self.objects.get(key, []))
        return [(str(i), i == n) for i in range(n, 0, -1)]


class Archive(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = pathlib.Path(self.tmp.name)
        self.src = root / "logs"
        self.src.mkdir()
        ab.STATE = root / "state.json"
        self.cfg = {"source": str(self.src), "rotate": ["out.log"], "rotate_bytes": 100, "restart": None}
        self.s3, self.state = FakeS3(), {}

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, text, mode="a"):
        with open(self.src / name, mode) as f:
            f.write(text)

    def run_backup(self):
        uploaded, problems = ab.backup(self.cfg, self.state, self.s3, "mac")
        self.assertEqual(problems, [])
        return uploaded

    def manifest(self):
        self.s3.put("archive/mac/manifest.json", ab.json.dumps(ab.manifest(self.state, "mac")).encode())

    def test_only_new_complete_lines_are_uploaded(self):
        self.write("out.log", "one\ntwo\npart")
        self.assertEqual(self.run_backup(), 8, "the unfinished line waits")
        self.write("out.log", "ial\nthree\n")
        self.assertEqual(self.run_backup(), 14)
        self.assertEqual(self.run_backup(), 0, "nothing new, nothing sent")
        (g,) = self.state["logs"].values()
        self.assertEqual([(s["start"], s["end"]) for s in g["segments"]], [(0, 8), (8, 22)])

    def test_a_renamed_log_keeps_its_history_and_a_rewritten_one_starts_anew(self):
        self.write("agent.log", "a\nb\n")
        self.run_backup()
        os.rename(self.src / "agent.log", self.src / "agent.log.1")   # the agent's own rotation
        self.write("agent.log.1", "c\n")
        self.write("agent.log", "new\n")
        self.run_backup()
        self.assertEqual(len(self.state["logs"]), 2)
        old = next(g for g in self.state["logs"].values() if g["name"] == "agent.log.1")
        self.assertEqual([(s["start"], s["end"]) for s in old["segments"]], [(0, 4), (4, 6)], "continued, not re-sent")
        self.write("agent.log", "rewritten\n", "w")
        self.run_backup()
        self.assertEqual(len(self.state["logs"]), 3, "earlier bytes changed: kept, and a new log begun")

    def test_other_files_upload_whole_only_when_they_change(self):
        self.write("map.json", "{}")
        self.assertEqual(self.run_backup(), 2)
        self.assertEqual(self.run_backup(), 0)
        self.write("map.json", '{"a":1}', "w")
        self.run_backup()
        self.assertEqual(len(self.s3.objects["archive/mac/files/map.json"]), 2, "both versions kept")

    def test_rotation_waits_for_the_upload_then_renames_and_loses_nothing(self):
        self.cfg["restart"] = ["true"]
        self.write("out.log", "x" * 120 + "\n")
        self.assertEqual(ab.rotate(self.cfg, self.state, self.src), [], "not uploaded yet: not rotated")
        self.run_backup()
        done = ab.rotate(self.cfg, self.state, self.src)
        self.assertEqual(len(done), 1)
        rotated = self.src / done[0]
        self.assertTrue(rotated.exists() and not (self.src / "out.log").exists())
        # The agent keeps writing to the renamed file until it restarts: still backed up.
        self.write(rotated.name, "late line\n")
        self.write("out.log", "after restart\n")
        self.run_backup()
        g = next(g for g in self.state["logs"].values() if g["name"] == rotated.name)
        self.assertEqual(g["end"], rotated.stat().st_size)
        self.assertTrue(rotated.exists(), "rotated files are never deleted")

    def test_restore_rebuilds_every_file_and_refuses_any_mismatch(self):
        self.write("agent.log", "first\n")
        self.write("map.json", "{}")
        self.run_backup()
        self.write("agent.log", "second\n")
        self.run_backup()
        self.manifest()
        out = pathlib.Path(self.tmp.name) / "restored"
        _, written = ab.restore(self.s3, "mac", out)
        rebuilt = next(p for p in out.iterdir() if p.name.endswith("agent.log"))
        self.assertEqual(rebuilt.read_bytes(), (self.src / "agent.log").read_bytes())
        self.assertEqual(ab.sha(rebuilt.read_bytes()), ab.sha((self.src / "agent.log").read_bytes()))
        self.assertEqual((out / "map.json").read_text(), "{}")
        self.assertEqual(len(written), 2)
        # A corrupted segment is refused.
        seg = next(k for k in self.s3.objects if "/logs/" in k)
        self.s3.objects[seg][0] = b"tampered\n"
        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            ab.restore(self.s3, "mac", out)

    def test_a_log_not_written_for_a_day_goes_up_to_its_last_byte(self):
        self.write("old.log", "done\nno newline")
        past = time.time() - 2 * 86400
        os.utime(self.src / "old.log", (past, past))
        self.assertEqual(self.run_backup(), 15)


    def test_redaction_finds_every_copy_changes_nothing_in_a_dry_run_and_never_deletes(self):
        era = "era_01ABCDEFGHJKMNPQRSTVWXYZ01"
        self.write("agent.log", "keep this line\nSynthetic Person wrote to the agent\nanother kept line\n")
        self.write("map.json", '{"who": "synthetic person"}', "w")
        self.run_backup()
        self.write("map.json", '{"who": "someone else"}', "w")
        self.run_backup()
        ab.APP = pathlib.Path(self.tmp.name) / "app"
        with self.assertRaisesRegex(RuntimeError, "erasure id"):
            ab.redact(self.cfg, self.state, self.s3, "mac", "not-an-id", ["synthetic person"])
        before = {p.name: p.read_bytes() for p in self.src.iterdir()}
        plan = ab.redact(self.cfg | {"bucket": "b"}, self.state, self.s3, "mac", era, ["Synthetic Person"])
        self.assertEqual([h["file"] for h in plan["local"]], ["agent.log"])
        self.assertEqual(len(plan["purge"]), 2, "the log's segment and the old version of map.json; not the clean new one")
        self.assertEqual({p.name: p.read_bytes() for p in self.src.iterdir()}, before, "a dry run changes nothing")
        plan = ab.redact(self.cfg | {"bucket": "b"}, self.state, self.s3, "mac", era, ["Synthetic Person"], apply=True)
        text = (self.src / "agent.log").read_text()
        self.assertEqual(text, f"keep this line\n[erased {era}] wrote to the agent\nanother kept line\n", "only the span, every other line kept")
        self.assertTrue(all(len(v) >= 1 for v in self.s3.objects.values()), "nothing in the bucket was deleted here")
        self.assertTrue(all("delete-object" in c and "root only" in c for c in plan["commands"]))
        self.assertTrue((ab.APP / "redactions" / f"{era}.json").exists())
        # The next backup uploads the redacted log; the manifest no longer names the purged segments.
        self.run_backup()
        self.manifest()
        purged = {(p["key"], p["version"]) for p in plan["purge"]}
        for k in list(self.s3.objects):
            for i in range(len(self.s3.objects[k])):
                if (k, str(i + 1)) in purged:
                    self.s3.objects[k][i] = b"PURGED BY ROOT"
        out = pathlib.Path(self.tmp.name) / "restored"
        _, written = ab.restore(self.s3, "mac", out)
        restored = "".join(p.read_text() for p in out.iterdir())
        self.assertNotIn("synthetic person", restored.lower(), "after the root purge, no restored copy holds it")
        self.assertIn("keep this line", restored)


if __name__ == "__main__":
    unittest.main()
