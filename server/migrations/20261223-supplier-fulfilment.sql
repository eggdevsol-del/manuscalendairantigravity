-- Apply before deploying supplier order tracking. Adds empty columns, an index and one artist switch that is off; existing orders keep their status and show no tracking.
ALTER TABLE supplierOrders
  ADD COLUMN fulfilmentStatus ENUM('with_supplier','shipped','delivered') NULL,
  ADD COLUMN supplierNotifiedAt DATETIME NULL,
  ADD COLUMN shopifyOrderId VARCHAR(255) NULL,
  ADD COLUMN trackingNumber VARCHAR(255) NULL,
  ADD COLUMN trackingUrl TEXT NULL,
  ADD COLUMN trackingCompany VARCHAR(100) NULL,
  ADD COLUMN shippedAt DATETIME NULL,
  ADD COLUMN estimatedDeliveryAt DATETIME NULL,
  ADD COLUMN deliveredAt DATETIME NULL,
  ADD COLUMN fulfilmentCheckedAt DATETIME NULL;
CREATE INDEX supplier_orders_fulfilment_idx ON supplierOrders (status, fulfilmentStatus);
ALTER TABLE artistSettings ADD COLUMN emailSupplierOrders TINYINT NOT NULL DEFAULT 0;
