'use client';
export default function Err({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const denied = /permission|cannot perform|outside your/i.test(error.message);
  return <div className="card"><h2>{denied ? 'Not permitted' : 'Something went wrong'}</h2>
    <p>{denied ? 'Your role or client scope does not allow this.' : 'The page could not be loaded. Nothing was changed.'}</p>{error.digest && <p className="muted">Reference: {error.digest}</p>}
    <button onClick={() => reset()}>Try again</button></div>;
}
