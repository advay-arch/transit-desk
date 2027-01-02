// Phase 3: multi-LR client invoices, approval, rejection, submission and due date. Sample, synthetic GST policy comes from settings.
import { monthlyIncentive } from './incentive';
import type { Db } from './db';
import { type Actor, clientInScope, requireAbility, can, isSelf, isAdmin } from './access';
import { conflict, forbidden, invalid, notFound } from './errors';
import { audit } from './audit';
import { inWindow } from './retention';
import { isValidDate, istDate, fyOf } from './time';
import { effectiveSettings, saveSettings } from './workflow';
import { updateRecord } from './masters/service';
import { ev, events, addDays } from './delivery';
import { nextSeq, type Row } from './trips';
import { clientScope, tripScope } from './scope';
import { pctToBp, taxOn } from './tax';
import { formatInr, rupeesToPaise } from './money';
import { advanceBlocker, podTypeBlocker } from './clearance';
import { postLedger } from './ledger';
import { BILL_FORMATS, GMI_EDIT, billEdits, billTotals, gmiBlanks, freightFor, validQty, type BillLine, type GmiLine } from './bill';

/** Same GST state (first two digits) means SGST + CGST; unknown is treated as same state. */
export const intraState = (ours: string | null | undefined, theirs: string | null | undefined) => !ours || !theirs || ours.slice(0, 2) === theirs.slice(0, 2);

/** A price typed for the whole trip, or a per-trip contract, is not a rate per tonne even when it divides evenly. `part` is set when only part of the load was delivered. */
async function withPriceKind(db: Db, t: Row): Promise<Row> {
  const perTrip = (await db.query(`select 1 from rate_lines where id=$1 and billing_basis='per_trip'`, [t.rate_line_id])).rowCount;
  const part = (await db.query(`select delivered_tonnes::text tonnes, partial_bill_paise::text paise from deliveries where trip_id=$1 and outcome='partial'`, [t.id])).rows[0] ?? null;
  return { ...t, lump_sum: t.manual_revenue_paise !== null || !!perTrip, part };
}
const savedFreight = (t: Row) => big(t.quote?.components?.base ?? t.quote?.components?.revenue);
/** Freight to bill: the whole saved freight, or for a partial delivery the delivered tonnes at the saved rate. One fixed price has no rate, so there Finance's figure is billed. */
function billFreight(t: Row, delivered?: string) {
  const f = freightFor(savedFreight(t), String(t.tonnes), delivered ?? t.part?.tonnes ?? String(t.tonnes), t.lump_sum);
  return f.rate === null && t.part ? { ...f, freight: big(t.part.paise) } : f;
}

/** What one LR bills. A freight bill pays the saved per-tonne rate on the delivered quantity; charges stay as saved. */
function lrBase(t: Row, format: string, delivered?: string): bigint {
  return big(t.quote?.components?.revenue) - savedFreight(t) + billFreight(t, format === 'jsw_cement' ? delivered : undefined).freight;
}

/** For a partial delivery of a trip with one fixed price: the full freight and the figure Finance entered, if any. Null when no figure is needed. */
export async function partialBill(db: Db, trip: Row): Promise<{ full: bigint; entered: bigint | null } | null> {
  const t = await withPriceKind(db, trip);
  if (!t.part?.tonnes || billFreight(t).rate !== null) return null;
  return { full: savedFreight(t), entered: t.part.paise === null ? null : big(t.part.paise) };
}
/** Finance enters the freight to bill when a fixed-price trip was delivered only in part. */
export async function setPartialBill(db: Db, actor: Actor, tripId: string, amount: string, note: string): Promise<void> {
  requireAbility(actor, 'fixed.amount');
  const t = (await db.query('select * from trips where id=$1 for update', [tripId])).rows[0];
  if (!t || !clientInScope(actor, t.client_id)) throw notFound('LR not found');
  const need = await partialBill(db, t);
  if (!need) throw conflict('No amount is needed: this is not a partial delivery of a fixed-price trip');
  if ((await db.query('select 1 from invoice_lrs where trip_id=$1 and active', [tripId])).rowCount) throw conflict('This LR is on an active invoice; reject it first, or correct an approved one with a note');
  const p = rupeesToPaise(amount); const e: Record<string, string> = {};
  if (p === null || p <= 0n || p > need.full) e.amount = `Enter rupees above zero, up to the full freight of ${formatInr(need.full)}`;
  if (!note.trim()) e.note = 'Say how this was worked out';
  if (Object.keys(e).length) throw invalid(e);
  await db.query('update deliveries set partial_bill_paise=$2, partial_bill_by=$3, partial_bill_note=$4, updated_at=now() where trip_id=$1', [tripId, p, actor.employeeId, note.trim()]);
  await ev(db, actor, 'trip', tripId, 'partial_bill_set', { reason: note.trim(), detail: { amount: p!.toString(), full: need.full.toString() } });
}

/** The bill columns as they are first filled from the trip; the preparer can correct them until approval. */
async function billLine(db: Db, t: Row): Promise<BillLine> {
  const x = (await db.query(`select v.number vehicle_no, p.name destination, p.city_code, r.business_sub_type from trips t join vehicles v on v.id=t.vehicle_id join places p on p.id=t.destination_place_id left join rate_lines r on r.id=t.rate_line_id where t.id=$1`, [t.id])).rows[0];
  const loaded = String(t.tonnes);
  const f = billFreight(t);
  const sub = String(x.business_sub_type ?? '');
  return {
    consignor_invoice_no: t.extra?.goods_invoice_number ?? '', consignor_invoice_date: t.extra?.goods_invoice_date ?? '', sales_document: '', shipment_no: t.extra?.shipment_ref ?? '',
    vehicle_no: x.vehicle_no, consignee: t.consignee, city_code: x.city_code ?? '', destination: x.destination, product: /bag/i.test(sub) ? 'BAG' : /bulk/i.test(sub) ? 'BULK' : sub.toUpperCase(),
    loaded, delivered: t.part?.tonnes ?? loaded, rate_paise: f.rate === null ? null : f.rate.toString(), freight_paise: f.freight.toString(),
  };
}

