import { toText } from './csv.util';

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Output encoding for any user-supplied value placed in email HTML. */
export function escapeHtml(value: unknown): string {
  return toText(value).replace(/[&<>"']/g, (ch) => ENTITIES[ch]);
}
