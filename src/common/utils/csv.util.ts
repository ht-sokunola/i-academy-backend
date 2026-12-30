/** Characters that make spreadsheet apps evaluate a cell as a formula (CSV injection). */
const FORMULA_TRIGGERS = /^[=+\-@\t\r]/;

export function toText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value.toString();
  }
  return JSON.stringify(value);
}

export function csvCell(value: unknown): string {
  let text = toText(value);
  if (FORMULA_TRIGGERS.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvRow(values: readonly unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}
