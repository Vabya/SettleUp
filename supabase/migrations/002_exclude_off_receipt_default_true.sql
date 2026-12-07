-- Exclude off-receipt items from receipt tax & discounts by default
alter table sessions
  alter column exclude_off_receipt_from_tax set default true;
