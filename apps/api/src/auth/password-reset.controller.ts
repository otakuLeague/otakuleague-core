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
  ApiNoContentResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { ApiException } from '../common/api.exception';
import type { ClientIpKey } from './auth-rate-limit-rules';
import { ClientIp, CredentialGuard } from './credential.guard';
import {
  PasswordResetCheckDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
} from './password-reset.dto';
import { PasswordResetService } from './password-reset.service';

export const RESET_REQUEST_LIMITED_MESSAGE =
  'Too many password reset emails requested. Try again later.';
/** One answer for an unknown, malformed, used, expired or replaced token: never says which. */
export const RESET_TOKEN_INVALID_MESSAGE =
  'This password reset link is invalid or has expired.';
/** Check and confirm share one counter (ADR 0021 Decision 5), so one message. */
export const RESET_TOKEN_LIMITED_MESSAGE =
  'Too many password reset attempts. Try again later.';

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
      'Always `{}`: a confirmed account gets a reset link valid one hour (its older link stops working), unless it has an unused link under 15 minutes old, which is kept and nothing is sent; any other address, or a closed sender, gets nothing, and the answer never says which.',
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

  @Post('check')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(CredentialGuard)
  // The answer says whether a link works: no cache may keep it.
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-Client-Ip',
    required: true,
    description: "The visitor's IP, as the web server saw it.",
  })
  @ApiNoContentResponse({
    description:
      'The link works: its token is live. Nothing is spent, so confirm can still use it.',
  })
  @ApiBadRequestResponse({
    description:
      'AUTH_TOKEN_INVALID: an unknown, malformed, used, expired or replaced token. VALIDATION_FAILED: a missing, empty, null or over-long token, or an unknown field. BAD_REQUEST: no valid X-Client-Ip.',
  })
  @ApiForbiddenResponse({
    description:
      'INTERNAL_KEY_REQUIRED: a caller other than the production web server.',
  })
  @ApiTooManyRequestsResponse({
    description:
      'TOO_MANY_REQUESTS: 10 checks and confirms together per IP per 15 min.',
  })
  @ApiServiceUnavailableResponse({ description: 'The database is down.' })
  async check(
    @Body() body: PasswordResetCheckDto,
    @ClientIp() ip: ClientIpKey,
  ): Promise<void> {
    const outcome = await this.resets.checkToken({ token: body.token, ip });
    switch (outcome.kind) {
      case 'live':
        return;
      case 'token_invalid':
        throw new ApiException(HttpStatus.BAD_REQUEST, {
          code: 'AUTH_TOKEN_INVALID',
          message: RESET_TOKEN_INVALID_MESSAGE,
        });
      case 'rate_limited':
        throw new ApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          { code: 'TOO_MANY_REQUESTS', message: RESET_TOKEN_LIMITED_MESSAGE },
          { retryAfterSeconds: outcome.retryAfterSeconds },
        );
      default: {
        // Only `live` may give a 204: an outcome added later without a case is a 500, never a pass.
        const unhandled: never = outcome;
        throw new Error('Unhandled reset check outcome', { cause: unhandled });
      }
    }
  }

  @Post('confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(CredentialGuard)
  // The answer says whether a password changed: no cache may keep it.
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-Client-Ip',
    required: true,
    description: "The visitor's IP, as the web server saw it.",
  })
  @ApiNoContentResponse({
    description:
      "The password is changed, the link is spent and every session of the account is signed out. No session is issued: the member signs in with the new password. A notification mail then goes to the account's address (best effort, after the answer).",
  })
  @ApiBadRequestResponse({
    description:
      'AUTH_TOKEN_INVALID: an unknown, malformed, used, expired or replaced token (nothing changed). VALIDATION_FAILED: a missing or over-long token, a new password outside the sign-up rules, or an unknown field (nothing counted or spent). BAD_REQUEST: no valid X-Client-Ip.',
  })
  @ApiForbiddenResponse({
    description:
      'INTERNAL_KEY_REQUIRED: a caller other than the production web server.',
  })
  @ApiTooManyRequestsResponse({
    description:
      'TOO_MANY_REQUESTS: 10 checks and confirms together per IP per 15 min. AUTH_BUSY (Retry-After: 1): too many passwords being hashed; the link is not spent. Never retried by itself.',
  })
  @ApiServiceUnavailableResponse({ description: 'The database is down.' })
  async confirm(
    @Body() body: PasswordResetConfirmDto,
    @ClientIp() ip: ClientIpKey,
  ): Promise<void> {
    const outcome = await this.resets.confirmReset({
      token: body.token,
      newPassword: body.newPassword,
      ip,
    });
    switch (outcome.kind) {
      case 'password_changed':
        return;
      case 'token_invalid':
        throw new ApiException(HttpStatus.BAD_REQUEST, {
          code: 'AUTH_TOKEN_INVALID',
          message: RESET_TOKEN_INVALID_MESSAGE,
        });
      case 'rate_limited':
        throw new ApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          { code: 'TOO_MANY_REQUESTS', message: RESET_TOKEN_LIMITED_MESSAGE },
          { retryAfterSeconds: outcome.retryAfterSeconds },
        );
      default: {
        // Only `password_changed` may give a 204: a new outcome without a case is a 500.
        const unhandled: never = outcome;
        throw new Error('Unhandled reset confirm outcome', {
          cause: unhandled,
        });
      }
    }
  }
}
