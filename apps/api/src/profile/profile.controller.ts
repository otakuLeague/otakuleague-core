import { Controller, Get, Param } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { UserProfile } from '@otakuleague/shared-types';
import { type ApiCaller, Caller } from '../common/api-caller';
import { internalKeyRequired } from '../common/internal-key.guard';
import { ProfileParamsDto } from './profile.dto';
import { ProfileService } from './profile.service';

/** ADR 0024: the public profile, the same for every viewer. */
@ApiTags('profile')
@Controller('users')
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Get(':username/profile')
  @ApiOkResponse({
    description:
      'A private profile carries the header only; a public one adds bio, stats, favourites and recentActivity. Sections without a source yet are `{ state: "not_available" }`.',
  })
  @ApiBadRequestResponse({
    description: 'VALIDATION_FAILED: a malformed username.',
  })
  @ApiForbiddenResponse({
    description:
      'INTERNAL_KEY_REQUIRED: a caller without the key, or an API with no key configured.',
  })
  @ApiNotFoundResponse({
    description:
      'PROFILE_NOT_FOUND: no such member, a reserved name, or a sign-up not yet verified.',
  })
  @ApiServiceUnavailableResponse({ description: 'The database is down.' })
  profile(
    @Param() params: ProfileParamsDto,
    @Caller() caller: ApiCaller,
  ): Promise<UserProfile> {
    // An open API (no key configured) is refused like SessionGuard does: ADR 0024.
    if (caller.kind === 'open') throw internalKeyRequired();
    return this.profiles.profileOf(params.username);
  }
}
