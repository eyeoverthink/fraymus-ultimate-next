// Shared shapes for the knowledge module.

export type RetrievedChunk = {
  text: string;
  score: number;
  metadata?: Record<string, any>;
};

export interface ChatSource {
  title: string;
  date?: string;
  source?: string;
  /** Whether the answer repeats words or numbers from this source, and the sentence it matched. */
  quoted?: boolean;
  quote?: string;
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string; images?: string[] };
