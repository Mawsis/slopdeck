import { DEFAULT_ALERT_THRESHOLD_MS } from '../pwa/deck-reducer.js'
import { DEFAULT_QUESTION_TIMEOUT_MS } from './question-routes.ts'

export type HostedMintConfig = {
  readonly rateLimit: { readonly max: number; readonly windowMs: number }
  /** Inactivity window after which an unclaimed anonymous workspace is swept. */
  readonly ephemeralTtlMs: number
  /**
   * Global ceiling on live workspaces. Beyond it the public mint endpoint
   * returns 503 instead of letting a traffic spike exhaust the host. Always
   * present while hosted mint is on — an operator who sets nothing else still
   * gets the protection.
   */
  readonly maxWorkspaces: number
}

export type GatewayConfig = {
  /**
   * Legacy static tokens. Absent → a mint-only gateway that seeds no compat
   * workspace; present (both) → seeded as one implicit workspace's hook/deck
   * keys for backward compatibility.
   */
  readonly hookToken: string | undefined
  readonly deckToken: string | undefined
  readonly port: number
  readonly alertThresholdMs: number
  readonly questionTimeoutMs: number
  /** Absent → hosted (public) mint disabled; only local mint and any seeded workspace. */
  readonly hostedMint: HostedMintConfig | undefined
  /** The ungated `/api/mint/local` route; off unless the local install opts in. */
  readonly localMint: boolean
  /**
   * Absolute path to the SQLite file backing the workspace store. Absent →
   * an in-memory database that a restart wipes (fine for tests and ephemeral
   * runs); a hosted deploy sets this to a file on a mounted volume so
   * workspaces survive `docker compose up -d --build`.
   */
  readonly dbPath: string | undefined
}

const DEFAULT_MINT_RATE_MAX = 10
const DEFAULT_MINT_RATE_WINDOW_MS = 60_000
const DEFAULT_EPHEMERAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
/**
 * Comfortably above any plausible honest load for a single hosted gateway, and
 * far below what would exhaust its memory — the ceiling is a backstop against a
 * spike, not a product limit an ordinary user should ever meet.
 */
const DEFAULT_MAX_WORKSPACES = 1_000

/** Present hosted-mint config only when explicitly opted in; else undefined. */
function loadHostedMint(env: Record<string, string | undefined>): HostedMintConfig | undefined {
  const flag = env.SLOPDECK_HOSTED_MINT
  if (flag === undefined || flag === '' || flag === '0') return undefined
  return {
    rateLimit: {
      max: loadMillisVar(env, 'SLOPDECK_MINT_RATE_MAX', DEFAULT_MINT_RATE_MAX),
      windowMs: loadMillisVar(env, 'SLOPDECK_MINT_RATE_WINDOW_MS', DEFAULT_MINT_RATE_WINDOW_MS),
    },
    ephemeralTtlMs: loadMillisVar(env, 'SLOPDECK_EPHEMERAL_TTL_MS', DEFAULT_EPHEMERAL_TTL_MS),
    maxWorkspaces: loadCountVar(env, 'SLOPDECK_MAX_WORKSPACES', DEFAULT_MAX_WORKSPACES),
  }
}

const DEFAULT_PORT = 8484

function loadMillisVar(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const millis = Number(raw)
  if (!Number.isSafeInteger(millis) || millis < 1) {
    throw new Error(`${name} must be a positive integer of milliseconds, got ${raw}`)
  }
  return millis
}

/** A positive whole count — same shape as `loadMillisVar`, but not a duration. */
function loadCountVar(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const count = Number(raw)
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`${name} must be a positive integer, got ${raw}`)
  }
  return count
}

export function loadConfigFromEnv(env: Record<string, string | undefined>): GatewayConfig {
  // The two static tokens are now optional and all-or-nothing: both present
  // seed the backward-compat workspace; both absent is the normal mint-only
  // hosted case; exactly one is a misconfiguration (a lone token can't form the
  // hook+deck pair a workspace needs).
  const rawHook = env.SLOPDECK_HOOK_TOKEN
  const rawDeck = env.SLOPDECK_DECK_TOKEN
  const hasHook = rawHook !== undefined && rawHook !== ''
  const hasDeck = rawDeck !== undefined && rawDeck !== ''
  if (hasHook !== hasDeck) {
    throw new Error(
      `set both SLOPDECK_HOOK_TOKEN and SLOPDECK_DECK_TOKEN or neither — missing ${
        hasHook ? 'SLOPDECK_DECK_TOKEN' : 'SLOPDECK_HOOK_TOKEN'
      }`,
    )
  }
  const hookToken = hasHook ? rawHook : undefined
  const deckToken = hasDeck ? rawDeck : undefined
  if (hookToken !== undefined && hookToken === deckToken) {
    throw new Error('SLOPDECK_HOOK_TOKEN and SLOPDECK_DECK_TOKEN are identical — scopes must use distinct tokens')
  }

  const rawPort = env.PORT
  const port = rawPort === undefined || rawPort === '' ? DEFAULT_PORT : Number.parseInt(rawPort, 10)
  if (Number.isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a number between 1 and 65535, got ${rawPort}`)
  }

  return {
    hookToken,
    deckToken,
    port,
    alertThresholdMs: loadMillisVar(env, 'SLOPDECK_ALERT_THRESHOLD_MS', DEFAULT_ALERT_THRESHOLD_MS),
    questionTimeoutMs: loadMillisVar(env, 'SLOPDECK_QUESTION_TIMEOUT_MS', DEFAULT_QUESTION_TIMEOUT_MS),
    hostedMint: loadHostedMint(env),
    localMint: env.SLOPDECK_LOCAL_MINT === '1' || env.SLOPDECK_LOCAL_MINT === 'true',
    dbPath: env.SLOPDECK_DB_PATH === undefined || env.SLOPDECK_DB_PATH === '' ? undefined : env.SLOPDECK_DB_PATH,
  }
}
