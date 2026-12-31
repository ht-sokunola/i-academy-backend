import { printable, printedDate, renderCertificatePdf } from './certificate-pdf';

describe('printable', () => {
  it('keeps what the built-in fonts can draw', () => {
    expect(printable('Zoë Müller-Çelik')).toBe('Zoë Müller-Çelik');
    expect(printable('O’Brien – “Ada”')).toBe('O’Brien – “Ada”');
  });

  it('prints a letter they lack as its base letter', () => {
    expect(printable('Olúwaṣẹ́gun Ọbáfẹ́mi')).toBe('Olúwasegun Obáfemi');
    expect(printable('Chị Ụzọ')).toBe('Chi Uzo');
  });

  it('never leaves a blank where a character cannot be drawn', () => {
    expect(printable('Li 李')).toBe('Li ?');
    expect(printable('  Ada\u00a0\tOkafor  ')).toBe('Ada\u00a0 Okafor');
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

  it('makes one A4 landscape page', async () => {
    const pdf = (await renderCertificatePdf(certificate)).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(pdf).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
    // The verify address is a real link, not only text.
    expect(pdf).toContain('https://portal.test/verify/7K2M9QX4T0BD');
  });

  it('still fits a very long name on the one page', async () => {
    const pdf = await renderCertificatePdf({ ...certificate, recipientName: 'Ada '.repeat(50) });
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  });

  it('prints the date in UTC', () => {
    expect(printedDate(new Date('2027-01-20T23:30:00Z'))).toBe('20 January 2027');
  });
});
