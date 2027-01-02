const DANGEROUS = 'script|iframe|object|embed|link|style|svg|math|form';
const DANGEROUS_NAME = new RegExp(`(?:${DANGEROUS})\\b`, 'iy');
const MAX_PASSES = 5;

/**
 * Removes the named elements (`script|style`) with their content; one that is never closed loses
 * only its tag.
 */
export function dropElements(value: string, names: string): string {
  const pattern = new RegExp(`<\\s*(?:(/)\\s*)?(${names})\\b[^<>]*>`, 'gi');
  const tags = [...value.matchAll(pattern)].map((match) => ({
    name: match[2].toLowerCase(),
    closing: match[1] !== undefined,
    start: match.index,
    end: match.index + match[0].length,
  }));
  const lastClose = new Map<string, number>();
  for (const tag of tags) if (tag.closing) lastClose.set(tag.name, tag.start);

  let kept = '';
  let from = 0;
  let inside: string | null = null;
  for (const tag of tags) {
    if (inside !== null) {
      if (!tag.closing || tag.name !== inside) continue;
      inside = null;
    } else {
      kept += value.slice(from, tag.start);
      if (!tag.closing && (lastClose.get(tag.name) ?? -1) > tag.start) inside = tag.name;
    }
    from = tag.end;
  }
  return kept + value.slice(from);
}

/** Removes tags, again while removing one completes another. */
export function dropTags(value: string): string {
  let text = value;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const before = text;
    text = text.replace(/<[^<>]+>/g, '');
    if (text === before) break;
  }
  return text;
}

/** Removes every bracket in front of a dangerous name, for tags that were never finished. */
export function dropUnfinished(value: string): string {
  return value.replace(/<[<\s/]*/g, (run: string, offset: number) => {
    DANGEROUS_NAME.lastIndex = offset + run.length;
    return DANGEROUS_NAME.test(value) ? run.replace(/[</]/g, '') : run;
  });
}

/**
 * Removes markup from free text before it is stored, as the portal has always done: dangerous
 * elements go with their content, other tags are dropped and their text kept. Output is still
 * escaped wherever it is rendered; this keeps stored text plain.
 *
 * It repeats because removing one tag can join the pieces of another. It runs before length limits
 * are checked, so every step takes time in proportion to the text.
 */
export function stripHtml(value: string): string {
  if (!value) return value;
  let text = value;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const before = text;
    text = dropTags(dropElements(text, DANGEROUS)).replace(/&#x?[0-9a-f]+;?/gi, '');
    if (text === before) break;
  }
  return dropUnfinished(text)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
