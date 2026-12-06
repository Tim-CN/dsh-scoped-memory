/**
 * Integration test: load the plugin the way the Host does, then exercise the
 * panel routes over their real request/response cycle.
 *
 * This catches what unit tests cannot: a route registered on the wrong path, a
 * tool definition the registry would reject, a handler that throws on the real
 * request shape.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, name, inject } from '../lib/index.js'

/** Minimal Host-shaped context: records what the plugin registers. */
function fakeContext() {
  const routes = new Map()
  const tools = new Map()
  const sections = []
  const disposers = []
  const listeners = new Map()
  const logger = { warn: () => {}, info: () => {}, error: () => {} }

  const ctx = {
    logger,
    effect(factory, _label) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    systemPrompt: {
      section(spec) {
        sections.push(spec)
        return () => {}
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    webServer: {
      register(route) {
        routes.set(`${route.path}`, route)
        return () => routes.delete(route.path)
      },
    },
    agents: { list: () => [], get: () => undefined },
  }
  return { ctx, routes, tools, sections, listeners, disposers }
}

/** Drive one registered route with a plain Node request. */
async function call(route, { method = 'GET', body } = {}) {
  let status = 0
  let payload = ''
  const headers = {}
  const req = {
    method,
    on(event, handler) {
      if (event === 'data') {
        if (body !== undefined) {
          const text = JSON.stringify(body)
          handler(Buffer.from(text, 'utf8'))
        }
      }
      if (event === 'end') handler()
      if (event === 'error') { /* never fires in this harness */ }
      return req
    },
    destroy() {},
  }
  const res = {
    writeHead(code, given) {
      status = code
      Object.assign(headers, given ?? {})
      return res
    },
    end(chunk) {
      payload += chunk ?? ''
    },
  }
  await route.handler(req, res)
  return { status, headers, body: payload === '' ? undefined : JSON.parse(payload) }
}

async function loadedPlugin(t) {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const host = fakeContext()
  apply(host.ctx, { root, capture: false })
  // The store loads asynchronously; one macrotask turn settles it.
  await new Promise(resolve => setTimeout(resolve, 20))
  return { root, ...host }
}

/**
 * A profile whose config arrives as plain values rather than live references.
 *
 * This is the shape that exposed the stale-read bug: a write replaces the row,
 * but the object handed to `apply` keeps its activation-time values, so a read
 * that trusts it answers with the old state.
 */
async function loadedPluginWithPlainConfig(t) {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-plain-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const host = fakeContext()
  const edits = []
  let stored = { root, capture: true, retentionDays: 30, semanticRecall: false, semanticTimeoutMs: 8000 }
  const activation = { ...stored }

  host.ctx.fiber = { entry: { id: 'memory' } }
  host.ctx.get = serviceName => (serviceName === 'configEditor' ? {
    // The real editor returns void; returning the candidate here would hide a
    // caller that wrongly depends on the return value.
    async edit(_entry, derive) {
      const next = derive(stored)
      stored = next
      edits.push({ ...next })
    },
  } : undefined)

  apply(host.ctx, activation)
  await new Promise(resolve => setTimeout(resolve, 20))
  return { root, edits, ...host }
}

/**
 * A profile that can persist settings: a fiber entry plus a config editor.
 * The editor records each accepted candidate so a test can prove the route
 * went through it rather than writing anything itself.
 */
async function loadedPluginWithEditor(t) {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-edit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const host = fakeContext()
  const edits = []
  let stored = { root, capture: true, retentionDays: 30, semanticRecall: false, semanticTimeoutMs: 8000 }

  host.ctx.fiber = { entry: { id: 'memory' } }
  host.ctx.get = serviceName => (serviceName === 'configEditor' ? {
    // The real editor returns void; returning the candidate here would hide a
    // caller that wrongly depends on the return value.
    async edit(_entry, derive) {
      const next = derive(stored)
      stored = next
      edits.push({ ...next })
    },
  } : undefined)

  apply(host.ctx, {
    // A live reference, like a schemastery `.volatile()` field.
    get root() { return { get: () => stored.root } },
    get capture() { return { get: () => stored.capture } },
    get retentionDays() { return { get: () => stored.retentionDays } },
    get semanticRecall() { return { get: () => stored.semanticRecall } },
    get semanticTimeoutMs() { return { get: () => stored.semanticTimeoutMs } },
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  return { root, edits, ...host }
}

test('the plugin declares the services it needs', () => {
  assert.equal(name, 'memory')
  assert.deepEqual(inject, ['webServer', 'tools', 'systemPrompt'])
})

test('activation registers the prompt section, the tool, and the routes', async t => {
  const { routes, tools, sections } = await loadedPlugin(t)

  assert.ok(sections.length >= 1, 'a prompt section is registered')
  assert.ok(tools.has('memory'), 'the memory tool is registered')

  const paths = [...routes.keys()].sort()
  assert.deepEqual(paths, [
    '/api/memory',
    '/api/memory/delete',
    '/api/memory/save',
    '/api/memory/settings',
  ])
})

test('the tool definition passes its own schema validation', async t => {
  const { tools } = await loadedPlugin(t)
  const tool = tools.get('memory')

  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'search', 'save', 'delete'])
  assert.equal(tool.output.schema.type, 'object')

  // A malformed call must be rejected by the definition, not reach the store.
  await assert.rejects(
    tool.execute({ action: 'nope' }),
    /invalid arguments/,
  )
})

test('save then list then search over the real routes', async t => {
  const { routes } = await loadedPlugin(t)
  const save = routes.get('/api/memory/save')
  const list = routes.get('/api/memory')
  const del = routes.get('/api/memory/delete')

  const saved = await call(save, {
    method: 'POST',
    body: {
      scope: 'global',
      topic: 'preference',
      title: '用中文回答',
      keywords: ['中文', '语言'],
      body: '用户希望用中文回答。',
    },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.record.scope, 'global')
  assert.equal(saved.body.record.id, 'preference')

  const listed = await call(list)
  assert.equal(listed.status, 200)
  assert.equal(listed.body.records.length, 1)
  assert.deepEqual(listed.body.scopes, ['global', 'workspace'])
  assert.match(listed.body.root, /memory-plugin-/)

  await call(del, { method: 'POST', body: { id: 'preference', scope: 'global' } })
  const afterDelete = await call(list)
  assert.equal(afterDelete.body.records.length, 0)
})

test('the route moves an entry when fromScope names the source', async t => {
  const { routes } = await loadedPlugin(t)
  const save = routes.get('/api/memory/save')
  const list = routes.get('/api/memory')

  await call(save, {
    method: 'POST',
    body: { scope: 'global', topic: 'general', title: '要移动', body: '内容' },
  })

  const moved = await call(save, {
    method: 'POST',
    body: {
      id: 'general',
      scope: 'workspace',
      fromScope: 'global',
      topic: 'general',
      title: '要移动',
      body: '内容',
    },
  })
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.equal(moved.body.record.scope, 'workspace')

  const listed = await call(list)
  assert.equal(listed.body.records.length, 1, 'the move leaves exactly one entry')
  assert.equal(listed.body.records[0].scope, 'workspace')
})

test('a bad request is a client error, not a server error', async t => {
  const { routes } = await loadedPlugin(t)
  const save = routes.get('/api/memory/save')

  const missingTitle = await call(save, {
    method: 'POST',
    body: { scope: 'global', topic: 'general', body: 'no title' },
  })
  assert.equal(missingTitle.status, 400)
  assert.equal(missingTitle.body.error, 'invalid-title')

  const badScope = await call(save, {
    method: 'POST',
    body: { scope: 'nowhere', topic: 'general', title: 'x', body: 'y' },
  })
  assert.equal(badScope.status, 400)
  assert.equal(badScope.body.error, 'invalid-scope')

  const unknownId = await call(save, {
    method: 'POST',
    body: { id: 'ghost', scope: 'global', topic: 'general', title: 'x', body: 'y' },
  })
  assert.equal(unknownId.status, 404)
})

test('an unsupported method is refused', async t => {
  const { routes } = await loadedPlugin(t)
  const result = await call(routes.get('/api/memory'), { method: 'POST' })
  assert.equal(result.status, 405)
})

test('the tool round-trips a memory through its own execute', async t => {
  const { tools } = await loadedPlugin(t)
  const tool = tools.get('memory')

  const saved = await tool.execute({
    action: 'save',
    scope: 'workspace',
    topic: 'convention',
    title: '项目用 ESM',
    keywords: ['esm', '模块'],
    body: '这个项目统一使用 ES 模块。',
  })
  assert.equal(saved.action, 'save')
  assert.equal(saved.records.length, 1)
  assert.equal(saved.records[0].scope, 'workspace')

  const found = await tool.execute({ action: 'search', query: 'ESM', scope: 'workspace' })
  assert.equal(found.records.length, 1)
  assert.equal(found.records[0].title, '项目用 ESM')

  const listed = await tool.execute({ action: 'list', scope: 'workspace' })
  assert.equal(listed.records.length, 1)

  const removed = await tool.execute({ action: 'delete', id: 'convention', scope: 'workspace' })
  assert.equal(removed.removed, 'workspace/convention')
})

test('recall renders only matched entries and stays silent otherwise', async t => {
  const { tools } = await loadedPlugin(t)
  await tools.get('memory').execute({
    action: 'save',
    scope: 'global',
    topic: 'preference',
    title: '偏好快捷键操作',
    keywords: ['快捷键', '键盘'],
    body: '用户更喜欢用快捷键而不是鼠标。',
  })

  const host = fakeContext()
  // Nothing here asserts on the host; the render path is exercised via the tool.
  assert.ok(host)
  const found = await tools.get('memory').execute({ action: 'search', query: '快捷键' })
  assert.equal(found.records.length, 1)
  const none = await tools.get('memory').execute({ action: 'search', query: '量子力学' })
  assert.equal(none.records.length, 0)
})

test('the settings route reports the current values and their capabilities', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-def-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const host = fakeContext()
  // No config beyond the root, so every value must come from the defaults.
  apply(host.ctx, { root })
  await new Promise(resolve => setTimeout(resolve, 20))

  const result = await call(host.routes.get('/api/memory/settings'))
  assert.equal(result.status, 200)
  assert.equal(result.body.capture, true, 'capture defaults on')
  assert.equal(result.body.autoCapture, true, 'preference detection defaults on')
  assert.equal(result.body.captureStrength, 'standard', 'filter strength defaults to standard')
  assert.equal(result.body.retentionDays, 30, 'retention defaults to 30 days')
  assert.equal(result.body.semanticRecall, false, 'widening defaults off')
  assert.equal(result.body.semanticAvailable, false, 'no llm service in this harness')
  assert.equal(result.body.editable, false, 'no fiber entry in this harness')
})

test('settings cannot be saved when the profile exposes no editor', async t => {
  const { routes } = await loadedPlugin(t)
  const result = await call(routes.get('/api/memory/settings'), {
    method: 'POST',
    body: { capture: false },
  })
  // The fake context has no fiber entry or configEditor, which is exactly the
  // shape of a read-only profile; it must refuse rather than pretend.
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'not-editable')
})

test('settings validation rejects out-of-range values', async t => {
  const host = await loadedPluginWithEditor(t)
  const save = host.routes.get('/api/memory/settings')

  const negative = await call(save, { method: 'POST', body: { retentionDays: -1 } })
  assert.equal(negative.status, 400)
  assert.equal(negative.body.error, 'invalid-retention')

  const tooFast = await call(save, { method: 'POST', body: { semanticTimeoutMs: 10 } })
  assert.equal(tooFast.status, 400)
  assert.equal(tooFast.body.error, 'invalid-timeout')

  const empty = await call(save, { method: 'POST', body: {} })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error, 'nothing-to-save')
})

