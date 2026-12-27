import test from "node:test";
import assert from "node:assert/strict";
import { doubt, roomFor } from "../checks.js";
const wave = (w, h = 30, turns = 10) => [{ points: Array.from({ length: 200 }, (_, i) => [100 + w * i / 199, 200 + h * Math.sin(i / 199 * turns * 6.28), i * 5, 0.5]) }];
test("ordinary writing passes", () => { for (const [text, w, lang] of [["hello", 130, "en"], ["I", 4, "en"], ["Der Zug fährt um 9 Uhr ab.", 600, "de"], ["今天天气很好。", 300, "zh"], ["%", 30, "en"], ["1", 2, "en"]]) assert.equal(doubt({ text }, wave(w), lang), null, text); });
test("dots and scraps are asked about", () => {
  assert.ok(doubt({ text: "hello" }, [{ points: [[5, 5, 0, .5]] }], "en")); assert.ok(doubt({ text: "The whole sentence is here" }, wave(20, 20, 2), "en")); assert.ok(doubt({ text: "The whole sentence is here" }, wave(90, 1, 1), "en"));
});
test("room follows the size of the hand, within bounds", () => {
  assert.equal(roomFor(360, "en"), 14); assert.ok(roomFor(1200, "en") >= 45); assert.ok(roomFor(800, "en", [40, 42, 41]) < roomFor(800, "en")); assert.ok(roomFor(800, "en", [12, 12, 12]) > roomFor(800, "en")); assert.ok(roomFor(5000, "en") <= 80);
});
