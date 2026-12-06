/**
 * Detector and writer tests.
 *
 * The regex layer only decides whether a turn is worth a model call, so these
 * tests check admission (what is worth looking at) rather than what gets stored.
 * The writing tests below feed a fake model and check what lands on disk.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { detectPreferences, capturePreferences, AUTO_TOPIC } from '../lib/autocapture.js'
import { MemoryStore } from '../lib/store.js'

const bodies = text => detectPreferences(text).map(entry => entry.body)

test('a stated taste is admitted for the model', () => {
  assert.deepEqual(bodies('你好呀'), [])
  assert.deepEqual(bodies('我好喜欢喝绿茶'), ['我好喜欢喝绿茶'])
  assert.deepEqual(
    bodies('这个 bug 我修了三个小时。其实我习惯用 vim 改代码。'),
    ['其实我习惯用 vim 改代码'],
  )
})

test('a personal statement irrelevant to the work is admitted', () => {
  assert.deepEqual(bodies('我喜欢绿茶，尤其是龙井'), ['我喜欢绿茶，尤其是龙井'])
  assert.deepEqual(bodies('I really love jazz when I work'), ['I really love jazz when I work'])
})

test('tools, habits, identity, and place are admitted', () => {
  assert.equal(bodies('我用的是 Windows').length, 1)
  assert.equal(bodies('我平时用 pnpm，不用 npm').length, 1)
  assert.equal(bodies('我叫 Tim').length, 1)
  assert.equal(bodies('我对花生过敏').length, 1)
  assert.equal(bodies('我是程序员，主要写后端').length, 1)
})

test('an explicit request to remember is admitted whatever its shape', () => {
  assert.deepEqual(bodies('记住：这个项目用 ESM'), ['记住：这个项目用 ESM'])
  assert.deepEqual(bodies('please remember that I deploy on Fridays'), ['please remember that I deploy on Fridays'])
})

test('a bare continuation is admitted so the model can fold it in', () => {
  // Meaningless on its own, which is exactly why it must reach the model beside
  // the sentence before it instead of being dropped here.
  assert.deepEqual(bodies('特别是龙井'), ['特别是龙井'])
})

test('questions are never admitted', () => {
  assert.deepEqual(bodies('我喜欢这样吗？'), [])
  assert.deepEqual(bodies('我用的是 Windows 吗'), [])
  assert.deepEqual(bodies('Do I like jazz?'), [])
})

test('task-shaped first-person sentences may be admitted, and the model rejects them', async t => {
  // The widened filter deliberately admits these: "我用 vim" and "我用了这个接口"
  // share a shape, and the pattern cannot tell a lasting habit from a sentence
  // about the work at hand. The filter says "might", the model says no.
  assert.deepEqual(bodies('我用了这个接口'), ['我用了这个接口'])

  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-task-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const saved = await capturePreferences(
    store,
    { user: '我用了这个接口，然后把这个变量改成了 const' },
    { llm: fakeLlm('{"facts":[]}') },
  )
  assert.deepEqual(saved, [], 'the model judged it a task detail')
  assert.equal(store.list('global').length, 0)
})

test('sentences with no first person and no closure are not admitted', () => {
  assert.deepEqual(bodies('把这段循环改成尾递归试试看效果如何'), [])
  assert.deepEqual(bodies('这个函数可能需要重构'), [])
})

test('a closed impersonal statement is admitted for the model to judge', () => {
  assert.deepEqual(bodies('喝茶，不喝咖啡。'), ['喝茶，不喝咖啡'])
})

test('strength changes which sentences are passed, never whether the model is asked', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-strength-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  // A plain first-person sentence about the task: no taste, no habit, no
  // identifiable identity. Strict drops it; loose passes it.
  const sentence = '我把这个变量改成了 const'

  const strictHints = detectPreferences(sentence, 'strict')
  const looseHints = detectPreferences(sentence, 'loose')
  assert.deepEqual(strictHints, [], 'strict admits only direct preference shapes')
  assert.equal(looseHints.length, 1, 'loose admits any first-person sentence')

  // At every strength the model is still the one that decides.
  for (const strength of ['strict', 'standard', 'loose']) {
    const seen = []
    await capturePreferences(
      store,
      { user: sentence },
      { llm: fakeLlm('{"facts":[]}', seen), strength },
    )
    assert.equal(seen.length, 1, `the model was asked at "${strength}"`)
    const prompt = seen[0].messages[0].content[0].text
    assert.doesNotMatch(prompt, /not worth|nothing to remember/i)
  }
})

test('strict still admits a direct preference', () => {
  assert.equal(detectPreferences('我喜欢绿茶', 'strict').length, 1)
  assert.equal(detectPreferences('我住在杭州', 'strict').length, 1)
})

/** A fake `ctx.llm` that answers with a fixed string. */
function fakeLlm(answer, seen = []) {
  return {
    async listProviders() {
      return [{ id: 'test', models: [{ id: 'model' }] }]
    },
    stream(request) {
      seen.push(request)
      return (async function* emit() {
        yield { type: 'text', text: answer }
      })()
    },
  }
}

