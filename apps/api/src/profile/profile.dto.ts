import { ApiProperty } from '@nestjs/swagger';
import { USERNAME_PATTERN } from '@otakuleague/shared-types';
import { IsString, Matches } from 'class-validator';
import { USERNAME_RULE_MESSAGE } from '../auth/sign-up-rules';

/** ADR 0024: sign-up's username rule and message, so a malformed `:username` is 400 VALIDATION_FAILED. */
export class ProfileParamsDto {
  @ApiProperty({
    description:
      '3 to 20 of A-Z, a-z, 0-9 and "_"; matched in any letter case.',
    pattern: USERNAME_PATTERN.source,
    example: 'Frieren',
  })
  @IsString()
  @Matches(USERNAME_PATTERN, { message: USERNAME_RULE_MESSAGE })
  readonly username!: string;
}
