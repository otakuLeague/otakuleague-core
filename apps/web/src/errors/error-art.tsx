import { useId, type ReactNode } from 'react';

/** The mascot's pose per error page (docs/design/error-pages/README.md). */
export type ErrorArtPose = 'lost';

const SPARK_PATH =
  'M0-11C1.6-3 3-1.6 11 0 3 1.6 1.6 3 0 11-1.6 3-3 1.6-11 0-3-1.6-1.6-3 0-11Z';

/** Lost: holding a map with a dashed route and a cross, a "?" above the head. */
const LOST_HELD = (
  <>
    <path className="m-prop" d="M60 134l26-4 28 4 26-4v40l-26 4-28-4-26 4z" />
    <path className="m-propline" d="M86 130v40M114 134v40" />
    <path className="m-trail" d="M70 162c10-14 22 2 32-10s16-10 26-14" />
    <path className="m-mark m-mark--x" d="M127 133l7 7m0-7l-7 7" />
  </>
);

const LOST_ABOVE = (
  <>
    <path
      className="m-mark"
      d="M146 38c0-9 7-14 14-14s14 5 14 12c0 9-12 10-12 19"
    />
    <circle className="m-markdot" cx="162" cy="66" r="3.2" />
  </>
);

/** What each pose adds to the shared body: held in front of it, and drawn above it. */
const POSES: Record<ErrorArtPose, { held: ReactNode; above: ReactNode }> = {
  lost: { held: LOST_HELD, above: LOST_ABOVE },
};

/** The parts every pose shares: shadow, feet, body, antenna and spark, face, arms. */
function MascotBody({
  gradientId,
  held,
}: {
  gradientId: string;
  held: ReactNode;
}) {
  return (
    <>
      <ellipse className="m-shadow" cx="100" cy="181" rx="48" ry="5" />
      <g transform="rotate(-5 100 176)">
        <rect className="m-foot" x="70" y="164" width="22" height="18" rx="9" />
        <rect
          className="m-foot"
          x="108"
          y="164"
          width="22"
          height="18"
          rx="9"
        />
        <rect
          x="50"
          y="62"
          width="100"
          height="110"
          rx="36"
          fill={`url(#${gradientId})`}
        />
        <path className="m-stem" d="M100 62C99 50 92 43 82 43" />
        <path
          className="m-spark"
          transform="translate(77 43) scale(.8)"
          d={SPARK_PATH}
        />
        <ellipse className="m-eye" cx="81" cy="101" rx="6.5" ry="9.5" />
        <ellipse className="m-eye" cx="113" cy="101" rx="6.5" ry="9.5" />
        <ellipse className="m-cheek" cx="68" cy="118" rx="7" ry="4" />
        <ellipse className="m-cheek" cx="128" cy="118" rx="7" ry="4" />
        <path className="m-line" d="M91 124q6-3 12 0" />
        <path className="m-limb" d="M53 116q-8 16 12 24" />
        <path className="m-limb m-limb--b" d="M147 116q8 16-12 24" />
        {held}
      </g>
    </>
  );
}

/**
 * The error pages' decorative mascot in its 200 × 200 slot (160 under 768 px, errors.css).
 * Imports only React (no 'use client', no CSS), so client error boundaries can use it too.
 */
export function ErrorArt({ pose }: { pose: ErrorArtPose }) {
  // Unique per render: two mascots on one page must not share a gradient.
  const gradientId = `ol-mascot-${useId()}`;
  const { held, above } = POSES[pose];
  return (
    <div className="err-art" aria-hidden="true">
      <svg viewBox="0 0 200 200" focusable="false" data-pose={pose}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" className="m-ga" />
            <stop offset="1" className="m-gb" />
          </linearGradient>
        </defs>
        <MascotBody gradientId={gradientId} held={held} />
        {above}
      </svg>
    </div>
  );
}
