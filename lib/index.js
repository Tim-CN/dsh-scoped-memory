/**
 * Memory plugin, host half: durable cross-session memory for this user.
 *
 * Five surfaces share one store:
 * - an `agent/pre-step` listener injects only the memories that matched the
 *   incoming user text, so an unrelated turn costs no tokens;
 * - an `agent/turn-end` listener appends the finished exchange to a session log
 *   for later retrieval (deterministic capture: no model call, no tokens);
 * - a `memory` tool lets the agent decide on its own when a fact is worth
 *   keeping, search what it already knows, and correct what it kept;
 * - a system-prompt section teaches the write policy without naming any entry;
 * - same-origin HTTP routes back the Web management panel.
 *
 * Memories live in two scopes: `global` (follows the user across projects) and
 * `workspace` (one project, identified by its git origin or directory).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, MemoryError, SCOPES } from './store.js'
import { defineTool } from './define-tool.js'
import { resolveWorkspace } from './workspace.js'
import { SessionCapture, renderTurn } from './capture.js'
import { capturePreferences } from './autocapture.js'
import { widenQuery } from './semantic.js'
import { Config, readSetting, readRetentionDays, readSemanticTimeout, readIndexLimit, readExtractTimeout, readCaptureStrength } from './config.js'

export { Config }

export const name = 'memory'
// `webServer`, `tools`, and `systemPrompt` are required: the panel routes, the
// tool, and the policy section all depend on them. `llm` is deliberately absent
// from this list 鈥?it is read through `ctx.get('llm')` where widening needs it,
// so a composition without a model route still activates the plugin.
export const inject = ['webServer', 'tools', 'systemPrompt']

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DEFAULT_ROOT = join(DSH_HOME, 'memory')
const ROUTE = '/api/memory'

const POLICY = `## Memory

You keep durable cross-session memories about this user. A memory is a short
statement of a lasting preference, constraint, or fact that would otherwise have
to be explained again in a later session: a preferred tool or language, a
recurring workflow, a naming convention, a hard constraint, an environment quirk.

**A like is a lasting fact.** What this person reads, watches, eats, plays, or
listens to is worth keeping exactly as much as the editor they prefer. When they
say they love an author, a band, a game, a genre, or a platform, that is a
memory. Do not judge whether it is "relevant to the work": it is relevant to
them, and a later session will want it.

Detection is not left to your judgement alone. A first-person statement of
taste, habit, tool, place, name, or identity is detected and stored
automatically at the end of the turn, so do not spend a tool call re-storing
what the detector already keeps. What the detector cannot see is everything
stated in the third person, in the imperative, or implied across several turns;
those are yours to recognise and save yourself.

**Before answering any turn**, run one check: did they state something about
themselves that a stranger picking up this conversation next month would need?
If yes, save it whether or not they asked you to. A statement of preference is
an instruction to remember it, even when phrased as conversation.

Two scopes exist. \`global\` is for things that follow the user into every
project (language, editor, how they like to be addressed). \`workspace\` is for
one project only (its conventions, its layout, decisions about it). When unsure,
ask yourself whether the fact would still hold in a different repository.

Save one when the user states something that will still matter next week. Do not
save: the current task's details, file paths or values visible in the repo,
one-off requests, anything the user asked you to forget, credentials, or a
restatement of your own instructions. Keep each entry to one or two sentences and
give it the handful of keywords a future prompt would plausibly mention.

When the user refers to something you may have been told before and it is not in
this conversation, call \`memory\` with action \`search\` before asking them to
repeat it.`

/** Shape returned to the management panel, without internal fields. */
function toView(record) {
  return {
    id: record.id,
    scope: record.scope,
    topic: record.topic,
    title: record.title,
    keywords: record.keywords,
    body: record.body,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

/** Model-facing record: timestamps and the root path are panel concerns only. */
function toToolRecord(record) {
  return {
    id: record.id,
    scope: record.scope,
    topic: record.topic,
    title: record.title,
    keywords: record.keywords,
    body: record.body,
  }
}

/**
 * Read the user's text of the step the loop is about to admit. Only plain user
 * messages count: injected plugin context and tool results must not trigger a
 * recall, or a memory would keep recalling itself.
 */
function userTextOf(messages) {
  const parts = []
  for (const message of messages ?? []) {
    if (message?.role !== 'user') continue
    if (message?.source?.kind !== 'user' && message?.source?.kind !== undefined) continue
    for (const block of message.content ?? []) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n').slice(0, 4000)
}

/** Assistant text of the messages admitted so far, for capture. */
function assistantTextOf(messages) {
  const parts = []
  for (const message of messages ?? []) {
    if (message?.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n')
}

/** Send one JSON response; every route body is small and already serialized. */
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Collect a request body with a hard cap, so a stuck panel cannot grow memory. */
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new MemoryError('too-large', 'request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new MemoryError('invalid-json', 'request body is not valid JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Mount the memory store, its model surfaces, and its panel routes.
 * @param ctx - host context.
 * @param config - validated plugin configuration from the profile patch.
 */
export function apply(ctx, config = {}) {
  /**
   * The newest configuration this plugin knows about.
   *
   * `config` is what activation received. A Settings write replaces the profile
   * row instead of mutating that object, so every reader goes through this
   * variable: otherwise recall and the panel would keep answering with the
   * values from activation, which is what made a toggle look like it needed two
   * presses before it took effect.
   */
  let liveConfig = config

  const root = readSetting(liveConfig, 'root') || DEFAULT_ROOT
  const captureEnabled = () => readSetting(liveConfig, 'capture') !== false
  // On unless turned off: the detector is the only part of this plugin that
  // writes without the model asking, so an off switch is not optional.
  const autoCaptureEnabled = () => readSetting(liveConfig, 'autoCapture') !== false
  const extractionTimeoutMs = () => readExtractTimeout(liveConfig)
  const captureStrength = () => readCaptureStrength(liveConfig)
  const retentionDays = () => readRetentionDays(liveConfig)
  const semanticEnabled = () => readSetting(liveConfig, 'semanticRecall') === true
  const semanticTimeoutMs = () => readSemanticTimeout(liveConfig)
  // Default on: a memory the model never hears about cannot be used, and the
  // setting exists so the token cost can be turned off rather than opted into.
  const indexEnabled = () => readSetting(liveConfig, 'injectIndex') !== false
  const indexLimit = () => readIndexLimit(liveConfig)
  const store = new MemoryStore(root)
  const loaded = store.load()
  loaded.then(() => {
    for (const conflict of store.conflicts) {
      // Two topics hold one id. The file is left alone, but silence would hide
      // a user's entry from the model, so it is always reported.
      ctx.logger?.warn?.(
        `memory: duplicate id "${conflict.id}" in topic "${conflict.ignored}" is ignored; `
        + `kept the copy in "${conflict.kept}". Rename or delete ${conflict.path} to resolve.`,
      )
    }
  }).catch(error => {
    ctx.logger?.warn?.('memory store failed to load:', error?.message ?? error)
  })

  const newCapture = () => new SessionCapture(join(root, 'sessions'), { retentionDays: retentionDays() })
  const capture = newCapture()
  if (captureEnabled()) {
    capture.prepare().catch(error => {
      ctx.logger?.warn?.('memory: session capture prepare failed:', error?.message ?? error)
    })
  }

  // ---- model surfaces ------------------------------------------------------

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'plugin:memory-policy',
    order: 9000,
    text: POLICY,
  }), 'memory: prompt policy')

  // Recall is per-agent state, so it is registered on that agent's own context:
  // the pre-step listener captures the user's words for the incoming step and
  // the section renders only what matched. Disposing the agent removes both.
  const agentDisposers = new Map()
  ctx.effect(() => {
    const off = ctx.on('agent/created', ({ agent }) => {
      if (agentDisposers.has(agent)) return
      let query = ''
      // Recall text is computed during pre-step, where awaiting is allowed, so
      // the prompt section can stay a pure synchronous render.
      let recall = ''
      /*
       * The opening index, rendered once for this agent and then left alone.
       *
       * It is computed on the first pre-step rather than at construction so the
       * store is loaded, and it is not recomputed afterwards: rebuilding it per
       * turn would show the model a shifting list and cost a directory scan
       * every step. A session that starts empty therefore stays without an
       * index, which is correct — there was nothing to show at the opening.
       */
      let index = ''
      let indexDone = false
      // Resolved once per agent: a session does not change project mid-run.
      let workspace = ''
      const workspaceReady = resolveWorkspace(agent.cwd ?? agent.workdir ?? process.cwd())
        .then(value => { workspace = value })
        .catch(() => {})
      const dispose = agent.ctx.effect(() => {
        const stopStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next()
          if (decision.kind === 'reject' || payload.signal.aborted) return decision
          // The store is read synchronously after this resolves; awaiting an
          // already-settled promise costs one microtask, not a disk read.
          await loaded.catch(() => {})
          if (!indexDone) {
            indexDone = true
            if (indexEnabled()) index = store.renderIndex(indexLimit())
          }
          query = userTextOf(payload.messages)
          recall = query === '' ? '' : store.renderRecall(query)
          // Widening costs a model call, so it only runs when enabled, and only
          // once a plain search found nothing to inject.
          if (semanticEnabled() && query !== '' && recall === '') {
            const extra = await widenQuery(ctx.get?.('llm') ?? ctx.llm, query, {
              signal: payload.signal,
              timeoutMs: semanticTimeoutMs(),
            })
            if (extra.length > 0) recall = store.renderRecall([query, ...extra].join(' '))
          }
          return decision
        })
        const stopSection = agent.ctx.systemPrompt.section({
          name: 'plugin:memory-recall-agent',
          order: 9100,
          text: () => recall,
        })
        // A separate section, ordered before recall: the index is the standing
        // context, a recall is this turn's answer to a specific question.
        const stopIndex = agent.ctx.systemPrompt.section({
          name: 'plugin:memory-index-agent',
          order: 9080,
          text: () => index,
        })
        const stopCapture = agent.ctx.on('agent/turn-stopping', async payload => {
          try {
            await workspaceReady
            // A turn-stopping payload carries no messages: the committed
            // history is projected from the session log instead.
            const session = payload?.agent?.session ?? agent.session
            const messages = typeof session?.deriveMessages === 'function'
              ? session.deriveMessages()
              : []
            const userText = userTextOf(messages)
            if (userText === '') return
            // Saves a preference stated in passing, before the answer that
            // only talks about it. Deliberately not gated on `capture`: logs
            // and memories are separate promises, and the detector's whole
            // purpose is to work when the model did not think to save.
            if (autoCaptureEnabled()) {
              await capturePreferences(store, {
                user: userText,
                assistant: assistantTextOf(messages),
              }, {
                llm: ctx.get?.('llm') ?? ctx.llm,
                timeoutMs: extractionTimeoutMs(),
                strength: captureStrength(),
              })
            }
            if (!captureEnabled()) return
            const block = renderTurn({
              user: userText,
              assistant: assistantTextOf(messages),
            })
            if (block === '') return
            const day = join(capture.root, workspace === '' ? 'global' : workspace)
            await new SessionCapture(day, { retentionDays: retentionDays() })
              .append(agent.id ?? 'session', block)
          } catch (error) {
            ctx.logger?.warn?.('memory: capture failed:', error?.message ?? error)
          }
        })
        return () => {
          stopStep()
          stopSection()
          stopIndex()
          if (stopCapture !== undefined) stopCapture()
        }
      }, 'memory: per-agent recall and capture')
      agentDisposers.set(agent, dispose)
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      // Agents come and go; without this the map keeps every dead agent alive.
      const dispose = agentDisposers.get(agent)
      if (dispose === undefined) return
      dispose()
      agentDisposers.delete(agent)
    })
    return () => {
      off()
      offDisposed()
      for (const dispose of agentDisposers.values()) dispose()
      agentDisposers.clear()
    }
  }, 'memory: per-agent recall registry')

  const describe = record =>
    `[${record.scope}/${record.topic}/${record.id}] ${record.title}\nkeywords: ${record.keywords.join(', ') || '(none)'}\n${record.body}`

  const recordSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', required: true },
      scope: { type: 'string', required: true },
      topic: { type: 'string', required: true },
      title: { type: 'string', required: true },
      keywords: { type: 'array', required: true, items: { type: 'string' } },
      body: { type: 'string', required: true },
    },
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'memory',
    description: `Manage this user's durable cross-session memories. Actions: list (every entry), search (free text, BM25-ranked), save (create, or update by id), delete (forget). Scopes: global (follows the user across projects) and workspace (this project only). Save only lasting preferences, constraints, or facts that would otherwise be explained again in a later session 鈥?one or two sentences, with the few keywords a future prompt would plausibly mention. Call search before asking the user to repeat something they may have told you before.`,
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'search', 'save', 'delete'],
        description: 'Operation to perform.',
      },
      target: {
        type: 'string',
        enum: ['memory', 'session'],
        description: 'search: where to look. memory (default) searches saved facts; session searches captured conversation turns.',
      },
      query: { type: 'string', description: 'search: free text, ranked with BM25.' },
      id: { type: 'string', description: 'save: id of an existing memory to update. delete: id to remove.' },
      scope: {
        type: 'string',
        enum: SCOPES,
        description: 'global (cross-project) or workspace (this project). Defaults to global.',
      },
      fromScope: {
        type: 'string',
        enum: SCOPES,
        description: 'save with id: the scope the memory lives in now. Set this only when moving it to a different scope.',
      },
      topic: { type: 'string', description: 'save: short kebab-case grouping such as "editor" or "workflow".' },
      title: { type: 'string', description: 'save: one short line; future recall shows this first.' },
      keywords: {
        type: 'array',
        items: { type: 'string' },
        description: 'save: words a future prompt would plausibly contain, 3 to 8 of them.',
      },
      body: { type: 'string', description: 'save: the memory itself, one or two sentences.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          records: { type: 'array', required: true, items: recordSchema },
          sessions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                scope: { type: 'string', required: true },
                file: { type: 'string', required: true },
                title: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          removed: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.action === 'delete') {
          return [{ type: 'text', text: `Deleted memory ${value.removed ?? ''}.` }]
        }
        const sessions = value.sessions ?? []
        if (value.records.length === 0 && sessions.length === 0) {
          return [{ type: 'text', text: value.action === 'search' ? 'No memory matched.' : 'No memories stored yet.' }]
        }
        const blocks = value.records.map(describe)
        for (const entry of sessions) {
          blocks.push(`[session/${entry.scope}] ${entry.file}\n${entry.title}\n${entry.text}`)
        }
        return [{ type: 'text', text: blocks.join('\n\n') }]
      },
    },
    async execute(args) {
      await loaded
      const scope = args.scope ?? 'global'
      switch (args.action) {
        case 'list':
          return { action: 'list', records: store.list(args.scope).map(toToolRecord) }
        case 'search':
          if (args.target === 'session') {
            return {
              action: 'search',
              records: [],
              sessions: store.searchSessions(args.query ?? '', { limit: 8, scope: args.scope })
                .map(entry => ({
                  scope: entry.scope,
                  file: entry.file,
                  title: entry.title,
                  text: entry.text.slice(0, 1200),
                })),
            }
          }
          return {
            action: 'search',
            records: store.search(args.query ?? '', { limit: 8, scope: args.scope }).map(toToolRecord),
          }
        case 'save': {
          const record = await store.put({
            id: args.id,
            scope,
            fromScope: args.fromScope,
            topic: args.topic ?? 'general',
            title: args.title ?? '',
            keywords: args.keywords ?? [],
            body: args.body ?? '',
          })
          return { action: 'save', records: [toToolRecord(record)] }
        }
        case 'delete': {
          if (!args.id) throw new MemoryError('missing-id', 'delete requires id')
          await store.remove(scope, args.id)
          return { action: 'delete', records: [], removed: `${scope}/${args.id}` }
        }
        default:
          throw new MemoryError('invalid-action', `unknown action "${args.action}"`)
      }
    },
  })), 'memory: agent tool')

  // ---- panel routes --------------------------------------------------------

  const settingValue = key => readSetting(liveConfig, key)

  /** The settings the panel shows, with the flags that decide what it can do. */
  const currentSettings = () => ({
    capture: settingValue('capture') !== false,
    autoCapture: settingValue('autoCapture') !== false,
    captureStrength: readCaptureStrength(liveConfig),
    extractTimeoutMs: readExtractTimeout(liveConfig),
    // Writing a memory is a model call, so without a route the toggle would
    // silently degrade to verbatim storage; the panel says so instead.
    extractAvailable: (() => {
      const llm = ctx.get?.('llm') ?? ctx.llm
      return typeof llm?.stream === 'function' && typeof llm?.listProviders === 'function'
    })(),
    retentionDays: readRetentionDays(liveConfig),
    semanticRecall: settingValue('semanticRecall') === true,
    semanticTimeoutMs: readSemanticTimeout(liveConfig),
    injectIndex: settingValue('injectIndex') !== false,
    injectIndexLimit: readIndexLimit(liveConfig),
    // Widening needs a model route; without one the toggle would do nothing.
    semanticAvailable: (() => {
      const llm = ctx.get?.('llm') ?? ctx.llm
      return typeof llm?.stream === 'function' && typeof llm?.listProviders === 'function'
    })(),
    editable: ctx.fiber?.entry !== undefined && typeof ctx.get?.('configEditor') === 'object',
    root,
  })

  /**
   * Register one path with per-method handlers.
   *
   * A path is registered once: registering `/settings` twice (once per method)
   * would make the second call replace the first in the route table, and the
   * panel would get 405 for one of them.
   */
  const route = (path, handlers) => ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE}${path}`,
    async handler(req, res) {
      const handlerFor = handlers[req.method]
      if (handlerFor === undefined) {
        sendJson(res, 405, { error: 'method-not-allowed', allowed: Object.keys(handlers) })
        return
      }
      try {
        await loaded
        sendJson(res, 200, await handlerFor(req))
      } catch (error) {
        const code = error instanceof MemoryError ? error.code : 'internal'
        // Validation failures are the caller's mistake; only a real fault is 500.
        const clientCodes = new Set([
          'invalid-json', 'too-large', 'invalid-id', 'invalid-topic', 'invalid-scope',
          'invalid-title', 'invalid-body', 'missing-id', 'invalid-file', 'invalid-action',
          'invalid-retention', 'invalid-timeout', 'invalid-index-limit',
          'invalid-strength',
          'nothing-to-save', 'not-editable',
        ])
        const status = code === 'not-found' ? 404 : clientCodes.has(code) ? 400 : 500
        sendJson(res, status, { error: code, message: error?.message ?? String(error) })
      }
    },
  }), `memory: route ${path}`)

  route('', {
    async GET() {
      return {
        records: store.list().map(toView),
        topics: store.topics(undefined),
        keywords: store.keywords(),
        scopes: SCOPES,
        root,
      }
    },
  })

  route('/save', {
    async POST(req) {
      const body = await readBody(req)
      const record = await store.put({
        id: body.id,
        scope: body.scope ?? 'global',
        fromScope: body.fromScope,
        topic: body.topic ?? 'general',
        title: body.title ?? '',
        keywords: body.keywords ?? [],
        body: body.body ?? '',
      })
      return { record: toView(record) }
    },
  })

  route('/delete', {
    async POST(req) {
      const body = await readBody(req)
      if (typeof body.id !== 'string') throw new MemoryError('missing-id', 'delete requires id')
      await store.remove(body.scope ?? 'global', body.id)
      return { ok: true }
    },
  })

  route('/settings', {
    async GET() {
      return currentSettings()
    },
    async POST(req) {
      const body = await readBody(req)
      const entry = ctx.fiber?.entry
      const editor = ctx.get?.('configEditor')
      if (entry === undefined || editor === undefined) {
        throw new MemoryError('not-editable', 'this profile cannot save plugin settings')
      }
      const next = {}
      if (typeof body.capture === 'boolean') next.capture = body.capture
      if (typeof body.autoCapture === 'boolean') next.autoCapture = body.autoCapture
      if (body.captureStrength !== undefined) {
        if (!['loose', 'standard', 'strict'].includes(body.captureStrength)) {
          throw new MemoryError('invalid-strength', 'captureStrength must be loose, standard, or strict')
        }
        next.captureStrength = body.captureStrength
      }
      if (body.extractTimeoutMs !== undefined) {
        const ms = Number(body.extractTimeoutMs)
        if (!Number.isFinite(ms) || ms < 500) {
          throw new MemoryError('invalid-timeout', 'extractTimeoutMs must be at least 500')
        }
        next.extractTimeoutMs = Math.floor(ms)
      }
      if (body.retentionDays !== undefined) {
        const days = Number(body.retentionDays)
        if (!Number.isFinite(days) || days < 0) {
          throw new MemoryError('invalid-retention', 'retentionDays must be 0 or a positive number')
        }
        next.retentionDays = Math.floor(days)
      }
      if (typeof body.semanticRecall === 'boolean') next.semanticRecall = body.semanticRecall
      if (body.semanticTimeoutMs !== undefined) {
        const ms = Number(body.semanticTimeoutMs)
        if (!Number.isFinite(ms) || ms < 500) {
          throw new MemoryError('invalid-timeout', 'semanticTimeoutMs must be at least 500')
        }
        next.semanticTimeoutMs = Math.floor(ms)
      }
      if (typeof body.injectIndex === 'boolean') next.injectIndex = body.injectIndex
      if (body.injectIndexLimit !== undefined) {
        const count = Number(body.injectIndexLimit)
        if (!Number.isFinite(count) || count < 1) {
          throw new MemoryError('invalid-index-limit', 'injectIndexLimit must be at least 1')
        }
        next.injectIndexLimit = Math.floor(count)
      }
      if (Object.keys(next).length === 0) {
        throw new MemoryError('nothing-to-save', 'no recognized setting was provided')
      }
      // The editor validates the whole candidate and serializes with other
      // profile changes; a value a higher layer overrides is refused there.
      let merged = undefined
      await editor.edit(entry, current => { merged = { ...current, ...next }; return merged })
      // Read the answer from what was actually persisted, so the panel shows
      // the saved state instead of the values captured at activation.
      if (merged !== undefined) liveConfig = merged
      return currentSettings()
    },
  })
}
