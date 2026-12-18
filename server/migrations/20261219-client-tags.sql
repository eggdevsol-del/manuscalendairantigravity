-- Apply before deploying client tags. New empty table; nothing else changes.
-- Artist-private tags on a client card (for example a latex allergy). They are health facts, so only the artist who wrote
-- them reads them; no client-facing response includes them. Deleting the artist's account deletes their tags; a
-- client's account is only scrubbed, so tags about them stay with the artist, as client_notes do.
CREATE TABLE client_tags (
  id INT AUTO_INCREMENT PRIMARY KEY,
  artist_id VARCHAR(64) NOT NULL,
  client_id VARCHAR(64) NOT NULL,
  tag VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY client_tags_unique (artist_id, client_id, tag),
  KEY client_tags_artist_tag (artist_id, tag),
  CONSTRAINT client_tags_artist_fk FOREIGN KEY (artist_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT client_tags_client_fk FOREIGN KEY (client_id) REFERENCES users(id) ON DELETE CASCADE
);
