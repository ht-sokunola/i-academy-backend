import {
  certificateSerial,
  CODE_LENGTH,
  formatCertificateCode,
  newCertificateCode,
  normalizeCertificateCode,
} from './certificate-codes';

describe('certificate codes', () => {
  it('makes a 12-symbol code from the unambiguous alphabet', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = newCertificateCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]+$/);
    }
  });

  it('does not repeat', () => {
    const codes = new Set(Array.from({ length: 5000 }, () => newCertificateCode()));
    expect(codes.size).toBe(5000);
  });

  it('uses five bits of each random byte', () => {
    const bytes = Buffer.from([0, 31, 32, 255, 10, 18, 1, 2, 3, 4, 5, 6]);
    expect(newCertificateCode(() => bytes)).toBe('0Z0ZAJ123456');
  });

  it('reads a typed code the way it is stored', () => {
    expect(normalizeCertificateCode('7k2m-9qx4-t0bd')).toBe('7K2M9QX4T0BD');
    expect(normalizeCertificateCode(' 7K2M 9QX4 T0BD ')).toBe('7K2M9QX4T0BD');
    // I and L are read as 1, O as 0: none of them is in the alphabet.
    expect(normalizeCertificateCode('ILO000000000')).toBe('110000000000');
  });

  it('refuses anything that cannot be a code', () => {
    expect(normalizeCertificateCode('')).toBeNull();
    expect(normalizeCertificateCode('7K2M9QX4T0B')).toBeNull();
    expect(normalizeCertificateCode('7K2M9QX4T0BDX')).toBeNull();
    expect(normalizeCertificateCode('7K2M9QX4T0BU')).toBeNull();
    expect(normalizeCertificateCode("' OR 1=1 --")).toBeNull();
    expect(normalizeCertificateCode('HTA-CERT-2026-000123')).toBeNull();
  });

  it('groups a code in fours', () => {
    expect(formatCertificateCode('7K2M9QX4T0BD')).toBe('7K2M-9QX4-T0BD');
  });
});

describe('certificateSerial', () => {
  it('carries the year of issue and a six-figure number', () => {
    expect(certificateSerial(new Date('2026-06-01T10:00:00Z'), 123)).toBe('HTA-CERT-2026-000123');
    expect(certificateSerial(new Date('2027-01-20T11:00:00Z'), 1n)).toBe('HTA-CERT-2027-000001');
  });

  it('keeps going past six figures', () => {
    expect(certificateSerial(new Date('2030-01-01T00:00:00Z'), 1234567)).toBe(
      'HTA-CERT-2030-1234567',
    );
  });
});
