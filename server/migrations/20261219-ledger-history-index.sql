-- Apply before deploying the payment history paging release. Adds one index; no data changes.
-- Money's payment history pages an artist's ledger newest first by (createdAt, id). InnoDB builds
-- the index online on a large table; run it outside the busiest hours.
CREATE INDEX ledger_artist_created_idx ON payment_ledger (artistId, createdAt, id);
