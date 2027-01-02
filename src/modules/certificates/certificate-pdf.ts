import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import qrcode from 'qrcode-generator';
import { formatCertificateCode } from './certificate-codes';

/** Everything printed on a certificate. */
export interface PrintedCertificate {
  title: string;
  recipientName: string;
  trackName: string;
  cohortName: string;
  serial: string;
  code: string;
  issuedAt: Date;
  /** Where anyone can check it: the portal's public verify page for this code. */
  verifyUrl: string;
}

export const ACADEMY_NAME = 'Heirs Tech Academy';
const RED = '#D40000';
const INK = '#1A1A1A';
const MUTED = '#5F5F5F';
/** The side of the printed QR code, in points: 25 mm, comfortable for a phone at arm's length. */
export const QR_SIZE = 72;
/** A line that is too wide is set smaller, but never smaller than this. */
export const MIN_FONT_SIZE = 10;

/** The three faces a certificate is set in. */
interface Faces<T> {
  regular: T;
  bold: T;
  italic: T;
}

/**
 * The typeface embedded in every certificate: Geist (SIL Open Font License, `fonts/OFL.txt`).
 * It is embedded because the fonts built into PDF cover Western European letters only, and
 * names here need more: ẹ, ọ, ṣ, ị, ụ, ṅ and tone marks. The files sit beside this module and
 * are copied to `dist/` by `nest-cli.json`.
 *
 * To change the typeface, replace the three files (and the licence) and these names.
 */
export const FONT_FILES: Faces<string> = {
  regular: 'Geist-Regular.ttf',
  bold: 'Geist-Bold.ttf',
  italic: 'Geist-Italic.ttf',
};
const FONT_DIR = join(__dirname, 'fonts');
/** What is used if the files are missing: a certificate is still made, in plainer letters. */
const BUILT_IN: Faces<string> = {
  regular: 'Helvetica',
  bold: 'Helvetica-Bold',
  italic: 'Helvetica-Oblique',
};

/**
 * Ligatures are switched off: a reader that copies or searches the text would otherwise get
 * "certifcate" and "htps://" where two letters were drawn as one. Accents are still placed.
 */
const SHAPING = {
  features: { liga: false, clig: false, dlig: false, calt: false },
} as unknown as PDFKit.Mixins.TextOptions;

let loaded: Faces<Buffer> | null | undefined;
/** The embedded typeface, read once. Null when any of its files is missing. */
export function certificateFonts(dir = FONT_DIR): Faces<Buffer> | null {
  if (dir !== FONT_DIR) return read(dir);
  if (loaded === undefined) loaded = read(dir);
  return loaded;
}
function read(dir: string): Faces<Buffer> | null {
  try {
    return {
      regular: readFileSync(join(dir, FONT_FILES.regular)),
      bold: readFileSync(join(dir, FONT_FILES.bold)),
      italic: readFileSync(join(dir, FONT_FILES.italic)),
    };
  } catch {
    return null;
  }
}

/** Characters beyond Latin-1 that the PDF's built-in fonts can still draw (Windows-1252). */
const EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
/** Whether a font can draw a character. */
type Draws = (char: string) => boolean;
const builtInDraws: Draws = (char) => {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || EXTRA.has(char);
};

/** Letters with a hook or an open form have no accent to remove: their plain letter is listed. */
const PLAIN: Record<string, string> = {
  ɓ: 'b',
  Ɓ: 'B',
  ɗ: 'd',
  Ɗ: 'D',
  ƙ: 'k',
  Ƙ: 'K',
  ƴ: 'y',
  Ƴ: 'Y',
  ɛ: 'e',
  Ɛ: 'E',
  ɔ: 'o',
  Ɔ: 'O',
  ŋ: 'n',
  Ŋ: 'N',
};

/**
 * The text as a font can print it. A letter the font has is kept. One it lacks is built from
 * its base letter and accents if the font has those (Ṣ as S with a dot below, which looks the
 * same); failing that it is printed as its base letter (ẹ as e), never as a blank or a box, so
 * a name is always readable. With no font named, this answers for the built-in PDF fonts.
 */
