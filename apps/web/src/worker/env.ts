import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type * as schema from './db/schema';

export interface EmailSendPayload {
  to: string | string[];
  from: string | { email: string; name?: string };
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string | { email: string; name?: string };
}

export interface SendEmailBinding {
  send(message: EmailSendPayload): Promise<{ messageId?: string } | void>;
}

export interface Env {
  DB: D1Database;
  MEDIA_BUCKET: R2Bucket;
  ASSETS: Fetcher;
  EMAIL?: SendEmailBinding;

  APP_URL: string;
  SITE_NAME: string;
  EMAIL_FROM: string;
  ADMIN_EMAIL: string;
  R2_BUCKET_NAME: string;

  PLAYBACK_HMAC_SECRET: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'viewer';
  locale: 'fr' | 'en';
}

export interface AppVariables {
  db: DrizzleD1Database<typeof schema>;
  user: AuthUser | null;
  authMethod: 'session' | 'api_key' | null;
  apiKeyScopes: string[] | null;
}

export interface AppBindings {
  Bindings: Env;
  Variables: AppVariables;
}
