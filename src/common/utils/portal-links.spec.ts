import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORTAL_ROUTES, portalLinks, portalPaths } from './portal-links';

const ID = '0190a000-0000-7000-8000-000000000000';

/** One call of every helper, so a new helper without an entry here fails the first test. */
const SAMPLES: Record<keyof typeof portalPaths, string> = {
  signIn: portalPaths.signIn(),
  resetPassword: portalPaths.resetPassword('tok/en+1'),
  applicationForm: portalPaths.applicationForm(ID, { token: 'n&once', cohortId: ID }),
  applicationTracking: portalPaths.applicationTracking(ID),
  applicationPortal: portalPaths.applicationPortal(ID),
  applicantLink: portalPaths.applicantLink('tok/en+1'),
  verifyCertificate: portalPaths.verifyCertificate('ABCD2345EFGH'),
  studentAssessments: portalPaths.studentAssessments(),
};

const matches = (pattern: string, path: string): boolean =>
  new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, '[^/?#]+')}$`).test(path);

describe('portal links', () => {
  it('has a sample for every helper', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(portalPaths).sort());
  });

  it.each(Object.entries(SAMPLES))('%s points at a page the portal has', (_name, built) => {
    const path = built.split(/[?#]/)[0];
    expect(PORTAL_ROUTES.filter((route) => matches(route, path))).toHaveLength(1);
  });

  it('signs in at the front page, never at /login', () => {
    expect(portalPaths.signIn()).toBe('/');
    expect(portalLinks('https://portal.example').signIn()).toBe('https://portal.example/');
    expect(JSON.stringify(SAMPLES)).not.toContain('/login');
  });

  it('builds full addresses on the configured portal and escapes what it is given', () => {
    const links = portalLinks('https://portal.example/');
    expect(links.resetPassword('tok/en+1')).toBe(
      'https://portal.example/reset-password?token=tok%2Fen%2B1',
    );
    expect(links.applicationTracking(ID)).toBe(`https://portal.example/application/tracking/${ID}`);
    // In the fragment, so no server on the way sees the token.
    expect(links.applicantLink('tok/en+1')).toBe(
      'https://portal.example/application/portal#link=tok%2Fen%2B1',
    );
    expect(links.verifyCertificate('../admin')).toBe('https://portal.example/verify/..%2Fadmin');
    const form = new URL(links.applicationForm(ID, { token: 'n&once', cohortId: ID }));
    expect(form.pathname).toBe(`/apply/${ID}`);
    expect(form.searchParams.get('nonceToken')).toBe('n&once');
    expect(form.searchParams.get('cohortId')).toBe(ID);
    for (const [name, build] of Object.entries(links)) {
      const built = (build as (...args: string[]) => string)(ID, ID);
      expect(`${name}: ${built}`).toMatch(/^\w+: https:\/\/portal\.example\//);
    }
  });

  it('is the only place a portal address is built', () => {
    // Anything that glues a path onto the web base URL by hand escapes the list above.
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'generated') walk(path);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
          if (path.endsWith(join('utils', 'portal-links.ts'))) continue;
          const source = readFileSync(path, 'utf8');
          if (/\$\{[^}]*webBaseUrl\}\//.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(__dirname, '..', '..'));
    expect(offenders).toEqual([]);
  });
});
