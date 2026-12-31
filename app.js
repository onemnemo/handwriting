import { CONFIG } from "./config.js";
import { encode } from "./ink.js";
import { Prompts, parseCorpus, isTester } from "./prompts.js";
import { Outbox } from "./outbox.js";
import { doubt, roomFor } from "./checks.js";

const $ = id => document.getElementById(id);
const uuid = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
const isCode = text => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);

/* ----- What this device remembers. All of it still works for one visit when storage is blocked. ----- */
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem("hw." + key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem("hw." + key, JSON.stringify(value)); return true; } catch { return false; } },
  keys(start) { try { return Object.keys(localStorage).filter(k => k.startsWith("hw." + start)).map(k => k.slice(3)); } catch { return []; } },
  drop(key) { try { localStorage.removeItem("hw." + key); } catch { /* blocked */ } }
};
let writer = store.get("writer"); // { code, version, public, total }
const outbox = new Outbox({ config: CONFIG, storage: store, onChange: showSync, writerBody: () => writer && {
  p_code: writer.code, p_consent_version: writer.version, p_public: writer.public,
  p_hand: writer.hand ?? null, p_style: writer.style ?? null, p_tool: writer.tool ?? null } });

const corpora = new Map();
function corpusOf(lang) {
  if (!corpora.has(lang)) corpora.set(lang, fetch(`corpus/${lang}.json`).then(r => { if (!r.ok) throw r; return r.json(); }).then(parseCorpus)
    .catch(() => { corpora.delete(lang); return { word: [], corpus: [], anchor: [] }; }));
  return corpora.get(lang);
}

/* ----- Start page ----- */
const chosen = name => document.querySelector(`input[name=${name}]:checked`)?.value ?? null;
function choose(name, value) { const i = [...document.querySelectorAll(`input[name=${name}]`)].find(i => i.value === value); if (i) i.checked = true; }

const spoken = (navigator.languages ?? [navigator.language ?? "en"]).map(l => l.toLowerCase().replace(/^(no|nn)\b/, "nb"));
const guess = spoken.map(s => CONFIG.languages.find(l => s.startsWith(l.code))).find(Boolean) ?? CONFIG.languages[0];
for (const l of CONFIG.languages) {
  const label = document.createElement("label"), input = document.createElement("input"), span = document.createElement("span");
  Object.assign(input, { type: "radio", name: "lang", value: l.code, checked: l === guess });
  span.textContent = l.name; span.lang = l.code; label.append(input, span); $("langs").append(label);
}
const last = store.get("choices") ?? {};
for (const [name, value] of Object.entries(last)) choose(name, value);
$("langs").addEventListener("change", () => corpusOf(chosen("lang")));
corpusOf(chosen("lang"));

// A second tap on an optional answer takes it back.
for (const id of ["hands", "styles", "tools"]) $(id).addEventListener("click", e => {
  const input = e.target.closest("label")?.querySelector("input");
  if (!input || e.target !== input) return;
  if (input.dataset.on) { input.checked = false; delete input.dataset.on; return; }
  for (const i of $(id).querySelectorAll("input")) delete i.dataset.on;
  input.dataset.on = "1";
});
for (const i of document.querySelectorAll("#hands input:checked,#styles input:checked,#tools input:checked")) i.dataset.on = "1";

const ready = () => { $("go").disabled = !$("c-train").checked || !$("c-agree").checked || !$("c-age").checked; };
for (const id of ["c-train", "c-agree", "c-age"]) $(id).addEventListener("change", ready);
function showWriter() {
  const agreed = !!writer && writer.version === CONFIG.consentVersion;
  $("c-train").checked = $("c-agree").checked = $("c-age").checked = agreed;
  $("c-public").checked = agreed && writer.public;
  $("code-in").value = writer?.code ?? "";
  ready();
}
const samples = n => n === 1 ? "1 sample" : `${n} samples`;
$("version").textContent = CONFIG.consentVersion;
showWriter();

$("go").addEventListener("click", async () => {
  const now = { version: CONFIG.consentVersion, public: $("c-public").checked, hand: chosen("hand"), style: chosen("style"), tool: chosen("tool") };
  const before = JSON.stringify(writer);
  writer = { code: uuid(), total: 0, ...writer, ...now };
  store.set("writer", writer);
  store.set("choices", { lang: chosen("lang"), amount: chosen("amount"), kind: chosen("kind"), hand: now.hand, style: now.style, tool: now.tool });
  if (JSON.stringify(writer) !== before) outbox.writerChanged();
  begin();
});

