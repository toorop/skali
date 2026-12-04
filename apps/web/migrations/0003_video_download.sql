-- Skali D1 Migration 0003: Video downloads
-- Expand-only: adds per-video download toggle (disabled by default) and optional standard MP4 metadata.

ALTER TABLE videos ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 0;
ALTER TABLE videos ADD COLUMN download_key TEXT;
ALTER TABLE videos ADD COLUMN download_size_bytes INTEGER;
