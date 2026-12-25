/* Scott OS component, for a browser bundler. Built by component/scripts/vendor-kit.mjs; do not edit, rebuild instead. */

// src/contract.ts
var APPROVAL_LEVELS = ["always", "risk", "auto"];
var DECISIONS = ["approve", "edit", "rollback"];
var PROPOSAL_LIMITS = { title: 120, summary: 500, text: 4e3, recipients: 200, checks: 10, check: 200, agent: 60 };
var MAX_INTENT_LENGTH = 280;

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
function toBase64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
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
var shortHash = (hash) => hash.replace(/^0x/, "").slice(0, 6);
async function createSigner() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
    "sign",
    "verify"
  ]);
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const publicKey = toBase64(raw);
  return {
    keyId: await keyIdFor(publicKey),
    publicKey,
    async sign(message2) {
      return toBase64(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, utf8(message2)));
    }
  };
}
async function generateSignerKey() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d };
}
async function signerFromKey(jwk) {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.x || !jwk.d) throw new Error("That is not an Ed25519 private key.");
  const privateKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d }, { name: "Ed25519" }, false, ["sign"]);
  const publicKey = toBase64(fromBase64(jwk.x.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(jwk.x.length / 4) * 4, "=")));
  return {
    keyId: await keyIdFor(publicKey),
    publicKey,
    async sign(message2) {
      return toBase64(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, utf8(message2)));
    }
  };
}
async function keyIdFor(publicKey) {
  return (await sha256Hex(publicKey)).slice(0, 16);
}
function recordBody(r) {
  return { seq: r.seq, type: r.type, what: r.what, who: r.who, at: r.at, prevHash: r.prevHash, keyId: r.keyId };
}
async function sealRecord(draft, previous, signer, at, firstSeq = 1) {
  const body = recordBody({
    seq: previous ? previous.seq + 1 : firstSeq,
    type: draft.type,
    what: draft.what,
    who: draft.who,
    at,
    prevHash: previous ? previous.hash : GENESIS_HASH,
    keyId: signer.keyId
  });
  const hash = await sha256Hex(canonicalJson(body));
  return { ...body, hash, signature: await signer.sign(hash) };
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

// src/memory/sample.ts
var SAMPLE_PROJECT = "outage-explainer";
var SAMPLE_FIRST_SEQ = 41;
var sampleBrains = () => [
  {
    slot: "watcher",
    label: "Watcher",
    castLabel: "Watcher",
    model: "MiniCPM5-2B",
    detail: "1.56 GB · always on",
    residency: "always on",
    loaded: true,
    size: "1 to 2B",
    use: "Triggers, sorting, routing."
  },
  {
    slot: "driver",
    label: "Driver",
    castLabel: "Daily driver",
    model: "Qwen 3",
    detail: "in memory",
    residency: "in memory",
    loaded: true,
    size: "7 to 12B",
    use: "Chat, writing, code help."
  },
  {
    slot: "planner",
    label: "Planner",
    castLabel: "Planner",
    model: "32B MoE",
    detail: "on SSD · loads on demand",
    residency: "on SSD",
    loaded: false,
    size: "20 to 32B",
    use: "Loaded for plans and checks, then unloaded."
  }
];
var sampleWorkspace = () => ({
  intent: {
    title: "Explain Tuesday's outage to customers",
    detail: "Plain language, no blame, one clear statement of what changed. Nothing leaves this machine until I approve it."
  },
  constraints: [
    { text: "Local models only", tone: "good" },
    { text: "Every claim sourced from the incident log", tone: "good" },
    { text: "External sends held for approval", tone: "attention" }
  ],
  line: [
    { agentId: "ikenna-nwachukwu", name: "Ikenna", role: "Writer", state: "done" },
    { agentId: "june-mott", name: "June", role: "Red-teamer", state: "done" },
    { agentId: "kaveri-raghunathan", name: "Kaveri", role: "Editor", state: "waiting" }
  ],
  watchers: [
    { name: "Incident folder", state: "quiet", tone: "quiet" },
    { name: "Build", state: "passed", tone: "good" },
    { name: "Inbox", state: "1 report", tone: "attention" }
  ],
  brains: sampleBrains(),
  level: "risk",
  canvas: { path: "projects/outage-explainer/" },
  cards: [
    {
      id: "send-explainer",
      kind: "external-send",
      title: "Send the explainer to the customer list",
      summary: "Kaveri's edit of paragraph one. One change, reversible until sent.",
      before: {
        label: "Before · Ikenna's draft",
        text: "On Tuesday our systems experienced an unexpected disruption which may have impacted some users in certain circumstances. We sincerely apologise for any inconvenience.",
        highlights: ["in certain circumstances", "sincerely apologise for any inconvenience"]
      },
      after: {
        label: "After · Kaveri's edit",
        text: "On Tuesday the gateway returned errors for some requests. A ground-return fault on one board caused it. It is fixed, and the board now has its own return path. We are sorry.",
        highlights: ["A ground-return fault on one board caused it. It is fixed, and the board now has its own return path."]
      },
      checks: ["Checked by June: no claim without a source"],
      recipients: "[YOUR LIST]",
      status: "held",
      draftSeq: 41,
      pocket: {
        title: "Send the outage explainer",
        before: "Our systems experienced an unexpected disruption which may have impacted some users.",
        after: "The gateway returned errors for some requests. A ground-return fault caused it. It is fixed.",
        byline: "Written by Ikenna, checked by June, edited by Kaveri."
      }
    }
  ],
  notes: [
    {
      id: "red-team",
      kind: "findings",
      title: "Red-team findings",
      byline: "June · Red-teamer",
      lines: [
        { text: '"May have impacted" hides who was affected. Held.' },
        { text: "No cause stated in the draft. Fixed in the edit." },
        { text: "Apology precedes the facts. Reordered." }
      ],
      footer: "Ranked by harm. Two parts of the draft held up."
    },
    {
      id: "kaveri-memory",
      kind: "memory",
      title: "What Kaveri remembers",
      byline: "Memory · sharp",
      lines: [
        { text: 'Vaughn Scott told me: "You were right about the ground return, I rerouted it and the resets stopped."' },
        { text: 'I answered: "Okay."', quiet: true }
      ],
      footer: "Recalled because this draft names the same fault."
    }
  ],
  away: [
    { name: "Build watcher", state: "passed", tone: "good", detail: "Tests ran after the board fix. All clear." },
    { name: "Inbox watcher", state: "1 report", tone: "attention", detail: "Customer asked about Tuesday. Reply held." },
    { name: "Sleep", state: "last night", tone: "quiet", detail: "Mateo's trust in you rose one step." }
  ],
  device: { label: "Pocket SSD connected", ok: true }
});
var sampleRecords = () => [
  { type: "AGENT_TURN", what: "Draft written from the incident log", who: "Ikenna · Writer · driver model" },
  { type: "TOOL_CALL", what: "fs.read incident-log.md", who: "June · Red-teamer" },
  { type: "TOOL_RESULT", what: "Three findings, ranked by harm", who: "June · planner model loaded from SSD" },
  { type: "MODEL_RECEIPT", what: "Planner unloaded", who: "Router" },
  { type: "AGENT_TURN", what: "Paragraph one edited", who: "Kaveri · Editor · driver model" },
  { type: "TOOL_CALL", what: "mail.send proposed", who: "Kaveri · held by policy" }
];
var sampleProfessions = () => [
  { id: "writer", name: "Writer" },
  { id: "editor", name: "Editor" },
  { id: "critic", name: "Critic" },
  { id: "researcher", name: "Researcher" },
  { id: "red-teamer", name: "Red-teamer" },
  { id: "architect", name: "Architect" }
];
var sampleCast = () => [
  {
    id: "june-mott",
    name: "June Mott",
    mark: "JM",
    from: "Spring Valley, Nevada",
    mind: "Models any mind as a strategy and finds where stated reasons and real drivers part.",
    card: "red-teamer",
    brain: "planner",
    trust: 0.3,
    note: "Lowest of the nine. Keeps a pencil ledger on everyone.",
    accent: { tint: "#2A2416", ink: "#F2C76B" }
  },
  {
    id: "mateo-quispe-mamani",
    name: "Mateo Quispe Mamani",
    mark: "MQ",
    from: "Pomata, now Lima",
    mind: "Sees inside machines. Talks very little and answers by fixing the thing.",
    card: "architect",
    brain: "driver",
    trust: 0.55,
    note: "Rose after three working sessions on a detector board.",
    accent: { tint: "#14241C", ink: "#7FE0A6" }
  },
  {
    id: "kaveri-raghunathan",
    name: "Kaveri Raghunathan",
    mark: "KR",
    from: "Madurai, now Chennai",
    mind: "Hears structure in everything and hears when it goes flat.",
    card: "editor",
    brain: "driver",
    trust: 0.5,
    note: "Not yet tested. Has not placed your raga.",
    accent: { tint: "#172032", ink: "#A9C8FF" }
  },
  {
    id: "dev-brooks",
    name: "Dev Brooks",
    mark: "DB",
    from: "Atlanta, now Oakland",
    mind: "Tests everything on a cracked phone on a night bus. Asks what it is for and who it is for.",
    card: "critic",
    brain: "watcher",
    trust: 0.62,
    note: "Highest of the nine at first meeting.",
    accent: { tint: "#241A24", ink: "#E3B5E8" }
  },
  {
    id: "ikenna-nwachukwu",
    name: "Ikenna Nwachukwu",
    mark: "IN",
    from: "Enugu, now Lagos",
    mind: "Words have tastes and counts. Talks too much and knows it.",
    card: "writer",
    brain: "driver",
    trust: 0.5,
    note: "Not yet tested.",
    accent: { tint: "#24201A", ink: "#E8C9A0" }
  },
  {
    id: "maren-lindholm",
    name: "Maren Lindholm",
    mark: "ML",
    from: "Copenhagen, now Tokyo",
    mind: "Looks for a long time. Judges nothing until the coffee beside it has gone cold.",
    card: "critic",
    brain: "planner",
    trust: 0.5,
    note: "Not yet tested. Said: show me tomorrow.",
    accent: { tint: "#1E2124", ink: "#D2D6DC" }
  }
];

// src/memory/host.ts
var copy = (v) => structuredClone(v);
async function createMemoryHost(options = {}) {
  const now = options.now ?? (() => (/* @__PURE__ */ new Date()).toISOString());
  const signer = options.signer ?? await createSigner();
  const firstSeq = options.restore?.state.firstSeq ?? (options.empty ? 1 : SAMPLE_FIRST_SEQ);
  const listeners = /* @__PURE__ */ new Set();
  const emit = (e) => {
    for (const l of [...listeners]) l(copy(e));
  };
  const store = {
    workspace: sampleWorkspace(),
    records: [],
    pending: null,
    agents: sampleCast(),
    professions: sampleProfessions(),
    signer
  };
  if (options.restore) {
    const { state, records } = copy(options.restore);
    Object.assign(store, { workspace: state.workspace, pending: state.pending, agents: state.agents, professions: state.professions });
    store.records = records;
  } else if (options.empty) {
    store.workspace.cards = [];
    store.workspace.notes = [];
    await saved();
  } else {
    for (const draft of sampleRecords()) await append(draft);
    const card = store.workspace.cards[0];
    store.pending = {
      seq: nextSeq(),
      type: "HELD",
      what: "Waiting for your approval",
      who: "Policy · external send",
      cardId: card.id
    };
    await saved();
  }
  function nextSeq() {
    return (store.records.at(-1)?.seq ?? firstSeq - 1) + 1;
  }
  async function saved() {
    await options.persist?.state?.(
      copy({ workspace: store.workspace, pending: store.pending, agents: store.agents, professions: store.professions, firstSeq })
    );
  }
  let queue = Promise.resolve();
  function serial(fn) {
    return (...args) => {
      const run = queue.then(async () => {
        await options.beforeWrite?.();
        const result = await fn(...args);
        await saved();
        return result;
      });
      queue = run.catch(() => void 0);
      return run;
    };
  }
  async function append(draft) {
    const record = await sealRecord(draft, store.records.at(-1) ?? null, signer, now(), firstSeq);
    await options.persist?.record?.(copy(record));
    store.records.push(record);
    if (store.pending) store.pending.seq = nextSeq();
    emit({ kind: "timeline", record });
    return copy(record);
  }
  function findCard(cardId) {
    return store.workspace.cards.find((c) => c.id === cardId);
  }
  const host = {
    store,
    async getWorkspace() {
      return copy(store.workspace);
    },
    async getTimeline(_projectId, opts) {
      const after = opts?.after ?? -Infinity;
      const timeline = {
        records: store.records.filter((r) => r.seq > after).reverse(),
        pending: store.pending
      };
      return copy(timeline);
    },
    async verifyChain() {
      const result = await verifyRecords(store.records, signer.publicKey);
      return { ...result, keyId: signer.keyId, publicKey: signer.publicKey };
    },
    decide: serial(async (cardId, decision) => {
      if (!DECISIONS.includes(decision)) return { ok: false, reason: "Unknown decision." };
      const card = findCard(cardId);
      if (!card) return { ok: false, reason: "That card is not on this workspace." };
      if (card.status === "approved" || card.status === "rolled")
        return { ok: false, reason: "This card is already closed." };
      let record = null;
      if (decision === "edit") {
        card.status = "editing";
        store.pending = {
          seq: nextSeq(),
          type: "HELD",
          what: "You are editing the card",
          who: "Nothing has been sent",
          cardId: card.id
        };
      } else {
        store.pending = null;
        if (decision === "approve") {
          card.status = "approved";
          record = await append({ type: "TOOL_RESULT", what: "Sent. Receipt signed.", who: "You approved · mail.send" });
        } else {
          card.status = "rolled";
          record = await append({
            type: "CHECKPOINT",
            what: `Restored the draft from #${card.draftSeq}`,
            who: "You rolled back · nothing sent"
          });
        }
      }
      if (!store.pending) {
        const next = store.workspace.cards.find((c) => c.status === "held" && c.id !== card.id);
        if (next) store.pending = { seq: nextSeq(), type: "HELD", what: "Waiting for your approval", who: "Policy · external send", cardId: next.id };
      }
      emit({ kind: "pending", pending: store.pending });
      emit({ kind: "workspace" });
      return { ok: true, card: copy(card), record, pending: copy(store.pending) };
    }),
    setIntent: serial(async (text) => {
      const clean = typeof text === "string" ? text.trim() : "";
      if (!clean) throw new Error("Say what you want first.");
      if (clean.length > MAX_INTENT_LENGTH) throw new Error(`Keep the intent under ${MAX_INTENT_LENGTH} characters.`);
      store.workspace.intent = { ...store.workspace.intent, title: clean };
      const record = await append({ type: "INTENT", what: `Intent set: ${clean}`, who: "You" });
      emit({ kind: "workspace" });
      return record;
    }),
    setApprovalLevel: serial(async (level) => {
      if (!APPROVAL_LEVELS.includes(level)) throw new Error("Unknown approval level.");
      store.workspace.level = level;
      emit({ kind: "workspace" });
      return level;
    }),
    async listCast() {
      return copy({ agents: store.agents, professions: store.professions, brains: store.workspace.brains });
    },
    subscribe(_projectId, onEvent) {
      listeners.add(onEvent);
      return () => {
        listeners.delete(onEvent);
      };
    },
    branchFrom: serial(async (seq) => {
      if (!store.records.some((r) => r.seq === seq)) throw new Error(`There is no record #${seq}.`);
      return append({ type: "CHECKPOINT", what: `Branched from #${seq}`, who: "You" });
    }),
    swapCard: serial(async (agentId, professionId) => {
      const agent = store.agents.find((a) => a.id === agentId);
      if (!agent) throw new Error("That agent is not in the cast.");
      if (!store.professions.some((p) => p.id === professionId)) throw new Error("That profession card does not exist.");
      agent.card = professionId;
      emit({ kind: "cast" });
      return copy(agent);
    }),
    proposeCard: serial(async (proposal) => {
      const p = cleanProposal(proposal);
      const seq = nextSeq();
      const card = {
        id: `card-${seq}`,
        kind: "external-send",
        title: p.title,
        summary: p.summary,
        before: { label: "Before", text: p.before, highlights: [] },
        after: { label: "After", text: p.after, highlights: [] },
        checks: p.checks,
        recipients: p.recipients,
        status: "held",
        draftSeq: seq,
        pocket: { title: p.title, before: p.before, after: p.after, byline: `Proposed by ${p.agent}.` }
      };
      const record = await append({
        type: "HELD",
        what: `Held for your say: ${p.title}`,
        who: `${p.agent} · proposed, nothing sent${store.workspace.level === "auto" ? " (held at Auto too)" : ""}`
      });
      store.workspace.cards.push(card);
      if (!store.pending)
        store.pending = { seq: nextSeq(), type: "HELD", what: "Waiting for your approval", who: "Policy · external send", cardId: card.id };
      emit({ kind: "pending", pending: store.pending });
      emit({ kind: "workspace" });
      return { card: copy(card), record };
    }),
    async openFolder(agentId) {
      if (!store.agents.some((a) => a.id === agentId)) throw new Error("That agent is not in the cast.");
    }
  };
  return host;
}
function cleanProposal(raw) {
  const L = PROPOSAL_LIMITS;
  if (!raw || typeof raw !== "object") throw new Error("Send the proposal as an object.");
  const text = (v, name, max, required = true) => {
    if (v === void 0 && !required) return "";
    if (typeof v !== "string") throw new Error(`${name} must be text.`);
    const t = v.trim();
    if (required && !t) throw new Error(`${name} is missing.`);
    if (t.length > max) throw new Error(`Keep ${name} under ${max} characters.`);
    return t;
  };
  const checks = raw.checks ?? [];
  if (!Array.isArray(checks) || checks.length > L.checks) throw new Error(`Send up to ${L.checks} checks as a list.`);
  return {
    title: text(raw.title, "title", L.title),
    summary: text(raw.summary, "summary", L.summary),
    before: text(raw.before, "before", L.text),
    after: text(raw.after, "after", L.text),
    recipients: text(raw.recipients, "recipients", L.recipients),
    checks: checks.map((c, i) => text(c, `check ${i + 1}`, L.check)),
    agent: text(raw.agent, "agent", L.agent, false) || "An agent"
  };
}

// src/ui/CastView.tsx
import { useState as useState2 } from "react";

// src/fraymus/fraymus.js
var TRADES = {
  grocer: ["#2f5d43", "#24482f", "#fbeecb", "#3c7a4f", "#f8efda", "#f1e6cc", "#3f7a55"],
  bakery: ["#b9643a", "#8e4526", "#ffeccb", "#d98a4a", "#faf0dc", "#f8e3c0", "#c98352"],
  cafe: ["#23525c", "#183b43", "#ffe7b8", "#2f7f86", "#f6ead2", "#e9dcc4", "#2f6b70"],
  noodles: ["#9c2a22", "#7a1c18", "#ffd98a", "#c2352c", "#f4c25a", "#f0d2a4", "#8a2c22"],
  clothes: ["#2a2a38", "#20202c", "#f8ead4", "#f0e2cc", "#e07a5a", "#f5ece0", "#e3c4ae"],
  gadgets: ["#e9ecec", "#12303a", "#8ff0e2", null, null, "#e8eef0", "#2f7f96"],
  books: ["#2b3a63", "#1f2a4a", "#f6d998", "#2f4478", "#f2e6cc", "#e9d8b4", "#5a3b2a"],
  records: ["#4a2a55", "#341c3d", "#ffc46e", null, null, "#d9b48f", "#5c3466"],
  toys: ["#e2a22c", "#c2452f", "#fff4d4", "#e4573d", "#f6c84a", "#faecc8", "#3f8fa0"],
  hardware: ["#c25e28", "#33383f", "#ffc55a", "#d97a34", "#f4ead6", "#e4dccb", "#5a646b"],
  bikes: ["#2d6a78", "#f0b83a", "#23303a", null, null, "#e2e4de", "#2d6a78"],
  florist: ["#6d8f63", "#4e6d49", "#fff4e2", "#e9a0b0", "#fbf3e6", "#f4efe0", "#8fae7f"],
  chemist: ["#2c7f78", "#f5f2e8", "#1f6a62", "#4aa79a", "#faf6ec", "#f3f4ee", "#7fc2b4"],
  barber: ["#9a3330", "#28344e", "#ffeccb", "#c2453d", "#f8f0e0", "#efe0c4", "#2f4a6e"],
  laundry: ["#5fa7b8", "#f6f2e6", "#2f7486", "#7fc3d0", "#faf6ec", "#eef3f0", "#9fd0d8"],
  gym: ["#33363f", "#f0b22e", "#22252e", null, null, "#d9d6cf", "#3a3f4a"],
  arcade: ["#35235c", "#1c1238", "#ff8ad0", null, null, "#43306e", "#271a49"],
  gallery: ["#f0ede6", "#f4f1ea", "#2a2a33", null, null, "#f8f6f1", "#e9e5dc"],
  atelier: ["#7a5a86", "#523a5e", "#ffe2b0", "#a884b4", "#f7ecd9", "#efdcc0", "#b27a5a"]
};
var bright = (h) => [1, 3, 5].reduce((s, i, n) => s + parseInt(h.slice(i, i + 2), 16) * [0.3, 0.59, 0.11][n], 0);
var shop = (kind) => {
  const [wood, back, name, a, b, wall, base] = TRADES[kind] ?? TRADES.atelier;
  return `--in:${bright(wall) > 130 ? "#2a2340" : "#fff1d6"};--glow:${bright(wall) > 130 ? "#fff6df" : wall};--wood:${wood};--back:${back};--name:${name};--a:${a ?? wood};--b:${b ?? back};--wall:${wall};--base:${base}`;
};
var PI = Math.PI;
var { sin, cos } = Math;
var shopStyle = (kind) => Object.fromEntries(shop(kind).split(";").map((p) => p.split(/:(.*)/s).slice(0, 2)));
var line = (x, ...p) => {
  x.beginPath();
  p.forEach(([a, b], i) => x[i ? "lineTo" : "moveTo"](a, b));
  x.stroke();
};
var dot = (x, a, b, r) => {
  x.beginPath();
  x.arc(a, b, r, 0, 7);
  x.fill();
};
var ring = (x, a, b, r) => {
  x.beginPath();
  x.arc(a, b, r, 0, 7);
  x.stroke();
};
var ICONS = {
  grocer: (x) => {
    dot(x, 108, 140, 40);
    dot(x, 148, 140, 40);
    line(x, [128, 108], [138, 74]);
    x.beginPath();
    x.ellipse(160, 82, 24, 11, -0.4, 0, 7);
    x.fill();
  },
  bakery: (x) => {
    x.beginPath();
    x.ellipse(128, 134, 70, 42, 0, 0, 7);
    x.fill();
    x.strokeStyle = "#a8542f";
    for (const a of [-32, 0, 32]) line(x, [118 + a, 154], [138 + a, 114]);
  },
  cafe: (x) => {
    x.fillRect(80, 112, 80, 58);
    dot(x, 120, 168, 34);
    ring(x, 166, 138, 20);
    for (const a of [100, 124, 148]) line(x, [a, 92], [a + 6, 78], [a, 64]);
  },
  noodles: (x) => {
    x.beginPath();
    x.arc(128, 126, 62, 0, PI);
    x.fill();
    x.fillRect(96, 184, 64, 12);
    line(x, [100, 112], [186, 58]);
    line(x, [120, 112], [196, 72]);
  },
  clothes: (x) => {
    line(x, [128, 88], [128, 74], [142, 62]);
    line(x, [128, 92], [64, 146], [192, 146], [128, 92]);
  },
  gadgets: (x) => {
    x.strokeRect(92, 64, 72, 126);
    dot(x, 128, 172, 8);
    line(x, [110, 130], [122, 104], [134, 140], [146, 116]);
  },
  books: (x) => {
    line(x, [128, 90], [128, 178], [66, 164], [66, 78], [128, 90], [190, 78], [190, 164], [128, 178]);
  },
  records: (x) => {
    dot(x, 128, 128, 72);
    x.fillStyle = x.strokeStyle = "#4a2a55";
    dot(x, 128, 128, 26);
    x.lineWidth = 4;
    ring(x, 128, 128, 46);
    ring(x, 128, 128, 58);
    x.fillStyle = "#fff3d6";
    dot(x, 128, 128, 7);
  },
  toys: (x) => {
    x.beginPath();
    x.moveTo(128, 60);
    x.lineTo(180, 120);
    x.lineTo(128, 180);
    x.lineTo(76, 120);
    x.fill();
    line(x, [128, 180], [144, 196], [124, 206]);
  },
  bikes: (x) => {
    ring(x, 84, 148, 32);
    ring(x, 172, 148, 32);
    line(x, [84, 148], [112, 100], [152, 100], [172, 148]);
    line(x, [112, 100], [132, 148], [152, 100]);
  },
  hardware: (x) => {
    x.save();
    x.translate(128, 128);
    x.rotate(0.7);
    x.fillRect(-10, -40, 20, 112);
    x.fillRect(-46, -66, 92, 32);
    x.restore();
  },
  florist: (x) => {
    for (let k = 0; k < 6; k++) dot(x, 128 + cos(k * PI / 3) * 34, 104 + sin(k * PI / 3) * 34, 19);
    line(x, [128, 140], [128, 200]);
    x.fillStyle = "#e9a0b0";
    dot(x, 128, 104, 17);
  },
  chemist: (x) => {
    x.beginPath();
    x.arc(122, 126, 52, 0, PI);
    x.fill();
    x.fillRect(92, 180, 60, 12);
    line(x, [118, 112], [178, 58]);
  },
  barber: (x) => {
    ring(x, 92, 168, 20);
    ring(x, 164, 168, 20);
    line(x, [102, 150], [160, 66]);
    line(x, [154, 150], [96, 66]);
  },
  laundry: (x) => {
    x.strokeRect(74, 66, 108, 124);
    ring(x, 128, 138, 36);
    dot(x, 92, 84, 6);
  },
  gym: (x) => {
    line(x, [70, 128], [186, 128]);
    x.lineWidth = 24;
    line(x, [84, 98], [84, 158]);
    line(x, [172, 98], [172, 158]);
  },
  arcade: (x) => {
    x.fillRect(76, 158, 104, 30);
    line(x, [128, 156], [128, 100]);
    dot(x, 128, 88, 26);
  },
  gallery: (x) => {
    x.strokeRect(68, 76, 120, 104);
    line(x, [84, 164], [116, 116], [136, 144], [152, 122], [174, 164]);
    dot(x, 156, 100, 8);
  },
  atelier: (x) => {
    x.beginPath();
    x.moveTo(108, 70);
    x.lineTo(148, 70);
    x.lineTo(142, 92);
    x.quadraticCurveTo(186, 130, 150, 190);
    x.lineTo(106, 190);
    x.quadraticCurveTo(70, 130, 114, 92);
    x.fill();
  }
};
var made = /* @__PURE__ */ new Map();
function sign(kind) {
  if (made.has(kind)) return made.get(kind);
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = globalThis.CanvasRenderingContext2D && c.getContext("2d");
  if (!x) return "";
  const wood = (TRADES[kind] ?? TRADES.atelier)[0];
  x.fillStyle = wood === "#e9ecec" || wood === "#f0ede6" ? "#2f5f6e" : wood;
  x.beginPath();
  x.arc(128, 128, 124, 0, 7);
  x.fill();
  x.strokeStyle = "#fff3d6";
  x.lineWidth = 8;
  x.beginPath();
  x.arc(128, 128, 112, 0, 7);
  x.stroke();
  x.fillStyle = x.strokeStyle = "#fff3d6";
  x.lineWidth = 12;
  x.lineCap = x.lineJoin = "round";
  (ICONS[kind] ?? ICONS.atelier)(x);
  const u = c.toDataURL();
  made.set(kind, u);
  return u;
}

// src/ui/look.tsx
import { useSyncExternalStore } from "react";
import { jsx } from "react/jsx-runtime";
function usePageLight() {
  return useSyncExternalStore(
    (changed) => {
      const seen = new MutationObserver(changed);
      seen.observe(document.documentElement, { attributes: true, attributeFilter: ["data-light"] });
      return () => seen.disconnect();
    },
    () => document.documentElement.dataset.light === "day" ? "day" : "night",
    () => "night"
  );
}
var LOOK_CSS = `
.scott-os { --ground: #100d1e; --sheet: #17142a; --sheet-2: #241f3d; --line: #3c3560; --text: #fff1d6; --soft: #c9bfd8; --mark: #f2a65a; --good: #a9dc76; --bad: #ffa99a; --info: #a9c6f5; color-scheme: dark; font-variant-numeric: tabular-nums }
.scott-os[data-light=day] { --ground: #f3e7cd; --sheet: #fbf3e0; --sheet-2: #fffaf0; --line: #d9c6a4; --text: #2a2340; --soft: #655b7a; --mark: #8e4f1c; --good: #236a4e; --bad: #b8362a; --info: #2b4a86; color-scheme: light }
.scott-os .sos-board { --text: #fff1d6; --soft: #c9bfd8; --line: #3c3560; --mark: #f2a65a; --good: #a9dc76; --bad: #ffa99a; --sheet-2: #241f3d; color-scheme: dark }
.scott-os .sos-paper { --text: #2a2340; --soft: #655b7a; --line: #c9b48e; --mark: #8e4f1c; --good: #236a4e; --bad: #b8362a; --info: #2b4a86; --sheet-2: #fffaf0; background: #fbf3e0; color: #2a2340; box-shadow: 0 4px 12px #0003; color-scheme: light }
.scott-os .sos-plate { display: inline-block; width: fit-content; background: #17142a; color: #fff1d6; font: 700 24px/1 'Barlow Condensed', 'Arial Narrow', sans-serif; padding: 7px 14px 9px; margin: 5px; border-radius: 3px; box-shadow: 0 0 0 2px #f2a65a, 0 0 0 5px #17142a, 0 5px 14px #0006 }
.scott-os .sos-tape { position: relative } .scott-os .sos-tape::before { content: ''; position: absolute; top: -6px; left: 50%; width: 44px; height: 13px; margin-left: -22px; background: #b9a3d0a0 }
.scott-os .sos-slip { position: relative; margin-top: 7px } .scott-os .sos-slip::before { content: ''; position: absolute; left: 0; right: 0; top: -6px; height: 7px; background: conic-gradient(from 135deg at 50% 0, #fbf3e0 90deg, #0000 0) 0 0 / 12px 7px }
.scott-os .sos-awning { height: 22px; margin: 0 -4px; position: relative; z-index: 1; background: repeating-linear-gradient(90deg, var(--a) 0 16px, var(--b) 16px 32px); -webkit-mask: radial-gradient(circle at 8px 12px, #000 8.5px, #0000 9px) 0 0 / 16px 22px, linear-gradient(#000 0 0) 0 0 / 100% 13px no-repeat; mask: radial-gradient(circle at 8px 12px, #000 8.5px, #0000 9px) 0 0 / 16px 22px, linear-gradient(#000 0 0) 0 0 / 100% 13px no-repeat }
.scott-os .sos-sign { flex: none; border-radius: 50%; display: block }
.scott-os button { transition: transform .12s, background-color .12s } .scott-os button:not(:disabled):active { transform: translateY(2px) }
.scott-os button:not(:disabled):hover { filter: brightness(1.07) }
.scott-os :focus-visible { outline: 3px solid var(--mark); outline-offset: 2px }
.scott-os input::placeholder { color: #655b7a; opacity: 1 }
@media (prefers-reduced-motion: reduce) { .scott-os button { transition: none } }
`;
var TRADE = {
  writer: "books",
  editor: "barber",
  critic: "cafe",
  researcher: "chemist",
  "red-teamer": "hardware",
  architect: "atelier"
};
var tradeOf = (profession) => TRADE[profession.trim().toLowerCase().replaceAll(" ", "-")] ?? "gadgets";
function Sign({ trade, size }) {
  const picture = sign(trade);
  return picture ? /* @__PURE__ */ jsx("img", { className: "sos-sign", src: picture, width: size, height: size, alt: "" }) : null;
}

// src/ui/tokens.ts
var color = {
  page: "var(--ground)",
  panel: "var(--sheet)",
  surface: "var(--sheet-2)",
  border: "var(--line)",
  text: "var(--text)",
  textMuted: "var(--soft)",
  good: "var(--good)",
  attention: "var(--mark)",
  link: "var(--info)",
  danger: "var(--bad)",
  /* the city's own, the same day and night */
  board: "#17142a",
  boardRaised: "#241f3d",
  boardLine: "#3c3560",
  boardSoft: "#c9bfd8",
  cream: "#fff1d6",
  amber: "#f2a65a",
  amberEdge: "#a9642a",
  blue: "#5b8fd6",
  leaf: "#a9dc76",
  paper: "#fbf3e0",
  ink: "#2a2340",
  beforeBg: "#f6dfd0",
  beforeMark: "#efb9a2",
  afterBg: "#e0ead0",
  afterMark: "#b5d69b"
};
var font = {
  body: "Barlow, system-ui, -apple-system, 'Segoe UI', sans-serif",
  display: "'Barlow Condensed', 'Arial Narrow', Barlow, system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
};
var TOUCH = 44;
var toneColor = {
  good: color.good,
  attention: color.attention,
  quiet: color.textMuted,
  info: color.link
};
var recordTone = {
  AGENT_TURN: "#2b4a86",
  TOOL_CALL: "#2a2340",
  TOOL_RESULT: "#236a4e",
  MODEL_RECEIPT: "#5d5374",
  HELD: "#8e4f1c",
  CHECKPOINT: "#5d5374",
  INTENT: "#7a3680"
};
var statusStyle = {
  held: { label: "Held for approval", bg: "#f2a65a", fg: "#17142a", border: "#f2a65a" },
  approved: { label: "Approved · sent", bg: "#2b7656", fg: "#fff3d6", border: "#2b7656" },
  editing: { label: "Editing", bg: "#2b3a63", fg: "#fff3d6", border: "#5b8fd6" },
  rolled: { label: "Rolled back to draft", bg: "#57506f", fg: "#fff3d6", border: "#8d84a6" }
};
var lineStateLabel = {
  done: "done",
  working: "working",
  waiting: "waiting on you"
};
var eyebrow = {
  fontFamily: font.display,
  fontSize: 18,
  fontWeight: 600,
  lineHeight: 1.1,
  color: color.textMuted
};
function trustColor(trust) {
  return trust < 0.35 ? color.amber : trust < 0.6 ? color.blue : color.leaf;
}
var quietButton = {
  minHeight: TOUCH,
  padding: "0 16px 2px",
  border: `2px solid ${color.border}`,
  borderRadius: 4,
  background: "transparent",
  color: color.text,
  fontFamily: font.display,
  fontSize: 19,
  fontWeight: 600,
  cursor: "pointer"
};
var goButton = {
  ...quietButton,
  border: 0,
  background: color.amber,
  color: color.board,
  boxShadow: `0 3px 0 ${color.amberEdge}`
};

// src/ui/useCast.ts
import { useCallback, useEffect, useRef, useState } from "react";
function useCast(host, projectId) {
  const [cast, setCast] = useState(null);
  const [error, setError] = useState(null);
  const live = useRef(true);
  const reload = useCallback(async () => {
    try {
      const c = await host.listCast(projectId);
      if (live.current) {
        setCast(c);
        setError(null);
      }
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : "The host did not answer.");
    }
  }, [host, projectId]);
  useEffect(() => {
    live.current = true;
    void reload();
    const stop = host.subscribe?.(projectId, (e) => {
      if (e.kind === "cast") void reload();
    });
    return () => {
      live.current = false;
      stop?.();
    };
  }, [host, projectId, reload]);
  return { cast, error, reload };
}

