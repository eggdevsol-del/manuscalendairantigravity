-- Apply before deploying the cash double-payment fix. Adds one empty column; no data changes.
-- The server remembers the card balance payment it has offered a client, so recording cash
-- can always find and cancel it.
ALTER TABLE appointments
  ADD COLUMN openBalancePaymentId VARCHAR(255) NULL;
