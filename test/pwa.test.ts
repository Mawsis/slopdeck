import { describe, expect, it } from 'vitest'
import { fragmentToken } from '../src/pwa/deck-reducer.js'
import { buildApp } from './helpers.ts'

describe('fragment pairing', () => {
  it('extracts the deck token from a #deck-token fragment', () => {
    expect(fragmentToken('#deck-token=abc123')).toBe('abc123')
  })

  it('ignores anything that is not a deck-token pairing fragment', () => {
    expect(fragmentToken('')).toBeNull()
    expect(fragmentToken('#')).toBeNull()
    expect(fragmentToken('#section-2')).toBeNull()
    expect(fragmentToken('#other-key=abc123')).toBeNull()
    expect(fragmentToken('#deck-token=')).toBeNull()
  })

  it('decodes percent-encoded tokens so the fragment round-trips any token the CLI encodes', () => {
    expect(fragmentToken('#deck-token=abc%2Bdef%3D%3D')).toBe('abc+def==')
  })

  it('pairs from the URL fragment: token parsed by the shared helper, stored exactly as if pasted, then connected', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Parsing is the reducer's job — the page hands over location.hash raw.
    expect(html).toContain('fragmentToken')
    expect(html).toContain('location.hash')
    // The token lands in the same storage slot the paste form uses, so every
    // downstream path (rejection probe, reconnect on reload) is shared.
    expect(html).toMatch(/localStorage\.setItem\(TOKEN_KEY,\s*fromFragment\)/)
  })

  it('strips the fragment from the address bar and history before the deck renders', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // replaceState rewrites the entry in place — the token never survives in
    // the visible URL, and Back cannot resurrect it.
    expect(html).toContain('history.replaceState')
    // The strip happens before connect() ever runs (connect is what renders).
    expect(html).toMatch(/history\.replaceState[\s\S]*?connect\(fromFragment\)/)
  })

  it('changes nothing else: fragment gates the intake, plain visits keep the saved-token/paste flow, rejection stays shared', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // No fragment → the exact pre-existing startup: saved token connects,
    // otherwise the paste form shows.
    expect(html).toMatch(
      /fromFragment !== null[\s\S]*?localStorage\.getItem\(TOKEN_KEY\)[\s\S]*?connect\(saved\)[\s\S]*?form\.classList\.remove\('hidden'\)/,
    )
    // An invalid fragment token has no error path of its own — connect()'s
    // 401/403 probe clears it and re-shows the paste form, same as a bad
    // pasted token. Exactly three connect call sites: fragment, saved, form.
    expect(html.match(/\bconnect\(/g)).toHaveLength(4) // 3 calls + 1 definition
    expect(html).toContain('connect(fromFragment)')
    expect(html).toContain('connect(saved)')
    expect(html).toContain('connect(token)')
  })
})

