import { registerDecorator, ValidationOptions } from 'class-validator';

export const PASSWORD_POLICY_MESSAGE =
  'Use at least 8 characters, with an uppercase letter, a lowercase letter, a number and a special character.';

/** The portal's password rule, enforced on the server as well as in the forms. */
export function meetsPasswordPolicy(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length >= 8 &&
    value.length <= 128 &&
    /[a-z]/.test(value) &&
    /[A-Z]/.test(value) &&
    /\d/.test(value) &&
    /[^A-Za-z0-9]/.test(value)
  );
}

export function IsStrongPassword(options?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) =>
    registerDecorator({
      name: 'isStrongPassword',
      target: target.constructor,
      propertyName: propertyName as string,
      options: { message: PASSWORD_POLICY_MESSAGE, ...options },
      validator: { validate: meetsPasswordPolicy },
    });
}
