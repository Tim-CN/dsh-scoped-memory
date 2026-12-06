/**
 * Optional query widening through the model the user already configured.
 *
 * Recall is lexical, so a question worded differently from the memory that
 * answers it is missed: 「贵不贵」 never reaches an entry about 成本. One cheap
 * call asks the active model for the terms such an entry would contain, and
 * those terms join the BM25 query.
 *
 * This is off by default and always degrades quietly: no model route, a
 * refusal, a timeout, or an unparsable answer all leave the original query in
 * place. Semantic recall is a bonus, never a new way for recall to fail.
 */

const MAX_REWRITES = 6
const MAX_TERM_CHARS = 24
const DEFAULT_TIMEOUT_MS = 8000

/** Pick the provider/model pair to ask, preferring the one the user last used. */
export function chooseRoute(providers) {
  for (const provider of providers ?? []) {
    const model = provider?.models?.[0]?.id ?? provider?.defaultModel ?? provider?.models?.[0]
    const id = typeof provider?.id === 'string' ? provider.id : provider?.provider
    if (typeof id === 'string' && typeof model === 'string') return { provider: id, model }
  }
  return undefined
}

/**
 * Pull search terms out of a model answer.
 * Accepts a JSON array, a comma/newline separated list, or one term per line.
 */
export function parseTerms(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return []
  let candidates = []
  const json = /\[([^\]]*)\]/.exec(text)
  const source = json === null ? text : json[1]
  if (json !== null) {
    try {
      const parsed = JSON.parse(`[${json[1]}]`)
      if (Array.isArray(parsed)) candidates = parsed.filter(item => typeof item === 'string')
    } catch {
      candidates = []
    }
  }
  if (candidates.length === 0) {
    candidates = source.split(/[,，\n;；、]+/)
  }
  const seen = new Set()
  for (const raw of candidates) {
    const term = String(raw).trim().replace(/^["'`]+|["'`]+$/g, '').trim()
    if (term === '' || term.length > MAX_TERM_CHARS) continue
    // A rewrite is a handful of words, not a sentence.
    if (term.split(/\s+/).length > 4) continue
    if (seen.has(term.toLowerCase())) continue
    seen.add(term.toLowerCase())
    if (seen.size >= MAX_REWRITES) break
  }
  return [...seen]
}

/** Accumulate text blocks from an async chunk stream. */
async function collectText(chunks) {
  const parts = []
  for await (const chunk of chunks) {
    if (chunk?.type === 'text' && typeof chunk.text === 'string') parts.push(chunk.text)
    // Some adapters emit a fully-assembled message instead of deltas.
    else if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
      parts.push(chunk.block.text)
    }
  }
  return parts.join('')
}

/**
 * Consume a stream, giving up at a deadline.
 *
 * Aborting the signal alone is not enough: a producer that ignores it keeps
 * running, and merely abandoning the winning promise leaves that producer
 * holding the process open. This drives the iterator by hand so a deadline can
 * call `return()`, which is what actually closes the generator.
 * @returns accumulated text, or an empty string when the deadline passed.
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
      const chunk = next.value
      if (chunk?.type === 'text' && typeof chunk.text === 'string') parts.push(chunk.text)
      else if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
        parts.push(chunk.block.text)
      }
    }
    return parts.join('')
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
    // Close the generator so its producer stops instead of running to the end.
    await iterator.return?.().catch(() => {})
  }
}

const INSTRUCTION = `Rewrite one search query into alternate wording.

The query searches a personal memory file. Return the terms such a memory would
contain if it answered this query: synonyms, the likely concrete nouns, and any
common alternative spelling. Do not answer the query.

Reply with a JSON array of at most 6 short terms, nothing else. Example:
["成本", "费用", "预算"]`

/**
 * Ask the configured model for alternative search terms.
 * @param llm - the Host's `ctx.llm`.
 * @param query - the user's own words.
 * @param options - `timeoutMs`, `signal`.
 * @returns additional terms, or an empty array on any failure.
 */
export async function widenQuery(llm, query, options = {}) {
  if (typeof llm?.stream !== 'function' || typeof llm?.listProviders !== 'function') return []
  const text = String(query ?? '').trim()
  if (text === '') return []
  try {
    const route = chooseRoute(await llm.listProviders())
    if (route === undefined) return []
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
    // A hung auxiliary call must not hold the turn; own the timeout here so a
    // caller cannot forget it.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    options.signal?.addEventListener?.('abort', () => controller.abort(), { once: true })
    try {
      const chunks = llm.stream({
        provider: route.provider,
        model: route.model,
        system: INSTRUCTION,
        messages: [{ role: 'user', content: [{ type: 'text', text }] }],
        maxTokens: 120,
        temperature: 0,
        signal: controller.signal,
        purpose: 'memory-recall',
      })
      const raw = await collectWithin(chunks, timeoutMs)
      return parseTerms(raw)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  } catch {
    // Widening is best-effort: the caller keeps its original query.
    return []
  }
}
