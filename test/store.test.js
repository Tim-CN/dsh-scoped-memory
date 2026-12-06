import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { MemoryStore, MemoryError, normalizeKeyword, SCOPES } from '../lib/store.js'
import { tokenize, hasCjk } from '../lib/tokenize.js'
import { Bm25Index } from '../lib/bm25.js'
import { normalizeRemote, workspaceSlug, resolveWorkspace } from '../lib/workspace.js'
import { renderTurn, clip, SessionCapture } from '../lib/capture.js'

async function newStore(t) {
  const root = await mkdtemp(join(tmpdir(), 'memory-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()
  return { root, store }
}

test('normalizeKeyword lowercases, joins spaces, keeps CJK', () => {
  assert.equal(normalizeKeyword('  Hello World  '), 'hello-world')
  assert.equal(normalizeKeyword('用户 成本'), '用户-成本')
  assert.equal(normalizeKeyword('a.b,c'), 'abc')
})

test('tokenizer splits latin and adds CJK unigrams plus bigrams', () => {
  assert.deepEqual(tokenize('Hello World'), ['hello', 'world'])
  const tokens = tokenize('数据库')
  assert.ok(tokens.includes('数'), 'unigram present')
  assert.ok(tokens.includes('数据'), 'bigram present')
  assert.ok(hasCjk('数据库'))
  assert.equal(hasCjk('plain'), false)
})

test('BM25 discounts terms that appear everywhere', () => {
  const index = new Bm25Index().build([
    { scope: 'global', id: 'a', text: '数据库 密码 写入' },
    { scope: 'global', id: 'b', text: '数据库 颜色 主题' },
    { scope: 'global', id: 'c', text: '数据库 字体 大小' },
  ])
  const ranked = index.search('密码')
  assert.equal(ranked.length, 1)
  assert.equal(ranked[0].document.id, 'a')
  // A term in every document must not separate them.
  assert.equal(index.search('数据库').length, 3)
})

test('save then search round-trips through disk', async t => {
  const { store } = await newStore(t)
  await store.put({ scope: 'global', topic: 'workflow', title: '合并前跑测试', body: '任何合并前都要先跑一遍测试。', keywords: ['测试', '合并'] })

  assert.equal(store.list().length, 1)
  assert.deepEqual(store.search('合并').map(r => r.id), ['workflow'])

  const reloaded = new MemoryStore(store.root)
  await reloaded.load()
  assert.equal(reloaded.list()[0].title, '合并前跑测试')
})

test('scopes are isolated and can hold the same id', async t => {
  const { root, store } = await newStore(t)
  await store.put({ scope: 'global', topic: 'preference', title: '全局偏好', body: '用中文回答。' })
  await store.put({ scope: 'workspace', topic: 'preference', title: '项目约定', body: '这个项目用 ESM。' })

  assert.equal(store.list().length, 2)
  assert.equal(store.list('global').length, 1)
  assert.equal(store.list('workspace').length, 1)
  // Same id in two scopes is legal: the key is composite.
  assert.equal(store.list('global')[0].id, 'preference')
  assert.equal(store.list('workspace')[0].id, 'preference')

  const globalOnly = store.search('中文', { scope: 'global' })
  assert.equal(globalOnly.length, 1)
  assert.equal(globalOnly[0].scope, 'global')

  assert.deepEqual(await readdir(join(root, 'global')), ['preference'])
  assert.deepEqual(await readdir(join(root, 'preference')), ['preference.md'])
})

test('ids are unique within a scope', async t => {
  const { store } = await newStore(t)
  const first = await store.put({ scope: 'global', topic: 'workflow', title: '第一个', body: '内容一' })
  const second = await store.put({ scope: 'global', topic: 'environment', title: '第二个', body: '内容二' })

  assert.equal(first.id, 'workflow')
  assert.notEqual(second.id, first.id)
  assert.equal(store.list().length, 2)
})

test('an unknown id cannot be created, only updated', async t => {
  const { store } = await newStore(t)
  await assert.rejects(
    store.put({ id: 'shared', scope: 'global', topic: 'workflow', title: '甲', body: '甲' }),
    error => error instanceof MemoryError && error.code === 'not-found',
  )
  assert.equal(store.list().length, 0)
})

test('load keeps one of two files sharing an id and reports the collision', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-conflict-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [topic, title] of [['workflow', '甲'], ['environment', '乙']]) {
    await mkdir(join(root, 'global', topic), { recursive: true })
    await writeFile(join(root, 'global', topic, 'same.md'), [
      '---',
      `title: ${JSON.stringify(title)}`,
      `topic: ${topic}`,
      'createdAt: 2026-01-01T00:00:00.000Z',
      'updatedAt: 2026-01-01T00:00:00.000Z',
      'keywords: []',
      '---',
      '',
      title,
      '',
    ].join('\n'), 'utf8')
  }

  const store = new MemoryStore(root)
  await store.load()

  assert.equal(store.list().length, 1, 'one id must map to one record')
  assert.equal(store.conflicts.length, 1)
  assert.equal(store.conflicts[0].id, 'same')
  assert.equal(store.conflicts[0].scope, 'global')
  assert.equal(store.conflicts[0].kept, 'environment', 'equal timestamps fall back to the topic name')
  assert.equal(store.conflicts[0].ignored, 'workflow')
})

