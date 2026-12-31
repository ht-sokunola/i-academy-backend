import { randomBytes } from 'node:crypto';

/**
 * Crockford's base 32: no I, L, O or U, so a code read aloud or copied by hand is hard to get
 * wrong. 32 symbols means each one is exactly five random bits, with no bias.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 12;
const CODE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

/** A new verification code: 12 symbols, 60 random bits. Stored and compared without dashes. */
export function newCertificateCode(random: (size: number) => Buffer = randomBytes): string {
  const bytes = random(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += ALPHABET[bytes[i] & 31];
  return code;
}

/**
 * What someone typed or followed, as the stored form: upper case, no spaces or dashes, and the
 * letters the alphabet leaves out read as the digits they look like. Null when it cannot be a
 * code at all, so the caller never asks the database about it.
 */
export function normalizeCertificateCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return CODE.test(code) ? code : null;
}

/** "7K2M9QX4T0BD" as "7K2M-9QX4-T0BD", for print and for reading aloud. */
export function formatCertificateCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

/**
 * The reference printed on a certificate: HTA-CERT-2026-000123. The year is the year of issue
 * (UTC); the number comes from one sequence that never restarts, so it is unique on its own.
 */
export function certificateSerial(issuedAt: Date, sequence: number | bigint): string {
  return `HTA-CERT-${issuedAt.getUTCFullYear()}-${String(sequence).padStart(6, '0')}`;
}
