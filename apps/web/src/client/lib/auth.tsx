import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest } from './api';
import type { SiteInfo, SystemVersionInfo, UserInfo } from './types';

interface AuthContextValue {
  user: UserInfo | null;
  site: SiteInfo;
  system: SystemVersionInfo | null;
  draftsCount: number;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const EMPTY_LEGAL = {
  publisherName: '',
  contactEmail: '',
  publisherDetails: '',
  hostingProvider: '',
  customNotice: '',
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [system, setSystem] = useState<SystemVersionInfo | null>(null);
  const [draftsCount, setDraftsCount] = useState(0);
  const [site, setSite] = useState<SiteInfo>({
    name: 'Skali',
    defaultLocale: 'fr',
    tagline: '',
    legal: EMPTY_LEGAL,
  });
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await apiRequest<{
        user: UserInfo | null;
        site: SiteInfo;
        system?: SystemVersionInfo;
        draftsCount?: number;
      }>('/api/auth/me');
      setUser(data.user);
      setSystem(data.system ?? null);
      setSite({
        ...data.site,
        legal: { ...EMPTY_LEGAL, ...(data.site.legal ?? {}) },
      });
      setDraftsCount(data.draftsCount ?? 0);
    } catch {
      setUser(null);
      setSystem(null);
      setDraftsCount(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setSystem(null);
    setDraftsCount(0);
  }, []);

  return (
    <AuthContext.Provider value={{ user, site, system, draftsCount, loading, refresh, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
