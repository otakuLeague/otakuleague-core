// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ResetLinkFragment } from './reset-link-fragment';
import { resetLinkStateOf } from './reset-link-state';

describe('resetLinkStateOf', () => {
  it.each<[ResetLinkFragment, string]>([
    [{ kind: 'absent' }, 'absent'],
    [{ kind: 'unusable' }, 'dead'],
    [{ kind: 'token', token: 'T'.repeat(43) }, 'opening'],
  ])('maps %o to %s, never with the token', (fragment, kind) => {
    expect(resetLinkStateOf(fragment)).toStrictEqual({ kind });
  });
});
