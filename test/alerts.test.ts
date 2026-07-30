import { describe, expect, it } from 'vitest'
import {
  completionAlert,
  DEFAULT_ALERT_THRESHOLD_MS,
  initialDeckState,
  reduceDeck,
} from '../src/pwa/deck-reducer.js'
import { buildApp, DECK_TOKEN, HOOK_TOKEN } from './helpers.ts'

function post(app: ReturnType<typeof buildApp>['app'], path: string, token: string | undefined, body: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token !== undefined) headers.Authorization = `Bearer ${token}`
  return app.request(path, { method: 'POST', headers, body: JSON.stringify(body) })
}

function hookPayload(hookEventName: 'UserPromptSubmit' | 'Stop') {
  return {
    hook_event_name: hookEventName,
    session_id: 'sess-42',
    cwd: '/Users/mac/Workshop/Personal/my-app',
  }
}

/** An app on a controllable clock. */
function buildAppOnClock(alerts: { thresholdMs?: number } = {}) {
  const clock = { now: 100_000 }
  const { app } = buildApp({ now: () => clock.now, alerts })
  return { app, clock }
}

async function runTurn(
  app: ReturnType<typeof buildApp>['app'],
  clock: { now: number },
  durationMs: number,
) {
  await post(app, '/api/events', HOOK_TOKEN, hookPayload('UserPromptSubmit'))
  clock.now += durationMs
  await post(app, '/api/events', HOOK_TOKEN, hookPayload('Stop'))
}

/**
 * The on-deck alert is the ONLY alert channel (#57): the gateway sends no
 * notification anywhere. What survives is the pure reducer the deck runs to
 * decide whether a completed turn earns a boundary flash and a haptic tap.
 */
describe('on-deck completion alerts', () => {
  /** Replays a turn through the reducer exactly as the deck page does. */
  function alertForTurn(durationMs: number, options: { thresholdMs?: number } = {}) {
    const start = 100_000
    const state = reduceDeck(initialDeckState, {
      type: 'prompt',
      sessionId: 'sess-42',
      title: 'my-app',
      at: start,
    })
    const stop = {
      type: 'stop' as const,
      sessionId: 'sess-42',
      title: 'my-app',
      at: start + durationMs,
    }
    return completionAlert(state, stop, options)
  }

  it('fires for a turn at or past the threshold, carrying the session title and elapsed time', () => {
    const alert = alertForTurn(60_000)

    expect(alert).not.toBeNull()
    expect(alert).toMatchObject({ title: 'my-app', elapsedMs: 60_000 })
  })

  it('stays silent for a sub-threshold turn — a short chat turn is not news', () => {
    expect(alertForTurn(3_000)).toBeNull()
  })

  /**
   * #61 lowered the default from 45s to ~10s: with the on-deck flash as the
   * only channel, an alert costs a glance you were already giving. The value is
   * expected to be tuned by feel, so pin it exactly — a drift should surface
   * here as one obvious failure rather than as puzzling churn elsewhere.
   */
  it('defaults to a ~10s threshold, silent just under it and firing just past', () => {
    expect(DEFAULT_ALERT_THRESHOLD_MS).toBe(10_000)
    expect(alertForTurn(DEFAULT_ALERT_THRESHOLD_MS - 1)).toBeNull()
    expect(alertForTurn(DEFAULT_ALERT_THRESHOLD_MS + 1)).not.toBeNull()
  })

  it('honors a configured threshold', () => {
    expect(alertForTurn(10_000, { thresholdMs: 5_000 })).not.toBeNull()
  })

  it('ingests a threshold-crossing stop without any notification machinery', async () => {
    const { app, clock } = buildAppOnClock()

    await post(app, '/api/events', HOOK_TOKEN, hookPayload('UserPromptSubmit'))
    clock.now += 60_000
    const response = await post(app, '/api/events', HOOK_TOKEN, hookPayload('Stop'))

    expect(response.status).toBe(202)
  })
})

/**
 * #57 removed the Web Push subsystem outright — a single process-global
 * registry leaked one workspace's completion titles to every paired deck on
 * the gateway. With no registry there is nothing left to leak through.
 */
describe('push subsystem removal', () => {
  it('no longer exposes a push subscription endpoint', async () => {
    const { app } = buildApp()

    const response = await app.request('/api/push/subscriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${DECK_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.com/sub/1',
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      }),
    })

    expect(response.status).toBe(404)
  })

  it('serves a service worker with no push or notification-click handler', async () => {
    const { app } = buildApp()

    const sw = await (await app.request('/sw.js')).text()

    expect(sw).not.toContain("addEventListener('push'")
    expect(sw).not.toContain('showNotification')
    expect(sw).not.toContain('notificationclick')
  })

  it('serves a deck page that never subscribes to push', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    expect(html).not.toContain('/api/push/subscriptions')
    expect(html).not.toContain('pushManager')
    expect(html).not.toContain('vapid')
  })
})

describe('deck config endpoint', () => {
  it('tells the deck its alert threshold and pause state, with no push key', async () => {
    const { app } = buildAppOnClock({ thresholdMs: 30_000 })

    const response = await app.request('/api/deck-config', {
      headers: { Authorization: `Bearer ${DECK_TOKEN}` },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ alertThresholdMs: 30_000, paused: false })
  })

  it('defaults the threshold to 10s — the deck reacts to real work, not to trivia', async () => {
    const { app } = buildApp()

    const response = await app.request('/api/deck-config', {
      headers: { Authorization: `Bearer ${DECK_TOKEN}` },
    })

    expect(await response.json()).toEqual({ alertThresholdMs: 10_000, paused: false })
  })

  it('is deck-scoped — the hook token is refused', async () => {
    const { app } = buildApp()

    const response = await app.request('/api/deck-config', {
      headers: { Authorization: `Bearer ${HOOK_TOKEN}` },
    })

    expect(response.status).toBe(403)
  })
})
