import { describe, expect, it } from 'vitest'
import {
  answerTarget,
  cardRender,
  initialPrompts,
  initialQuestionDraft,
  reducePrompts,
  reduceQuestionDraft,
  sendable,
  settlesCard,
  type PendingPrompt,
  type QuestionSpec,
} from '../src/pwa/deck-reducer.js'
import { buildApp } from './helpers.ts'

const permission = (
  promptId: string,
  overrides: Partial<Omit<Extract<PendingPrompt, { kind: 'permission' }>, 'kind'>> = {},
): PendingPrompt => ({
  kind: 'permission',
  promptId,
  sessionId: 'session-abcdef0123456789',
  title: 'my-app',
  tool: 'Bash',
  detail: 'rm -rf build',
  risk: 'routine',
  ...overrides,
})

const single = (question: string, options: string[]): QuestionSpec => ({
  question,
  header: '',
  options,
  multiSelect: false,
})

const multi = (question: string, options: string[]): QuestionSpec => ({
  ...single(question, options),
  multiSelect: true,
})

const question = (promptId: string, questions: QuestionSpec[]): PendingPrompt => ({
  kind: 'question',
  promptId,
  sessionId: 'session-abcdef0123456789',
  title: 'my-app',
  questions,
})

describe('card render decision', () => {
  it('projects nothing to show on an empty queue — the takeover hides and no card is shown', () => {
    const render = cardRender(initialPrompts, initialQuestionDraft, null)

    expect(render.visible).toBe(false)
    expect(render.kind).toBeNull()
    expect(render.promptId).toBeNull()
    expect(render.questions).toEqual([])
    // Nothing is shown, so nothing carried over from a previous card can be
    // mistaken for still-current — a hold or draft belongs to no card here.
    expect(render.cardChanged).toBe(false)
    expect(render.draftValid).toBe(false)
  })

  it('projects a permission card: the tool head, the untrusted detail as the payload, and the actions rail', () => {
    const prompts = [permission('p-1')]

    const render = cardRender(prompts, initialQuestionDraft, null)

    expect(render.visible).toBe(true)
    expect(render.promptId).toBe('p-1')
    expect(render.kind).toBe('permission')
    expect(render.heading).toBe('▲ Bash')
    expect(render.payload).toBe('rm -rf build')
    // Attribution splits so the renderer can size the two halves apart: the
    // project answers "which project is asking me?" and gets card-heading
    // scale; the session prefix only disambiguates two sessions in one project.
    expect(render.project).toBe('my-app')
    expect(render.sessionTag).toBe('session-')
    // The Allow/Deny rail belongs to permission cards; the option list does not.
    expect(render.showActions).toBe(true)
    expect(render.options).toEqual([])
    expect(render.risk).toBe('routine')
  })

  it('carries the high-risk tier through to the card so the hold can scale to it', () => {
    const render = cardRender([permission('p-1', { risk: 'high' })], initialQuestionDraft, null)

    expect(render.risk).toBe('high')
  })

  it('omits the session tag when the prompt carries no session id — the project still names itself', () => {
    const render = cardRender(
      [permission('p-1', { sessionId: '' })],
      initialQuestionDraft,
      null,
    )

    expect(render.project).toBe('my-app')
    expect(render.sessionTag).toBe('')
  })

  it('attributes a question card the same way — a held prompt names its project whichever kind it is', () => {
    const render = cardRender(
      [question('q-1', [single('Auth?', ['OAuth', 'API key'])])],
      initialQuestionDraft,
      null,
    )

    expect(render.project).toBe('my-app')
    expect(render.sessionTag).toBe('session-')
  })

  it('keeps two sessions in one project tellable apart through the session tag alone', () => {
    const one = cardRender(
      [permission('p-1', { sessionId: 'aaaaaaaa-1111' })],
      initialQuestionDraft,
      null,
    )
    const two = cardRender(
      [permission('p-2', { sessionId: 'bbbbbbbb-2222' })],
      initialQuestionDraft,
      null,
    )

    expect(one.project).toBe(two.project)
    expect(one.sessionTag).not.toBe(two.sessionTag)
  })

  it('carries the project name whole — truncation is the renderer\'s business, not the projection\'s', () => {
    const longName = 'a-very-long-monorepo-package-name-that-would-overrun-the-card'

    const render = cardRender(
      [permission('p-1', { title: longName })],
      initialQuestionDraft,
      null,
    )

    expect(render.project).toBe(longName)
  })

  it('shows nothing to attribute on an empty queue', () => {
    const render = cardRender(initialPrompts, initialQuestionDraft, null)

    expect(render.project).toBe('')
    expect(render.sessionTag).toBe('')
  })

  it('projects a question card at the draft step: the question as payload, choices as options, no rail', () => {
    const prompts = [question('q-1', [single('Auth?', ['OAuth', 'API key'])])]

    const render = cardRender(prompts, initialQuestionDraft, null)

    expect(render.kind).toBe('question')
    expect(render.heading).toBe('? QUESTION')
    expect(render.payload).toBe('Auth?')
    expect(render.showActions).toBe(false)
    expect(render.options).toEqual([
      { choice: 'OAuth', selected: false },
      { choice: 'API key', selected: false },
    ])
    // A single-select step commits on the tap itself — no confirm to render.
    expect(render.confirm).toBeNull()
  })

  it('prefixes the header and a step counter only when a call holds more than one question', () => {
    const questions = [
      { ...single('Auth?', ['OAuth']), header: 'Auth method' },
      single('DB?', ['Postgres']),
    ]
    const prompts = [question('q-1', questions)]

    const first = cardRender(prompts, initialQuestionDraft, 'q-1')
    expect(first.payload).toBe('(1/2) Auth method — Auth?')

    const advanced = reduceQuestionDraft(questions, initialQuestionDraft, {
      type: 'tap',
      choice: 'OAuth',
    })
    expect(cardRender(prompts, advanced, 'q-1').payload).toBe('(2/2) DB?')
  })

  it('marks the chosen options pressed on a multiSelect step and offers a counted confirm', () => {
    const questions = [multi('Features?', ['Auth', 'Billing', 'Search'])]
    const prompts = [question('q-1', questions)]

    const draft = reduceQuestionDraft(questions, initialQuestionDraft, {
      type: 'tap',
      choice: 'Billing',
    })
    const render = cardRender(prompts, draft, 'q-1')

    expect(render.options).toEqual([
      { choice: 'Auth', selected: false },
      { choice: 'Billing', selected: true },
      { choice: 'Search', selected: false },
    ])
    expect(render.confirm).toEqual({ label: 'CONFIRM (1)', disabled: false })
  })

  it('disables the confirm while nothing is chosen — an empty set is not an answer', () => {
    const prompts = [question('q-1', [multi('Features?', ['Auth', 'Billing'])])]

    const render = cardRender(prompts, initialQuestionDraft, 'q-1')

    expect(render.confirm).toEqual({ label: 'CONFIRM', disabled: true })
  })

  it('reports the queue depth badge so the answerer knows what waits behind the card', () => {
    const prompts = [permission('p-1'), permission('p-2'), permission('p-3')]

    expect(cardRender(prompts, initialQuestionDraft, null).queueBadge).toBe('+2 QUEUED')
    expect(cardRender([permission('p-1')], initialQuestionDraft, null).queueBadge).toBe('')
  })

  it('flags the card as changed when the visible prompt is not the one already shown', () => {
    const prompts = [permission('p-2')]

    expect(cardRender(prompts, initialQuestionDraft, 'p-1').cardChanged).toBe(true)
    expect(cardRender(prompts, initialQuestionDraft, 'p-2').cardChanged).toBe(false)
  })

  // #62's seam: a draft is only ever valid for the card it was composed
  // against, so a stale answer can be discarded rather than sent.
  it('invalidates the draft when the visible card is not the one the draft was composed against', () => {
    const questions = [single('Auth?', ['OAuth', 'API key'])]
    const prompts = [question('q-2', questions)]

    // The draft was composed while q-1 was shown; q-2 is now at the head.
    expect(cardRender(prompts, initialQuestionDraft, 'q-1').draftValid).toBe(false)
    expect(cardRender(prompts, initialQuestionDraft, 'q-2').draftValid).toBe(true)
  })

  it('invalidates the draft against a permission card — a question draft can never answer one', () => {
    const render = cardRender([permission('p-1')], initialQuestionDraft, 'p-1')

    expect(render.draftValid).toBe(false)
  })

  // #63's seam: the last answer's POST is in flight and the draft is spent, so
  // the card holds its last frame rather than projecting an empty one.
  it('holds the last frame when the draft is exhausted rather than projecting a blank card', () => {
    const questions = [single('Auth?', ['OAuth', 'API key'])]
    const prompts = [question('q-1', questions)]

    const exhausted = reduceQuestionDraft(questions, initialQuestionDraft, {
      type: 'tap',
      choice: 'OAuth',
    })
    const render = cardRender(prompts, exhausted, 'q-1')

    expect(render.visible).toBe(true)
    expect(render.hold).toBe(true)
    // A held frame carries no fresh content for the renderer to paint over the
    // last one — that is what keeps the card from blanking mid-POST.
    expect(render.payload).toBeNull()
    expect(render.options).toEqual([])
    expect(render.confirm).toBeNull()
  })

  it('holds rather than blanks when a stale draft outruns a fresh card’s question list', () => {
    // A two-step draft left over from a longer call, now pointing past the end
    // of the visible card's questions: still a hold, never an empty card.
    const stale = { step: 2, answers: [['a'], ['b']], selected: [] }
    const prompts = [question('q-1', [single('Auth?', ['OAuth'])])]

    const render = cardRender(prompts, stale, 'q-1')

    expect(render.hold).toBe(true)
    expect(render.payload).toBeNull()
  })

  it('never holds a permission card — it has no draft to exhaust', () => {
    const render = cardRender([permission('p-1')], { step: 3, answers: [], selected: [] }, 'p-1')

    expect(render.hold).toBe(false)
    expect(render.payload).toBe('rm -rf build')
  })

  it('renders the head of the FIFO queue — the terminal blocked longest is answered first', () => {
    const prompts = reducePrompts(
      reducePrompts(initialPrompts, {
        type: 'permission',
        promptId: 'p-1',
        sessionId: 's1',
        title: 'first',
        tool: 'Bash',
        detail: 'ls',
      }),
      {
        type: 'permission',
        promptId: 'p-2',
        sessionId: 's2',
        title: 'second',
        tool: 'Write',
        detail: 'src/index.ts',
      },
    )

    expect(cardRender(prompts, initialQuestionDraft, null).promptId).toBe('p-1')
  })

  it('coerces a question card with no questions to a held frame rather than a blank one', () => {
    const render = cardRender([question('q-1', [])], initialQuestionDraft, 'q-1')

    expect(render.visible).toBe(true)
    expect(render.hold).toBe(true)
  })

  // #63's headline defect, end to end at the seam: the final answer is posted,
  // and while that POST is in flight an unrelated event lands and re-renders.
  it('still holds when an event arrives mid-answer — a queued prompt behind the head cannot blank the card', () => {
    const questions = [single('Auth?', ['OAuth', 'API key'])]
    const prompts = [question('q-1', questions)]

    // The last choice is tapped: the draft is spent and the answer's POST is
    // in flight, so the card is holding its last frame.
    const exhausted = reduceQuestionDraft(questions, initialQuestionDraft, {
      type: 'tap',
      choice: 'OAuth',
    })
    expect(cardRender(prompts, exhausted, 'q-1').hold).toBe(true)

    // A second prompt arrives behind the head — the visible card is unchanged,
    // so the draft is not reset and the frame must still hold rather than
    // re-project through the exhausted draft as an empty card.
    const withQueued = reducePrompts(prompts, {
      type: 'permission',
      promptId: 'p-2',
      sessionId: 's2',
      title: 'other',
      tool: 'Bash',
      detail: 'ls',
    })
    const during = cardRender(withQueued, exhausted, 'q-1')

    expect(during.promptId).toBe('q-1')
    expect(during.cardChanged).toBe(false)
    expect(during.hold).toBe(true)
    // The badge still updates — chrome outside the held body stays current.
    expect(during.queueBadge).toBe('+1 QUEUED')
  })
})

