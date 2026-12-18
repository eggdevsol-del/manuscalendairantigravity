-- Apply before deploying aftercare check-ins. New table only; no data changes.
-- aftercare_checkins: a client's daily check-in on a finished sitting, one per healing day (the server works out the day).
-- Seen only by the sitting's client and artist. Deleted and exported with the client's account. Nothing is written until a client taps a check-in.
CREATE TABLE aftercare_checkins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  appointmentId INT NOT NULL,
  clientId VARCHAR(64) NOT NULL,
  artistId VARCHAR(64) NOT NULL,
  day INT NOT NULL,
  state ENUM('good','red','worried') NOT NULL,
  note VARCHAR(500) NULL,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY aftercare_checkin_day (appointmentId, day),
  KEY aftercare_checkin_artist (artistId, createdAt),
  CONSTRAINT fk_checkin_appt FOREIGN KEY (appointmentId) REFERENCES appointments(id) ON DELETE CASCADE,
  CONSTRAINT fk_checkin_client FOREIGN KEY (clientId) REFERENCES users(id) ON DELETE CASCADE
);
