// Runs the SQL files in a real Postgres inside Node. Needs `npm install --no-save @electric-sql/pglite`, or PGLITE set to
// the path of its index.js. Without it these tests are skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import { encode } from "../ink.js";

const { PGlite } = await import(process.env.PGLITE || "@electric-sql/pglite").catch(() => ({}));
const file = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const skip = PGlite ? false : "PGlite is not installed";
const INK = await encode([[[1, 2, 0, 0.5], [3, 4, 10, 0.5]]]);

// Roles and default rights as Supabase sets them up.
const SUPABASE = `create role anon; create role authenticated; grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;`;

async function start(before = "") { const db = new PGlite(); await db.exec(SUPABASE + before); await db.exec(file("schema.sql")); return db; }
async function visitor(db, sql, args = [], ip = "203.0.113.7") {
  return db.transaction(async tx => {
    await tx.query("select set_config('request.headers', $1, true)", [JSON.stringify(ip ? { "cf-connecting-ip": ip } : {})]);
    await tx.exec("set local role anon");
    return (await tx.query(sql, args)).rows;
  });
}
const writer = (db, code, o = {}) => visitor(db, "select save_writer($1,$2,$3,$4,$5,$6)", [code, "c1", o.public ?? false, o.hand ?? null, o.style ?? null, o.tool ?? null], o.ip);
const ink = (db, code, o = {}) => visitor(db, "select submit_ink($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
  [code, o.id ?? uuid(), o.prompt ?? "hello", o.kind ?? "word", o.source ?? "word", o.lang ?? "en", o.ink ?? INK, o.points ?? 2, 900, 400, 2, o.input ?? "pen", false], o.ip);
const totals = async db => (await visitor(db, "select get_totals() t"))[0].t;
const code = e => e.code;

test("a writer can write, change their answers and delete it all", { skip }, async () => {
  const db = await start(), a = uuid(), b = uuid(), id = uuid();
  await writer(db, a, { hand: "left" }); await writer(db, b);
  await ink(db, a, { id }); await ink(db, a, { id }); await ink(db, a, { lang: "pl" }); await ink(db, b);
  assert.deepEqual(await totals(db), { writers: 2, samples: 3, languages: { en: 2, pl: 1 } });
  await writer(db, a, { public: true, style: "cursive" });
  assert.deepEqual((await db.query("select consent_public, hand, style, written from sessions where id=$1", [a])).rows, [{ consent_public: true, hand: null, style: "cursive", written: 2 }]);
  assert.equal((await visitor(db, "select delete_writer($1) n", [a]))[0].n, 2);
  assert.equal((await visitor(db, "select delete_writer($1) n", [a]))[0].n, -1);
  assert.deepEqual(await totals(db), { writers: 1, samples: 1, languages: { en: 1 } });
});

test("a writer can remove one sample, but not somebody else's", { skip }, async () => {
  const db = await start(), a = uuid(), b = uuid(), id = uuid(), remove = who => visitor(db, "select remove_sample($1,$2)", [who, id]);
  await writer(db, a); await writer(db, b); await ink(db, a, { id }); await ink(db, a);
  await remove(b); assert.equal((await totals(db)).samples, 2);
  await remove(a); await remove(a); assert.equal((await totals(db)).samples, 1);
  assert.equal((await db.query("select written from sessions where id=$1", [a])).rows[0].written, 1);
});

test("visitors reach nothing but the five functions", { skip }, async () => {
  const db = await start(); await writer(db, uuid());
  for (const sql of ["select * from sessions", "select * from samples", "insert into sessions(id,consent_version) values (gen_random_uuid(),'x')", "delete from samples", "select * from collector.visits", "select collector.visit(0,0)", "update collector.totals set samples=0"])
    await assert.rejects(visitor(db, sql), e => code(e) === "42501", sql);
  const { rows } = await db.query("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','collector') and has_function_privilege('anon',p.oid,'execute') and has_schema_privilege('anon',n.oid,'usage') order by 1");
  assert.deepEqual(rows.map(r => r.proname), ["delete_writer", "get_totals", "remove_sample", "save_writer", "submit_ink"]);
});

