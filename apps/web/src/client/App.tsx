import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Footer } from './components/layout/Footer';
import { Header } from './components/layout/Header';
import { I18nProvider } from './i18n';
import { AuthProvider } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { AdminPage } from './pages/AdminPage';
import { CollectionDetailPage, CollectionsPage } from './pages/CollectionsPage';
import { EmbedPage } from './pages/EmbedPage';
import { HomePage } from './pages/HomePage';
import { LegalPage, PrivacyPage } from './pages/LegalPages';
import { LoginPage } from './pages/LoginPage';
import { SharePage } from './pages/SharePage';
import { VideoPage } from './pages/VideoPage';

function MainShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)] text-[var(--fg)]">
      <Header />
      <div className="flex-1">{children}</div>
      <Footer />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/embed/:id" element={<EmbedPage />} />
              <Route
                path="/"
                element={
                  <MainShell>
                    <HomePage />
                  </MainShell>
                }
              />
              <Route
                path="/v/:id"
                element={
                  <MainShell>
                    <VideoPage />
                  </MainShell>
                }
              />
              <Route
                path="/collections"
                element={
                  <MainShell>
                    <CollectionsPage />
                  </MainShell>
                }
              />
              <Route
                path="/c/:slug"
                element={
                  <MainShell>
                    <CollectionDetailPage />
                  </MainShell>
                }
              />
              <Route
                path="/s/:token"
                element={
                  <MainShell>
                    <SharePage />
                  </MainShell>
                }
              />
              <Route
                path="/login"
                element={
                  <MainShell>
                    <LoginPage />
                  </MainShell>
                }
              />
              <Route
                path="/admin"
                element={
                  <MainShell>
                    <AdminPage />
                  </MainShell>
                }
              />
              <Route
                path="/legal"
                element={
                  <MainShell>
                    <LegalPage />
                  </MainShell>
                }
              />
              <Route
                path="/privacy"
                element={
                  <MainShell>
                    <PrivacyPage />
                  </MainShell>
                }
              />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}
