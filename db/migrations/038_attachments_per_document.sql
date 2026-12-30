-- Documents are attached beside the PAN, GSTIN, vehicle number and validity dates they prove.
alter table attachments drop constraint attachments_kind_check;
alter table attachments add constraint attachments_kind_check check (kind in ('vehicle_document','bank_proof','contract','kyc','import_source','odometer','pod','other','kyc_pan','kyc_gst','vehicle_rc','vehicle_insurance','vehicle_permit','vehicle_fitness'));
