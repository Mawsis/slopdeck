# slopdeck — Design Decision Record

**slopdeck is a Stream Deck for Claude Code.** An old phone docked beside the monitor becomes
an aesthetic cockpit: it shows what Claude is doing, with character and motion, while attention
is elsewhere — and it is where permissions are approved and questions answered without touching
the terminal. The product is the object. It is watched, not carried: **being looked at is the
medium.**

Source spec: `claudedeck_specification.pdf` (July 2026). This document supersedes the spec
wherever they disagree — the spec contained several claims about Claude Code that do not
match the documented behavior (see "Spec corrections" below).

The vocabulary used here is defined in [CONTEXT.md](CONTEXT.md), the glossary. Terms carrying a
specific meaning (Deck, Workspace, Gateway, Turn, Held Prompt, Fallback, Alert) are that
document's, not loose English.

**Superseded decisions are kept, never deleted, and each names its replacement.** The reasoning
trail is this document's value: knowing *why* a decision was reversed is what stops it being
re-made.

## Verified platform facts (docs.claude.com / code.claude.com, checked 2026-07-03)

- `http` hook handlers exist: `{ "type": "http", "url": ... }`, POST-only, JSON body identical
  to command-hook stdin. Supported fields: `headers` (with `$VAR` interpolation gated by
  `allowedEnvVars`), `timeout`. **Correction (verified against claude 2.1.199, 2026-07-03):**
  `allowedEnvVars` is a field on each http hook object, not a top-level settings key — a
  top-level key is silently ignored and `$VAR` headers interpolate to empty strings.
- Blocking decisions require a **2xx response** with decision JSON. Non-2xx or timeout is a
  **non-blocking error and execution continues** — a dead gateway degrades to normal
  terminal prompting automatically.
- `PreToolUse` output schema: `hookSpecificOutput.permissionDecision: allow | deny | ask | defer`
  (+ `permissionDecisionReason`, `updatedInput`). Fires on **every** matched tool call.
- `PermissionRequest` hooks are **decision-capable**: they fire only when a permission dialog
  would actually be shown (after allowlist/mode evaluation), support the `http` handler with
  headers, receive `tool_name`/`tool_input`, and resolve the dialog by returning
  `hookSpecificOutput.decision: { behavior: "allow" | "deny", updatedInput? }`. Returning no
  decision lets the terminal dialog proceed normally.
- There is **no supported way to answer `AskUserQuestion` remotely** (hooks or Agent SDK).
- Hook timeout default for command/http hooks: **600s**, configurable per hook.
- Timer lifecycle events: `UserPromptSubmit` (turn starts) and `Stop` (turn ends) exist and
  carry `session_id`, `cwd`.
- Prior art: official **Remote Control** (`claude remote-control`, research preview since
  Feb 2026) already offers approve/monitor/steer from the Claude mobile app. slopdeck's
  differentiation is the ambient, always-on, zero-launch desk deck — not remote approval itself.

## Decisions

### D1. Tenancy & hosting

