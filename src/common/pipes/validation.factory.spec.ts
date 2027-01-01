import { IsEmail, IsInt, IsString, IsUUID, Length, Min } from 'class-validator';
import { DomainError } from '../errors/domain.error';
import { createValidationPipe, inPlainWords } from './validation.factory';

class FormDto {
  @IsString() @Length(6, 20) phone!: string;
  @IsInt() @Min(10) maxStudents!: number;
  @IsUUID() cohort_id!: string;
  @IsEmail({}, { message: 'Enter a valid email address.' }) email!: string;
  @IsUUID(undefined, { each: true }) trackIds!: string[];
}

describe('validation messages', () => {
  it('says what is wrong in plain words, and keeps the messages we wrote', async () => {
    const body = { phone: '12', maxStudents: 3, cohort_id: 'x', email: 'x', trackIds: ['x'] };
    const error = await createValidationPipe()
      .transform(body, { type: 'body', metatype: FormDto })
      .then(
        () => null,
        (reason: unknown) => reason as DomainError,
      );
    expect(error?.details).toEqual([
      { field: 'phone', message: 'Phone must be at least 6 characters.' },
      { field: 'maxStudents', message: 'Max students must be 10 or more.' },
      { field: 'cohort_id', message: 'Cohort must be chosen from the list.' },
      { field: 'email', message: 'Enter a valid email address.' },
      { field: 'trackIds', message: 'Track: each one must be chosen from the list.' },
    ]);
  });

  it('leaves a message it does not know as it is', () => {
    expect(inPlainWords('page', 'page must be sensible')).toBe('page must be sensible');
  });
});
