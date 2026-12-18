-- Apply after the code is deployed (the old confirm paths keep writing the broken state until then), and only
-- once. It corrects old rows; it changes no schema.
--
-- What went wrong: sittings whose deposit was confirmed by proposal confirmation or the bank-transfer
-- confirm (appointments.confirmDeposit) kept paymentStatus 'pending_deposit', and their
-- remainingBalanceCents took the deposit off twice (MySQL assigns an UPDATE from left to right, so the
-- balance read the new total paid and added the deposit again). totalPaidAmountCents itself was right.
--
-- What this does, in three statements, each limited to depositPaid = 1, 'pending_deposit' and a
-- confirmed or completed status:
--   1. A sitting the artist recorded as paid (clientPaid = 1, for example through the check-in modal's
--      Paid) becomes 'fully_paid'. Its balance is left as stored: nothing more is asked for.
--   2. A completed sitting gets its state from the stored balance (0 is 'fully_paid', anything else or
--      NULL is 'deposit_paid'). Its balance is left as stored, so a finished sitting nobody was asked to
--      pay for is not put back in front of the client. Review the completed rows the first SELECT below
--      lists (true balance differs) and follow them up with the artist by hand.
--   3. A confirmed sitting (still to come or not yet marked done) gets its balance worked out again
--      from the price in cents and what was paid, the same rule as server/domain/paymentState.ts:
--      nothing left is 'fully_paid', else 'deposit_paid'. What was paid is the largest of
--      totalPaidAmountCents, the deposit and the legacy amountPaid (both in dollars), so a legacy row
--      whose totalPaidAmountCents defaulted to 0 is never asked for its deposit again. A sitting with
--      no price in cents (totalExpectedAmountCents NULL) is never called fully paid and its balance is
--      left as it is.
--
-- Client-visible change: the morning balance link (server/services/balanceReminder.ts) goes only to
-- confirmed 'deposit_paid' sittings with a balance, behind the artist's sendAutomatedReminders switch
-- (on unless the artist turned it off). Sittings confirmed through proposal confirmation or the
-- bank-transfer confirm never got it before; from now on (rows of statement 3 and every new
-- confirmation) they do, for the corrected balance. The second SELECT counts them. Put this in the
-- release note.
--
-- Run these first and keep their output:
--   SELECT id, artistId, status, startTime, completedAt, clientPaid, amountPaid, depositAmount,
--          totalExpectedAmountCents, totalPaidAmountCents, remainingBalanceCents, payment_status,
--          GREATEST(0, totalExpectedAmountCents - GREATEST(COALESCE(totalPaidAmountCents, 0),
--            COALESCE(depositAmount, 0) * 100, COALESCE(amountPaid, 0) * 100)) AS trueBalanceCents
--     FROM appointments
--    WHERE depositPaid = 1 AND payment_status = 'pending_deposit' AND status IN ('confirmed', 'completed');
--   SELECT COUNT(*) AS startGettingBalanceLinks
--     FROM appointments
--    WHERE depositPaid = 1 AND payment_status = 'pending_deposit' AND status = 'confirmed'
--      AND COALESCE(clientPaid, 0) = 0 AND startTime > UTC_TIMESTAMP()
--      AND totalExpectedAmountCents - GREATEST(COALESCE(totalPaidAmountCents, 0),
--            COALESCE(depositAmount, 0) * 100, COALESCE(amountPaid, 0) * 100) > 0;
--
-- Running the file again changes nothing more: every row it changed has left 'pending_deposit'.

-- 1. Recorded as paid by the artist.
UPDATE appointments
  SET payment_status = 'fully_paid'
  WHERE depositPaid = 1
    AND payment_status = 'pending_deposit'
    AND status IN ('confirmed', 'completed')
    AND COALESCE(clientPaid, 0) = 1;

-- 2. Completed: the state follows the stored balance, which is not changed.
UPDATE appointments
  SET payment_status = CASE WHEN COALESCE(remainingBalanceCents, 1) = 0 THEN 'fully_paid' ELSE 'deposit_paid' END
  WHERE depositPaid = 1
    AND payment_status = 'pending_deposit'
    AND status = 'completed'
    AND COALESCE(clientPaid, 0) = 0;

-- 3. Confirmed: the balance and the state are worked out again. Neither reads the other: both read
-- only the price, what was paid and (for the balance) its own old value, so the order of assignment
-- does not matter.
UPDATE appointments
  SET payment_status = CASE
        WHEN totalExpectedAmountCents IS NOT NULL
          AND GREATEST(COALESCE(totalPaidAmountCents, 0), COALESCE(depositAmount, 0) * 100,
                       COALESCE(amountPaid, 0) * 100) >= totalExpectedAmountCents THEN 'fully_paid'
        ELSE 'deposit_paid'
      END,
      remainingBalanceCents = CASE
        WHEN totalExpectedAmountCents IS NULL THEN remainingBalanceCents
        ELSE GREATEST(0, totalExpectedAmountCents - GREATEST(COALESCE(totalPaidAmountCents, 0),
                         COALESCE(depositAmount, 0) * 100, COALESCE(amountPaid, 0) * 100))
      END
  WHERE depositPaid = 1
    AND payment_status = 'pending_deposit'
    AND status = 'confirmed'
    AND COALESCE(clientPaid, 0) = 0;
