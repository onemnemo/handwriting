// Decides what someone writes next, so that every contributor adds as much as possible.
//
// - A round is a fixed mix of words, sentences, symbols and anchors, not a coin toss for each prompt.
// - Most sentences come from the corpus, for many different words. Others are put together on the spot.
// - Of a few candidates the one with the letters that this writer has written least wins, and letters that are
//   rare in the language count for more.
// - One writer in ten is a tester. Testers get words and sentences that nobody else gets, so a model can be measured on
//   hands and texts that it has never seen. tools/export.py makes the same choice from the code.
// - Anchors are the same few sentences for everybody, for comparing writers.

import { PHRASES } from "./phrases.js";

const MIX = {
  mixed: { word: 7, corpus: 8, made: 4, symbols: 4, anchor: 2 },
  phrase: { corpus: 14, made: 6, symbols: 3, anchor: 2 },
  word: { word: 21, symbols: 4 }
};
const CANDIDATES = 6, FROM_CORPUS = 2; // With more from the corpus, everybody gets the same few texts with rare letters.
const LETTER = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** True for one code in ten. The codes are random, so their first two digits are enough. */
export const isTester = code => code.toLowerCase() < "1a";

export function parseCorpus(data) {
  const text = list => (Array.isArray(list) ? list : []).map(x => (typeof x === "string" ? x : x?.text ?? "").trim()).filter(Boolean);
  const items = Array.isArray(data?.items) ? data.items : [];
  const side = list => ({ word: text(list.filter(i => i?.kind === "word")), corpus: text(list.filter(i => i?.kind !== "word")), anchor: text(data?.eval_anchor) });
  return { ...side(items.filter(i => i?.split !== "eval")), test: side(items.filter(i => i?.split === "eval")) };
}

export class Prompts {
  /** `used` holds what this writer has had before, so that nothing comes twice. */
  constructor(lang, corpus, { random = Math.random, used = [], tester = false } = {}) {
    if (tester && corpus.test) corpus = corpus.test;
    this.lang = lang; this.corpus = corpus; this.tester = tester; this.random = random;
    this.used = new Set(used); this.seen = new Map(); this.deck = []; this.first = true;
    const count = new Map();
    for (const t of [...corpus.word, ...corpus.corpus]) for (const c of t) if (LETTER.test(c)) count.set(c, (count.get(c) ?? 0) + 1);
    this.count = count; this.mean = [...count.values()].reduce((a, b) => a + b, 0) / Math.max(1, count.size);
    for (const t of used) this.note(t);
  }

  /** The next prompt of at most `room` characters: { text, kind, source }. */
  next(mode, room, round = 25) {
    if (!this.deck.length || this.mode !== mode) { this.mode = mode; this.deck = this.deal(mode, round || 25); }
    let source = this.deck.pop();
    let text = this.best(source, room);
    // A narrow screen has no room for most sentences.
    for (const other of ["made", "corpus", "word"]) if (!text && !(mode === "phrase" && other === "word")) text = this.best(source = other, room);
    if (!text) text = this.best(source = "word", room, true) ?? "hello";
    this.first = false;
    this.used.add(text); this.note(text);
    return { text, source, kind: source === "word" || !/\s/.test(text) && (this.lang !== "zh" || source === "symbols") ? "word" : "phrase" };
  }

  note(text) { for (const c of new Set(text)) this.seen.set(c, (this.seen.get(c) ?? 0) + 1); }

  deal(mode, round) {
    const mix = Object.entries(MIX[mode]), whole = mix.reduce((n, [, k]) => n + k, 0), size = Math.min(round, 25);
    const parts = mix.map(([source, k]) => ({ source, n: Math.floor(k * size / whole), rest: k * size / whole % 1 }));
    parts.sort((a, b) => b.rest - a.rest);
    for (let left = size - parts.reduce((n, p) => n + p.n, 0), i = 0; left > 0; left--, i++) parts[i].n++;
    const deck = this.shuffle(parts.flatMap(p => Array(p.n).fill(p.source)));
    if (this.first) { // Nobody should start with a formula. The deck is dealt from its end.
      const easy = deck.findIndex(s => s === "word" || s === "corpus" || s === "made");
      if (easy >= 0) [deck[easy], deck[deck.length - 1]] = [deck[deck.length - 1], deck[easy]];
    }
    return deck;
  }

  best(source, room, again = false) {
    let list;
    if (source === "made") list = Array.from({ length: CANDIDATES * 3 }, () => made(this.lang, this.random, this.tester));
    else if (source === "symbols") list = Array.from({ length: CANDIDATES }, () => symbols(this.lang, this.random));
    else list = this.corpus[source];
    list = list.filter(t => t && t.length <= (source === "word" ? Math.max(room, 24) : room) && (again || !this.used.has(t)));
    if (!list.length) return null;
    if (source === "anchor" || source === "symbols") return this.pick(list);
    let top = null, most = -1;
    for (let i = 0; i < (source === "made" ? CANDIDATES : FROM_CORPUS); i++) {
      const t = this.pick(list), v = this.value(t);
      if (v > most) { most = v; top = t; }
    }
    return top;
  }

