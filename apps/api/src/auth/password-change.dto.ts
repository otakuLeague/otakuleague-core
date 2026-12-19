import { ApiProperty } from '@nestjs/swagger';
import {
  type ChangePasswordRequest,
  PASSWORD_MIN,
} from '@otakuleague/shared-types';
import { IsNotEmpty, IsString, Validate } from 'class-validator';
import { PASSWORD_MAX } from './credential-rules';
import { PasswordMaxLength } from './sign-in.dto';
import { NotCommonPassword, SignUpPassword } from './sign-up.dto';

/**
 * ADR 0015 Addendum Settings, Decision 5: the current password under sign-in's bounds only (it may
 * predate a rule), the new one under reset confirm's three rules. A refused body is 400
 * VALIDATION_FAILED before any counter or hash. No message echoes either value. The member comes
 * from the session: any other field (a `userId` included) is refused by the global pipe.
 */
export class ChangePasswordDto implements ChangePasswordRequest {
  @ApiProperty({
    description: `The password the member signs in with now: at most ${PASSWORD_MAX} characters (code points after NFC).`,
    format: 'password',
  })
  @IsString()
  @IsNotEmpty()
  @Validate(PasswordMaxLength)
  readonly currentPassword!: string;

  @ApiProperty({
    description: `The new password: ${PASSWORD_MIN} to ${PASSWORD_MAX} characters (code points after NFC), with a digit or symbol, and not on the common-password list in any letter case. The current one may be reused.`,
    format: 'password',
  })
  @IsString()
  @Validate(PasswordMaxLength)
  @Validate(SignUpPassword)
  @Validate(NotCommonPassword)
  readonly newPassword!: string;
}