test('changing topic moves the file and leaves no stale copy', async t => {
  const { root, store } = await newStore(t)
  const created = await store.put({ scope: 'global', topic: 'workflow', title: '移动', body: '内容' })
  await store.put({ id: created.id, scope: 'global', topic: 'environment', title: '移动', body: '内容' })

  assert.deepEqual(await readdir(join(root, 'global', 'workflow')), [])
  assert.deepEqual(await readdir(join(root, 'global', 'environment')), [`${created.id}.md`])

  const reloaded = new MemoryStore(root)
  await reloaded.load()
  assert.equal(reloaded.list()[0].topic, 'environment')
})

test('an edit can move an entry from global to workspace', async t => {
  const { root, store } = await newStore(t)
  const created = await store.put({ scope: 'global', topic: 'workflow', title: '待移动', body: '内容' })

  // The edit targets workspace but names global as the source.
  const moved = await store.put({
    id: created.id,
    scope: 'workspace',
    fromScope: 'global',
    topic: created.topic,
    title: '待移动',
    body: '内容',
  })

  assert.equal(moved.scope, 'workspace')
  assert.equal(store.list().length, 1, 'the entry must not exist twice')
  assert.equal(store.get('workspace', created.id).title, '待移动')
  assert.equal(store.get('global', created.id), undefined, 'the source copy is gone')

  assert.deepEqual(await readdir(join(root, 'global', 'workflow')), [], 'source file removed')
  assert.deepEqual(await readdir(join(root, 'workflow')), [`${created.id}.md`], 'destination file written')

  const reloaded = new MemoryStore(root)
  await reloaded.load()
  assert.equal(reloaded.list().length, 1)
  assert.equal(reloaded.list()[0].scope, 'workspace')
  assert.equal(reloaded.list()[0].createdAt, created.createdAt, 'createdAt survives the move')
})

test('an edit can move an entry from workspace back to global', async t => {
  const { root, store } = await newStore(t)
  const created = await store.put({ scope: 'workspace', topic: 'general', title: '回全局', body: '内容' })
  await store.put({
    id: created.id,
    scope: 'global',
    fromScope: 'workspace',
    topic: created.topic,
    title: '回全局',
    body: '内容',
  })

  assert.deepEqual(await readdir(join(root, 'general')), [], 'workspace copy removed')
  assert.deepEqual(await readdir(join(root, 'global', 'general')), [`${created.id}.md`])
  assert.equal(store.list().length, 1)
  assert.equal(store.get('global', created.id).scope, 'global')
})

test('a same-scope edit still works without fromScope', async t => {
  const { store } = await newStore(t)
  const created = await store.put({ scope: 'global', topic: 'general', title: '原始', body: '内容' })
  const updated = await store.put({
    id: created.id,
    scope: 'global',
    topic: created.topic,
    title: '改过',
    body: '内容',
  })
  assert.equal(updated.title, '改过')
  assert.equal(store.list().length, 1)
})

test('a move that targets a scope the entry is not in is rejected', async t => {
  const { store } = await newStore(t)
  const created = await store.put({ scope: 'global', topic: 'general', title: '在全局', body: '内容' })
  await assert.rejects(
    store.put({
      id: created.id,
      scope: 'workspace',
      fromScope: 'workspace',
      topic: created.topic,
      title: 'x',
      body: 'y',
    }),
    error => error.code === 'not-found',
  )
  assert.equal(store.list().length, 1)
  assert.equal(store.list()[0].scope, 'global')
})

test('an invalid fromScope is rejected before any write', async t => {
  const { root, store } = await newStore(t)
  const created = await store.put({ scope: 'global', topic: 'general', title: 'x', body: 'y' })
  await assert.rejects(
    store.put({ id: created.id, scope: 'global', fromScope: 'nowhere', topic: 'general', title: 'x', body: 'y' }),
    error => error.code === 'invalid-scope',
  )
  assert.deepEqual(await readdir(join(root, 'global', 'general')), [`${created.id}.md`])
})

