import { stripHtml } from './sanitize.util';

describe('stripHtml', () => {
  it.each([
    ['plain text stays', 'plain text stays'],
    ['<b>Ada</b> Obi', 'Ada Obi'],
    ['a<script>alert(1)</script>b', 'ab'],
    ['a<SCRIPT src="x">alert(1)</script >b', 'ab'],
    ['before <script>never closed', 'before never closed'],
    ['I scored 3 < 5', 'I scored 3 < 5'],
    ['a << b', 'a << b'],
    ['one\n\n\n\ntwo', 'one\n\ntwo'],
  ])('cleans %j', (input, expected) => {
    expect(stripHtml(input)).toBe(expected);
  });

  it.each([
    '<scr<script></script>ipt>alert(1)</scr<script></script>ipt>',
    '<scr<b>ipt>alert(1)</scr<b>ipt>',
    '<scr&#0;ipt>alert(1)</scr&#0;ipt>',
    '<script a="<">alert(1)</script>',
    '<script <script',
    '<<script x',
    '< <script x',
    '</<script x',
    '<<<<script x',
    `${'<b'.repeat(50)}<script>${'>'.repeat(50)}`,
  ])('leaves no script tag behind in %j', (input) => {
    expect(stripHtml(input)).not.toMatch(/<\s*\/?\s*script/i);
  });

  it.each([
    ['opening brackets', '<'.repeat(200_000)],
    ['brackets and spaces', '< '.repeat(100_000)],
    ['unclosed script tags', '<script>'.repeat(30_000)],
    ['nested tags', `${'<a'.repeat(50_000)}${'>'.repeat(50_000)}`],
    ['a bracket and spaces', `<${' '.repeat(200_000)}`],
  ])('stays fast on long hostile text: %s', (_name, input) => {
    const started = performance.now();
    stripHtml(input);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
