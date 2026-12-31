import json
import pathlib
import random
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = pathlib.Path(__file__).parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import export  # noqa: E402

PACKED = "\\x01" + "01" + "02" + "14" + "28" + "00" + "e807" + "14" + "00" + "c801" + "00"  # [[1,2,0,.5],[2,2,10,.5]]


def rows(n=1200):
    return [{"id": i * 2, "prompt": "hello world", "kind": "phrase", "source": "made", "language": "en" if i % 3 else "nb", "strokes": None if i % 2 else [[[1, 2, 0, .5], [2, 2, 10, .5]]],
             "ink": PACKED if i % 2 else None, "width": 900, "height": 400, "dpr": 2, "input_type": "pen", "doubtful": False, "created_at": "2026-12-28T00:00:00Z",
             "sessions": {"id": f"{i % 40 * 6:02x}000000-0000-4000-8000-000000000000", "writer_no": i % 40 + 1, "consent_public": i % 40 < 10, "hand": "left", "style": None, "tool": None}} for i in range(1, n + 1)]


class Fake(BaseHTTPRequestHandler):
    def do_GET(self):
        q = parse_qs(urlparse(self.path).query)
        after, most = int(q["id"][0].removeprefix("gt.")), int(q["limit"][0])
        body = json.dumps([r for r in rows() if r["id"] > after][:most]).encode()
        self.send_response(200 if self.headers["apikey"] == "sb_secret_x" else 401)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class ExportTest(unittest.TestCase):
    def test_everything_arrives_and_no_code_leaves(self):
        server = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with tempfile.TemporaryDirectory() as folder:
            env = {"SUPABASE_URL": f"http://127.0.0.1:{server.server_port}", "SUPABASE_SECRET_KEY": "sb_secret_x", "SYSTEMROOT": "C:\\Windows"}
            for extra, n in ([], 1200), (["--public"], 300):
                subprocess.run([sys.executable, str(ROOT / "tools/export.py"), "--to", folder, *extra], env=env, check=True, capture_output=True)
                name = "public" if extra else "samples"
                got = [json.loads(x) for x in pathlib.Path(folder, f"{name}.jsonl").read_text(encoding="utf-8").splitlines()]
                self.assertEqual(len(got), n)
                self.assertTrue(all(s["strokes"] == [[[1, 2, 0, .5], [2, 2, 10, .5]]] for s in got))
                self.assertNotIn("0000-4000-8000", json.dumps(got))
                if extra:
                    self.assertFalse({"id", "public", "created"} & set(got[0]))
        server.shutdown()
        server.server_close()

    def test_a_writer_is_on_one_side_only(self):
        self.assertEqual({export.split_of("07aa") for _ in range(5)}.__len__(), 1)
        share = sum(export.split_of(f"{i:02x}000000") == "test" for i in range(256)) / 256
        self.assertTrue(.08 < share < .13, share)

    def test_texts_that_were_trained_on_are_marked(self):
        s = [{"language": "en", "text": t, "split": p} for t, p in (("a", "train"), ("a", "test"), ("b", "test"))]
        export.mark_seen(s)
        self.assertEqual([x["seen"] for x in s], [False, True, False])

    def test_odd_samples_are_marked(self):
        rng = random.Random(1)
        def one(i, width):
            return {"id": i, "writer": 1, "language": "en", "text": "handwriting", "doubtful": False, "width": 900, "height": 400,
                    "strokes": [[[50 + width * k / 60, 100 + rng.random() * 30, k * 20, .5] for k in range(61)]]}
        s = [one(i, 300 + 5 * i) for i in range(12)] + [one(12, 20)]
        export.check(s)
        self.assertEqual([x["id"] for x in s if x["check"]], [12])


if __name__ == "__main__":
    unittest.main()
