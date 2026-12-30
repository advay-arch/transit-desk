// One stroke icon set (24px grid, 1.7 stroke) for navigation and dashboards. Decorative: always aria-hidden.
const P = {
  check: 'M9 12l2 2 4-4M12 3a9 9 0 100 18 9 9 0 000-18z',
  clock: 'M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z',
  truck: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  money: 'M7 5h10M7 9h10M9 5c6 0 6 8 0 8H7l7 6',
  data: 'M4 6c0-4 16-4 16 0s-16 4-16 0zM4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
  shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
  flag: 'M5 21V4h11l-2 4 2 4H5',
  alert: 'M12 4l9 16H3zM12 10v4M12 17v.5',
  pause: 'M9 6v12M15 6v12M12 2a10 10 0 100 20 10 10 0 000-20z',
  doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6',
  pin: 'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 12a2 2 0 100-4 2 2 0 000 4z',
  in: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  out: 'M12 15V3M7 8l5-5 5 5M4 20h16',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l4 4',
  bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4',
  sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11',
  mute: 'M4 9v6h4l5 4V5L8 9zM16 9l5 6M21 9l-5 6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  chart: 'M4 4v16h16M8 16v-5M12 16V7M16 16v-8',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 100 4 2 2 0 000-4zM9 15a2 2 0 100 4 2 2 0 000-4z',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
} as const;
export type IconName = keyof typeof P;
export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[name]} /></svg>;
}
