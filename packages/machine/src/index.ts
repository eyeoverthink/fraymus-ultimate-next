export { detectGpu, decideGpu, gfxFromTargetVersion, amdGfxFromName } from './detect.ts';
export type { GpuProbe, GpuFacts, GpuDevice, GpuDecision, Accel } from './detect.ts';
export {
  DEFAULT_PROFILE, profileFrom, loadProfile, loadMachine, resolveMachine, systemProbe, ollamaEnv, inferenceBytes, composeMachine, describeMachine,
} from './profile.ts';
export type { MachineProfile, Machine, ComposeMachine } from './profile.ts';
export { contextForModel } from './context.ts';
export type { ModelShow, MachineContextDecision } from './context.ts';
export { findMachinePaths } from './portable.ts';
export type { MachinePathHit } from './portable.ts';
export { classifyGpuVendor, findUnacceleratedGpuVendor, isUnresolvedGpuModel } from './gpu_model.ts';
export { mapGfxToHsaOverride, pickAmdHsaOverride } from './amd_hsa_override.ts';
