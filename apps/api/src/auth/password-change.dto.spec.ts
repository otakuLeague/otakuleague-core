import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { PASSWORD_MAX } from './credential-rules';
import { ChangePasswordDto } from './password-change.dto';

const CURRENT = 'fake current password 1';
const NEW = 'fake new password 2';

async function refusedFields(body: object): Promise<string[]> {
  const errors = await validate(plainToInstance(ChangePasswordDto, body));
  return errors.map((error) => error.property);
}

describe('ChangePasswordDto', () => {
  it('accepts a current password that predates the sign-up rules, and reusing it', async () => {
    expect(
      await refusedFields({ currentPassword: 'short', newPassword: NEW }),
    ).toEqual([]);
    expect(
      await refusedFields({ currentPassword: NEW, newPassword: NEW }),
    ).toEqual([]);
  });

  it.each([
    ['empty', ''],
    ['missing', undefined],
    ['null', null],
    ['a number', 12345678],
    ['one code point over the maximum', 'a1'.padEnd(PASSWORD_MAX + 1, 'b')],
  ])('refuses a current password %s', async (_, currentPassword) => {
    expect(await refusedFields({ currentPassword, newPassword: NEW })).toEqual([
      'currentPassword',
    ]);
  });

  it.each([
    ['of 7 characters', 'fake12!'],
    ['with no digit or symbol', 'fakepassword'],
    ['on the common list', 'password1'],
    ['one code point over the maximum', 'a1'.padEnd(PASSWORD_MAX + 1, 'b')],
    ['missing', undefined],
  ])('refuses a new password %s, never echoing it', async (_, newPassword) => {
    const errors = await validate(
      plainToInstance(ChangePasswordDto, {
        currentPassword: CURRENT,
        newPassword,
      }),
    );

    expect(errors.map((error) => error.property)).toEqual(['newPassword']);
    if (typeof newPassword === 'string') {
      const messages = errors.map((error) => error.constraints);
      expect(JSON.stringify(messages)).not.toContain(newPassword);
    }
  });
});
