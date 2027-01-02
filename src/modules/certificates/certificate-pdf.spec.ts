import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import qrcode from 'qrcode-generator';
import {
  certificateFonts,
  FONT_FILES,
  MIN_FONT_SIZE,
  printable,
  printedDate,
  QR_SIZE,
  renderCertificatePdf,
} from './certificate-pdf';

/** One run of text as a reader of the PDF gets it, with the font and size it is set in. */
interface PrintedLine {
  font: string;
  size: number;
  text: string;
}

/**
 * The text layer of an uncompressed PDF made here: each `BT … ET` block's glyphs, turned back
 * into characters through the font's own ToUnicode table, as a PDF reader does when someone
 * copies or searches the page.
 */
function textLayer(pdf: Buffer): PrintedLine[] {
  const raw = pdf.toString('latin1');
  const object = (id: string) =>
    new RegExp(`\\n${id} 0 obj\\n([\\s\\S]*?)\\nendobj`).exec(raw)?.[1] ?? '';
  const tables = new Map<string, string[]>();
  for (const [, name, id] of raw.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    const toUnicode = /\/ToUnicode (\d+) 0 R/.exec(object(id))?.[1];
    if (!toUnicode) continue;
    const entries = /beginbfrange\n<0000> <[0-9a-f]+> \[([^\]]*)\]/.exec(object(toUnicode))?.[1];
    tables.set(
      name,
      [...(entries ?? '').matchAll(/<([0-9a-f ]+)>/g)].map(([, hex]) =>
        hex
          .split(' ')
          .map((unit) => String.fromCharCode(parseInt(unit, 16)))
          .join(''),
      ),
    );
  }
  return [...raw.matchAll(/\nBT\n([\s\S]*?)\nET\n/g)].map(([, block]) => {
    const [, font, size] = /\/(F\d+) ([\d.]+) Tf/.exec(block) ?? [];
    const table = tables.get(font);
    let text = '';
    for (const [, array] of block.matchAll(/\[([^\]]*)\] TJ/g)) {
      for (const [, hex] of array.matchAll(/<([0-9a-f]+)>/g)) {
        for (const glyph of hex.match(/.{4}/g) ?? []) text += table?.[parseInt(glyph, 16)] ?? '';
      }
    }
    return { font, size: Number(size), text: text.normalize('NFC') };
  });
}