/** General Mills columns, filled from the trip, its delivery and its saved price. */
async function gmiLine(db: Db, t: Row): Promise<GmiLine> {
  const x = (await db.query(`select v.number vehicle_no, o.name origin, p.name destination, d.delivery_date from trips t join vehicles v on v.id=t.vehicle_id join places o on o.id=t.origin_place_id join places p on p.id=t.destination_place_id left join deliveries d on d.trip_id=t.id where t.id=$1`, [t.id])).rows[0];
  const goods = (t.goods ?? []) as Row[];
  const charges = t.quote?.components?.charges ?? {};
  const packages = goods.reduce((s, g) => s + (Number(g.packages) || 0), 0);
  return {
    lr_date: t.trip_date, from: x.origin, to: x.destination, vehicle_no: x.vehicle_no, goods: goods.map((g) => g.description).filter(Boolean).join(', '),
    party_invoice_no: t.extra?.goods_invoice_number ?? '', arriving_date: x.delivery_date ?? '', unloading_date: x.delivery_date ?? '', eway_bill: t.extra?.eway_bill ?? '', packages: packages ? String(packages) : '', weight: String(Number(t.part?.tonnes ?? t.tonnes)),
    rate_paise: String(billFreight(t).freight), unloading_paise: String(big(charges.unloading)), detention_paise: String(big(charges.detention)),
  };
}
const lineFor = async (db: Db, format: string, t: Row) => format === 'jsw_cement' ? billLine(db, t) : format === 'gmi' ? gmiLine(db, t) : {};

