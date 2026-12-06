/**
 * Model-written memories for the preferences a user states in passing.
 *
 * The regex detector can see that a sentence is about the person, but it cannot
 * write a memory: it copies the sentence. That produces entries like
 * 「我平时用 vim」 whose keywords are unigram fragments (我平 / 平时 / 时用),
 * and it drops a follow-up that only makes sense beside the sentence before it.
 * A model does the two things that matter: fold a mention into a fact
 * ("用户用 vim 编辑代码，偏好终端操作") and choose words someone would search for.
 *
 * The regex layer stays, but only as a cheap admission filter. It answers "is
 * this turn worth spending a call on", which is a question a regex can answer
 * safely; it no longer decides what gets stored.
 */
import { clip } from './capture.js'
import { chooseRoute } from './semantic.js'

const MAX_CANDIDATES = 12
const MAX_FACTS = 4
const MAX_TITLE = 120
const MAX_BODY = 1000
const MAX_KEYWORDS = 8
const DEFAULT_TIMEOUT_MS = 15000

const INSTRUCTION = `You maintain long-term memory for one user. You are given the user's own
words from one turn, and sometimes a list of sentences a simple keyword filter
thought *might* be about them.

That list is a hint, nothing more. It is produced by pattern matching, so it can
be incomplete, can miss the real point, and can point at a sentence that is not
about the person at all. Judge for yourself: read the whole turn, and decide
what — if anything — deserves to be remembered. If the list points at nothing
useful, ignore it. If the list is empty, that means only that the filter found
nothing; it does not mean the turn is uninteresting, so still judge the turn on
its own merits.

Write what should be remembered about this person, as standalone facts. A fact
must be understandable next month without the conversation it came from, so
give it a subject: "用户用 vim 编辑代码", not "我也用它".

Save lasting things only: tastes, habits, tools, places, identity, constraints,
how they want to be treated. Never save the task at hand, a question, a code
detail, a file path, a credential, or a restatement of your own instructions.
A one-word follow-up that only extends the previous statement belongs *inside*
that fact, not as a fact of its own.

Reply with JSON only:
{"facts":[{"title":"short headline, max 40 chars","body":"one or two sentences","keywords":["3-8 words a future search would use"]}]}

If nothing here is worth remembering, reply {"facts":[]} — that is a normal and
common answer. Most turns about code are not worth a memory.`

/** Strip code fences and pull the first JSON object out of an answer. */
function parseJson(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/u.exec(text)
  const body = fenced === null ? text : fenced[1]
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return undefined
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return undefined
  }
}

/** Coerce one model-written fact; anything malformed is dropped. */
function cleanFact(entry) {
  if (entry === null || typeof entry !== 'object') return undefined
  const body = String(entry.body ?? '').trim()
  if (body.length === 0) return undefined
  const title = String(entry.title ?? '').trim() || body
  const keywords = []
  for (const raw of Array.isArray(entry.keywords) ? entry.keywords : []) {
    if (typeof raw !== 'string') continue
    const word = raw.trim()
    if (word.length === 0 || word.length > 40) continue
    if (keywords.includes(word)) continue
    keywords.push(word)
    if (keywords.length >= MAX_KEYWORDS) break
  }
  return {
    title: clip(title, MAX_TITLE),
    body: clip(body, MAX_BODY),
    keywords,
  }
}

/** Accumulate text blocks from an async chunk stream. */
function chunkText(chunk) {
  if (chunk?.type === 'text' && typeof chunk.text === 'string') return chunk.text
  if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
    return chunk.block.text
  }
  return ''
}

/**
 * Consume a stream with a deadline, closing the producer when it expires.
 * Same shape as the recall widener: aborting the signal is not enough on its
 * own, because a producer that ignores it keeps running.
 */
async function collectWithin(chunks, timeoutMs) {
  const iterator = chunks[Symbol.asyncIterator]()
  const parts = []
  let timer
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
  })
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), deadline])
      if (next.done === true) break
      parts.push(chunkText(next.value))
    }
    return parts.join('')
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
    await iterator.return?.().catch(() => {})
  }
}

/**
 * Ask the model what to remember from this turn.
 *
 * Returns `undefined` when the model is unavailable or the answer cannot be
 * used. The caller relies on that to fall back to the deterministic path, so
 * "the model said nothing worth saving" (`[]`) and "the model could not be
 * asked" must stay distinguishable.
 * @param llm - the Host's `ctx.llm`.
 * @param turn - the user's own words, and the assistant reply that followed.
 * @param hints - sentences the regex filter found, or an empty list.
 * @param options - `timeoutMs`, `signal`.
 * @returns facts to store, or `undefined` when the model was not consulted.
 */
export async function extractFacts(llm, turn, hints, options = {}) {
  if (typeof llm?.stream !== 'function' || typeof llm?.listProviders !== 'function') return undefined
  const user = String(turn?.user ?? '').trim()
  if (user === '') return undefined
  try {
    const route = chooseRoute(await llm.listProviders())
    if (route === undefined) return undefined
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
    const listed = (hints ?? []).slice(0, MAX_CANDIDATES)
    const payload = [
      `User said:\n${clip(user, 2000)}`,
      turn?.assistant
        ? `\nAssistant replied:\n${clip(turn.assistant, 1200)}`
        : '',
      // Presented as a possibility, never as a verdict. An empty list is stated
      // as "the filter found nothing", not as "nothing is here", so the model
      // keeps its own judgement instead of inheriting a negative.
      listed.length > 0
        ? `\nA keyword filter thought these sentences might be about the user.`
          + ` They may be wrong or incomplete — judge for yourself:\n`
          + listed.map(line => `- ${line}`).join('\n')
        : '\nThe keyword filter found nothing that looked personal. Judge the turn yourself.',
    ].join('\n')

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    options.signal?.addEventListener?.('abort', () => controller.abort(), { once: true })
    try {
      const chunks = llm.stream({
        provider: route.provider,
        model: route.model,
        system: INSTRUCTION,
        messages: [{ role: 'user', content: [{ type: 'text', text: payload }] }],
        maxTokens: 700,
        temperature: 0,
        signal: controller.signal,
        purpose: 'memory-extract',
      })
      const raw = await collectWithin(chunks, timeoutMs)
      // An empty answer is a failed call, not an empty verdict: the deadline
      // path also lands here, and treating it as "nothing to save" would lose
      // the turn to the very timeout the fallback exists for.
      if (raw.trim() === '') return undefined
      const parsed = parseJson(raw)
      if (parsed === undefined) return undefined
      const facts = Array.isArray(parsed.facts) ? parsed.facts : []
      return facts.slice(0, MAX_FACTS).map(cleanFact).filter(fact => fact !== undefined)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  } catch {
    return undefined
  }
}