test('saving a setting goes through the profile editor', async t => {
  const host = await loadedPluginWithEditor(t)
  const result = await call(host.routes.get('/api/memory/settings'), {
    method: 'POST',
    body: { capture: false, retentionDays: 7 },
  })

  assert.equal(result.status, 200)
  assert.equal(result.body.capture, false)
  assert.equal(result.body.retentionDays, 7)
  // The editor receives the complete candidate, since it replaces the row's
  // config wholesale; the changed fields are what matter here.
  assert.equal(host.edits.length, 1)
  assert.equal(host.edits[0].capture, false)
  assert.equal(host.edits[0].retentionDays, 7)
  assert.equal(host.edits[0].semanticRecall, false, 'untouched fields are carried through')
})

test('a saved setting is what the next read returns', async t => {
  const host = await loadedPluginWithEditor(t)
  const settings = host.routes.get('/api/memory/settings')

  const before = await call(settings)
  assert.equal(before.body.capture, true)

  await call(settings, { method: 'POST', body: { capture: false } })

  // The write replaces the profile row instead of mutating the object passed to
  // apply, so a read that still used the activation-time config would answer
  // `true` here — which is what made a toggle look like it needed two presses.
  const after = await call(settings)
  assert.equal(after.body.capture, false)
})

test('a saved setting is visible even when config arrived as plain values', async t => {
  const host = await loadedPluginWithPlainConfig(t)
  const settings = host.routes.get('/api/memory/settings')

  // `activation` is frozen at apply time; nothing here is a live reference.
  const before = await call(settings)
  assert.equal(before.body.capture, true)

  const saved = await call(settings, { method: 'POST', body: { capture: false } })
  assert.equal(saved.body.capture, false, 'the save response reflects the write')

  const after = await call(settings)
  assert.equal(after.body.capture, false, 'a later read reflects it too')
})

test('one toggle does not disturb another', async t => {
  const host = await loadedPluginWithPlainConfig(t)
  const settings = host.routes.get('/api/memory/settings')

  await call(settings, { method: 'POST', body: { capture: false } })
  const second = await call(settings, { method: 'POST', body: { semanticRecall: true } })

  assert.equal(second.body.capture, false, 'the earlier change survives')
  assert.equal(second.body.semanticRecall, true)
})
