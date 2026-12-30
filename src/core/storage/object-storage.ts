/** Lifetime of links to personal files (avatars, identity documents): 15 minutes. */
export const DOCUMENT_URL_TTL_SECONDS = 900;
/**
 * Lifetime of links to course material: 12 hours. Audio and PDFs are read with range requests
 * that each re-present the signature, so a short link would cut playback off part-way.
 */
export const RESOURCE_URL_TTL_SECONDS = 12 * 60 * 60;

/** Private file storage. Files are only ever reached through short-lived signed links. */
export abstract class ObjectStorage {
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;

  /** The file's contents, for the few things the service reads itself (email attachments). */
  abstract get(key: string): Promise<Buffer>;

  /** A time-limited link to read the file. */
  abstract signedUrl(key: string, ttlSeconds: number): Promise<string>;

  /** Removing a file that is already gone is not an error. */
  abstract delete(key: string): Promise<void>;
}
