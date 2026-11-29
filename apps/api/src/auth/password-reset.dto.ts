import { ApiProperty } from '@nestjs/swagger';
import { IDENTIFIER_MAX } from '@otakuleague/shared-types';
import { IsString, MaxLength, Validate } from 'class-validator';
import { EmailAddress } from './sign-up.dto';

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