export const MAX_LRS = 100; // the operating manual's limit until the owner changes it
export const INVOICE_LABEL: Record<string, string> = { pending_approval: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected' };
export const CHANNELS: [string, string][] = [['email', 'E-mail'], ['courier', 'Courier'], ['portal', 'Client portal'], ['hand', 'By hand']];

export { pctToBp, taxOn };

const big = (v: unknown) => BigInt((v as string | number | bigint | null) ?? 0);

/** Why a LR cannot be billed right now (empty = billable). Same checks at create and again at approval. */
export async function lrBlockers(db: Db, t: Row): Promise<string[]> {
  const out: string[] = [];
  if (t.status !== 'issued' && !(t.status === 'trip_submitted' && t.lr_no)) out.push('LR is not issued');
  const adv = await advanceBlocker(db, t); if (adv) out.push(adv);
  const rev = t.quote?.components?.revenue;
  if (rev === undefined || rev === null || !t.quote?.ok || big(rev) <= 0n) out.push('No supported price is saved on this LR');
  const pod = (await db.query('select status, mode, soft_copy, physical_received_date, due_date, eligible_month from pod_records where trip_id=$1', [t.id])).rows[0];
  if (!pod) out.push('POD has not been recorded'); else if (pod.status !== 'accepted') out.push(`POD is ${pod.status}, not accepted`);
  else { const typed = podTypeBlocker(pod, (await db.query('select pod_mode from clients where id=$1', [t.client_id])).rows[0]?.pod_mode ?? null); if (typed) out.push(typed); }
  const d = (await db.query('select outcome, exception_kind, exception_cleared_by, delivered_tonnes from deliveries where trip_id=$1', [t.id])).rows[0];
  if (d?.outcome === 'failed') out.push('Delivery failed');
  else if (d && (d.outcome !== 'delivered' || d.exception_kind) && !d.exception_cleared_by) out.push('Delivery exception is not cleared');
  if (d?.outcome === 'partial') {
    if (d.delivered_tonnes === null) out.push('Partial delivery: the delivered tonnes are not recorded. Request a delivery correction to add them');
    else if ((await partialBill(db, t))?.entered === null) out.push('Partial delivery of a fixed-price trip: Finance has not entered the freight to bill');
  }
  return out;
}
async function pendingAdjustments(db: Db, tripId: string) {
  return (await db.query(`select id, client_amount_paise from adjustments where trip_id=$1 and status='approved' and client_effect='charge' and invoice_id is null for update`, [tripId])).rows;
}

export async function eligibleLrs(db: Db, actor: Actor, clientId?: string) {
  requireAbility(actor, 'invoice.view');
  const p: unknown[] = []; const w = tripScope(actor, p); w.push(`t.status='issued'`, `pod.status='accepted'`, `not exists (select 1 from invoice_lrs il where il.trip_id=t.id and il.active)`);
  if (clientId) { p.push(clientId); w.push(`t.client_id = $${p.length}`); }
  const rows = (await db.query(`select t.*, c.name client_name, coalesce(t.billing_gstin, c.gstin) bill_gstin, pod.accepted_date, pod.eligible_month,
      coalesce((select sum(client_amount_paise) from adjustments a where a.trip_id=t.id and a.status='approved' and a.client_effect='charge' and a.invoice_id is null),0)::text adj
    from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id join pod_records pod on pod.trip_id=t.id where ${w.join(' and ')} order by t.lr_no`, p)).rows;
  const out = [];
  for (const t of rows) { const b = await lrBlockers(db, t); if (!b.length) out.push({ id: t.id, lr_no: t.lr_no, hard_lr_ref: t.hard_lr_ref, client_id: t.client_id, client_name: t.client_name, billing_gstin: t.bill_gstin, trip_date: t.trip_date, base: String(lrBase(await withPriceKind(db, t), 'standard')), adjustments: t.adj, accepted_date: t.accepted_date }); }
  return out;
}

export interface InvoiceInput { client_id?: string; invoice_date?: string; trip_ids?: string[]; format?: string }
export async function createInvoice(db: Db, actor: Actor, input: InvoiceInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'invoice.create');
  const e: Record<string, string> = {};
  const ids = [...new Set(input.trip_ids ?? [])];
  if (!input.client_id) e.client_id = 'Choose the client';
  if (!ids.length) e.trip_ids = 'Select at least one LR';
  if (ids.length > MAX_LRS) e.trip_ids = `An invoice can carry at most ${MAX_LRS} LRs (${ids.length} selected)`;
  const today = istDate(now);
  if (!input.invoice_date || !isValidDate(input.invoice_date)) e.invoice_date = 'Enter the invoice date'; else if (input.invoice_date > today) e.invoice_date = 'Invoice date cannot be in the future';
  if (Object.keys(e).length) throw invalid(e);
  if (!clientInScope(actor, input.client_id!)) throw forbidden('This client is outside your assigned scope');
  const client = (await db.query('select * from clients where id=$1', [input.client_id])).rows[0];
  if (!client) throw notFound('Client not found');
  // P3-08: the client's Finance-approved treatment, else the default (18%); the basis is stored with the invoice
  const gstSource = client.gst_pct !== null ? 'client' : 'default';
  const gst: string | null = client.gst_pct !== null ? String(client.gst_pct) : (await effectiveSettings(db, now)).pod_invoicing.default_client_gst_pct;
  if (gst === null) throw conflict('The GST percentage for client invoices is not set. An Administrator fills it in under Settings, Billing, \u201cDefault client invoice GST\u201d; then try again.');
  // lock every LR in a fixed order so simultaneous invoices serialise instead of interleaving
  const trips = (await db.query('select * from trips where id = any($1) order by id for update', [ids])).rows;
  if (trips.length !== ids.length) throw notFound('One or more LRs were not found');
  const format: string = input.format || client.bill_format || 'gmi'; // the client's layout (General Mills when none is chosen) unless the preparer picks another
  if (!BILL_FORMATS.some((f) => f.value === format)) throw invalid({ format: 'Choose an invoice format from the list' });
  const letterhead = (await effectiveSettings(db, now)).letterhead;
  const lines: { t: Row; adj: Row[]; base: bigint; adjTotal: bigint }[] = [];
  const problems: string[] = [];
  const gstins = new Set(trips.map((t) => t.billing_gstin ?? client.gstin ?? ''));
  if (gstins.size > 1) throw invalid({ trip_ids: `One invoice carries one billing GSTIN; the selected LRs use ${[...gstins].map((g) => g || '(none)').join(', ')}` });
  const billGstin = [...gstins][0] || null;
  for (const row of trips) {
    const t = await withPriceKind(db, row);
    if (t.client_id !== input.client_id) { problems.push(`${t.lr_no ?? t.hard_lr_ref}: belongs to a different client; one invoice carries one client`); continue; }
    const b = await lrBlockers(db, t);
    if (b.length) { problems.push(`${t.lr_no}: ${b.join('; ')}`); continue; }
    const adj = await pendingAdjustments(db, t.id);
    lines.push({ t, adj, base: lrBase(t, format), adjTotal: adj.reduce((s: bigint, a: Row) => s + big(a.client_amount_paise), 0n) });
  }
  if (problems.length) throw invalid({ trip_ids: problems.join(' | ') });
  const base = lines.reduce((s, l) => s + l.base + l.adjTotal, 0n);
  const { tax, gross } = billTotals(base, gst, format, intraState(letterhead.gstin, billGstin));
  // The final number comes from the Billing Settings series at approval, so rejected drafts never leave a gap. Until then the invoice carries a draft number.
  const no = `DRAFT-${String(await nextSeq(db, actor.orgId, 'invoice_draft', 1)).padStart(6, '0')}`;
  await db.query('savepoint inv');
  let inv: Row;
  try {
    inv = (await db.query(`insert into invoices (org_id, invoice_no, client_id, invoice_date, prepared_on, billing_name, billing_gstin, base_paise, tax_pct, tax_paise, gross_paise, credit_days, credit_start, created_by, gst_source, bill_format)
      values ($1,$2,$3,$4,$14,$5,$6,$7,$8,$9,$10,$11,$12,$13,$15,$16) returning *`, [actor.orgId, no, client.id, input.invoice_date, client.name, billGstin, base, gst, tax, gross, client.credit_days, client.credit_start, actor.employeeId, today, gstSource, format])).rows[0];
  } catch (err: any) {
    await db.query('rollback to savepoint inv');
    throw err;
  }
  for (const l of lines) {
    await db.query('savepoint lr');
    const bill = await lineFor(db, format, l.t) as Row | null;
    // sent again after a rejection: the descriptive columns already typed are kept; quantities and money are worked out afresh
    const was = (await db.query(`select il.bill from invoice_lrs il join invoices i on i.id=il.invoice_id where il.trip_id=$1 and i.status='rejected' and i.bill_format=$2 order by i.created_at desc limit 1`, [l.t.id, format])).rows[0]?.bill;
    if (bill && was) for (const k of format === 'gmi' ? GMI_EDIT.map(([x]) => x as string) : ['consignor_invoice_no', 'consignor_invoice_date', 'sales_document', 'shipment_no', 'city_code', 'product']) if (was[k]) bill[k] = was[k];
    try { await db.query(`insert into invoice_lrs (org_id, invoice_id, trip_id, base_paise, adjustments_paise, bill) values ($1,$2,$3,$4,$5,$6)`, [actor.orgId, inv.id, l.t.id, l.base, l.adjTotal, JSON.stringify(bill)]); }
    catch (err: any) {
      await db.query('rollback to savepoint lr');
      if (err.code === '23505') { const o = (await db.query(`select i.invoice_no from invoice_lrs il join invoices i on i.id=il.invoice_id where il.trip_id=$1 and il.active`, [l.t.id])).rows[0]; throw conflict(`${l.t.lr_no} is already reserved by invoice ${o?.invoice_no ?? 'another invoice'}`); }
      throw err;
    }
    for (const a of l.adj) await db.query('update adjustments set invoice_id=$2 where id=$1', [a.id, inv.id]);
  }
  await ev(db, actor, 'invoice', inv.id, 'created', { detail: { lrs: lines.length, base: base.toString(), taxPct: gst, gstSource, billingGstin: billGstin, tax: tax.toString() }, effectiveDate: input.invoice_date });
  return inv;
}