/** The filled rectangles of an uncompressed PDF made here: x, y, width, height from the top left. */
const filledShapes = (pdf: Buffer): number[][] =>
  [
    ...pdf
      .toString('latin1')
      .matchAll(/((?:^[-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ re\n)+)(?:(?!S$).*\n){0,3}f\n/gm),
  ]
    .map(([, shapes]) => shapes.trim().split('\n'))
    .flatMap((shapes) => shapes.map((shape) => shape.split(' ').slice(0, 4).map(Number)));

describe('printable', () => {
  it('keeps what the built-in fonts can draw', () => {
    expect(printable('Zoë Müller-Çelik')).toBe('Zoë Müller-Çelik');
    expect(printable('O’Brien – “Ada”')).toBe('O’Brien – “Ada”');
  });

  it('prints a letter they lack as its base letter', () => {
    expect(printable('Olúwaṣẹ́gun Ọbáfẹ́mi')).toBe('Olúwasegun Obáfemi');
    expect(printable('Chị Ụzọ')).toBe('Chi Uzo');
    expect(printable('Ɗanjuma Ƙofar Ɓagwai')).toBe('Danjuma Kofar Bagwai');
  });

  it('never leaves a blank where a character cannot be drawn', () => {
    expect(printable('Li 李')).toBe('Li ?');
    expect(printable('  Ada\u00a0\tOkafor  ')).toBe('Ada\u00a0 Okafor');
  });

  it('builds a letter a font lacks from its base letter and accents when the font has those', () => {
    // A font with every plain letter and the combining marks, but no ready-made Ṣ.
    const draws = (char: string) => char !== 'Ṣ' && char !== 'ɗ';
    expect(printable('Ṣọlá', draws)).toBe('S\u0323ọlá');
    expect(printable('Ṣọlá', draws).normalize('NFC')).toBe('Ṣọlá');
    expect(printable('Aɗamu', draws)).toBe('Adamu');
  });
});

describe('renderCertificatePdf', () => {
  const certificate = {
    title: 'Certificate of Completion',
    recipientName: 'Ada Okafor',
    trackName: 'Cybersecurity',
    cohortName: 'Cohort 7',
    serial: 'HTA-CERT-2027-000001',
    code: '7K2M9QX4T0BD',
    issuedAt: new Date('2027-01-20T11:00:00Z'),
    verifyUrl: 'https://portal.test/verify/7K2M9QX4T0BD',
  };
  const lines = async (changes: Partial<typeof certificate> = {}, fontDir?: string) =>
    textLayer(
      await renderCertificatePdf({ ...certificate, ...changes }, { compress: false, fontDir }),
    );
  const pages = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type \/Page\b/g);
  /** The page is 841.89 points wide and a line may use all but 80 at each side. */
  const INNER = 841.89 - 160;

  it('makes one A4 landscape page', async () => {
    const pdf = (await renderCertificatePdf(certificate)).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(pdf).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
    // The verify address is a real link, not only text.
    expect(pdf).toContain('https://portal.test/verify/7K2M9QX4T0BD');
  });

  it.each([
    ['usual', 'https://portal.test/verify/7K2M9QX4T0BD'],
    ['long', 'https://portal.staging.academy.example.com/verify/7K2M9QX4T0BD'],
  ])('prints a QR code of the %s verify address, clear of the text', async (_length, verifyUrl) => {
    const pdf = await renderCertificatePdf({ ...certificate, verifyUrl }, { compress: false });
    expect(pages(pdf)).toHaveLength(1);
    const code = qrcode(0, 'M');
    code.addData(verifyUrl);
    code.make();
    const count = code.getModuleCount();
    const square = QR_SIZE / count;
    const shapes = filledShapes(pdf);
    const left = Math.min(...shapes.map(([x]) => x));
    const top = Math.min(...shapes.map(([, y]) => y));
    // Every dark square of the code is drawn and no other.
    const drawn = new Set<string>();
    for (const [x, y, width] of shapes) {
      const row = Math.round((y - top) / square);
      const first = Math.round((x - left) / square);
      const run = Math.round(width / square);
      for (let i = 0; i < run; i += 1) drawn.add(`${row},${first + i}`);
    }
    const expected = new Set<string>();
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (code.isDark(row, col)) expected.add(`${row},${col}`);
      }
    }
    expect(drawn).toEqual(expected);
    // Inside the frame (38 points in), with room for the code's clear margin.
    expect(left + QR_SIZE).toBeLessThan(841.89 - 38 - 4 * square);
    expect(top + QR_SIZE).toBeLessThan(595.28 - 38 - 4 * square);
    // Pressing the code opens the address, as the printed one does.
    expect(pdf.toString('latin1').split(`/URI (${verifyUrl})`)).toHaveLength(3);
  });

  it('ships the typeface with its licence', () => {
    expect(certificateFonts()).not.toBeNull();
    const licence = readFileSync(join(__dirname, 'fonts', 'OFL.txt'), 'utf8');
    expect(licence).toContain('SIL Open Font License, Version 1.1');
  });

  it('embeds the typeface, so the file needs nothing from the reader’s machine', async () => {
    const pdf = (await renderCertificatePdf(certificate)).toString('latin1');
    expect(pdf).toMatch(/\/FontFile2 \d+ 0 R/);
    expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+Geist-Bold/);
    expect(pdf).not.toMatch(/\/BaseFont \/(Helvetica|Times)/);
  });

  it.each([
    ['Yoruba', 'Ṣọlá Adébáyọ̀ Ọláwálé'],
    ['Yoruba with tone marks on dotted vowels', 'Olúwaṣẹ́gun Ọbáfẹ́mi Ẹ̀bùn'],
    ['Igbo', 'Chị Ụzọ Ṅkem Ọ́nụ̀'],
    ['Western European', 'Zoë Müller-Çelik O’Brien'],
  ])('prints a %s name letter for letter, accents included', async (_language, name) => {
    const text = (await lines({ recipientName: name })).map((line) => line.text);
    expect(text).toContain(name.normalize('NFC'));
  });

  it('prints every line of the certificate as written', async () => {
    expect(
      (await lines({ recipientName: 'Ṣọlá Adébáyọ̀ Ọláwálé' })).map((line) => line.text),
    ).toEqual([
      'HEIRS TECH ACADEMY',
      'Certificate of Completion',
      'This is to certify that',
      'Ṣọlá Adébáyọ̀ Ọláwálé',
      'has successfully completed the',
      'Cybersecurity track',
      'as a member of Cohort 7',
      'Issued on 20 January 2027',
      'CERTIFICATE NUMBER',
      'HTA-CERT-2027-000001',
      'VERIFY THIS CERTIFICATE',
      // No ligatures: "tt" and "fi" stay two letters, so the address can be copied.
      'https://portal.test/verify/7K2M9QX4T0BD',
      'Verification code 7K2M-9QX4-T0BD',
    ]);
  });

  it('prints a letter the typeface lacks as its plain letter', async () => {
    const text = (await lines({ recipientName: 'Ɗanjuma Ƙofar 李' })).map((line) => line.text);
    expect(text).toContain('Danjuma Kofar ?');
  });

  it('fits a 60-character name on the one page, inside the frame', async () => {
    const name = 'Oluwafunmilayo Chukwuemeka Ọláwálé-Adébáyọ̀ Ṣóyínká Nwachukwu';
    expect([...name.normalize('NFC')].length).toBeGreaterThanOrEqual(60);
    const pdf = await renderCertificatePdf(
      { ...certificate, recipientName: name },
      { compress: false },
    );
    expect(pages(pdf)).toHaveLength(1);
    const printed = textLayer(pdf).find((line) => line.text === name.normalize('NFC'));
    expect(printed).toBeDefined();
    // Set smaller than the usual 38 points, but still comfortably readable.
    expect(printed!.size).toBeLessThan(38);
    expect(printed!.size).toBeGreaterThanOrEqual(16);
    // Measured again, independently, at the size it was printed at.
    const ruler = new PDFDocument({ autoFirstPage: false });
    ruler.registerFont('bold', certificateFonts()!.bold);
    ruler.font('bold').fontSize(printed!.size);
    expect(ruler.widthOfString(printable(name, () => true))).toBeLessThanOrEqual(INNER);
    // One size up would not have fitted, so it is as large as the page allows.
    ruler.fontSize(printed!.size + 1);
    expect(ruler.widthOfString(printable(name, () => true))).toBeGreaterThan(INNER);
  });

  it('still fits a very long name on the one page', async () => {
    const pdf = await renderCertificatePdf(
      { ...certificate, recipientName: 'Ada '.repeat(50) },
      { compress: false },
    );
    expect(pages(pdf)).toHaveLength(1);
    const printed = textLayer(pdf).find((line) => line.text.startsWith('Ada Ada'));
    expect(printed!.size).toBe(MIN_FONT_SIZE);
  });

  it('falls back to the built-in fonts, and plain letters, if the typeface files are missing', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'no-fonts-'));
    expect(certificateFonts(empty)).toBeNull();
    const pdf = await renderCertificatePdf(
      { ...certificate, recipientName: 'Ṣọlá Adébáyọ̀' },
      { compress: false, fontDir: empty },
    );
    expect(pages(pdf)).toHaveLength(1);
    expect(pdf.toString('latin1')).toMatch(/\/BaseFont \/Helvetica-Bold/);
    expect(pdf.toString('latin1')).not.toContain('/FontFile2');
    expect(Object.values(FONT_FILES)).toEqual([
      'Geist-Regular.ttf',
      'Geist-Bold.ttf',
      'Geist-Italic.ttf',
    ]);
  });

  it('prints the date in UTC', () => {
    expect(printedDate(new Date('2027-01-20T23:30:00Z'))).toBe('20 January 2027');
  });
});