// src/ui/CastView.tsx
import { jsx as jsx2, jsxs } from "react/jsx-runtime";
var off = (disabled) => disabled ? { opacity: 0.5, cursor: "not-allowed" } : {};
function Library({ professions, brains }) {
  return /* @__PURE__ */ jsxs(
    "nav",
    {
      "aria-label": "Library",
      style: {
        flex: "1 1 260px",
        minWidth: 0,
        boxSizing: "border-box",
        padding: 20,
        display: "flex",
        flexDirection: "column",
        gap: 22,
        borderRight: `1px solid ${color.border}`,
        background: color.panel
      },
      children: [
        /* @__PURE__ */ jsx2("div", { className: "sos-plate", children: "Scott OS" }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "Profession cards" }),
          /* @__PURE__ */ jsx2("ul", { "aria-label": "Profession cards", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 4 }, children: professions.map((p) => /* @__PURE__ */ jsxs("li", { style: { display: "flex", alignItems: "center", gap: 10, padding: "4px 0", fontFamily: font.display, fontWeight: 600, fontSize: 20 }, children: [
            /* @__PURE__ */ jsx2(Sign, { trade: tradeOf(p.id), size: 34 }),
            p.name
          ] }, p.id)) }),
          /* @__PURE__ */ jsx2("div", { style: { fontSize: 14, color: color.textMuted }, children: "A new profession is a new file. No code changes." })
        ] }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "Brains on this SSD" }),
          /* @__PURE__ */ jsx2("ul", { "aria-label": "Brains", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: brains.map((b) => /* @__PURE__ */ jsxs(
            "li",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                gap: 2,
                padding: 10,
                border: `1px solid ${color.border}`,
                borderRadius: 3,
                background: color.surface
              },
              children: [
                /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                  /* @__PURE__ */ jsx2("span", { style: { fontWeight: 600 }, children: b.castLabel }),
                  /* @__PURE__ */ jsx2("span", { style: { color: b.loaded ? color.good : color.textMuted, fontSize: 14 }, children: b.residency })
                ] }),
                /* @__PURE__ */ jsxs("div", { style: { color: color.textMuted, fontSize: 14 }, children: [
                  b.size,
                  ". ",
                  b.use
                ] })
              ]
            },
            b.slot
          )) }),
          /* @__PURE__ */ jsx2("div", { style: { fontSize: 14, color: color.textMuted }, children: "The router picks the smallest brain that can do the job." })
        ] })
      ]
    }
  );
}
function AgentCard({
  agent,
  professions,
  brains,
  canSwap,
  canOpen,
  busy,
  onSwap,
  onOpen
}) {
  const [choosing, setChoosing] = useState2(false);
  const wearing = professions.find((p) => p.id === agent.card)?.name ?? agent.card;
  const brain = brains.find((b) => b.slot === agent.brain)?.castLabel ?? agent.brain;
  const trust = Math.min(1, Math.max(0, agent.trust));
  const trustText = trust.toFixed(2);
  const tint = agent.accent?.tint ?? color.boardRaised;
  const ink = agent.accent?.ink ?? color.cream;
  const trade = tradeOf(agent.card);
  const front = shopStyle(trade);
  const swapOff = !canSwap || busy;
  const openOff = !canOpen || busy;
  return /* @__PURE__ */ jsxs(
    "article",
    {
      "aria-label": agent.name,
      style: {
        flex: "1 1 300px",
        minWidth: 0,
        maxWidth: 460,
        display: "flex",
        flexDirection: "column",
        ...front,
        background: "var(--wood)",
        borderTop: "5px solid #f3e7cd",
        boxShadow: "0 5px 14px #0006"
      },
      children: [
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", alignItems: "center", gap: 12, padding: "10px 12px 11px 14px", background: "var(--back)", color: "var(--name)" }, children: [
          /* @__PURE__ */ jsx2("h2", { style: { margin: 0, flex: 1, minWidth: 0, fontFamily: font.display, fontSize: 26, lineHeight: 1, fontWeight: 700 }, children: agent.name }),
          /* @__PURE__ */ jsx2(Sign, { trade, size: 42 })
        ] }),
        /* @__PURE__ */ jsx2("div", { className: "sos-awning", "aria-hidden": "true" }),
        /* @__PURE__ */ jsxs(
          "div",
          {
            className: "sos-paper",
            style: {
              flex: 1,
              display: "flex",
              flexDirection: "column",
              gap: 13,
              margin: "-9px 9px 0",
              padding: "24px 14px 16px",
              background: "radial-gradient(90% 60% at 50% 0, #fff6df, #fbf3e0 75%)",
              boxShadow: "inset 0 0 0 3px #0002"
            },
            children: [
              /* @__PURE__ */ jsxs("div", { style: { display: "flex", alignItems: "center", gap: 12 }, children: [
                /* @__PURE__ */ jsx2(
                  "div",
                  {
                    "aria-hidden": "true",
                    style: {
                      width: 48,
                      height: 48,
                      flex: "none",
                      borderRadius: 3,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontFamily: font.display,
                      fontWeight: 700,
                      fontSize: 21,
                      background: tint,
                      color: ink
                    },
                    children: agent.mark
                  }
                ),
                /* @__PURE__ */ jsx2("div", { style: { color: color.textMuted }, children: agent.from })
              ] }),
              /* @__PURE__ */ jsx2("div", { style: { color: color.text }, children: agent.mind }),
              /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 }, children: [
                /* @__PURE__ */ jsxs(
                  "span",
                  {
                    "data-testid": "wearing",
                    style: { padding: "5px 10px 6px", borderRadius: 3, fontSize: 14, lineHeight: 1.1, fontWeight: 600, background: color.board, color: color.cream },
                    children: [
                      "Wearing: ",
                      wearing
                    ]
                  }
                ),
                /* @__PURE__ */ jsxs("span", { style: { padding: "4px 9px 5px", borderRadius: 3, fontSize: 14, lineHeight: 1.1, fontWeight: 500, border: `1px solid ${color.border}` }, children: [
                  "Runs on: ",
                  brain
                ] })
              ] }),
              /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 6 }, children: [
                /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14, color: color.textMuted }, children: [
                  /* @__PURE__ */ jsx2("span", { children: "Trust in you" }),
                  /* @__PURE__ */ jsx2("span", { style: { fontFamily: font.mono }, children: trustText })
                ] }),
                /* @__PURE__ */ jsx2(
                  "div",
                  {
                    role: "img",
                    "aria-label": `Trust ${trustText} out of 1`,
                    style: { height: 12, borderRadius: 2, background: color.ink, overflow: "hidden" },
                    children: /* @__PURE__ */ jsx2(
                      "div",
                      {
                        "data-testid": "trust-bar",
                        style: { height: 12, width: `${Math.round(trust * 100)}%`, background: trustColor(trust) }
                      }
                    )
                  }
                ),
                /* @__PURE__ */ jsx2("div", { style: { fontSize: 14, color: color.textMuted }, children: agent.note })
              ] }),
              choosing && /* @__PURE__ */ jsx2("div", { role: "group", "aria-label": `Profession cards for ${agent.name}`, style: { display: "flex", flexWrap: "wrap", gap: 6 }, children: professions.map((p) => {
                const current = p.id === agent.card;
                return /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    "aria-pressed": current,
                    disabled: busy || current,
                    onClick: () => {
                      setChoosing(false);
                      onSwap(p.id);
                    },
                    style: {
                      ...quietButton,
                      padding: "0 12px",
                      fontSize: 17,
                      ...current ? { background: color.board, color: color.cream } : {},
                      ...off(busy)
                    },
                    children: p.name
                  },
                  p.id
                );
              }) }),
              /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto" }, children: [
                /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    disabled: swapOff,
                    "aria-expanded": choosing,
                    title: canSwap ? void 0 : "This host can't swap cards yet",
                    onClick: () => setChoosing((c) => !c),
                    style: { ...goButton, ...off(swapOff) },
                    children: choosing ? "Keep this card" : "Swap card"
                  }
                ),
                /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    disabled: openOff,
                    title: canOpen ? void 0 : "This host can't open folders yet",
                    onClick: onOpen,
                    style: { ...quietButton, ...off(openOff) },
                    children: "Open folder"
                  }
                )
              ] })
            ]
          }
        ),
        /* @__PURE__ */ jsx2("div", { "aria-hidden": "true", style: { height: 12, background: "var(--base)", margin: "0 9px" } })
      ]
    }
  );
}
function CastView({ host, projectId, onSwap }) {
  const { cast, error, reload } = useCast(host, projectId);
  const [busy, setBusy] = useState2(false);
  const [notice, setNotice] = useState2(null);
  async function act(work) {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "The host did not answer.");
    } finally {
      await reload();
      setBusy(false);
    }
  }
  if (!cast) {
    return /* @__PURE__ */ jsx2("div", { style: { padding: 20, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening the cast…" });
  }
  const sample = cast.agents[0];
  const folder = sample ? `cast/${sample.id}/` : "cast/<agent>/";
  const card = sample ? `${sample.card}.json` : "<card>.json";
  const quiet = (t) => /* @__PURE__ */ jsx2("span", { style: { color: color.textMuted }, children: t });
  return /* @__PURE__ */ jsxs(
    "div",
    {
      style: {
        minHeight: 1200,
        boxSizing: "border-box",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "stretch",
        background: color.page,
        color: color.text,
        fontFamily: font.body,
        fontSize: 15,
        lineHeight: 1.4
      },
      children: [
        /* @__PURE__ */ jsx2(Library, { professions: cast.professions, brains: cast.brains }),
        /* @__PURE__ */ jsxs("main", { style: { flex: "999 1 560px", minWidth: 0, boxSizing: "border-box", padding: 28, display: "flex", flexDirection: "column", gap: 22 }, children: [
          /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8, maxWidth: 720 }, children: [
            /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "Cast" }),
            /* @__PURE__ */ jsx2("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 700, fontSize: "clamp(38px, 5vw, 56px)", lineHeight: 0.95, letterSpacing: "-.01em" }, children: "You adopt an agent. You do not download a model." }),
            /* @__PURE__ */ jsx2("p", { style: { margin: 0, color: color.textMuted, fontSize: 17 }, children: "Each one is a folder: a life, a voice, memories of working with you, and whichever profession card they are wearing today. Swap the card and the work changes. The person does not." })
          ] }),
          notice && /* @__PURE__ */ jsx2("div", { role: "alert", style: { padding: "10px 14px", borderRadius: 3, background: color.surface, color: color.danger, fontWeight: 500 }, children: notice }),
          /* @__PURE__ */ jsx2("div", { style: { display: "flex", flexWrap: "wrap", gap: 16 }, children: cast.agents.map((a) => /* @__PURE__ */ jsx2(
            AgentCard,
            {
              agent: a,
              professions: cast.professions,
              brains: cast.brains,
              canSwap: !!host.swapCard,
              canOpen: !!host.openFolder,
              busy,
              onSwap: (professionId) => void act(async () => {
                const updated = await host.swapCard(a.id, professionId, projectId);
                onSwap?.(updated);
              }),
              onOpen: () => void act(() => host.openFolder(a.id, projectId))
            },
            a.id
          )) })
        ] }),
        /* @__PURE__ */ jsxs(
          "aside",
          {
            "aria-label": "What is in an agent folder",
            style: {
              flex: "1 1 360px",
              minWidth: 0,
              boxSizing: "border-box",
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 16,
              borderLeft: `1px solid ${color.border}`,
              background: color.panel
            },
            children: [
              /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "Inside one folder" }),
              /* @__PURE__ */ jsxs(
                "div",
                {
                  "data-testid": "folder-tree",
                  className: "sos-paper",
                  style: {
                    fontFamily: font.mono,
                    fontSize: 13,
                    lineHeight: 1.9,
                    padding: 14,
                    borderRadius: 2,
                    overflowX: "auto",
                    whiteSpace: "pre"
                  },
                  children: [
                    folder,
                    "\n  persona.json      ",
                    quiet("who they are"),
                    "\n  diary.md          ",
                    quiet("their own voice"),
                    "\n  owner/            ",
                    quiet("what happened with you"),
                    "\n    0001-meets-the-owner.json",
                    "\n  episodes.jsonl    ",
                    quiet("hash-chained log"),
                    "\n  castspec.json     ",
                    quiet("face, voice, rig"),
                    "\nprofessions/\n  ",
                    card.padEnd(18),
                    quiet("the card they wear"),
                    "\nskills/\n  eval-harness/     ",
                    quiet("prompt, tools, tests")
                  ]
                }
              ),
              /* @__PURE__ */ jsx2("div", { style: { display: "flex", flexDirection: "column", gap: 10 }, children: [
                ["Install", " by copying a folder in.", color.good],
                ["Remove", " by deleting it.", color.good],
                ["Hand off", " work by handing over a project folder.", color.good],
                ["Memories change them slowly.", " Trust moves one small step per night of sleep.", color.attention]
              ].map(([head, rest, dash]) => /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: 10 }, children: [
                /* @__PURE__ */ jsx2("span", { "aria-hidden": "true", style: { color: dash }, children: "—" }),
                /* @__PURE__ */ jsxs("span", { children: [
                  /* @__PURE__ */ jsx2("strong", { style: { fontWeight: 600 }, children: head }),
                  rest
                ] })
              ] }, head)) }),
              /* @__PURE__ */ jsxs(
                "div",
                {
                  className: "sos-board",
                  style: {
                    marginTop: "auto",
                    padding: "14px 16px 16px",
                    borderRadius: 3,
                    background: color.board,
                    color: color.text,
                    boxShadow: `0 0 0 2px ${color.amber}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6
                  },
                  children: [
                    /* @__PURE__ */ jsx2("div", { style: { fontFamily: font.display, fontWeight: 600, fontSize: 22, lineHeight: 1.1 }, children: "Unplug the SSD and they go with it." }),
                    /* @__PURE__ */ jsx2("div", { style: { color: color.textMuted, fontSize: 14 }, children: "Models, memories, skills and projects all live on the drive. Nothing stays on the host machine." })
                  ]
                }
              )
            ]
          }
        )
      ]
    }
  );
}

// src/ui/PocketView.tsx
import { useState as useState5 } from "react";

// src/ui/useWorkspace.ts
import { useCallback as useCallback2, useEffect as useEffect2, useRef as useRef2, useState as useState3 } from "react";
function currentCard(ws, timeline) {
  const waiting = timeline?.pending?.cardId;
  return ws.cards.find((c) => c.id === waiting) ?? ws.cards.find((c) => c.status === "held" || c.status === "editing") ?? ws.cards[0];
}
var message = (e) => e instanceof Error ? e.message : "The host did not answer.";
function useWorkspace(host, projectId) {
  const [workspace, setWorkspace] = useState3(null);
  const [timeline, setTimeline] = useState3(null);
  const [chain, setChain] = useState3(null);
  const [error, setError] = useState3(null);
  const live = useRef2(true);
  const reload = useCallback2(async () => {
    try {
      const [w, t, c] = await Promise.all([
        host.getWorkspace(projectId),
        host.getTimeline(projectId),
        host.verifyChain(projectId)
      ]);
      if (!live.current) return;
      setWorkspace(w);
      setTimeline(t);
      setChain(c);
      setError(null);
    } catch (e) {
      if (live.current) setError(message(e));
    }
  }, [host, projectId]);
  useEffect2(() => {
    live.current = true;
    void reload();
    const stop = host.subscribe?.(projectId, () => void reload());
    return () => {
      live.current = false;
      stop?.();
    };
  }, [host, projectId, reload]);
  return { workspace, timeline, chain, error, reload };
}

// src/ui/SpeakButton.tsx
import { useEffect as useEffect3, useRef as useRef3, useState as useState4 } from "react";
import { jsx as jsx3, jsxs as jsxs2 } from "react/jsx-runtime";
function SpeakButton({ host, size, radius, background, disabled, onText, onError }) {
  const [listening, setListening] = useState4(false);
  const abort = useRef3(null);
  useEffect3(() => () => abort.current?.abort(), []);
  const available = typeof host.listen === "function";
  const off3 = !available || !!disabled;
  async function press() {
    if (listening) {
      abort.current?.abort();
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setListening(true);
    try {
      const text = (await host.listen({ signal: controller.signal })).trim();
      if (!controller.signal.aborted && text) onText(text);
    } catch (e) {
      if (!controller.signal.aborted) onError(e instanceof Error && e.message ? e.message : "Voice input stopped.");
    } finally {
      if (abort.current === controller) abort.current = null;
      setListening(false);
    }
  }
  const style = {
    width: size,
    height: size,
    minHeight: size,
    flex: "none",
    border: `2px solid ${listening ? color.good : color.border}`,
    borderRadius: radius,
    background,
    color: listening ? color.good : color.text,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: off3 ? "not-allowed" : "pointer",
    ...off3 ? { opacity: 0.5 } : {}
  };
  return /* @__PURE__ */ jsx3(
    "button",
    {
      type: "button",
      "aria-label": listening ? "Stop listening" : "Speak",
      "aria-pressed": listening,
      title: available ? listening ? "Listening. Press to stop." : "Say what you want" : "Voice input isn't connected in this host",
      disabled: off3,
      onClick: () => void press(),
      style,
      children: /* @__PURE__ */ jsxs2("svg", { width: "18", height: "18", viewBox: "0 0 18 18", fill: "none", stroke: "currentColor", strokeWidth: "1.6", "aria-hidden": "true", children: [
        /* @__PURE__ */ jsx3("rect", { x: "6.5", y: "2", width: "5", height: "9", rx: "2.5" }),
        /* @__PURE__ */ jsx3("path", { d: "M3.5 9a5.5 5.5 0 0 0 11 0M9 14.5V16.5" })
      ] })
    }
  );
}

// src/ui/PocketView.tsx
import { jsx as jsx4, jsxs as jsxs3 } from "react/jsx-runtime";
var POCKET_STATUS = {
  held: "Held",
  approved: "Sent",
  editing: "Editing",
  rolled: "Rolled back"
};
var PHONE_TOUCH = 48;
var off2 = (disabled) => disabled ? { opacity: 0.5, cursor: "not-allowed" } : {};
function waitingLine(count) {
  if (count === 0) return "Nothing needs your say";
  if (count === 1) return "One thing needs your say";
  return `${count} things need your say`;
}
function PocketView({ host, projectId, onDecision, onIntentChange }) {
  const { workspace: ws, timeline, error, reload } = useWorkspace(host, projectId);
  const [busy, setBusy] = useState5(false);
  const [notice, setNotice] = useState5(null);
  const [draft, setDraft] = useState5("");
  async function act(work) {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "The host did not answer.");
    } finally {
      await reload();
      setBusy(false);
    }
  }
  if (!ws) {
    return /* @__PURE__ */ jsx4("div", { style: { padding: 16, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening…" });
  }
  const card = currentCard(ws, timeline);
  const open = ws.cards.filter((c) => c.status === "held" || c.status === "editing").length;
  const closed = !card || card.status === "approved" || card.status === "rolled";
  const s = card ? statusStyle[card.status] : null;
  const decide = (d) => card && void act(async () => {
    const res = await host.decide(card.id, d, projectId);
    if (!res.ok) throw new Error(res.reason);
    onDecision?.(res.card, d);
  });
  const submit = (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    void act(async () => {
      await host.setIntent(text, projectId);
      setDraft("");
      onIntentChange?.(text);
    });
  };
  const button = {
    flex: 1,
    minHeight: PHONE_TOUCH,
    fontSize: 20
  };
  return /* @__PURE__ */ jsxs3(
    "div",
    {
      "data-testid": "pocket",
      style: {
        width: "100%",
        maxWidth: 390,
        minHeight: 844,
        boxSizing: "border-box",
        padding: "20px 16px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 14,
        background: color.page,
        color: color.text,
        fontFamily: font.body,
        fontSize: 15,
        lineHeight: 1.4
      },
      children: [
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
          /* @__PURE__ */ jsx4("div", { className: "sos-plate", children: "Scott OS" }),
          ws.device && /* @__PURE__ */ jsxs3(
            "div",
            {
              "data-testid": "device",
              style: {
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "5px 10px 6px",
                borderRadius: 3,
                fontSize: 14,
                lineHeight: 1.1,
                fontWeight: 600,
                background: ws.device.ok ? "#2b7656" : "#57506f",
                color: "#fff3d6"
              },
              children: [
                ws.device.ok && /* @__PURE__ */ jsx4("svg", { width: "12", height: "12", viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", strokeWidth: "2", "aria-hidden": "true", children: /* @__PURE__ */ jsx4("path", { d: "M2.5 7.5l3 3 6-7" }) }),
                /* @__PURE__ */ jsx4("span", { children: ws.device.label })
              ]
            }
          )
        ] }),
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
          /* @__PURE__ */ jsx4("div", { style: eyebrow, children: "Waiting on you" }),
          /* @__PURE__ */ jsx4("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 700, fontSize: 36, lineHeight: 1 }, children: waitingLine(open) })
        ] }),
        notice && /* @__PURE__ */ jsx4("div", { role: "alert", style: { padding: "10px 12px", borderRadius: 3, background: color.surface, color: color.danger, fontWeight: 500 }, children: notice }),
        card && s && /* @__PURE__ */ jsxs3(
          "article",
          {
            "aria-label": card.pocket.title,
            className: "sos-paper sos-tape",
            style: {
              display: "flex",
              flexDirection: "column",
              gap: 12,
              padding: "16px 14px 18px",
              marginTop: 6,
              borderTop: `5px solid ${s.border}`,
              borderRadius: 2
            },
            children: [
              /* @__PURE__ */ jsxs3("div", { style: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }, children: [
                /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 2 }, children: [
                  /* @__PURE__ */ jsx4("div", { style: { ...eyebrow, color: color.attention }, children: "External send" }),
                  /* @__PURE__ */ jsx4("h2", { style: { margin: 0, fontFamily: font.display, fontSize: 25, lineHeight: 1.05, fontWeight: 700 }, children: card.pocket.title })
                ] }),
                /* @__PURE__ */ jsx4(
                  "div",
                  {
                    role: "status",
                    "data-testid": "pocket-status",
                    style: { flex: "none", padding: "6px 11px 8px", borderRadius: 5, fontFamily: font.display, fontSize: 18, lineHeight: 1, fontWeight: 700, background: s.bg, color: s.fg, boxShadow: `inset 0 0 0 2px ${s.bg}, inset 0 0 0 3px ${s.fg}` },
                    children: POCKET_STATUS[card.status]
                  }
                )
              ] }),
              /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
                /* @__PURE__ */ jsxs3(
                  "div",
                  {
                    "data-testid": "pocket-before",
                    style: { padding: 10, borderRadius: 2, background: color.beforeBg, fontSize: 15, lineHeight: 1.5 },
                    children: [
                      /* @__PURE__ */ jsx4("span", { style: { color: color.textMuted, fontSize: 14 }, children: "Before" }),
                      /* @__PURE__ */ jsx4("br", {}),
                      card.pocket.before
                    ]
                  }
                ),
                /* @__PURE__ */ jsxs3(
                  "div",
                  {
                    "data-testid": "pocket-after",
                    style: { padding: 10, borderRadius: 2, background: color.afterBg, fontSize: 15, lineHeight: 1.5 },
                    children: [
                      /* @__PURE__ */ jsx4("span", { style: { color: color.textMuted, fontSize: 14 }, children: "After" }),
                      /* @__PURE__ */ jsx4("br", {}),
                      card.pocket.after
                    ]
                  }
                )
              ] }),
              /* @__PURE__ */ jsx4("div", { style: { fontSize: 14, color: color.textMuted }, children: card.pocket.byline }),
              /* @__PURE__ */ jsxs3("div", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx4(
                  "button",
                  {
                    type: "button",
                    disabled: busy || closed,
                    onClick: () => decide("approve"),
                    style: { ...goButton, ...button, ...off2(busy || closed) },
                    children: "Approve"
                  }
                ),
                /* @__PURE__ */ jsx4(
                  "button",
                  {
                    type: "button",
                    disabled: busy || closed,
                    onClick: () => decide("rollback"),
                    style: { ...quietButton, ...button, ...off2(busy || closed) },
                    children: "Roll back"
                  }
                )
              ] })
            ]
          }
        ),
        ws.away.length > 0 && /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx4("div", { style: eyebrow, children: "While you were away" }),
          /* @__PURE__ */ jsx4("ul", { "aria-label": "While you were away", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: ws.away.map((w) => /* @__PURE__ */ jsxs3(
            "li",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                gap: 2,
                padding: "10px 12px",
                borderRadius: 3,
                background: color.surface
              },
              children: [
                /* @__PURE__ */ jsxs3("div", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                  /* @__PURE__ */ jsx4("span", { style: { fontWeight: 600 }, children: w.name }),
                  /* @__PURE__ */ jsx4("span", { style: { color: toneColor[w.tone], fontSize: 14, fontWeight: 600 }, children: w.state })
                ] }),
                w.detail && /* @__PURE__ */ jsx4("div", { style: { color: color.textMuted, fontSize: 15 }, children: w.detail })
              ]
            },
            w.name
          )) })
        ] }),
        /* @__PURE__ */ jsxs3("form", { onSubmit: submit, style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }, children: [
          /* @__PURE__ */ jsx4("label", { htmlFor: "sos-pocket-intent", style: { fontSize: 14, color: color.textMuted }, children: "Tell them what you want next" }),
          /* @__PURE__ */ jsxs3("div", { style: { display: "flex", gap: 8 }, children: [
            /* @__PURE__ */ jsx4(
              "input",
              {
                id: "sos-pocket-intent",
                type: "text",
                value: draft,
                maxLength: MAX_INTENT_LENGTH,
                disabled: busy,
                onChange: (e) => setDraft(e.target.value),
                placeholder: "Say or type an intent",
                style: {
                  flex: 1,
                  minWidth: 0,
                  minHeight: PHONE_TOUCH,
                  boxSizing: "border-box",
                  padding: "0 12px",
                  border: `1px solid ${color.border}`,
                  borderRadius: 3,
                  background: color.paper,
                  color: color.ink,
                  fontFamily: "inherit",
                  fontSize: 16
                }
              }
            ),
            /* @__PURE__ */ jsx4(
              SpeakButton,
              {
                host,
                size: PHONE_TOUCH,
                radius: 4,
                background: color.surface,
                disabled: busy,
                onText: (text) => setDraft(text.slice(0, MAX_INTENT_LENGTH)),
                onError: setNotice
              }
            )
          ] })
        ] })
      ]
    }
  );
}

// src/ui/ShadowFrame.tsx
import { useLayoutEffect, useRef as useRef4, useState as useState6 } from "react";
import { createPortal } from "react-dom";
import { jsx as jsx5 } from "react/jsx-runtime";
var SHADOW_RESET = `:host { all: initial; display: block; }
*, *::before, *::after { box-sizing: border-box; }
button, input { font: inherit; letter-spacing: inherit; text-transform: none; }
mark { color: inherit; }`;
function ShadowFrame({ children }) {
  const hostRef = useRef4(null);
  const [mount, setMount] = useState6(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    let style = root.querySelector("style[data-scott-os-reset]");
    if (!style) {
      style = document.createElement("style");
      style.setAttribute("data-scott-os-reset", "");
      style.textContent = SHADOW_RESET;
      root.appendChild(style);
    }
    let container = root.querySelector("div[data-scott-os-mount]");
    if (!container) {
      container = document.createElement("div");
      container.setAttribute("data-scott-os-mount", "");
      root.appendChild(container);
    }
    setMount(container);
  }, []);
  return /* @__PURE__ */ jsx5("div", { ref: hostRef, "data-scott-os-host": "", children: mount ? createPortal(children, mount) : null });
}

// src/ui/WorkspaceView.tsx
import { useState as useState7 } from "react";
import { Fragment, jsx as jsx6, jsxs as jsxs4 } from "react/jsx-runtime";
var LEVEL_LABEL = {
  always: "Ask every time",
  risk: "Ask on high risk",
  auto: "Auto"
};
var panel = {
  boxSizing: "border-box",
  padding: 20,
  display: "flex",
  flexDirection: "column",
  background: color.panel
};
var surfaceBox = {
  border: `1px solid ${color.border}`,
  borderRadius: 3,
  background: color.surface
};
var disabledLook = (off3) => off3 ? { opacity: 0.5, cursor: "not-allowed" } : {};
function Eyebrow({ children, style }) {
  return /* @__PURE__ */ jsx6("div", { style: { ...eyebrow, ...style }, children });
}
function Marked({ excerpt, mark }) {
  const parts = [];
  let rest = excerpt.text;
  let key = 0;
  while (rest) {
    const hits = excerpt.highlights.map((h) => ({ h, i: h ? rest.indexOf(h) : -1 })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i);
    const first = hits[0];
    if (!first) {
      parts.push(rest);
      break;
    }
    if (first.i > 0) parts.push(rest.slice(0, first.i));
    parts.push(
      /* @__PURE__ */ jsx6("mark", { style: { background: mark, color: "inherit", borderRadius: 2, padding: "0 2px" }, children: first.h }, key++)
    );
    rest = rest.slice(first.i + first.h.length);
  }
  return /* @__PURE__ */ jsx6(Fragment, { children: parts });
}
function Header({
  brains,
  level,
  onLevel,
  busy
}) {
  return /* @__PURE__ */ jsxs4(
    "header",
    {
      className: "sos-board",
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "12px 20px",
        padding: "12px 20px",
        borderBottom: `3px solid ${color.amber}`,
        background: color.board,
        color: color.text
      },
      children: [
        /* @__PURE__ */ jsx6("div", { className: "sos-plate", children: "Scott OS" }),
        /* @__PURE__ */ jsx6("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, flex: "1 1 420px" }, role: "list", "aria-label": "Model router", children: brains.map((b) => /* @__PURE__ */ jsxs4(
          "div",
          {
            role: "listitem",
            "data-brain": b.slot,
            style: { ...surfaceBox, display: "flex", alignItems: "center", gap: 8, padding: "6px 10px" },
            children: [
              /* @__PURE__ */ jsx6(
                "span",
                {
                  "aria-hidden": "true",
                  style: {
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    boxSizing: "border-box",
                    ...b.loaded ? { background: color.good } : { border: `1.5px solid ${color.textMuted}` }
                  }
                }
              ),
              /* @__PURE__ */ jsx6("span", { style: { color: color.textMuted }, children: b.label }),
              /* @__PURE__ */ jsx6("span", { style: { fontWeight: 500 }, children: b.model }),
              /* @__PURE__ */ jsx6("span", { style: { fontFamily: font.mono, fontSize: 13, color: color.textMuted }, children: b.detail })
            ]
          },
          b.slot
        )) }),
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
          /* @__PURE__ */ jsx6("div", { id: "sos-level-label", style: eyebrow, children: "Approval level" }),
          /* @__PURE__ */ jsx6(
            "div",
            {
              role: "group",
              "aria-labelledby": "sos-level-label",
              style: { display: "flex", border: `2px solid ${color.border}`, borderRadius: 4, overflow: "hidden" },
              children: APPROVAL_LEVELS.map((l, i) => {
                const on = l === level;
                return /* @__PURE__ */ jsx6(
                  "button",
                  {
                    type: "button",
                    "aria-pressed": on,
                    disabled: busy,
                    title: l === "auto" ? "External sends still wait for you" : void 0,
                    onClick: () => onLevel(l),
                    style: {
                      minHeight: TOUCH,
                      padding: "0 14px",
                      border: 0,
                      borderRight: i < APPROVAL_LEVELS.length - 1 ? `2px solid ${color.border}` : 0,
                      fontFamily: font.display,
                      fontSize: 18,
                      fontWeight: 600,
                      cursor: "pointer",
                      background: on ? color.amber : "transparent",
                      color: on ? color.board : color.textMuted
                    },
                    children: LEVEL_LABEL[l]
                  },
                  l
                );
              })
            }
          )
        ] })
      ]
    }
  );
}
function ReviewCardView({
  card,
  busy,
  onDecide
}) {
  const s = statusStyle[card.status];
  const closed = card.status === "approved" || card.status === "rolled";
  const off3 = busy || closed;
  return /* @__PURE__ */ jsxs4(
    "article",
    {
      "aria-label": card.title,
      className: "sos-paper sos-tape",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 14,
        padding: "20px 20px 22px",
        marginTop: 6,
        borderTop: `5px solid ${s.border}`,
        borderRadius: 2
      },
      children: [
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }, children: [
          /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
            /* @__PURE__ */ jsx6(Eyebrow, { style: { color: color.attention }, children: "Review card · external send" }),
            /* @__PURE__ */ jsx6("h2", { style: { margin: 0, fontFamily: font.display, fontWeight: 700, fontSize: 30, lineHeight: 1.05 }, children: card.title }),
            /* @__PURE__ */ jsx6("div", { style: { color: color.textMuted }, children: card.summary })
          ] }),
          /* @__PURE__ */ jsx6(
            "div",
            {
              role: "status",
              "data-testid": "card-status",
              style: { padding: "6px 12px 8px", borderRadius: 5, fontFamily: font.display, fontSize: 18, lineHeight: 1, fontWeight: 700, background: s.bg, color: s.fg, boxShadow: `inset 0 0 0 2px ${s.bg}, inset 0 0 0 3px ${s.fg}` },
              children: s.label
            }
          )
        ] }),
        /* @__PURE__ */ jsx6("div", { style: { display: "flex", flexWrap: "wrap", gap: 12 }, children: [
          [card.before, color.beforeBg, color.beforeMark],
          [card.after, color.afterBg, color.afterMark]
        ].map(([ex, bg, mark]) => /* @__PURE__ */ jsxs4("div", { style: { flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }, children: [
          /* @__PURE__ */ jsx6("div", { style: { fontSize: 14, color: color.textMuted }, children: ex.label }),
          /* @__PURE__ */ jsx6("div", { style: { padding: 12, borderRadius: 2, background: bg, fontSize: 15, lineHeight: 1.5 }, children: /* @__PURE__ */ jsx6(Marked, { excerpt: ex, mark }) })
        ] }, ex.label)) }),
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 16px", fontSize: 14, color: color.textMuted }, children: [
          card.checks.map((c) => /* @__PURE__ */ jsxs4("span", { style: { display: "contents" }, children: [
            /* @__PURE__ */ jsx6("span", { children: c }),
            /* @__PURE__ */ jsx6("span", { "aria-hidden": "true", style: { color: color.textMuted }, children: "·" })
          ] }, c)),
          /* @__PURE__ */ jsxs4("span", { children: [
            "Recipients: ",
            card.recipients
          ] })
        ] }),
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 }, children: [
          /* @__PURE__ */ jsx6(
            "button",
            {
              type: "button",
              disabled: off3,
              onClick: () => onDecide("approve"),
              style: { ...goButton, ...disabledLook(off3) },
              children: "Approve and send"
            }
          ),
          /* @__PURE__ */ jsx6("button", { type: "button", disabled: off3, onClick: () => onDecide("edit"), style: { ...quietButton, ...disabledLook(off3) }, children: "Edit" }),
          /* @__PURE__ */ jsx6("button", { type: "button", disabled: off3, onClick: () => onDecide("rollback"), style: { ...quietButton, ...disabledLook(off3) }, children: "Roll back to draft" })
        ] })
      ]
    }
  );
}
function NoteCardView({ note }) {
  return /* @__PURE__ */ jsxs4(
    "article",
    {
      "aria-label": note.title,
      className: "sos-paper",
      style: {
        flex: "1 1 300px",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: "14px 16px 16px",
        borderRadius: 2
      },
      children: [
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: "2px 8px" }, children: [
          /* @__PURE__ */ jsx6("h2", { style: { margin: 0, fontFamily: font.display, fontSize: 24, lineHeight: 1.1, fontWeight: 600 }, children: note.title }),
          /* @__PURE__ */ jsx6("span", { style: { color: color.textMuted, fontSize: 14 }, children: note.byline })
        ] }),
        note.kind === "findings" ? /* @__PURE__ */ jsx6("ol", { style: { margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6, color: color.text }, children: note.lines.map((l) => /* @__PURE__ */ jsx6("li", { children: l.text }, l.text)) }) : /* @__PURE__ */ jsx6("div", { style: { display: "flex", flexDirection: "column", gap: 8, color: color.text }, children: note.lines.map((l) => /* @__PURE__ */ jsx6("div", { style: l.quiet ? { color: color.textMuted } : void 0, children: l.text }, l.text)) }),
        /* @__PURE__ */ jsx6("div", { style: { fontSize: 14, color: color.textMuted, borderTop: `1px dashed ${color.border}`, paddingTop: 8 }, children: note.footer })
      ]
    }
  );
}
function TimelineRow({
  row,
  border,
  choosing,
  onPick
}) {
  const e = row.entry;
  const hash = row.kind === "record" ? shortHash(row.entry.hash) : "pending";
  const body = /* @__PURE__ */ jsxs4(Fragment, { children: [
    /* @__PURE__ */ jsxs4("div", { style: { display: "flex", justifyContent: "space-between", gap: 8, fontFamily: font.mono, fontSize: 13 }, children: [
      /* @__PURE__ */ jsx6("span", { style: { color: recordTone[e.type], fontWeight: 500 }, children: e.type }),
      /* @__PURE__ */ jsxs4("span", { style: { color: color.textMuted }, children: [
        "#",
        e.seq,
        " · ",
        hash
      ] })
    ] }),
    /* @__PURE__ */ jsx6("div", { style: { fontSize: 16, fontWeight: 500, lineHeight: 1.3 }, children: e.what }),
    /* @__PURE__ */ jsx6("div", { style: { fontSize: 14, color: color.textMuted }, children: e.who })
  ] });
  const box = {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: "9px 13px 11px",
    borderLeft: `5px solid ${border}`,
    borderRadius: 0
  };
  return /* @__PURE__ */ jsx6("li", { "data-seq": e.seq, "data-kind": row.kind, className: choosing && row.kind === "record" ? void 0 : "sos-paper sos-slip", style: choosing && row.kind === "record" ? { listStyle: "none" } : box, children: choosing && row.kind === "record" ? /* @__PURE__ */ jsx6(
    "button",
    {
      type: "button",
      "aria-label": `Branch from #${e.seq}`,
      onClick: () => onPick(e.seq),
      className: "sos-paper sos-slip",
      style: { ...box, borderTop: 0, borderRight: 0, borderBottom: 0, width: "100%", minHeight: TOUCH, textAlign: "left", fontFamily: "inherit", cursor: "pointer" },
      children: body
    }
  ) : body });
}
function WorkspaceView({ host, projectId, onDecision, onIntentChange, onLevelChange }) {
  const { workspace: ws, timeline, chain, error, reload } = useWorkspace(host, projectId);
  const [busy, setBusy] = useState7(false);
  const [notice, setNotice] = useState7(null);
  const [draft, setDraft] = useState7("");
  const [choosing, setChoosing] = useState7(false);
  async function act(work) {
    setBusy(true);
    setNotice(null);
    try {
      return await work();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "The host did not answer.");
      return void 0;
    } finally {
      await reload();
      setBusy(false);
    }
  }
  if (!ws || !timeline) {
    return /* @__PURE__ */ jsx6("div", { style: { padding: 20, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening the workspace…" });
  }
  const card = currentCard(ws, timeline);
  const rows = [
    ...timeline.pending ? [{ kind: "pending", entry: timeline.pending }] : [],
    ...timeline.records.map((r) => ({ kind: "record", entry: r }))
  ];
  const topBorder = card ? statusStyle[card.status].border : color.paper;
  const decide = (d) => card && act(async () => {
    const res = await host.decide(card.id, d, projectId);
    if (!res.ok) throw new Error(res.reason);
    onDecision?.(res.card, d);
  });
  const setLevel = (l) => act(async () => {
    const accepted = await host.setApprovalLevel(l, projectId);
    onLevelChange?.(accepted);
  });
  const submitIntent = (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    void act(async () => {
      await host.setIntent(text, projectId);
      setDraft("");
      onIntentChange?.(text);
    });
  };
  const branch = (seq) => act(async () => {
    setChoosing(false);
    await host.branchFrom(seq, projectId);
  });
  return /* @__PURE__ */ jsxs4(
    "div",
    {
      style: {
        minHeight: 1e3,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        background: color.page,
        color: color.text,
        fontFamily: font.body,
        fontSize: 15,
        lineHeight: 1.4
      },
      children: [
        /* @__PURE__ */ jsx6(Header, { brains: ws.brains, level: ws.level, onLevel: (l) => void setLevel(l), busy }),
        notice && /* @__PURE__ */ jsx6("div", { role: "alert", style: { padding: "10px 20px", background: color.surface, color: color.danger, fontWeight: 500, borderBottom: `1px solid ${color.border}` }, children: notice }),
        /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", flex: 1, alignItems: "stretch" }, children: [
          /* @__PURE__ */ jsxs4("section", { "aria-label": "Intent", style: { ...panel, flex: "1 1 280px", gap: 20, borderRight: `1px solid ${color.border}` }, children: [
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx6(Eyebrow, { children: "Intent" }),
              /* @__PURE__ */ jsx6("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 700, fontSize: 36, lineHeight: 1 }, children: ws.intent.title }),
              /* @__PURE__ */ jsx6("p", { style: { margin: 0, color: color.textMuted }, children: ws.intent.detail })
            ] }),
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx6(Eyebrow, { children: "Constraints" }),
              /* @__PURE__ */ jsx6("ul", { style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.constraints.map((c) => /* @__PURE__ */ jsxs4("li", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx6("span", { "aria-hidden": "true", style: { color: toneColor[c.tone] }, children: "—" }),
                /* @__PURE__ */ jsx6("span", { children: c.text })
              ] }, c.text)) })
            ] }),
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx6(Eyebrow, { children: "Line" }),
              /* @__PURE__ */ jsx6("ol", { "aria-label": "Line", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.line.map((m) => {
                const waiting = m.state === "waiting";
                return /* @__PURE__ */ jsxs4(
                  "li",
                  {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "7px 10px",
                      border: `2px solid ${waiting ? color.amber : "transparent"}`,
                      borderRadius: 3,
                      background: color.surface
                    },
                    children: [
                      /* @__PURE__ */ jsx6(Sign, { trade: tradeOf(m.role), size: 30 }),
                      /* @__PURE__ */ jsx6("span", { style: { fontWeight: 600 }, children: m.name }),
                      /* @__PURE__ */ jsxs4("span", { style: { marginLeft: "auto", textAlign: "right", color: waiting ? color.attention : color.textMuted }, children: [
                        m.role,
                        " · ",
                        lineStateLabel[m.state]
                      ] })
                    ]
                  },
                  m.agentId
                );
              }) })
            ] }),
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx6(Eyebrow, { children: "Ambient watchers" }),
              /* @__PURE__ */ jsx6("ul", { "aria-label": "Ambient watchers", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.watchers.map((w) => /* @__PURE__ */ jsxs4("li", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                /* @__PURE__ */ jsx6("span", { children: w.name }),
                /* @__PURE__ */ jsx6("span", { style: { color: toneColor[w.tone] }, children: w.state })
              ] }, w.name)) })
            ] }),
            /* @__PURE__ */ jsxs4("form", { onSubmit: submitIntent, style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }, children: [
              /* @__PURE__ */ jsx6("label", { htmlFor: "sos-intent-input", style: { fontSize: 14, color: color.textMuted }, children: "Change the intent" }),
              /* @__PURE__ */ jsxs4("div", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx6(
                  "input",
                  {
                    id: "sos-intent-input",
                    type: "text",
                    value: draft,
                    maxLength: MAX_INTENT_LENGTH,
                    onChange: (e) => setDraft(e.target.value),
                    placeholder: "Say or type what you want",
                    disabled: busy,
                    style: {
                      flex: 1,
                      minWidth: 0,
                      minHeight: TOUCH,
                      boxSizing: "border-box",
                      padding: "0 12px",
                      border: `1px solid ${color.border}`,
                      borderRadius: 3,
                      background: color.paper,
                      color: color.ink,
                      fontFamily: "inherit",
                      fontSize: 16
                    }
                  }
                ),
                /* @__PURE__ */ jsx6(
                  SpeakButton,
                  {
                    host,
                    size: TOUCH,
                    radius: 4,
                    background: color.surface,
                    disabled: busy,
                    onText: (text) => setDraft(text.slice(0, MAX_INTENT_LENGTH)),
                    onError: setNotice
                  }
                )
              ] })
            ] })
          ] }),
          /* @__PURE__ */ jsxs4("section", { "aria-label": "Canvas", style: { ...panel, background: "transparent", flex: "999 1 560px", minWidth: 0, gap: 16 }, children: [
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
              /* @__PURE__ */ jsxs4(Eyebrow, { children: [
                "Canvas · ",
                ws.cards.length + ws.notes.length,
                " artifacts"
              ] }),
              /* @__PURE__ */ jsx6("div", { style: { fontFamily: font.mono, fontSize: 13, color: color.textMuted }, children: ws.canvas.path })
            ] }),
            card ? /* @__PURE__ */ jsx6(ReviewCardView, { card, busy, onDecide: (d) => void decide(d) }) : /* @__PURE__ */ jsx6("div", { style: { color: color.textMuted }, children: "Nothing is waiting on you." }),
            ws.notes.length > 0 && /* @__PURE__ */ jsx6("div", { style: { display: "flex", flexWrap: "wrap", gap: 16 }, children: ws.notes.map((n) => /* @__PURE__ */ jsx6(NoteCardView, { note: n }, n.id)) })
          ] }),
          /* @__PURE__ */ jsxs4("aside", { "aria-label": "Timeline and proof", style: { ...panel, flex: "1 1 320px", gap: 14, borderLeft: `1px solid ${color.border}` }, children: [
            /* @__PURE__ */ jsxs4("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
              /* @__PURE__ */ jsx6(Eyebrow, { children: "Timeline · proof" }),
              chain?.ok ? /* @__PURE__ */ jsxs4("div", { "data-testid": "chain-badge", style: { display: "flex", alignItems: "center", gap: 6, color: color.good, fontSize: 15, fontWeight: 600 }, children: [
                /* @__PURE__ */ jsx6("svg", { width: "14", height: "14", viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", strokeWidth: "1.8", "aria-hidden": "true", children: /* @__PURE__ */ jsx6("path", { d: "M2.5 7.5l3 3 6-7" }) }),
                /* @__PURE__ */ jsx6("span", { children: "Chain verified" })
              ] }) : /* @__PURE__ */ jsx6("div", { "data-testid": "chain-badge", role: "alert", title: chain?.reason, style: { color: color.danger, fontSize: 15, fontWeight: 600 }, children: chain ? `Chain check failed${chain.badSeq ? ` at #${chain.badSeq}` : ""}` : "Checking chain…" })
            ] }),
            /* @__PURE__ */ jsx6("ol", { "aria-label": "Timeline", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: rows.map((row, i) => /* @__PURE__ */ jsx6(
              TimelineRow,
              {
                row,
                border: i === 0 ? topBorder : color.paper,
                choosing,
                onPick: (seq) => void branch(seq)
              },
              `${row.kind}-${row.entry.seq}`
            )) }),
            /* @__PURE__ */ jsxs4("div", { style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 8, paddingTop: 12, borderTop: `1px solid ${color.border}` }, children: [
              /* @__PURE__ */ jsx6("div", { style: { fontSize: 14, color: color.textMuted }, children: choosing ? "Pick the step to branch from." : "Every call is written here before it runs. Signed by this node's key." }),
              /* @__PURE__ */ jsx6(
                "button",
                {
                  type: "button",
                  disabled: !host.branchFrom || busy,
                  title: host.branchFrom ? void 0 : "This host can't branch yet",
                  onClick: () => setChoosing((c) => !c),
                  style: { ...quietButton, ...disabledLook(!host.branchFrom || busy) },
                  children: choosing ? "Cancel branching" : "Branch from an earlier step"
                }
              )
            ] })
          ] })
        ] })
      ]
    }
  );
}

