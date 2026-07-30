import { describe, expect, it } from 'vitest'
import { createApp } from '../src/gateway/app.ts'
import { createWorkspaceStore } from '../src/gateway/workspace-store.ts'

/**
 * Mint endpoints turn "run install" into a fresh workspace with no token typed
 * by hand. Local mint is ungated — localhost is the trust boundary. Hosted mint
 * is a public endpoint, so it is IP-rate-limited to keep a bot from minting
 * thousands of ephemeral workspaces and exhausting disk.
 */

function mintApp(
  options: {
    mint?: {
      local?: boolean
      hostedRateLimit?: { max: number; windowMs: number }
      maxWorkspaces?: number
    }
    now?: () => number
  } = {},
) {
  const store = createWorkspaceStore(options.now ? { now: options.now } : {})
  const built = createApp({
    workspaceStore: store,
    ...(options.now ? { now: options.now } : {}),
    ...(options.mint ? { mint: options.mint } : {}),
  })
  return { app: built.app, store, sweepExpired: built.sweepExpired }
}

/** A hosted request carries its client IP in x-forwarded-for behind the proxy. */
function fromIp(ip: string): RequestInit {
  return { method: 'POST', headers: { 'x-forwarded-for': ip } }
}

describe('mint: local (ungated, local-mode only)', () => {
  it('returns a fresh workspace with a hook key and deck key, no auth required', async () => {
    const { app, store } = mintApp({ mint: { local: true } })

    const response = await app.request('/api/mint/local', { method: 'POST' })

    expect(response.status).toBe(201)
    const body = (await response.json()) as {
      workspaceId: string
      hookKey: string
      deckKey: string
    }
    expect(body.workspaceId).toBeTruthy()
    // The minted keys really authenticate their new workspace.
    expect(store.authenticateScoped(body.hookKey)).toEqual({
      workspaceId: body.workspaceId,
      scope: 'hook',
    })
    expect(store.authenticateScoped(body.deckKey)).toEqual({
      workspaceId: body.workspaceId,
      scope: 'deck',
    })
  })

  it('mints a distinct workspace on each call', async () => {
    const { app } = mintApp({ mint: { local: true } })

    const a = (await (await app.request('/api/mint/local', { method: 'POST' })).json()) as {
      workspaceId: string
    }
    const b = (await (await app.request('/api/mint/local', { method: 'POST' })).json()) as {
      workspaceId: string
    }

    expect(a.workspaceId).not.toBe(b.workspaceId)
  })

  it('is NOT registered unless local mode is enabled — a hosted gateway never exposes ungated mint', async () => {
    // The trust boundary for local mint is localhost; a hosted deployment must
    // never expose an unauthenticated workspace factory behind its public TLS.
    // With no local flag, the route simply does not exist → 404.
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 5, windowMs: 60_000 } } })

    const response = await app.request('/api/mint/local', { method: 'POST' })

    expect(response.status).toBe(404)
  })

  it('is absent by default — the safe default is no ungated mint endpoint at all', async () => {
    const { app } = mintApp()

    const response = await app.request('/api/mint/local', { method: 'POST' })

    expect(response.status).toBe(404)
  })
})

