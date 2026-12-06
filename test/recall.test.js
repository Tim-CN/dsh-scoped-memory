import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadSessionEntries, dayOfLog, renderTurn, SessionCapture } from '../lib/capture.js'
import { MemoryStore } from '../lib/store.js'
import { chooseRoute, parseTerms, widenQuery } from '../lib/semantic.js'

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** Write one log file in the format capture produces. */
async function writeLog(dir, name, entries) {
  await mkdir(dir, { recursive: true })
  const blocks = entries.map(entry => renderTurn(entry)).join('')
  await writeFile(join(dir, name), blocks, 'utf8')
}

test('dayOfLog reads the day from the name and rejects others', () => {
  assert.equal(dayOfLog('2026-12-05-abc.md'), Date.parse('2026-12-05T00:00:00Z'))
  assert.equal(dayOfLog('not-a-log.md'), undefined)
  assert.equal(dayOfLog('2026-13-99-x.md'), undefined)
})

test('captured turns are parsed back into searchable entries', async t => {
  const dir = await tempDir(t, 'cap-parse-')
  await writeLog(dir, '2026-12-05-s1.md', [
    { user: '第一个问题', assistant: '第一个回答' },
    { user: '第二个问题', assistant: '第二个回答' },
  ])

  const entries = await loadSessionEntries(dir)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].title, '第一个问题')
  assert.match(entries[0].text, /第一个回答/)
  assert.equal(entries[1].title, '第二个问题')
  assert.equal(entries[0].source, 'session')
})

test('loadSessionEntries orders files newest first', async t => {
  const dir = await tempDir(t, 'cap-order-')
  await writeLog(dir, '2026-11-01-old.md', [{ user: '旧', assistant: '' }])
  await writeLog(dir, '2026-12-05-new.md', [{ user: '新', assistant: '' }])

  const entries = await loadSessionEntries(dir)
  assert.equal(entries[0].file, '2026-12-05-new.md')
})

test('session logs become searchable through the store', async t => {
  const root = await tempDir(t, 'cap-store-')
  const store = new MemoryStore(root)
  await store.load()

  // Capture a turn, then confirm recall can reach it.
  const capture = new SessionCapture(join(root, 'sessions', 'global'), { retentionDays: 30 })
  await capture.prepare()
  await capture.append('s1', renderTurn({ user: '数据库的连接串在哪', assistant: '在环境变量里' }))

  const reloaded = new MemoryStore(root)
  await reloaded.load()
  assert.equal(reloaded.sessions.length, 1)

  const hits = reloaded.searchSessions('数据库')
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /环境变量/)

  // An unrelated query still returns nothing.
  assert.deepEqual(reloaded.searchSessions('量子纠缠'), [])
})

test('captured turns never leak into memory search', async t => {
  const root = await tempDir(t, 'cap-sep-')
  const store = new MemoryStore(root)
  await store.load()
  const capture = new SessionCapture(join(root, 'sessions', 'global'), { retentionDays: 30 })
  await capture.prepare()
  await capture.append('s1', renderTurn({ user: '数据库连接串', assistant: '答案' }))

  const reloaded = new MemoryStore(root)
  await reloaded.load()

  // A log entry is evidence, not an authored fact: it must not appear as one.
  assert.deepEqual(reloaded.search('数据库'), [])
  assert.equal(reloaded.searchSessions('数据库').length, 1)
})

test('session search can be limited to one scope', async t => {
  const root = await tempDir(t, 'cap-scope-')
  const store = new MemoryStore(root)
  await store.load()
  for (const scope of ['global', 'proj-12345678']) {
    const capture = new SessionCapture(join(root, 'sessions', scope), { retentionDays: 30 })
    await capture.prepare()
    await capture.append('s1', renderTurn({ user: `部署流程 ${scope}`, assistant: 'ok' }))
  }

  const reloaded = new MemoryStore(root)
  await reloaded.load()
  assert.equal(reloaded.searchSessions('部署流程').length, 2)
  assert.equal(reloaded.searchSessions('部署流程', { scope: 'global' }).length, 1)
  assert.equal(reloaded.searchSessions('部署流程', { scope: 'global' })[0].scope, 'global')
})

test('parseTerms accepts a JSON array, a list, and dedupes', () => {
  assert.deepEqual(parseTerms('["成本", "费用", "预算"]'), ['成本', '费用', '预算'])
  assert.deepEqual(parseTerms('成本，费用\n预算'), ['成本', '费用', '预算'])
  assert.deepEqual(parseTerms('["成本", "成本", "cost"]'), ['成本', 'cost'])
  // Sentences are not terms.
  assert.deepEqual(parseTerms('["这是一句很长的话，不应该被当作检索词使用因为太长了"]'), [])
  assert.deepEqual(parseTerms(''), [])
})

test('parseTerms caps the number of rewrites', () => {
  const many = JSON.stringify(Array.from({ length: 20 }, (_, i) => `t${i}`))
  assert.equal(parseTerms(many).length, 6)
})

test('chooseRoute picks the first usable provider/model pair', () => {
  assert.equal(chooseRoute([]), undefined)
  assert.equal(chooseRoute([{ id: 'p' }]), undefined)
  assert.deepEqual(chooseRoute([{ id: 'deepseek', models: [{ id: 'deepseek-chat' }] }]),
    { provider: 'deepseek', model: 'deepseek-chat' })
  assert.deepEqual(chooseRoute([{ id: 'a' }, { id: 'b', models: [{ id: 'm1' }] }]),
    { provider: 'b', model: 'm1' })
})

