import {
  sqliteTable,
  text,
  integer,
  real,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';

export const siteSettings = sqliteTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role', { enum: ['admin', 'viewer'] }).notNull().default('viewer'),
    locale: text('locale', { enum: ['fr', 'en'] }).notNull().default('fr'),
    invitedBy: text('invited_by'),
    createdAt: integer('created_at').notNull(),
    lastLoginAt: integer('last_login_at'),
    disabledAt: integer('disabled_at'),
  },
  (table) => [uniqueIndex('idx_users_email').on(table.email)],
);

export const authTokens = sqliteTable(
  'auth_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    purpose: text('purpose', { enum: ['login', 'invite'] }).notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_auth_tokens_hash').on(table.tokenHash),
    index('idx_auth_tokens_user').on(table.userId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: integer('expires_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    userAgent: text('user_agent'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_sessions_hash').on(table.tokenHash),
    index('idx_sessions_user').on(table.userId),
  ],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: text('scopes').notNull().default('["upload","videos:write"]'),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_api_keys_hash').on(table.keyHash),
    index('idx_api_keys_user').on(table.userId),
  ],
);

export const groups = sqliteTable(
  'groups',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [uniqueIndex('idx_groups_name').on(table.name)],
);

export const groupMembers = sqliteTable(
  'group_members',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    addedAt: integer('added_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.groupId, table.userId] })],
);

export const videos = sqliteTable(
  'videos',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    visibility: text('visibility', {
      enum: ['draft', 'private', 'restricted', 'public'],
    })
      .notNull()
      .default('draft'),
    uploadStatus: text('upload_status', {
      enum: ['uploading', 'ready', 'failed'],
    })
      .notNull()
      .default('uploading'),
    durationSec: real('duration_sec').notNull().default(0),
    width: integer('width').notNull().default(0),
    height: integer('height').notNull().default(0),
    fps: real('fps').notNull().default(0),
    sizeBytes: integer('size_bytes').notNull().default(0),
    recordedAt: text('recorded_at'),
    publishedAt: integer('published_at'),
    r2Prefix: text('r2_prefix').notNull(),
    hlsMasterKey: text('hls_master_key'),
    spriteVttKey: text('sprite_vtt_key'),
    selectedThumbnailKey: text('selected_thumbnail_key'),
    autoThumbnailsJson: text('auto_thumbnails_json').notNull().default('[]'),
    allowComments: integer('allow_comments', { mode: 'boolean' }).notNull().default(true),
    allowEmbed: integer('allow_embed', { mode: 'boolean' }).notNull().default(true),
    allowDownload: integer('allow_download', { mode: 'boolean' }).notNull().default(false),
    passwordProtected: integer('password_protected', { mode: 'boolean' }).notNull().default(false),
    downloadKey: text('download_key'),
    downloadSizeBytes: integer('download_size_bytes'),
    mediaVersion: integer('media_version').notNull().default(1),
    viewsCount: integer('views_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_videos_visibility_status').on(table.visibility, table.uploadStatus),
    index('idx_videos_owner').on(table.ownerId),
    index('idx_videos_recorded_at').on(table.recordedAt),
    index('idx_videos_created_at').on(table.createdAt),
  ],
);

export const videoChapters = sqliteTable(
  'video_chapters',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    startSec: real('start_sec').notNull(),
    title: text('title').notNull(),
    position: integer('position').notNull().default(0),
  },
  (table) => [index('idx_video_chapters_video').on(table.videoId, table.startSec)],
);

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
  },
  (table) => [
    uniqueIndex('idx_tags_name').on(table.name),
    uniqueIndex('idx_tags_slug').on(table.slug),
  ],
);

export const videoTags = sqliteTable(
  'video_tags',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.videoId, table.tagId] })],
);

export const collections = sqliteTable(
  'collections',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    coverVideoId: text('cover_video_id'),
    visibility: text('visibility', {
      enum: ['private', 'restricted', 'public'],
    })
      .notNull()
      .default('private'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('idx_collections_slug').on(table.slug)],
);

export const collectionVideos = sqliteTable(
  'collection_videos',
  {
    collectionId: text('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    addedAt: integer('added_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.videoId] }),
    index('idx_collection_videos_video').on(table.videoId),
  ],
);

export const videoAccess = sqliteTable(
  'video_access',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    targetType: text('target_type', { enum: ['user', 'group'] }).notNull(),
    targetId: text('target_id').notNull(),
  },
  (table) => [
    uniqueIndex('idx_video_access_unique').on(table.videoId, table.targetType, table.targetId),
    index('idx_video_access_target').on(table.targetType, table.targetId),
  ],
);

export const collectionAccess = sqliteTable(
  'collection_access',
  {
    id: text('id').primaryKey(),
    collectionId: text('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    targetType: text('target_type', { enum: ['user', 'group'] }).notNull(),
    targetId: text('target_id').notNull(),
  },
  (table) => [
    uniqueIndex('idx_collection_access_unique').on(
      table.collectionId,
      table.targetType,
      table.targetId,
    ),
    index('idx_collection_access_target').on(table.targetType, table.targetId),
  ],
);

export const shareLinks = sqliteTable(
  'share_links',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull(),
    label: text('label').notNull().default(''),
    targetType: text('target_type', { enum: ['video', 'collection'] }).notNull(),
    targetId: text('target_id').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    viewsCount: integer('views_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_share_links_token').on(table.token),
    index('idx_share_links_target').on(table.targetType, table.targetId),
  ],
);

export const videoPasswords = sqliteTable(
  'video_passwords',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    label: text('label').notNull().default(''),
    passwordHash: text('password_hash').notNull(),
    passwordEncrypted: text('password_encrypted'),
    viewsCount: integer('views_count').notNull().default(0),
    lastUsedAt: integer('last_used_at'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_video_passwords_video').on(table.videoId),
    index('idx_video_passwords_hash').on(table.videoId, table.passwordHash),
  ],
);

export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [index('idx_comments_video').on(table.videoId, table.createdAt)],
);

export const watchProgress = sqliteTable(
  'watch_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    positionSec: real('position_sec').notNull().default(0),
    completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.videoId] })],
);

export const videoViews = sqliteTable(
  'video_views',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    dayBucket: integer('day_bucket').notNull(),
    viewerHash: text('viewer_hash').notNull(),
    viewedAt: integer('viewed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.videoId, table.dayBucket, table.viewerHash] }),
    index('idx_video_views_video_time').on(table.videoId, table.viewedAt),
  ],
);
