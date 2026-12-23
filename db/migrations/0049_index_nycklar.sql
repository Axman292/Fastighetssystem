-- Index på främmande nycklar som saknade det. Utan dem läser databasen hela tabellen för varje rad som
-- raderas: att bygga om eller godkänna en körning med 8 900 avier tog flera minuter i stället för sekunder.
create index if not exists autogiro_payment_invoice_id_fk_idx on autogiro_payment (invoice_id);
create index if not exists bank_transaction_invoice_id_fk_idx on bank_transaction (invoice_id);
create index if not exists collection_case_invoice_invoice_id_fk_idx on collection_case_invoice (invoice_id);
create index if not exists collection_case_invoice_write_off_invoice_id_fk_idx on collection_case_invoice (write_off_invoice_id);
create index if not exists contract_charge_object_id_fk_idx on contract_charge (object_id);
create index if not exists contract_deposit_contract_id_fk_idx on contract_deposit (contract_id);
create index if not exists contract_event_contract_id_fk_idx on contract_event (contract_id);
create index if not exists contract_line_object_id_fk_idx on contract_line (object_id);
create index if not exists customer_contact_customer_id_fk_idx on customer_contact (customer_id);
create index if not exists interest_registration_contract_id_fk_idx on interest_registration (contract_id);
create index if not exists invoice_line_contract_charge_id_fk_idx on invoice_line (contract_charge_id);
create index if not exists invoice_line_credits_line_id_fk_idx on invoice_line (credits_line_id);
create index if not exists invoice_line_object_id_fk_idx on invoice_line (object_id);
create index if not exists key_receipt_contract_id_fk_idx on key_receipt (contract_id);
create index if not exists payment_plan_invoice_invoice_id_fk_idx on payment_plan_invoice (invoice_id);
create index if not exists supplier_invoice_line_object_id_fk_idx on supplier_invoice_line (object_id);
create index if not exists task_object_id_fk_idx on task (object_id);