// #63: the card is an object being looked at. A down stream must show on the
// card itself, and a tap against one must answer the finger rather than fail
// into silence — the projection decides both.
describe('a card under a down stream', () => {
  it('reports a live card as connected and answerable — the default is a working stream', () => {
    const render = cardRender([permission('p-1')], initialQuestionDraft, 'p-1')

    expect(render.disconnected).toBe(false)
    expect(render.notice).toBe('')
  })

  it('marks the card disconnected and says so on the card itself', () => {
    const render = cardRender([permission('p-1')], initialQuestionDraft, 'p-1', {
      connected: false,
    })

    expect(render.visible).toBe(true)
    expect(render.disconnected).toBe(true)
    // The card carries its own account of why a tap will not land — the deck's
    // OFFLINE chrome is behind the takeover and cannot be read through it.
    expect(render.notice).toBe('GATEWAY UNREACHABLE — RECONNECTING')
  })

  it('keeps painting the held prompt while disconnected — the decision is still the one to make', () => {
    const prompts = [question('q-1', [single('Auth?', ['OAuth', 'API key'])])]

    const render = cardRender(prompts, initialQuestionDraft, 'q-1', { connected: false })

    // A down stream is not a settled prompt: the terminal is still blocked, so
    // the card keeps its content and its choices rather than emptying out.
    expect(render.payload).toBe('Auth?')
    expect(render.options).toEqual([
      { choice: 'OAuth', selected: false },
      { choice: 'API key', selected: false },
    ])
  })

  it('reconnecting restores an answerable card without anything else changing', () => {
    const prompts = [permission('p-1')]

    const down = cardRender(prompts, initialQuestionDraft, 'p-1', { connected: false })
    const back = cardRender(prompts, initialQuestionDraft, 'p-1', { connected: true })

    expect(down.disconnected).toBe(true)
    expect(back.disconnected).toBe(false)
    expect(back.notice).toBe('')
    // Nothing but the connection facts differ — no reload, no re-arming.
    expect({ ...down, disconnected: false, notice: '' }).toEqual(back)
  })

  it('carries no disconnected notice when there is no card to carry it', () => {
    const render = cardRender(initialPrompts, initialQuestionDraft, null, { connected: false })

    expect(render.visible).toBe(false)
    expect(render.notice).toBe('')
    expect(render.disconnected).toBe(false)
  })
})