/** A `ctx.llm` whose stream throws, standing in for an unusable route. */
const brokenLlm = {
  async listProviders() {
    throw new Error('no route')
  },
  stream() {
    throw new Error('unreachable')
  },
}

test('the model writes the memory, not the user sentence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-model-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const answer = JSON.stringify({
    facts: [{
      title: '用户平时用 vim，偏好终端操作',
      body: '用户平时用 vim 编辑代码，偏好终端操作。',
      keywords: ['vim', '终端', '编辑器', '工具'],
    }],
  })
  const saved = await capturePreferences(store, { user: '我平时用 vim' }, { llm: fakeLlm(answer) })

  assert.equal(saved.length, 1)
  assert.equal(saved[0].topic, AUTO_TOPIC)
  // The stored body is the model's sentence, folded from the mention.
  assert.equal(saved[0].body, '用户平时用 vim 编辑代码，偏好终端操作。')
  assert.deepEqual(saved[0].keywords, ['vim', '终端', '编辑器', '工具'])
  // No unigram fragments: this is the failure the model was brought in to fix.
  assert.equal(saved[0].keywords.includes('我平'), false)
})

test('a follow-up is folded into the fact it belongs to', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-fold-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  // The model sees the hint list, which carries the continuation, and returns
  // one fact that names it instead of a fragment.
  const answer = JSON.stringify({
    facts: [{ title: '偏好终端操作', body: '用户平时用 vim，偏好终端操作。', keywords: ['终端'] }],
  })
  const seen = []
  const saved = await capturePreferences(
    store,
    { user: '特别是终端', assistant: '终端模式下操作确实更快。' },
    { llm: fakeLlm(answer, seen) },
  )

  assert.equal(saved.length, 1)
  assert.match(saved[0].body, /终端/)
  // The hint reached the prompt, which is what lets the model resolve it.
  const prompt = seen[0].messages[0].content[0].text
  assert.match(prompt, /特别是终端/)
})

test('the model may judge a turn not worth keeping', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-skip-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const saved = await capturePreferences(
    store,
    { user: '我喜欢这样改，你继续' },
    { llm: fakeLlm('{"facts":[]}') },
  )
  // An explicit empty verdict is respected: no verbatim fallback fires.
  assert.deepEqual(saved, [])
  assert.equal(store.list('global').length, 0)
})

test('without a model route the sentence is stored verbatim', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-fallback-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const saved = await capturePreferences(store, { user: '我好喜欢喝绿茶' }, { llm: brokenLlm })
  assert.equal(saved.length, 1)
  assert.equal(saved[0].body, '我好喜欢喝绿茶')
  assert.equal(saved[0].topic, AUTO_TOPIC)
})

test('the model is asked even when the filter finds nothing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-always-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  // A sentence no pattern anticipated: no first person, too long to qualify as
  // the short-impersonal shape. The filter returns no hints, and the model must
  // still be consulted: an empty hint list is not a verdict.
  const seen = []
  const answer = JSON.stringify({
    facts: [{ title: '喜欢雨天', body: '用户喜欢下雨天。', keywords: ['下雨', '天气'] }],
  })
  const saved = await capturePreferences(
    store,
    { user: '把这段循环改成尾递归试试看效果如何' },
    { llm: fakeLlm(answer, seen) },
  )

  assert.equal(seen.length, 1, 'the turn was sent to the model regardless')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].body, '用户喜欢下雨天。')
  // The prompt must state the filter found nothing without implying a verdict.
  const prompt = seen[0].messages[0].content[0].text
  assert.match(prompt, /found nothing/i)
  assert.doesNotMatch(prompt, /not worth|nothing to remember/i)
})

test('a hint list is presented as a possibility, never as a verdict', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-hint-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const seen = []
  await capturePreferences(store, { user: '我好喜欢喝绿茶' }, { llm: fakeLlm('{"facts":[]}', seen) })
  const prompt = seen[0].messages[0].content[0].text
  assert.match(prompt, /might/i, 'hints are described as possible, not certain')
  assert.match(prompt, /judge for yourself/i)
})

test('a restated preference is not stored twice', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-dup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const answer = JSON.stringify({
    facts: [{ title: '喜欢绿茶', body: '用户喜欢喝绿茶。', keywords: ['绿茶'] }],
  })
  await capturePreferences(store, { user: '我好喜欢喝绿茶' }, { llm: fakeLlm(answer) })
  const again = await capturePreferences(store, { user: '我好喜欢喝绿茶！' }, { llm: fakeLlm(answer) })
  assert.equal(again.length, 0)
  assert.equal(store.list('global').length, 1)
})

test('a malformed model answer falls back instead of storing nothing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'memory-plugin-bad-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MemoryStore(root)
  await store.load()

  const saved = await capturePreferences(
    store,
    { user: '我喜欢绿茶，尤其是龙井' },
    { llm: fakeLlm('I cannot help with that.') },
  )
  assert.equal(saved.length, 1, 'an unusable answer is a failed call, not a verdict')
  assert.equal(saved[0].body, '我喜欢绿茶，尤其是龙井')
})
