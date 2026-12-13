#!/usr/bin/env python3
# LifeDeck recovery-key check, for the device that holds the key (an iPhone
# in a-Shell, or a Mac). Standard library only; your private key is opened
# only by `openssl`, on this device, with your passphrase. Nothing is sent
# anywhere and nothing secret is printed.
#
#   python3 lifedeck_verify.py pubkey PUBLIC.pem
#       the public key to paste into LifeDeck, and its key id
#   pbpaste > check.json
#   python3 lifedeck_verify.py prepare check.json        (writes check-epk.pem)
#   openssl pkeyutl -derive -inkey PRIVATE.pem -peerkey check-epk.pem -out check-shared.bin
#   python3 lifedeck_verify.py answer check.json check-shared.bin
#       the answer to paste into LifeDeck; deletes check-shared.bin
#
# The check is a secret wrapped to your key exactly as LifeDeck wraps its
# data keys (X25519, HKDF-SHA256, AES-256-GCM). The answer is a fingerprint
# of that secret, which can only be computed by opening the wrap.
import base64, hashlib, hmac, json, os, sys

# ── AES-256 (encryption direction only: all GCM needs) ─────────────────────
def _sbox():
    s, p, q = [0] * 256, 1, 1
    while True:
        p = p ^ ((p << 1) & 0xFF) ^ (0x1B if p & 0x80 else 0)
        q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xFF
        if q & 0x80: q ^= 0x09
        x = q ^ (q << 1 | q >> 7) ^ (q << 2 | q >> 6) ^ (q << 3 | q >> 5) ^ (q << 4 | q >> 4)
        s[p] = (x ^ 0x63) & 0xFF
        if p == 1: break
    s[0] = 0x63
    return s
SBOX = _sbox()
def _xt(a): return ((a << 1) ^ 0x1B) & 0xFF if a & 0x80 else a << 1

def _expand(key):
    w, rcon = [list(key[i:i + 4]) for i in range(0, 32, 4)], 1
    for i in range(8, 60):
        t = list(w[i - 1])
        if i % 8 == 0:
            t = [SBOX[b] for b in t[1:] + t[:1]]; t[0] ^= rcon; rcon = _xt(rcon)
        elif i % 8 == 4:
            t = [SBOX[b] for b in t]
        w.append([a ^ b for a, b in zip(w[i - 8], t)])
    return [sum(w[r * 4:r * 4 + 4], []) for r in range(15)]

def _encrypt_block(rk, block):
    s = [a ^ b for a, b in zip(block, rk[0])]
    for r in range(1, 15):
        s = [SBOX[b] for b in s]
        s = [s[(c * 4 + i * 5) % 16] for c in range(4) for i in range(4)]       # shift rows
        if r < 14:
            m = []
            for c in range(4):
                a = s[c * 4:c * 4 + 4]; t = a[0] ^ a[1] ^ a[2] ^ a[3]
                m += [a[i] ^ t ^ _xt(a[i] ^ a[(i + 1) % 4]) for i in range(4)]
            s = m
        s = [a ^ b for a, b in zip(s, rk[r])]
    return bytes(s)

# ── GCM (96-bit IV) ────────────────────────────────────────────────────────
def _gmul(x, y):
    z, v = 0, y
    for i in range(127, -1, -1):
        if (x >> i) & 1: z ^= v
        v = (v >> 1) ^ (0xE1 << 120) if v & 1 else v >> 1
    return z

def _ghash(h, aad, ct):
    def blocks(b): return [b[i:i + 16].ljust(16, b"\0") for i in range(0, len(b), 16)]
    y = 0
    for blk in blocks(aad) + blocks(ct) + [(len(aad) * 8).to_bytes(8, "big") + (len(ct) * 8).to_bytes(8, "big")]:
        y = _gmul(y ^ int.from_bytes(blk, "big"), h)
    return y

def gcm_open(key, iv, ct, tag, aad):
    rk = _expand(key)
    h = int.from_bytes(_encrypt_block(rk, bytes(16)), "big")
    j0 = iv + b"\0\0\0\1"
    expect = (int.from_bytes(_encrypt_block(rk, j0), "big") ^ _ghash(h, aad, ct)).to_bytes(16, "big")
    if not hmac.compare_digest(expect, tag):
        raise ValueError("the check doesn't open with this key")
    out = bytearray()
    for i in range(0, len(ct), 16):
        ks = _encrypt_block(rk, iv + (2 + i // 16).to_bytes(4, "big"))
        out += bytes(a ^ b for a, b in zip(ct[i:i + 16], ks))
    return bytes(out)

def hkdf(ikm, info, n=32):
    prk = hmac.new(bytes(32), ikm, hashlib.sha256).digest()
    okm, t, i = b"", b"", 1
    while len(okm) < n:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest(); okm += t; i += 1
    return okm[:n]

def fingerprint(secret): return hashlib.sha256(b"lifedeck-recovery-check|" + secret).hexdigest()[:16]

def main(argv):
    if len(argv) >= 3 and argv[1] == "pubkey":
        body = "".join(l.strip() for l in open(argv[2]) if l.strip() and not l.startswith("-----"))
        der = base64.b64decode(body)
        if len(der) != 44 or not der.startswith(bytes.fromhex("302a300506032b656e032100")):
            sys.exit("not an X25519 public key: is this the PUBLIC file?")
        print("public key:", body)
        print("key id:    ", hashlib.sha256(body.encode()).hexdigest()[:16])
        return
    if len(argv) >= 3 and argv[1] == "prepare":
        c = json.load(open(argv[2]))
        if c.get("format") != "lifedeck-recovery-check/1": sys.exit("not a LifeDeck recovery check")
        with open(os.path.join(os.path.dirname(os.path.abspath(argv[2])), "check-epk.pem"), "w") as f: f.write(c["epkPem"])
        print("wrote check-epk.pem for key", c["rkid"])
        return
    if len(argv) >= 4 and argv[1] == "answer":
        c = json.load(open(argv[2]))
        shared = open(argv[3], "rb").read()
        try:
            w, unit = c["wrap"], c["unit"].encode()
            k = hkdf(shared, b"lifedeck-recovery|" + unit)
            secret = gcm_open(k, base64.b64decode(w["iv"]), base64.b64decode(w["ct"]), base64.b64decode(w["tag"]), unit)
        finally:
            os.remove(argv[3])
        print("opened: this key recovers LifeDeck's wrapped keys")
        print("answer:", fingerprint(secret))
        return
    sys.exit(__doc__ or "usage: lifedeck_verify.py pubkey PUBLIC.pem | prepare check.json | answer check.json check-shared.bin")

if __name__ == "__main__":
    main(sys.argv)