/** A month's incentive as its own invoice: same GST treatment, numbering, approval and ledger posting as a freight invoice, with no LRs. */
export async function createIncentiveInvoice(db: Db, actor: Actor, clientId: string, month: string, now = new Date()): Promise<Row> {
  requireAbility(actor, 'invoice.create');
  if (!clientInScope(actor, clientId)) throw forbidden('This client is outside your assigned scope');
  const today = istDate(now);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month >= today.slice(0, 7)) throw conflict('An incentive can be invoiced only after its month has ended');
  const client = (await db.query('select * from clients where id=$1 for update', [clientId])).rows[0]; // the lock serialises two people pressing the button
  if (!client) throw notFound('Client not found');
  if ((await db.query(`select 1 from invoices where client_id=$1 and incentive_month=$2 and status <> 'rejected'`, [clientId, month])).rowCount) throw conflict(`The ${month} incentive is already invoiced`);
  const got = (await monthlyIncentive(db, clientId, client, 1, month))[0];
  if (!got || got.amount <= 0n) throw conflict(`No incentive is due for ${month}`);
  const gstSource = client.gst_pct !== null ? 'client' : 'default';
  const gst: string | null = client.gst_pct !== null ? String(client.gst_pct) : (await effectiveSettings(db, now)).pod_invoicing.default_client_gst_pct;
  if (gst === null) throw conflict('The GST percentage for client invoices is not set. An Administrator fills it in under Settings, Billing, \u201cDefault client invoice GST\u201d; then try again.');
  const { tax, gross } = billTotals(got.amount, gst, 'standard', true);
  const no = `DRAFT-${String(await nextSeq(db, actor.orgId, 'invoice_draft', 1)).padStart(6, '0')}`;
  const detail = { basis: client.incentive_basis, amount_paise: String(client.incentive_amount_paise), min_tonnes: client.incentive_min_tonnes, tonnes: got.tonnes, trips: got.trips };
  const inv = (await db.query(`insert into invoices (org_id, invoice_no, client_id, invoice_date, prepared_on, billing_name, billing_gstin, base_paise, tax_pct, tax_paise, gross_paise, credit_days, credit_start, created_by, gst_source, bill_format, incentive_month, incentive)
    values ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'standard',$15,$16) returning *`, [actor.orgId, no, client.id, today, client.name, client.gstin, got.amount, gst, tax, gross, client.credit_days, client.credit_start, actor.employeeId, gstSource, month, JSON.stringify(detail)])).rows[0];
  await ev(db, actor, 'invoice', inv.id, 'created', { detail: { incentive: month, base: got.amount.toString(), taxPct: gst }, effectiveDate: today });
  return inv;
}

async function loadInvoice(db: Db, actor: Actor, id: string, lock = false): Promise<Row> {
  const i = (await db.query(`select * from invoices where id=$1${lock ? ' for update' : ''}`, [id])).rows[0];
  if (!i || !clientInScope(actor, i.client_id)) throw notFound('Invoice not found');
  return i;
}

/** Saves what was typed into the blank boxes on a General Mills invoice, each to where it belongs; each save checks its own permission. */
export async function fillGmiBlanks(db: Db, actor: Actor, id: string, fields: Record<string, string>, now = new Date()): Promise<void> {
  const inv = await loadInvoice(db, actor, id, true);
  if (inv.status !== 'pending_approval' || inv.bill_format !== 'gmi') throw conflict('Details can be filled only on a General Mills invoice awaiting approval');
  const typed = (prefix: string) => Object.entries(fields).filter(([k, v]) => k.startsWith(prefix) && v.trim()).map(([k, v]) => [k.slice(prefix.length), v.trim()] as [string, string]);
  const lines = billEdits(typed('line.'));
  if (Object.keys(lines).length) await updateBill(db, actor, id, lines, now);
  const client = Object.fromEntries(typed('client.').filter(([k]) => ['address', 'gstin', 'site_code'].includes(k)));
  if (client.gstin) client.gstin = client.gstin.toUpperCase();
  if (Object.keys(client).length) await updateRecord(db, actor, 'client', inv.client_id, client);
  if (client.gstin && !inv.billing_gstin) { // the client's GSTIN decides CGST+SGST or IGST
    const { tax, gross } = billTotals(big(inv.base_paise), String(inv.tax_pct), 'gmi', intraState((await effectiveSettings(db, now)).letterhead.gstin, client.gstin));
    await db.query('update invoices set billing_gstin=$2, tax_paise=$3, gross_paise=$4, version=version+1, updated_at=now() where id=$1', [id, client.gstin, tax, gross]);
  }
  const company = Object.fromEntries(typed('company.'));
  if (Object.keys(company).length) await saveSettings(db, actor, 'letterhead', { ...(await effectiveSettings(db, now)).letterhead, ...company });
}