describe('mint: hosted (IP-rate-limited)', () => {
  it('mints up to the per-IP limit, then rejects further mints from that IP with 429', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 2, windowMs: 60_000 } } })

    const first = await app.request('/api/mint/hosted', fromIp('203.0.113.7'))
    const second = await app.request('/api/mint/hosted', fromIp('203.0.113.7'))
    const third = await app.request('/api/mint/hosted', fromIp('203.0.113.7'))

    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(third.status).toBe(429)
  })

  it('rate-limits per IP — a different IP is unaffected by another IP hitting the cap', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 } } })

    await app.request('/api/mint/hosted', fromIp('198.51.100.1'))
    const blocked = await app.request('/api/mint/hosted', fromIp('198.51.100.1'))
    const otherIp = await app.request('/api/mint/hosted', fromIp('198.51.100.2'))

    expect(blocked.status).toBe(429)
    expect(otherIp.status).toBe(201)
  })

  it('keys the limit on the proxy-appended (right-most) X-Forwarded-For hop, not a client-spoofable left-most one', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 } } })

    // Behind one reverse proxy, the real client IP is the RIGHT-most XFF entry
    // (the proxy appends it); the left-most is whatever the client typed. An
    // attacker rotates the left-most value to try to dodge the limit — but the
    // real client IP the proxy appended is constant, so the second mint is still
    // rejected.
    const spoofA: RequestInit = {
      method: 'POST',
      headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' },
    }
    const spoofB: RequestInit = {
      method: 'POST',
      headers: { 'x-forwarded-for': '2.2.2.2, 203.0.113.9' },
    }

    const first = await app.request('/api/mint/hosted', spoofA)
    const second = await app.request('/api/mint/hosted', spoofB)

    expect(first.status).toBe(201)
    expect(second.status).toBe(429)
  })

  it('keys on cf-connecting-ip behind Cloudflare, where the X-Forwarded-For hop rotates per edge (issue #37)', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 } } })

    // Cloudflare fronts Traefik: each request egresses from a different edge, so
    // the right-most XFF hop is a different Cloudflare IP every time and would
    // never accumulate a bucket. cf-connecting-ip is the one stable client id.
    const req = (edgeIp: string): RequestInit => ({
      method: 'POST',
      headers: { 'cf-connecting-ip': '2a01:4f8:1c18:e86::1', 'x-forwarded-for': edgeIp },
    })

    const first = await app.request('/api/mint/hosted', req('172.71.126.174'))
    const second = await app.request('/api/mint/hosted', req('104.23.229.139'))

    expect(first.status).toBe(201)
    // Same client, different Cloudflare edge — must still be rate-limited.
    expect(second.status).toBe(429)
  })

  it('falls back to x-real-ip when no cf-connecting-ip is present', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 } } })

    const req: RequestInit = { method: 'POST', headers: { 'x-real-ip': '203.0.113.42' } }
    const first = await app.request('/api/mint/hosted', req)
    const second = await app.request('/api/mint/hosted', req)

    expect(first.status).toBe(201)
    expect(second.status).toBe(429)
  })

  it('prefers cf-connecting-ip over x-real-ip and X-Forwarded-For', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 } } })

    // One client (same cf-connecting-ip) whose x-real-ip and XFF both vary must
    // still share one bucket — the cf header wins.
    const a: RequestInit = {
      method: 'POST',
      headers: {
        'cf-connecting-ip': '198.51.100.9',
        'x-real-ip': '10.0.0.1',
        'x-forwarded-for': '172.71.1.1',
      },
    }
    const b: RequestInit = {
      method: 'POST',
      headers: {
        'cf-connecting-ip': '198.51.100.9',
        'x-real-ip': '10.0.0.2',
        'x-forwarded-for': '172.71.2.2',
      },
    }

    expect((await app.request('/api/mint/hosted', a)).status).toBe(201)
    expect((await app.request('/api/mint/hosted', b)).status).toBe(429)
  })

  it('lets an IP mint again once its window has elapsed', async () => {
    let clock = 1_000
    const { app } = mintApp({
      now: () => clock,
      mint: { hostedRateLimit: { max: 1, windowMs: 10_000 } },
    })

    const first = await app.request('/api/mint/hosted', fromIp('192.0.2.5'))
    const blocked = await app.request('/api/mint/hosted', fromIp('192.0.2.5'))
    // Advance past the window: the earlier hit no longer counts.
    clock = 12_000
    const afterWindow = await app.request('/api/mint/hosted', fromIp('192.0.2.5'))

    expect(first.status).toBe(201)
    expect(blocked.status).toBe(429)
    expect(afterWindow.status).toBe(201)
  })
})

/**
 * The per-IP rate limit shapes one caller's *speed*; it places no bound on how
 * many workspaces exist in total, so a spike spread across many IPs still mints
 * without limit and each live workspace holds an in-memory runtime. The ceiling
 * is the global bound: at capacity the gateway refuses new work with 503 rather
 * than degrading for the workspaces it already serves.
 */
