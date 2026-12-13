# python3 -m unittest tools/graph-recovery/test_lifedeck_verify.py -- the
# device-side recovery check (app/public/recovery/lifedeck_verify.py) against
# LifeDeck's own wrap (keyring.js), with a synthetic key made the way the
# iPhone instructions make one. Needs node and OpenSSL 1.1.1+ (not LibreSSL).
import base64, json, os, shutil, subprocess, sys, tempfile, unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
SCRIPT = os.path.join(ROOT, "app/public/recovery/lifedeck_verify.py")
KEYRING = os.path.join(ROOT, "cdk/lambda/keyring.js")
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(SCRIPT))
import lifedeck_verify as lv

def openssl():
    for c in ("/opt/homebrew/bin/openssl", "/usr/local/opt/openssl/bin/openssl", shutil.which("openssl")):
        if c and os.path.exists(c) and b"LibreSSL" not in subprocess.run([c, "version"], capture_output=True).stdout: return c
    return None

class Check(unittest.TestCase):
    def test_aes_gcm_known_answer(self):
        # NIST GCM test case 16 (AES-256, 96-bit IV, with AAD), tag truncated to 128 bits
        key = bytes.fromhex("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308")
        iv = bytes.fromhex("cafebabefacedbaddecaf888")
        aad = bytes.fromhex("feedfacedeadbeeffeedfacedeadbeefabaddad2")
        ct = bytes.fromhex("522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662")
        tag = bytes.fromhex("76fc6ece0f4e1768cddf8853bb2d551b")
        pt = lv.gcm_open(key, iv, ct, tag, aad)
        self.assertEqual(pt.hex(), "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39")
        with self.assertRaises(ValueError): lv.gcm_open(key, iv, ct, bytes(16), aad)

    @unittest.skipUnless(openssl() and shutil.which("node"), "needs OpenSSL 1.1.1+ and node")
    def test_device_flow_against_lifedeck(self):
        o, d = openssl(), tempfile.mkdtemp()
        env = {**os.environ, "TP": "synthetic passphrase for tests"}
        # stdin closed unless given: OpenSSL 4 can ignore -passin depending on
        # what stdin it inherits, which made this test depend on its caller.
        run = lambda *a, **k: subprocess.run(list(a), cwd=d, env=env, check=True, capture_output=True, **({"stdin": subprocess.DEVNULL} | k))
        gen = subprocess.Popen([o, "genpkey", "-algorithm", "X25519"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, cwd=d)
        run(o, "pkcs8", "-topk8", "-v2", "aes-256-cbc", "-v2prf", "hmacWithSHA256", "-iter", "100000", "-passout", "env:TP", "-out", "k.pem", stdin=gen.stdout)
        gen.wait(); gen.stdout.close()
        with open(os.path.join(d, "k.pem"), "rb") as f: self.assertIn(b"ENCRYPTED PRIVATE KEY", f.read())
        run(o, "pkey", "-in", "k.pem", "-passin", "env:TP", "-pubout", "-out", "pub.pem")
        out = run(sys.executable, SCRIPT, "pubkey", "pub.pem").stdout.decode()
        pub = out.split("public key: ")[1].split()[0]
        node = f'''const k=require({json.dumps(KEYRING)});const c=k.challengeFor(k.normalizePublicKey(process.argv[1]),"check:possession:test");
          process.stdout.write(JSON.stringify({{c:c.challenge,h:c.answerHash,id:k.recoveryKeyId(k.normalizePublicKey(process.argv[1]))}}))'''
        r = json.loads(run("node", "-e", node, pub).stdout)
        self.assertIn(r["id"], out, "the device and LifeDeck name the key alike")
        with open(os.path.join(d, "check.json"), "w") as f: json.dump(r["c"], f)
        run(sys.executable, SCRIPT, "prepare", "check.json")
        run(o, "pkeyutl", "-derive", "-inkey", "k.pem", "-passin", "env:TP", "-peerkey", "check-epk.pem", "-out", "check-shared.bin")
        ans = run(sys.executable, SCRIPT, "answer", "check.json", "check-shared.bin").stdout.decode()
        self.assertFalse(os.path.exists(os.path.join(d, "check-shared.bin")), "the shared secret is deleted")
        fp = ans.split("answer: ")[1].strip()
        ok = run("node", "-e", f"const k=require({json.dumps(KEYRING)});process.stdout.write(String(k.fingerprintHash(process.argv[1])===process.argv[2]))", fp, r["h"]).stdout
        self.assertEqual(ok, b"true")
        shutil.rmtree(d)

if __name__ == "__main__":
    unittest.main()
