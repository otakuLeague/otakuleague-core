import type { Metadata } from 'next';
import Link from 'next/link';
import { ErrorArt } from '../src/errors/error-art';

export const metadata: Metadata = { title: 'Page not found' };

// No search form until /search exists (OTA-98): a form posting to a 404 is worse than none.
export default function NotFound() {
  return (
    <main id="main" className="err">
      <ErrorArt pose="lost" />
      <p className="err__eyebrow">404 · Page not found</p>
      <h1>This page wandered off</h1>
      <p className="err__lead">
        There’s nothing at this address. The link may be old or mistyped.
      </p>
      <div className="err__actions">
        <Link className="ol-btn ol-btn--primary" href="/">
          Go home
        </Link>
        <Link className="ol-btn ol-btn--secondary" href="/season">
          Browse this season
        </Link>
      </div>
    </main>
  );
}