describe('binding an answer to the prompt it was composed against', () => {
  it('names the visible card when the draft belongs to it — the answer goes where it was composed', () => {
    const prompts = [question('q-1', [single('Auth?', ['OAuth'])])]

    expect(answerTarget(cardRender(prompts, initialQuestionDraft, 'q-1'), 'q-1')).toBe('q-1')
  })

  it('discards an answer composed against a card the queue has since moved past', () => {
    // The head swapped between the render that drew the buttons and the tap:
    // the draft belongs to q-1, but q-2 is what a live read would answer.
    const prompts = [question('q-2', [single('Auth?', ['OAuth'])])]

    expect(answerTarget(cardRender(prompts, initialQuestionDraft, 'q-2'), 'q-1')).toBeNull()
  })

  it('discards an answer aimed at a card that is no longer the head, even when it still queues behind', () => {
    const prompts = [question('q-2', [single('Auth?', ['OAuth'])]), question('q-1', [single('DB?', ['Postgres'])])]

    // q-1 is still held — but it is not the card the answer can settle, since
    // the deck only ever answers the head. Sending it would answer q-2's hold
    // with q-1's intent.
    expect(answerTarget(cardRender(prompts, initialQuestionDraft, 'q-2'), 'q-1')).toBeNull()
  })

  it('discards an answer when the queue has drained entirely', () => {
    expect(answerTarget(cardRender(initialPrompts, initialQuestionDraft, null), 'q-1')).toBeNull()
  })

  it('discards a question answer aimed at a permission card — the rail is the only way that one settles', () => {
    const prompts = [permission('p-1')]

    expect(answerTarget(cardRender(prompts, initialQuestionDraft, 'p-1'), 'p-1')).toBeNull()
  })

  it('names a permission card for the rail, which composes no draft', () => {
    const prompts = [permission('p-1')]
    const render = cardRender(prompts, initialQuestionDraft, 'p-1')

    // The Allow/Deny rail carries no draft to invalidate, so it binds on the
    // prompt id alone — but it must still be the card the finger started on.
    expect(answerTarget(render, 'p-1', { rail: true })).toBe('p-1')
    expect(answerTarget(render, 'p-0', { rail: true })).toBeNull()
  })

  it('discards a rail decision aimed at a question card — Allow can never answer a question', () => {
    const prompts = [question('q-1', [single('Auth?', ['OAuth'])])]

    expect(answerTarget(cardRender(prompts, initialQuestionDraft, 'q-1'), 'q-1', { rail: true })).toBeNull()
  })

  // #63: an unreachable Gateway is not a reason to *discard* a decision — it is
  // a reason not to send one yet. Binding stays the binding question, so a card
  // still names its target while the link is down; `sendable` decides the rest.
  it('still binds an answer to its card while the Gateway is unreachable — discarding is a different question', () => {
    const prompts = [question('q-1', [single('Auth?', ['OAuth'])])]
    const render = cardRender(prompts, initialQuestionDraft, 'q-1', { connected: false })

    expect(answerTarget(render, 'q-1')).toBe('q-1')
  })

  it('discards an answer composed against a card whose draft is stale even where the id still matches', () => {
    // A card re-entered the head after being shown, answered, and re-rendered:
    // the projection says the draft is not this card's, so nothing may be sent.
    const prompts = [question('q-1', [single('Auth?', ['OAuth'])])]
    const render = cardRender(prompts, initialQuestionDraft, 'other')

    expect(render.draftValid).toBe(false)
    expect(answerTarget(render, 'q-1')).toBeNull()
  })
})

