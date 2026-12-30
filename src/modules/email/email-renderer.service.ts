import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml } from '../../common/utils/html.util';
import {
  EMAIL_TEMPLATE_KEYS,
  type EmailPayload,
  type EmailTemplateKey,
  type RenderedEmail,
} from './email.types';

const PLACEHOLDER = /\{\{\s*\.(\w+)\s*\}\}/g;

/** Readable plain-text alternative: drop head/style/script, turn links and breaks into text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim();
}

/**
 * Fills a template's `{{ .Key }}` placeholders. Values in `data` are HTML-escaped; values in
 * `html` are inserted as they are and must never carry user input. Unknown placeholders render
 * as empty strings.
 */
@Injectable()
export class EmailRenderer {
  private readonly cache = new Map<EmailTemplateKey, string>();

  render(key: EmailTemplateKey, subject: string, payload: EmailPayload): RenderedEmail {
    const values: Record<string, string> = { Year: String(new Date().getFullYear()) };
    for (const [k, v] of Object.entries(payload.data)) values[k] = escapeHtml(v);
    for (const [k, v] of Object.entries(payload.html ?? {})) values[k] = v;
    const html = this.load(key).replace(PLACEHOLDER, (_m, name: string) => values[name] ?? '');
    return { subject, html, text: htmlToText(html) };
  }

  private load(key: EmailTemplateKey): string {
    // The key is checked against the fixed list, so it can never name a file outside `templates/`.
    if (!EMAIL_TEMPLATE_KEYS.includes(key)) throw new Error(`Unknown email template: ${key}`);
    let template = this.cache.get(key);
    if (template === undefined) {
      template = readFileSync(join(__dirname, 'templates', `${key}.html`), 'utf8');
      this.cache.set(key, template);
    }
    return template;
  }
}
