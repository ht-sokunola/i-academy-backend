/**
 * Every address in the portal that an email (or a certificate PDF) links to, in one place.
 *
 * A link built anywhere else is a link nobody checks against the portal's pages: emails once
 * pointed at `/login`, which the portal has no page for (its sign-in page is `/`). Add a route
 * here, and to `PORTAL_ROUTES`, when the portal gains a page an email needs; the unit test
 * fails for a helper whose path is not on that list.
 */

/**
 * The portal pages these links may point at, as the portal's own route patterns
 * (`app/<pattern>/page.tsx`). `:param` is one path segment.
 */
export const PORTAL_ROUTES = [
  '/',
  '/reset-password',
  '/apply/:formId',
  '/application/tracking/:applicationId',
  '/application/portal',
  '/application/portal/:applicationId',
  '/verify/:code',
  '/student/assessments',
] as const;

const segment = (value: string): string => encodeURIComponent(value);

/** Paths only, for callers that already hold the base and for the test. */
export const portalPaths = {
  /** The sign-in page. It is the portal's front page; there is no `/login`. */
  signIn: (): string => '/',
  /** Sets a new password, or a first one for an invited account: the same page takes both. */
  resetPassword: (token: string): string => `/reset-password?token=${segment(token)}`,
  /** The application form an applicant fills in, opened by the emailed one-time link. */
  applicationForm: (formId: string, link: { token: string; cohortId: string }): string => {
    const query = new URLSearchParams({ nonceToken: link.token, cohortId: link.cohortId });
    return `/apply/${segment(formId)}?${query.toString()}`;
  },
  /** Where an applicant follows their application and takes the entry test. */
  applicationTracking: (applicationId: string): string =>
    `/application/tracking/${segment(applicationId)}`,
  /** Where an admitted applicant completes onboarding and replaces rejected documents. */
  applicationPortal: (applicationId: string): string =>
    `/application/portal/${segment(applicationId)}`,
  /**
   * Opens an applicant's application from an emailed one-time link. The token is in the
   * fragment, which browsers never send: it cannot reach a server's or proxy's log, or another
   * site through `Referer`. The page takes it out of the address bar as it loads.
   */
  applicantLink: (token: string): string => `/application/portal#link=${segment(token)}`,
  /** The public page that confirms a certificate is real. */
  verifyCertificate: (code: string): string => `/verify/${segment(code)}`,
  /** A student's assessments, after signing in. */
  studentAssessments: (): string => '/student/assessments',
} as const;

type Paths = typeof portalPaths;

/** The same helpers, returning full addresses on the portal at `webBaseUrl`. */
export type PortalLinks = { [K in keyof Paths]: (...args: Parameters<Paths[K]>) => string };

/** `webBaseUrl` is `app.webBaseUrl` from the configuration (no trailing slash). */
export function portalLinks(webBaseUrl: string): PortalLinks {
  const base = webBaseUrl.replace(/\/+$/, '');
  const absolute =
    <A extends unknown[]>(path: (...args: A) => string) =>
    (...args: A): string => {
      const built = path(...args);
      // The front page is the bare origin with its slash, so the link is a valid address.
      return built === '/' ? `${base}/` : `${base}${built}`;
    };
  return {
    signIn: absolute(portalPaths.signIn),
    resetPassword: absolute(portalPaths.resetPassword),
    applicationForm: absolute(portalPaths.applicationForm),
    applicationTracking: absolute(portalPaths.applicationTracking),
    applicationPortal: absolute(portalPaths.applicationPortal),
    applicantLink: absolute(portalPaths.applicantLink),
    verifyCertificate: absolute(portalPaths.verifyCertificate),
    studentAssessments: absolute(portalPaths.studentAssessments),
  };
}
