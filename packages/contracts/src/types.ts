// Shared contracts for Fraymus Ultimate Next. Each type matches a JSON Schema in ../schemas.
// The schemas are the source of truth; these types exist so TypeScript code gets the same shape.

export type AppRole = 'app' | 'dependency';
export type RestartPolicy = 'no' | 'always' | 'unless-stopped' | 'on-failure';

export interface AppPort {
  container: number;
  protocol: 'tcp' | 'udp';
  /** null: exposed on the app network only, not published on the host. */
  host: number | null;
  /** Host address to publish on; left out means every address. */
  bind?: '127.0.0.1' | '0.0.0.0';
}

export interface AppVolume {
  /** Host path. `${storage}` is the box's storage root, filled in at install time. */
  source: string;
  target: string;
  /** Bind options after the second colon, such as "ro". */
  mode: string | null;
}

export interface AppEnv {
  name: string;
  value: string;
}

export type AppUi = null | { port: number; https: boolean } | { path: string };

export interface AppRequirements {
  minMemoryMB: number;
  minDiskMB: number;
}

export interface AppOrigin {
  repo: string;
  commit: string;
  path: string;
}

/** fraymus-app/1: one installable program. */
export interface AppManifest {
  schema: 'fraymus-app/1';
  id: string;
  name: string;
  description?: string | null;
  poweredBy?: string | null;
  category?: string | null;
  icon?: string | null;
  order?: number | null;
  sourceRepo?: string | null;
  image: string;
  command?: string | null;
  role: AppRole;
  dependsOn: string | null;
  restart: RestartPolicy;
  ports: AppPort[];
  volumes: AppVolume[];
  env: AppEnv[];
  ui: AppUi;
  requirements: AppRequirements | null;
  /** Stack this app belongs to; members share secrets and the stack's own network. */
  stack?: string | null;
  /** Secrets the env refers to as ${secret:NAME}. */
  secrets?: AppSecret[];
  /** nvidia: needs an NVIDIA card. any: NVIDIA, AMD (ROCm) or CPU, whatever the machine profile found. */
  gpu?: 'nvidia' | 'any' | null;
  /** Images to run instead of image on a given card (Ollama's ROCm build on AMD). */
  gpuImages?: { amd?: string };
  /** ollama: the installer adds the machine profile's Ollama settings. */
  tuning?: 'ollama' | null;
  healthcheck?: AppHealthcheck | null;
  /** One-off step in a throwaway container of the same image before the app starts. */
  prepare?: { command: string[]; user: string | null } | null;
  configs?: { target: string; content: string }[];
  hostGateway?: boolean;
  shmSizeMB?: number;
  dockerExtra: { hostConfig: Record<string, unknown>; container: Record<string, unknown> };
  origin?: AppOrigin;
}

export interface AppSecret {
  name: string;
  generate: boolean;
  optional: boolean;
  description?: string;
}

export interface AppHealthcheck {
  test: string[];
  intervalSec: number;
  timeoutSec: number;
  retries: number;
  startPeriodSec: number;
}

/** fraymus-stack/1: apps installed together. */
export interface StackManifest {
  schema: 'fraymus-stack/1';
  id: string;
  name: string;
  description: string;
  members: AppManifest[];
  leftOut: { name: string; reason: string }[];
  origin?: AppOrigin;
}

/** fraymus-tool/1: one action an agent can take. */
export interface ToolSpec {
  schema: 'fraymus-tool/1';
  name: string;
  description: string;
  source: { kind: 'builtin' } | { kind: 'mcp'; server: string; tool: string };
  input: Record<string, unknown>;
  risk: 'low' | 'high';
  readOnly: boolean;
  sandbox: null | { network: 'none' | 'agent' | 'bridge'; timeoutSeconds: number };
  fills?: { field: string; fromTool: string }[];
}

/** fraymus-skill/1: a versioned, hash-pinned skill. */
export interface SkillSpec {
  schema: 'fraymus-skill/1';
  id: string;
  version: string;
  title: string;
  description?: string;
  entry: string;
  sha256: string;
  tools: string[];
  exam: { status: 'untested' | 'PASS' | 'FAIL'; reportSha256?: string; signature?: string; keyId?: string };
}

