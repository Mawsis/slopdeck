import { describe, expect, it } from 'vitest'
import {
  cardRender,
  initialPrompts,
  initialQuestionDraft,
  reducePrompts,
  reduceQuestionDraft,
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
    expect(render.attribution).toBe('my-app · session-')
    // The Allow/Deny rail belongs to permission cards; the option list does not.
    expect(render.showActions).toBe(true)
    expect(render.options).toEqual([])
    expect(render.risk).toBe('routine')
  })

  it('carries the high-risk tier through to the card so the hold can scale to it', () => {
    const render = cardRender([permission('p-1', { risk: 'high' })], initialQuestionDraft, null)

    expect(render.risk).toBe('high')
  })

  it('omits the session suffix from the attribution when the prompt carries no session id', () => {
    const render = cardRender(
      [permission('p-1', { sessionId: '' })],
      initialQuestionDraft,
      null,
    )

    expect(render.attribution).toBe('my-app')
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
})

describe('the served deck document renders over the shared decision', () => {
  it('imports the card decision from the shared module', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    expect(html).toMatch(/import\s*\{[\s\S]*?\bcardRender\b[\s\S]*?\}\s*from\s*'\/deck-reducer\.js'/)
  })

  it('still blanks a held frame — holding the last frame is #63, not this refactor', async () => {
    const { app } = buildApp()

    const html = await (await app.request('/')).text()

    // `hold` is the seam #63 will act on, but the painter must behave exactly
    // as it did before: a null payload paints empty and the options clear.
    // Pinning this keeps the prefactor honest about fixing nothing yet.
    expect(html).toMatch(/approvalPayload\.textContent = render\.payload \?\? ''/)
    expect(html).toMatch(/if \(render\.showActions \|\| render\.hold\) \{\s*questionOptions\.replaceChildren\(\)/)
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
