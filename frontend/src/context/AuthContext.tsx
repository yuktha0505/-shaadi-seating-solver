import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { User, UserManager } from 'oidc-client-ts'
import { configureApiAuth } from '../api/client'
import {
  buildCognitoLogoutUrl,
  createCognitoUserManager,
  readCognitoAuthConfig,
  type CognitoAuthConfig,
} from '../config/authConfig'

export type AuthStatus =
  | 'loading'
  | 'authenticated'
  | 'unauthenticated'
  | 'config_error'

export interface AuthUser {
  sub: string
  email?: string
  username?: string
  displayLabel: string
}

export interface AuthManagerAdapter {
  getUser: () => Promise<User | null>
  signinRedirect: () => Promise<void>
  signinRedirectCallback: (url?: string) => Promise<User>
  signinSilent: () => Promise<User | null>
  removeUser: () => Promise<void>
  revokeTokens?: (types?: Array<'access_token' | 'refresh_token'>) => Promise<void>
  clearStaleState?: () => Promise<void>
  events: UserManager['events']
}

export interface AuthContextValue {
  authEnabled: boolean
  authReady: boolean
  status: AuthStatus
  isAuthenticated: boolean
  user: AuthUser | null
  authError: string | null
  configErrors: string[]
  login: () => Promise<void>
  logout: () => Promise<void>
  getAccessToken: () => Promise<string | null>
  clearAuthError: () => void
}

const TOKEN_EXPIRY_BUFFER_SECONDS = 30

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

function extractAuthUser(oidcUser: User | null): AuthUser | null {
  if (!oidcUser || !oidcUser.access_token) return null
  const profile = oidcUser.profile as Record<string, unknown> | undefined
  const rawSub = typeof profile?.sub === 'string' ? profile.sub.trim() : ''
  if (!rawSub) return null

  const email =
    typeof profile?.email === 'string' && profile.email.trim()
      ? profile.email.trim()
      : undefined
  const rawUsername =
    typeof profile?.['cognito:username'] === 'string'
      ? profile['cognito:username']
      : typeof profile?.preferred_username === 'string'
        ? profile.preferred_username
        : undefined
  const username = rawUsername?.trim() ? rawUsername.trim() : undefined

  return {
    sub: rawSub,
    email,
    username,
    displayLabel: email ?? username ?? rawSub,
  }
}

function isTokenExpired(oidcUser: User): boolean {
  if (oidcUser.expired === true) return true
  if (typeof oidcUser.expires_at === 'number') {
    const nowSeconds = Math.floor(Date.now() / 1000)
    return oidcUser.expires_at <= nowSeconds
  }
  return false
}

function isTokenExpiringSoon(oidcUser: User): boolean {
  if (isTokenExpired(oidcUser)) return true
  if (typeof oidcUser.expires_at === 'number') {
    const nowSeconds = Math.floor(Date.now() / 1000)
    return oidcUser.expires_at - nowSeconds <= TOKEN_EXPIRY_BUFFER_SECONDS
  }
  return false
}

interface ParsedOAuthCallback {
  hasAuthResponse: boolean
  oauthError: string | null
  callbackKey: string
}

function parseOAuthCallbackParams(href: string): ParsedOAuthCallback {
  try {
    const parsed = new URL(href, 'http://127.0.0.1')
    const params = parsed.searchParams
    const code = params.get('code')
    const state = params.get('state')
    const error = params.get('error')
    const errorDescription = params.get('error_description')
    const basePath = `${parsed.origin}${parsed.pathname}`

    if (error) {
      return {
        hasAuthResponse: true,
        oauthError: errorDescription
          ? `${error}: ${errorDescription}`
          : `Cognito sign-in failed (${error}).`,
        callbackKey: `${basePath}|error:${error}|state:${state ?? ''}|desc:${errorDescription ?? ''}`,
      }
    }
    const hasCodeAndState = Boolean(code && state)
    return {
      hasAuthResponse: hasCodeAndState,
      oauthError: null,
      callbackKey: hasCodeAndState
        ? `${basePath}|code:${code}|state:${state}`
        : '',
    }
  } catch {
    return { hasAuthResponse: false, oauthError: null, callbackKey: '' }
  }
}