// src/ui/ScottOS.tsx
import { jsx as jsx7, jsxs as jsxs5 } from "react/jsx-runtime";
function ScottOS({ view = "workspace", isolate = true, theme, ...props }) {
  const page = usePageLight();
  const light = theme === void 0 ? page : theme === "day" ? "day" : "night";
  const screen = /* @__PURE__ */ jsxs5("div", { className: "scott-os", "data-view": view, "data-light": light, style: { background: color.page, color: color.text, fontFamily: font.body }, children: [
    /* @__PURE__ */ jsx7("style", { children: LOOK_CSS }),
    view === "workspace" ? /* @__PURE__ */ jsx7(
      WorkspaceView,
      {
        host: props.host,
        ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
        ...props.onDecision ? { onDecision: props.onDecision } : {},
        ...props.onIntentChange ? { onIntentChange: props.onIntentChange } : {},
        ...props.onLevelChange ? { onLevelChange: props.onLevelChange } : {}
      }
    ) : view === "cast" ? /* @__PURE__ */ jsx7(
      CastView,
      {
        host: props.host,
        ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
        ...props.onSwap ? { onSwap: props.onSwap } : {}
      }
    ) : /* @__PURE__ */ jsx7(
      PocketView,
      {
        host: props.host,
        ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
        ...props.onDecision ? { onDecision: props.onDecision } : {},
        ...props.onIntentChange ? { onIntentChange: props.onIntentChange } : {}
      }
    )
  ] });
  return isolate ? /* @__PURE__ */ jsx7(ShadowFrame, { children: screen }) : screen;
}

