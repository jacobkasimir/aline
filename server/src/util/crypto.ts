import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

/** URL-safe random token with `bytes` bytes of entropy. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export const newId = () => randomUUID();

const B32 = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1 (typed by hand)

/** Human-typable secret: `groups` × 4 characters (~4.95 bits each). 8 groups ≈ 158 bits. */
export function humanSecret(groups = 8): string {
  const out: string[] = [];
  for (let g = 0; g < groups; g++) {
    let s = '';
    for (let i = 0; i < 4; i++) s += B32[randomInt(B32.length)];
    out.push(s);
  }
  return out.join('-');
}

/** Normalises user input of a human secret (case, spaces, dashes). */
export const normaliseSecret = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Short number shown on both screens to confirm that two devices talk about the same request. */
export const verifyCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