type CallbackOutcome =
  | { kind: 'success'; user: User }
  | { kind: 'oauth_error'; error: string }

const managerInFlightCallbacks = new WeakMap<
  AuthManagerAdapter,
  Map<string, Promise<CallbackOutcome>>
>()

function deduplicateOAuthCallback(
  manager: AuthManagerAdapter,
  href: string,
  parsed: ParsedOAuthCallback,
): Promise<CallbackOutcome> {
  let managerMap = managerInFlightCallbacks.get(manager)
  if (!managerMap) {
    managerMap = new Map<string, Promise<CallbackOutcome>>()
    managerInFlightCallbacks.set(manager, managerMap)
  }

  const existing = managerMap.get(parsed.callbackKey)
  if (existing) {
    return existing
  }

  const exchangePromise: Promise<CallbackOutcome> = (async () => {
    if (parsed.oauthError) {
      await Promise.resolve()
      return { kind: 'oauth_error' as const, error: parsed.oauthError }
    }
    const completedUser = await manager.signinRedirectCallback(href)
    return { kind: 'success' as const, user: completedUser }
  })().finally(() => {
    managerMap.delete(parsed.callbackKey)
    stripOAuthCallbackQueryParams()
  })

  managerMap.set(parsed.callbackKey, exchangePromise)
  return exchangePromise
}

function stripOAuthCallbackQueryParams(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  try {
    const url = new URL(window.location.href)
    let modified = false
    for (const key of ['code', 'state', 'error', 'error_description']) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key)
        modified = true
      }
    }
    if (modified) {
      const nextUrl = `${url.pathname}${url.search}${url.hash}`
      window.history.replaceState({}, document.title, nextUrl)
    }
  } catch {
    // Ignore URL cleanup failures in restricted test environments
  }
}

const DEFAULT_DISABLED_AUTH: AuthContextValue = {
  authEnabled: false,
  authReady: true,
  status: 'unauthenticated',
  isAuthenticated: true,
  user: null,
  authError: null,
  configErrors: [],
  login: async () => undefined,
  logout: async () => undefined,
  getAccessToken: async () => null,
  clearAuthError: () => undefined,
}

export interface AuthProviderProps {
  children: ReactNode
  config?: CognitoAuthConfig
  userManager?: AuthManagerAdapter
  onRedirectUrl?: (url: string) => void
}

