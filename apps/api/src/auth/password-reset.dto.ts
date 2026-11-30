import { ApiProperty } from '@nestjs/swagger';
import {
  IDENTIFIER_MAX,
  type PasswordResetCheckRequest,
  type PasswordResetConfirmRequest,
  PASSWORD_MIN,
} from '@otakuleague/shared-types';
import { IsNotEmpty, IsString, MaxLength, Validate } from 'class-validator';
import { PASSWORD_MAX } from './credential-rules';
import { PasswordMaxLength } from './sign-in.dto';
import { EmailAddress, NotCommonPassword, SignUpPassword } from './sign-up.dto';
import { AUTH_TOKEN_RAW_MAX } from './sign-up-rules';

/**
 * ADR 0021 Decision 1: sign-up's email rule (at most 254 raw characters, then the shape after
 * normaliseIdentifier), so a malformed address is 400 before any counter. No message echoes the
 * value.
 */
export class PasswordResetRequestDto {
  @ApiProperty({
    description:
      'The account address; matched trimmed and lower-cased. The answer is the same for any address.',
    maxLength: IDENTIFIER_MAX,
    example: 'frieren@example.com',
  })
  @IsString()
  @MaxLength(IDENTIFIER_MAX)
  @Validate(EmailAddress)
  readonly email!: string;
}

/**
 * ADR 0021 "API": at most 128 characters and no pattern, so a malformed token is the lookup's 400
 * AUTH_TOKEN_INVALID, like an unknown one. A missing, empty, null or over-long token is 400
 * VALIDATION_FAILED before any counter. No message echoes the value.
 */
export class PasswordResetCheckDto implements PasswordResetCheckRequest {
  @ApiProperty({
    description: 'The token from the reset link.',
    maxLength: AUTH_TOKEN_RAW_MAX,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(AUTH_TOKEN_RAW_MAX)
  readonly token!: string;
}

/**
 * ADR 0021 Decision 3: the token exactly as check reads it, and a new password under sign-up's
 * three rules (length after NFC, a digit or symbol, not common). A refused body is 400
 * VALIDATION_FAILED before any counter, read or hash: it spends nothing and says nothing about the
 * token. No message echoes either value.
 */
export class PasswordResetConfirmDto
  extends PasswordResetCheckDto
  implements PasswordResetConfirmRequest
{
  @ApiProperty({
    description: `The new password: ${PASSWORD_MIN} to ${PASSWORD_MAX} characters (code points after NFC), with a digit or symbol, and not on the common-password list in any letter case.`,
    format: 'password',
  })
  @IsString()
  @Validate(PasswordMaxLength)
  @Validate(SignUpPassword)
  @Validate(NotCommonPassword)
  readonly newPassword!: string;
}
