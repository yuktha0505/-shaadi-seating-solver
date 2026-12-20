import { AlertCircle, Lock, RefreshCw, ShieldCheck } from 'lucide-react'
import { Layout } from './components/Layout'
import { AuthProvider, useAuth } from './context/AuthContext'
import { SeatingProvider, useSeating } from './context/SeatingContext'
import { ColdWavePage } from './pages/ColdWavePage'
import { DashboardPage } from './pages/DashboardPage'
import { ExportPage } from './pages/ExportPage'
import { GuestManagementPage } from './pages/GuestManagementPage'
import { OptimizationResultsPage } from './pages/OptimizationResultsPage'
import { RsvpReoptimizationPage } from './pages/RsvpReoptimizationPage'
import { SeatingChartPage } from './pages/SeatingChartPage'
import { VenueConfigPage } from './pages/VenueConfigPage'

function PageRouter() {
  const { activePage } = useSeating()

  switch (activePage) {
    case 'dashboard':
      return <DashboardPage />
    case 'venue':
      return <VenueConfigPage />
    case 'guests':
      return <GuestManagementPage />
    case 'chart':
      return <SeatingChartPage />
    case 'results':
      return <OptimizationResultsPage />
    case 'rsvp':
      return <RsvpReoptimizationPage />
    case 'cold-wave':
      return <ColdWavePage />
    case 'export':
      return <ExportPage />
  }
}

export function AuthGate() {
  const {
    authEnabled,
    status,
    isAuthenticated,
    authError,
    configErrors,
    login,
    clearAuthError,
  } = useAuth()

  if (!authEnabled || isAuthenticated) {
    return (
      <Layout>
        <PageRouter />
      </Layout>
    )
  }

  if (status === 'loading') {
    return (
      <div
        data-testid="auth-loading-screen"
        className="min-h-screen bg-[#FAF7F2] text-[#241E1C] flex items-center justify-center px-4"
      >
        <div className="w-full max-w-md rounded-2xl border border-[#E2D7C5] bg-white p-8 shadow-xs text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#F7ECEE] text-[#6B1D2F]">
            <RefreshCw className="h-6 w-6 animate-spin" />
          </div>
          <h1 className="font-serif text-2xl font-bold">
            Verifying Organizer Session
          </h1>
          <p className="text-sm text-[#635854]">
            Completing Amazon Cognito sign-in and checking active credentials...
          </p>
        </div>
      </div>
    )
  }

  if (status === 'config_error') {
    return (
      <div
        data-testid="auth-config-error-screen"
        className="min-h-screen bg-[#FAF7F2] text-[#241E1C] flex items-center justify-center px-4"
      >
        <div className="w-full max-w-lg rounded-2xl border border-red-300 bg-white p-8 shadow-xs space-y-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-6 w-6 text-red-700 shrink-0 mt-0.5" />
            <div>
              <h1 className="font-serif text-2xl font-bold text-red-950">
                Authentication Configuration Required
              </h1>
              <p className="mt-1 text-sm text-[#635854]">
                Cognito authentication is enabled (`VITE_AUTH_ENABLED=true`),
                but required frontend environment variables are missing or
                invalid.
              </p>
            </div>
          </div>
          {configErrors.length > 0 && (
            <ul className="list-disc pl-5 text-xs font-mono text-red-900 space-y-1">
              {configErrors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      data-testid="auth-signin-screen"
      className="min-h-screen bg-[#FAF7F2] text-[#241E1C] flex items-center justify-center px-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E2D7C5] bg-white p-8 shadow-xs space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#6B1D2F] text-[#FBF5E8] font-serif font-bold text-xl shadow-xs">
            S
          </div>
          <div>
            <h1 className="font-serif text-2xl font-bold tracking-tight text-[#241E1C]">
              Shaadi Seating Solver
            </h1>
            <p className="text-xs font-medium text-[#B68D40]">
              Winter Comfort Optimizer
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#241E1C]">
            <ShieldCheck className="h-4 w-4 text-[#6B1D2F]" />
            Organizer Sign-In Required
          </div>
          <p className="text-xs text-[#635854] leading-relaxed">
            Sign in with your Amazon Cognito organizer account to manage event
            venues, guests, RSVP reoptimization, Cold Wave proposals, and
            private S3 exports.
          </p>
        </div>

        {authError && (
          <div
            role="alert"
            className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start justify-between gap-2"
          >
            <span>{authError}</span>
            <button
              type="button"
              onClick={clearAuthError}
              className="underline font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => void login()}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#4F1321] transition-colors"
        >
          <Lock className="h-4 w-4" />
          Sign in with Cognito
        </button>
      </div>
    </div>
  )
}

export function App() {
  return (
    <AuthProvider>
      <SeatingProvider>
        <AuthGate />
      </SeatingProvider>
    </AuthProvider>
  )
}

export default App
