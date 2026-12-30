import { DomainError } from '../errors/domain.error';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_LABEL = '5 MB';
/** Longest base64 string that can still decode to `MAX_FILE_BYTES`. */
export const MAX_BASE64_LENGTH = Math.ceil(MAX_FILE_BYTES / 3) * 4;

export const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46]),
  'image/png': (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]),
  'image/webp': (b) =>
    startsWith(b, [0x52, 0x49, 0x46, 0x46]) && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

function startsWith(buffer: Buffer, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, i) => buffer[i] === byte);
}

/** Do the first bytes match the declared type? Types without a known signature pass. */
export function contentMatchesType(buffer: Buffer, contentType: string): boolean {
  const check = SIGNATURES[contentType.toLowerCase()];
  return check ? check(buffer) : true;
}

/**
 * Decodes a base64 upload and checks it against the allowed types, the size limit and the file's
 * own signature. `allowed` maps content type to file extension.
 */
export function decodeUpload(
  input: { contentType: string; base64Data: string },
  allowed: Record<string, string>,
  allowedLabel: string,
): { buffer: Buffer; contentType: string; extension: string } {
  const contentType = input.contentType.trim().toLowerCase();
  const extension = allowed[contentType];
  if (!extension) throw DomainError.validation('contentType', allowedLabel);
  // Browsers' FileReader yields a data URL; accept it with or without the prefix.
  const base64 = input.base64Data.replace(/^data:[^;,]*;base64,/, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw DomainError.validation(
      'base64Data',
      'The file could not be read. Try uploading it again.',
    );
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) {
    throw DomainError.validation('base64Data', 'The file is empty.');
  }
  if (buffer.length > MAX_FILE_BYTES) {
    throw DomainError.validation('base64Data', `The file is larger than ${MAX_FILE_LABEL}.`);
  }
  if (!contentMatchesType(buffer, contentType)) {
    throw DomainError.validation('base64Data', 'The file does not match its type.');
  }
  return { buffer, contentType, extension };
}
