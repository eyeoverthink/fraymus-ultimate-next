/* Scott OS component, for a browser bundler. Built by component/scripts/vendor-kit.mjs; do not edit, rebuild instead. */

// src/contract.ts
var APPROVAL_LEVELS = ["always", "risk", "auto"];
var DECISIONS = ["approve", "edit", "rollback"];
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
    async openFolder(agentId) {
      if (!store.agents.some((a) => a.id === agentId)) throw new Error("That agent is not in the cast.");
    }
  };
  return host;
}

// src/ui/CastView.tsx
import { useState as useState2 } from "react";

// src/ui/tokens.ts
var color = {
  page: "#0E0F11",
  panel: "#121316",
  surface: "#15171A",
  surfaceRaised: "#1B1E22",
  border: "#24272C",
  borderStrong: "#2E3238",
  text: "#E6E8EB",
  textBody: "#D2D6DC",
  textSoft: "#B4BAC3",
  textMuted: "#9AA1AB",
  textFaint: "#5A616B",
  good: "#5FCF8E",
  goodInk: "#0B1F14",
  attention: "#E8B44C",
  link: "#8FB8FF",
  danger: "#F2A0A6",
  info: "#A9C8FF",
  infoBorder: "#3A4A6B",
  infoBg: "#172032",
  beforeBg: "#1F1516",
  beforeBorder: "#3B2326",
  beforeMark: "#4A2428",
  afterBg: "#131F19",
  afterBorder: "#224231",
  afterMark: "#1F4A33"
};
var font = {
  body: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
  display: "'Space Grotesk', Inter, system-ui, sans-serif",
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
  AGENT_TURN: "#A9C8FF",
  TOOL_CALL: "#E6E8EB",
  TOOL_RESULT: "#7FE0A6",
  MODEL_RECEIPT: "#B4BAC3",
  HELD: "#F2C76B",
  CHECKPOINT: "#C5CAD2",
  INTENT: "#E3B5E8"
};
var statusStyle = {
  held: { label: "Held for approval", bg: "#3A2E12", fg: "#F2C76B", border: "#5A4517" },
  approved: { label: "Approved · sent", bg: "#143524", fg: "#7FE0A6", border: "#245C3D" },
  editing: { label: "Editing", bg: "#172032", fg: "#A9C8FF", border: "#3A4A6B" },
  rolled: { label: "Rolled back to draft", bg: "#26292E", fg: "#C5CAD2", border: "#3A3F47" }
};
var lineStateLabel = {
  done: "done",
  working: "working",
  waiting: "waiting on you"
};
var eyebrow = {
  fontSize: 11,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: color.textMuted
};
function trustColor(trust) {
  return trust < 0.35 ? color.attention : trust < 0.6 ? color.link : color.good;
}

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
import { jsx, jsxs } from "react/jsx-runtime";
var quietButton = {
  minHeight: TOUCH,
  padding: "0 16px",
  border: `1px solid ${color.borderStrong}`,
  borderRadius: 8,
  background: color.surface,
  color: color.text,
  fontFamily: "inherit",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer"
};
var off = (disabled) => disabled ? { opacity: 0.5, cursor: "not-allowed" } : {};
function Library({ professions, brains }) {
  return /* @__PURE__ */ jsxs(
    "nav",
    {
      "aria-label": "Library",
      style: {
        flex: "1 1 260px",
        boxSizing: "border-box",
        padding: 20,
        display: "flex",
        flexDirection: "column",
        gap: 22,
        borderRight: `1px solid ${color.border}`,
        background: color.panel
      },
      children: [
        /* @__PURE__ */ jsx("div", { style: { fontFamily: font.display, fontWeight: 600, fontSize: 16 }, children: "Scott OS" }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx("div", { style: eyebrow, children: "Profession cards" }),
          /* @__PURE__ */ jsx("ul", { "aria-label": "Profession cards", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 4 }, children: professions.map((p) => /* @__PURE__ */ jsx("li", { style: { padding: "8px 10px", borderRadius: 8 }, children: p.name }, p.id)) }),
          /* @__PURE__ */ jsx("div", { style: { fontSize: 12, color: color.textMuted }, children: "A new profession is a new file. No code changes." })
        ] }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx("div", { style: eyebrow, children: "Brains on this SSD" }),
          /* @__PURE__ */ jsx("ul", { "aria-label": "Brains", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: brains.map((b) => /* @__PURE__ */ jsxs(
            "li",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                gap: 2,
                padding: 10,
                border: `1px solid ${color.border}`,
                borderRadius: 8,
                background: color.surface
              },
              children: [
                /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                  /* @__PURE__ */ jsx("span", { style: { fontWeight: 500 }, children: b.castLabel }),
                  /* @__PURE__ */ jsx("span", { style: { color: b.loaded ? color.good : color.textMuted, fontSize: 12 }, children: b.residency })
                ] }),
                /* @__PURE__ */ jsxs("div", { style: { color: color.textMuted, fontSize: 12 }, children: [
                  b.size,
                  ". ",
                  b.use
                ] })
              ]
            },
            b.slot
          )) }),
          /* @__PURE__ */ jsx("div", { style: { fontSize: 12, color: color.textMuted }, children: "The router picks the smallest brain that can do the job." })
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
  const tint = agent.accent?.tint ?? color.surfaceRaised;
  const ink = agent.accent?.ink ?? color.text;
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
        gap: 12,
        padding: 18,
        border: `1px solid ${color.border}`,
        borderRadius: 12,
        background: color.surface
      },
      children: [
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", alignItems: "center", gap: 12 }, children: [
          /* @__PURE__ */ jsx(
            "div",
            {
              "aria-hidden": "true",
              style: {
                width: 44,
                height: 44,
                borderRadius: 10,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: font.display,
                fontWeight: 600,
                fontSize: 16,
                background: tint,
                color: ink
              },
              children: agent.mark
            }
          ),
          /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", minWidth: 0 }, children: [
            /* @__PURE__ */ jsx("h2", { style: { margin: 0, fontSize: 16, fontWeight: 600 }, children: agent.name }),
            /* @__PURE__ */ jsx("div", { style: { color: color.textMuted, fontSize: 13 }, children: agent.from })
          ] })
        ] }),
        /* @__PURE__ */ jsx("div", { style: { color: color.textBody }, children: agent.mind }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 }, children: [
          /* @__PURE__ */ jsxs(
            "span",
            {
              "data-testid": "wearing",
              style: { padding: "4px 10px", borderRadius: 999, fontSize: 12, fontWeight: 500, background: color.infoBg, color: color.info },
              children: [
                "Wearing: ",
                wearing
              ]
            }
          ),
          /* @__PURE__ */ jsxs("span", { style: { padding: "4px 10px", borderRadius: 999, fontSize: 12, background: color.surfaceRaised, color: "#C5CAD2" }, children: [
            "Runs on: ",
            brain
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 6 }, children: [
          /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, color: color.textMuted }, children: [
            /* @__PURE__ */ jsx("span", { children: "Trust in you" }),
            /* @__PURE__ */ jsx("span", { style: { fontFamily: font.mono }, children: trustText })
          ] }),
          /* @__PURE__ */ jsx(
            "div",
            {
              role: "img",
              "aria-label": `Trust ${trustText} out of 1`,
              style: { height: 6, borderRadius: 3, background: color.border, overflow: "hidden" },
              children: /* @__PURE__ */ jsx(
                "div",
                {
                  "data-testid": "trust-bar",
                  style: { height: 6, borderRadius: 3, width: `${Math.round(trust * 100)}%`, background: trustColor(trust) }
                }
              )
            }
          ),
          /* @__PURE__ */ jsx("div", { style: { fontSize: 12, color: color.textMuted }, children: agent.note })
        ] }),
        choosing && /* @__PURE__ */ jsx("div", { role: "group", "aria-label": `Profession cards for ${agent.name}`, style: { display: "flex", flexWrap: "wrap", gap: 6 }, children: professions.map((p) => {
          const current = p.id === agent.card;
          return /* @__PURE__ */ jsx(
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
                fontSize: 13,
                ...current ? { background: color.infoBg, color: color.info, borderColor: color.infoBorder } : {},
                ...off(busy)
              },
              children: p.name
            },
            p.id
          );
        }) }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto" }, children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              disabled: swapOff,
              "aria-expanded": choosing,
              title: canSwap ? void 0 : "This host can't swap cards yet",
              onClick: () => setChoosing((c) => !c),
              style: { ...quietButton, border: 0, background: color.text, color: color.page, fontWeight: 600, ...off(swapOff) },
              children: choosing ? "Keep this card" : "Swap card"
            }
          ),
          /* @__PURE__ */ jsx(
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
    return /* @__PURE__ */ jsx("div", { style: { padding: 20, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening the cast…" });
  }
  const sample = cast.agents[0];
  const folder = sample ? `cast/${sample.id}/` : "cast/<agent>/";
  const card = sample ? `${sample.card}.json` : "<card>.json";
  const quiet = (t) => /* @__PURE__ */ jsx("span", { style: { color: color.textMuted }, children: t });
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
        fontSize: 14,
        lineHeight: 1.45
      },
      children: [
        /* @__PURE__ */ jsx(Library, { professions: cast.professions, brains: cast.brains }),
        /* @__PURE__ */ jsxs("main", { style: { flex: "999 1 560px", minWidth: 0, boxSizing: "border-box", padding: 28, display: "flex", flexDirection: "column", gap: 22 }, children: [
          /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8, maxWidth: 720 }, children: [
            /* @__PURE__ */ jsx("div", { style: eyebrow, children: "Cast" }),
            /* @__PURE__ */ jsx("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 600, fontSize: 34, lineHeight: 1.15 }, children: "You adopt an agent. You do not download a model." }),
            /* @__PURE__ */ jsx("p", { style: { margin: 0, color: color.textSoft, fontSize: 15 }, children: "Each one is a folder: a life, a voice, memories of working with you, and whichever profession card they are wearing today. Swap the card and the work changes. The person does not." })
          ] }),
          notice && /* @__PURE__ */ jsx("div", { role: "alert", style: { padding: "10px 14px", borderRadius: 8, background: "#2A1518", color: color.danger }, children: notice }),
          /* @__PURE__ */ jsx("div", { style: { display: "flex", flexWrap: "wrap", gap: 16 }, children: cast.agents.map((a) => /* @__PURE__ */ jsx(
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
              boxSizing: "border-box",
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 16,
              borderLeft: `1px solid ${color.border}`,
              background: color.panel
            },
            children: [
              /* @__PURE__ */ jsx("div", { style: eyebrow, children: "Inside one folder" }),
              /* @__PURE__ */ jsxs(
                "div",
                {
                  "data-testid": "folder-tree",
                  style: {
                    fontFamily: font.mono,
                    fontSize: 13,
                    lineHeight: 1.9,
                    padding: 14,
                    border: `1px solid ${color.border}`,
                    borderRadius: 10,
                    background: color.page,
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
              /* @__PURE__ */ jsx("div", { style: { display: "flex", flexDirection: "column", gap: 10 }, children: [
                ["Install", " by copying a folder in.", color.good],
                ["Remove", " by deleting it.", color.good],
                ["Hand off", " work by handing over a project folder.", color.good],
                ["Memories change them slowly.", " Trust moves one small step per night of sleep.", color.attention]
              ].map(([head, rest, dash]) => /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: 10 }, children: [
                /* @__PURE__ */ jsx("span", { "aria-hidden": "true", style: { color: dash }, children: "—" }),
                /* @__PURE__ */ jsxs("span", { children: [
                  /* @__PURE__ */ jsx("strong", { style: { fontWeight: 600 }, children: head }),
                  rest
                ] })
              ] }, head)) }),
              /* @__PURE__ */ jsxs(
                "div",
                {
                  style: {
                    marginTop: "auto",
                    padding: 14,
                    border: `1px solid ${color.border}`,
                    borderRadius: 10,
                    background: color.surface,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6
                  },
                  children: [
                    /* @__PURE__ */ jsx("div", { style: { fontWeight: 600 }, children: "Unplug the SSD and they go with it." }),
                    /* @__PURE__ */ jsx("div", { style: { color: color.textMuted, fontSize: 13 }, children: "Models, memories, skills and projects all live on the drive. Nothing stays on the host machine." })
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
import { useState as useState4 } from "react";

// src/ui/useWorkspace.ts
import { useCallback as useCallback2, useEffect as useEffect2, useRef as useRef2, useState as useState3 } from "react";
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

// src/ui/PocketView.tsx
import { jsx as jsx2, jsxs as jsxs2 } from "react/jsx-runtime";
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
  const { workspace: ws, error, reload } = useWorkspace(host, projectId);
  const [busy, setBusy] = useState4(false);
  const [notice, setNotice] = useState4(null);
  const [draft, setDraft] = useState4("");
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
    return /* @__PURE__ */ jsx2("div", { style: { padding: 16, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening…" });
  }
  const card = ws.cards[0];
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
    borderRadius: 10,
    fontFamily: "inherit",
    fontSize: 15,
    cursor: "pointer"
  };
  return /* @__PURE__ */ jsxs2(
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
        fontSize: 14,
        lineHeight: 1.45
      },
      children: [
        /* @__PURE__ */ jsxs2("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
          /* @__PURE__ */ jsx2("div", { style: { fontFamily: font.display, fontWeight: 600, fontSize: 16 }, children: "Scott OS" }),
          ws.device && /* @__PURE__ */ jsxs2(
            "div",
            {
              "data-testid": "device",
              style: {
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "4px 10px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 500,
                background: ws.device.ok ? "#143524" : "#26292E",
                color: ws.device.ok ? "#7FE0A6" : color.textMuted
              },
              children: [
                ws.device.ok && /* @__PURE__ */ jsx2("svg", { width: "12", height: "12", viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", strokeWidth: "2", "aria-hidden": "true", children: /* @__PURE__ */ jsx2("path", { d: "M2.5 7.5l3 3 6-7" }) }),
                /* @__PURE__ */ jsx2("span", { children: ws.device.label })
              ]
            }
          )
        ] }),
        /* @__PURE__ */ jsxs2("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
          /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "Waiting on you" }),
          /* @__PURE__ */ jsx2("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 600, fontSize: 24, lineHeight: 1.2 }, children: waitingLine(open) })
        ] }),
        notice && /* @__PURE__ */ jsx2("div", { role: "alert", style: { padding: "10px 12px", borderRadius: 10, background: "#2A1518", color: color.danger }, children: notice }),
        card && s && /* @__PURE__ */ jsxs2(
          "article",
          {
            "aria-label": card.pocket.title,
            style: {
              display: "flex",
              flexDirection: "column",
              gap: 12,
              padding: 14,
              border: `1px solid ${s.border}`,
              borderRadius: 12,
              background: color.surface
            },
            children: [
              /* @__PURE__ */ jsxs2("div", { style: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }, children: [
                /* @__PURE__ */ jsxs2("div", { style: { display: "flex", flexDirection: "column", gap: 2 }, children: [
                  /* @__PURE__ */ jsx2("div", { style: { ...eyebrow, color: color.attention }, children: "External send" }),
                  /* @__PURE__ */ jsx2("h2", { style: { margin: 0, fontSize: 16, fontWeight: 600 }, children: card.pocket.title })
                ] }),
                /* @__PURE__ */ jsx2(
                  "div",
                  {
                    role: "status",
                    "data-testid": "pocket-status",
                    style: { flex: "none", padding: "4px 10px", borderRadius: 999, fontSize: 12, fontWeight: 500, background: s.bg, color: s.fg },
                    children: POCKET_STATUS[card.status]
                  }
                )
              ] }),
              /* @__PURE__ */ jsxs2("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
                /* @__PURE__ */ jsxs2(
                  "div",
                  {
                    "data-testid": "pocket-before",
                    style: { padding: 10, borderRadius: 8, background: color.beforeBg, border: `1px solid ${color.beforeBorder}`, fontSize: 13, lineHeight: 1.5 },
                    children: [
                      /* @__PURE__ */ jsx2("span", { style: { color: "#C9A0A4", fontSize: 12 }, children: "Before" }),
                      /* @__PURE__ */ jsx2("br", {}),
                      card.pocket.before
                    ]
                  }
                ),
                /* @__PURE__ */ jsxs2(
                  "div",
                  {
                    "data-testid": "pocket-after",
                    style: { padding: 10, borderRadius: 8, background: color.afterBg, border: `1px solid ${color.afterBorder}`, fontSize: 13, lineHeight: 1.5 },
                    children: [
                      /* @__PURE__ */ jsx2("span", { style: { color: "#9FCDB3", fontSize: 12 }, children: "After" }),
                      /* @__PURE__ */ jsx2("br", {}),
                      card.pocket.after
                    ]
                  }
                )
              ] }),
              /* @__PURE__ */ jsx2("div", { style: { fontSize: 12, color: color.textMuted }, children: card.pocket.byline }),
              /* @__PURE__ */ jsxs2("div", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    disabled: busy || closed,
                    onClick: () => decide("approve"),
                    style: { ...button, border: 0, background: color.good, color: color.goodInk, fontWeight: 600, ...off2(busy || closed) },
                    children: "Approve"
                  }
                ),
                /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    disabled: busy || closed,
                    onClick: () => decide("rollback"),
                    style: {
                      ...button,
                      border: `1px solid ${color.borderStrong}`,
                      background: color.surface,
                      color: color.text,
                      fontWeight: 500,
                      ...off2(busy || closed)
                    },
                    children: "Roll back"
                  }
                )
              ] })
            ]
          }
        ),
        ws.away.length > 0 && /* @__PURE__ */ jsxs2("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
          /* @__PURE__ */ jsx2("div", { style: eyebrow, children: "While you were away" }),
          /* @__PURE__ */ jsx2("ul", { "aria-label": "While you were away", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: ws.away.map((w) => /* @__PURE__ */ jsxs2(
            "li",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                gap: 2,
                padding: "10px 12px",
                border: `1px solid ${color.border}`,
                borderRadius: 10,
                background: color.surface
              },
              children: [
                /* @__PURE__ */ jsxs2("div", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                  /* @__PURE__ */ jsx2("span", { style: { fontWeight: 500 }, children: w.name }),
                  /* @__PURE__ */ jsx2("span", { style: { color: toneColor[w.tone], fontSize: 12 }, children: w.state })
                ] }),
                w.detail && /* @__PURE__ */ jsx2("div", { style: { color: color.textMuted, fontSize: 13 }, children: w.detail })
              ]
            },
            w.name
          )) })
        ] }),
        /* @__PURE__ */ jsxs2("form", { onSubmit: submit, style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }, children: [
          /* @__PURE__ */ jsx2("label", { htmlFor: "sos-pocket-intent", style: { fontSize: 12, color: color.textMuted }, children: "Tell them what you want next" }),
          /* @__PURE__ */ jsxs2("div", { style: { display: "flex", gap: 8 }, children: [
            /* @__PURE__ */ jsx2(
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
                  border: `1px solid ${color.borderStrong}`,
                  borderRadius: 10,
                  background: color.surface,
                  color: color.text,
                  fontFamily: "inherit",
                  fontSize: 15
                }
              }
            ),
            /* @__PURE__ */ jsx2(
              "button",
              {
                type: "button",
                "aria-label": "Speak",
                title: "Voice input isn't connected in this host yet",
                disabled: true,
                style: {
                  width: PHONE_TOUCH,
                  height: PHONE_TOUCH,
                  minHeight: PHONE_TOUCH,
                  flex: "none",
                  border: `1px solid ${color.borderStrong}`,
                  borderRadius: 10,
                  background: color.surface,
                  color: color.text,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  ...off2(true)
                },
                children: /* @__PURE__ */ jsxs2("svg", { width: "18", height: "18", viewBox: "0 0 18 18", fill: "none", stroke: "currentColor", strokeWidth: "1.6", "aria-hidden": "true", children: [
                  /* @__PURE__ */ jsx2("rect", { x: "6.5", y: "2", width: "5", height: "9", rx: "2.5" }),
                  /* @__PURE__ */ jsx2("path", { d: "M3.5 9a5.5 5.5 0 0 0 11 0M9 14.5V16.5" })
                ] })
              }
            )
          ] })
        ] })
      ]
    }
  );
}