describe('what may be sent while the Gateway is unreachable', () => {
  const up = () => cardRender([permission('p-1')], initialQuestionDraft, 'p-1')
  const down = () =>
    cardRender([permission('p-1')], initialQuestionDraft, 'p-1', { connected: false })

  it('sends every decision while the Gateway is reachable', () => {
    for (const action of ['allow', 'deny', 'ask', 'answer']) {
      expect(sendable(up(), action)).toBe(true)
    }
  })

  it('blocks the committing decisions while the Gateway is unreachable', () => {
    // Allow, Deny, and a composed answer set all settle the hold — none of them
    // can reach a Gateway that is down, so the tap is refused visibly instead.
    expect(sendable(down(), 'allow')).toBe(false)
    expect(sendable(down(), 'deny')).toBe(false)
    expect(sendable(down(), 'answer')).toBe(false)
  })

  // D4: "Never auto-deny." Falling back to the terminal is a normal outcome,
  // and being disconnected is exactly when the answerer needs that escape —
  // refusing it would trap them into deciding on a phone that cannot answer.
  it('always sends the terminal escape — a disconnected answerer must never be trapped on the phone', () => {
    expect(sendable(down(), 'ask')).toBe(true)
  })
})

describe('what genuinely settles a card', () => {
  it('settles on success — the gateway took the answer', () => {
    expect(settlesCard(200)).toBe(true)
  })

  it('settles on an explicit already-resolved — it is no longer pending anywhere', () => {
    expect(settlesCard(404)).toBe(true)
  })

  it('does not settle on a validation rejection — the prompt is still held, so the card stays answerable', () => {
    // The gateway 400s a mismatched answer set WITHOUT resolving the hold;
    // clearing here is exactly the phantom card the user sees vanish.
    expect(settlesCard(400)).toBe(false)
  })

  it('does not settle on an auth failure or a server fault — nothing was resolved', () => {
    expect(settlesCard(401)).toBe(false)
    expect(settlesCard(403)).toBe(false)
    expect(settlesCard(429)).toBe(false)
    expect(settlesCard(500)).toBe(false)
    expect(settlesCard(502)).toBe(false)
  })

  it('does not settle on an unknown or absent status — only a proven settlement clears a card', () => {
    expect(settlesCard(undefined)).toBe(false)
    expect(settlesCard(0)).toBe(false)
    expect(settlesCard(Number.NaN)).toBe(false)
  })

  it('settles on any 2xx the gateway may grow — success is success', () => {
    expect(settlesCard(201)).toBe(true)
    expect(settlesCard(204)).toBe(true)
  })
})

