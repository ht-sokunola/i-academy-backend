import { csvCell, csvRow } from './csv.util';

describe('CSV export safety (P3-06)', () => {
  it.each(['=HYPERLINK("http://x")', '+1+1', '-2', '@SUM(A1)', '\tcmd', '\rx'])(
    'neutralises formula %j',
    (v) => {
      expect(csvCell(v).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );

  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('Okafor, Ada')).toBe('"Okafor, Ada"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvRow(['a', null, 3])).toBe('a,,3\r\n');
  });
});
