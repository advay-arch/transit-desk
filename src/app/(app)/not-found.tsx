import Link from 'next/link';
export default function NotFound() {
  return <div className="card" role="alert"><h2>Not found</h2><p>This record does not exist, was deleted, or is outside what your role can see.</p>
    <p className="rowbtns"><Link className="btn sm" href="/">Go to Home</Link><Link className="btn secondary sm" href="/search">Search</Link></p></div>;
}
