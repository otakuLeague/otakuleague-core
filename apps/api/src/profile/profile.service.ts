import { HttpStatus, Injectable } from '@nestjs/common';
import type { UserProfile } from '@otakuleague/shared-types';
import { normaliseIdentifier } from '../auth/credential-rules';
import { isReservedUsername } from '../auth/reserved-usernames';
import { ApiException } from '../common/api.exception';
import { PrismaService } from '../prisma/prisma.service';
import { toUserProfile } from './profile.mapping';

export function profileNotFound(): ApiException {
  return new ApiException(HttpStatus.NOT_FOUND, {
    code: 'PROFILE_NOT_FOUND',
    message: 'No member has this username.',
  });
}

/** ADR 0024: one read by the unique username key, the same answer for every viewer. */
@Injectable()
export class ProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async profileOf(username: string): Promise<UserProfile> {
    const usernameKey = normaliseIdentifier(username);
    if (isReservedUsername(usernameKey)) throw profileNotFound();
    const row = await this.prisma.user.findUnique({
      where: { usernameKey },
      select: {
        id: true,
        username: true,
        bio: true,
        profileVisibility: true,
        emailVerifiedAt: true,
        createdAt: true,
      },
    });
    // A pending sign-up is not a member yet.
    if (row === null || row.emailVerifiedAt === null) {
      throw profileNotFound();
    }
    return toUserProfile(row);
  }
}