/* ----- Deleting ----- */
let sure = false;
$("code-in").addEventListener("input", () => { sure = false; $("delete").textContent = "Delete"; $("delete-note").textContent = ""; });
$("delete").addEventListener("click", async () => {
  const code = $("code-in").value.trim().toLowerCase(), note = $("delete-note");
  if (!isCode(code)) { note.textContent = "This is not a valid code."; return; }
  if (!sure) { sure = true; $("delete").textContent = "Confirm deletion"; note.textContent = "This cannot be undone."; return; }
  sure = false; $("delete").disabled = true; note.textContent = "Deleting…";
  const mine = writer?.code === code;
  if (mine) await outbox.pause();
  try {
    const n = await outbox.call("delete_writer", { p_code: code });
    if (mine) { outbox.empty(); writer = null; for (const k of ["writer", "choices", "used"]) store.drop(k); showWriter(); }
    note.textContent = n < 0 ? "No samples found for this code." : `${samples(n)} deleted.`;
  } catch { note.textContent = "Deletion failed. Please try again, or contact privacy@mnemo.one."; }
  if (mine) outbox.resume();
  $("delete").disabled = false; $("delete").textContent = "Delete";
});

/* ----- A round of writing ----- */
let prompts, prompt = null, target = 25, kind = "mixed", lang = "en", done = 0, held = null, perLetter = [], warned = false, saving = false;
let round = [], redo = null; // What was written in this round, for the review, and the line that is being written again.

function show(id) {
  for (const v of ["start", "write", "review", "done"]) $(v).hidden = v !== id;
  if (id !== "write") scrollTo(0, 0);
}
async function begin() {
  lang = chosen("lang"); target = +chosen("amount"); kind = chosen("kind"); done = 0; held = null; round = []; redo = null;
  const used = store.get("used") ?? {};
  prompts = new Prompts(lang, await corpusOf(lang), { used: used[lang] ?? [], tester: isTester(writer.code) });
  show("write"); fit(); next();
}
function room() { return roomFor(canvas.clientWidth, lang, perLetter); }
function next() { ask(prompts.next(kind, room(), target)); }
function ask(p) {
  prompt = p; warned = false; strokes = []; past = []; cur = null; size = null;
  $("word").textContent = p.text; $("word").lang = lang; $("word").classList.toggle("long", p.kind === "phrase" || p.text.length > 16);
  draw(); buttons();
  hint("");
}
function hint(text) { $("hint").textContent = text; }
function buttons() {
  const has = strokes.length > 0 && !cur;
  $("next").disabled = !has || saving; $("clear").disabled = !has; $("undo").disabled = !past.length || !!cur; $("previous").disabled = !held || saving; $("skip").disabled = saving; $("skip").hidden = $("previous").hidden = !!redo;
  $("finish").textContent = redo ? "Cancel" : "Finish"; $("next").textContent = redo ? "Save" : "Next";
  $("count").textContent = redo ? "Rewrite" : target ? `${Math.min(done + 1, target)} / ${target}` : `${done} written`;
  $("bar").hidden = !target || !!redo; $("bar").firstElementChild.style.width = target ? `${done / target * 100}%` : "0";
}

