import { act, cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResetLinkState } from '../../../src/auth/reset-link-state';
import type { ResetTokenFingerprint } from '../../../src/auth/reset-token-fingerprint-format';
import { ResetLinkView } from './reset-link-view';

afterEach(cleanup);

/** ADR 0021 Addendum 1j, J3, copied here on purpose: a copy change must change this table too. */
const SCREENS: readonly {
  readonly state: ResetLinkState;
  readonly tone: 'ok' | 'wait';
  readonly heading: string;
  readonly sentence: string;
}[] = [
  {
    state: { kind: 'opening' },
    tone: 'wait',
    heading: 'Opening your link',
    sentence:
      'This takes a moment. If nothing changes after a few seconds, open the link from your email again.',
  },
  {
    state: { kind: 'absent' },
    tone: 'wait',
    heading: 'Reset your password',
    sentence:
      'Open the link from your email. For your safety the link is removed from the address bar, so this page cannot be reloaded.',
  },
  {
    state: { kind: 'dead' },
    tone: 'wait',
    heading: "This link doesn't work anymore",
    sentence:
      'It has expired, was already used or is incomplete. Use the link in our newest email.',
  },
  {
    state: {
      kind: 'ready',
      fingerprint: 'b1b93932' as ResetTokenFingerprint,
    },
    tone: 'ok',
    heading: 'Link opened',
    sentence: 'Your reset link is open in this browser.',
  },
  {
    state: { kind: 'unavailable' },
    tone: 'wait',
    heading: "We couldn't open your link",
    sentence:
      'Your link was not used up. Wait a minute, then open the link from your email again.',
  },
  {
    state: { kind: 'failed' },
    tone: 'wait',
    heading: "We couldn't open your link",
    sentence:
      'Check your connection, then open the link from your email again.',
  },
  {
    state: { kind: 'throttled' },
    tone: 'wait',
    heading: 'Too many requests',
    sentence:
      'Too many requests from your network. Wait a minute, then open the link from your email again.',
  },
  {
    state: { kind: 'off_on_preview' },
    tone: 'wait',
    heading: 'Password reset is off on preview deployments',
    sentence: 'Use the live site to reset your password.',
  },
  {
    state: { kind: 'rate_limited', retryAfterSeconds: 540 },
    tone: 'wait',
    heading: 'Too many requests',
    sentence:
      'Too many reset attempts from your network. Nothing was used up. Open the link from your email again in 9 minutes.',
  },
];

const NOSCRIPT_LINE =
  'JavaScript is off, so nothing will change. Turn it on, then reload this page: your link is still in the address bar.';

describe('ResetLinkView', () => {
  it('has one row per state kind', () => {
    const kinds: Record<ResetLinkState['kind'], true> = {
      opening: true,
      absent: true,
      dead: true,
      ready: true,
      unavailable: true,
      failed: true,
      throttled: true,
      off_on_preview: true,
      rate_limited: true,
    };
    expect(SCREENS.map(({ state }) => state.kind).sort()).toEqual(
      Object.keys(kinds).sort(),
    );
  });

  it.each(SCREENS)(
    '$state.kind: one h1, its sentence, a $tone badge and one link back to sign in',
    ({ state, tone, heading, sentence }) => {
      const { container } = render(<ResetLinkView state={state} />);

      const headings = screen.getAllByRole('heading', { level: 1 });
      expect(headings).toHaveLength(1);
      expect(headings[0]?.textContent).toBe(heading);
      expect(container.querySelectorAll('h1')).toHaveLength(1);
      const sentences = container.querySelectorAll('p.au-sub');
      expect(sentences).toHaveLength(1);
      expect(sentences[0]?.textContent).toBe(sentence);
      expect(
        container.querySelector('.au-badge')?.getAttribute('data-tone'),
      ).toBe(tone);
      const links = container.querySelectorAll('a');
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute('href')).toBe('/auth');
      expect(links[0]?.textContent).toBe('Back to sign in');
      expect(container.querySelector('[role], [aria-live], form')).toBeNull();
    },
  );

  it('holds the no-JavaScript line in the opening screen only', () => {
    for (const { state } of SCREENS) {
      const html = renderToString(<ResetLinkView state={state} />);
      if (state.kind === 'opening') {
        expect(html).toContain(
          `<noscript><p class="au-hint">${NOSCRIPT_LINE}</p></noscript>`,
        );
      } else {
        expect(html).not.toContain('<noscript');
        expect(html).not.toContain('JavaScript is off');
      }
    }
  });

  it('tells the member to reload only in the no-JavaScript line', () => {
    const RELOAD = /\breload\b/i;
    expect(NOSCRIPT_LINE).toMatch(RELOAD);
    for (const { state } of SCREENS) {
      const html = renderToString(<ResetLinkView state={state} />);
      const visible = html.replace(/<noscript>[\s\S]*<\/noscript>/, '');
      expect(visible).not.toMatch(RELOAD);
    }
    expect(
      SCREENS.find(({ state }) => state.kind === 'opening')?.sentence,
    ).toContain('open the link from your email again');
  });

  it.each<[number | null, string]>([
    [540, 'in 9 minutes'],
    [1, 'in 1 minute'],
    [null, 'in a few minutes'],
  ])(
    'rate_limited for Retry-After %s says "%s" and never that the link is dead',
    (retryAfterSeconds, wait) => {
      const html = renderToString(
        <ResetLinkView state={{ kind: 'rate_limited', retryAfterSeconds }} />,
      );

      expect(html).toContain(`Open the link from your email again ${wait}.`);
      expect(html).not.toMatch(/doesn(&#x27;|')t work anymore|\breload\b/i);
      expect(html).not.toContain(
        'Wait a minute, then open the link from your email again.',
      );
    },
  );

  it('remounts on a new state and focuses the new h1', async () => {
    let view: ReturnType<typeof render> | undefined;
    await act(() => {
      view = render(<ResetLinkView state={{ kind: 'opening' }} />);
      return Promise.resolve();
    });
    const opening = screen.getByRole('heading', { level: 1 });
    expect(document.activeElement).toBe(opening);

    await act(() => {
      view?.rerender(<ResetLinkView state={{ kind: 'dead' }} />);
      return Promise.resolve();
    });
    const dead = screen.getByRole('heading', { level: 1 });
    expect(dead.textContent).toBe("This link doesn't work anymore");
    expect(dead).not.toBe(opening);
    expect(document.activeElement).toBe(dead);
  });
});
