import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EmailRenderer } from '../../src/modules/email/email-renderer.service';
import type { EmailPayload, EmailTemplateKey } from '../../src/modules/email/email.types';

const TEMPLATES = join(__dirname, '..', '..', 'src', 'modules', 'email', 'templates');

/** Values the dispatcher or the renderer fills for every email, so no sender passes them. */
const FILLED_FOR_ALL = { SupportEmail: 'help@academy.example' };
const RENDERER_FILLS = ['Year'];

/** Every `{{ .Name }}` a template asks for. */
export function placeholdersOf(template: EmailTemplateKey): string[] {
  const source = readFileSync(join(TEMPLATES, `${template}.html`), 'utf8');
  return [...new Set([...source.matchAll(/\{\{\s*\.(\w+)\s*\}\}/g)].map((match) => match[1]))];
}

/**
 * What is wrong with an email as its sender filled it: a slot the template has and the sender
 * left empty, a placeholder that survived, or the marks an empty slot leaves in a sentence
 * (a space before a full stop or comma, empty brackets, "on or before ."). Empty when the
 * email reads as written.
 */
export function emailFaults(template: EmailTemplateKey, payload: EmailPayload): string[] {
  const faults: string[] = [];
  const values: Record<string, string> = {
    ...FILLED_FOR_ALL,
    ...payload.data,
    ...(payload.html ?? {}),
  };
  for (const name of placeholdersOf(template)) {
    // The renderer supplies these unless the sender passes its own, which must then be real.
    if (RENDERER_FILLS.includes(name) && !(name in payload.data)) continue;
    if (!(values[name] ?? '').trim()) faults.push(`empty slot: ${name}`);
  }
  const { html, text } = new EmailRenderer().render(template, 'Subject', payload, FILLED_FOR_ALL);
  if (/\{\{[^}]*\}\}/.test(html)) faults.push('placeholder left in the email');
  // Line by line, as a person reads it: an empty slot shows as a gap or as stranded punctuation.
  for (const line of text.split('\n')) {
    const body = line.trim();
    if (/\s[.,;:!?](\s|$)/.test(body) || /^[.,;:!?]/.test(body)) {
      faults.push(`stranded punctuation: "${body.slice(0, 80)}"`);
    }
    if (/\(\s*\)/.test(body)) faults.push(`empty brackets: "${body.slice(0, 80)}"`);
    if (/\b(before|on the|from)\s*[.,]/i.test(body)) {
      faults.push(`sentence missing a value: "${body.slice(0, 80)}"`);
    }
  }
  return faults;
}
