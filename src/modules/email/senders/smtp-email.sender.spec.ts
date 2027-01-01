import { PermanentEmailError } from '../email.types';
import { SmtpEmailSender } from './smtp-email.sender';

const sendMail = jest.fn();
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail }) }));

const send = (failure: object) => {
  sendMail.mockRejectedValueOnce(Object.assign(new Error('refused'), failure));
  return new SmtpEmailSender('smtp://localhost').send({
    idempotencyKey: '1',
    to: 'a@example.com',
    from: 'b@example.com',
    email: { subject: 's', html: 'h', text: 't' },
  });
};

describe('SmtpEmailSender failures', () => {
  it('gives up on a mailbox the server rejects', async () => {
    await expect(send({ code: 'EENVELOPE', responseCode: 550 })).rejects.toBeInstanceOf(
      PermanentEmailError,
    );
  });

  it('keeps the email for a retry when the server refuses our own sign-in', async () => {
    const failure = send({ code: 'EAUTH', responseCode: 535 });
    await expect(failure).rejects.toThrow('refused');
    await expect(failure).rejects.not.toBeInstanceOf(PermanentEmailError);
  });
});
