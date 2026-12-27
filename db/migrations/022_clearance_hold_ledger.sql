-- Invoicing needs a cleared advance (paid, or zero confirmed by Finance); vendor F&F needs an issued client invoice that is posted to the client ledger.
alter table trips add column advance_zero_by uuid, add column advance_zero_at timestamptz, add column advance_zero_reason text;

-- The client ledger now carries what the client owes: the issued invoice (+) and each receipt applied (-), next to the notes and adjustments it already held, so its balance equals the invoices' outstanding.
alter table ledger_entries drop constraint ledger_entries_entry_type_check;
alter table ledger_entries add constraint ledger_entries_entry_type_check check (entry_type in ('credit_note','debit_note','vendor_charge','vendor_recovery','extra_payment',
  'vendor_settlement','vendor_advance_applied','vendor_tds','vendor_onboarding_recovery','vendor_gst','vendor_payment','balance_adjustment','invoice','receipt'));

-- Backfill what already exists, once per source (the unique source_key makes a rerun harmless).
insert into ledger_entries (org_id, party_type, party_id, entry_type, amount_paise, source_key, invoice_id, posted_by, posted_at)
  select i.org_id, 'client', i.client_id, 'invoice', i.gross_paise, 'inv:' || i.id, i.id, coalesce(i.approved_by, i.created_by), coalesce(i.approved_at, now())
  from invoices i where i.status = 'approved' and i.gross_paise <> 0 on conflict (org_id, source_key) do nothing;
insert into ledger_entries (org_id, party_type, party_id, entry_type, amount_paise, source_key, invoice_id, posted_by, posted_at)
  select a.org_id, 'client', i.client_id, 'receipt', -(a.bank_paise + a.tds_paise), 'rcpt:' || a.id, a.invoice_id, r.recorded_by, a.created_at
  from receipt_allocations a join invoices i on i.id = a.invoice_id join receipts r on r.id = a.receipt_id on conflict (org_id, source_key) do nothing;
insert into ledger_entries (org_id, party_type, party_id, entry_type, amount_paise, source_key, invoice_id, posted_by, posted_at)
  select a.org_id, 'client', i.client_id, 'receipt', (a.bank_paise + a.tds_paise), 'rcpt:' || a.id || ':rev', a.invoice_id, coalesce(r.reversed_by, r.recorded_by), coalesce(r.reversed_at, now())
  from receipt_allocations a join invoices i on i.id = a.invoice_id join receipts r on r.id = a.receipt_id where a.reversed on conflict (org_id, source_key) do nothing;