test('delete removes the file and the record', async t => {
  const { root, store } = await newStore(t)
  await store.put({ scope: 'global', topic: 'workflow', title: '删除我', body: '内容' })
  const id = store.list()[0].id
  await store.remove('global', id)

  assert.equal(store.list().length, 0)
  assert.deepEqual(await readdir(join(root, 'global', 'workflow')), [])
  assert.deepEqual(store.search('删除'), [])
  await assert.rejects(store.remove('global', id), error => error.code === 'not-found')
})

test('bodies over the limit are rejected, not truncated', async t => {
  const { store } = await newStore(t)
  await assert.rejects(
    store.put({ scope: 'global', topic: 'general', title: '太长', body: 'x'.repeat(4001) }),
    error => error.code === 'invalid-body',
  )
})

test('supplied keywords recall an entry, unrelated text does not', async t => {
  const { store } = await newStore(t)
  await store.put({
    scope: 'global',
    topic: 'environment',
    title: '数据库路径',
    body: '数据库文件位于项目根目录的 data 文件夹。',
    keywords: ['数据库', '路径'],
  })

  assert.match(store.renderRecall('数据库在哪'), /数据库路径/)
  assert.equal(store.renderRecall('完全无关的一句话'), '')
})

test('malformed files contribute nothing but survive untouched', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-broken-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'global', 'workflow'), { recursive: true })
  await writeFile(join(root, 'global', 'workflow', 'broken.md'), 'no frontmatter here', 'utf8')

  const store = new MemoryStore(root)
  await store.load()
  assert.equal(store.list().length, 0)
  assert.deepEqual(await readdir(join(root, 'global', 'workflow')), ['broken.md'])
})

test('unknown scope is rejected', async t => {
  const { store } = await newStore(t)
  await assert.rejects(
    store.put({ scope: 'nope', topic: 'general', title: 'x', body: 'y' }),
    error => error.code === 'invalid-scope',
  )
  assert.deepEqual(SCOPES, ['global', 'workspace'])
})

test('remote URLs normalise to one identity', () => {
  assert.equal(normalizeRemote('git@github.com:org/repo.git'), 'org/repo')
  assert.equal(normalizeRemote('https://github.com/org/repo.git'), 'org/repo')
  assert.equal(normalizeRemote('ssh://git@github.com/org/repo'), 'org/repo')
  assert.equal(normalizeRemote(''), '')
})

test('workspace slug is stable and hash-suffixed', () => {
  const a = workspaceSlug('org/repo')
  const b = workspaceSlug('org/repo')
  assert.equal(a, b)
  assert.match(a, /^repo-[0-9a-f]{8}$/)
  assert.notEqual(workspaceSlug('org/other'), workspaceSlug('org/repo'))
})

test('resolveWorkspace falls back to the directory outside a repo', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fromDir = await resolveWorkspace(dir)
  assert.match(fromDir, /-[0-9a-f]{8}$/)
  assert.equal(await resolveWorkspace(''), '')
})

test('renderTurn produces one bounded entry and skips empty turns', () => {
  const block = renderTurn({ user: '你好', assistant: '在的' })
  assert.match(block, /\*\*User:\*\* 你好/)
  assert.match(block, /\*\*Assistant:\*\* 在的/)
  assert.equal(renderTurn({ user: '', assistant: '' }), '')
  const long = renderTurn({ user: 'x'.repeat(5000), assistant: '' })
  assert.ok(long.length <= 6000)
})

test('clip never splits a surrogate pair', () => {
  const emoji = '😀'.repeat(10)
  const clipped = clip(emoji, 3)
  assert.equal(Array.from(clipped).length, 4, 'three code points plus the ellipsis')
  assert.ok(clipped.endsWith('…'))
})

test('session capture appends, rotates by size, and prunes by age', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-cap-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const capture = new SessionCapture(root, { retentionDays: 30 })
  await capture.prepare()

  const now = new Date('2026-12-05T10:00:00.000Z')
  const first = await capture.append('abc', '## one\ncontent\n', now)
  assert.match(first, /2026-12-05-abc\.md$/)

  const again = await capture.append('abc', '## two\ncontent\n', now)
  assert.equal(again, first, 'same day appends to the same file')

  const old = new Date('2020-01-01T00:00:00.000Z')
  await capture.append('old', '## ancient\nx\n', old)
  await new SessionCapture(root, { retentionDays: 30 }).prepare()
  const left = await readdir(root)
  assert.ok(left.includes('2026-12-05-abc.md'))
  assert.ok(!left.some(name => name.startsWith('2020-01-01')), 'expired log is removed')
})
