-- Skali D1 Migration 0002: Privacy-preserving video view counts
-- Zero cookies, zero IP storage: daily rotating HMAC hash per (video, day, viewer).

ALTER TABLE videos ADD COLUMN views_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS video_views (
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  day_bucket INTEGER NOT NULL,
  viewer_hash TEXT NOT NULL,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, day_bucket, viewer_hash)
);

CREATE INDEX IF NOT EXISTS idx_video_views_video_time ON video_views(video_id, viewed_at);
