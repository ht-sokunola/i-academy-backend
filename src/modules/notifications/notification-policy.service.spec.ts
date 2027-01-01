import {
  allows,
  CategoryKey,
  DEFAULT_PREFERENCES,
  DEPRECATED_PREFERENCE_NAMES,
  isTransactional,
  NOTICE_RULES,
  NoticeKind,
} from './notification-policy.service';

const kinds = Object.keys(NOTICE_RULES) as NoticeKind[];
const OFF = {
  email_enabled: false,
  update_emails: false,
  reminder_emails: false,
  result_emails: false,
  inbox_copy_emails: false,
};

describe('notification policy', () => {
  it('keeps the defaults: everything but the inbox copies', () => {
    expect(DEFAULT_PREFERENCES).toEqual({
      email_enabled: true,
      update_emails: true,
      reminder_emails: true,
      result_emails: true,
      inbox_copy_emails: false,
    });
  });

  it('maps each former name to the switch it became', () => {
    expect(DEPRECATED_PREFERENCE_NAMES).toEqual({
      email_notifications: 'email_enabled',
      push_notifications: 'reminder_emails',
      weekly_reports: 'result_emails',
      sms_notifications: 'inbox_copy_emails',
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

  it('maps each optional kind to one switch', () => {
    const governedBy = (key: CategoryKey) =>
      kinds.filter(
        (kind) =>
          !isTransactional(kind) &&
          allows(kind, 'email', { ...OFF, email_enabled: true, [key]: true }),
      );
    expect(governedBy('update_emails')).toEqual([
      'session.scheduled',
      'session.rescheduled',
      'session.cancelled',
      'assessment.assigned',
      'assessment.expired',
    ]);
    expect(governedBy('reminder_emails')).toEqual(['session.reminder', 'assessment.reminder']);
    expect(governedBy('result_emails')).toEqual(['assessment.graded']);
    expect(governedBy('inbox_copy_emails')).toEqual(['notification.copy']);
  });

  it('sends no optional mail with only the master switch on', () => {
    for (const kind of kinds.filter((kind) => !isTransactional(kind))) {
      expect(allows(kind, 'email', { ...OFF, email_enabled: true })).toBe(false);
    }
  });

  it('treats the master switch as above all the others', () => {
    const allButMaster = {
      email_enabled: false,
      update_emails: true,
      reminder_emails: true,
      result_emails: true,
      inbox_copy_emails: true,
    };
    for (const kind of kinds.filter((kind) => !isTransactional(kind))) {
      expect(allows(kind, 'email', allButMaster)).toBe(false);
    }
  });

  it('never withholds the portal inbox', () => {
    for (const kind of kinds) expect(allows(kind, 'in_app', OFF)).toBe(true);
  });
});