describe('the served deck document renders over the shared decision', () => {
  it('imports the card decision from the shared module', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    expect(html).toMatch(/import\s*\{[\s\S]*?\bcardRender\b[\s\S]*?\}\s*from\s*'\/deck-reducer\.js'/)
  })

  it('holds the last painted frame rather than painting a held one empty', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function paintCardBody'))
    // A held frame is the answer's POST in flight: the painter returns before
    // touching the body at all, so the last frame stays exactly as it is.
    // Falling through to paint a null payload is what blanked the card.
    expect(script).toMatch(/if \(render\.hold\) return/)
    // The early return must come before anything that writes the body — a
    // hold that painted first and returned after would blank it just the same.
    const painter = script.slice(0, script.indexOf('questionOptions.replaceChildren'))
    expect(painter.indexOf('if (render.hold) return')).toBeLessThan(
      painter.indexOf('approvalPayload.textContent'),
    )
    // The rail-owns-no-options clear no longer doubles as the hold path.
    expect(script).not.toMatch(/render\.showActions \|\| render\.hold/)
  })

  it('paints the disconnected notice from the projection rather than deciding it in the DOM', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The card says the stream is down on the card itself — the deck's OFFLINE
    // chrome sits behind the takeover and cannot be read through it.
    expect(html).toContain('approval-notice')
    const script = html.slice(html.indexOf('function renderApproval'))
    expect(script).toContain('render.notice')
    expect(script).toContain('render.disconnected')
    // The string and the decision both come from the shared module.
    expect(script).not.toContain('GATEWAY UNREACHABLE')
  })

  it('projects the card against the live connection state, so reconnecting repaints it', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Every card projection is taken with the stream's state, and the connect
    // handlers repaint the card — so the card recovers without a reload.
    const script = html.slice(html.indexOf('function renderApproval'))
    expect(script).toMatch(/cardRender\(prompts, questionDraft, shownPromptId, \{ connected \}\)/)
    expect(script.match(/cardRender\(prompts, questionDraft, shownPromptId(?!, \{ connected \})/g)).toBeNull()
    // onopen/onerror both repaint the takeover, not just the deck behind it.
    const connectScript = html.slice(html.indexOf('function connect('))
    expect(connectScript).toMatch(/source\.onopen = \(\) => \{[\s\S]{0,300}?renderApproval\(\)/)
    expect(connectScript).toMatch(/source\.onerror = \(\) => \{[\s\S]{0,300}?renderApproval\(\)/)
  })

  it('answers a tap on a down stream with unmistakable feedback rather than silence', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function renderApproval'))
    // A refused tap buzzes and jolts the card — the finger gets a reply either
    // way, rather than a decision that vanishes into a dead socket.
    expect(script).toContain('function rejectTap')
    expect(script).toMatch(/function rejectTap\(\) \{[\s\S]{0,200}?navigator\.vibrate/)
    expect(script).toMatch(/function rejectTap\(\) \{[\s\S]{0,300}?classList\.add\('refused'\)/)
    // Every path that can refuse a send gives the same reply.
    expect(script.match(/rejectTap\(\)/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it('gates only the sending of a decision on the Gateway, never the composing of one', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function renderApproval'))
    // Both send paths ask the shared rule before posting — plus the Allow hold,
    // which refuses up front rather than charging a bar that fills into nothing.
    expect(script.match(/if \(!sendable\(/g)?.length).toBe(3)
    // advanceDraft only composes — a multiSelect toggle posts nothing, so a
    // down Gateway must not stop the answerer building their set up.
    const advance = script.slice(
      script.indexOf('function advanceDraft'),
      script.indexOf('async function answerCurrentQuestion'),
    )
    expect(advance).toContain('reduceQuestionDraft')
    expect(advance).not.toContain('sendable')
  })

  it('lets the terminal escape through while the Gateway is unreachable, per D4', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function renderApproval'))
    // The question card's ASK is sent as `ask`, so sendable exempts it; the
    // rail passes its own action through for the same reason. Never auto-deny
    // means never trapping the answerer on a phone that cannot answer.
    expect(script).toMatch(/sendable\(render, body\.ask === true \? 'ask' : 'answer'\)/)
    expect(script).toMatch(/sendable\(render, action\)/)
  })

  it('binds every answer to its prompt through the shared decision rather than a live queue read', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // The POST target comes from answerTarget, never from re-reading the head
    // of the queue at send time — that live read is the cross-card defect.
    expect(html).toContain('answerTarget')
    const script = html.slice(html.indexOf('function renderApproval'))
    expect(script).not.toMatch(/const current = prompts\[0\]/)
  })

  it('re-arms a rejected question card from the top rather than stranding it on a spent draft', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function renderApproval'))
    // A rejected set leaves the card held, but its draft is spent — and a spent
    // draft projects `hold`, which paints no options. Resetting it is what keeps
    // the still-held card genuinely answerable rather than visible-but-inert.
    expect(script).toMatch(
      /if \(!settlesCard\(status\)\) \{[\s\S]{0,400}?questionDraft = initialQuestionDraft/,
    )
  })

  it('binds the rail to the card it was painted for, not to a live read at tap time', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    const script = html.slice(html.indexOf('function renderApproval'))
    // Deny and Ask are static DOM, so they cannot close over their card the way
    // the option buttons do — the painted id stands in for that closure. Taking
    // it from a live projection at click time would compare the head against
    // itself and guard nothing, which is the very defect #62 closes.
    expect(script).toContain('resolveCurrentPrompt(action, paintedPromptId)')
    expect(script).not.toMatch(
      /resolveCurrentPrompt\(action, cardRender\(/,
    )
  })

  it('clears a card only on a genuine settlement, deciding it through the shared rule', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // A completed round trip is not a settlement: settlesCard is what gates
    // the local clear, so a 400 rejection leaves the card up.
    expect(html).toContain('settlesCard')
    const script = html.slice(html.indexOf('function renderApproval'))
    // Both POST paths gate their local clear on the shared rule — a card is
    // dropped only after the round trip is shown to have settled it.
    expect(script.match(/if \(!settlesCard\(status\)\)/g)).toHaveLength(2)
  })

  it('reimplements none of the decision in the DOM layer', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // Anchor first: a renamed or deleted renderApproval must fail here rather
    // than let the absence assertions below pass over an empty slice.
    expect(html).toContain('function renderApproval')
    // The card's script section only paints what cardRender returned; the
    // string composition, step lookup, and change detection all moved out.
    const script = html.slice(html.indexOf('function renderApproval'))
    expect(script).not.toContain("'? QUESTION'")
    expect(script).not.toContain("'▲ '")
    expect(script).not.toContain('questionDraft.step')
    expect(script).not.toMatch(/current\.promptId !== shownPromptId/)
  })
})
