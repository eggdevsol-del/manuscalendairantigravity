-- Apply before deploying offer-as-move. Adds one empty column.
-- waitlist_entries.movedAppointmentId: the client's existing sitting that was moved to the offered time
-- (waitlist.takeAsMove). NULL on every existing row and on offers taken as a new booking.
ALTER TABLE waitlist_entries ADD COLUMN movedAppointmentId INT NULL;
