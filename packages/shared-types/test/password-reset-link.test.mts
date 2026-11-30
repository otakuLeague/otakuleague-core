import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EMAIL_VERIFICATION_LINK,
  PASSWORD_RESET_LINK,
  redactText,
} from '@otakuleague/shared-types';

void describe('PASSWORD_RESET_LINK (ADR 0021)', () => {
  void it('pins the path the dev mail links to, the parameter it writes and the fragment', () => {
    assert.deepEqual(PASSWORD_RESET_LINK, {
      path: '/auth/reset',
      tokenParam: 'token',
      tokenIn: 'fragment',
    });
  });

  void it('never shares the verify path, so neither handler is handed the other token', () => {
    assert.notEqual(PASSWORD_RESET_LINK.path, EMAIL_VERIFICATION_LINK.path);
  });

  void it('names a parameter the redaction masks in any text', () => {
    const token = 'A'.repeat(43);
    const { path, tokenParam } = PASSWORD_RESET_LINK;
    const redacted = redactText(`GET ${path}#${tokenParam}=${token}`);

    assert.equal(redacted.includes(token), false);
  });
});
