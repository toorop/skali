-- Expand-only migration: password-protected videos (multiple named passcodes per video
-- with per-passcode view tracking, expiration, revocation, and fail-closed rollback safety).

ALTER TABLE videos ADD COLUMN password_protected INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS video_passwords (
  id TEXT PRIMARY KEY NOT NULL,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  password_encrypted TEXT,
  views_count INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER,
  expires_at INTEGER,
  revoked_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_video_passwords_video ON video_passwords(video_id);
CREATE INDEX IF NOT EXISTS idx_video_passwords_hash ON video_passwords(video_id, password_hash);
