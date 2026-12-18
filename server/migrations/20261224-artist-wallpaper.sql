-- Apply before deploying synced wallpapers. Adds two settings; each device keeps its own choice until the artist picks one, and nothing is shared with clients until the artist turns it on.
ALTER TABLE artistSettings
  ADD COLUMN wallpaper VARCHAR(20) NULL,
  ADD COLUMN shareWallpaper TINYINT NOT NULL DEFAULT 0;
