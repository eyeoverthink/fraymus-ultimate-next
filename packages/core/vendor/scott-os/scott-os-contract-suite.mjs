/* Scott OS shared ScottHost suite, for node --test. Built by component/scripts/vendor-kit.mjs; do not edit, rebuild instead. */

// test/contract-suite.ts
import { describe, expect, it, vi } from "./vitest-shim.mjs";

// src/chain.ts
var GENESIS_HASH = "0x" + "0".repeat(64);
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const obj = value;
  return "{" + Object.keys(obj).filter((k) => obj[k] !== void 0).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}
var utf8 = (s) => new TextEncoder().encode(s);
function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
async function sha256Hex(text) {
  return hex(await crypto.subtle.digest("SHA-256", utf8(text)));
}
async function keyIdFor(publicKey) {
  return (await sha256Hex(publicKey)).slice(0, 16);
}
function recordBody(r) {
  return { seq: r.seq, type: r.type, what: r.what, who: r.who, at: r.at, prevHash: r.prevHash, keyId: r.keyId };
}
async function verifyRecords(records, publicKey) {
  const fail = (reason, r, count) => ({
    ok: false,
    count,
    head: records.at(-1)?.hash ?? GENESIS_HASH,
    reason,
    ...r ? { badSeq: r.seq } : {}
  });
  let key;
  let keyId;
  try {
    key = await crypto.subtle.importKey("raw", fromBase64(publicKey), { name: "Ed25519" }, false, ["verify"]);
    keyId = await keyIdFor(publicKey);
  } catch {
    return fail("The public key could not be read.", void 0, 0);
  }
  let prev = null;
  for (const [i, r] of records.entries()) {
    if (prev && r.seq !== prev.seq + 1) return fail("Records are out of order or missing.", r, i);
    if (r.prevHash !== (prev ? prev.hash : GENESIS_HASH)) return fail("A record does not link to the one before it.", r, i);
    if (r.keyId !== keyId) return fail("A record was signed by a different key.", r, i);
    if (await sha256Hex(canonicalJson(recordBody(r))) !== r.hash) return fail("A record was changed after it was written.", r, i);
    let good = false;
    try {
      good = await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64(r.signature), utf8(r.hash));
    } catch {
      good = false;
    }
    if (!good) return fail("A signature does not match.", r, i);
    prev = r;
  }
  return { ok: true, count: records.length, head: prev ? prev.hash : GENESIS_HASH };
}

// test/design-fixture.ts
var DESIGN_RECORDS = [
  { seq: 41, type: "AGENT_TURN", what: "Draft written from the incident log", who: "Ikenna · Writer · driver model" },
  { seq: 42, type: "TOOL_CALL", what: "fs.read incident-log.md", who: "June · Red-teamer" },
  { seq: 43, type: "TOOL_RESULT", what: "Three findings, ranked by harm", who: "June · planner model loaded from SSD" },
  { seq: 44, type: "MODEL_RECEIPT", what: "Planner unloaded", who: "Router" },
  { seq: 45, type: "AGENT_TURN", what: "Paragraph one edited", who: "Kaveri · Editor · driver model" },
  { seq: 46, type: "TOOL_CALL", what: "mail.send proposed", who: "Kaveri · held by policy" }
];
var DESIGN_LAST = {
  held: { seq: 47, type: "HELD", what: "Waiting for your approval", who: "Policy · external send" },
  approved: { seq: 47, type: "TOOL_RESULT", what: "Sent. Receipt signed.", who: "You approved · mail.send" },
  editing: { seq: 47, type: "HELD", what: "You are editing the card", who: "Nothing has been sent" },
  rolled: { seq: 47, type: "CHECKPOINT", what: "Restored the draft from #41", who: "You rolled back · nothing sent" }
};
var DESIGN_INTENT = "Explain Tuesday's outage to customers";
var DESIGN_BRAINS = ["MiniCPM5-2B", "Qwen 3", "32B MoE"];
var DESIGN_LINE = ["Ikenna", "June", "Kaveri"];
var DESIGN_WATCHERS = ["Incident folder", "Build", "Inbox"];
var DESIGN_CARD_TITLE = "Send the explainer to the customer list";
var DESIGN_CAST = [
  "June Mott",
  "Mateo Quispe Mamani",
  "Kaveri Raghunathan",
  "Dev Brooks",
  "Ikenna Nwachukwu",
  "Maren Lindholm"
];
var DESIGN_PROFESSIONS = ["Writer", "Editor", "Critic", "Researcher", "Red-teamer", "Architect"];