describe('mint: hosted global workspace ceiling', () => {
  /** Room to spare on the per-IP limit, so only the ceiling can reject. */
  const roomyLimit = { max: 100, windowMs: 60_000 }

  it('mints while live workspaces are below the ceiling', async () => {
    const { app, store } = mintApp({
      mint: { hostedRateLimit: roomyLimit, maxWorkspaces: 3 },
    })

    const first = await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    const second = await app.request('/api/mint/hosted', fromIp('203.0.113.2'))

    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(store.countWorkspaces()).toBe(2)
  })

  it('rejects with 503 once the ceiling is reached', async () => {
    const { app, store } = mintApp({
      mint: { hostedRateLimit: roomyLimit, maxWorkspaces: 2 },
    })

    await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    await app.request('/api/mint/hosted', fromIp('203.0.113.2'))
    const atCeiling = await app.request('/api/mint/hosted', fromIp('203.0.113.3'))

    expect(atCeiling.status).toBe(503)
    // The rejection must not have minted anything — capacity is unchanged.
    expect(store.countWorkspaces()).toBe(2)
  })

  it('distinguishes the capacity rejection from the rate-limit rejection', async () => {
    // Both are "try again later", but they mean different things to the CLI and
    // to an operator reading logs: 429 is *this caller* going too fast, 503 is
    // *the gateway* being full. Same status would erase that difference.
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 }, maxWorkspaces: 1 } })

    await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    const rateLimited = await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    const atCapacity = await app.request('/api/mint/hosted', fromIp('203.0.113.2'))

    expect(rateLimited.status).toBe(429)
    expect(atCapacity.status).toBe(503)
    const rateBody = (await rateLimited.json()) as { error: string }
    const capacityBody = (await atCapacity.json()) as { error: string }
    expect(capacityBody.error).not.toBe(rateBody.error)
    expect(capacityBody.error).toMatch(/capacity/i)
  })

  it('counts a workspace once, not once per key row — a two-key workspace is one seat', async () => {
    // Each mint writes a hook row and a deck row. If the ceiling counted rows it
    // would reject at half the configured capacity.
    const { app } = mintApp({
      mint: { hostedRateLimit: roomyLimit, maxWorkspaces: 2 },
    })

    expect((await app.request('/api/mint/hosted', fromIp('203.0.113.1'))).status).toBe(201)
    expect((await app.request('/api/mint/hosted', fromIp('203.0.113.2'))).status).toBe(201)
  })

  it('counts every live workspace against the ceiling, including pre-seeded ones', async () => {
    // The ceiling protects the host, and a seeded (env-token) workspace consumes
    // the same runtime resources as a minted one.
    const store = createWorkspaceStore()
    store.seedWorkspace('seeded-hook-key', 'seeded-deck-key')
    const { app } = createApp({
      workspaceStore: store,
      mint: { hostedRateLimit: roomyLimit, maxWorkspaces: 1 },
    })

    const response = await app.request('/api/mint/hosted', fromIp('203.0.113.1'))

    expect(response.status).toBe(503)
  })

  it('frees capacity when the sweep expires a workspace', async () => {
    let clock = 1_000
    const { app, store, sweepExpired } = mintApp({
      now: () => clock,
      mint: { hostedRateLimit: roomyLimit, maxWorkspaces: 1 },
    })

    await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    const full = await app.request('/api/mint/hosted', fromIp('203.0.113.2'))
    expect(full.status).toBe(503)
    expect(store.countWorkspaces()).toBe(1)

    // The abandoned workspace ages out and is swept; its seat returns. Assert
    // the count actually falls — otherwise a later 201 could come from the
    // ceiling never having been enforced rather than from the sweep freeing it.
    clock = 100_000
    sweepExpired(50_000)
    expect(store.countWorkspaces()).toBe(0)

    const afterSweep = await app.request('/api/mint/hosted', fromIp('203.0.113.3'))

    expect(afterSweep.status).toBe(201)
    expect(store.countWorkspaces()).toBe(1)
  })

  it('applies the per-IP limit before the ceiling — a flooding IP is still 429 at capacity', async () => {
    // A caller already over its own limit learns that first; the ceiling is not
    // a way to launder a rate-limited request into a different rejection.
    const { app } = mintApp({ mint: { hostedRateLimit: { max: 1, windowMs: 60_000 }, maxWorkspaces: 1 } })

    await app.request('/api/mint/hosted', fromIp('203.0.113.1'))
    const sameIpAtCapacity = await app.request('/api/mint/hosted', fromIp('203.0.113.1'))

    expect(sameIpAtCapacity.status).toBe(429)
  })

  it('is unbounded when no ceiling is configured — the limit is opt-in', async () => {
    const { app } = mintApp({ mint: { hostedRateLimit: roomyLimit } })

    for (let i = 0; i < 5; i++) {
      expect((await app.request('/api/mint/hosted', fromIp(`203.0.113.${i}`))).status).toBe(201)
    }
  })

  it('leaves local mint ungated — localhost is the trust boundary, not a capacity risk', async () => {
    // The ceiling answers a *public* factory being flooded. Local mint is already
    // behind localhost, and gating it would break `install --local` on a
    // self-hosted box that legitimately holds many workspaces.
    const { app } = mintApp({ mint: { local: true, maxWorkspaces: 1 } })

    await app.request('/api/mint/local', { method: 'POST' })
    const beyondCeiling = await app.request('/api/mint/local', { method: 'POST' })

    expect(beyondCeiling.status).toBe(201)
  })
})
