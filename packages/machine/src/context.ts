// The context window a model gets on this machine. Port of the original's ContextWindowService
// (admin/app/services/context_window_service.ts @0cd5dbf), with its inputs taken from the machine
// profile instead of the KV store and environment: the user cap is context.cap, the measured
// windows are context.overrides (was NOMAD_CONTEXT_OVERRIDES), and the memory is the detected
// card's VRAM or the profile's share of RAM (was Ollama's startup log or half the RAM).
// The arithmetic itself is the knowledge module's resolveContextWindow, unchanged.

import {
  computeKvBytesPerToken,
  estimateKvBytesPerToken,
  parseParameterBillions,
  readContextLength,
  readModelfileNumCtx,
  resolveContextWindow,
  UNKNOWN_BACKEND_CONTEXT,
  type ContextWindowDecision,
} from '../../knowledge/src/context_window.ts';
import { inferenceBytes, type Machine } from './profile.ts';

/** The parts of Ollama's /api/show answer this needs. */
export interface ModelShow {
  model_info?: unknown;
  parameters?: unknown;
  details?: { parameter_size?: string };
}

export interface MachineContextDecision extends ContextWindowDecision {
  model: string;
  /** measured: a profile override; estimate: worked out from the model and the memory. */
  basis: 'measured' | 'estimate' | 'no-metadata';
}

export function contextForModel(
  m: Machine,
  model: string,
  show: ModelShow | null,
  modelBytes?: number,
  ram?: number,
): MachineContextDecision {
  const cap = m.profile.context.cap ?? undefined;
  if (!show || (show.model_info === undefined && show.parameters === undefined)) {
    return { model, basis: 'no-metadata', contextWindow: cap ?? UNKNOWN_BACKEND_CONTEXT, limitedBy: cap ? 'user' : 'default' };
  }
  const trained = readContextLength(show.model_info);
  const measured = m.profile.context.overrides[model];
  if (measured) {
    const contextWindow = Math.min(measured, trained ?? measured, cap ?? measured);
    return { model, basis: 'measured', contextWindow, limitedBy: 'user' };
  }
  const kvBytesPerToken =
    computeKvBytesPerToken(show.model_info) ?? estimateKvBytesPerToken(parseParameterBillions(show.details?.parameter_size, model));
  const decision = resolveContextWindow({
    modelMaxCtx: trained,
    modelfileNumCtx: readModelfileNumCtx(show.parameters),
    kvBytesPerToken,
    availableBytes: inferenceBytes(m, ram),
    modelBytes,
    userCap: cap,
  });
  return { model, basis: 'estimate', ...decision };
}
