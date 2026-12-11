import { Suspense, lazy, useEffect } from 'react'
import { Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import { Layout } from 'antd'
import { Icon, SkeletonGrid } from './ui'
import { t } from './i18n'
import { useProjectStore } from './store/useProjectStore'
import './styles/motion-pages.css'
import HomePage from './pages/HomePage'
import SettingsReturnListener from './features/studio/SettingsReturnListener'
import KeyGuidePrompt from './features/settings/KeyGuidePrompt'
import QuitGuard from './features/studio/quitGuard'
import KeepAwakeGuard from './features/studio/KeepAwakeGuard'
import BackendCrashBanner from './desktop/BackendCrashBanner'
import { startKeyGuideWatch } from './features/settings/keyGuideWatch'
import { refreshSponsorPromo, startSponsorPromoWatch } from './features/settings/sponsorPromoWatch'
import Header from './components/Header'
import { UpdateProvider } from './desktop/UpdatePrompt'
import { ToastHost } from './ui/ToastHost'
import { trackPageview } from './analytics/posthog'
import { startWorkflowObserver } from './analytics/observer'

const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'))
const PublishClipPage = lazy(() => import('./pages/PublishClipPage'))
const PublishListPage = lazy(() => import('./pages/PublishListPage'))
const PublishWeekPage = lazy(() => import('./pages/PublishWeekPage'))
const ImportReview = lazy(() => import('./features/studio/ImportReview'))
const StudioEditor = lazy(() => import('./features/studio/StudioEditor'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))

const { Content } = Layout

function RouteFallback() {
  return (
    <div className="ac-page" style={{ paddingTop: 40 }}>
      <SkeletonGrid count={3} variant="project" />
    </div>
  )
}

// HashRouter 下手动上报 pageview（init 时已关闭自动 pageview）。桌面 webview 在 trackPageview 里跳过。
function usePageviewTracking() {
  const location = useLocation()
  useEffect(() => {
    trackPageview(location.pathname + location.search)
  }, [location.pathname, location.search])
}

function SponsorPromoHost() {
  const location = useLocation()
  useEffect(() => startSponsorPromoWatch(), [])
  useEffect(() => {
    if (location.pathname === '/settings') void refreshSponsorPromo('settings')
  }, [location.pathname])
  return null
}

function MobileBottomNav() {
  const location = useLocation()
  const navigate = useNavigate()
  const projects = useProjectStore((s) => s.projects)
  const isHome = location.pathname === '/'
  const isSettings = location.pathname === '/settings'
  const isStudio = !isHome && !isSettings

  const openStudio = () => {
    const projectMatch = location.pathname.match(/^\/project\/([^/]+)/)
    if (projectMatch?.[1]) {
      navigate(`/project/${projectMatch[1]}`)
      return
    }
    if (projects.length > 0) {
      navigate(`/project/${projects[0].id}`)
      return
    }
    navigate('/')
  }

  return (
    <nav className="ac-mobile-nav" aria-label={t('项目')}>
      <button
        type="button"
        className="ac-mobile-nav-item"
        aria-current={isHome ? 'page' : undefined}
        onClick={() => navigate('/')}
      >
        <Icon.Home size={18} />
        <span>{t('项目')}</span>
      </button>
      <button
        type="button"
        className="ac-mobile-nav-item"
        aria-current={isStudio ? 'page' : undefined}
        onClick={openStudio}
      >
        <Icon.Film size={18} />
        <span>{t('studio.workbench.view_studio')}</span>
      </button>
      <button
        type="button"
        className="ac-mobile-nav-item"
        aria-current={isSettings ? 'page' : undefined}
        onClick={() => navigate('/settings')}
      >
        <Icon.Settings size={18} />
        <span>{t('设置')}</span>
      </button>
    </nav>
  )
}

function App() {
  console.log('🎬 App组件已加载');
  const location = useLocation()
  usePageviewTracking()
  useEffect(() => startWorkflowObserver(), [])
  useEffect(() => startKeyGuideWatch(), [])
  const inStudioWorkbench = /^\/project\/[^/]+\/studio(\/[^/]+)?$/.test(location.pathname) && !new URLSearchParams(location.search).get('publish')

  return (
    <UpdateProvider>
      <Layout style={{ position: 'relative', minHeight: '100vh' }}>
        <div className="ac-ambient-orbs" aria-hidden="true">
          <div className="ac-ambient-orb ac-ambient-orb--primary" />
          <div className="ac-ambient-orb ac-ambient-orb--secondary" />
          <div className="ac-ambient-orb ac-ambient-orb--tertiary" />
        </div>
        {!inStudioWorkbench && <Header />}
        <SponsorPromoHost />
        <SettingsReturnListener />
        <KeyGuidePrompt />
        <QuitGuard />
        <KeepAwakeGuard />
        <BackendCrashBanner />
        <ToastHost />
        <Content style={{ position: 'relative', zIndex: 1 }}>
          <Suspense fallback={<RouteFallback />}>
            <div key={location.pathname} className="ac-route-stage">
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/import/:id" element={<ImportReview />} />
                <Route path="/project/:id/studio" element={<StudioEditor />} />
                <Route path="/project/:id/studio/:draftId" element={<StudioEditor />} />
                <Route path="/project/:id/publish/week" element={<PublishWeekPage />} />
                <Route path="/project/:id/publish/:clipId" element={<PublishClipPage />} />
                <Route path="/project/:id/publish" element={<PublishListPage />} />
                <Route path="/project/:id" element={<ProjectDetailPage />} />
                <Route path="/settings" element={<SettingsPage />} />
              </Routes>
            </div>
          </Suspense>
        </Content>
        {!inStudioWorkbench && <MobileBottomNav />}
      </Layout>
    </UpdateProvider>
  )
}

export default App
