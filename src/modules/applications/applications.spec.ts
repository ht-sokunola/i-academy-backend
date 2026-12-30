import { formatDuration } from './application-mailer.service';
import { callerMetadata } from './application-store.service';
import { personalInfoFrom } from './applications.service';
import { documentFileName } from './document-names';

const answer = (fieldType: string, fieldLabel: string, value: string | string[]) => ({
  fieldId: fieldLabel,
  fieldType,
  fieldLabel,
  answer: value,
});

describe('personalInfoFrom', () => {
  it('reads the name, email and phone out of the form answers', () => {
    expect(
      personalInfoFrom([
        answer('text', 'Your First Name', ' Ada '),
        answer('text', 'Surname', 'Obi'),
        answer('email', 'Contact', 'Ada@Example.com'),
        answer('tel', 'Mobile', '08030000000'),
        answer('email', 'Second email', 'other@example.com'),
        answer('multiselect', 'First name of pets', ['Rex']),
      ]),
    ).toEqual({
      firstName: 'Ada',
      lastName: 'Obi',
      email: 'ada@example.com',
      phone: '08030000000',
    });
  });

  it('leaves out what was not answered', () => {
    expect(personalInfoFrom([answer('text', 'First name', '  ')])).toEqual({});
  });
});

describe('documentFileName', () => {
  const now = new Date('2027-01-20T11:00:00.000Z');

  it('names a document after its owner, its kind and when it arrived', () => {
    expect(
      documentFileName({ firstName: 'Adá', lastName: "O'Bi" }, 'Passport Photo', 'scan.PDF', now),
    ).toBe('ada-obi_passport-photo_2027-01-20T11-00-00.000Z.pdf');
  });

  it('falls back to the file’s own name, and never trusts a path in it', () => {
    expect(
      documentFileName({ firstName: '', lastName: '' }, undefined, '../../etc/passwd', now),
    ).toBe('unknown_document_2027-01-20T11-00-00.000Z');
  });
});

describe('callerMetadata', () => {
  it('drops the keys only the service may write', () => {
    expect(callerMetadata({ userId: 'x', studentId: 'y', source: 'newsletter' })).toEqual({
      source: 'newsletter',
    });
    expect(callerMetadata(undefined)).toEqual({});
  });
});

describe('formatDuration', () => {
  it('reads as a person would say it', () => {
    expect([1, 45, 60, 90, 125].map(formatDuration)).toEqual([
      '1 minute',
      '45 minutes',
      '1 hour',
      '1 hour 30 minutes',
      '2 hours 5 minutes',
    ]);
  });
});
