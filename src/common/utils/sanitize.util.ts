/**
 * Removes markup from free text before it is stored, as the portal has always done: dangerous
 * elements go with their content, other tags are dropped and their text kept. Output is still
 * escaped wherever it is rendered; this keeps stored text plain.
 */
export function stripHtml(value: string): string {
  if (!value) return value;
  const dangerous = 'script|iframe|object|embed|link|style|svg|math|form';
  return value
    .replace(new RegExp(`<\\s*(${dangerous})\\b[^>]*>[\\s\\S]*?<\\/\\s*\\1\\s*>`, 'gi'), '')
    .replace(new RegExp(`<\\s*(${dangerous})\\b[^>]*\\/?\\s*>`, 'gi'), '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x?[0-9a-f]+;?/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
