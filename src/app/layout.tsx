import './globals.css';
import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'Transit Desk', description: 'Private transport management (staging)', robots: { index: false, follow: false } };
export default function Root({ children }: { children: React.ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