// src/http/host.ts
function httpHost(projectsUrl, options = {}) {
  const base = projectsUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? ((...args) => fetch(...args));
  const changeHeader = options.changeHeader ?? "x-scott-os";
  const fallback = options.projectId ?? "default";
  const url = (projectId, path) => `${base}/${encodeURIComponent(projectId ?? fallback)}/scott/${path}`;
  const connecting = /* @__PURE__ */ new Set();
  const settled = () => Promise.allSettled([...connecting]);
  async function call(method, projectId, path, body) {
    await settled();
    const res = await doFetch(url(projectId, path), {
      method,
      headers: method === "POST" ? { "Content-Type": "application/json", [changeHeader]: "1" } : {},
      ...method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const message2 = data && typeof data === "object" && "error" in data ? String(data.error) : "";
      throw new Error(message2 || `The Scott OS server answered ${res.status}.`);
    }
    return data;
  }
  return {
    getWorkspace: (projectId) => call("GET", projectId, "workspace"),
    getTimeline: (projectId, opts) => call("GET", projectId, opts?.after !== void 0 ? `timeline?after=${encodeURIComponent(opts.after)}` : "timeline"),
    verifyChain: (projectId) => call("GET", projectId, "verify"),
    decide: (cardId, decision, projectId) => call("POST", projectId, "decide", { cardId, decision }),
    setIntent: (text, projectId) => call("POST", projectId, "intent", { text }),
    setApprovalLevel: async (level, projectId) => (await call("POST", projectId, "level", { level })).level,
    listCast: (projectId) => call("GET", projectId, "cast"),
    branchFrom: (seq, projectId) => call("POST", projectId, "branch", { seq }),
    swapCard: (agentId, professionId, projectId) => call("POST", projectId, "swap", { agentId, professionId }),
    openFolder: async (agentId, projectId) => {
      await call("POST", projectId, "folder", { agentId });
    },
    proposeCard: (proposal, projectId) => call("POST", projectId, "propose", proposal),
    subscribe(projectId, onEvent) {
      const abort = new AbortController();
      let live = true;
      const connected = doFetch(url(projectId, "events"), { signal: abort.signal, headers: { Accept: "text/event-stream" } }).then(
        (res) => {
          if (!res.ok || !res.body) throw new Error(`Live updates answered ${res.status}.`);
          return res.body;
        }
      );
      connecting.add(connected);
      connected.finally(() => connecting.delete(connected)).then(async (stream) => {
        const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (; ; ) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += value;
          let cut;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const message2 = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = message2.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
            if (data && live) onEvent(JSON.parse(data));
          }
        }
      }).catch(() => void 0);
      return () => {
        live = false;
        abort.abort();
      };
    }
  };
}

