-- Each rate row can carry the consignor and consignee GSTINs a requisition picks from, beside their addresses.
alter table rate_lines add column origin_gstin text, add column destination_gstin text;