export function AuthProvider({
  children,
  config: configOverride,
  userManager: managerOverride,
  onRedirectUrl,
}: AuthProviderProps) {
  const config = useMemo(
    () => configOverride ?? readCognitoAuthConfig(),
    [configOverride],
  )

  const manager = useMemo<AuthManagerAdapter | null>(() => {
    if (!config.authEnabled || config.configErrors.length > 0) {
      return null
    }
    return managerOverride ?? createCognitoUserManager(config)
  }, [config, managerOverride])

  const [status, setStatus] = useState<AuthStatus>(() => {
    if (!config.authEnabled) return 'unauthenticated'
    if (config.configErrors.length > 0) return 'config_error'
    return 'loading'
  })
  const [user, setUser] = useState<AuthUser | null>(null)
  const [authError, setAuthError] = useState<string | null>(() =>
    config.authEnabled && config.configErrors.length > 0
      ? `Missing Cognito configuration: ${config.configErrors.join(', ')}`
      : null,
  )

  const silentRefreshPromiseRef = useRef<Promise<string | null> | null>(null)
  const unauthorizedHandlingRef = useRef(false)

  const clearSessionState = useCallback((message?: string) => {
    setUser(null)
    setStatus('unauthenticated')
    if (message) {
      setAuthError(message)
    }
  }, [])

  const applyAuthenticatedUser = useCallback(
    (oidcUser: User | null): AuthUser | null => {
      const extracted = extractAuthUser(oidcUser)
      if (!extracted) {
        return null
      }
      unauthorizedHandlingRef.current = false
      setUser(extracted)
      setStatus('authenticated')
      setAuthError(null)
      return extracted
    },
    [],
  )

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    if (!config.authEnabled) return null
    if (!manager) return null

    const current = await manager.getUser()
    if (!current || !current.access_token || !extractAuthUser(current)) {
      clearSessionState()
      return null
    }

    const expired = isTokenExpired(current)
    const hasRefreshToken = Boolean(current.refresh_token)

    // Without a refresh token, honor a valid access token even inside the 30s refresh buffer
    if (!hasRefreshToken) {
      if (!expired) {
        return current.access_token
      }
      await manager.removeUser().catch(() => undefined)
      clearSessionState('Your session has expired. Please sign in again.')
      return null
    }

    if (!isTokenExpiringSoon(current)) {
      return current.access_token
    }

    if (!silentRefreshPromiseRef.current) {
      silentRefreshPromiseRef.current = (async () => {
        try {
          const renewed = await manager.signinSilent()
          if (
            renewed &&
            renewed.access_token &&
            !isTokenExpired(renewed) &&
            extractAuthUser(renewed)
          ) {
            applyAuthenticatedUser(renewed)
            return renewed.access_token
          }
        } catch {
          // Fall through to session reset below
        }
        await manager.removeUser().catch(() => undefined)
        clearSessionState('Your session has expired. Please sign in again.')
        return null
      })().finally(() => {
        silentRefreshPromiseRef.current = null
      })
    }

    return silentRefreshPromiseRef.current
  }, [applyAuthenticatedUser, clearSessionState, config.authEnabled, manager])

  const handleUnauthorized = useCallback(
    async (detail?: string) => {
      if (!config.authEnabled || unauthorizedHandlingRef.current) return
      unauthorizedHandlingRef.current = true
      try {
        if (manager) {
          await manager.removeUser().catch(() => undefined)
        }
        clearSessionState(
          detail || 'Your session is missing or expired. Sign in again to continue.',
        )
      } finally {
        unauthorizedHandlingRef.current = false
      }
    },
    [clearSessionState, config.authEnabled, manager],
  )

  useEffect(() => {
    if (!config.authEnabled) {
      configureApiAuth(null)
      return
    }
    configureApiAuth({
      isAuthEnabled: () => true,
      getAccessToken,
      onUnauthorized: handleUnauthorized,
    })
    return () => {
      configureApiAuth(null)
    }
  }, [config.authEnabled, getAccessToken, handleUnauthorized])

  useEffect(() => {
    if (!config.authEnabled) {
      setStatus('unauthenticated')
      setUser(null)
      setAuthError(null)
      return
    }
    if (config.configErrors.length > 0 || !manager) {
      setStatus('config_error')
      setUser(null)
      setAuthError(
        `Missing Cognito configuration: ${config.configErrors.join(', ')}`,
      )
      return
    }

    let cancelled = false
    setStatus('loading')

    const onUserLoaded = (loaded: User) => {
      if (cancelled) return
      if (!applyAuthenticatedUser(loaded)) {
        clearSessionState('Authenticated token is missing a valid user subject.')
      }
    }

    const onUserUnloaded = () => {
      if (cancelled) return
      clearSessionState()
    }

    const onAccessTokenExpired = () => {
      if (cancelled) return
      void getAccessToken()
    }

    const onSilentRenewError = () => {
      if (cancelled) return
      void (async () => {
        const current = await manager.getUser().catch(() => null)
        if (cancelled) return
        if (current && !isTokenExpired(current) && !current.refresh_token) {
          return
        }
        await manager.removeUser().catch(() => undefined)
        if (!cancelled) {
          clearSessionState('Your session expired and could not be renewed. Sign in again.')
        }
      })()
    }

    manager.events.addUserLoaded(onUserLoaded)
    manager.events.addUserUnloaded(onUserUnloaded)
    manager.events.addAccessTokenExpired(onAccessTokenExpired)
    manager.events.addSilentRenewError(onSilentRenewError)

    void (async () => {
      try {
        const href =
          typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1/'
        const parsedCallback = parseOAuthCallbackParams(href)

        if (parsedCallback.hasAuthResponse) {
          const outcome = await deduplicateOAuthCallback(
            manager,
            href,
            parsedCallback,
          )
          if (cancelled) return
          if (outcome.kind === 'oauth_error') {
            clearSessionState(outcome.error)
            return
          }
          if (!applyAuthenticatedUser(outcome.user)) {
            await manager.removeUser().catch(() => undefined)
            clearSessionState('Sign-in response did not include a valid Cognito subject.')
          }
          return
        }

        const existing = await manager.getUser()
        if (cancelled) return
        if (existing) {
          const expired = isTokenExpired(existing)
          const hasRefresh = Boolean(existing.refresh_token)

          if (!hasRefresh && !expired && applyAuthenticatedUser(existing)) {
            return
          }

          if (
            hasRefresh &&
            !isTokenExpiringSoon(existing) &&
            applyAuthenticatedUser(existing)
          ) {
            return
          }

          if (hasRefresh) {
            try {
              const renewed = await manager.signinSilent()
              if (cancelled) return
              if (
                renewed &&
                !isTokenExpired(renewed) &&
                applyAuthenticatedUser(renewed)
              ) {
                return
              }
            } catch {
              // Fall through to clean unauthenticated state
            }
          }

          await manager.removeUser().catch(() => undefined)
          if (!cancelled) {
            clearSessionState('Your previous session has expired. Please sign in again.')
          }
          return
        }

        if (!cancelled) {
          clearSessionState()
        }
      } catch (err) {
        if (!cancelled) {
          await manager.removeUser().catch(() => undefined)
          clearSessionState(
            err instanceof Error
              ? err.message
              : 'Unable to complete authentication initialization.',
          )
        }
      }
    })()

    return () => {
      cancelled = true
      manager.events.removeUserLoaded(onUserLoaded)
      manager.events.removeUserUnloaded(onUserUnloaded)
      manager.events.removeAccessTokenExpired(onAccessTokenExpired)
      manager.events.removeSilentRenewError(onSilentRenewError)
    }
  }, [
    applyAuthenticatedUser,
    clearSessionState,
    config.authEnabled,
    config.configErrors,
    getAccessToken,
    manager,
  ])

  const login = useCallback(async () => {
    if (!config.authEnabled || !manager) return
    setAuthError(null)
    await manager.clearStaleState?.().catch(() => undefined)
    await manager.signinRedirect()
  }, [config.authEnabled, manager])

  const logout = useCallback(async () => {
    if (!config.authEnabled || !manager) return
    if (manager.revokeTokens) {
      await manager.revokeTokens(['refresh_token']).catch(() => undefined)
    }
    await manager.removeUser().catch(() => undefined)
    clearSessionState()
    const logoutUrl = buildCognitoLogoutUrl(config)
    if (onRedirectUrl) {
      onRedirectUrl(logoutUrl)
    } else if (typeof window !== 'undefined' && window.location?.assign) {
      window.location.assign(logoutUrl)
    }
  }, [clearSessionState, config, manager, onRedirectUrl])

  const clearAuthError = useCallback(() => {
    setAuthError(null)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      authEnabled: config.authEnabled,
      authReady: status !== 'loading',
      status,
      isAuthenticated: !config.authEnabled || status === 'authenticated',
      user: config.authEnabled ? user : null,
      authError,
      configErrors: config.configErrors,
      login,
      logout,
      getAccessToken,
      clearAuthError,
    }),
    [
      authError,
      clearAuthError,
      config.authEnabled,
      config.configErrors,
      getAccessToken,
      login,
      logout,
      status,
      user,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useOptionalAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    const fallbackConfig = readCognitoAuthConfig()
    if (fallbackConfig.authEnabled) {
      throw new Error('AuthProvider is required when VITE_AUTH_ENABLED=true.')
    }
    return DEFAULT_DISABLED_AUTH
  }
  return ctx
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider')
  }
  return ctx
}
