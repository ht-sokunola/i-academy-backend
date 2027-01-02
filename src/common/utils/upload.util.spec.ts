import { contentMatchesType, decodeUpload, DOCUMENT_TYPES } from './upload.util';

const PDF = Buffer.from('%PDF-1.7 test').toString('base64');
const SCRIPT = Buffer.from('<script>alert(1)</script>').toString('base64');
const decode = (contentType: string, base64Data: string) =>
  decodeUpload({ contentType, base64Data }, DOCUMENT_TYPES, 'Choose a PDF or an image.');

describe('decodeUpload', () => {
  it('accepts an allowed type whose content matches', () => {
    expect(decode('application/pdf', PDF)).toMatchObject({ extension: 'pdf' });
  });

  it('refuses a type that is not on the list', () => {
    expect(() => decode('text/html', SCRIPT)).toThrow();
  });

  it.each(['constructor', '__proto__'])('refuses the built-in property name %s', (name) => {
    expect(() => decode(name, SCRIPT)).toThrow(
      expect.objectContaining({ name: 'DomainError' }) as Error,
    );
  });

  it('refuses content that does not match its type', () => {
    expect(() => decode('application/pdf', SCRIPT)).toThrow();
  });
});

describe('contentMatchesType', () => {
  it('treats built-in property names as types without a signature', () => {
    expect(contentMatchesType(Buffer.from('x'), '__proto__')).toBe(true);
  });
});
