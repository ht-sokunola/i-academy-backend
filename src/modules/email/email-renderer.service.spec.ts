import { EmailRenderer, htmlToText } from './email-renderer.service';
import { EMAIL_TEMPLATE_KEYS, type EmailTemplateKey } from './email.types';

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
});