async function submit() {
  if (!prompt || !strokes.length || cur || saving) return;
  const problem = doubt(prompt, strokes, lang);
  if (problem && !warned) { warned = true; hint(problem + ` Press ${redo ? "Save" : "Next"} again to submit it anyway.`); return; }
  saving = true; buttons();
  const start = strokes[0].points[0][2], rel = strokes.map(s => s.points.map(([x, y, t, p]) => [x, y, Math.max(0, t - start), p]));
  const count = {}; for (const s of strokes) count[s.input] = (count[s.input] ?? 0) + s.points.length;
  const [w, h] = size, asked = prompt, xs = rel.flat().map(p => p[0]);
  const body = { p_code: writer.code, p_id: uuid(), p_prompt: asked.text, p_kind: asked.kind, p_source: asked.source, p_lang: lang, p_ink: await encode(rel),
    p_points: rel.reduce((n, s) => n + s.length, 0), p_width: w, p_height: h, p_dpr: devicePixelRatio || 1,
    p_input: Object.entries(count).sort((a, b) => b[1] - a[1])[0][0], p_doubtful: !!problem };
  const line = { id: body.p_id, prompt: asked, strokes: rel };
  if (redo) {
    outbox.hold(body); outbox.release(); outbox.remove(writer.code, redo.id);
    round[round.indexOf(redo)] = line; saving = false; review(line); return;
  }
  round.push(line);
  release(); // Only the newest sample can be written again.
  held = { body, prompt: asked }; outbox.hold(body);
  if (asked.text.length >= 4 && !problem) perLetter = [...perLetter, (Math.max(...xs) - Math.min(...xs)) / asked.text.length].slice(-8);
  done++; writer.total++; store.set("writer", writer);
  const used = store.get("used") ?? {}; used[lang] = [...(used[lang] ?? []), asked.text].slice(-1500); store.set("used", used);
  saving = false;
  if (target && done >= target) stop(); else next();
}
function release() { if (held) { outbox.release(); held = null; } }
function previous() {
  if (!held || saving) return;
  const { prompt: again } = held;
  outbox.takeBack(); held = null; round.pop(); done--; writer.total--; store.set("writer", writer);
  ask(again);
}
/* ----- The review ----- */
function picture(strokes) {
  const all = strokes.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]), x = Math.min(...xs), y = Math.min(...ys);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", `${x - 4} ${y - 4} ${Math.max(...xs) - x + 8} ${Math.max(...ys) - y + 8}`);
  svg.setAttribute("preserveAspectRatio", "xMinYMid meet"); svg.setAttribute("aria-hidden", "true");
  // A dot has one point and still needs a line to be seen.
  path.setAttribute("d", strokes.map(s => "M" + [...s, s.at(-1)].map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L")).join(""));
  svg.append(path); return svg;
}
function review(at = null) {
  redo = null; prompt = null;
  $("lines").replaceChildren(...round.map(line => {
    const li = document.createElement("li"), text = document.createElement("p"), acts = document.createElement("div");
    text.textContent = line.prompt.text; text.lang = lang;
    for (const [name, act] of [["Rewrite", () => { redo = line; show("write"); fit(); ask(line.prompt); }], ["Remove", () => {
      outbox.remove(writer.code, line.id); round = round.filter(l => l !== line); done--; writer.total--; store.set("writer", writer);
      if (round.length) li.remove(); else finish();
    }]]) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = name; b.setAttribute("aria-label", `${name}: ${line.prompt.text}`);
      b.addEventListener("click", act); acts.append(b);
    }
    li.append(text, acts, picture(line.strokes)); return li;
  }));
  show("review");
  if (at) $("lines").children[round.indexOf(at)]?.scrollIntoView({ block: "center" });
}
function stop() {
  if (saving) return;
  if (redo) { review(redo); return; }
  release();
  if (round.length) review(); else finish();
}
function finish() {
  if (!done) { showWriter(); show("start"); return; }
  $("done-text").textContent = `${samples(done)} recorded.`;
  $("code").textContent = writer.code; $("copy").textContent = "Copy";
  show("done"); showSync(); showWriter();
}
function showSync() {
  const { waiting, trouble, lost } = outbox;
  $("sync").textContent = trouble === "offline" ? "Offline, retrying" : trouble ? "Upload paused" : "";
  const parts = [];
  if (waiting && trouble) parts.push(`${samples(waiting)} not uploaded yet${{ full: " because our storage is full", limit: " because the daily limit is reached" }[trouble] ?? ""}. ${waiting === 1 ? "It is" : "They are"} kept on this device and sent the next time this page is open.`);
  if (lost) parts.push(`${samples(lost)} could not be saved.`);
  $("done-sync").textContent = parts.join(" ");
}

/* ----- The pad ----- */
const canvas = $("pad"), ctx = canvas.getContext("2d");
let strokes = [], past = [], cur = null, pointer = null, penSeen = false, size = null;
const MOST_POINTS = 25000;

function fit() {
  const w = canvas.clientWidth, h = canvas.clientHeight, d = devicePixelRatio || 1;
  if (!w || !h) return;
  // A line that was begun on another shape of screen would not fit its numbers any more.
  if (size && (Math.abs(size[0] - w) > 1 || Math.abs(size[1] - h) > 1)) { strokes = []; past = []; cur = null; pointer = null; size = null; hint("The drawing area changed size. Please write the prompt again."); buttons(); }
  canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); ctx.setTransform(d, 0, 0, d, 0, 0); draw();
  if (prompt && !redo && !strokes.length && prompt.source !== "word" && prompt.text.length > room() && prompts) next();
}
new ResizeObserver(fit).observe(canvas);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);

