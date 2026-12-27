import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pack, unpack, encode } from "../ink.js";

const near = strokes => strokes.map(s => s.map(([x, y, t, p]) => [Math.round(x * 10), Math.round(y * 10), Math.round(t * 10), Math.round(p * 1000)]));
export const line = (strokes = 12, points = 120) => {
  let t = 0;
  return Array.from({ length: strokes }, (_, s) => { t += 180; return Array.from({ length: points }, (_, i) => { t += 2.1; return [s * 40 + 20 * Math.sin(i / 9) + i / 5, 200 + 30 * Math.cos(i / 7), t, 0.4 + 0.3 * Math.sin(i / 20)]; }); });
};
const samples = [[[[0, 0, 0, 0]]], [[[812.34, 0.04, 0, 1]], [[-3.2, 1999.9, 90000.55, 0.001], [5, 5, 90001, 0.5]]], line()];

test("packing keeps every point", () => { for (const s of samples) assert.deepEqual(near(unpack(pack(s))), near(s)); });
test("damaged ink is refused", () => { const b = pack(line()); assert.throws(() => unpack(b.slice(0, -1))); assert.throws(() => unpack(Uint8Array.from([...b, 0]))); });
test("the Python tool reads the same", async () => {
  for (const s of samples) {
    const text = await encode(s);
    const out = execFileSync("python", ["-I", "-c", "import sys,json,base64; sys.path.insert(0,'tools'); import ink; print(json.dumps(ink.unpack(base64.b64decode(sys.stdin.read()))))"], { input: text });
    assert.deepEqual(near(JSON.parse(out)), near(s));
  }
});
test("a long sentence stays small", async () => { assert.ok((await encode(line(60, 100))).length < 40000); });
