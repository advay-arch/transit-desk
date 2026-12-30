// The life of a trip as one road. Drawn in its finished state; CSS replays the drive once on load (see .road in globals.css).
const ROAD = 'M80 570 C90 490 300 510 290 430 C280 350 100 370 120 290 C140 210 390 260 390 180 C390 120 440 90 470 70';
const STOPS = [
  { name: 'Requisition', x: 80, y: 570, tx: 24, ty: 6 }, { name: 'Trip', x: 290, y: 430, tx: 24, ty: 6 }, { name: 'POD', x: 120, y: 290, tx: 24, ty: -8 },
  { name: 'Bill', x: 390, y: 180, tx: 24, ty: 10 }, { name: 'Paid', x: 470, y: 70, tx: -24, ty: -14 },
];
const SIDE_ROADS = ['M-20 130 C140 90 190 190 330 60 S520 20 600 10', 'M-20 440 C80 430 140 380 290 430 S500 370 600 390', 'M390 180 C500 240 450 330 600 300', 'M120 290 C40 260 60 190 -20 210', 'M290 430 C340 520 450 480 470 660'];

export function Road() {
  return <svg className="road" viewBox="0 0 560 640" role="img" aria-label="A trip goes from requisition to trip, POD, bill and payment">
    <g className="side">{SIDE_ROADS.map((d) => <path key={d} d={d} />)}</g>
    <path className="tar" d={ROAD} /><path className="lane" d={ROAD} />
    {STOPS.map((s, i) => <g key={s.name} className="stop" style={{ '--i': i } as React.CSSProperties}>
      <circle cx={s.x} cy={s.y} r="12" />
      <text x={s.x + s.tx} y={s.y + s.ty} textAnchor={s.tx < 0 ? 'end' : 'start'}>{s.name}</text>
    </g>)}
    <g className="truck" style={{ offsetPath: `path('${ROAD}')` }}>
      <rect x="-26" y="-11" width="33" height="22" rx="4" /><rect className="cab" x="10" y="-10" width="16" height="20" rx="6" />
    </g>
  </svg>;
}