test("nonsense is refused", { skip }, async () => {
  const db = await start(), a = uuid(); await writer(db, a);
  await assert.rejects(ink(db, uuid()), e => code(e) === "PT404");
  for (const o of [{ prompt: "" }, { prompt: "x".repeat(201) }, { kind: "novel" }, { source: "me" }, { lang: "English" }, { ink: "" }, { ink: "%%%%" }, { ink: "A".repeat(160004) }, { ink: btoa("hello") }, { points: 0 }, { points: 40000 }, { input: "nose" }])
    await assert.rejects(ink(db, a, o), undefined, JSON.stringify(o));
  await assert.rejects(writer(db, uuid(), { hand: "third" }));
  assert.equal((await totals(db)).samples, 0);
});

test("one address can't flood it, others go on", { skip }, async () => {
  const db = await start(), a = uuid(); await writer(db, a);
  await db.exec("update collector.visits set samples = 4999");
  await ink(db, a); await assert.rejects(ink(db, a), e => code(e) === "PT429"); await assert.rejects(ink(db, a), e => code(e) === "PT429");
  await ink(db, a, { ip: "198.51.100.2" }); await ink(db, a, { ip: null }); await ink(db, a, { ip: "strange" });
  await ink(db, a, { ip: "2001:db8:1:2::1" }); await ink(db, a, { ip: "2001:db8:1:2:ffff::9" });
  const { rows } = await db.query("select who, samples from collector.visits order by samples desc");
  assert.deepEqual(rows.map(r => r.samples), [5000, 2, 1, 1]);
  assert.ok(rows.every(r => /^[0-9a-f]{64}$/.test(r.who)));
  await db.exec("update collector.visits set day = day - 1; update collector.salts set day = day - 1");
  await ink(db, a);
  assert.equal((await db.query("select count(*)::int n from collector.visits")).rows[0].n, 1);
});

test("a full database says so before it stops working", { skip }, async () => {
  const db = await start(), a = uuid(); await writer(db, a);
  await db.exec(file("schema.sql").replace("450 * 1024 * 1024", "1"));
  await assert.rejects(ink(db, a), e => code(e) === "PT507");
  await visitor(db, "select delete_writer($1)", [a]);
});

test("version 1 is upgraded with everything in it", { skip }, async () => {
  const old = file("tests/schema-v1.sql"), a = uuid(), b = uuid();
  const v1 = db => visitor(db, "select submit_sample($1,'hei','word','nb','[[[1,2,0,0.5]]]'::jsonb,900,400,2,'pen')", [a]);
  const db = await start(old + `insert into sessions(id,consent_version,mode) values ('${a}','2026-12-15','25'),('${b}','2026-12-15','10');
    insert into samples(session_id,prompt,language,strokes,width,height) select '${a}','w'||g,'en','[[[1,2,0,0.5]]]',900,400 from generate_series(1,40) g;`);
  const before = (await db.query("select * from samples order by id")).rows;
  await v1(db); await ink(db, a);
  await db.exec(file("schema.sql"));
  assert.deepEqual(await totals(db), { writers: 1, samples: 42, languages: { en: 41, nb: 1 } });
  assert.deepEqual((await db.query("select * from samples order by id limit 40")).rows, before);
  assert.deepEqual((await db.query("select written from sessions order by written")).rows, [{ written: 0 }, { written: 42 }]);
  assert.equal((await db.query("select count(distinct writer_no)::int n from sessions")).rows[0].n, 2);
  await db.exec(file("close-v1.sql")); await db.exec(file("close-v1.sql"));
  await assert.rejects(v1(db)); await ink(db, a);
});
