// Types for scott-os-server.mjs, the parts this repo uses. Written here; not part of the vendored set.
export type ScottHost = Record<string, (...args: any[]) => any>;
export type ScottReq = { params: Record<string, string>; query: Record<string, string>; body: unknown; headers: Record<string, string | string[] | undefined>; socket: unknown; on(event: string, fn: () => void): void };
export type ScottRes = {
  locals: Record<string, unknown>;
  readonly statusCode: number;
  status(code: number): ScottRes;
  json(body: unknown): void;
  sendStatus(code: number): void;
  set(headers: Record<string, string>): void;
  write(chunk: string): boolean;
  flushHeaders(): void;
  on(event: string, fn: () => void): void;
};
export type ScottHandler = (req: ScottReq, res: ScottRes) => Promise<void>;
export function mountScottOS(
  router: { get(path: string, h: ScottHandler): void; post(path: string, h: ScottHandler): void },
  deps: { host: (projectId: string) => Promise<ScottHost>; changeHeader?: string; isLocal?: (req: ScottReq, res: ScottRes) => boolean },
): void;
export function projectHosts(dataDir: string, options?: { seed?: 'sample'; now?: () => Date }): (projectId: string) => Promise<ScottHost>;
export function httpHost(projectsUrl: string, options?: { projectId?: string; changeHeader?: string; fetch?: typeof fetch }): ScottHost;
export const PROJECT_ID: RegExp;
export const LEDGER_FILE: string;