describe('PWA shell', () => {
  it('serves the deck page at the root without auth', async () => {
    const { app } = buildApp()

    const response = await app.request('/')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('slopdeck')
  })

  it('renders the deck as a dumb projection: imports the reducer, listens to prompt and stop, holds a wake lock', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    expect(html).toContain("from '/deck-reducer.js'")
    expect(html).toContain("addEventListener('prompt'")
    expect(html).toContain("addEventListener('stop'")
    expect(html).toContain('navigator.wakeLock')
    expect(html).toContain('Press Start 2P')
  })

  it('never lies: renders from connection state, server event times, and a shifting layout', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Connection state flows into the projection — offline replaces the clock.
    expect(html).toContain('connected')
    expect(html).toMatch(/source\.onopen/)
    expect(html).toMatch(/source\.onerror/)
    // Reducer consumes event times rebased onto the deck's own clock —
    // replay-truthful without importing server clock skew into the live tick.
    expect(html).toContain('localEventTime(event')
    // OLED burn-in protection: the layout drifts on a minute index.
    expect(html).toContain('ambientShift')
  })

  it('scaffolds the speech bubble in the ticker\'s place: a fixed single-line box, visibility derived from the pose', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The ticker is gone end-to-end — DOM, CSS, and reducer path. Removing the
    // fixed bottom strip is what resolves the overflow (#46/#47).
    expect(html).not.toContain('id="ticker"')
    expect(html).not.toContain('reduceTicker')
    expect(html).not.toContain('renderTicker')
    // The bubble replaces it: an empty box whose lifetime is the mascot's pose,
    // the single source of truth — not a timer or a Stop event.
    expect(html).toContain('id="bubble"')
    expect(html).toContain('bubbleVisible')
    expect(html).toMatch(/bubbleVisible\(\s*pose\s*\)/)
    // A project tag rides the bubble even before any content lands.
    expect(html).toContain('id="bubble-project"')
    // Fixed-height, single-line: bubble content never reflows the clock stack.
    expect(html).toMatch(/#bubble\b[\s\S]*?white-space:\s*nowrap/)
    // Any text that later lands is untrusted input — textContent only.
    expect(html).not.toContain('innerHTML')
  })

  it('fills the bubble from tool frames through reduceBubble, shown as one code-point-safe line', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // A `tool` frame fills the command line — the reducer dedups replay by
    // (bootId, id) and holds the latest command.
    expect(html).toContain("addEventListener('tool'")
    expect(html).toContain('reduceBubble')
    // The display line is the reducer's word, clamped and rendered as text.
    expect(html).toContain('bubbleLine')
    expect(html).toMatch(/bubbleLineEl\.textContent\s*=/)
    // The command is untrusted — it is shown, never parsed as markup.
    expect(html).not.toContain('innerHTML')
  })

  it('opens the verb window before the first command: a prompt cycles a thinking verb, handed off to the command line', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The same reducer runs the turn machine: prompt/stop frames drive the verb
    // window, so reduceBubble must be fed from the prompt/stop path, not only
    // from tool frames.
    expect(html).toContain('bubbleState = reduceBubble(bubbleState, event)')
    // The verb line is the reducer's word too, cycled by an injected render tick
    // at the ~1.5s cadence the caller owns — never Math.random on this side.
    expect(html).toContain('bubbleVerbLine')
    expect(html).toMatch(/phase === 'verb'/)
    expect(html).toMatch(/Math\.floor\(Date\.now\(\) \/ VERB_CYCLE_MS\)/)
    expect(html).not.toContain('Math.random')
  })

  it('hides the SLOPDECK title while the bubble speaks, restoring it at rest', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The title's visibility is the reducer's word, the inverse of the bubble —
    // the two never both own the top of the deck.
    expect(html).toContain('titleVisible')
    expect(html).toContain('SLOPDECK')
  })

  it('renders ambient honesty: a reducer-derived running count beside the session label, collapsed at zero', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The count is the reducer's word — the page only projects the badge.
    expect(html).toContain('runningCountBadge(state)')
    expect(html).toContain('id="session-count"')
    // Hidden entirely at zero: the empty badge collapses to nothing.
    expect(html).toContain('#session-count:empty')
  })

  it('shows the one-time first-run hint until the first session event ever, then never again', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    expect(html).toContain('id="first-run-hint"')
    expect(html).toContain('waiting for first session — run claude in any project')
    // The reducer decides whether this log has ever seen a session…
    expect(html).toContain('firstRunHint(state)')
    // …and localStorage makes the dismissal survive reloads and gateway
    // restarts — "never again" must outlive both replay and an emptied log.
    expect(html).toContain('slopdeck_seen_session')
  })

  it('serves the deck reducer as a JS module the page can import', async () => {
    const { app } = buildApp()

    const response = await app.request('/deck-reducer.js')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('javascript')
    expect(await response.text()).toContain('export function reduceDeck')
  })

  it('serves the code assets no-cache so a redeploy is not masked by a stale browser copy', async () => {
    const { app } = buildApp()

    // The shell and its modules are versioned code — a cached copy renders an
    // old deck against a new gateway. They must revalidate every load.
    for (const path of ['/', '/deck-reducer.js', '/sw.js']) {
      const response = await app.request(path)
      expect(response.headers.get('cache-control'), path).toBe('no-cache')
    }
    // Brand assets are content-stable and may cache.
    const brand = await app.request('/brand/icon.svg')
    expect(brand.headers.get('cache-control')).toContain('max-age')
  })

  it('serves every brand asset from the swappable directory: starburst icon and one sprite per Clawd pose', async () => {
    const { app } = buildApp()

    const assets = [
      'icon.svg',
      'clawd-sleeping.svg',
      'clawd-typing.svg',
      'clawd-waving.svg',
      'clawd-alarmed.svg',
      'clawd-paused.svg',
      'clawd-offline.svg',
    ]
    for (const asset of assets) {
      const response = await app.request(`/brand/${asset}`)
      expect(response.status, asset).toBe(200)
      expect(response.headers.get('content-type'), asset).toContain('image/svg+xml')
      expect(await response.text(), asset).toContain('<svg')
    }
  })

  it('serves only whitelisted brand assets — unknown names and traversal both miss', async () => {
    const { app } = buildApp()

    expect((await app.request('/brand/nope.svg')).status).toBe(404)
    expect((await app.request('/brand/..%2Findex.html')).status).toBe(404)
  })

  it('serves a service worker that only registers, carrying no notification surface', async () => {
    const { app } = buildApp()

    const response = await app.request('/sw.js')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('javascript')
    const sw = await response.text()
    // Registration lifecycle only — nothing more (#57).
    expect(sw).toContain("addEventListener('install'")
    expect(sw).toContain("addEventListener('activate'")
    expect(sw).not.toContain("addEventListener('push'")
    expect(sw).not.toContain('showNotification')
    expect(sw).not.toContain('notificationclick')
  })

  it('renders the approval card as a takeover: prompt events reduce, payload in a real monospace, three actions', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Prompts flow through the same pure-reducer path as everything else.
    expect(html).toContain("addEventListener('permission'")
    expect(html).toContain("addEventListener('permission-resolved'")
    expect(html).toContain('reducePrompts')
    // D13: the payload — where misreading has consequences — is a crisp real
    // monospace, never the Press Start 2P / VT323 display fonts.
    expect(html).toContain('JetBrains Mono')
    expect(html).toMatch(/#approval-payload\s*{[^}]*JetBrains Mono/)
    // Three actions resolving over plain HTTP (D8).
    expect(html).toContain('id="approve-allow"')
    expect(html).toContain('id="approve-deny"')
    expect(html).toContain('id="approve-ask"')
    expect(html).toContain('/resolution')
    // Payload text is untrusted input — textContent only.
    expect(html).not.toContain('innerHTML')
    // D11: prompt arrival always alerts — the takeover comes with a buzz.
    expect(html).toContain('id="approval"')
  })

  it('shows the queue on the takeover: depth badge from the shared reducer, card labeled with its session', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The badge is the reducer's word, not a page-side count.
    expect(html).toContain('queueBadge')
    expect(html).toContain('id="queue-badge"')
    // Two sessions in one project must be tellable apart on the card.
    expect(html).toContain('sessionId')
  })

  it('attributes the card by project first: the name at heading scale and full brightness, the session tag subordinate', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Both halves come from the reducer — the page composes no label of its own,
    // so the separator and the truncation policy are not the DOM's to invent.
    expect(html).toContain('render.project')
    expect(html).toContain('render.sessionTag')
    expect(html).not.toContain('render.attribution')
    // Untrusted project names reach the DOM through textContent only.
    expect(html).toMatch(/approvalProject\.textContent = render\.project/)
    expect(html).toMatch(/approvalSessionTag\.textContent = render\.sessionTag/)
    expect(html).toContain('id="approval-project"')
    expect(html).toContain('id="approval-session-tag"')
    // The project reads at card-heading scale, at full brightness — the least
    // noticeable element is the wrong place for the answer to "which project is
    // asking me?". It is clamped rather than a bare vmin so it stays under the
    // payload on a tablet; the arithmetic is pinned by its own test below.
    expect(html).toMatch(/#approval-project\s*{[^}]*font-size:\s*clamp\(/)
    expect(html).toMatch(/#approval-project\s*{[^}]*color:\s*#fff/)
    // The session tag stays dim; that it also stays *smaller* than the project
    // at every viewport is pinned by the size-ordering test below.
    expect(html).toMatch(/#approval-session-tag\s*{[^}]*color:\s*var\(--dim\)/)
    // A long project name must degrade rather than push the card around.
    expect(html).toMatch(/#approval-project\s*{[^}]*text-overflow:\s*ellipsis/)
    // An absent session id collapses its tag rather than leaving a stray
    // separator or an empty gap on the line. The project collapses too, so a
    // titleless prompt leaves no orphan flex gap where a name would have been.
    expect(html).toMatch(
      /#approval-project:empty,\s*#approval-session-tag:empty\s*{\s*display:\s*none/,
    )
  })

  it('keeps the payload the most prominent read at every viewport — promoted attribution never outgrows the command', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Both sizes are clamps, so comparing the declarations by eye is not enough:
    // a bare vmin that looks smaller on a docked phone can overtake the payload
    // on a tablet, where vmin is large enough to clear the payload's own ceiling.
    // Resolve both and compare them across the range of decks the PWA can land
    // on — a phone in portrait through a desk tablet.
    const sizeOf = (id: string): string => {
      const rule = new RegExp(`#${id}\\s*{[^}]*font-size:\\s*([^;]+);`).exec(html)
      if (rule === null) throw new Error(`no font-size found for #${id}`)
      return rule[1]!.trim()
    }
    // Resolves the two CSS length forms these rules use — `clamp(a, b, c)` and a
    // bare `Nvmin` — against a viewport, in px at a 16px root.
    const resolve = (size: string, vmin: number): number => {
      const term = (value: string): number =>
        value.endsWith('vmin')
          ? (Number.parseFloat(value) / 100) * vmin
          : Number.parseFloat(value) * 16
      const clamped = /^clamp\(([^,]+),([^,]+),([^)]+)\)$/.exec(size)
      if (clamped === null) return term(size)
      const [min, preferred, max] = [clamped[1]!, clamped[2]!, clamped[3]!].map((part) =>
        term(part.trim()),
      )
      return Math.min(Math.max(min!, preferred!), max!)
    }

    const payload = sizeOf('approval-payload')
    const project = sizeOf('approval-project')
    const sessionTag = sizeOf('approval-session-tag')

    for (const vmin of [360, 390, 430, 525, 600, 700, 800, 900, 1024]) {
      // The command is where misreading has consequences (D13) — it outranks
      // the label saying who is asking, on every deck.
      expect(resolve(project, vmin)).toBeLessThan(resolve(payload, vmin))
      // ...and the hash, which only separates two sessions in one project,
      // stays subordinate to the project name it qualifies.
      expect(resolve(sessionTag, vmin)).toBeLessThan(resolve(project, vmin))
    }
  })

  it('renders a question card on the same takeover: choices as tap targets, ask-in-terminal escape, answers over plain HTTP', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Questions flow through the same queue reducer as permission cards.
    expect(html).toContain("addEventListener('question'")
    expect(html).toContain("addEventListener('question-resolved'")
    // The card branches on kind — a question shows choice buttons, not the
    // hold-to-Allow rail. The branch itself is the shared decision's
    // (cardRender's showActions); the document only applies it.
    expect(html).toContain('cardRender')
    expect(html).toMatch(/approvalActions\.classList\.toggle\('hidden', !render\.showActions\)/)
    expect(html).toMatch(/questionOptions\.classList\.toggle\('hidden', render\.showActions\)/)
    expect(html).toContain('id="question-options"')
    // Each tapped choice answers over plain HTTP (D8); ask stays an escape.
    expect(html).toContain('/answer')
    expect(html).toContain('ask: true')
    // Choice labels are untrusted input — textContent only.
    expect(html).not.toContain('innerHTML')
  })

  it('the question card renders from the reducer draft, not a flat single-question shape', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The card holds an ARRAY of questions (a call may ask several at once).
    // Rendering must step through card.questions via the draft reducer — the
    // old code read a flat card.question/card.options that never existed on
    // the card, so the takeover rendered blank. Guard that regression.
    // The list now reaches the document through the shared projection
    // (render.questions) rather than off the raw card, but it is still a list
    // stepped through by the draft reducer — never a flat single-question field.
    expect(html).toContain('render.questions')
    expect(html).not.toMatch(/\bcard\.question\b/)
    expect(html).not.toMatch(/\bcard\.options\b/)
    expect(html).toContain('reduceQuestionDraft')
    expect(html).toContain('draftAnswers')
    expect(html).toContain('questionDraft')
    // The answer POST carries the assembled set { answers: [[...]] }, the shape
    // the gateway validates — not a bare { choice }, which it 400s.
    expect(html).toMatch(/answers:\s*complete/)
    // multiSelect needs an explicit commit step.
    expect(html).toContain("type: 'confirm'")
    // The card must NOT read the phantom flat fields off the card object.
    expect(html).not.toMatch(/current\.question\b/)
    expect(html).not.toMatch(/current\.options\b/)
  })

  it('renders Clawd from the reducer pose: sprite element, pose fed by the view and the prompt queue', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The mascot is one img whose sprite derives from the shared reducer —
    // pose logic lives with the state machine, not in DOM code.
    expect(html).toContain('id="clawd"')
    expect(html).toContain('clawdPose')
    expect(html).toContain('clawdSprite')
    // The pose sees the prompt queue: a waiting card alarms Clawd.
    expect(html).toMatch(/clawdPose\([^)]*prompts/)
    // Rebrand = asset swap: component code names no sprite file directly;
    // every sprite path flows through the brand tokens.
    expect(html).not.toContain('clawd-typing')
    // The starburst icon comes from the same swappable directory.
    expect(html).toContain('href="/brand/icon.svg"')
  })

  it('animates only the typing loop while running — every other pose holds still', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The bob is scoped to the running mode; no bare #clawd animation exists
    // that could run in idle/done/paused/offline.
    expect(html).toMatch(/body\[data-mode='running'\][^{]*#clawd\s*{[^}]*animation/)
    expect(html).toContain('clawd-bob')
    // Paused and offline override running's accent — they must stop its
    // animation too, or a paused running session would keep bobbing.
    expect(html).toMatch(/data-paused='true'[^{]*#clawd\s*{[^}]*animation:\s*none/)
  })

  it('recovers from a rejected token: a definitive 401/403 clears the saved token and re-shows the form', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // EventSource hides HTTP status — a dead gateway and a rejected token
    // look identical from onerror. The page must probe an authenticated
    // endpoint to tell them apart…
    expect(html).toContain('401')
    expect(html).toContain('403')
    // …and a rejected token is cleared, never silently retried forever:
    // the paste form comes back instead of a stuck OFFLINE clock.
    expect(html).toContain('removeItem')
    expect(html).toContain('rejected')
  })

  it('accident-proofs Allow (D15): risk-scaled hold-to-fill, cancel on release, Deny and Ask stay single taps', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The hold begins on pointerdown, scaled by the card's risk through the
    // shared reducer's duration table.
    expect(html).toContain('allowHoldMs')
    expect(html).toContain('pointerdown')
    // Releasing early, sliding off, or losing the pointer resets the bar.
    expect(html).toContain('pointerup')
    expect(html).toContain('pointercancel')
    expect(html).toContain('pointerleave')
    // The pixel-art charge bar is its own element the CSS fills.
    expect(html).toContain('id="allow-fill"')
    // A tap or brush must do nothing: Allow has no click path to a decision…
    expect(html).not.toMatch(/approve-allow'\)\s*\.addEventListener\('click'/)
    // …while Deny and Ask-in-terminal remain single taps.
    expect(html).toMatch(/approve-deny'\)\s*\.addEventListener\('click'/)
    expect(html).toMatch(/approve-ask'\)\s*\.addEventListener\('click'/)
  })

  it('renders a held permission entirely on the deck — no notification channel remains (#57)', async () => {
    const { app } = buildApp()

    const sw = await (await app.request('/sw.js')).text()

    // A prompt blocks a session, so it takes over the deck screen. The
    // off-deck notification that used to accompany it is gone with the push
    // subsystem — a phone nobody is looking at is now deliberately silent.
    expect(sw).not.toContain('permission')
    expect(sw).not.toContain('slopdeck-done')
  })

  it('exposes a one-tap Pause (D5): posts to /api/pause, listens for mode events, paints the paused accent from the reducer view', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // A single control, deck-scoped POST — no arming ritual.
    expect(html).toContain('id="pause-toggle"')
    expect(html).toContain('/api/pause')
    // The mode change streams back as its own event and flows through the same
    // pure-reducer path as everything else.
    expect(html).toContain("addEventListener('mode'")
    expect(html).toContain('reduceDeck')
    // D14: the purple paused accent is a data attribute the CSS keys on, driven
    // by the reducer view's paused flag — not toggled imperatively.
    expect(html).toContain('view.paused')
    expect(html).toContain('data-paused')
    expect(html).toMatch(/--paused:\s*#a855f7/)
    // A hard reload learns the current mode from deck-config, not just live SSE.
    expect(html).toContain('deckConfig.paused')
  })

  it('choreographs state changes through the reducer (D17): one overlay, wipe vs CRT decided by deckTransition', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Which choreography a change earns is the reducer's decision, computed
    // from before/after signatures — never keyed off individual DOM events.
    expect(html).toContain('deckTransition')
    expect(html).toContain('deckSignature')
    // One overlay element carries both animations, classed per transition.
    expect(html).toContain('id="choreo"')
    expect(html).toMatch(/#choreo\.wipe\s*{[^}]*animation/)
    expect(html).toMatch(/#choreo\.crt\s*{[^}]*animation/)
    // Durations flow from the shared budget constants, not CSS literals.
    expect(html).toContain('STRIPE_WIPE_MS')
    expect(html).toContain('CRT_CHOREO_MS')
    // The CRT ceremony uses the D12 four-color palette, not just the accent.
    expect(html).toMatch(/#choreo\.crt|crt-choreo/)
    expect(html).toContain('#3b82f6')
  })

  it('keeps idle near-still (D17): ~30s blink scoped to the idle pose, 1Hz colon pulse from the pure helper', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The blink exists only in idle — running keeps the typing bob, and the
    // later paused/offline overrides still silence everything.
    expect(html).toMatch(/body\[data-mode='idle'\][^{]*#clawd\s*{[^}]*clawd-blink/)
    expect(html).toMatch(/clawd-blink\s+30s/)
    // The colon pulse is the reducer's word, applied to the idle clock only.
    expect(html).toContain('pulseColon')
    // No continuous float loops anywhere: the only infinite animations are
    // the typing bob, the idle blink, and offline's scanline static.
    const loops = html.match(/animation:[^;]*infinite/g) ?? []
    expect(loops).toHaveLength(3)
  })

  it('docks on one tap of the idle clock: fullscreen request, then landscape lock inside the same gesture', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The tap lands on the clock itself; both APIs fire from that one gesture
    // because orientation lock is only permitted while fullscreen.
    expect(html).toMatch(/digits\.addEventListener\('click'/)
    expect(html).toContain('requestFullscreen')
    expect(html).toMatch(/requestFullscreen\(\)[\s\S]*?orientation\.lock\('landscape'\)/)
  })

  it('keeps docking gesture-only and failure-safe: fullscreen fires nowhere but the tap, and denial degrades silently', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // No fullscreen request without a user gesture: the API appears exactly
    // once, and only inside the clock's tap handler.
    expect(html.match(/requestFullscreen/g)).toHaveLength(1)
    expect(html).toMatch(
      /digits\.addEventListener\('click'[\s\S]*?try\s*{[\s\S]*?requestFullscreen[\s\S]*?}\s*catch/,
    )
    // Failure of either API leaves the deck working — no error state exists.
    expect(html).not.toContain('dock failed')
  })

  it('docks only from idle and stays a plain website: takeovers cannot trigger it, no manifest, no custom exit UI', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // A tap that lands while a takeover (or any non-idle mode) owns the screen
    // must not dock — the handler checks the reducer-driven mode first.
    expect(html).toMatch(
      /digits\.addEventListener\('click'[\s\S]*?dataset\.mode !== 'idle'\) return/,
    )
    // Dock mode is not an install: no manifest, no home-screen prompt.
    expect(html).not.toContain('rel="manifest"')
    // Exit is the system back gesture — the page never exits fullscreen itself.
    expect(html).not.toContain('exitFullscreen')
  })

  it('reacts to a handshake with a bounded wave only — the install ping never masquerades as a running command in the bubble', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The handshake still earns Clawd's bounded wave…
    expect(html).toContain("addEventListener('handshake'")
    // The wave is the reducer's decision (age-gated against replay), held
    // only as a deadline the 500ms render tick compares against.
    expect(html).toContain('handshakeWave')
    expect(html).toContain('waveUntil')
    expect(html).toMatch(/clawdPose\(view,.*waveUntil/)
    // …but it fires when no session is running, so it has no bubble home: the
    // bubble is pose-derived and the wave pose is not typing. No ticker path
    // remains for it to render into.
    expect(html).not.toContain('reduceTicker')
  })

  it('alerts through the shared reducer: in-page flash + vibration, with no push channel behind it', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The channel decision is the reducer's, fed the page's real visibility
    // and receipt time (so ring-buffer replay on reload never re-alerts).
    expect(html).toContain('completionAlert')
    expect(html).toContain('document.visibilityState')
    expect(html).toContain('now: receiptNow')
    expect(html).toContain('navigator.vibrate')
    expect(html).toContain('alert-flash')
    // The threshold comes from the gateway, not page constants.
    expect(html).toContain('/api/deck-config')
    // The service worker still registers — it makes the deck installable —
    // but nothing on the page ever subscribes to push (#57).
    expect(html).toContain('serviceWorker')
    expect(html).not.toContain('/api/push/subscriptions')
    expect(html).not.toContain('pushManager')
  })
})
