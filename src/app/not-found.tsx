import Link from 'next/link';
export default function NotFound() {
  return <main style={{ maxWidth: 560, margin: '12vh auto', padding: '0 1rem' }}><div className="card"><h2>Page not found</h2><p>There is no page at this address. It may have moved or been typed wrongly.</p>
    <p><Link className="btn" href="/">Go to Home</Link></p></div></main>;
}
