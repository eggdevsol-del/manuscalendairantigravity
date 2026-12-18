-- Apply before deploying the usual supply order. Two new empty tables.
-- supplier_usual_orders: one row per artist and supplier once the artist saves a usual order; coverHours is how many
-- chair hours it lasts (NULL until the artist says, then due dates are learned from paid orders as before).
-- supplier_usual_items: the variants and quantities of that usual order, replaced as a whole on each save.
-- Preferences only: nothing is ordered or charged from these rows; reordering still opens checkout. Deleted with the artist's account.
CREATE TABLE supplier_usual_orders (
  artistId VARCHAR(64) NOT NULL,
  supplierId INT NOT NULL,
  coverHours INT NULL,
  updatedAt TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (artistId, supplierId),
  CONSTRAINT usual_artist_fk FOREIGN KEY (artistId) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT usual_supplier_fk FOREIGN KEY (supplierId) REFERENCES suppliers(id) ON DELETE CASCADE
);
CREATE TABLE supplier_usual_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  artistId VARCHAR(64) NOT NULL,
  supplierId INT NOT NULL,
  variantId INT NOT NULL,
  quantity INT NOT NULL,
  UNIQUE KEY usual_item_unique (artistId, supplierId, variantId),
  CONSTRAINT usual_item_artist_fk FOREIGN KEY (artistId) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT usual_item_variant_fk FOREIGN KEY (variantId) REFERENCES supplierProductVariants(id) ON DELETE CASCADE
);
