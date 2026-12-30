import { escapeHtml } from '../../common/utils/html.util';

const PLACEHOLDER = /\{\{\s*\.(\w+)\s*\}\}/g;
const PLAIN_TAGS = 'b|strong|i|em|u|p|br|ul|ol|li|h1|h2|h3|h4|blockquote';

/**
 * Turns what an admin typed into HTML that is safe to put in an email. Everything is escaped
 * first; then only a short list of formatting tags, written without attributes, and plain
 * http(s) links are let back in. Nothing else can come through, because nothing else is ever
 * un-escaped. Text with no formatting tags keeps its line breaks.
 */
export function safeEmailHtml(body: string): string {
  const escaped = escapeHtml(body.replace(/\r\n?/g, '\n'));
  const formatted = escaped
    .replace(
      new RegExp(`&lt;(/?)(${PLAIN_TAGS})\\s*/?&gt;`, 'gi'),
      (_m, slash: string, tag: string) => `<${slash}${tag.toLowerCase()}>`,
    )
    .replace(
      /&lt;a\s+href=&quot;(https?:\/\/[^\s<>"'&]+(?:&amp;[^\s<>"'&]*)*)&quot;\s*&gt;/gi,
      '<a href="$1">',
    )
    .replace(/&lt;\/a\s*&gt;/gi, '</a>');
  return formatted === escaped ? escaped.replace(/\n/g, '<br>\n') : formatted;
}

/** Fills `{{ .Name }}`-style placeholders. Unknown ones become empty. */
export function fillPlaceholders(
  template: string,
  values: Record<string, string>,
  encode: (value: string) => string = (value) => value,
): string {
  return template.replace(PLACEHOLDER, (_m, key: string) => encode(values[key] ?? ''));
}
