// Types for scott-os.js, the parts the web shell uses. Written for this repo; not part of the vendored set.
import type { ReactElement } from 'react';
export type ScottHost = Record<string, (...args: any[]) => any>;
export function ScottOS(props: { host: ScottHost; view?: 'workspace' | 'cast' | 'pocket'; isolate?: boolean; projectId?: string }): ReactElement;
export function httpHost(projectsUrl: string, options?: { projectId?: string; changeHeader?: string; fetch?: typeof fetch }): ScottHost;
export function createMemoryHost(options?: Record<string, unknown>): Promise<ScottHost> | ScottHost;
