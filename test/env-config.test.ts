import { describe, expect, it } from 'vitest'
import { loadConfigFromEnv } from '../src/gateway/env-config.ts'

const validEnv = {
  SLOPDECK_HOOK_TOKEN: 'hook-token-0123456789abcdef0123456789',
  SLOPDECK_DECK_TOKEN: 'deck-token-0123456789abcdef0123456789',
}

describe('env config', () => {
  it('loads tokens and defaults the port to 8484', () => {
    const config = loadConfigFromEnv(validEnv)

    expect(config.hookToken).toBe(validEnv.SLOPDECK_HOOK_TOKEN)
    expect(config.deckToken).toBe(validEnv.SLOPDECK_DECK_TOKEN)
    expect(config.port).toBe(8484)
  })

  it('honors an explicit PORT', () => {
    const config = loadConfigFromEnv({ ...validEnv, PORT: '9000' })

    expect(config.port).toBe(9000)
  })

  it('runs with no static tokens — a hosted, mint-only gateway seeds no compat workspace', () => {
    // The mint endpoints replace hand-generated tokens, so a token-free env is
    // the normal hosted case, not a misconfiguration.
    const config = loadConfigFromEnv({})

    expect(config.hookToken).toBeUndefined()
    expect(config.deckToken).toBeUndefined()
    expect(config.port).toBe(8484)
  })

  it('fails fast when only one static token is set — a lone token cannot seed a workspace', () => {
    // The two tokens are all-or-nothing: one alone can't form the hook+deck
    // pair the compat workspace needs, so it is a misconfiguration, not "off".
    expect(() => loadConfigFromEnv({ SLOPDECK_HOOK_TOKEN: validEnv.SLOPDECK_HOOK_TOKEN })).toThrow(
      /SLOPDECK_DECK_TOKEN/,
    )
    expect(() => loadConfigFromEnv({ SLOPDECK_DECK_TOKEN: validEnv.SLOPDECK_DECK_TOKEN })).toThrow(
      /SLOPDECK_HOOK_TOKEN/,
    )
  })

  it('rejects tokens that are identical — scopes must be distinguishable', () => {
    expect(() =>
      loadConfigFromEnv({
        SLOPDECK_HOOK_TOKEN: validEnv.SLOPDECK_HOOK_TOKEN,
        SLOPDECK_DECK_TOKEN: validEnv.SLOPDECK_HOOK_TOKEN,
      }),
    ).toThrow(/identical/)
  })

  it('leaves dbPath undefined when SLOPDECK_DB_PATH is unset or empty — the in-memory default', () => {
    expect(loadConfigFromEnv(validEnv).dbPath).toBeUndefined()
    expect(loadConfigFromEnv({ ...validEnv, SLOPDECK_DB_PATH: '' }).dbPath).toBeUndefined()
  })

  it('carries an explicit SLOPDECK_DB_PATH so the store can open a file that survives restarts', () => {
    expect(loadConfigFromEnv({ ...validEnv, SLOPDECK_DB_PATH: '/data/slopdeck.sqlite' }).dbPath).toBe(
      '/data/slopdeck.sqlite',
    )
  })

  it('defaults the alert threshold to 10s and honors an override', () => {
    expect(loadConfigFromEnv(validEnv).alertThresholdMs).toBe(10_000)
    expect(
      loadConfigFromEnv({ ...validEnv, SLOPDECK_ALERT_THRESHOLD_MS: '90000' }).alertThresholdMs,
    ).toBe(90_000)
  })

  it('rejects a malformed alert threshold, naming the variable', () => {
    for (const bad of ['soon', '-1', '0']) {
      expect(() =>
        loadConfigFromEnv({ ...validEnv, SLOPDECK_ALERT_THRESHOLD_MS: bad }),
      ).toThrow(/SLOPDECK_ALERT_THRESHOLD_MS/)
    }
  })

  it('defaults the question timeout to 60s and honors an override', () => {
    expect(loadConfigFromEnv(validEnv).questionTimeoutMs).toBe(60_000)
    expect(
      loadConfigFromEnv({ ...validEnv, SLOPDECK_QUESTION_TIMEOUT_MS: '15000' }).questionTimeoutMs,
    ).toBe(15_000)
  })

  it('rejects a malformed question timeout, naming the variable', () => {
    for (const bad of ['soon', '-1', '0']) {
      expect(() =>
        loadConfigFromEnv({ ...validEnv, SLOPDECK_QUESTION_TIMEOUT_MS: bad }),
      ).toThrow(/SLOPDECK_QUESTION_TIMEOUT_MS/)
    }
  })

  it('leaves hosted mint disabled by default — no public mint without explicit opt-in', () => {
    expect(loadConfigFromEnv(validEnv).hostedMint).toBeUndefined()
  })

  it('leaves local mint off by default and enables it only on explicit opt-in', () => {
    // Off by default so a hosted gateway never exposes the ungated route; the
    // local install turns it on with SLOPDECK_LOCAL_MINT.
    expect(loadConfigFromEnv(validEnv).localMint).toBe(false)
    expect(loadConfigFromEnv({ ...validEnv, SLOPDECK_LOCAL_MINT: '1' }).localMint).toBe(true)
  })

  it('enables hosted mint with an explicit per-IP rate limit, ephemeral TTL, and workspace ceiling', () => {
    const config = loadConfigFromEnv({
      ...validEnv,
      SLOPDECK_HOSTED_MINT: '1',
      SLOPDECK_MINT_RATE_MAX: '5',
      SLOPDECK_MINT_RATE_WINDOW_MS: '60000',
      SLOPDECK_EPHEMERAL_TTL_MS: '86400000',
      SLOPDECK_MAX_WORKSPACES: '250',
    })

    expect(config.hostedMint).toEqual({
      rateLimit: { max: 5, windowMs: 60_000 },
      ephemeralTtlMs: 86_400_000,
      maxWorkspaces: 250,
    })
  })

  it('defaults the workspace ceiling so a hosted gateway is never unbounded by omission', () => {
    // The ceiling exists to stop a traffic spike exhausting the host, so the
    // protection has to be on for an operator who sets no extra variables.
    const config = loadConfigFromEnv({ ...validEnv, SLOPDECK_HOSTED_MINT: '1' })

    expect(config.hostedMint?.maxWorkspaces).toBe(1_000)
  })

  it('rejects a malformed workspace ceiling, naming the variable', () => {
    for (const bad of ['many', '-1', '0', '1.5']) {
      expect(() =>
        loadConfigFromEnv({ ...validEnv, SLOPDECK_HOSTED_MINT: '1', SLOPDECK_MAX_WORKSPACES: bad }),
      ).toThrow(/SLOPDECK_MAX_WORKSPACES/)
    }
  })

  it('ignores stale VAPID vars entirely — the push subsystem is gone (#57)', () => {
    // A self-hoster upgrading in place still has the trio in their .env. The
    // removed loader threw on a partial trio, so "ignored" has to mean loading
    // to exactly the same config as if they were never set — not just dropping
    // the field.
    const withStaleVapid = loadConfigFromEnv({
      ...validEnv,
      SLOPDECK_VAPID_PUBLIC_KEY: 'pub-key',
      SLOPDECK_VAPID_PRIVATE_KEY: 'priv-key',
      SLOPDECK_VAPID_SUBJECT: 'mailto:owner@example.com',
    })

    expect(withStaleVapid).toEqual(loadConfigFromEnv(validEnv))
    expect(withStaleVapid).not.toHaveProperty('vapid')
  })

  it('boots on a partial VAPID trio, which used to be a fatal misconfiguration (#57)', () => {
    expect(() =>
      loadConfigFromEnv({ ...validEnv, SLOPDECK_VAPID_PUBLIC_KEY: 'pub-key' }),
    ).not.toThrow()
  })
})