export type ProviderCapability = 'text' | 'image' | 'video' | 'audio' | 'speech' | 'transcribe' | 'embed' | 'vision';

/** fraymus-provider/1: a model source behind the gateway. */
export interface ModelProvider {
  schema: 'fraymus-provider/1';
  id: string;
  name: string;
  version: string;
  kind: 'local' | 'online';
  capabilities: ProviderCapability[];
  description?: string;
  entry: string;
  settings: {
    key: string;
    label: string;
    type: 'text' | 'url' | 'secret' | 'number' | 'boolean';
    required?: boolean;
    default?: unknown;
    help?: string;
  }[];
  network: 'loopback' | 'lan' | 'internet';
}

/** fraymus-content/1: one piece of offline content. */
export interface ContentSource {
  schema: 'fraymus-content/1';
  id: string;
  kind: 'zim' | 'pmtiles' | 'kolibri-channel' | 'documents' | 'model';
  title: string;
  language?: string;
  url: string;
  sha256?: string;
  sizeBytes: number | null;
  license: string;
  servedBy?: string;
}

export type ReceiptType =
  | 'AGENT_TURN'
  | 'TOOL_CALL'
  | 'TOOL_RESULT'
  | 'MODEL_RECEIPT'
  | 'HELD'
  | 'CHECKPOINT'
  | 'INTENT'
  | 'APPROVAL'
  | 'INSTALL'
  | 'UNINSTALL'
  | 'UPDATE'
  /** An app started or stopped. */
  | 'START'
  | 'STOP'
  /** Sign-in, sign-out, users and access tokens. */
  | 'ACCESS'
  /** A document added to, removed from or switched on or off in the knowledge base. */
  | 'KNOWLEDGE'
  /** A fact stored in the shared long-term memory, or a write to the association network (digests only). */
  | 'MEMORY'
  | 'IMPORT';

/** fraymus-receipt/1: one signed record on the proof chain (Scott OS TimelineRecord shape). */
export interface Receipt {
  seq: number;
  type: ReceiptType;
  what: string;
  who: string;
  at: string;
  prevHash: string;
  hash: string;
  signature: string;
  keyId: string;
}

/** fraymus-approval/1: a high-risk action waiting on the owner. */
export interface Approval {
  schema: 'fraymus-approval/1';
  id: string;
  tool: string;
  summary: string;
  argsSha256?: string;
  risk: 'low' | 'high';
  requestedBy: string;
  requestedAt: string;
  expiresAt: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decidedBy?: string;
  decidedAt?: string;
  receiptHash?: string;
}

/** fraymus-install-plan/1: one thing the installer is asked to do to one app, signed by the core. */
export interface InstallPlan {
  schema: 'fraymus-install-plan/1';
  id: string;
  action: 'install' | 'update' | 'rollback' | 'start' | 'stop' | 'uninstall';
  appId: string;
  app: AppManifest | null;
  storageRoot: string;
  network: string;
  force: boolean;
  issuedAt: string;
  expiresAt: string;
}

/** A plan with the core's signature over its canonical JSON. */
export interface SignedPlan {
  plan: InstallPlan;
  keyId: string;
  signature: string;
}

/** fraymus-machine/1: what differs from one machine to the next. Anything left out takes the default. */
export interface MachineProfileFile {
  schema: 'fraymus-machine/1';
  name?: string;
  paths?: { data?: string; storage?: string };
  gpu?: { use?: 'auto' | 'nvidia' | 'amd' | 'none'; amdHsaOverride?: string | null };
  ollama?: { contextLength?: number; flashAttention?: boolean; kvCacheType?: 'f16' | 'q8_0' | 'q4_0'; keepAlive?: string };
  context?: { cap?: number | null; overrides?: Record<string, number>; cpuRamShare?: number };
  lan?: { enabled?: boolean; port?: number; names?: string[]; addresses?: string[] };
}