function brush(c) { c.strokeStyle = c.fillStyle = getComputedStyle(canvas).color; c.lineCap = c.lineJoin = "round"; }
const thick = p => 1.6 + p * 3.4;
function dot(c, a) { c.beginPath(); c.arc(a[0], a[1], thick(a[3]) / 2, 0, Math.PI * 2); c.fill(); }
function segment(c, a, b) { c.lineWidth = thick(b[3]); c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke(); }
function paint(c, list) { for (const s of list) { dot(c, s[0]); for (let i = 1; i < s.length; i++) segment(c, s[i - 1], s[i]); } }
function draw() { ctx.clearRect(0, 0, canvas.width, canvas.height); brush(ctx); paint(ctx, strokes.map(s => s.points)); }
function point(e, box) {
  const pressure = e.pointerType === "mouse" || !e.pressure ? 0.5 : e.pressure;
  return [e.clientX - box.left, e.clientY - box.top, e.timeStamp, Math.min(1, pressure)];
}
canvas.addEventListener("pointerdown", e => {
  if (e.pointerType === "pen" && !penSeen) { // What a hand left before the pen came is not writing.
    penSeen = true;
    if (strokes.some(s => s.input === "touch")) { strokes = strokes.filter(s => s.input !== "touch"); past = strokes.map(() => null); cur = null; draw(); }
  }
  if (e.pointerType === "touch" && penSeen || cur || saving || e.button > 0 || !prompt) return; // Once a pen was used, a touch is a palm.
  if (strokes.reduce((n, s) => n + s.points.length, 0) > MOST_POINTS || strokes.length >= 600) { hint("This sample is full. Submit it or clear it."); return; }
  e.preventDefault(); canvas.setPointerCapture(e.pointerId); pointer = e.pointerId;
  size ??= [Math.round(canvas.clientWidth), Math.round(canvas.clientHeight)];
  cur = { input: ["pen", "touch"].includes(e.pointerType) ? e.pointerType : "mouse", points: [point(e, canvas.getBoundingClientRect())] };
  strokes.push(cur); past.push(null); brush(ctx); dot(ctx, cur.points[0]); hint(""); warned = false; buttons();
});
canvas.addEventListener("pointermove", e => {
  if (!cur || e.pointerId !== pointer) return;
  const box = canvas.getBoundingClientRect(), all = e.getCoalescedEvents?.() ?? [];
  for (const one of all.length ? all : [e]) { const p = point(one, box); segment(ctx, cur.points.at(-1), p); cur.points.push(p); }
});
for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, e => { if (e.pointerId === pointer) { cur = null; pointer = null; buttons(); } });
// Safari would otherwise select text or scroll under a resting hand.
for (const type of ["touchstart", "touchmove"]) $("write").addEventListener(type, e => { if (!e.target.closest("button")) e.preventDefault(); }, { passive: false });

function undo() { if (!past.length || cur) return; const p = past.pop(); if (p) strokes = p; else strokes.pop(); if (!strokes.length) size = null; warned = false; hint(""); draw(); buttons(); }
function clear() { if (!strokes.length || cur) return; past.push(strokes); strokes = []; size = null; warned = false; hint(""); draw(); buttons(); }

for (const [id, act] of Object.entries({ undo, clear, previous, next: submit, finish: stop, checked: finish, more: begin, skip: () => !saving && next(), home: () => show("start") })) $(id).addEventListener("click", act);
addEventListener("keydown", e => {
  if ($("write").hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
  else if (e.key === "Enter" && !e.repeat && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); submit(); }
});
// Whoever closes the page without Finish still gives us the last line.
document.addEventListener("visibilitychange", () => { if (document.hidden) { release(); if (!$("write").hidden) buttons(); } });

addEventListener("beforeunload", e => { if (outbox.waiting && outbox.onlyHere) e.preventDefault(); });
addEventListener("online", () => outbox.wake?.());

async function copied(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }
$("copy").addEventListener("click", async () => { $("copy").textContent = await copied($("code").textContent) ? "Copied" : "Select and copy"; });
outbox.resume();