// src/brains.ts
var SLOT = {
  watcher: { label: "Watcher", castLabel: "Watcher", residency: "always on", detail: "always on", loaded: true, use: "Triggers, sorting, routing." },
  driver: { label: "Driver", castLabel: "Daily driver", residency: "in memory", detail: "in memory", loaded: true, use: "Chat, writing, code help." },
  planner: {
    label: "Planner",
    castLabel: "Planner",
    residency: "on SSD",
    detail: "on SSD · loads on demand",
    loaded: false,
    use: "Loaded for plans and checks, then unloaded."
  }
};
function formatSize(bytes) {
  return `${(bytes / 1e9).toFixed(2)} GB`;
}
function brainsFromModels(models) {
  const usable = models.filter((m) => m && typeof m.name === "string" && m.name.trim() && m.name.length <= 120);
  if (!usable.length) return null;
  const sorted = [...usable].sort((a, b) => (a.size ?? 0) - (b.size ?? 0) || a.name.localeCompare(b.name));
  const last = sorted.length - 1;
  const pick = {
    watcher: sorted[0],
    driver: sorted[Math.ceil(last / 2)],
    planner: sorted[last]
  };
  return ["watcher", "driver", "planner"].map((slot) => {
    const m = pick[slot];
    const s = SLOT[slot];
    const gb = typeof m.size === "number" && m.size > 0 ? formatSize(m.size) : "";
    return {
      slot,
      label: s.label,
      castLabel: s.castLabel,
      model: m.name,
      detail: slot === "watcher" && gb ? `${gb} · ${s.detail}` : s.detail,
      residency: s.residency,
      loaded: m.loaded ?? s.loaded,
      size: m.parameterSize ?? gb,
      use: s.use
    };
  });
}