export function printable(text: string, draws: Draws = builtInDraws): string {
  let out = '';
  for (const char of text.normalize('NFC')) {
    if (draws(char)) {
      out += char;
      continue;
    }
    const parts = [...char.normalize('NFD')];
    if (parts.length > 1 && parts.every(draws)) {
      out += parts.join('');
      continue;
    }
    for (const part of parts) {
      if (/\p{M}/u.test(part)) continue;
      const plain = PLAIN[part] ?? part;
      out += draws(plain) ? plain : /\s/.test(part) ? ' ' : '?';
    }
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** "20 January 2027", in UTC so the same certificate always prints the same date. */
export const printedDate = (date: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);

/**
 * A QR code that opens the verify page, drawn as shapes so it stays sharp at any print size.
 * Level M still reads with about a seventh of it damaged. Each run of dark squares is one
 * rectangle, and all of them one fill, so no hairlines show between squares.
 */
function drawQrCode(doc: PDFKit.PDFDocument, address: string, x: number, y: number): void {
  const code = qrcode(0, 'M');
  code.addData(address);
  code.make();
  const count = code.getModuleCount();
  const square = QR_SIZE / count;
  for (let row = 0; row < count; row += 1) {
    for (let start = 0; start < count; start += 1) {
      if (!code.isDark(row, start)) continue;
      let end = start + 1;
      while (end < count && code.isDark(row, end)) end += 1;
      doc.rect(x + start * square, y + row * square, (end - start) * square, square);
      start = end;
    }
  }
  doc.fill(INK);
  doc.link(x, y, QR_SIZE, QR_SIZE, address);
}

/** For tests: an uncompressed file, or a different folder to look for the typeface in. */
export interface RenderOptions {
  compress?: boolean;
  fontDir?: string;
}

/** One A4 landscape page. Made on demand and never stored: the row is the record. */
export function renderCertificatePdf(
  certificate: PrintedCertificate,
  options: RenderOptions = {},
): Promise<Buffer> {
  const embedded = certificateFonts(options.fontDir);
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 0,
    compress: options.compress ?? true,
    // The document's own details are not set in a font, so they take any letter as written.
    info: {
      Title: `${certificate.title} - ${certificate.serial}`,
      Author: ACADEMY_NAME,
      Subject: `Verify at ${certificate.verifyUrl}`,
      CreationDate: certificate.issuedAt,
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  if (embedded) {
    doc.registerFont('certificate-regular', embedded.regular);
    doc.registerFont('certificate-bold', embedded.bold);
    doc.registerFont('certificate-italic', embedded.italic);
  }
  const face: Faces<string> = embedded
    ? { regular: 'certificate-regular', bold: 'certificate-bold', italic: 'certificate-italic' }
    : BUILT_IN;
  /** Selects a face and prepares text for it: every face is asked what it can draw itself. */
  const set = (font: string, size: number, text: string): string => {
    doc.font(font).fontSize(size);
    if (!embedded) return printable(text);
    // pdfkit keeps the opened font here; its typings do not show it.
    const opened = (
      doc as unknown as { _font: { font: { hasGlyphForCodePoint(code: number): boolean } } }
    )._font.font;
    return printable(text, (char) => opened.hasGlyphForCodePoint(char.codePointAt(0) ?? 0));
  };

  const { width, height } = doc.page;
  const inner = width - 160;

  /** One centred line, shrunk until it fits the page's inner width. */
  const line = (text: string, y: number, font: string, size: number, colour: string) => {
    const value = set(font, size, text);
    let fitted = size;
    while (fitted > MIN_FONT_SIZE && doc.widthOfString(value, SHAPING) > inner) {
      fitted -= 1;
      doc.fontSize(fitted);
    }
    // A line set smaller stays in the middle of the space the full size would have taken.
    doc.fillColor(colour).text(value, 80, y + (size - fitted) / 2, {
      ...SHAPING,
      width: inner,
      align: 'center',
      lineBreak: false,
    });
  };

  // Frame: a heavy red rule with a hairline inside it.
  doc
    .lineWidth(3)
    .strokeColor(RED)
    .rect(28, 28, width - 56, height - 56)
    .stroke();
  doc
    .lineWidth(0.75)
    .strokeColor(INK)
    .rect(38, 38, width - 76, height - 76)
    .stroke();

  doc.fillColor(RED).text(set(face.bold, 15, ACADEMY_NAME.toUpperCase()), 80, 78, {
    ...SHAPING,
    width: inner,
    align: 'center',
    characterSpacing: 4,
    lineBreak: false,
  });

  line(certificate.title, 122, face.bold, 40, INK);
  line('This is to certify that', 196, face.italic, 16, MUTED);
  line(certificate.recipientName, 232, face.bold, 38, INK);
  doc
    .lineWidth(0.75)
    .strokeColor(RED)
    .moveTo(width / 2 - 170, 286)
    .lineTo(width / 2 + 170, 286)
    .stroke();
  line('has successfully completed the', 306, face.italic, 16, MUTED);
  line(`${certificate.trackName} track`, 336, face.bold, 24, INK);
  line(`as a member of ${certificate.cohortName}`, 374, face.regular, 16, INK);
  line(`Issued on ${printedDate(certificate.issuedAt)}`, 416, face.regular, 14, MUTED);

  // Foot: the serial on the left, how to check it on the right, ending in the QR code.
  const footY = height - 108;
  const left = { ...SHAPING, lineBreak: false } as const;
  doc.fillColor(MUTED).text(set(face.regular, 8, 'CERTIFICATE NUMBER'), 70, footY, left);
  doc.fillColor(INK).text(set(face.bold, 11, certificate.serial), 70, footY + 12, left);
  const right = { ...SHAPING, width: 380, align: 'right', lineBreak: false } as const;
  const qrX = width - 70 - QR_SIZE;
  drawQrCode(doc, certificate.verifyUrl, qrX, footY - 22);
  // The gap is the clear margin a scanner needs: at least four of the code's squares.
  const rightX = qrX - 14 - right.width;
  doc.fillColor(MUTED).text(set(face.regular, 8, 'VERIFY THIS CERTIFICATE'), rightX, footY, right);
  doc.fillColor(INK).text(set(face.bold, 10, certificate.verifyUrl), rightX, footY + 12, {
    ...right,
    link: certificate.verifyUrl,
  });
  doc
    .fillColor(MUTED)
    .text(
      set(face.regular, 9, `Verification code ${formatCertificateCode(certificate.code)}`),
      rightX,
      footY + 27,
      right,
    );

  doc.end();
  return done;
}
