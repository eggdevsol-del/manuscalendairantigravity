-- Apply before deploying per-sitting refunds. New empty table; no data changes.
-- refund_targets: the sitting a cancel-and-refund was for. The cancel writes the row in its own
-- transaction before Stripe is asked for the refund (idempotencyKey is the refund's Stripe key), so the
-- charge.refunded webhook lands that refund on the cancelled sitting only. appliedCents is how much of
-- amountCents (the sitting's deposit share, before the booking fee) the webhook has put on the sitting.
CREATE TABLE IF NOT EXISTS refund_targets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chargeId VARCHAR(255) NOT NULL,
  idempotencyKey VARCHAR(255) NOT NULL,
  stripeRefundId VARCHAR(255) NULL,
  appointmentId INT NOT NULL,
  amountCents INT NOT NULL,
  appliedCents INT NOT NULL DEFAULT 0,
  createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY refund_target_key (idempotencyKey),
  INDEX refund_target_charge (chargeId)
);
