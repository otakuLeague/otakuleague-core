import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { ProfileService } from './profile.service';

interface FakeRow {
  readonly id: string;
  readonly username: string;
  readonly bio: string | null;
  readonly profileVisibility: 'PUBLIC' | 'PRIVATE';
  readonly emailVerifiedAt: Date | null;
  readonly createdAt: Date;
}

const ROW: FakeRow = {
  id: '00000000-0000-4000-8000-0000000000a1',
  username: 'Frieren',
  bio: null,
  profileVisibility: 'PUBLIC',
  emailVerifiedAt: new Date('2026-11-30T12:00:00.000Z'),
  createdAt: new Date('2026-11-30T11:00:00.000Z'),
};

function serviceWith(row: FakeRow | null) {
  const findUnique = vi.fn().mockResolvedValue(row);
  const prisma = { user: { findUnique } } as unknown as PrismaService;
  return { service: new ProfileService(prisma), findUnique };
}

const NOT_FOUND = { error: { code: 'PROFILE_NOT_FOUND' } };

describe('ProfileService.profileOf', () => {
  it('looks up the lower-case key and answers a verified member', async () => {
    const { service, findUnique } = serviceWith(ROW);

    const profile = await service.profileOf('FRIEREN');

    expect(profile).toMatchObject({
      visibility: 'public',
      username: 'Frieren',
    });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { usernameKey: 'frieren' } }),
    );
  });

  it('selects no email and no password hash', async () => {
    const { service, findUnique } = serviceWith(ROW);

    await service.profileOf('Frieren');

    const call = findUnique.mock.calls[0]?.[0] as {
      select: Record<string, boolean>;
    };
    expect(Object.keys(call.select).sort()).toEqual(
      [
        'bio',
        'createdAt',
        'emailVerifiedAt',
        'id',
        'profileVisibility',
        'username',
      ].sort(),
    );
  });

  it('answers 404 when nobody has the name', async () => {
    const { service } = serviceWith(null);

    await expect(service.profileOf('Nobody')).rejects.toMatchObject(NOT_FOUND);
  });

  it('answers 404 for an unverified user', async () => {
    const { service } = serviceWith({ ...ROW, emailVerifiedAt: null });

    await expect(service.profileOf('Frieren')).rejects.toMatchObject(NOT_FOUND);
  });

  it('answers 404 for a reserved name without reading the database', async () => {
    const { service, findUnique } = serviceWith(ROW);

    await expect(service.profileOf('Admin')).rejects.toMatchObject(NOT_FOUND);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
