import { serverSetupStatusSchema, type ServerSetupStatus } from '@uvb/contracts';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { apiJson, restoreSession } from './lib/api';
import { useSessionStore } from './store/session';
import PageErrorBoundary from './components/PageErrorBoundary';

const AuthScreen = lazy(() => import('./components/AuthScreen'));
const CanvasPage = lazy(() => import('./pages/CanvasPage'));
const PortalPage = lazy(() => import('./pages/PortalPage'));
const SetupPage = lazy(() => import('./pages/SetupPage'));

function ProtectedRoute({ children }: { children: ReactNode }) {
  const token = useSessionStore((state) => state.accessToken);
  const location = useLocation();
  return token ? children : <Navigate to="/auth/login" replace state={{ from: location.pathname }} />;
}

function AuthRoute({ children }: { children: ReactNode }) {
  const token = useSessionStore((state) => state.accessToken);
  return token ? <Navigate to="/projects" replace /> : children;
}

export default function App() {
  const token = useSessionStore((state) => state.accessToken);
  const [setupStatus, setSetupStatus] = useState<ServerSetupStatus | null>(null);
  const [setupError, setSetupError] = useState('');
  const [sessionReady, setSessionReady] = useState(false);

  const loadSetupStatus = useCallback(async () => {
    setSetupError('');
    try {
      setSetupStatus(serverSetupStatusSchema.parse(await apiJson<ServerSetupStatus>('setup/status', {}, false)));
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : '无法连接 API 服务');
    }
  }, []);

  useEffect(() => { void loadSetupStatus(); }, [loadSetupStatus]);

  useEffect(() => {
    if (setupStatus?.state !== 'READY') return undefined;
    let active = true;
    void restoreSession().finally(() => { if (active) setSessionReady(true); });
    return () => { active = false; };
  }, [setupStatus?.state]);

  useEffect(() => {
    const syncSession = (event: StorageEvent) => {
      if (event.key === 'uvb-session') void useSessionStore.persist.rehydrate();
    };
    window.addEventListener('storage', syncSession);
    return () => window.removeEventListener('storage', syncSession);
  }, []);

  if (setupError) return <div className="loading-screen error"><span className="loading-mark">F</span><p>{setupError}</p><button className="button secondary" onClick={() => void loadSetupStatus()}>重新连接</button></div>;
  if (!setupStatus) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在检查服务器状态</p></div>;
  if (setupStatus.state !== 'READY') return <Suspense fallback={<div className="loading-screen"><span className="loading-mark">F</span><p>正在打开初始化页面</p></div>}><Routes><Route path="/setup" element={<SetupPage status={setupStatus} onStatusChange={setSetupStatus} />} /><Route path="*" element={<Navigate to="/setup" replace />} /></Routes></Suspense>;
  if (!sessionReady) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在恢复登录状态</p></div>;

  return (
    <div className="route-frame">
      <PageErrorBoundary>
        <Suspense fallback={<div className="loading-screen"><span className="loading-mark">F</span><p>正在打开页面</p></div>}>
          <Routes>
            <Route path="/auth/login" element={<AuthRoute><AuthScreen mode="login" /></AuthRoute>} />
            <Route path="/auth/register" element={<AuthRoute><AuthScreen mode="register" /></AuthRoute>} />
            <Route path="/setup" element={<Navigate to={token ? '/projects' : '/auth/login'} replace />} />
            <Route path="/projects" element={<ProtectedRoute><PortalPage view="projects" /></ProtectedRoute>} />
            <Route path="/assets" element={<ProtectedRoute><PortalPage view="assets" /></ProtectedRoute>} />
            <Route path="/skills" element={<ProtectedRoute><PortalPage view="skills" /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute><PortalPage view="settings" /></ProtectedRoute>} />
            <Route path="/projects/:projectId/canvas" element={<ProtectedRoute><CanvasPage /></ProtectedRoute>} />
            <Route path="/projects/:projectId/canvases/:canvasId" element={<ProtectedRoute><CanvasPage /></ProtectedRoute>} />
            <Route path="*" element={<Navigate to={token ? '/projects' : '/auth/login'} replace />} />
          </Routes>
        </Suspense>
      </PageErrorBoundary>
    </div>
  );
}
