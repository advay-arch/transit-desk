/** Marks a compulsory field: a red asterisk after the label, or after the box when it has no visible label. */
export function Must({ children }: { children: React.ReactNode }) {
  return <span className="must">{children}<span className="req" aria-hidden="true"> *</span></span>;
}
