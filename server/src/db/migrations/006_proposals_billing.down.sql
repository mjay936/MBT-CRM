DROP TABLE IF EXISTS
  credit_memos,
  payment_allocations,
  payments,
  recurring_billing_schedules,
  billed_work_locks,
  invoice_lines,
  invoices,
  proposal_items,
  proposal_packages,
  proposals,
  client_services,
  catalog_tickets,
  services
CASCADE;

DROP SEQUENCE IF EXISTS invoice_number_seq;

DELETE FROM approvals WHERE kind IN (
  'proposal_discount', 'invoice_discount', 'invoice_void', 'payment_void', 'credit_memo', 'refund', 'extra_charge'
);
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_kind_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_kind_check CHECK (
  kind IN ('client_activation', 'transfer_request', 'template_suggestion', 'access_request')
);
