// Types for scott-os-contract-suite.mjs. Written here; not part of the vendored set.
export function runHostContract(
  name: string,
  make: () => Promise<{ host: Record<string, (...args: any[]) => any>; tamper?: (seq: number, field: string, value: unknown) => void | Promise<void> }>,
): void;
