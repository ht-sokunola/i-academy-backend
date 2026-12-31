import {
  allows,
  DEFAULT_PREFERENCES,
  isTransactional,
  NOTICE_RULES,
  NoticeKind,
} from './notification-policy.service';

const kinds = Object.keys(NOTICE_RULES) as NoticeKind[];
const OFF = {
  email_notifications: false,
  sms_notifications: false,
  push_notifications: false,
  weekly_reports: false,
};

describe('notification policy', () => {
  it('keeps the defaults the portal has always shown', () => {
    expect(DEFAULT_PREFERENCES).toEqual({
      email_notifications: true,
      sms_notifications: false,
      push_notifications: true,
      weekly_reports: true,
    });
  });

  it('sends transactional mail whatever is switched off', () => {
    const transactional = kinds.filter(isTransactional);
    expect(transactional).toEqual([
      'account.setup',
      'account.password_reset',
      'account.security',
      'application.link',
      'application.progress',
      'application.entry_test',
      'application.decision',
      'application.onboarding',
      'staff.email',
      'certificate.issued',
    ]);
    for (const kind of transactional) expect(allows(kind, 'email', OFF)).toBe(true);
  });

  it('maps each optional kind to one stored switch', () => {
    const governedBy = (key: keyof typeof OFF) =>
      kinds.filter(
        (kind) =>
          !isTransactional(kind) &&
          allows(kind, 'email', { ...OFF, email_notifications: true, [key]: true }),
      );
    expect(governedBy('email_notifications')).toEqual([
      'session.scheduled',
      'session.rescheduled',
      'session.cancelled',
      'assessment.assigned',
      'assessment.expired',
    ]);
    const own = (key: keyof typeof OFF) =>
      governedBy(key).filter((kind) => !governedBy('email_notifications').includes(kind));
    expect(own('push_notifications')).toEqual(['session.reminder', 'assessment.reminder']);
    expect(own('weekly_reports')).toEqual(['assessment.graded']);
    expect(own('sms_notifications')).toEqual(['notification.copy']);
  });

  it('treats the email switch as the master for optional mail', () => {
    const allButEmail = {
      ...OFF,
      sms_notifications: true,
      push_notifications: true,
      weekly_reports: true,
    };
    for (const kind of kinds.filter((kind) => !isTransactional(kind))) {
      expect(allows(kind, 'email', allButEmail)).toBe(false);
    }
  });

  it('never withholds the portal inbox', () => {
    for (const kind of kinds) expect(allows(kind, 'in_app', OFF)).toBe(true);
  });
});
