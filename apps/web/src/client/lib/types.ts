export type Visibility = 'draft' | 'private' | 'restricted' | 'public';

export interface UserInfo {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'viewer';
  locale: 'fr' | 'en';
}

export interface SiteLegalInfo {
  publisherName: string;
  contactEmail: string;
  publisherDetails: string;
  hostingProvider: string;
  customNotice: string;
}

export interface SiteInfo {
  name: string;
  defaultLocale: 'fr' | 'en';
  tagline: string;
  legal: SiteLegalInfo;
}

export interface SystemVersionInfo {
  webVersion: string;
  lastDesktopVersion: string | null;
}

export interface VideoSummary {
  id: string;
  title: string;
  description: string;
  visibility: Visibility;
  uploadStatus: 'uploading' | 'ready' | 'failed';
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  sizeBytes?: number;
  downloadSizeBytes?: number | null;
  recordedAt: string | null;
  publishedAt: number | null;
  allowComments: boolean;
  allowEmbed: boolean;
  allowDownload: boolean;
  passwordProtected?: boolean;
  viewsCount: number;
  thumbnailUrl: string | null;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface VideoChapter {
  id?: string;
  startSec: number;
  title: string;
}

export interface VideoDetail extends VideoSummary {
  selectedThumbnailKey?: string | null;
  hasStandardDownload?: boolean;
  passwordRequired?: boolean;
  autoThumbnails?: Array<{ key: string; url: string }>;
  chapters: VideoChapter[];
  tagItems: Array<{ id: string; name: string; slug: string }>;
  collections: Array<{ id: string; slug: string; title: string }>;
  progress: { positionSec: number; completed: boolean } | null;
}

export interface PlaybackInfo {
  masterUrl: string;
  spriteVttUrl: string | null;
  downloadUrl: string | null;
  downloadSizeBytes: number | null;
  expiresAt: number;
  mode: 'p' | 'r';
}

export interface CommentItem {
  id: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  userId: string;
  authorName: string;
}

export interface CollectionItem {
  id: string;
  slug: string;
  title: string;
  description: string;
  visibility: 'private' | 'restricted' | 'public';
  videoCount?: number;
  coverThumbnailUrl?: string | null;
  userIds?: string[];
  groupIds?: string[];
  videoIds?: string[];
}

export interface TagItem {
  id: string;
  name: string;
  slug: string;
}

export interface GroupItem {
  id: string;
  name: string;
  description: string;
  memberUserIds: string[];
}

export interface AdminUserItem extends UserInfo {
  groupIds: string[];
  createdAt: number;
  lastLoginAt: number | null;
  disabledAt: number | null;
}

export interface ShareLinkItem {
  id: string;
  token: string;
  url: string;
  label: string;
  targetType: 'video' | 'collection';
  targetId: string;
  targetTitle?: string | null;
  targetPath?: string | null;
  expiresAt: number | null;
  revokedAt: number | null;
  viewsCount: number;
  createdAt: number;
}

export interface VideoPasswordItem {
  id: string;
  videoId: string;
  videoTitle: string | null;
  videoUrl: string;
  passwordProtected: boolean;
  label: string;
  password: string | null;
  viewsCount: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string;
  lastUsedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}
