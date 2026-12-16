// What must never go into the shared memory. Every agent Vaughn runs reads bank "fraymus", so a
// secret retained once is a secret handed to all of them. The hindsight-memory skill's rule
// ("NEVER retain secrets, tokens, passwords, keys") is enforced here instead of left to the model.

const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/, 'an API key'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\bhsk_[A-Za-z0-9_-]{16,}/, 'a Hindsight key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a signed token'],
  [/\b(?:password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/i, 'a password or key'],
];

/** Card numbers: 13 to 19 digits that pass the Luhn check (so timestamps and counts get through). */
const CARDISH = /\b(?:\d[ -]?){12,18}\d\b/g;
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/** Why this text can't be retained, or null. `known` holds the box's own secrets (exact values). */
export function refuseToRetain(text: string, known: Iterable<string> = []): string | null {
  for (const v of known) if (v && v.length >= 8 && text.includes(v)) return 'it contains one of this box\'s own secrets';
  for (const [re, what] of PATTERNS) if (re.test(text)) return `it looks like it contains ${what}`;
  for (const m of text.match(CARDISH) ?? []) {
    const d = m.replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'it looks like it contains a card number';
  }
  return null;
}
