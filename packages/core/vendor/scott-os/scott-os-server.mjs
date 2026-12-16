/* Scott OS server face, for Node 22+. Built by component/scripts/vendor-kit.mjs; do not edit, rebuild instead. */

// src/contract.ts
var APPROVAL_LEVELS = ["always", "risk", "auto"];
var DECISIONS = ["approve", "edit", "rollback"];
var MAX_INTENT_LENGTH = 280;

// src/server/mount.ts
var LOOPBACK = /* @__PURE__ */ new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
function loopbackOnly(req, res) {
  if (res.locals && "local" in res.locals) return res.locals.local === true;
  return LOOPBACK.has(req.socket?.remoteAddress ?? "");
}
var PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
var isRefusal = (e) => e instanceof Error && !("code" in e) && e.message.length > 0 && e.message.length < 300;
function mountScottOS(router, deps) {
  const isLocal = deps.isLocal ?? loopbackOnly;
  const changeHeader = (deps.changeHeader ?? "x-scott-os").toLowerCase();
  const route = (method, fn) => async (req, res) => {
    res.set({ "Cache-Control": "no-store" });
    if (!isLocal(req, res)) return res.sendStatus(403);
    if (req.headers["sec-fetch-site"] === "cross-site") return res.sendStatus(403);
    if (method === "post" && req.headers[changeHeader] !== "1") return res.sendStatus(403);
    const projectId = req.params.id ?? "";
    if (!PROJECT_ID.test(projectId)) return res.status(400).json({ error: "That project id is not valid." });
    let host;
    try {
      host = await deps.host(projectId);
    } catch {
      return res.status(404).json({ error: "That project could not be opened." });
    }
    try {
      const out = await fn(host, projectId, req, res);
      if (out !== void 0) res.json(out);
    } catch (e) {
      if (isRefusal(e)) return res.status(400).json({ error: e.message });
      return res.status(500).json({ error: "Something went wrong on the server." });
    }
    return void 0;
  };
  const body = (req) => req.body && typeof req.body === "object" ? req.body : {};
  const text = (v, name) => {
    if (typeof v !== "string") throw new Error(`Send ${name} as text.`);
    return v;
  };
  router.get("/scott/workspace", route("get", (h, id) => h.getWorkspace(id)));
  router.get(
    "/scott/timeline",
    route("get", (h, id, req) => {
      const raw = req.query.after;
      if (raw === void 0) return h.getTimeline(id);
      const after = Number(raw);
      if (!Number.isInteger(after)) throw new Error("after must be a record number.");
      return h.getTimeline(id, { after });
    })
  );
  router.get("/scott/verify", route("get", (h, id) => h.verifyChain(id)));
  router.get("/scott/cast", route("get", (h, id) => h.listCast(id)));
  router.post(
    "/scott/decide",
    route("post", async (h, id, req) => {
      const b = body(req);
      const decision = text(b.decision, "decision");
      if (!DECISIONS.includes(decision)) return { ok: false, reason: "Unknown decision." };
      return h.decide(text(b.cardId, "cardId"), decision, id);
    })
  );
  router.post("/scott/intent", route("post", (h, id, req) => h.setIntent(text(body(req).text, "text"), id)));
  router.post(
    "/scott/level",
    route("post", async (h, id, req) => {
      const level = text(body(req).level, "level");
      if (!APPROVAL_LEVELS.includes(level)) throw new Error("Unknown approval level.");
      return { level: await h.setApprovalLevel(level, id) };
    })
  );
  router.post(
    "/scott/branch",
    route("post", async (h, id, req) => {
      if (!h.branchFrom) throw new Error("This host does not branch.");
      const seq = body(req).seq;
      if (typeof seq !== "number" || !Number.isInteger(seq)) throw new Error("Send seq as a record number.");
      return h.branchFrom(seq, id);
    })
  );
  router.post(
    "/scott/swap",
    route("post", async (h, id, req) => {
      if (!h.swapCard) throw new Error("This host does not swap cards.");
      const b = body(req);
      return h.swapCard(text(b.agentId, "agentId"), text(b.professionId, "professionId"), id);
    })
  );
  router.post(
    "/scott/folder",
    route("post", async (h, id, req) => {
      if (!h.openFolder) throw new Error("This host does not open folders.");
      await h.openFolder(text(body(req).agentId, "agentId"), id);
      return { ok: true };
    })
  );
  router.get(
    "/scott/events",
    route("get", async (h, id, req, res) => {
      if (!h.subscribe) throw new Error("This host has no live updates.");
      res.status(200);
      res.set({ "Content-Type": "text/event-stream", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      const stop = h.subscribe(id, (event) => res.write(`data: ${JSON.stringify(event)}

`));
      res.flushHeaders?.();
      res.write(": connected\n\n");
      req.on("close", stop);
      res.on?.("close", stop);
      return void 0;
    })
  );
}

// src/server/file-host.ts
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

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
    async sign(message) {
      return toBase64(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, utf8(message)));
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
    async sign(message) {
      return toBase64(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, utf8(message)));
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

// src/server/file-host.ts
var LEDGER_FILE = "ledger.jsonl";
var STATE_FILE = "state.json";
var KEY_FILE = "key.jwk";
var LedgerBrokenError = class extends Error {
};
async function loadKey(dir, hasRecords) {
  const file = join(dir, KEY_FILE);
  if (existsSync(file)) return signerFromKey(JSON.parse(await readFile(file, "utf8")));
  if (hasRecords) throw new Error(`${file} is missing, so the records in this folder can no longer be signed or checked.`);
  const key = await generateSignerKey();
  await writeFile(file, JSON.stringify(key), { flag: "wx", mode: 384 });
  return signerFromKey(key);
}
async function readLedgerFile(dir) {
  const file = join(dir, LEDGER_FILE);
  if (!existsSync(file)) return [];
  const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l.trim() !== "");
  return lines.map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new LedgerBrokenError(`Line ${i + 1} of ${LEDGER_FILE} is not a record.`);
    }
  });
}
async function openFileHost(options) {
  const { dir } = options;
  await mkdir(dir, { recursive: true });
  const ledgerPath = join(dir, LEDGER_FILE);
  const statePath = join(dir, STATE_FILE);
  const records = await readLedgerFile(dir).catch(() => null);
  const signer = await loadKey(dir, records === null || records.length > 0);
  const saved = existsSync(statePath) ? JSON.parse(await readFile(statePath, "utf8")) : null;
  if (!saved && records?.length !== 0)
    throw new Error(`${statePath} is missing, but ${LEDGER_FILE} has records. Restore state.json before opening this project.`);
  const start = saved ? { restore: { state: saved, records: records ?? [] } } : { empty: options.seed !== "sample" };
  async function checkFile() {
    let onDisk;
    try {
      onDisk = await readLedgerFile(dir);
    } catch (e) {
      return { ok: false, count: 0, head: "", keyId: signer.keyId, publicKey: signer.publicKey, reason: e.message };
    }
    const result = await verifyRecords(onDisk, signer.publicKey);
    return { ...result, keyId: signer.keyId, publicKey: signer.publicKey };
  }
  const inner = await createMemoryHost({
    signer,
    ...options.now ? { now: options.now } : {},
    ...start,
    persist: {
      async record(record) {
        const handle = await open(ledgerPath, "a");
        try {
          await handle.appendFile(JSON.stringify(record) + "\n");
          await handle.sync();
        } finally {
          await handle.close();
        }
      },
      async state(state) {
        const tmp = `${statePath}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(state, null, 2));
        await rename(tmp, statePath);
      }
    },
    async beforeWrite() {
      const check = await checkFile();
      if (!check.ok)
        throw new LedgerBrokenError(
          `The record file failed its check${check.badSeq ? ` at #${check.badSeq}` : ""}, so nothing new is written until it is restored.`
        );
    }
  });
  const { store: _store, ...host } = inner;
  void _store;
  return {
    ...host,
    dir,
    verifyChain: () => checkFile(),
    readLedger: () => readLedgerFile(dir)
  };
}

// src/server/standalone.ts
import { createServer } from "node:http";
import { join as join2 } from "node:path";
var LOOPBACK2 = /* @__PURE__ */ new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
var MAX_BODY = 64 * 1024;
function projectHosts(dataDir, options = {}) {
  const open2 = /* @__PURE__ */ new Map();
  return (projectId) => {
    if (!PROJECT_ID.test(projectId)) return Promise.reject(new Error("That project id is not valid."));
    let host = open2.get(projectId);
    if (!host) {
      host = openFileHost({ dir: join2(dataDir, projectId), ...options });
      host.catch(() => open2.delete(projectId));
      open2.set(projectId, host);
    }
    return host;
  };
}
async function startScottServer(options) {
  const routes = [];
  mountScottOS(
    {
      get: (path, handler) => routes.push({ method: "GET", path, handler }),
      post: (path, handler) => routes.push({ method: "POST", path, handler })
    },
    {
      host: projectHosts(options.dataDir, {
        ...options.seed ? { seed: options.seed } : {},
        ...options.now ? { now: options.now } : {}
      })
    }
  );
  let port = 0;
  const server = createServer(async (req, raw) => {
    const url = new URL(req.url ?? "/", "http://placeholder");
    const res = wrap(raw);
    const host = req.headers.host ?? "";
    const local = LOOPBACK2.has(req.socket.remoteAddress ?? "") && [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host) && (req.headers.origin === void 0 || req.headers.origin === `http://${host}`);
    res.locals.local = local;
    raw.setHeader("X-Content-Type-Options", "nosniff");
    raw.setHeader("Referrer-Policy", "no-referrer");
    if (!local) return res.sendStatus(403);
    const m = url.pathname.match(/^\/api\/projects\/([^/]+)(\/scott\/[a-z]+)$/);
    const route = m && routes.find((r) => r.method === req.method && r.path === m[2]);
    if (!m || !route) return res.status(404).json({ error: "Not found." });
    let body;
    if (req.method === "POST") {
      try {
        body = await readJson(req);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
    }
    const request = {
      params: { id: decodeURIComponent(m[1]) },
      query: Object.fromEntries(url.searchParams),
      body,
      headers: req.headers,
      socket: req.socket,
      on: (event, fn) => req.on(event, fn)
    };
    await route.handler(request, res);
    if (!raw.headersSent && raw.getHeader("Content-Type") !== "text/event-stream") res.sendStatus(500);
    return void 0;
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.hostname ?? "127.0.0.1", () => resolve());
  });
  port = server.address().port;
  const shown = options.hostname && options.hostname !== "0.0.0.0" ? options.hostname : "127.0.0.1";
  return {
    projectsUrl: `http://${shown.includes(":") ? `[${shown}]` : shown}:${port}/api/projects`,
    port,
    server,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("The request is too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Send the request body as JSON."));
      }
    });
    req.on("error", reject);
  });
}
function wrap(raw) {
  const res = {
    locals: {},
    get statusCode() {
      return raw.statusCode;
    },
    status(code) {
      raw.statusCode = code;
      return res;
    },
    json(body) {
      if (raw.headersSent) return;
      raw.setHeader("Content-Type", "application/json; charset=utf-8");
      raw.end(JSON.stringify(body));
    },
    sendStatus(code) {
      if (raw.headersSent) return;
      raw.statusCode = code;
      raw.setHeader("Content-Type", "text/plain; charset=utf-8");
      raw.end(code === 403 ? "Forbidden" : code === 500 ? "Server error" : String(code));
    },
    set(headers) {
      for (const [k, v] of Object.entries(headers)) raw.setHeader(k, v);
    },
    write(chunk) {
      return raw.write(chunk);
    },
    flushHeaders() {
      raw.flushHeaders();
    },
    on(event, fn) {
      return raw.on(event, fn);
    }
  };
  return res;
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
      const message = data && typeof data === "object" && "error" in data ? String(data.error) : "";
      throw new Error(message || `The Scott OS server answered ${res.status}.`);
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
            const message = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = message.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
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
  KEY_FILE,
  LEDGER_FILE,
  LedgerBrokenError,
  PROJECT_ID,
  STATE_FILE,
  httpHost,
  loopbackOnly,
  mountScottOS,
  openFileHost,
  projectHosts,
  readLedgerFile,
  startScottServer
};
