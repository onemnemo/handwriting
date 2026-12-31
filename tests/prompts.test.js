import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PHRASES } from "../phrases.js";
import { Prompts, parseCorpus, made, symbols, isTester } from "../prompts.js";

const LANGS = ["en", "de", "pl", "nb", "zh"];
const corpus = Object.fromEntries(LANGS.map(l => [l, parseCorpus(JSON.parse(readFileSync(new URL(`../corpus/${l}.json`, import.meta.url), "utf8")))]));
function seeded(s) { return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const round = (lang, seed, mode = "mixed", room = 50, n = 25) => { const p = new Prompts(lang, corpus[lang], { random: seeded(seed) }); return Array.from({ length: n }, () => p.next(mode, room, n)); };

test("a round has its mix and starts easy", () => {
  for (const lang of LANGS) for (let s = 1; s < 40; s++) {
    const r = round(lang, s), n = k => r.filter(p => p.source === k).length;
    assert.deepEqual([n("word"), n("corpus"), n("made"), n("symbols"), n("anchor")], [7, 8, 4, 4, 2], lang);
    assert.ok(!["symbols", "anchor"].includes(r[0].source));
    assert.equal(new Set(r.map(p => p.text)).size, 25);
  }
});
test("prompts fit the screen, also a small phone", () => {
  for (const lang of LANGS) for (const room of [8, 14, 17, 32]) for (const mode of ["mixed", "word", "phrase"]) for (const p of round(lang, room, mode, room, 60)) {
    assert.ok(p.text.length <= (p.source === "word" ? Math.max(24, room) : room), `${lang} ${room} ${p.text}`);
    assert.ok(p.text.length <= 200 && ["word", "phrase"].includes(p.kind));
  }
});
test("made sentences are whole", () => {
  for (const lang of LANGS) {
    const r = seeded(5);
    for (let i = 0; i < 4000; i++) for (const t of [made(lang, r), made(lang, r, true), symbols(lang, r)]) assert.ok(t && !/[{}]\w|undefined|NaN|null|  /.test(t.replace(/^\{\d+, \d+, \d+\}$/, "")), t);
    for (const key of ["names", "days", "actions", "things", "testActions", "testThings"]) { const w = PHRASES[lang][key].split("|"); assert.equal(new Set(w).size, w.length, lang + key); }
  }
});
test("testers and the others never get the same words or sentences", () => {
  for (const lang of LANGS) {
    const texts = tester => { const all = new Set(); for (let s = 1; s <= 150; s++) { const p = new Prompts(lang, corpus[lang], { random: seeded(s), tester }); for (let i = 0; i < 25; i++) { const q = p.next("mixed", 50); if (!["symbols", "anchor"].includes(q.source)) all.add(q.text); } } return all; };
    const others = texts(false), both = [...texts(true)].filter(t => others.has(t));
    assert.deepEqual(both, [], lang);
  }
  const codes = Array.from({ length: 20000 }, () => crypto.randomUUID()), share = codes.filter(isTester).length / codes.length;
  assert.ok(share > 0.08 && share < 0.12, String(share));
});
test("nothing comes back on a second visit", () => {
  const first = round("en", 1).map(p => p.text), p = new Prompts("en", corpus.en, { random: seeded(1), used: first });
  for (let i = 0; i < 100; i++) assert.ok(!first.includes(p.next("mixed", 50).text));
});
test("an unknown language and an empty list still work", () => {
  const p = new Prompts("sv", { word: ["hej", "tack"], corpus: ["Hej du"], anchor: [] });
  for (let i = 0; i < 60; i++) assert.ok(p.next("mixed", 30).text);
});
test("500 people write many different words and every letter often", { timeout: 60000 }, t => {
  for (const lang of LANGS) {
    const sentences = new Map(), words = new Set(), letters = new Map(), people = new Map();
    for (let s = 1; s <= 500; s++) { const mine = new Set(); for (const p of round(lang, s * 7919)) {
      if (p.source === "made" || p.source === "corpus") sentences.set(p.text, (sentences.get(p.text) ?? 0) + 1);
      if (p.source !== "symbols") for (const w of p.text.toLowerCase().match(/\p{L}+/gu) ?? []) words.add(w);
      for (const c of p.text) { letters.set(c, (letters.get(c) ?? 0) + 1); mine.add(c); }
    } for (const c of mine) people.set(c, (people.get(c) ?? 0) + 1); }
    const total = [...sentences.values()].reduce((a, b) => a + b, 0);
    const own = { en: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", de: "abcdefghijklmnopqrstuvwxyzäöüßABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ", nb: "abcdefghijklmnopqrstuvwxyzæøåABCDEFGHIJKLMNOPQRSTUVWXYZÆØÅ", pl: "abcdefghijklmnoprstuwyząćęłńóśźżABCDEFGHIJKLMNOPRSTUWYZĆŁŚŹŻ", zh: "？！，。、" }[lang] + '0123456789.:-+=()[]{}<>"%/@_#&;~';
    const low = [...own].map(c => [c, letters.get(c) ?? 0, people.get(c) ?? 0]).sort((a, b) => a[1] - b[1]);
    t.diagnostic(`${lang}: ${total} sentences, ${sentences.size} different (${Math.round(100 * sentences.size / total)}%), ${words.size} words, rarest ${low.slice(0, 9).map(x => `${x[0]} ${x[1]}x/${x[2]}p`).join(", ")}`);
    assert.ok(words.size > ({ zh: 1500, en: 6000 }[lang] ?? 3000), `${lang} ${words.size} words`);
    assert.ok(low[0][1] >= 40, `${lang} ${low[0]}`);
  }
});
