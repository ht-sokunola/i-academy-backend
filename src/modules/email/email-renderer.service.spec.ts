import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addressOf, EmailRenderer, htmlToText, supportEmail } from './email-renderer.service';
import { emailFaults, placeholdersOf } from '../../../test/helpers/email-slots';
import { EMAIL_TEMPLATE_KEYS, type EmailPayload, type EmailTemplateKey } from './email.types';

describe('EmailRenderer', () => {
  const renderer = new EmailRenderer();

  it('fills placeholders and escapes plain values', () => {
    const out = renderer.render('password-reset', 'Password Reset', {
      data: {
        Name: '<script>alert(1)</script>',
        Email: 'kemi@example.com',
        PasswordResetUrl: 'https://portal.test/reset-password?token=abc&x=1',
        LinkExpirationHours: '1',
      },
    });
    expect(out.subject).toBe('Password Reset');
    expect(out.html).not.toContain('<script>alert(1)</script>');
    expect(out.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out.html).toContain('href="https://portal.test/reset-password?token=abc&amp;x=1"');
    expect(out.html).not.toMatch(/\{\{\s*\.\w+\s*\}\}/);
  });

  it('inserts trusted HTML values as they are', () => {
    const out = renderer.render('email-layout', 'Hello', {
      data: { Subject: 'Hello' },
      html: { Content: '<p>Welcome <strong>back</strong></p>' },
    });
    expect(out.html).toContain('<p>Welcome <strong>back</strong></p>');
  });

  it('produces a text alternative that keeps links', () => {
    const out = renderer.render('password-reset', 'Password Reset', {
      data: { Name: 'Kemi', PasswordResetUrl: 'https://portal.test/r?token=abc' },
    });
    expect(out.text).toContain('Kemi');
    expect(out.text).toContain('(https://portal.test/r?token=abc)');
    expect(out.text).not.toMatch(/<[a-z]/i);
  });

  it('renders every template with no placeholder left behind', () => {
    for (const key of EMAIL_TEMPLATE_KEYS) {
      const out = renderer.render(key, 'Subject', { data: {} });
      expect(out.html.length).toBeGreaterThan(200);
      expect(out.html).not.toMatch(/\{\{\s*\.\w+\s*\}\}/);
    }
  });

  /** The emails reworked for onboarding and enrolment, as their senders fill them. */
  const reworked: [EmailTemplateKey, EmailPayload][] = [
    [
      'onboarding',
      {
        data: {
          Name: 'Ada',
          Email: 'ada@example.com',
          ProgrammeName: 'Cybersecurity Training Programme',
          AdmissionSummary:
            'You have been admitted into the Cybersecurity track of Cohort 7, which runs for 6 months, from 1 March 2027 to 1 September 2027.',
          OnboardingFormUrl: 'https://portal.test/application/portal/abc',
        },
      },
    ],
    [
      'onboarding-received',
      {
        data: {
          Name: 'Ada',
          Email: 'ada@example.com',
          ProgrammeName: 'Training Programme',
          ReceivedSummary: 'your onboarding form and 3 documents',
          PortalUrl: 'https://portal.test/application/portal/abc',
        },
      },
    ],
    [
      'onboarding-complete',
      {
        data: {
          Name: 'Ada',
          Email: 'ada@example.com',
          ActionUrl: 'https://portal.test/',
          ActionLabel: 'Sign In to the Portal',
          AccessStep: 'Sign in to the Heirs Tech Academy portal with the button below, using',
        },
        html: { EnrolmentDetails: '<li>Student number: HTA/2027/000001</li>' },
      },
    ],
    [
      'password-reset',
      {
        data: {
          Name: 'Ada',
          Email: 'ada@example.com',
          PasswordResetUrl: 'https://portal.test/reset-password?token=abc',
          LinkExpirationHours: '1',
        },
      },
    ],
    [
      'accepted-application',
      {
        data: {
          Name: 'Ada',
          Email: 'ada@example.com',
          OfferSummary: 'an offer to join our Training Programme',
          SelectionNote: 'You should be very proud of this achievement.',
          PortalUrl: 'https://portal.test/application/portal/1',
        },
      },
    ],
    [
      'rejected-application',
      { data: { Name: 'Ada', Email: 'ada@example.com', ProgrammeName: 'Training Programme' } },
    ],
  ];

  it('reads as written once filled: no empty slot, stranded full stop or leftover placeholder', () => {
    for (const [key, payload] of reworked) {
      expect({ key, faults: emailFaults(key, payload) }).toEqual({ key, faults: [] });
    }
    // The check itself: the old onboarding data, with its blank dates, is caught.
    const blank = { data: { ...reworked[0][1].data, AdmissionSummary: '' } };
    expect(emailFaults('onboarding', blank)).toContain('empty slot: AdmissionSummary');
    expect(emailFaults('onboarding-received', { data: { Name: 'Ada' } })).toEqual(
      expect.arrayContaining(['empty slot: ReceivedSummary', 'empty slot: PortalUrl']),
    );
  });

  it('no longer asks the onboarding emails for dates nobody holds', () => {
    const slots = placeholdersOf('onboarding');
    for (const gone of [
      'OnboardingDeadline',
      'OrientationDate',
      'OrientationTime',
      'ApplicantTrack',
    ]) {
      expect(slots).not.toContain(gone);
    }
    const text = renderer.render('onboarding', 'Onboarding', reworked[0][1]).text;
    expect(text).not.toMatch(/on or before|on the\s+at\s+prompt/);
    // The welcome is for an enrolled student; the acknowledgement must not read like one.
    const received = renderer.render('onboarding-received', 'Received', reworked[1][1]).text;
    expect(received).toContain('We have received your onboarding form and 3 documents');
    expect(received).toContain('your enrolment is not confirmed until the review is complete');
    expect(received).not.toMatch(/onboarding (is|is now) complete|welcome/i);
    const welcome = renderer.render('onboarding-complete', 'Welcome', reworked[2][1]).text;
    expect(welcome).toContain('you are now enrolled');
    expect(welcome).toContain('Student number: HTA/2027/000001');
    expect(welcome).toContain('Sign In to the Portal (https://portal.test/)');
  });

  it('prints a time limit that agrees with its number', () => {
    for (const hours of ['1', '2', '4']) {
      const out = renderer.render('password-reset', 'Password Reset', {
        data: { Name: 'Ada', LinkExpirationHours: hours },
      });
      expect(out.text).toMatch(new RegExp(`only works for a\\s+${hours}-hour period`));
      expect(out.text).not.toMatch(/\b1 (hours|minutes|days)\b/);
    }
  });

  it('signs as the academy and names no person, phone number or street address', () => {
    const dir = join(__dirname, 'templates');
    for (const file of readdirSync(dir)) {
      const source = readFileSync(join(dir, file), 'utf8');
      // A person's address in a template outlives the person's job; the mailbox is a setting.
      const mailboxes = [...source.matchAll(/mailto:([^"]+)"/g)].map((match) => match[1]);
      expect({ file, mailboxes: mailboxes.filter((to) => to !== '{{ .SupportEmail }}') }).toEqual({
        file,
        mailboxes: [],
      });
      expect(
        `${file}: ${/Coordinator|Ajiboye|Mercy|Prudential|Ikorodu|\+234|\b0[789][01]\d{8}\b/.exec(source)?.[0]}`,
      ).toBe(`${file}: undefined`);
      // One logo, from the academy's own storage: three templates still used a personal account's.
      expect(`${file}: ${/cloudinary/i.exec(source)?.[0]}`).toBe(`${file}: undefined`);
      // US spellings that crept into the copy.
      const copy = htmlToText(source.replace(/\{\{[^}]*\}\}/g, ''));
      expect(
        `${file}: ${/\b(program|programs|center|inquir\w+|\w+ize[ds]?)\b/i.exec(copy)?.[0]}`,
      ).toBe(`${file}: undefined`);
    }
  });

  it('tells people to write to the support mailbox, which is a setting', () => {
    const out = renderer.render(
      'password-reset',
      'Password Reset',
      { data: { Name: 'Kemi' } },
      { SupportEmail: 'help@academy.example' },
    );
    expect(out.html).toContain('href="mailto:help@academy.example"');
    expect(out.text).toContain('the Heirs Tech Academy team (mailto:help@academy.example)');
    expect(out.text).toMatch(/Heirs Tech Academy\s+©/);

    const settings = { supportAddress: '', replyTo: '', from: 'Academy <no-reply@a.example>' };
    expect(supportEmail(settings)).toBe('no-reply@a.example');
    expect(supportEmail({ ...settings, replyTo: 'Team <team@a.example>' })).toBe('team@a.example');
    expect(
      supportEmail({ ...settings, replyTo: 'x@a.example', supportAddress: 'help@a.example' }),
    ).toBe('help@a.example');
    expect(addressOf(' plain@a.example ')).toBe('plain@a.example');
  });

  it('keeps every bracket closed in the text version of the application-received email', () => {
    const out = renderer.render('successful-application', 'Application Received', {
      data: {
        Name: 'Ada',
        ApplicationTrackingUrl:
          'https://portal.test/application/tracking/0190a000-0000-7000-8000-000000000000',
      },
    });
    expect(out.text).toContain(
      'Track Application (https://portal.test/application/tracking/0190a000-0000-7000-8000-000000000000)',
    );
    expect(out.text.split('(').length).toBe(out.text.split(')').length);
    expect(out.text).not.toContain('Coordinator');
  });

  it('refuses a template key outside the fixed list', () => {
    expect(() =>
      renderer.render('../../etc/passwd' as EmailTemplateKey, 'x', { data: {} }),
    ).toThrow('Unknown email template');
  });
});

describe('htmlToText', () => {
  it('drops style blocks and decodes entities', () => {
    expect(htmlToText('<style>p{color:red}</style><p>Fish &amp; chips</p><p>Next</p>')).toBe(
      'Fish & chips\nNext',
    );
  });

  it('decodes each entity once, so typed entities stay as typed', () => {
    expect(htmlToText('<p>&amp;lt;b&amp;gt; &lt;ok&gt; &copy; 2027</p>')).toBe(
      '&lt;b&gt; <ok> © 2027',
    );
  });

  it('turns links into text with their address', () => {
    expect(htmlToText('<a class="x" href="https://a.example/?a=1&amp;b=2"><b>Open</b></a>')).toBe(
      'Open (https://a.example/?a=1&b=2)',
    );
  });

  it.each([
    '<scr<script></script>ipt>x</scr<script></script>ipt>',
    '<scr<b>ipt>x',
    '<<script x',
    '<style>a</style ><script>x</script >',
  ])('leaves no script tag in %j', (html) => {
    expect(htmlToText(html)).not.toMatch(/<\s*\/?\s*script/i);
  });
});
