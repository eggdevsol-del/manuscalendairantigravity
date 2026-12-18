-- Apply before deploying client move requests. Adds one column; every existing request was made by an artist.
-- reschedule_requests.initiator: who asked for the move. 'artist' (the default, and every row written before
-- this release) is the artist proposing a new time for the client to accept; 'client' is the client asking,
-- for the artist to agree or decline. Old code never reads it, so it keeps working if this runs first.
ALTER TABLE reschedule_requests
  ADD COLUMN initiator ENUM('artist','client') NOT NULL DEFAULT 'artist';