// src/ui/ShadowFrame.tsx
import { useLayoutEffect, useRef as useRef3, useState as useState5 } from "react";
import { createPortal } from "react-dom";
import { jsx as jsx3 } from "react/jsx-runtime";
var SHADOW_RESET = `:host { all: initial; display: block; }
*, *::before, *::after { box-sizing: border-box; }
button, input { font: inherit; letter-spacing: inherit; text-transform: none; }
mark { color: inherit; }`;
function ShadowFrame({ children }) {
  const hostRef = useRef3(null);
  const [mount, setMount] = useState5(null);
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
  return /* @__PURE__ */ jsx3("div", { ref: hostRef, "data-scott-os-host": "", children: mount ? createPortal(children, mount) : null });
}

// src/ui/WorkspaceView.tsx
import { useState as useState6 } from "react";
import { Fragment, jsx as jsx4, jsxs as jsxs3 } from "react/jsx-runtime";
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
  borderRadius: 8,
  background: color.surface
};
var quietButton2 = {
  minHeight: TOUCH,
  padding: "0 18px",
  border: `1px solid ${color.borderStrong}`,
  borderRadius: 8,
  background: color.surface,
  color: color.text,
  fontFamily: "inherit",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer"
};
var disabledLook = (off3) => off3 ? { opacity: 0.5, cursor: "not-allowed" } : {};
function Eyebrow({ children, style }) {
  return /* @__PURE__ */ jsx4("div", { style: { ...eyebrow, ...style }, children });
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
      /* @__PURE__ */ jsx4("mark", { style: { background: mark, color: "inherit", borderRadius: 3, padding: "0 2px" }, children: first.h }, key++)
    );
    rest = rest.slice(first.i + first.h.length);
  }
  return /* @__PURE__ */ jsx4(Fragment, { children: parts });
}
function Header({
  brains,
  level,
  onLevel,
  busy
}) {
  return /* @__PURE__ */ jsxs3(
    "header",
    {
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "12px 20px",
        padding: "12px 20px",
        borderBottom: `1px solid ${color.border}`,
        background: color.panel
      },
      children: [
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", alignItems: "center", gap: 10 }, children: [
          /* @__PURE__ */ jsxs3("svg", { width: "22", height: "22", viewBox: "0 0 22 22", fill: "none", stroke: color.text, strokeWidth: "1.6", "aria-hidden": "true", children: [
            /* @__PURE__ */ jsx4("rect", { x: "2.5", y: "2.5", width: "17", height: "17", rx: "4" }),
            /* @__PURE__ */ jsx4("path", { d: "M7 8.5h8M7 13.5h5" })
          ] }),
          /* @__PURE__ */ jsx4("div", { style: { fontFamily: font.display, fontWeight: 600, fontSize: 16, letterSpacing: "0.01em" }, children: "Scott OS" })
        ] }),
        /* @__PURE__ */ jsx4("div", { style: { display: "flex", flexWrap: "wrap", gap: 8, flex: "1 1 420px" }, role: "list", "aria-label": "Model router", children: brains.map((b) => /* @__PURE__ */ jsxs3(
          "div",
          {
            role: "listitem",
            "data-brain": b.slot,
            style: { ...surfaceBox, display: "flex", alignItems: "center", gap: 8, padding: "6px 10px" },
            children: [
              /* @__PURE__ */ jsx4(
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
              /* @__PURE__ */ jsx4("span", { style: { color: color.textMuted }, children: b.label }),
              /* @__PURE__ */ jsx4("span", { style: { fontWeight: 500 }, children: b.model }),
              /* @__PURE__ */ jsx4("span", { style: { fontFamily: font.mono, fontSize: 12, color: color.textMuted }, children: b.detail })
            ]
          },
          b.slot
        )) }),
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
          /* @__PURE__ */ jsx4("div", { id: "sos-level-label", style: eyebrow, children: "Approval level" }),
          /* @__PURE__ */ jsx4(
            "div",
            {
              role: "group",
              "aria-labelledby": "sos-level-label",
              style: { display: "flex", border: `1px solid ${color.border}`, borderRadius: 8, overflow: "hidden" },
              children: APPROVAL_LEVELS.map((l, i) => {
                const on = l === level;
                return /* @__PURE__ */ jsx4(
                  "button",
                  {
                    type: "button",
                    "aria-pressed": on,
                    disabled: busy,
                    onClick: () => onLevel(l),
                    style: {
                      minHeight: TOUCH,
                      padding: "0 14px",
                      border: 0,
                      borderRight: i < APPROVAL_LEVELS.length - 1 ? `1px solid ${color.border}` : 0,
                      fontFamily: "inherit",
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: "pointer",
                      background: on ? color.text : color.surface,
                      color: on ? color.page : color.text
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
  return /* @__PURE__ */ jsxs3(
    "article",
    {
      "aria-label": card.title,
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 14,
        padding: 18,
        border: `1px solid ${s.border}`,
        borderRadius: 12,
        background: color.surface
      },
      children: [
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }, children: [
          /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 4 }, children: [
            /* @__PURE__ */ jsx4(Eyebrow, { style: { color: color.attention }, children: "Review card · external send" }),
            /* @__PURE__ */ jsx4("h2", { style: { margin: 0, fontFamily: font.display, fontWeight: 600, fontSize: 18 }, children: card.title }),
            /* @__PURE__ */ jsx4("div", { style: { color: color.textSoft }, children: card.summary })
          ] }),
          /* @__PURE__ */ jsx4(
            "div",
            {
              role: "status",
              "data-testid": "card-status",
              style: { padding: "4px 10px", borderRadius: 999, fontSize: 12, fontWeight: 500, background: s.bg, color: s.fg },
              children: s.label
            }
          )
        ] }),
        /* @__PURE__ */ jsx4("div", { style: { display: "flex", flexWrap: "wrap", gap: 12 }, children: [
          [card.before, color.beforeBg, color.beforeBorder, color.beforeMark],
          [card.after, color.afterBg, color.afterBorder, color.afterMark]
        ].map(([ex, bg, border, mark]) => /* @__PURE__ */ jsxs3("div", { style: { flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }, children: [
          /* @__PURE__ */ jsx4("div", { style: { fontSize: 12, color: color.textMuted }, children: ex.label }),
          /* @__PURE__ */ jsx4("div", { style: { padding: 12, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 14, lineHeight: 1.55 }, children: /* @__PURE__ */ jsx4(Marked, { excerpt: ex, mark }) })
        ] }, ex.label)) }),
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 16px", fontSize: 13, color: color.textSoft }, children: [
          card.checks.map((c) => /* @__PURE__ */ jsxs3("span", { style: { display: "contents" }, children: [
            /* @__PURE__ */ jsx4("span", { children: c }),
            /* @__PURE__ */ jsx4("span", { "aria-hidden": "true", style: { color: color.textFaint }, children: "·" })
          ] }, c)),
          /* @__PURE__ */ jsxs3("span", { children: [
            "Recipients: ",
            card.recipients
          ] })
        ] }),
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 }, children: [
          /* @__PURE__ */ jsx4(
            "button",
            {
              type: "button",
              disabled: off3,
              onClick: () => onDecide("approve"),
              style: {
                ...quietButton2,
                border: 0,
                background: color.good,
                color: color.goodInk,
                fontWeight: 600,
                ...disabledLook(off3)
              },
              children: "Approve and send"
            }
          ),
          /* @__PURE__ */ jsx4("button", { type: "button", disabled: off3, onClick: () => onDecide("edit"), style: { ...quietButton2, ...disabledLook(off3) }, children: "Edit" }),
          /* @__PURE__ */ jsx4("button", { type: "button", disabled: off3, onClick: () => onDecide("rollback"), style: { ...quietButton2, ...disabledLook(off3) }, children: "Roll back to draft" })
        ] })
      ]
    }
  );
}
function NoteCardView({ note }) {
  return /* @__PURE__ */ jsxs3(
    "article",
    {
      "aria-label": note.title,
      style: {
        flex: "1 1 300px",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: 16,
        border: `1px solid ${color.border}`,
        borderRadius: 12,
        background: color.surface
      },
      children: [
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
          /* @__PURE__ */ jsx4("h2", { style: { margin: 0, fontSize: 15, fontWeight: 600 }, children: note.title }),
          /* @__PURE__ */ jsx4("span", { style: { color: color.textMuted, fontSize: 12 }, children: note.byline })
        ] }),
        note.kind === "findings" ? /* @__PURE__ */ jsx4("ol", { style: { margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6, color: color.textBody }, children: note.lines.map((l) => /* @__PURE__ */ jsx4("li", { children: l.text }, l.text)) }) : /* @__PURE__ */ jsx4("div", { style: { display: "flex", flexDirection: "column", gap: 8, color: color.textBody }, children: note.lines.map((l) => /* @__PURE__ */ jsx4("div", { style: l.quiet ? { color: color.textMuted } : void 0, children: l.text }, l.text)) }),
        /* @__PURE__ */ jsx4("div", { style: { fontSize: 12, color: color.textMuted }, children: note.footer })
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
  const body = /* @__PURE__ */ jsxs3(Fragment, { children: [
    /* @__PURE__ */ jsxs3("div", { style: { display: "flex", justifyContent: "space-between", gap: 8, fontFamily: font.mono, fontSize: 12 }, children: [
      /* @__PURE__ */ jsx4("span", { style: { color: recordTone[e.type] }, children: e.type }),
      /* @__PURE__ */ jsxs3("span", { style: { color: color.textMuted }, children: [
        "#",
        e.seq,
        " · ",
        hash
      ] })
    ] }),
    /* @__PURE__ */ jsx4("div", { style: { fontSize: 13 }, children: e.what }),
    /* @__PURE__ */ jsx4("div", { style: { fontSize: 12, color: color.textMuted }, children: e.who })
  ] });
  const box = {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: "10px 12px",
    border: `1px solid ${border}`,
    borderRadius: 8,
    background: color.surface
  };
  return /* @__PURE__ */ jsx4("li", { "data-seq": e.seq, "data-kind": row.kind, style: choosing && row.kind === "record" ? { listStyle: "none" } : box, children: choosing && row.kind === "record" ? /* @__PURE__ */ jsx4(
    "button",
    {
      type: "button",
      "aria-label": `Branch from #${e.seq}`,
      onClick: () => onPick(e.seq),
      style: { ...box, width: "100%", minHeight: TOUCH, textAlign: "left", color: color.text, fontFamily: "inherit", cursor: "pointer" },
      children: body
    }
  ) : body });
}
function WorkspaceView({ host, projectId, onDecision, onIntentChange, onLevelChange }) {
  const { workspace: ws, timeline, chain, error, reload } = useWorkspace(host, projectId);
  const [busy, setBusy] = useState6(false);
  const [notice, setNotice] = useState6(null);
  const [draft, setDraft] = useState6("");
  const [choosing, setChoosing] = useState6(false);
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
    return /* @__PURE__ */ jsx4("div", { style: { padding: 20, color: color.textMuted }, role: error ? "alert" : "status", children: error ?? "Opening the workspace…" });
  }
  const card = ws.cards[0];
  const rows = [
    ...timeline.pending ? [{ kind: "pending", entry: timeline.pending }] : [],
    ...timeline.records.map((r) => ({ kind: "record", entry: r }))
  ];
  const topBorder = card ? statusStyle[card.status].border : color.border;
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
  return /* @__PURE__ */ jsxs3(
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
        fontSize: 14,
        lineHeight: 1.45
      },
      children: [
        /* @__PURE__ */ jsx4(Header, { brains: ws.brains, level: ws.level, onLevel: (l) => void setLevel(l), busy }),
        notice && /* @__PURE__ */ jsx4("div", { role: "alert", style: { padding: "10px 20px", background: "#2A1518", color: color.danger, borderBottom: `1px solid ${color.border}` }, children: notice }),
        /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexWrap: "wrap", flex: 1, alignItems: "stretch" }, children: [
          /* @__PURE__ */ jsxs3("section", { "aria-label": "Intent", style: { ...panel, flex: "1 1 280px", gap: 20, borderRight: `1px solid ${color.border}` }, children: [
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx4(Eyebrow, { children: "Intent" }),
              /* @__PURE__ */ jsx4("h1", { style: { margin: 0, fontFamily: font.display, fontWeight: 600, fontSize: 24, lineHeight: 1.2 }, children: ws.intent.title }),
              /* @__PURE__ */ jsx4("p", { style: { margin: 0, color: color.textSoft }, children: ws.intent.detail })
            ] }),
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx4(Eyebrow, { children: "Constraints" }),
              /* @__PURE__ */ jsx4("ul", { style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.constraints.map((c) => /* @__PURE__ */ jsxs3("li", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx4("span", { "aria-hidden": "true", style: { color: toneColor[c.tone] }, children: "—" }),
                /* @__PURE__ */ jsx4("span", { children: c.text })
              ] }, c.text)) })
            ] }),
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx4(Eyebrow, { children: "Line" }),
              /* @__PURE__ */ jsx4("ol", { "aria-label": "Line", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.line.map((m) => {
                const waiting = m.state === "waiting";
                return /* @__PURE__ */ jsxs3(
                  "li",
                  {
                    style: {
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "8px 10px",
                      border: `1px solid ${waiting ? color.infoBorder : color.border}`,
                      borderRadius: 8,
                      background: waiting ? color.infoBg : color.surface
                    },
                    children: [
                      /* @__PURE__ */ jsx4("span", { children: m.name }),
                      /* @__PURE__ */ jsxs3("span", { style: { color: waiting ? color.link : color.textMuted }, children: [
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
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: [
              /* @__PURE__ */ jsx4(Eyebrow, { children: "Ambient watchers" }),
              /* @__PURE__ */ jsx4("ul", { "aria-label": "Ambient watchers", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }, children: ws.watchers.map((w) => /* @__PURE__ */ jsxs3("li", { style: { display: "flex", justifyContent: "space-between", gap: 8 }, children: [
                /* @__PURE__ */ jsx4("span", { children: w.name }),
                /* @__PURE__ */ jsx4("span", { style: { color: toneColor[w.tone] }, children: w.state })
              ] }, w.name)) })
            ] }),
            /* @__PURE__ */ jsxs3("form", { onSubmit: submitIntent, style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }, children: [
              /* @__PURE__ */ jsx4("label", { htmlFor: "sos-intent-input", style: { fontSize: 12, color: color.textMuted }, children: "Change the intent" }),
              /* @__PURE__ */ jsxs3("div", { style: { display: "flex", gap: 8 }, children: [
                /* @__PURE__ */ jsx4(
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
                      border: `1px solid ${color.borderStrong}`,
                      borderRadius: 8,
                      background: color.page,
                      color: color.text,
                      fontFamily: "inherit",
                      fontSize: 14
                    }
                  }
                ),
                /* @__PURE__ */ jsx4(
                  "button",
                  {
                    type: "button",
                    "aria-label": "Speak",
                    title: "Voice input isn't connected in this host yet",
                    disabled: true,
                    style: {
                      width: TOUCH,
                      height: TOUCH,
                      minHeight: TOUCH,
                      border: `1px solid ${color.borderStrong}`,
                      borderRadius: 8,
                      background: color.surface,
                      color: color.text,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      ...disabledLook(true)
                    },
                    children: /* @__PURE__ */ jsxs3("svg", { width: "18", height: "18", viewBox: "0 0 18 18", fill: "none", stroke: "currentColor", strokeWidth: "1.6", "aria-hidden": "true", children: [
                      /* @__PURE__ */ jsx4("rect", { x: "6.5", y: "2", width: "5", height: "9", rx: "2.5" }),
                      /* @__PURE__ */ jsx4("path", { d: "M3.5 9a5.5 5.5 0 0 0 11 0M9 14.5V16.5" })
                    ] })
                  }
                )
              ] })
            ] })
          ] }),
          /* @__PURE__ */ jsxs3("section", { "aria-label": "Canvas", style: { ...panel, background: "transparent", flex: "999 1 560px", minWidth: 0, gap: 16 }, children: [
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
              /* @__PURE__ */ jsxs3(Eyebrow, { children: [
                "Canvas · ",
                ws.cards.length + ws.notes.length,
                " artifacts"
              ] }),
              /* @__PURE__ */ jsx4("div", { style: { fontFamily: font.mono, fontSize: 12, color: color.textMuted }, children: ws.canvas.path })
            ] }),
            card ? /* @__PURE__ */ jsx4(ReviewCardView, { card, busy, onDecide: (d) => void decide(d) }) : /* @__PURE__ */ jsx4("div", { style: { color: color.textMuted }, children: "Nothing is waiting on you." }),
            ws.notes.length > 0 && /* @__PURE__ */ jsx4("div", { style: { display: "flex", flexWrap: "wrap", gap: 16 }, children: ws.notes.map((n) => /* @__PURE__ */ jsx4(NoteCardView, { note: n }, n.id)) })
          ] }),
          /* @__PURE__ */ jsxs3("aside", { "aria-label": "Timeline and proof", style: { ...panel, flex: "1 1 320px", gap: 14, borderLeft: `1px solid ${color.border}` }, children: [
            /* @__PURE__ */ jsxs3("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }, children: [
              /* @__PURE__ */ jsx4(Eyebrow, { children: "Timeline · proof" }),
              chain?.ok ? /* @__PURE__ */ jsxs3("div", { "data-testid": "chain-badge", style: { display: "flex", alignItems: "center", gap: 6, color: color.good, fontSize: 12 }, children: [
                /* @__PURE__ */ jsx4("svg", { width: "14", height: "14", viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", strokeWidth: "1.8", "aria-hidden": "true", children: /* @__PURE__ */ jsx4("path", { d: "M2.5 7.5l3 3 6-7" }) }),
                /* @__PURE__ */ jsx4("span", { children: "Chain verified" })
              ] }) : /* @__PURE__ */ jsx4("div", { "data-testid": "chain-badge", role: "alert", title: chain?.reason, style: { color: color.danger, fontSize: 12 }, children: chain ? `Chain check failed${chain.badSeq ? ` at #${chain.badSeq}` : ""}` : "Checking chain…" })
            ] }),
            /* @__PURE__ */ jsx4("ol", { "aria-label": "Timeline", style: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }, children: rows.map((row, i) => /* @__PURE__ */ jsx4(
              TimelineRow,
              {
                row,
                border: i === 0 ? topBorder : color.border,
                choosing,
                onPick: (seq) => void branch(seq)
              },
              `${row.kind}-${row.entry.seq}`
            )) }),
            /* @__PURE__ */ jsxs3("div", { style: { marginTop: "auto", display: "flex", flexDirection: "column", gap: 8, paddingTop: 12, borderTop: `1px solid ${color.border}` }, children: [
              /* @__PURE__ */ jsx4("div", { style: { fontSize: 12, color: color.textMuted }, children: choosing ? "Pick the step to branch from." : "Every call is written here before it runs. Signed by this node's key." }),
              /* @__PURE__ */ jsx4(
                "button",
                {
                  type: "button",
                  disabled: !host.branchFrom || busy,
                  title: host.branchFrom ? void 0 : "This host can't branch yet",
                  onClick: () => setChoosing((c) => !c),
                  style: { ...quietButton2, ...disabledLook(!host.branchFrom || busy) },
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
import { jsx as jsx5 } from "react/jsx-runtime";
function ScottOS({ view = "workspace", isolate = true, ...props }) {
  const screen = /* @__PURE__ */ jsx5("div", { className: "scott-os", "data-view": view, style: { background: color.page, color: color.text, fontFamily: font.body }, children: view === "workspace" ? /* @__PURE__ */ jsx5(
    WorkspaceView,
    {
      host: props.host,
      ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
      ...props.onDecision ? { onDecision: props.onDecision } : {},
      ...props.onIntentChange ? { onIntentChange: props.onIntentChange } : {},
      ...props.onLevelChange ? { onLevelChange: props.onLevelChange } : {}
    }
  ) : view === "cast" ? /* @__PURE__ */ jsx5(
    CastView,
    {
      host: props.host,
      ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
      ...props.onSwap ? { onSwap: props.onSwap } : {}
    }
  ) : /* @__PURE__ */ jsx5(
    PocketView,
    {
      host: props.host,
      ...props.projectId !== void 0 ? { projectId: props.projectId } : {},
      ...props.onDecision ? { onDecision: props.onDecision } : {},
      ...props.onIntentChange ? { onIntentChange: props.onIntentChange } : {}
    }
  ) });
  return isolate ? /* @__PURE__ */ jsx5(ShadowFrame, { children: screen }) : screen;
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
export {
  APPROVAL_LEVELS,
  CastView,
  DECISIONS,
  GENESIS_HASH,
  MAX_INTENT_LENGTH,
  PocketView,
  SAMPLE_PROJECT,
  SHADOW_RESET,
  ScottOS,
  ShadowFrame,
  WorkspaceView,
  canonicalJson,
  createMemoryHost,
  createSigner,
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
  verifyRecords
};
