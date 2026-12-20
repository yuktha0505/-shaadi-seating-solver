import { UserManager, WebStorageStateStore, type UserManagerSettings } from 'oidc-client-ts'

export interface CognitoAuthConfig {
  authEnabled: boolean
  region: string
  userPoolId: string
  authority: string
  cognitoDomain: string
  clientId: string
  redirectUri: string
  logoutUri: string
  scopes: string
  configErrors: string[]
}

export interface AuthEnvSource {
  VITE_AUTH_ENABLED?: string
  VITE_COGNITO_REGION?: string
  VITE_COGNITO_USER_POOL_ID?: string
  VITE_COGNITO_AUTHORITY?: string
  VITE_COGNITO_DOMAIN?: string
  VITE_COGNITO_CLIENT_ID?: string
  VITE_COGNITO_REDIRECT_URI?: string
  VITE_COGNITO_LOGOUT_URI?: string
  VITE_COGNITO_SCOPES?: string
}

function defaultOriginUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/`
  }
  return 'http://127.0.0.1:5173/'
}

function inferRegionFromPoolId(poolId: string): string {
  const idx = poolId.indexOf('_')
  if (idx > 0) {
    return poolId.slice(0, idx).trim()
  }
  return ''
}

export function readCognitoAuthConfig(
  env: AuthEnvSource = import.meta.env as unknown as AuthEnvSource,
): CognitoAuthConfig {
  const rawEnabled = (env.VITE_AUTH_ENABLED ?? '').trim().toLowerCase()
  const authEnabled = rawEnabled === 'true'

  const userPoolId = (env.VITE_COGNITO_USER_POOL_ID ?? '').trim()
  const explicitRegion = (env.VITE_COGNITO_REGION ?? '').trim()
  const region = explicitRegion || inferRegionFromPoolId(userPoolId)
  const explicitAuthority = (env.VITE_COGNITO_AUTHORITY ?? '').trim().replace(/\/+$/, '')
  const authority =
    explicitAuthority ||
    (region && userPoolId
      ? `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`
      : '')

  const cognitoDomain = (env.VITE_COGNITO_DOMAIN ?? '').trim().replace(/\/+$/, '')
  const clientId = (env.VITE_COGNITO_CLIENT_ID ?? '').trim()
  const fallbackOrigin = defaultOriginUrl()
  const redirectUri = (env.VITE_COGNITO_REDIRECT_URI ?? '').trim() || fallbackOrigin
  const logoutUri = (env.VITE_COGNITO_LOGOUT_URI ?? '').trim() || redirectUri
  const scopes = (env.VITE_COGNITO_SCOPES ?? '').trim() || 'openid email profile'

  const configErrors: string[] = []
  if (authEnabled) {
    if (!authority) {
      configErrors.push('VITE_COGNITO_USER_POOL_ID (and VITE_COGNITO_REGION)')
    }
    if (!cognitoDomain) {
      configErrors.push('VITE_COGNITO_DOMAIN')
    } else if (!/^https:\/\//i.test(cognitoDomain)) {
      configErrors.push('VITE_COGNITO_DOMAIN must use https://')
    }
    if (!clientId) {
      configErrors.push('VITE_COGNITO_CLIENT_ID')
    }
  }

  return {
    authEnabled,
    region,
    userPoolId,
    authority,
    cognitoDomain,
    clientId,
    redirectUri,
    logoutUri,
    scopes,
    configErrors,
  }
}

export function buildCognitoLogoutUrl(config: CognitoAuthConfig): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    logout_uri: config.logoutUri,
  })
  return `${config.cognitoDomain}/logout?${params.toString()}`
}

export function createCognitoUserManager(config: CognitoAuthConfig): UserManager {
  const storage =
    typeof window !== 'undefined' && window.sessionStorage
      ? new WebStorageStateStore({ store: window.sessionStorage })
      : undefined

  const settings: UserManagerSettings = {
    authority: config.authority,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: config.scopes,
    automaticSilentRenew: true,
    loadUserInfo: false,
    ...(storage ? { userStore: storage, stateStore: storage } : {}),
    metadata: {
      issuer: config.authority,
      authorization_endpoint: `${config.cognitoDomain}/oauth2/authorize`,
      token_endpoint: `${config.cognitoDomain}/oauth2/token`,
      end_session_endpoint: buildCognitoLogoutUrl(config),
    },
  }

  return new UserManager(settings)
}
