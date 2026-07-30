# slopdeck — Domain Glossary

The shared language of slopdeck, and the vocabulary source of truth: where a
term below carries a specific meaning, that meaning is this document's — in the
README, in the design record, in issues, and in code.

**Terms only.** An entry says *what a thing is*, and where a definition would be
incomplete without it, *what follows from being that thing* — the Deck being an
object rather than a dashboard is part of what the word denotes, not a
justification for it. What an entry never carries is the argument for a choice,
the alternatives weighed, or how any of it is built. Those live in
[DECISIONS.md](DECISIONS.md), which is also where the product definition sits.

## Deck

The phone. A docked, always-on, landscape screen that renders the live state of
one Workspace — a cockpit for Claude Code, sat beside the monitor.

A Deck is a *view*, never a source of truth: it holds no state the Gateway
cannot replay to it. "The deck" and "the phone" are the same thing; prefer
**Deck**.

The Deck is an *object*, not a dashboard. It is watched peripherally while
attention is elsewhere, so its character, motion, and composure under every
state are product surface, not decoration. A Deck that renders blank, stale, or
inconsistent has failed at its primary job even when the data underneath is
correct.

## Clawd

The mascot rendered on the Deck, and the Deck's primary means of expressing
state (typing, waving, sleeping, alarmed, paused, offline). Clawd is how a
glance becomes information without reading. Each Deck state has exactly one
Clawd expression; a state with no expression is an incomplete state.

## Workspace

The isolation unit and the tenancy boundary. One Workspace owns its events, its
pause state, its held prompts, its connected Decks, and its notification
targets. Nothing crosses a Workspace boundary — this is the product's core
safety property, not an implementation detail.

A Workspace is *not* a user, an account, or a machine. It is closer to "one
person's slopdeck setup". One human may hold several.

## Gateway

The server. Receives hook calls from Claude Code on the Workstation, holds
blocking prompts open, and streams events to Decks. May be **hosted** (operated
by the slopdeck maintainer) or **self-hosted** (operated by the user). Both run
the same code and the same isolation rules.

## Workstation

The developer's machine, where Claude Code actually runs. Reaches the Gateway
through hooks. Never talks to the Deck directly.

## Session

One Claude Code conversation, identified by `session_id` and labelled by the
basename of its working directory (its **project name**). A Workspace may have
several concurrent Sessions.

## Active Session

The one Session the Deck renders large — the most recent to emit. Other running
Sessions are acknowledged by count, never rendered side by side: the Deck shows
*one* thing clearly rather than several things poorly.

The consequence is that anything demanding a decision must **name its own
Session**. A Held Prompt may come from a Session that is not the Active one, so
its project name is part of the prompt, not context the Deck can assume.

## Turn

One prompt-to-stop cycle within a Session. Begins at `UserPromptSubmit`, ends at
`Stop`. The Session clock times a Turn; Alerts fire on Turn completion.

## Hook Key / Deck Key

The two scoped credentials of a Workspace. The **Hook Key** authenticates the
Workstation's ingest (writing events). The **Deck Key** authenticates a Deck's
stream (reading events, answering prompts). They are never interchangeable: a
leaked QR code exposes reading, not writing.

## Held Prompt

A blocking Claude Code request the Gateway is keeping open while a Deck decides.
Two kinds:

- **Permission Prompt** — from a `PermissionRequest` hook. Answerable as allow,
  deny, or *no decision* (the terminal dialog proceeds).
- **Question Prompt** — from an `AskUserQuestion` `PreToolUse` hook. Answered by
  choice selection. Rests on undocumented behavior.

A Held Prompt always resolves — by Deck answer, by timeout, or by Fallback.

## Fallback

Any path where a Held Prompt returns *no decision* and the terminal takes over:
no Deck connected, Gateway paused, timeout, or unrecognised payload. A Fallback
is a normal outcome, never an error, and never an auto-deny.

## Alert

The Deck visibly reacting to a completed Turn: a boundary flash and a haptic
tap on the Deck itself. Short Turns stay silent, so an Alert always means real
work finished.

An Alert is **on-Deck only**: it exists on the screen and nowhere else. A phone
that is locked, backgrounded, or out of sight receives nothing. There is no
off-Deck notification of any kind.

## Pause (Passthrough)

A Workspace-scoped switch. "Pause" is the user-facing name and the preferred
term; "Passthrough" describes the Gateway's resulting behaviour and appears in
code. While paused, the Gateway intercepts nothing and
every Held Prompt falls back to the terminal instantly. Pausing one Workspace
never affects another.

## Bubble

The single line of text beside Clawd, reporting the latest completed tool call —
the command, the file path, the tool name. Clawd speaks it exactly while he
types; any other pose clears it.

The Bubble shows *one* thing, never a history.

It replaced the **Ticker**, a bottom strip of several scrolling rows. The term
Ticker is retired: it names nothing in the current product, and survives only in
the design record and in one internal identifier
(`TICKER_TOOL_MATCHER`, the hook matcher it once fed).

## Takeover

The full-screen card a Held Prompt raises on the Deck, displacing the clock. A
Takeover always names its own Session, always shows the tool name and the
salient payload, and exists to be answered.

## Hosted / Self-hosted

The two ways a Gateway is operated. **Hosted** is run by the slopdeck
maintainer; **self-hosted** is run by the user, on their own machine. Both run
the same code and the same isolation rules, and the Workspace boundary is
identical in each.

## Mint

Creating a Workspace and its two keys. Hosted minting is public and
unauthenticated; local minting is trusted to localhost.

## Idle Sweep

The periodic deletion of Workspaces that have not been seen for longer than the
ephemeral TTL — both the stored keys and the in-memory runtime. Ingest and
stream activity keep a Workspace alive.
