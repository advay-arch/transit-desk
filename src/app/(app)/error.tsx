'use client';
import { Denied } from '@/components/Denied';
import { NOT_PERMITTED } from '@/lib/errors';
export default function Err({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  if (error.digest === NOT_PERMITTED) return <Denied />;
  return <div className="card"><h2>Something went wrong</h2>
    <p>The page could not be loaded. Nothing was changed.</p>{error.digest && <p className="muted">Reference: {error.digest}</p>}
    <button onClick={() => reset()}>Try again</button></div>;
}
