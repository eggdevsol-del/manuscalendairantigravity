-- Apply before deploying the supplier checkout fixes. Adds one status value and one flag; no rows change.
-- After deploy run server/scripts/close-abandoned-supplier-checkouts.ts to close old unpaid checkouts after checking each with Stripe.
ALTER TABLE supplierOrders MODIFY COLUMN status ENUM('pending','paid','failed','refunded','abandoned') DEFAULT 'pending';
ALTER TABLE supplierProductVariants ADD COLUMN stockExact TINYINT NOT NULL DEFAULT 0;