// src/voice.ts
function recognitionClass(scope = globalThis) {
  const g = scope;
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}
var REASON = {
  "not-allowed": "The browser was not allowed to use the microphone.",
  "service-not-allowed": "The browser was not allowed to use the microphone.",
  "audio-capture": "No microphone was found.",
  network: "The browser's speech service could not be reached.",
  "language-not-supported": "The browser does not support this language for speech."
};
function webSpeechListen(options = {}) {
  const Ctor = recognitionClass(options.scope);
  if (!Ctor) return null;
  return ({ signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve("");
    const r = new Ctor();
    r.lang = options.lang ?? (typeof navigator !== "undefined" ? navigator.language : "en-US");
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.continuous = false;
    let text = "";
    let failed = null;
    r.onresult = (e) => {
      text = Array.from(e.results).map((alternatives) => (alternatives[0]?.transcript ?? "").trim()).filter(Boolean).join(" ");
    };
    r.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") failed = REASON[e.error] ?? "Voice input stopped.";
    };
    r.onend = () => {
      signal?.removeEventListener("abort", stop);
      if (failed) reject(new Error(failed));
      else resolve(text);
    };
    const stop = () => r.abort();
    signal?.addEventListener("abort", stop, { once: true });
    r.start();
  });
}
function withVoice(host, options = {}) {
  const listen = host.listen ? null : webSpeechListen(options);
  return listen ? { ...host, listen } : host;
}
export {
  APPROVAL_LEVELS,
  CastView,
  DECISIONS,
  GENESIS_HASH,
  MAX_INTENT_LENGTH,
  PROPOSAL_LIMITS,
  PocketView,
  SAMPLE_PROJECT,
  SHADOW_RESET,
  ScottOS,
  ShadowFrame,
  SpeakButton,
  WorkspaceView,
  brainsFromModels,
  canonicalJson,
  createMemoryHost,
  createSigner,
  currentCard,
  formatSize,
  generateSignerKey,
  httpHost,
  keyIdFor,
  recordBody,
  sealRecord,
  sha256Hex,
  shortHash,
  signerFromKey,
  trustColor,
  useCast,
  useWorkspace,
  verifyRecords,
  webSpeechListen,
  withVoice
};