> **Superseded (#56) — replaced by D1a.** The original decision, kept for its reasoning:
>
> > Self-hosted, single-tenant, on the owner's VPS. Docker Compose behind Caddy
> > (automatic HTTPS/WSS via Let's Encrypt). No accounts, no pairing flow, no multi-tenant
> > gateway.
>
> This held while slopdeck was a tool its author ran for himself. It stopped holding the moment
> the product was meant to be *tried*: single-tenant self-hosting puts a VPS, a domain, and a
> TLS certificate between a curious user and their first glance at a Deck. The cost of that
> barrier is the entire product, because slopdeck's value is only legible once you have looked
> at one on a desk for an hour. Self-hosting remains fully supported — it did not become
> second-class, it became the *option* rather than the *only* path.

### D1a. Tenancy & hosting — hosted service, supported self-hosting
**Replaces D1.** Two deployment shapes, one codebase, the same isolation rules in both:

- **Hosted** — a gateway operated by the slopdeck maintainer. `npx slopdeck install` mints a
  Workspace and pairs a Deck over HTTPS with no server, no domain, and no tokens to manage.
- **Self-hosted** — the user's own box, via Docker Compose behind Caddy. Chosen for privacy or
  control; see D19 for exactly what that changes.

The **Workspace** (CONTEXT.md) is the tenancy boundary, not the deployment. A hosted gateway
holds many Workspaces and a self-hosted one usually holds few, but neither can cross the
boundary: a Workspace owns its events, its pause state, its Held Prompts, and its Decks, and
nothing traverses. This is the product's core safety property and is enforced identically in
both shapes — it is not a hosted-only concern that self-hosting relaxes, nor the reverse.

Because hosted mint is a public, unauthenticated Workspace factory, it carries a global ceiling
and an idle sweep that single-tenant self-hosting never needed:

> **Amended (#60).** The hosted gateway now carries a **global ceiling on live workspaces**
> (`SLOPDECK_MAX_WORKSPACES`, default 1000). Hosted mint is a public, unauthenticated
> workspace factory, and the per-IP rate limit bounds only one caller's *speed* — a spike
> spread across many IPs mints without limit, and every live workspace holds an in-memory
> runtime. At the ceiling, minting is refused with **503**, deliberately distinct from the
> per-IP **429**: one says *this caller is too fast*, the other says *the gateway is full*, and
> retrying from a different IP will not help the second. The rate limit is checked first, so a
> flooding caller cannot launder itself into a capacity error. The count is read from the
> store on each request rather than tracked in a counter, so the existing idle sweep frees
> capacity by construction. Local mint is **not** gated — its trust boundary is localhost, and
> capping it would break `install --local` on a self-hosted box that legitimately holds many
> workspaces. Since #57 removed Web Push, abusive minting can no longer *leak* anything; the
> residual risk this addresses is self-inflicted resource exhaustion. A shortened
> unclaimed-workspace TTL was considered and deliberately not built.

### D2. Session model
Protocol is session-aware from day one: every event carries `session_id` and a human title
(cwd basename). The deck UI renders whichever session most recently emitted an event;
completion notifications are labeled with the session title. Multi-session dashboard is
explicitly out of MVP scope.

### D3. Interactive layer (spec §2.3)
Full remote resolution, two mechanisms:
- **Permission gates**: `PermissionRequest` http hook → gateway holds the request → deck
  renders Allow / Deny / Ask-in-terminal → gateway returns
  `decision: { behavior: "allow" | "deny" }`, or **no decision** for Ask-in-terminal (the
  dialog then renders normally). Because `PermissionRequest` fires only for dialogs that
  would actually appear, allowlisted commands stay silent and non-prompting tool calls incur
  zero hook latency. (`PreToolUse` was rejected for this path: it fires on every matched call,
  taxing allowlisted commands with redundant deck taps.)
- **Multi-choice questions**: the *deny-with-reason hack* — `PreToolUse` matcher on
  `AskUserQuestion` shows the choices on the deck, then returns
  `permissionDecision: "deny"` with `permissionDecisionReason: "User selected: <choice>"`,
  which Claude reads as the answer. **Undocumented behavior**: isolated behind its own hook
  matcher and a feature flag, occasional terminal re-asks are accepted as normal, and a canary
  integration test should run after Claude Code upgrades.

### D4. Timeout / fallback policy
Never auto-deny (supersedes spec §5's 9-minute deny valve). "Fall back" means the gateway
responds **without a decision**, letting the terminal dialog appear normally:
- No deck connected → fall back **immediately** (zero added latency, slopdeck invisible).
- Deck connected but silent → fall back at **540s** (under the 600s hook default).
- Gateway unreachable → hook errors are non-blocking; terminal behaves as if slopdeck
  didn't exist (verified platform behavior, no config needed).
For the `AskUserQuestion` hack (`PreToolUse`), the same policy applies with
`permissionDecision: "ask"` as the fallback response, except the silent-deck window is
**60s** (`SLOPDECK_QUESTION_TIMEOUT_MS`) — a stale answer to a question mid-plan derails
the session, while a timed-out question just re-renders in the terminal. The window is
**total for the whole call**: multi-question payloads step through one card (one hold, one
timer), and every answer recombines into the single deny reason — per-question labels for
multi-question calls (`User answered — Auth method: OAuth; Database: Postgres`), a joined
set for `multiSelect` (`User selected: Auth, Search`). The gateway rejects partial or
mismatched answer sets with a 400 that leaves the hook held, so the reason string can
never claim an answer the user didn't give.

### D5. Interception mode
Always intercept while a deck is connected. The deck UI has a one-tap **Pause** that flips the
gateway to passthrough (instant `ask`). No arming ritual, no presence heuristics.

### D6. Phone client

> **Superseded (#57, #56) — replaced by D6a.** The original decision, kept for its reasoning:
>
> > Installed PWA (Add to Home Screen). Wake Lock API keeps the docked screen alive and
> > `navigator.vibrate` provides the docked haptic tap. No native app. **Android-only**: Web
> > Push required service-worker push support that iOS Safari did not offer on a docked,
> > never-launched PWA.
>
> The Android-only constraint was never a judgement about iOS as a platform — it was a
> consequence of Web Push. When #57 removed Web Push (D11a), the only thing forcing that
> constraint went with it.

### D6a. Phone client — web-only, Android **and** iOS
**Replaces D6.** An installed PWA (Add to Home Screen) on either platform. Wake Lock keeps the
docked screen alive; the Deck is web-only and there is still no native app.

**The sole expected difference is the haptic tap.** `navigator.vibrate` is unimplemented in iOS
Safari, so an iPhone Deck flashes without buzzing. Every call site is feature-detected
(`'vibrate' in navigator`), so this degrades silently rather than throwing — the haptic is an
*enhancement* of the boundary flash, never the alert itself. Everything else — the clock, Clawd,
the bubble, takeover cards, question cards, pause, offline — is identical, and #64 walks both
platforms state-by-state to hold that claim honest.

This is a real reduction on iOS, stated plainly rather than buried: a docked iPhone is a
slightly quieter Deck. It is not a degraded one, because D11a already made the *visual* channel
the only alerting channel — the flash is what an Alert **is**, and both platforms flash.

### D7. Activity ticker

> **Superseded (#56) — replaced by D7a.** The original decision, verbatim:
>
> > `PostToolUse` (completed actions only — the ledger never lies about denied/failed calls),
> > registered with matcher `Write|Edit|MultiEdit|NotebookEdit|Bash` so read-only tools never
> > incur a hook round trip. Gateway sub-classifies Bash commands via a regex table
> > (package installs, migrations, docker, git push → highlighted; everything else → dim).
> > History is an in-memory ring buffer; no database anywhere in the system.
>
> Only the *rendering* is superseded — the ingest above survives unchanged in D7a. What it fed
> was a bounded audit strip along the bottom of the Deck, rows sliding in over 150ms, several
> visible at once (see D16, D17 as originally written).
>
> The ticker was designed as a *ledger* — read it and reconstruct what happened. That is the
> wrong job for this object. A Deck is watched peripherally from arm's length, where several
> simultaneous scrolling rows are noise you must stop and *read*, and reading is the one thing
> ambient glancing cannot do. It also fought the layout: a bottom strip competing with the
> clock, and overflow that pushed the mascot around. Replaced by a single line in Clawd's mouth.

### D7a. Tool activity — Clawd's speech bubble
**Replaces D7.** The ingest is unchanged; only the rendering is different. `PostToolUse`
(completed actions only — the ledger never lied about denied or failed calls), registered with
matcher `Write|Edit|MultiEdit|NotebookEdit|Bash` so read-only tools never incur a hook round
trip. The Gateway still sub-classifies Bash commands via a regex table (package installs,
migrations, docker, git push → highlighted; everything else → dim).

What changed is where it lands: **one line at a time, in a speech bubble beside Clawd**, as if
the mascot is narrating. This turns activity from something you *read* into something you
*glance at* — the bubble reports the latest tool call and nothing else, so there is no history
to scan and no strip to overflow.

Two consequences worth recording:

- The bubble's lifetime derives from **Clawd's pose**, not a timer: he speaks exactly while he
  types (a Session is running), and any other pose clears the bubble in the same beat the pose
  changes. One source of truth, so the bubble can never outlive the state that produced it.
- The bubble keeps all **three** risk tiers distinct, where the ticker flattened `high` into
  `highlighted`. A single visible line can afford the resolution a dim scrolling row could not.

The centered SLOPDECK title is the bubble's exact inverse — it steps aside while Clawd speaks
and returns at rest — so the two can never both own the top of the Deck.

History remains an in-memory ring buffer. The only durable store anywhere is the Workspace
key table (D19); no event is ever written to disk.

### D8. Transport
SSE (`EventSource`) server→phone with `Last-Event-ID` replay on reconnect; plain HTTP POSTs
phone→server for prompt resolutions. No WebSockets.

### D9. Stack
Single TypeScript service: **Hono** (Node or Bun) serving the hook API, the SSE stream, and
the static PWA (vanilla TS + service worker — no UI framework). Deployed as one container
behind Caddy.

### D10. Auth
Two scoped static tokens, long random strings in the VPS environment, rotated manually:
- `SLOPDECK_HOOK_TOKEN` — workstation → gateway, sent as
  `"Authorization": "Bearer $SLOPDECK_HOOK_TOKEN"` in hook `headers` with
  `allowedEnvVars: ["SLOPDECK_HOOK_TOKEN"]` (never plaintext in settings.json).
- `SLOPDECK_DECK_TOKEN` — phone → gateway (SSE + resolution POSTs), pasted once into
  the PWA and stored locally.
A leaked deck token cannot forge events; a leaked hook token cannot approve anything.

### D11. Alerts

> **Superseded (#57) — replaced by D11a.** The original decision, kept for its reasoning:
>
> > Context-aware and thresholded, with the channel **chosen by visibility**: a Deck being
> > looked at got an in-page boundary flash + vibrate, while a backgrounded or locked phone
> > got a **Web Push notification** instead, so a completed Turn reached you either way.
> > Threshold: 45s.
>
> The visibility-switching design assumed reaching a user who had walked away was a feature.
> Two things killed it — one a defect, one a boundary — see D11a.

### D11a. Alerts — on-Deck only
**Replaces D11.** Context-aware and thresholded, through exactly one channel:

- Pending Permission Prompts **always** alert (they block a Session) — by taking over the Deck.
- `Stop` Alerts fire only when the Turn ran ≥ ~10s (`SLOPDECK_ALERT_THRESHOLD_MS`) — short
  chat Turns stay silent, so an Alert always means real work finished.
- **One channel: the Deck itself** — in-page boundary flash, plus a haptic tap wherever the
  browser implements it (feature-detected, not platform-gated; see D6a).

Two independent reasons, and either alone would have been sufficient:

**The defect (#57).** Web Push was delivered by a single process-global registry that fanned
*every* Workspace's alerts — carrying the originating Session's project name — to *every*
paired Deck on the gateway. That is a cross-tenant leak of exactly the boundary D1a calls the
core safety property. It was removed rather than repaired: with no server-side notification
channel there is no shared registry to leak through, which is a stronger guarantee than a
correct one would have been.

**The boundary (#56).** slopdeck is watched, not carried — being looked at is the medium. A
phone nobody is looking at is now **deliberately silent**. The Deck is an ambient cockpit you
glance at, not a pager, and anything demanding attention away from the desk is out of scope.
This is a deliberate limit, not a missing feature: an ambient object that can also interrupt
you anywhere is just a notification app with a nicer clock, and it would compete with Claude
Code's own notifications instead of occupying the desk-surface niche that justifies it.

> **Amended (#61).** The threshold was 45s, calibrated when crossing it could fire an OS
> notification and the cost of a false positive was an interruption. With the on-Deck flash as
> the only channel that cost is gone, and 45s left the Deck visually inert through most real
> Turns — suppressing the liveliness it exists to show. Lowered to ~10s: still silent on
> trivial conversational Turns, visibly responsive during work. Expected to be tuned by feel.

### D12. Visual language (source: CCSHARE DESIGN.md + pixel Claude starburst + Clawd ASCII)
Retro 8-bit / terminal aesthetic adopted wholesale: `#0c0c0c` background, `#FF6B00` primary
accent, 4-color animation palette (`#FF6B00 #4ade80 #3b82f6 #a855f7`), hard solid borders,
`border-radius: 0` everywhere, clicky pixel buttons (hard drop-shadow compressing on press).
**Ambient-first adaptation** for the always-on OLED: idle and running states render dim
(~35–45% luminance, desaturated), the whole layout pixel-shifts a few px every minute
(burn-in protection), and nothing sits at full brightness statically. Full-saturation color and
CRT effects are reserved for prompt arrival and done-alerts.

### D13. Typography
Three tiers: **Press Start 2P** for clock digits, headers, and button labels; **VT323** for
the speech bubble's line and secondary chrome; a **crisp real monospace** (JetBrains Mono or IBM Plex
Mono) exclusively for `tool_input` payloads on approval cards — commands, paths, and diffs
must be legible and glyph-unambiguous where misreading has consequences.

### D14. State system & mascot
One accent per deck state, readable from peripheral vision:
dim white = idle · orange = session running · green = done flash · yellow = prompt pending
(takeover) · purple = paused · gray + scanline static = gateway disconnected.
**Clawd is the live state indicator**, and every Deck state has exactly one pose — a state with
no expression is an incomplete state: sleeping (idle), typing/bobbing (running), waving (done),
alarmed (prompt pending), paused, offline. Pose precedence is deliberate and matches the accents:
offline outranks everything (a card a dead stream cannot answer must not beckon), then a pending
prompt, then the bounded handshake wave, then paused, then whatever the Session is doing.

### D15. Approval touch model
Asymmetric friction — accidental contact can only produce safe outcomes on a desk-exposed
screen: **Deny** and **Ask-in-terminal** are single taps; **Allow** is hold-to-fill (~500ms,
pixel-art charge bar), with a longer hold for commands the gateway's regex table classifies as
high-risk (rm, force-push, migrations, deploys).

### D16. Layout
**Landscape-primary** desk-clock layout: large digits across the width, Clawd and his speech
bubble sharing one row above the clock (the bubble sits at the mascot's right, so it drifts
with him under the burn-in shift instead of desyncing), approval card as full-screen takeover
with side-by-side actions. Portrait is a functional but unpolished fallback.

> **Amended (#56).** The bottom ticker strip this originally described is gone with D7 —
> along with the overflow it caused. The bubble occupies the mascot's row, not a strip of
> its own.

### D17. Motion budget
Idle is near-still: Clawd blink (~30s), 1Hz colon pulse, minute pixel-shift. State changes get
one stripe-wipe under 600ms. The running state's only loop is Clawd typing. The full CCSHARE
multi-stripe CRT choreography fires on exactly one event — permission prompt arrival. Done =
green boundary flash + Clawd wave, then stillness. No continuous float loops.

> **Amended (#56).** The ticker's 150ms row slide is gone with D7. The bubble does not animate
> in per line: it appears and clears with Clawd's pose (D7a), so a run of rapid tool calls
> changes the *text* without restarting an animation — motion that tracked tool-call rate was
> the busiest thing on an object whose whole budget is near-stillness.

### D18. Branding
Public repo ships the pixel Claude starburst and Clawd as-is (trademark exposure understood
and accepted). Hedge: all brand assets live in one swappable `brand/` directory referenced by
token, so a forced rebrand is an asset swap, not a refactor.

### D19. Data handling & privacy posture
A hosted Gateway (D1a) sees other people's work, so what it holds is a design decision, not an
operational footnote. The posture is **honest rather than reassuring**: state what transits,
keep it in memory, and make self-hosting a real alternative instead of a disclaimer.

**What transits the Gateway.** Hook payloads carry the material the Deck must render: the
**project path** (`cwd`, whose basename becomes the Session title), the **command or file path**
of each completed tool call, **tool names**, and `session_id`. Permission and Question cards
additionally carry the **exact `tool_input` payload** — that is the point of D15's no-blind-approvals
rule, and it means command text and file contents-in-argument reach the Gateway. slopdeck does
not see the conversation, the model's output, or file contents it was not handed in a payload.

**Events are memory-only.** The ring buffer and every live runtime are process memory. No event
is written to disk, and there is no database of activity anywhere. A restart drops event history
and any Held Prompt — which is safe precisely because of D4: a dropped prompt falls back to the
terminal and is never auto-denied.

**Keys are stored hashed.** The Workspace key table is the one durable store, and it holds
SHA-256 hashes, never key material. Verification is timing-safe. A dump of that table does not
yield a working Hook Key or Deck Key. (Fast hash by decision — a 256-bit random token is
unguessable, so a slow KDF would only tax the request path.)

**The idle sweep.** On the hosted Gateway, Workspaces idle past `SLOPDECK_EPHEMERAL_TTL_MS`
(default **7 days**) are deleted outright — the store row and the in-memory runtime together.
Ingest and stream activity push `last_seen` forward, so only genuinely abandoned Workspaces are
collected. Abandoned data ages out by construction rather than by policy.

**Self-hosting is the alternative**, and the honest framing is that it changes *who operates the
box*, not what the software does — the same code, the same isolation rules, the same payloads.
It is the answer to "I would rather this never leave my infrastructure," which is a legitimate
answer that no amount of hosted-side assurance can substitute for.

## Settled by design (no open question)

- Session timer: `UserPromptSubmit` starts, `Stop` freezes + alerts. `SubagentStop` is ignored
  (subagent churn would strobe the clock).
- `permissions.defaultMode` stays `"default"`. The spec's `dontAsk` recommendation is dropped:
  wrong key name, and it removes the terminal fallback this design depends on.
- Concurrent prompts (any sessions): FIFO queue on the deck, one rendered at a time,
  queue-depth badge. The badge counts what waits *behind* the visible card (`+N QUEUED`) —
  the takeover itself already announces the first prompt — and disappears when nothing waits.
  Cards attribute themselves in two tiers: the project name at card-heading scale and full
  brightness — the deck renders one session large, but a held prompt may come from another,
  so the card names its own project rather than leaning on the chrome behind it — with the
  `sessionId` prefix small and dim beside it, so two sessions in one project stay tellable
  apart. Attribution never outweighs the payload, which remains the card's primary read.
- Approval surfaces always show `tool_name` and the salient `tool_input` (command text,
  file path) — no blind approvals.
- All slopdeck event state is in-memory; a gateway restart loses only event history and any
  Held Prompt (which then falls back per D4 — this is why a restart is safe to do at any time,
  and why deploys are deliberately manual rather than CI-triggered). The Workspace key table is
  the sole exception, and persists across restarts only when `SLOPDECK_DB_PATH` points at a
  mounted volume; unset, it is in-memory too and a restart re-mints.
- D11's alert decision is made entirely on the phone, by the same pure reducer, from the
  frames that workspace's own SSE stream delivered. The gateway mirrors no deck state and
  sends no notification of its own (#57), so there is no shared registry to leak through.
- Alerts are news, not history: a stop older than ~10s at receipt never alerts. A reloading
  deck (no `Last-Event-ID`) replays the whole ring buffer — the clock absorbs it silently
  and only near-live stops flash. With the gateway out of the alert path (#57), this
  staleness guard is the deck's alone.

## Spec corrections

| Spec claim | Reality |
|---|---|
| Hook output `"selected_choice"` answers a question | Fiction — no mechanism exists; replaced by deny-with-reason hack (D3) |
| `PermissionRequest` output uses `permissionDecision` | Real event, wrong schema — it returns `decision: { behavior: "allow" \| "deny" }`; it is the right interception point and drives D3 |
| 9-minute timeout → auto-`deny` | Auto-deny injects a fake refusal mid-task; replaced with `ask` fallback (D4) |
| `"defaultPermissionMode": "dontAsk"` | Wrong key (`permissions.defaultMode`); mode dropped entirely |
| Hook timeout "extended to 10 minutes in v2.1.x" | 600s is simply the configurable default for command/http hooks |
| `navigator.vibrate` haptic | Dead on iOS Safari; fine on Android. Now feature-detected rather than platform-gating the product — iOS is supported and flashes without buzzing (D6a) |
| "Short-lived cryptographically signed keys" | Two scoped static tokens (D10); short-lived tokens would dark the docked deck on expiry |

## Open items

None. (PermissionRequest decision capability was verified against the docs — it can resolve
dialogs and fires only for genuine prompts — and D3/D4 were updated accordingly.)

## Revised MVP release map

| Phase | Scope | Deliverables |
|---|---|---|
| 1 | Gateway skeleton | Hono service (event ingest, SSE stream, token middleware), Docker + Caddy deploy on VPS, hook config generator, PWA shell with idle clock |
| 2 | Ambient core | `UserPromptSubmit`/`Stop` timer states, `PostToolUse` ingest + Bash classifier (rendered as a ticker here; replaced by Clawd's speech bubble in #56, D7a), alert engine (flash/vibrate, 45s threshold; Web Push shipped here and was removed in #57), session labeling, themed UI (D12–D14, D16–D17: dim ambient states, Clawd indicator, landscape clock) |
| 3 | Interactive | `PermissionRequest` interception UI (Allow/Deny/Ask-in-terminal, hold-to-Allow per D15, prompt-arrival choreography per D17), Pause toggle, 540s no-decision fallback, FIFO prompt queue, AskUserQuestion hack (`PreToolUse`) behind feature flag + canary test |
