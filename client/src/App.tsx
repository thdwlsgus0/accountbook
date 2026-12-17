import { lazy, ReactNode, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import { PageErrorFallback } from './components/ErrorFallbacks';
import { AuthProvider } from './context/AuthContext';
import { HouseholdProvider } from './context/HouseholdContext';
import { ToastProvider } from './context/ToastContext';
import { RequireAuth, RequireHousehold } from './components/ProtectedRoute';
import NavBar from './components/NavBar';
import LoadingScreen from './components/LoadingScreen';
import LoginPage from './pages/LoginPage';
import AuthCallbackPage from './pages/AuthCallbackPage';

// 로그인/콜백 화면은 앱 진입 직후 바로 보여줘야 해서 그냥 묶음(static import)으로 둔다.
// 그 뒤에 있는 "로그인 후에만 보이는" 화면들은 lazy로 분리해서, 처음 접속할 때
// (아직 로그인도 안 한 사람이) 이 페이지들 코드까지 전부 내려받지 않도록 한다.
const HouseholdSetupPage = lazy(() => import('./pages/HouseholdSetupPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const TransactionsPage = lazy(() => import('./pages/TransactionsPage'));
const InsightsPage = lazy(() => import('./pages/InsightsPage'));
const ReportPage = lazy(() => import('./pages/ReportPage'));
const RecurringPage = lazy(() => import('./pages/RecurringPage'));
const BudgetsPage = lazy(() => import('./pages/BudgetsPage'));
const GoalsPage = lazy(() => import('./pages/GoalsPage'));
const HouseholdPage = lazy(() => import('./pages/HouseholdPage'));
const CategoriesPage = lazy(() => import('./pages/CategoriesPage'));

// 페이지마다 에러 경계를 둔다: 한 페이지에서 에러가 나도 내비게이션 바는 그대로 있고, 그 자리에만 에러 화면이 뜬다.
// 다른 페이지로 이동하면(pathname이 바뀌면) 에러 상태를 풀고 새 페이지를 그린다.
function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <>
      <NavBar />
      <main>
        <ErrorBoundary resetKeys={[pathname]} fallback={(props) => <PageErrorFallback {...props} />}>
          <Suspense fallback={<LoadingScreen />}>{children}</Suspense>
        </ErrorBoundary>
      </main>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <HouseholdProvider>
          <ToastProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />

            <Route element={<RequireAuth />}>
              <Route
                path="/setup"
                element={
                  <Layout>
                    <HouseholdSetupPage />
                  </Layout>
                }
              />

              <Route element={<RequireHousehold />}>
                <Route
                  path="/"
                  element={
                    <Layout>
                      <DashboardPage />
                    </Layout>
                  }
                />
                <Route
                  path="/transactions"
                  element={
                    <Layout>
                      <TransactionsPage />
                    </Layout>
                  }
                />
                <Route
                  path="/insights"
                  element={
                    <Layout>
                      <InsightsPage />
                    </Layout>
                  }
                />
                <Route
                  path="/report"
                  element={
                    <Layout>
                      <ReportPage />
                    </Layout>
                  }
                />
                <Route
                  path="/recurring"
                  element={
                    <Layout>
                      <RecurringPage />
                    </Layout>
                  }
                />
                <Route
                  path="/budgets"
                  element={
                    <Layout>
                      <BudgetsPage />
                    </Layout>
                  }
                />
                <Route
                  path="/goals"
                  element={
                    <Layout>
                      <GoalsPage />
                    </Layout>
                  }
                />
                <Route
                  path="/household"
                  element={
                    <Layout>
                      <HouseholdPage />
                    </Layout>
                  }
                />
                <Route
                  path="/categories"
                  element={
                    <Layout>
                      <CategoriesPage />
                    </Layout>
                  }
                />
              </Route>
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </ToastProvider>
        </HouseholdProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