  value(text) {
    const letters = [...new Set(text)].filter(c => LETTER.test(c));
    let v = 0;
    for (const c of letters) v += Math.min(4, Math.sqrt(this.mean / (this.count.get(c) ?? 1))) / (1 + (this.seen.get(c) ?? 0));
    return v / Math.sqrt(letters.length || 1);
  }

  pick(list) { return list[Math.floor(this.random() * list.length)]; }
  shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
}

const split = {};
function words(lang, key) { const id = lang + key; return split[id] ??= PHRASES[lang][key].split("|"); }

export function made(lang, random = Math.random, tester = false) {
  if (!PHRASES[lang]) return null;
  const pick = list => list[Math.floor(random() * list.length)], had = new Set();
  const other = key => { let w; do w = pick(words(lang, key)); while (had.has(w)); had.add(w); return w; };
  const text = pick(PHRASES[lang].made).replace(/\{(\w)\}/g, (_, slot) =>
    slot === "n" ? other("names") : slot === "d" ? pick(words(lang, "days")) : slot === "a" ? other(tester ? "testActions" : "actions") : slot === "i" ? other(tester ? "testThings" : "things") : time(lang, random));
  return text[0].toUpperCase() + text.slice(1);
}

const two = n => String(n).padStart(2, "0");
function time(lang, random) {
  const h = 6 + Math.floor(random() * 17), m = two(5 * Math.floor(random() * 12));
  return lang === "en" && random() < 0.5 ? `${(h + 11) % 12 + 1}:${m} ${h < 12 ? "am" : "pm"}` : `${lang === "nb" ? two(h) : h}:${m}`;
}

/** Numbers, dates, prices, brackets and the other characters that ordinary sentences lack. */
export function symbols(lang, random = Math.random) {
  const n = (a, b) => a + Math.floor(random() * (b - a + 1)), pick = list => list[Math.floor(random() * list.length)];
  const point = lang === "en" || lang === "zh" ? "." : ",";
  const d = n(1, 28), m = n(1, 12), y = n(1950, 2035), a = n(2, 99), b = n(2, 99), x = pick([..."xyzabnkt"]);
  const cents = pick(["05", "25", "49", "50", "68", "75", "86", "90", "99"]);
  const file = pick(["photo", "notes", "report", "draft", "map", "list"]), user = pick(["alex", "zoe", "info", "jo.quinn", "max", "k.berg"]);
  const price = { en: pick([`$${a}.${cents}`, `£${a}.${cents}`]), de: `${a},${cents} €`, nb: `${a},${cents} kr`, pl: `${a},${cents} zł`, zh: `¥${a}.${cents}` };
  return pick([
    () => String(n(10, 99999)), () => `${two(n(0, 23))}:${two(n(0, 59))}`, () => price[lang] ?? price.en, () => price[lang] ?? price.en,
    () => ({ en: `${m}/${d}/${y}`, zh: `${y}年${m}月${d}日` })[lang] ?? `${d}.${m}.${y}`, () => `${y}-${two(m)}-${two(d)}`,
    () => `${n(1, 100)}%`, () => `${n(-20, 38)}${point}${n(1, 9)} °C`, () => `${a} + ${b} = ${a + b}`, () => `${a + b} - ${b} = ${a}`,
    () => `${n(2, 12)} × ${n(2, 12)} > ${n(2, 9)}`, () => `${x} = ${n(2, 9)}${pick(["(", "["])}${n(2, 9)}`.replace(/([([])(\d)$/, (_, o, k) => `${o}${k} + ${n(1, 9)}${o === "(" ? ")" : "]"}`),
    () => `${n(1, 9)} < ${x} < ${n(10, 40)}`, () => `f(${x}) = ${n(2, 9)}${x} - ${n(1, 9)}`, () => `{${n(1, 9)}, ${n(10, 19)}, ${n(20, 99)}}`,
    () => `[${pick(["x", " "])}] ${two(n(1, 12))}/${n(24, 48)}`.replace("[ ]", "[x]"), () => `${user}@example.${pick(["com", "org", "net"])}`,
    () => `${file}_${n(1, 40)}.${pick(["pdf", "jpg", "txt"])}`, () => `#${file}${n(1, 99)}`, () => `(${n(200, 989)}) 555-01${two(n(0, 99))}`,
    () => `"${file}" & "${pick(["photo", "plan", "sketch"])}"`, () => `${n(1, 9)}/${n(2, 9)} + ${n(1, 9)}/${n(2, 9)}`, () => `~${n(2, 90)} km; ${n(2, 90)} kg`,
    () => `www.example.${pick(["com", "org", "net"])}/${file}`, () => `${n(6, 9)}${n(6, 9)}${n(0, 9)} ${n(6, 9)}${n(0, 9)} ${n(6, 9)}${n(6, 9)}`, () => `§${n(1, 90)} *${n(1, 9)}`
  ])();
}