/** Approve: independent of the maker, every row rechecked now, financial snapshot frozen. Any failure leaves the invoice pending and writes nothing. */
export async function approveInvoice(db: Db, actor: Actor, id: string, now = new Date()): Promise<Row> {
  requireAbility(actor, 'invoice.approve');
  const inv = await loadInvoice(db, actor, id, true);
  if (inv.status !== 'pending_approval') throw conflict(`This invoice is already ${INVOICE_LABEL[inv.status].toLowerCase()}`);
  if (isSelf(actor, inv.created_by)) throw forbidden('A different person must approve an invoice you prepared');
  const rows = (await db.query('select il.*, t.lr_no from invoice_lrs il join trips t on t.id=il.trip_id where il.invoice_id=$1 and il.active order by il.created_at, il.id', [id])).rows;
  if (!rows.length && !inv.incentive_month) throw conflict('This invoice has no active LRs');
  if (inv.gst_source !== 'client' && (await effectiveSettings(db, now)).pod_invoicing.default_client_gst_pct === null) throw conflict('The GST percentage for client invoices is not set. Fill it in under Settings, Billing, then approve again.');
  const snap: Row[] = []; let base = 0n; const problems: string[] = [];
  const clientRow = (await db.query('select name, gstin, address, vendor_code, site_code, bill_prefix, bill_start from clients where id=$1', [inv.client_id])).rows[0];
  const settings = await effectiveSettings(db, now);
  const freightBill = inv.bill_format !== 'standard'; // a client's own layout: our details are printed on it and frozen with it
  if (inv.bill_format === 'gmi') { // nothing on the client's sheet may print empty
    const blanks = gmiBlanks(settings.letterhead, { ...clientRow, gstin: inv.billing_gstin }, rows.map((r: Row) => ({ id: r.id, lr_no: r.lr_no, bill: r.bill }))).filter((x) => !x.optional);
    if (blanks.length) throw conflict(`Fill these on the invoice before approving: ${blanks.map((x) => x.label).join(', ')}.`);
  }
  if (freightBill && !settings.letterhead.company_name) throw conflict('Company details are not set. An Administrator fills them in Settings, under Billing, before this bill can be approved.');
  for (const r of rows) {
    const t = await withPriceKind(db, (await db.query('select * from trips where id=$1 for update', [r.trip_id])).rows[0]);
    if ((t.billing_gstin ?? clientRow.gstin ?? null) !== inv.billing_gstin) problems.push(`${t.lr_no}: billing GSTIN changed since the invoice was prepared`);
    const b = await lrBlockers(db, t); if (b.length) problems.push(`${t.lr_no}: ${b.join('; ')}`);
    if (lrBase(t, inv.bill_format, r.bill?.delivered) !== big(r.base_paise)) problems.push(`${t.lr_no}: saved price changed since the invoice was prepared`);
    const adj = (await db.query(`select id, category, client_amount_paise from adjustments where invoice_id=$1 and trip_id=$2 and status='approved' and client_effect='charge'`, [id, r.trip_id])).rows;
    const adjTotal = adj.reduce((s: bigint, a: Row) => s + big(a.client_amount_paise), 0n);
    if (adjTotal !== big(r.adjustments_paise)) problems.push(`${t.lr_no}: an included adjustment is no longer approved`);
    base += big(r.base_paise) + big(r.adjustments_paise);
    snap.push({ trip_id: t.id, lr_no: t.lr_no, hard_lr_ref: t.hard_lr_ref, trip_date: t.trip_date, base: String(r.base_paise), adjustments: adj.map((a) => ({ id: a.id, category: a.category, amount: String(a.client_amount_paise) })), adjustments_total: String(r.adjustments_paise), quote_hash: t.quote?.hash ?? null, bill: r.bill });
  }
  if (inv.incentive_month) { // deliveries or the rule may have changed since it was prepared
    const rule = (await db.query('select incentive_basis, incentive_amount_paise, incentive_min_tonnes from clients where id=$1', [inv.client_id])).rows[0];
    base = (await monthlyIncentive(db, inv.client_id, rule, 1, inv.incentive_month))[0]?.amount ?? 0n;
  }
  if (problems.length) throw invalid({ approval: problems.join(' | ') });
  if (base !== big(inv.base_paise)) throw conflict(inv.incentive_month ? 'The incentive has changed since this invoice was prepared. Reject it and raise it again.' : 'The invoice total no longer matches its LRs');
  const fy = await seriesFy(db, actor.orgId, inv.invoice_date); const bs = settings.billing;
  const own = String(clientRow.bill_prefix ?? '').trim().toUpperCase(); // a client with its own series: PREFIX/0001/26-27
  if (!own && bs.invoice_prefix === null) throw conflict('Invoice numbering is not configured. Set the prefix and starting number in Billing Settings before approving.');
  const no = own
    ? `${own}/${String(await nextSeq(db, actor.orgId, `invoice:${own}:${fy}`, clientRow.bill_start ?? 1)).padStart(4, '0')}/${fy.slice(2)}`
    : `${bs.invoice_prefix}/${fy}/${String(await nextSeq(db, actor.orgId, `invoice:${fy}`, bs.invoice_start ?? 1)).padStart(4, '0')}`;
  const r = (await db.query(`update invoices set status='approved', invoice_no=$4, fy=$5, numbered_at=now(), approved_by=$2, approved_at=now(), snapshot=$3, version=version+1, updated_at=now() where id=$1 returning *`,
    [id, actor.employeeId, JSON.stringify({ invoice_no: no, gst_source: inv.gst_source, invoice_date: inv.invoice_date, client_id: inv.client_id, billing_name: inv.billing_name, billing_gstin: inv.billing_gstin, tax_pct: inv.tax_pct, ...(inv.incentive_month ? { incentive_month: inv.incentive_month, incentive: inv.incentive } : {}), base: String(inv.base_paise), tax: String(inv.tax_paise), gross: String(inv.gross_paise), rows: snap, bill_format: inv.bill_format, ...(freightBill ? { letterhead: settings.letterhead, client: { name: clientRow.name, address: clientRow.address, gstin: inv.billing_gstin, vendor_code: clientRow.vendor_code, site_code: clientRow.site_code } } : {}) }), no, fy])).rows[0];
  await postLedger(db, actor, { party: 'client', partyId: inv.client_id, type: 'invoice', amount: big(inv.gross_paise), key: `inv:${id}`, invoiceId: id }); // posted once, when the invoice is issued
  await ev(db, actor, 'invoice', id, 'approved', { effectiveDate: istDate(now), detail: { invoice_no: no, fy } });
  return r;
}

