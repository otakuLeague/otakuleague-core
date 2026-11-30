import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type {
  ChangePasswordResponse,
  MeResponse,
} from '@otakuleague/shared-types';
import { ApiException } from '../common/api.exception';
import type { ClientIpKey } from './auth-rate-limit-rules';
import { ClientIp, CredentialGuard } from './credential.guard';
import { ChangePasswordDto } from './password-change.dto';
import { PasswordChangeService } from './password-change.service';
import {
  CurrentSession,
  SESSION_REQUIRED_MESSAGE,
  SessionGuard,
} from './session.guard';
import type { SignedInSession } from './session.service';

/** 400, never 401: the web reads a 401 as a session that ended (ADR 0015 Addendum Settings). */
export const WRONG_PASSWORD_MESSAGE = 'The current password is incorrect.';
export const PASSWORD_CHANGE_LIMITED_MESSAGE =
  'Too many password change attempts. Try again later.';

@ApiTags('auth')
@Controller('me')
export class MeController {
  constructor(private readonly passwordChanges: PasswordChangeService) {}

  @Get()
  @UseGuards(SessionGuard)
  // A member's identity must never sit in a shared cache (ADR 0015).
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({
    description:
      'The member of the Bearer session. Needs the production internal key (a web caller).',
    schema: {
      type: 'object',
      required: ['id', 'username'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        username: { type: 'string' },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description:
      'UNAUTHORIZED: no, malformed, unknown, expired or revoked session, or a caller other than the web server.',
  })
  @ApiServiceUnavailableResponse({ description: 'The database is down.' })
  getMe(@CurrentSession() session: SignedInSession): MeResponse {
    return { id: session.userId, username: session.username };
  }

  @Post('password')
  @HttpCode(HttpStatus.OK)
  // Credential route first (web caller and client IP), then the session; neither costs a counter.
  @UseGuards(CredentialGuard, SessionGuard)
  // The body carries a session token: never in any cache (ADR 0015).
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-Client-Ip',
    required: true,
    description: "The visitor's IP, as the web server saw it.",
  })
  @ApiOkResponse({
    description:
      'Changed: every session of the member is ended, the Bearer one included, and this new one replaces it. A notification mail follows (best effort).',
    schema: {
      type: 'object',
      required: ['sessionToken', 'expiresAt'],
      properties: {
        sessionToken: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
        expiresAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'WRONG_PASSWORD: the current password does not match (nothing changed). VALIDATION_FAILED: a field outside the rules or an unknown field (nothing counted). BAD_REQUEST: no valid X-Client-Ip.',
  })
  @ApiUnauthorizedResponse({
    description:
      'UNAUTHORIZED: no, unknown, expired or revoked session, or a reset, sign out everywhere or other change committed first (nothing changed).',
  })
  @ApiForbiddenResponse({
    description:
      'INTERNAL_KEY_REQUIRED: a caller other than the production web server.',
  })
  @ApiTooManyRequestsResponse({
    description:
      'TOO_MANY_REQUESTS: 30 attempts per IP or 5 per account in 15 min, right or wrong. AUTH_BUSY (Retry-After: 1): too many passwords being hashed; nothing changed.',
  })
  @ApiServiceUnavailableResponse({
    description: 'The database is down: nothing changed.',
  })
  async changePassword(
    @Body() body: ChangePasswordDto,
    @ClientIp() ip: ClientIpKey,
    @CurrentSession() session: SignedInSession,
  ): Promise<ChangePasswordResponse> {
    const outcome = await this.passwordChanges.changePassword({
      userId: session.userId,
      sessionEpoch: session.sessionEpoch,
      ip,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    });
    switch (outcome.kind) {
      case 'changed':
        return {
          sessionToken: outcome.sessionToken,
          expiresAt: outcome.expiresAt.toISOString(),
        };
      case 'wrong_password':
        throw new ApiException(HttpStatus.BAD_REQUEST, {
          code: 'WRONG_PASSWORD',
          message: WRONG_PASSWORD_MESSAGE,
        });
      case 'session_ended':
        throw new ApiException(HttpStatus.UNAUTHORIZED, {
          code: 'UNAUTHORIZED',
          message: SESSION_REQUIRED_MESSAGE,
        });
      case 'rate_limited':
        throw new ApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          {
            code: 'TOO_MANY_REQUESTS',
            message: PASSWORD_CHANGE_LIMITED_MESSAGE,
          },
          { retryAfterSeconds: outcome.retryAfterSeconds },
        );
      default: {
        // Only `changed` may give a 200: an outcome added later without a case is a 500.
        const unhandled: never = outcome;
        throw new Error('Unhandled password change outcome', {
          cause: unhandled,
        });
      }
    }
  }
}
