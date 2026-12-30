import { escapeHtml } from '../../common/utils/html.util';
import { fillPlaceholders, safeEmailHtml } from './email-body';

describe('safeEmailHtml', () => {
  it('keeps line breaks in plain text', () => {
    expect(safeEmailHtml('Hello\nWorld & co')).toBe('Hello<br>\nWorld &amp; co');
  });

  it('lets simple formatting and http links through', () => {
    expect(
      safeEmailHtml('<p>Hi <B>there</B></p><br/><a href="https://x.test/a?b=1&c=2">open</a>'),
    ).toBe('<p>Hi <b>there</b></p><br><a href="https://x.test/a?b=1&amp;c=2">open</a>');
  });

  it('leaves everything else escaped', () => {
    for (const bad of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<p onclick="x()">hi</p>',
      '<a href="javascript:alert(1)">x</a>',
      '<a href="https://x.test" onclick="x()">x</a>',
      '<a href="https://x.test"><svg onload=x>',
      '<iframe src="https://x.test"></iframe>',
    ]) {
      const html = safeEmailHtml(bad);
      expect(html).not.toMatch(/<(script|img|svg|iframe)/i);
      expect(html).not.toMatch(/<[^>]*\son\w+=/i);
      expect(html).not.toContain('href="javascript');
    }
  });
});

describe('fillPlaceholders', () => {
  it('fills known placeholders, empties unknown ones and encodes values', () => {
    const values = { Name: 'Ada <b>', TrackName: 'Cloud' };
    expect(fillPlaceholders('Hi {{ .Name }} on {{.TrackName}}{{ .Nope }}', values)).toBe(
      'Hi Ada <b> on Cloud',
    );
    expect(fillPlaceholders('Hi {{ .Name }}', values, escapeHtml)).toBe('Hi Ada &lt;b&gt;');
  });
});