export type BillEdit = Partial<Record<'consignor_invoice_no' | 'consignor_invoice_date' | 'sales_document' | 'shipment_no' | 'city_code' | 'product' | 'delivered' | keyof GmiLine, string>>;
/** The preparer corrects the bill columns while the invoice awaits approval; a changed delivered quantity re-prices the line and the totals. */
export async function updateBill(db: Db, actor: Actor, id: string, edits: Record<string, BillEdit>, now = new Date()): Promise<void> {
  requireAbility(actor, 'invoice.create');
  const inv = await loadInvoice(db, actor, id, true);
  if (inv.status !== 'pending_approval' || inv.bill_format === 'standard') throw conflict('Bill columns can be changed only on a client-format invoice awaiting approval');
  // an approver must not be able to change quantities and then approve their own change
  if (!isAdmin(actor) && inv.created_by !== actor.employeeId) throw forbidden('Only the person who prepared this bill can change it');
  const rows = (await db.query('select * from invoice_lrs where invoice_id=$1 and active', [id])).rows;
  if (inv.bill_format === 'gmi') { // descriptive columns only
    for (const r of rows) {
      const bill = { ...r.bill } as GmiLine;
      for (const [k] of GMI_EDIT) if (edits[r.id]?.[k] !== undefined) bill[k] = edits[r.id][k]!.trim().slice(0, 80);
      for (const k of ['arriving_date', 'unloading_date'] as const) if (bill[k] && !isValidDate(bill[k])) throw invalid({ [`${r.id}.${k}`]: 'Enter a valid date' });
      if (bill.weight && !/^\d{1,7}(\.\d{1,3})?$/.test(bill.weight)) throw invalid({ [`${r.id}.weight`]: 'Enter the weight as a number' });
      await db.query('update invoice_lrs set bill=$2 where id=$1', [r.id, JSON.stringify(bill)]);
    }
    await db.query('update invoices set version=version+1, updated_at=now() where id=$1', [id]);
    await ev(db, actor, 'invoice', id, 'bill_edited', { detail: { format: 'gmi' } });
    return;
  }
  let base = 0n;
  for (const r of rows) {
    const e = edits[r.id] ?? {};
    const t = await withPriceKind(db, (await db.query('select * from trips where id=$1', [r.trip_id])).rows[0]);
    const bill = { ...r.bill } as BillLine;
    for (const k of ['consignor_invoice_no', 'consignor_invoice_date', 'sales_document', 'shipment_no', 'city_code', 'product', 'delivered'] as const) if (e[k] !== undefined) bill[k] = e[k]!.trim().slice(0, 60);
    if (!validQty(bill.delivered, bill.loaded)) throw invalid({ [`${r.id}.delivered`]: `${t.lr_no}: delivered quantity must be from 0 to the loaded ${bill.loaded}` });
    if (bill.consignor_invoice_date && !isValidDate(bill.consignor_invoice_date)) throw invalid({ [`${r.id}.consignor_invoice_date`]: `${t.lr_no}: enter a valid invoice date` });
    const line = lrBase(t, inv.bill_format, bill.delivered);
    bill.freight_paise = billFreight(t, bill.delivered).freight.toString();
    await db.query('update invoice_lrs set bill=$2, base_paise=$3 where id=$1', [r.id, JSON.stringify(bill), line]);
    base += line + big(r.adjustments_paise);
  }
  const { tax, gross } = billTotals(base, String(inv.tax_pct), inv.bill_format, intraState((await effectiveSettings(db, now)).letterhead.gstin, inv.billing_gstin));
  await db.query('update invoices set base_paise=$2, tax_paise=$3, gross_paise=$4, version=version+1, updated_at=now() where id=$1', [id, base, tax, gross]);
  await ev(db, actor, 'invoice', id, 'bill_edited', { detail: { base: base.toString() } });
}

/** Reject, or withdraw by whoever prepared it: releases every LR and adjustment for re-selection and keeps the rows as history. Approved invoices are corrected through notes, never rejected. */
export async function rejectInvoice(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  const inv = await loadInvoice(db, actor, id, true);
  requireAbility(actor, inv.created_by === actor.employeeId ? 'invoice.create' : 'invoice.approve');
  if (inv.status !== 'pending_approval') throw conflict('Only an invoice awaiting approval can be rejected; correct an approved invoice with a note');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  await db.query(`update invoice_lrs set active=false, released_at=now(), release_reason=$2 where invoice_id=$1 and active`, [id, reason.trim()]);
  await db.query(`update adjustments set invoice_id=null where invoice_id=$1`, [id]);
  const r = (await db.query(`update invoices set status='rejected', reject_reason=$2, rejected_by=$3, version=version+1, updated_at=now() where id=$1 returning *`, [id, reason.trim(), actor.employeeId])).rows[0];
  await ev(db, actor, 'invoice', id, 'rejected', { reason: reason.trim() });
  return r;
}

export interface SubmissionInput { submitted_on?: string; channel?: string; reference?: string; reason?: string }
/** Records the ACTUAL send date (never assumed). It does not start credit days (P3-09): the due date stays pending until the client's own recording date is entered. A resend is logged. */
export async function submitInvoice(db: Db, actor: Actor, id: string, input: SubmissionInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'invoice.submit');
  const inv = await loadInvoice(db, actor, id, true);
  if (inv.status !== 'approved') throw conflict('Only an approved invoice can be sent');
  const e: Record<string, string> = {}; const today = istDate(now);
  const on = (input.submitted_on ?? '').trim();
  if (!on || !isValidDate(on)) e.submitted_on = 'Enter the actual send date'; else if (on > today) e.submitted_on = 'Send date cannot be in the future'; else if (on < inv.invoice_date) e.submitted_on = 'Send date cannot be before the invoice date';
  if (!CHANNELS.some(([k]) => k === input.channel)) e.channel = 'Choose how it was sent';
  if (input.channel !== 'hand' && !(input.reference ?? '').trim()) e.reference = 'Enter the courier, e-mail or portal reference';
  const resub = inv.submission_count > 0;
  if (resub && !(input.reason ?? '').trim()) e.reason = 'Give the reason for sending again';
  if (Object.keys(e).length) throw invalid(e);
  const r = (await db.query(`update invoices set submitted_on=case when submission_count=0 then $2 else submitted_on end, channel=$3, submission_ref=$4, submission_count=submission_count+1, version=version+1, updated_at=now() where id=$1 returning *`,
    [id, on, input.channel, (input.reference ?? '').trim() || null])).rows[0];
  await ev(db, actor, 'invoice', id, resub ? 'resent' : 'sent', { reason: input.reason?.trim() || null, effectiveDate: on, detail: { channel: input.channel, reference: input.reference ?? null } });
  return r;
}

