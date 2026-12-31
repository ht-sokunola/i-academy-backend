import { onceId } from './email-outbox.service';

describe('onceId', () => {
  it('gives one key one id, shaped as a UUID the database accepts', () => {
    const id = onceId('meeting-reminder:abc:2027-01-21T09:00:00.000Z:ada@example.com');
    expect(id).toBe(onceId('meeting-reminder:abc:2027-01-21T09:00:00.000Z:ada@example.com'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('gives different occasions different ids', () => {
    expect(onceId('assessment-assigned:1')).not.toBe(onceId('assessment-assigned:2'));
  });
});
