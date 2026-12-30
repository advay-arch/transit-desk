import { ActionForm } from '@/components/MasterForm';
import { invoiceFillAction } from '@/app/actions-p3';
import type { Blank } from '@/lib/bill';

/** Who may type into which group of blanks. */
export interface CanFill { line: boolean; client: boolean; company: boolean }
const WHO = { line: 'the person who prepared this invoice', client: 'someone who can edit clients', company: 'an Administrator' };

/** The empty boxes of a General Mills invoice, to fill on the spot. */
export function FillBlanks({ id, blanks, can }: { id: string; blanks: Blank[]; can: CanFill }) {
  const group = (b: Blank) => b.name.split('.')[0] as keyof CanFill;
  const mine = blanks.filter((b) => can[group(b)]); const theirs = blanks.filter((b) => !can[group(b)]);
  return (<div className="card noprint">
    <h3 style={{ marginTop: 0 }}>{blanks.some((b) => !b.optional) ? 'Fill these before the invoice can be approved' : 'Empty boxes on this bill'}</h3>
    {blanks.some((b) => b.optional) && <p>Boxes showing a dash print as “-” if you leave them empty. Fill them only if they apply.</p>}
    {mine.length > 0 && <ActionForm action={invoiceFillAction.bind(null, id)} label="Save details"><div className="grid2" style={{ width: '100%' }}>
      {mine.map((b) => <label className="f" key={b.name}>{b.label}<input name={b.name} type={b.date ? 'date' : 'text'} placeholder={b.optional ? '-' : undefined} /></label>)}</div></ActionForm>}
    {(['line', 'client', 'company'] as const).map((g) => { const x = theirs.filter((b) => group(b) === g); return x.length > 0 && <p className="note" key={g}>Ask {WHO[g]} to fill: {x.map((b) => b.optional ? `${b.label} (if it applies)` : b.label).join(', ')}.</p>; })}
  </div>);
}