/** The date the client recorded the invoice in its own system. Due date = this date + the saved credit days (calendar days). The first entry is Billing's; a later change is Finance's, with a reason. */
export async function recordClientDate(db: Db, actor: Actor, id: string, date: string, reason = '', now = new Date()): Promise<Row> {
  const inv = await loadInvoice(db, actor, id, true);
  requireAbility(actor, inv.client_recorded_on ? 'invoice.duedate' : 'invoice.submit');
  if (inv.status !== 'approved') throw conflict('Only an approved invoice has a client-recorded date');
  if (!inv.submitted_on) throw conflict('Record the send date first; the client cannot record an invoice that was not sent');
  if (!date || !isValidDate(date)) throw invalid({ client_recorded_on: 'Enter the date the client recorded the invoice' });
  if (date < inv.submitted_on) throw invalid({ client_recorded_on: `The client cannot record it before it was sent (${inv.submitted_on})` });
  if (date > istDate(now)) throw invalid({ client_recorded_on: 'The client-recorded date cannot be in the future' });
  if (inv.client_recorded_on && !reason.trim()) throw invalid({ reason: 'Give the reason for changing the client-recorded date' });
  const due = addDays(date, inv.credit_days);
  const r = (await db.query(`update invoices set client_recorded_on=$2, client_recorded_by=$3, due_date=$4, version=version+1, updated_at=now() where id=$1 returning *`, [id, date, actor.employeeId, due])).rows[0];
  await ev(db, actor, 'invoice', id, inv.client_recorded_on ? 'client_date_changed' : 'client_date_recorded', { reason: reason.trim() || null, effectiveDate: date, detail: { from: inv.client_recorded_on, due, creditDays: inv.credit_days } });
  return r;
}

/** Financial year label (April–March) of an IST date: 2027-02-10 -> 2026-27. */
export { fyOf };

/**
 * The financial-year series a number is issued in. The series restarts only after Finance closes the prior year (not on 1 April):
 * until then an earlier open year that already has numbers keeps issuing, and a closed year refuses new numbers.
 */
export async function seriesFy(db: Db, orgId: string, date: string): Promise<string> {
  const cur = fyOf(date);
  if ((await db.query('select 1 from fy_closures where org_id=$1 and fy=$2', [orgId, cur])).rowCount) throw conflict(`Financial year ${cur} is closed. Numbers cannot be issued for it.`);
  const old = (await db.query(`select min(fy) fy from (select fy from invoices where org_id=$1 and fy is not null union select fy from notes where org_id=$1 and fy is not null) x
    where fy < $2 and not exists (select 1 from fy_closures c where c.org_id=$1 and c.fy = x.fy)`, [orgId, cur])).rows[0].fy as string | null;
  return old ?? cur;
}
/** Finance closes a finished year: later invoices and notes start the next year's series at the configured first number. */
export async function closeFinancialYear(db: Db, actor: Actor, fy: string, note = '', now = new Date()): Promise<Row> {
  requireAbility(actor, 'fy.close');
  if (!/^\d{4}-\d{2}$/.test(fy)) throw invalid({ fy: 'Use a financial year such as 2026-27' });
  if (fyOf(istDate(now)) <= fy) throw conflict(`Financial year ${fy} has not ended yet`);
  const open = (await db.query(`select (select count(*) from invoices where org_id=$1 and status='pending_approval' and invoice_date between $2 and $3)::int i, (select count(*) from notes where org_id=$1 and status='proposed' and note_date between $2 and $3)::int n`, [actor.orgId, `${fy.slice(0, 4)}-04-01`, `${Number(fy.slice(0, 4)) + 1}-03-31`])).rows[0];
  if (open.i + open.n > 0) throw conflict(`Decide ${open.i} pending invoice(s) and ${open.n} proposed note(s) dated in ${fy} before closing it`);
  if ((await db.query('select 1 from fy_closures where org_id=$1 and fy=$2', [actor.orgId, fy])).rowCount) throw conflict(`Financial year ${fy} is already closed`);
  const r = (await db.query('insert into fy_closures (org_id, fy, closed_by, note) values ($1,$2,$3,$4) returning *', [actor.orgId, fy, actor.employeeId, note.trim() || null])).rows[0];
  await audit(db, actor, { entityType: 'financial_year', entityId: fy, action: 'close', reason: note });
  return r;
}

/** Billing may set the GSTIN an LR is billed under (default: the client's) until it is on an invoice. */
export async function setBillingGstin(db: Db, actor: Actor, tripId: string, gstin: string, reason: string): Promise<Row> {
  requireAbility(actor, 'invoice.create');
  const t = (await db.query('select * from trips where id=$1 for update', [tripId])).rows[0];
  if (!t || !clientInScope(actor, t.client_id)) throw notFound('LR not found');
  const g = gstin.trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) throw invalid({ billing_gstin: 'Enter a valid 15-character GSTIN' });
  if (!reason.trim()) throw invalid({ reason: 'Give the reason for billing under this GSTIN' });
  if ((await db.query('select 1 from invoice_lrs where trip_id=$1 and active', [tripId])).rowCount) throw conflict('This LR is on an active invoice; release it first');
  const r = (await db.query('update trips set billing_gstin=$2 where id=$1 returning *', [tripId, g])).rows[0];
  await ev(db, actor, 'trip', tripId, 'billing_gstin_set', { reason: reason.trim(), detail: { from: t.billing_gstin, to: g } });
  return r;
}

