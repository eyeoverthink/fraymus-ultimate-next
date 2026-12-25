// Types for the kit's plain JavaScript (fraymus.js).
export type Light = 'day' | 'night' | 'clock';
export function daylight(hour?: number, season?: number): number;
export function light(want?: Light, root?: HTMLElement): () => void;
export const TRADES: Record<string, Array<string | null>>;
export function shop(kind: string): string;
export function shopStyle(kind: string): Record<string, string>;
export function sign(kind: string): string;
export function receipt(what: { title?: string; amount?: number; lines?: Array<string | string[]>; print?: boolean }): HTMLElement;
export function play(cue: string, volume?: number): Promise<AudioBufferSourceNode | undefined>;