test('widenQuery returns terms from the model stream', async () => {
  const asked = []
  const llm = {
    listProviders: () => [{ id: 'p', models: [{ id: 'm' }] }],
    stream(options) {
      asked.push(options)
      return (async function* () {
        yield { type: 'text', text: '["成本", "费用"]' }
      })()
    },
  }
  const terms = await widenQuery(llm, '贵不贵')
  assert.deepEqual(terms, ['成本', '费用'])
  assert.equal(asked.length, 1)
  assert.equal(asked[0].purpose, 'memory-recall')
  assert.equal(asked[0].temperature, 0)
})

test('widenQuery degrades quietly when anything fails', async () => {
  // No llm service at all.
  assert.deepEqual(await widenQuery(undefined, 'x'), [])
  // No providers configured.
  assert.deepEqual(await widenQuery({ listProviders: () => [], stream: () => {} }, 'x'), [])
  // The provider list throws.
  assert.deepEqual(await widenQuery({
    listProviders: () => { throw new Error('boom') },
    stream: () => {},
  }, 'x'), [])
  // The stream throws mid-iteration.
  assert.deepEqual(await widenQuery({
    listProviders: () => [{ id: 'p', models: [{ id: 'm' }] }],
    stream: () => (async function* () { throw new Error('upstream') })(),
  }, 'x'), [])
  // An empty query never spends a call.
  const counted = { calls: 0, listProviders: () => [{ id: 'p', models: [{ id: 'm' }] }], stream: () => { counted.calls += 1; return (async function* () {})() } }
  assert.deepEqual(await widenQuery(counted, '   '), [])
  assert.equal(counted.calls, 0)
})

test('widenQuery gives up on a slow model and closes the stream', async t => {
  let closed = false
  const llm = {
    listProviders: () => [{ id: 'p', models: [{ id: 'm' }] }],
    stream: options => (async function* () {
      try {
        // A producer that ignores the signal but does honour return(): the
        // deadline must close it rather than wait the delay out.
        for (let i = 0; i < 50; i += 1) {
          if (options.signal?.aborted === true) return
          await new Promise(resolve => setTimeout(resolve, 100))
          yield { type: 'text', text: 'late ' }
        }
      } finally {
        closed = true
      }
    })(),
  }
  const started = Date.now()
  const terms = await widenQuery(llm, 'x', { timeoutMs: 60 })
  const elapsed = Date.now() - started

  assert.deepEqual(terms, [])
  assert.ok(elapsed < 1000, `gave up promptly (${elapsed}ms)`)
  // Let the generator's own abort check run.
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(closed, true, 'the producer was closed, not left running')
})

/** A store with `count` records split between the two scopes. */
async function storeWith(t, count, scopeOf = index => (index % 2 === 0 ? 'global' : 'workspace')) {
  const root = await tempDir(t, 'idx-')
  const store = new MemoryStore(root)
  await store.load()
  for (let index = 0; index < count; index += 1) {
    await store.put({
      scope: scopeOf(index),
      topic: 'general',
      title: `标题 ${String(index)}`,
      keywords: [],
      body: `正文 ${String(index)}`,
    })
  }
  return store
}

test('an empty store renders no index at all', async t => {
  const store = await storeWith(t, 0)
  assert.equal(store.renderIndex(), '', 'nothing to say, so say nothing')
})

test('the index lists titles only, never bodies', async t => {
  const store = await storeWith(t, 3)
  const text = store.renderIndex()
  assert.match(text, /## Memory index/)
  assert.match(text, /标题 0/)
  // A body in the index would repeat on every turn; search supplies it.
  assert.doesNotMatch(text, /正文/, 'bodies stay out of the standing index')
})

test('the index honours its entry limit', async t => {
  const store = await storeWith(t, 40)
  const text = store.renderIndex(5)
  const listed = text.split('\n').filter(line => line.startsWith('- ['))
  assert.equal(listed.length, 5)
  // The count in the header still reports the real total.
  assert.match(text, /40 durable memories/)
})

test('global entries outrank workspace ones in the index', async t => {
  const store = await storeWith(t, 4)
  const text = store.renderIndex(2)
  const listed = text.split('\n').filter(line => line.startsWith('- ['))
  assert.equal(listed.length, 2)
  for (const line of listed) assert.match(line, /\[global\]/,
    'the first entries shown are the cross-project ones')
})

test('the index stays inside a byte budget', async t => {
  const root = await tempDir(t, 'idx-budget-')
  const store = new MemoryStore(root)
  await store.load()
  // Deliberately long titles in a multi-byte script: the byte budget, not the
  // entry count, is what has to stop this.
  for (let index = 0; index < 40; index += 1) {
    await store.put({
      scope: 'global',
      topic: 'general',
      title: `第${String(index)}条比较长的记忆标题用来撑大索引的体积检验预算是否生效`,
      keywords: [],
      body: 'x',
    })
  }
  const text = store.renderIndex(40)
  assert.ok(Buffer.byteLength(text, 'utf8') <= 1200,
    `index stayed bounded (${String(Buffer.byteLength(text, 'utf8'))} bytes)`)
  // Every line is whole: a truncated title would be worse than a missing one.
  for (const line of text.split('\n').filter(entry => entry.startsWith('- ['))) {
    assert.match(line, /\)$/, 'each entry ends cleanly')
  }
})

test('the index is empty before the store has loaded', async t => {
  const root = await tempDir(t, 'idx-unloaded-')
  const store = new MemoryStore(root)
  // No load() call: `ready` is false and renderIndex must not throw.
  assert.equal(store.renderIndex(), '')
})
