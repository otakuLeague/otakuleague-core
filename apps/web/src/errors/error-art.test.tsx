import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorArt } from './error-art';

function gradientOf(svg: SVGSVGElement): { id: string; fill: string | null } {
  const gradient = svg.querySelector('linearGradient');
  const body = svg.querySelector('rect[fill^="url("]');
  return { id: gradient?.id ?? '', fill: body?.getAttribute('fill') ?? null };
}

describe('ErrorArt', () => {
  afterEach(cleanup);

  it('is decorative: a hidden slot holding an unfocusable SVG in its pose', () => {
    const { container } = render(<ErrorArt pose="lost" />);

    const slot = container.firstElementChild;
    expect(slot).not.toBeNull();
    expect(slot?.className).toBe('err-art');
    expect(slot?.getAttribute('aria-hidden')).toBe('true');
    const svg = slot?.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(svg?.getAttribute('data-pose')).toBe('lost');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 200 200');
  });

  it('gives each render its own gradient, referenced by its own body', () => {
    const { container } = render(
      <>
        <ErrorArt pose="lost" />
        <ErrorArt pose="lost" />
      </>,
    );

    const [first, second] = [...container.querySelectorAll('svg')].map(
      gradientOf,
    );
    expect(first).not.toBeUndefined();
    expect(second).not.toBeUndefined();
    expect(first?.id).not.toBe('');
    expect(first?.id).not.toBe(second?.id);
    expect(first?.fill).toBe(`url(#${first?.id})`);
    expect(second?.fill).toBe(`url(#${second?.id})`);
  });
});
