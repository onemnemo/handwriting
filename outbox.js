// Lines on their way to the database. Each one is kept on the device until the database has confirmed it, so nothing is
// lost when the connection drops, the page is closed or the storage is full. Every line has its own id, and the
// database stores an id only once, so sending a line again does no harm.

export class Outbox {
  constructor({ config, storage, writerBody, onChange = () => {}, fetch = (...a) => globalThis.fetch(...a), pauseMs = 1500 }) {
    Object.assign(this, { config, storage, writerBody, onChange, fetch, pauseMs });
    // Also a line that was held back when the page closed. Each has a key of its own, so two open tabs don't disturb each other.
    this.queue = storage.keys("line.").sort().map(key => ({ key, body: storage.get(key) })).filter(l => l.body?.p_id);
    this.onlyHere = false; // Whether a line is in memory only, because the browser stores nothing.
    this.held = null; this.lost = 0; this.trouble = null; this.paused = true; this.running = null;
    this.writerDirty = !!storage.get("writer-dirty");
  }
  get waiting() { return this.queue.filter(l => !l.body.remove).length + (this.held ? 1 : 0); }

  /** Calls a function of the database. An error has `status`, which is 0 without a connection. */
  async call(name, body) {
    let r;
    try {
      r = await this.fetch(`${this.config.supabaseUrl}/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(body),
        headers: { apikey: this.config.supabaseKey, "Content-Type": "application/json" }, signal: AbortSignal.timeout?.(20000) });
    } catch (e) { throw Object.assign(new Error("no connection", { cause: e }), { status: 0 }); }
    const text = await r.text();
    if (!r.ok) throw Object.assign(new Error(text.slice(0, 300)), { status: r.status });
    return text ? JSON.parse(text) : null;
  }

  writerChanged() { this.writerDirty = true; this.storage.set("writer-dirty", true); this.flush(); }
  /** Keeps the newest line back, so that it can still be written again. */
  hold(body) {
    this.held = { key: `line.${Date.now().toString(36)}.${body.p_id}`, body };
    if (!this.storage.set(this.held.key, body)) this.onlyHere = true;
    this.onChange();
  }
  takeBack() { if (this.held) { this.storage.drop(this.held.key); this.held = null; this.onChange(); } }
  release() { if (this.held) { this.queue.push(this.held); this.held = null; this.onChange(); this.flush(); this.wake?.(); } }
  /** Deletes a line that may have been sent already. It waits in the same queue, so it never overtakes the line itself. */
  remove(code, id) {
    const line = { key: `line.${Date.now().toString(36)}.~${id}`, body: { remove: true, p_code: code, p_id: id } };
    this.storage.set(line.key, line.body); this.queue.push(line); this.onChange(); this.flush();
  }
  empty() {
    for (const key of this.storage.keys("line.")) this.storage.drop(key);
    this.queue = []; this.held = null; this.writerDirty = false; this.lost = 0; this.trouble = null; this.storage.drop("writer-dirty"); this.onChange();
  }
  async pause() { this.paused = true; this.wake?.(); await this.running; }
  resume() { this.paused = false; return this.flush(); }

  flush() {
    return this.running ??= this.run().finally(() => {
      this.running = null;
      if (!this.paused && (this.queue.length || this.writerDirty)) return this.flush(); // It came in just as the last run ended.
    });
  }
  async run() {
    let pause = this.pauseMs;
    while (!this.paused && (this.queue.length || this.writerDirty)) {
      const line = this.queue[0], body = line?.body;
      try {
        if (this.writerDirty && this.writerBody()) {
          const sent = JSON.stringify(this.writerBody());
          await this.call("save_writer", JSON.parse(sent));
          if (sent === JSON.stringify(this.writerBody())) { this.writerDirty = false; this.storage.drop("writer-dirty"); }
        } else if (body?.remove) { await this.call("remove_sample", { p_code: body.p_code, p_id: body.p_id }); this.sent(line); }
        else if (body) { await this.call("submit_ink", body); this.sent(line); } else this.writerDirty = false;
        this.trouble = null; pause = this.pauseMs; this.onChange();
      } catch (e) {
        // A database without this function must not hold up the lines behind it. The removal is tried again on the next visit.
        if (body?.remove && !this.writerDirty && e.status >= 400 && e.status < 500 && ![401, 429].includes(e.status)) { this.queue = this.queue.filter(l => l !== line); continue; }
        // The database doesn't know the writer: introduce them once more. If they still are unknown, the line is lost.
        const unknown = e.status === 404 && e.message.includes("unknown writer"); // Any other 404 is a database that isn't set up.
        if (unknown && body && !this.writerDirty && this.writerBody()?.p_code === body.p_code && this.introduced !== body.p_id) { this.introduced = body.p_id; this.writerDirty = true; continue; }
        if ((unknown || [400, 409, 413, 422].includes(e.status)) && body && !this.writerDirty) { console.warn("Refused", e.message); this.lost++; this.sent(line); this.onChange(); continue; }
        this.trouble = e.status === 507 || e.status === 405 ? "full" : e.status === 429 ? "limit" : "offline"; this.onChange();
        await new Promise(r => { const t = setTimeout(r, pause); this.wake = () => { clearTimeout(t); r(); }; }); pause = Math.min(pause * 2, 60000);
      }
    }
  }
  sent(line) { this.queue = this.queue.filter(l => l !== line); this.storage.drop(line.key); }
}