// test/contract-suite.ts
var pick = (r) => ({
  seq: r.seq,
  type: r.type,
  what: r.what,
  who: r.who
});
function runHostContract(name, make) {
  describe(`ScottHost contract: ${name}`, () => {
    it("serves the design workspace", async () => {
      const { host } = await make();
      const ws = await host.getWorkspace();
      expect(ws.intent.title).toBe(DESIGN_INTENT);
      expect(ws.brains.map((b) => b.model)).toEqual(DESIGN_BRAINS);
      expect(ws.brains.map((b) => b.slot)).toEqual(["watcher", "driver", "planner"]);
      expect(ws.line.map((m) => m.name)).toEqual(DESIGN_LINE);
      expect(ws.line.at(-1)?.state).toBe("waiting");
      expect(ws.watchers.map((w) => w.name)).toEqual(DESIGN_WATCHERS);
      expect(ws.level).toBe("risk");
      expect(ws.cards).toHaveLength(1);
      expect(ws.cards[0]?.title).toBe(DESIGN_CARD_TITLE);
      expect(ws.cards[0]?.status).toBe("held");
      for (const side of [ws.cards[0].before, ws.cards[0].after])
        for (const h of side.highlights) expect(side.text).toContain(h);
    });
    it("serves records #41 to #46 newest first, with #47 held and unsigned", async () => {
      const { host } = await make();
      const t = await host.getTimeline();
      expect(t.records.map(pick)).toEqual([...DESIGN_RECORDS].reverse());
      expect(t.pending && pick(t.pending)).toEqual(DESIGN_LAST.held);
      for (const r of t.records) {
        expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(r.signature.length).toBeGreaterThan(80);
      }
    });
    it("verifies the sample chain", async () => {
      const { host } = await make();
      const check = await host.verifyChain();
      const t = await host.getTimeline();
      expect(check).toMatchObject({ ok: true, count: 6, head: t.records[0].hash });
      const own = await verifyRecords([...t.records].reverse(), check.publicKey);
      expect(own.ok).toBe(true);
    });
    it("approve writes the design #47 and closes the card", async () => {
      const { host } = await make();
      const res = await host.decide("send-explainer", "approve");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.card.status).toBe("approved");
      expect(res.record && pick(res.record)).toEqual(DESIGN_LAST.approved);
      expect(res.pending).toBeNull();
      const t = await host.getTimeline();
      expect(pick(t.records[0])).toEqual(DESIGN_LAST.approved);
      expect(t.pending).toBeNull();
      expect(await host.verifyChain()).toMatchObject({ ok: true, count: 7 });
      const again = await host.decide("send-explainer", "approve");
      expect(again.ok).toBe(false);
      expect((await host.verifyChain()).count).toBe(7);
    });
    it("roll back writes the design #47 checkpoint", async () => {
      const { host } = await make();
      const res = await host.decide("send-explainer", "rollback");
      expect(res.ok && res.record && pick(res.record)).toEqual(DESIGN_LAST.rolled);
      expect(res.ok && res.card.status).toBe("rolled");
      expect(await host.verifyChain()).toMatchObject({ ok: true, count: 7 });
      expect((await host.decide("send-explainer", "approve")).ok).toBe(false);
    });
    it("edit signs nothing and keeps the card open", async () => {
      const { host } = await make();
      const res = await host.decide("send-explainer", "edit");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.record).toBeNull();
      expect(res.card.status).toBe("editing");
      expect(res.pending && pick(res.pending)).toEqual(DESIGN_LAST.editing);
      expect((await host.verifyChain()).count).toBe(6);
      const after = await host.decide("send-explainer", "approve");
      expect(after.ok && after.record?.seq).toBe(47);
    });
    it("refuses unknown cards and decisions", async () => {
      const { host } = await make();
      expect((await host.decide("no-such-card", "approve")).ok).toBe(false);
      expect((await host.decide("send-explainer", "send-now")).ok).toBe(false);
      expect((await host.verifyChain()).count).toBe(6);
    });
    it("records cannot be changed through what the host returns", async () => {
      const { host } = await make();
      const t = await host.getTimeline();
      t.records[0].what = "changed by a caller";
      const again = await host.getTimeline();
      expect(again.records[0].what).toBe(DESIGN_RECORDS.at(-1).what);
      expect((await host.verifyChain()).ok).toBe(true);
    });
    it("detects a record changed in storage", async (ctx) => {
      const subject = await make();
      if (!subject.tamper) return ctx.skip();
      subject.tamper(43, "what", "Two findings, ranked by harm");
      const check = await subject.host.verifyChain();
      expect(check.ok).toBe(false);
      expect(check.badSeq).toBe(43);
    });
    it("sets the approval level and refuses unknown ones", async () => {
      const { host } = await make();
      expect(await host.setApprovalLevel("always")).toBe("always");
      expect((await host.getWorkspace()).level).toBe("always");
      await expect(host.setApprovalLevel("never")).rejects.toThrow();
      expect((await host.getWorkspace()).level).toBe("always");
    });
    it("a new intent is a signed record", async () => {
      const { host } = await make();
      const r = await host.setIntent("  Draft the board-fix note for the team  ");
      expect(r).toMatchObject({ seq: 47, type: "INTENT", who: "You" });
      expect((await host.getWorkspace()).intent.title).toBe("Draft the board-fix note for the team");
      expect((await host.getTimeline()).pending?.seq).toBe(48);
      expect(await host.verifyChain()).toMatchObject({ ok: true, count: 7 });
      await expect(host.setIntent("   ")).rejects.toThrow();
      await expect(host.setIntent("x".repeat(281))).rejects.toThrow();
    });
    it("serves the design cast", async () => {
      const { host } = await make();
      const cast = await host.listCast();
      expect(cast.agents.map((a) => a.name)).toEqual(DESIGN_CAST);
      expect(cast.professions.map((p) => p.name)).toEqual(DESIGN_PROFESSIONS);
      expect(cast.brains).toHaveLength(3);
      for (const a of cast.agents) {
        expect(a.trust).toBeGreaterThanOrEqual(0);
        expect(a.trust).toBeLessThanOrEqual(1);
        expect(cast.professions.some((p) => p.id === a.card)).toBe(true);
      }
    });
    it("swaps a profession card when the host offers it", async (ctx) => {
      const { host } = await make();
      if (!host.swapCard) return ctx.skip();
      const a = await host.swapCard("june-mott", "critic");
      expect(a.card).toBe("critic");
      expect((await host.listCast()).agents.find((x) => x.id === "june-mott")?.card).toBe("critic");
      await expect(host.swapCard("june-mott", "astronaut")).rejects.toThrow();
      await expect(host.swapCard("nobody", "critic")).rejects.toThrow();
    });
    it("branches from an earlier step when the host offers it", async (ctx) => {
      const { host } = await make();
      if (!host.branchFrom) return ctx.skip();
      const r = await host.branchFrom(41);
      expect(r).toMatchObject({ seq: 47, type: "CHECKPOINT", what: "Branched from #41" });
      await expect(host.branchFrom(12)).rejects.toThrow();
      expect((await host.verifyChain()).ok).toBe(true);
    });
    it("pushes events to subscribers until they leave", async (ctx) => {
      const { host } = await make();
      if (!host.subscribe) return ctx.skip();
      const seen = [];
      const stop = host.subscribe(void 0, (e) => seen.push(e.kind));
      await host.decide("send-explainer", "edit");
      await vi.waitFor(() => expect(seen).toContain("pending"));
      stop();
      const before = seen.length;
      await host.decide("send-explainer", "approve");
      await new Promise((r) => setTimeout(r, 100));
      expect(seen.length).toBe(before);
    });
  });
}
export {
  runHostContract
};
