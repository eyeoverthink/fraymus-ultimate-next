// Just enough DER (the binary form of ASN.1) to write an X.509 certificate. Node can read and
// check certificates (crypto.X509Certificate) but not make them, and the core image carries no
// openssl, so the box writes its own. Every function returns the complete encoded element.

const concat = (parts: readonly Uint8Array[]) => Buffer.concat(parts.map((p) => Buffer.from(p)));

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export const tlv = (tag: number, ...content: readonly Uint8Array[]): Buffer => {
  const body = concat(content);
  return concat([Buffer.from([tag]), length(body.length), body]);
};

export const seq = (...parts: readonly Uint8Array[]) => tlv(0x30, ...parts);
export const set = (...parts: readonly Uint8Array[]) => tlv(0x31, ...parts);
export const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
export const octets = (b: Uint8Array) => tlv(0x04, b);
export const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
/** An explicit context tag [n] around already-encoded content. */
export const explicit = (n: number, ...parts: readonly Uint8Array[]) => tlv(0xa0 | n, ...parts);
/** An implicit primitive context tag [n] (GeneralName's dNSName, iPAddress, key identifier). */
export const implicit = (n: number, b: Uint8Array) => tlv(0x80 | n, b);

/** A non-negative INTEGER from big-endian bytes: leading zeros dropped, one added if the top bit is set. */
export function uint(bytes: Uint8Array): Buffer {
  let b = Buffer.from(bytes);
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  b = b.subarray(i);
  if (b.length === 0) b = Buffer.from([0]);
  if (b[0] & 0x80) b = concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
export const int = (n: number) => {
  if (!Number.isInteger(n) || n < 0) throw new Error(`Only non-negative integers: ${n}`);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return uint(Buffer.from(bytes));
};

/** A BIT STRING holding whole bytes (a signature or a public key). */
export const bitBytes = (b: Uint8Array) => tlv(0x03, Buffer.from([0]), b);

/** A BIT STRING of named bits (KeyUsage): bit 0 is the top bit of the first byte; trailing zeros dropped. */
export function namedBits(bits: readonly number[]): Buffer {
  const top = Math.max(...bits);
  const bytes = Buffer.alloc(Math.floor(top / 8) + 1);
  for (const bit of bits) bytes[Math.floor(bit / 8)] |= 0x80 >> bit % 8;
  const unused = 7 - (top % 8);
  return tlv(0x03, Buffer.from([unused]), bytes);
}

export function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  if (arcs.length < 2 || arcs.some((a) => !Number.isInteger(a) || a < 0)) throw new Error(`Not an OID: ${dotted}`);
  const out: number[] = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk: number[] = [arc & 0x7f];
    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** RFC 5280: UTCTime up to 2049, GeneralizedTime from 2050; always UTC, whole seconds. */
export function time(ms: number): Buffer {
  const d = new Date(Math.floor(ms / 1000) * 1000);
  const iso = d.toISOString(); // 2026-12-16T18:00:00.000Z
  const digits = iso.slice(0, 19).replace(/[-T:]/g, ''); // 20261216180000
  const year = d.getUTCFullYear();
  if (year < 1950 || year > 9999) throw new Error(`Year out of range: ${year}`);
  return year < 2050 ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`, 'ascii')) : tlv(0x18, Buffer.from(`${digits}Z`, 'ascii'));
}
