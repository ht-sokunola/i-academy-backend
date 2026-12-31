import PDFDocument from 'pdfkit';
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
const SERIF = 'Times-Roman';
const SERIF_BOLD = 'Times-Bold';
const SERIF_ITALIC = 'Times-Italic';
const SANS = 'Helvetica';
const SANS_BOLD = 'Helvetica-Bold';

/** Characters beyond Latin-1 that the PDF's built-in fonts can still draw (Windows-1252). */
const EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const drawable = (char: string) => {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || EXTRA.has(char);
};

/**
 * The built-in PDF fonts cover Western European letters only. A letter they lack is printed as
 * its base letter (ẹ as e, Ṣ as S), never as a blank or a box, so a name is always readable.
 */
export function printable(text: string): string {
  let out = '';
  for (const char of text.normalize('NFC')) {
    if (drawable(char)) {
      out += char;
      continue;
    }
    for (const part of char.normalize('NFD').replace(/\p{M}/gu, '')) {
      out += drawable(part) ? part : /\s/.test(part) ? ' ' : '?';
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

/** One A4 landscape page. Made on demand and never stored: the row is the record. */
export function renderCertificatePdf(certificate: PrintedCertificate): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 0,
    info: {
      Title: `${printable(certificate.title)} - ${certificate.serial}`,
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

  const { width, height } = doc.page;
  const inner = width - 160;

  /** One centred line, shrunk until it fits the page's inner width. */
  const line = (text: string, y: number, font: string, size: number, colour: string) => {
    const value = printable(text);
    let fitted = size;
    doc.font(font).fontSize(fitted);
    while (fitted > 10 && doc.widthOfString(value) > inner) {
      fitted -= 1;
      doc.fontSize(fitted);
    }
    doc.fillColor(colour).text(value, 80, y, { width: inner, align: 'center', lineBreak: false });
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

  doc.font(SANS_BOLD).fontSize(15).fillColor(RED);
  doc.text(ACADEMY_NAME.toUpperCase(), 80, 78, {
    width: inner,
    align: 'center',
    characterSpacing: 4,
    lineBreak: false,
  });

  line(certificate.title, 122, SERIF_BOLD, 40, INK);
  line('This is to certify that', 196, SERIF_ITALIC, 16, MUTED);
  line(certificate.recipientName, 232, SERIF_BOLD, 38, INK);
  doc
    .lineWidth(0.75)
    .strokeColor(RED)
    .moveTo(width / 2 - 170, 286)
    .lineTo(width / 2 + 170, 286)
    .stroke();
  line('has successfully completed the', 306, SERIF_ITALIC, 16, MUTED);
  line(`${certificate.trackName} track`, 336, SERIF_BOLD, 24, INK);
  line(`as a member of ${certificate.cohortName}`, 374, SERIF, 16, INK);
  line(`Issued on ${printedDate(certificate.issuedAt)}`, 416, SERIF, 14, MUTED);

  // Foot: the serial on the left, how to check it on the right.
  const footY = height - 108;
  doc.font(SANS).fontSize(8).fillColor(MUTED).text('CERTIFICATE NUMBER', 70, footY, {
    lineBreak: false,
  });
  doc
    .font(SANS_BOLD)
    .fontSize(11)
    .fillColor(INK)
    .text(certificate.serial, 70, footY + 12, {
      lineBreak: false,
    });
  const right = { width: 380, align: 'right', lineBreak: false } as const;
  const rightX = width - 70 - right.width;
  doc.font(SANS).fontSize(8).fillColor(MUTED).text('VERIFY THIS CERTIFICATE', rightX, footY, right);
  doc
    .font(SANS_BOLD)
    .fontSize(10)
    .fillColor(INK)
    .text(certificate.verifyUrl, rightX, footY + 12, { ...right, link: certificate.verifyUrl });
  doc
    .font(SANS)
    .fontSize(9)
    .fillColor(MUTED)
    .text(
      `Verification code ${formatCertificateCode(certificate.code)}`,
      rightX,
      footY + 27,
      right,
    );

  doc.end();
  return done;
}
