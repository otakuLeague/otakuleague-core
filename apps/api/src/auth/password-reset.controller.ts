import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ApiException } from '../common/api.exception';
import type { ClientIpKey } from './auth-rate-limit-rules';
import { ClientIp, CredentialGuard } from './credential.guard';
import { PasswordResetRequestDto } from './password-reset.dto';
import { PasswordResetService } from './password-reset.service';

export const RESET_REQUEST_LIMITED_MESSAGE =
  'Too many password reset emails requested. Try again later.';

@ApiTags('auth')
@Controller('auth/password-reset')
export class PasswordResetController {
  constructor(private readonly resets: PasswordResetService) {}

  @Post('request')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CredentialGuard)
  // Same answer for every address: no cache may keep or compare one.
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-Client-Ip',
    required: true,
    description: "The visitor's IP, as the web server saw it.",
  })
  @ApiAcceptedResponse({
    description:
      'Always `{}`: a confirmed account gets a reset link valid one hour (its older link stops working); any other address, or a closed sender, gets nothing, and the answer never says which.',
    schema: { type: 'object', properties: {}, additionalProperties: false },
  })
  @ApiBadRequestResponse({
    description:
      'VALIDATION_FAILED: a missing, null, over-long or malformed email, or an unknown field. BAD_REQUEST: no valid X-Client-Ip.',
  })
  @ApiForbiddenResponse({
    description:
      'INTERNAL_KEY_REQUIRED: a caller other than the production web server.',
  })
  @ApiTooManyRequestsResponse({
    description:
      'TOO_MANY_REQUESTS: 10 per IP per hour, and 30 per IPv6 /48 per hour.',
  })
  @ApiServiceUnavailableResponse({ description: 'The database is down.' })
  async request(
    @Body() body: PasswordResetRequestDto,
    @ClientIp() ip: ClientIpKey,
  ): Promise<Readonly<Record<string, never>>> {
    const outcome = await this.resets.requestReset({ email: body.email, ip });
    switch (outcome.kind) {
      case 'accepted':
        return {};
      case 'rate_limited':
        throw new ApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          { code: 'TOO_MANY_REQUESTS', message: RESET_REQUEST_LIMITED_MESSAGE },
          { retryAfterSeconds: outcome.retryAfterSeconds },
        );
      default: {
        const unreachable: never = outcome;
        return unreachable;
      }
    }
  }
}
