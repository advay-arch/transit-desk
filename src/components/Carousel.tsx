'use client';
import { useRef, type ReactNode } from 'react';

// User-controlled: nothing auto-advances. Without JS the track is still a scrollable row; the buttons only scroll it.
export function Carousel({ label, children }: { label: string; children: ReactNode }) {
  const track = useRef<HTMLUListElement>(null);
  const step = (dir: 1 | -1) => track.current?.scrollBy({ left: dir * Math.max(240, track.current.clientWidth * 0.8) });
  return (<div className="carousel" role="region" aria-roledescription="carousel" aria-label={label}>
    <div className="carousel-ctl"><button type="button" className="secondary" onClick={() => step(-1)} aria-label={`${label}: previous cards`}>← Previous</button><button type="button" className="secondary" onClick={() => step(1)} aria-label={`${label}: next cards`}>Next →</button><span className="muted">Scroll sideways or use the buttons. Optional summaries only.</span></div>
    <ul className="carousel-track" ref={track} tabIndex={0} aria-label={`${label} cards`}>{children}</ul>
  </div>);
}
