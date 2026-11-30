// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const errors = readFileSync(new URL('./errors.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

const GATE = '@media (prefers-reduced-motion: no-preference) {';

/** The text of the block that opens at `start` (its braces balanced). */
function blockAt(css: string, start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error('Unbalanced block');
}

describe('error page styles (ADR 0011)', () => {
  it('floats the art only inside the no-preference gate', () => {
    const gateStart = errors.indexOf(GATE);
    expect(gateStart).toBeGreaterThan(-1);
    const gate = blockAt(errors, gateStart);
    const outside = errors.replace(gate, '');

    expect(gate).toContain('animation: err-float');
    expect(gate).toContain('@keyframes err-float');
    expect(outside).not.toMatch(/animation|@keyframes|transition/);
  });

  it('moves the art with transform only, timed by the ambient tokens', () => {
    const gate = blockAt(errors, errors.indexOf(GATE));
    expect(gate).toContain('var(--dur-ambient) var(--ease-ambient)');
    const keyframes = blockAt(gate, gate.indexOf('@keyframes'));
    const properties = [...keyframes.matchAll(/([\w-]+):/g)].map((m) => m[1]);
    expect(new Set(properties)).toEqual(new Set(['transform']));
  });

  it('declares both ambient tokens in tokens.css, not in errors.css', () => {
    expect(tokens).toContain('--dur-ambient: 3200ms;');
    expect(tokens).toContain(
      '--ease-ambient: cubic-bezier(0.37, 0, 0.63, 1);',
    );
    expect(errors).not.toMatch(/--(dur|ease)-ambient:/);
  });
});
