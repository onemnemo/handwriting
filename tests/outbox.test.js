import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import { Outbox } from "../outbox.js";

function storage(works = true) { const m = new Map(); return { m, get: k => m.has(k) ? JSON.parse(m.get(k)) : null, set: (k, v) => works && !!m.set(k, JSON.stringify(v)), drop: k => m.delete(k), keys: s => [...m.keys()].filter(k => k.startsWith(s)) }; }
/** A database whose answers are given by `answer(name, body, call number)`: a status, or 0 for no connection. */
function server(answer = () => 204) {
  const db = { got: new Map(), writers: new Set(), calls: [] };
  db.fetch = async (url, { body }) => {
    const name = url.split("/").pop(), b = JSON.parse(body); db.calls.push(name);
    const s = answer(name, b, db.calls.length, db); if (s === 0) throw new TypeError("offline");
    if (s < 300) { if (name === "save_writer") db.writers.add(b.p_code); else if (name === "remove_sample") db.got.delete(b.p_id); else { if (!db.writers.has(b.p_code)) return new Response('{"message":"unknown writer"}', { status: 404 }); db.got.set(b.p_id, b); } return new Response(null, { status: 204 }); }
    return new Response('{"message":"no"}', { status: s });
  };
  return db;
}
const code = uuid(), line = () => ({ p_id: uuid(), p_code: code });
const box = (db, store = storage()) => { const o = new Outbox({ config: {}, storage: store, fetch: db.fetch, writerBody: () => ({ p_code: code }), pauseMs: 1 }); o.resume(); return o; };
const write = (o, n) => { for (let i = 0; i < n; i++) { o.release(); o.hold(line()); } o.release(); };

test("every line arrives once, the writer first", async () => {
  const db = server(), s = storage(), o = box(db, s); o.writerChanged(); write(o, 5); await o.running;
  assert.equal(db.calls[0], "save_writer"); assert.equal(db.got.size, 5); assert.equal(o.waiting, 0); assert.equal(s.m.size, 0);
});
test("no connection, a full database and a busy one lose nothing", async () => {
  for (const bad of [0, 405, 429, 500, 503, 507, 401, 404]) {
    const db = server((_, __, n) => n < 6 ? bad : 204), o = box(db); o.writerChanged(); write(o, 3); await o.running;
    assert.equal(db.got.size, 3, String(bad)); assert.equal(o.lost, 0, String(bad)); assert.equal(o.trouble, null);
  }
});
test("a line that was sent although no answer came is stored once", async () => {
  const db = server((name, b, n, d) => { if (name === "submit_ink" && !d.got.has(b.p_id)) { d.got.set(b.p_id, b); return 0; } return 204; });
  const o = box(db); o.writerChanged(); write(o, 2); await o.running; assert.equal(db.got.size, 2); assert.equal(o.waiting, 0);
});
test("closing the page keeps what was not sent, also the last line", async () => {
  const s = storage(), o = box(server(() => 0), s); o.writerChanged(); o.hold(line()); o.release(); o.hold(line()); await o.pause();
  const db = server(), again = box(db, s); await again.running; assert.equal(db.got.size, 2); assert.equal(s.m.size, 0);
});
test("the last line can be taken back", async () => {
  const db = server(), o = box(db); o.writerChanged(); o.hold(line()); await o.running; o.takeBack(); o.release(); await o.running; assert.equal(db.got.size, 0);
});
test("a writer that the database forgot is introduced again", async () => {
  const db = server(), o = box(db); write(o, 2); await o.running; assert.equal(db.got.size, 2); assert.equal(o.lost, 0);
});
test("a refused line is counted and doesn't block the rest", async () => {
  let first; const db = server((name, b) => { if (name !== "submit_ink") return 204; first ??= b.p_id; return b.p_id === first ? 400 : 204; });
  const o = box(db); o.writerChanged(); write(o, 3); await o.running; assert.equal(o.lost, 1); assert.equal(db.got.size, 2);
});
test("pausing doesn't wait for the next try, and emptying clears the device", async () => {
  const s = storage(), o = box(server(() => 0), s); o.pauseMs = 60000; o.writerChanged(); write(o, 2); await new Promise(r => setTimeout(r, 20));
  const t = Date.now(); await o.pause(); assert.ok(Date.now() - t < 1000); o.empty(); assert.equal(s.m.size, 0); assert.equal(o.waiting, 0);
});
test("a line can be removed, whether it was sent or not", async () => {
  const db = server(), o = box(db), a = line(), b = line(); o.writerChanged(); o.hold(a); o.release(); await o.running; assert.equal(db.got.size, 1);
  o.remove(code, a.p_id); await o.running; assert.equal(db.got.size, 0);
  const s = storage(), off = box(server(() => 0), s); off.hold(b); off.release(); off.remove(code, b.p_id); assert.equal(off.waiting, 1); await off.pause();
  await box(db, s).running; assert.equal(db.got.size, 0); assert.equal(db.calls.at(-1), "remove_sample"); assert.equal(s.m.size, 0);
});
test("a database that can't remove yet doesn't hold up the rest", async () => {
  const s = storage(), db = server(name => name === "remove_sample" ? 404 : 204), o = box(db, s), a = line(); o.writerChanged(); o.hold(a); o.release(); o.remove(code, a.p_id); write(o, 2);
  await o.running; assert.equal(db.got.size, 3); assert.equal(o.trouble, null); assert.equal(s.m.size, 1);
  const later = server(); later.writers.add(code); later.got.set(a.p_id, a); await box(later, s).running; assert.equal(later.got.size, 0); assert.equal(s.m.size, 0);
});
test("without storage it says so", () => { const o = box(server(() => 0), storage(false)); o.hold(line()); assert.ok(o.onlyHere); o.paused = true; o.wake?.(); });
