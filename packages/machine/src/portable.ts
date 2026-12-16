// Paths that tie a file to one particular machine: Windows drive paths (a drive letter, a colon and a
// folder) and WSL's view of a Windows drive (/mnt/ and a drive letter). The original's compose files
// bound model folders on drive D through WSL and its voice image read its models from drive D;
// nothing the box ships may do that again. The test in packages/machine/test/portable.test.ts holds
// the whole tree to this.

export interface MachinePathHit {
  line: number;
  text: string;
}

// A drive letter not glued to a word or a path (in "http://" the p follows a letter, and in a bind like
// /srv/w:/work the w follows a slash, so neither is a drive),
// then a slash or backslash and a name. A lone "C:\\" with nothing after it is not a path.
const WINDOWS_DRIVE = /(?<![A-Za-z0-9_./-])[A-Za-z]:[\\/]{1,2}(?![\\/])[A-Za-z0-9_. -]*[A-Za-z0-9_]/;
// WSL mounts each Windows drive at /mnt/<letter>/.
const WSL_DRIVE = /(?<![A-Za-z0-9_.-])\/mnt\/[a-z](?:\/|$|\b)/;

export function findMachinePaths(text: string): MachinePathHit[] {
  const hits: MachinePathHit[] = [];
  text.split('\n').forEach((line, i) => {
    const m = line.match(WINDOWS_DRIVE) ?? line.match(WSL_DRIVE);
    if (m) hits.push({ line: i + 1, text: m[0] });
  });
  return hits;
}