/** Finance sets or clears the client's GST treatment. Blank returns to the default (18% in settings). Approved invoices keep what they were approved with. */
export async function setClientGst(db: Db, actor: Actor, clientId: string, pct: string, reason: string): Promise<Row> {
  requireAbility(actor, 'client.gst.set');
  const c = (await db.query('select * from clients where id=$1 for update', [clientId])).rows[0];
  if (!c || !clientInScope(actor, clientId)) throw notFound('Client not found');
  const v = pct.trim();
  if (v && (!/^\d+(\.\d{1,2})?$/.test(v) || Number(v) > 100)) throw invalid({ gst_pct: 'Enter a percentage from 0 to 100 (max 2 decimals), or leave blank for the default' });
  if (!reason.trim()) throw invalid({ reason: 'Give the reason for this treatment' });
  const r = (await db.query('update clients set gst_pct=$2 where id=$1 returning *', [clientId, v || null])).rows[0];
  await ev(db, actor, 'client', clientId, 'gst_treatment_set', { reason: reason.trim(), detail: { from: c.gst_pct, to: v || null } });
  return r;
}

/** Receivable position of one invoice. Credit notes reduce it, debit notes add to it; bank and TDS both settle it. */
export async function invoiceBalance(db: Db, invoiceId: string) {
  const b = (await invoiceBalances(db, [invoiceId])).get(invoiceId);
  if (!b) throw notFound('Invoice not found');
  return b;
}

/** The same balance for many invoices in one query, so a list never asks once per row. */
export async function invoiceBalances(db: Db, ids: string[]) {
  const rows = (await db.query(`select i.id, i.gross_paise::bigint gross,
      coalesce((select sum(bank_paise) from receipt_allocations a where a.invoice_id=i.id and not a.reversed),0)::bigint bank,
      coalesce((select sum(tds_paise) from receipt_allocations a where a.invoice_id=i.id and not a.reversed),0)::bigint tds,
      coalesce((select sum(amount_paise) from notes n where n.invoice_id=i.id and n.status='approved' and n.kind='credit'),0)::bigint credits,
      coalesce((select sum(amount_paise) from notes n where n.invoice_id=i.id and n.status='approved' and n.kind='debit'),0)::bigint debits,
      coalesce((select sum(amount_paise) from balance_resolutions x where x.invoice_id=i.id and x.status='approved'),0)::bigint resolutions
    from invoices i where i.id = any($1)`, [ids])).rows;
  return new Map(rows.map((r) => {
    const gross = big(r.gross), bank = big(r.bank), tds = big(r.tds), credits = big(r.credits), debits = big(r.debits), resolutions = big(r.resolutions);
    return [r.id as string, { gross, bank, tds, credits, debits, resolutions, outstanding: gross - credits + debits - bank - tds - resolutions }] as const;
  }));
}

export async function listInvoices(db: Db, actor: Actor, f: { status?: string; clientId?: string; q?: string; from?: string; to?: string; window?: { asOf: string; history: boolean } } = {}) {
  requireAbility(actor, 'invoice.view');
  const p: unknown[] = []; const w = clientScope(actor, p, 'i.client_id');
  if (f.status) { p.push(f.status); w.push(`i.status = $${p.length}`); }
  if (f.clientId) { p.push(f.clientId); w.push(`i.client_id = $${p.length}`); }
  if (f.from) { p.push(f.from); w.push(`i.invoice_date >= $${p.length}`); } if (f.to) { p.push(f.to); w.push(`i.invoice_date <= $${p.length}`); } // an explicit period returns the whole period
  if (f.q?.trim()) { p.push(`%${f.q.trim().toLowerCase()}%`); w.push(`(lower(i.invoice_no) like $${p.length} or lower(i.billing_name) like $${p.length})`); }
  const rows = (await db.query(`select i.*, c.name client_name, (select count(*)::int from invoice_lrs l where l.invoice_id=i.id and l.active) lr_count from invoices i join clients c on c.id=i.client_id ${w.length ? 'where ' + w.join(' and ') : ''} order by i.created_at desc`, p)).rows;
  const out = []; const balances = await invoiceBalances(db, rows.map((r) => r.id));
  for (const i of rows) {
    const balance = balances.get(i.id)!;
    // retention window: older resolved invoices drop out of the normal view; anything unresolved stays
    if (f.window && !f.from && !f.to && !inWindow(String(i.invoice_date).slice(0, 10), i.status === 'pending_approval' || (i.status === 'approved' && balance.outstanding > 0n), f.window.asOf, f.window.history)) continue;
    out.push({ ...i, balance });
  }
  return out;
}

export async function getInvoice(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'invoice.view');
  const inv = await loadInvoice(db, actor, id);
  const lrs = (await db.query(`select l.*, t.lr_no, t.hard_lr_ref, t.trip_date, t.consignee, (select coalesce(json_agg(json_build_object('id', a.id, 'category', a.category, 'amount', a.client_amount_paise)), '[]') from adjustments a where a.invoice_id = l.invoice_id and a.trip_id = l.trip_id and a.client_effect='charge') adj
    from invoice_lrs l join trips t on t.id=l.trip_id where l.invoice_id=$1 order by l.created_at, t.lr_no`, [id])).rows;
  const notes = (await db.query(`select n.*, p.full_name proposer from notes n left join employees p on p.id=n.proposed_by where n.invoice_id=$1 order by n.created_at`, [id])).rows;
  const allocations = (await db.query(`select a.*, r.received_date, r.bank_ref, r.tds_ref, r.status receipt_status from receipt_allocations a join receipts r on r.id=a.receipt_id where a.invoice_id=$1 order by a.created_at`, [id])).rows;
  const followups = (await db.query(`select f.*, e.full_name owner_name from collection_followups f left join employees e on e.id=f.owner_id where f.invoice_id=$1 order by f.created_at desc`, [id])).rows;
  const client = (await db.query('select name, gstin, address, credit_days, credit_start from clients where id=$1', [inv.client_id])).rows[0];
  const names = Object.fromEntries((await db.query('select id, full_name from employees')).rows.map((r) => [r.id, r.full_name]));
  return { invoice: inv, lrs, notes, allocations, followups, client, balance: await invoiceBalance(db, id), events: await events(db, 'invoice', id), names, can: { approve: can(actor, 'invoice.approve'), submit: can(actor, 'invoice.submit'), duedate: can(actor, 'invoice.duedate') } };
}
