import { DatabaseSync } from 'node:sqlite'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { loadConfigFromEnv } from './env-config.ts'
import { createWorkspaceStore } from './workspace-store.ts'

const config = loadConfigFromEnv(process.env)

// Backward compatibility: if the two static env tokens are present, they become
// the hook key and deck key of one implicit pre-seeded workspace, so an existing
// deployment keeps working with the exact tokens already in its .env. Absent —
// the mint-only hosted case — the store starts empty and workspaces arrive via
// the mint endpoints.
// With SLOPDECK_DB_PATH set, the store opens a file on the mounted volume so
// workspaces survive a restart/redeploy; unset, it falls back to an in-memory
// database (the default `createWorkspaceStore()` uses) that a restart wipes.
const workspaceStore = createWorkspaceStore(
  config.dbPath !== undefined ? { db: new DatabaseSync(config.dbPath) } : {},
)
if (config.hookToken !== undefined && config.deckToken !== undefined) {
  workspaceStore.seedWorkspace(config.hookToken, config.deckToken)
}

const { app, sweepExpired } = createApp({
  workspaceStore,
  alerts: { thresholdMs: config.alertThresholdMs },
  questionTimeoutMs: config.questionTimeoutMs,
  mint: {
    local: config.localMint,
    ...(config.hostedMint !== undefined
      ? {
          hostedRateLimit: config.hostedMint.rateLimit,
          maxWorkspaces: config.hostedMint.maxWorkspaces,
        }
      : {}),
  },
})

// Ephemeral sweep: while hosted mint is on, periodically drop anonymous
// workspaces idle past the TTL — both the store row and the in-memory runtime.
// `touch` (on ingest and stream) keeps active ones alive, so only genuinely
// abandoned/abusive workspaces are collected.
if (config.hostedMint !== undefined) {
  const ttl = config.hostedMint.ephemeralTtlMs
  const sweep = setInterval(() => sweepExpired(Date.now() - ttl), ttl)
  // Don't let the sweep timer hold the process open on shutdown.
  sweep.unref()
}

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`slopdeck gateway listening on :${info.port}`)
})
