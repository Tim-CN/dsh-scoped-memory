/**
 * The panel's search behaviour.
 *
 * Ranking and highlighting live in the browser half, so they are exercised
 * here through the same component the client registers: a fake Host records the
 * registration, and the rendered tree is walked for the ordering and the marks.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'

const CLIENT = new URL('../lib/client.js', import.meta.url)

/**
 * Load the browser module and return its section component.
 *
 * The module talks to `window.__ModuleLoader__`, `document`, and React, so the
 * three are stubbed with the minimum the panel actually uses.
 */
async function loadSection() {
  const source = await readFile(CLIENT, 'utf8')
  let Section
  let stateIndex = 0
  const initial = { records: [], root: '', loading: false, error: '' }

  const createElement = (type, props, ...children) => {
    const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false)
    if (typeof type === 'function') return type({ ...(props || {}), children: flat })
    return { type, props: props || {}, children: flat }
  }
  const React = {
    createElement,
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useEffect: () => {},
    useState: value => {
      stateIndex += 1
      const resolved = typeof value === 'function' ? value() : value
      // The first hook is the record list; let a test seed it.
      if (stateIndex === 1 && globalThis.__seedRecords !== undefined) {
        return [{ ...initial, records: globalThis.__seedRecords }, () => {}]
      }
      if (stateIndex === 2 && globalThis.__seedQuery !== undefined) {
        return [globalThis.__seedQuery, () => {}]
      }
      // Slot 6 is the range picker: state, query, scope, draft, busy, range.
      if (stateIndex === 6 && globalThis.__seedRange !== undefined) {
        return [globalThis.__seedRange, () => {}]
      }
      return [resolved, () => {}]
    },
  }

  globalThis.document = {
    documentElement: { lang: 'zh' },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  globalThis.window = {
    __ModuleLoader__: {
      load(definition) {
        const module = definition.factory(() => React)
        module.apply({
          effect: run => { run(); return () => {} },
          on: () => () => {},
          locale: { register: () => () => {} },
          slots: {
            inject: (_slot, register) => register(),
            register: (options, component) => {
              if (options.name === 'settings.section') Section = component
              return () => {}
            },
          },
        })
      },
    },
  }

  // eslint-disable-next-line no-eval
  eval(source)
  assert.equal(typeof Section, 'function', 'the section component registered')
  return Section
}

/** Render the section with one seeded query and return the visible card order. */
async function renderWith(records, query, range) {
  globalThis.__seedRecords = records
  globalThis.__seedQuery = query
  globalThis.__seedRange = range
  const Section = await loadSection()
  const tree = Section({})
  const cards = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    if (node.props?.className === 'mem-card') {
      const name = findText(node, 'mem-name')
      const body = findText(node, 'mem-body')
      cards.push({ name, body, node })
    }
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  cards.tree = tree
  return cards
}

/** Concatenate the text of the first descendant with this class. */
function findText(node, className) {
  if (!node || typeof node !== 'object') return ''
  if (node.props?.className === className) return textOf(node)
  for (const child of node.children || []) {
    const found = findText(child, className)
    if (found !== '') return found
  }
  return ''
}

function textOf(node, out = '') {
  if (typeof node === 'string') return out + node
  if (!node || typeof node !== 'object') return out
  for (const child of node.children || []) out = textOf(child, out)
  return out
}

/** Every highlighted fragment inside one subtree. */
function marksIn(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.props?.className === 'mem-mark') out.push(textOf(node))
  for (const child of node.children || []) marksIn(child, out)
  return out
}

const RECORDS = [
  {
    id: 'body-only', scope: 'global', topic: 'general', title: '与查询无关',
    keywords: ['其它'], body: '这里提到了数据库一次。', updatedAt: '2026-12-05T10:00:00.000Z',
  },
  {
    id: 'keyword-hit', scope: 'global', topic: 'general', title: '另一条记录',
    keywords: ['数据库'], body: '正文里没有那个词。', updatedAt: '2026-12-05T09:00:00.000Z',
  },
  {
    id: 'title-hit', scope: 'global', topic: 'general', title: '数据库的路径',
    keywords: ['环境'], body: '正文没有。', updatedAt: '2026-12-05T08:00:00.000Z',
  },
]

test('results are ordered title, then keywords, then body', async () => {
  const cards = await renderWith(RECORDS, '数据库')
  assert.deepEqual(cards.map(card => card.name), [
    '数据库的路径',
    '另一条记录',
    '与查询无关',
  ])
})

test('a title hit beats a keyword hit even when the title entry is older', async () => {
  // Every record here is older than the keyword hit; recency must not decide.
  const cards = await renderWith([
    { id: 'kw', scope: 'global', topic: 't', title: '甲', keywords: ['目标'], body: '', updatedAt: '2026-12-05T12:00:00.000Z' },
    { id: 'ti', scope: 'global', topic: 't', title: '目标在这里', keywords: [], body: '', updatedAt: '2020-01-01T00:00:00.000Z' },
  ], '目标')
  assert.deepEqual(cards.map(card => card.name), ['目标在这里', '甲'])
})

test('records without the term are excluded', async () => {
  const cards = await renderWith(RECORDS, '数据库')
  assert.equal(cards.length, 3, 'all three contain the term somewhere')
  const none = await renderWith(RECORDS, '量子纠缠')
  assert.equal(none.length, 0)
})

test('the matched term is highlighted in title, keywords and body', async () => {
  const cards = await renderWith(RECORDS, '数据库')
  const [titleHit, keywordsCard, bodyCard] = cards

  assert.ok(marksIn(titleHit.node).includes('数据库'), 'title is marked')
  assert.ok(marksIn(keywordsCard.node).includes('数据库'), 'keyword is marked')
  assert.ok(marksIn(bodyCard.node).includes('数据库'), 'body is marked')
})

test('highlighting is case-insensitive and keeps the original characters', async () => {
  const cards = await renderWith([
    { id: 'x', scope: 'global', topic: 't', title: 'Use ESM modules', keywords: [], body: 'esm everywhere', updatedAt: '2026-12-05T00:00:00.000Z' },
  ], 'esm')
  const marks = marksIn(cards[0].node)
  assert.deepEqual(marks, ['ESM', 'esm'], 'each occurrence keeps its own casing')
})

test('an empty query renders every record without marks', async () => {
  const cards = await renderWith(RECORDS, '   ')
  assert.equal(cards.length, 3)
  assert.deepEqual(marksIn(cards[0].node), [])
})

test('the highlight is a highlighter stroke in both themes', async () => {
  const source = await readFile(CLIENT, 'utf8')

  const light = /\.mem-mark\s*\{([^}]*)\}/.exec(source)
  assert.ok(light !== null, '.mem-mark is styled')

  // The dark half must hang off the attribute the shell and the theme plugin
  // toggle, not off a media query: a media query ignores an in-app override and
  // would leave the mark pale in a light palette.
  const dark = /body\[data-ds-dark-theme\]\s+\.mem-mark\s*\{([^}]*)\}/.exec(source)
  assert.ok(dark !== null, 'the dark palette overrides the mark under data-ds-dark-theme')

  const lightBody = light[1]
  const darkBody = dark[1]

  // Two earlier designs are barred. An opaque theme token became amber-900 in
  // the dark palette, darker than the card it sat on; and one fixed light patch
  // kept the light theme but read as a pale slab on the dark card.
  for (const [name, body] of [['light', lightBody], ['dark', darkBody]]) {
    assert.doesNotMatch(body, /var\(--dsw-alias-state-warn-tertiary\)/,
      `${name}: the opaque warn token must not be the wash`)
    assert.doesNotMatch(body, /\btransparent\b/,
      `${name}: the wash must not be translucent, which lets the card through`)
    assert.match(body, /color:\s*#/, `${name}: the mark sets its own text colour`)
  }

  // The dark half overrides the palette only; the shape is shared.
  assert.match(lightBody, /border-radius/, 'the mark is a rounded stroke')

  // A highlighter is pale ink on a dark page and dark ink on a pale one, so the
  // two halves must genuinely differ rather than share one fixed value.
  const fill = body => /background:\s*(#[0-9a-f]{6})/i.exec(body)?.[1]?.toLowerCase()
  assert.notEqual(fill(lightBody), fill(darkBody), 'the two themes use different fills')

  assert.equal(fill(lightBody), '#fef08a', 'the light fill stays the reader2 yellow')
  assert.equal(fill(darkBody), '#b45309', 'the dark fill stays the reader2 amber')
})

/** Build `count` records, newest last, one day apart and ending today. */
function datedRecords(count, { newestDaysAgo = 0 } = {}) {
  const now = new Date()
  now.setHours(12, 0, 0, 0)
  const out = []
  for (let index = 0; index < count; index += 1) {
    const when = new Date(now)
    // The last record is `newestDaysAgo` days old, older ones further back.
    when.setDate(when.getDate() - newestDaysAgo - (count - 1 - index))
    out.push({
      id: `r${String(index)}`,
      scope: 'global',
      topic: 'general',
      title: `条目 ${String(index)}`,
      keywords: [],
      body: '正文',
      updatedAt: when.toISOString(),
    })
  }
  return out
}

test('the default range shows the latest ten', async () => {
  const cards = await renderWith(datedRecords(40), '')
  assert.equal(cards.length, 10, 'only ten cards are painted')
  // Newest first, so the last generated record leads.
  assert.equal(cards[0].name, '条目 39')
  assert.equal(cards[9].name, '条目 30')
})

test('the latest ten are the newest ten even when the source is unordered', async () => {
  const records = datedRecords(25)
  // Shuffle deterministically: reversing is enough to defeat a slice-first.
  const cards = await renderWith([...records].reverse(), '')
  assert.equal(cards.length, 10)
  assert.equal(cards[0].name, '条目 24')
})

test('the count reports what is painted against what matched', async () => {
  const cards = await renderWith(datedRecords(40), '')
  const text = findText(cards.tree, 'mem-count')
  assert.equal(text, '10 / 40 条')
})

test('the today range keeps only entries from today', async () => {
  const records = datedRecords(6)
  // Two records are stamped today, one an hour after the other, so the order is
  // unambiguous; an identical stamp would leave it to sort stability.
  const noon = new Date()
  noon.setHours(12, 0, 0, 0)
  const earlier = new Date(noon)
  earlier.setHours(11, 0, 0, 0)
  records[5].updatedAt = noon.toISOString()
  records[4].updatedAt = earlier.toISOString()
  const cards = await renderWith(records, '', 'today')
  assert.deepEqual(cards.map(card => card.name), ['条目 5', '条目 4'])
})

test('the week range starts on Monday and excludes last week', async () => {
  const now = new Date()
  const sunday = new Date(now)
  sunday.setHours(12, 0, 0, 0)
  // Walk back to the most recent Sunday; that entry must still count if today
  // is itself Sunday, so the test builds both a Monday entry and a prior-week one.
  const monday = new Date(sunday)
  monday.setDate(sunday.getDate() - ((sunday.getDay() + 6) % 7))
  const lastWeek = new Date(monday)
  lastWeek.setDate(monday.getDate() - 1)

  const cards = await renderWith([
    { id: 'mon', scope: 'global', topic: 't', title: '本周一', keywords: [], body: '', updatedAt: monday.toISOString() },
    { id: 'old', scope: 'global', topic: 't', title: '上周', keywords: [], body: '', updatedAt: lastWeek.toISOString() },
  ], '', 'week')
  assert.deepEqual(cards.map(card => card.name), ['本周一'])
})

test('the month range starts on the first of the month', async () => {
  const now = new Date()
  const first = new Date(now.getFullYear(), now.getMonth(), 1, 12)
  const before = new Date(first)
  before.setDate(first.getDate() - 1)

  const cards = await renderWith([
    { id: 'in', scope: 'global', topic: 't', title: '本月', keywords: [], body: '', updatedAt: first.toISOString() },
    { id: 'out', scope: 'global', topic: 't', title: '上月', keywords: [], body: '', updatedAt: before.toISOString() },
  ], '', 'month')
  assert.deepEqual(cards.map(card => card.name), ['本月'])
})

test('the all range still pages instead of painting everything', async () => {
  const cards = await renderWith(datedRecords(95), '', 'all')
  assert.equal(cards.length, 10, 'the page size bounds the DOM even for all')
  assert.equal(findText(cards.tree, 'mem-count'), '10 / 95 条')
})

test('an entry edited today counts as today, not when it was created', async () => {
  const cards = await renderWith([
    {
      id: 'old-but-edited', scope: 'global', topic: 't', title: '旧条目',
      keywords: [], body: '',
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    },
  ], '', 'today')
  assert.equal(cards.length, 1, 'recency is judged by updatedAt')
})

test('a range that excludes everything says so, not that there are no memories', async () => {
  const records = datedRecords(3, { newestDaysAgo: 40 })
  const cards = await renderWith(records, '', 'today')
  assert.equal(cards.length, 0)
  const emptyText = findText(cards.tree, 'mem-empty')
  assert.equal(emptyText, '这个范围内没有记忆。')
})

test('the range picker is the last control in the toolbar, on the far right', async () => {
  const cards = await renderWith(datedRecords(3), '')
  const bar = cards.tree.children.find(node => node?.props?.className === 'mem-bar')
  assert.ok(bar !== undefined, 'the toolbar renders')

  const classes = bar.children.map(node => node?.props?.className ?? '')
  const group = classes.indexOf('mem-range-group')
  assert.notEqual(group, -1, 'the picker is wrapped in its own group')
  assert.equal(group, classes.length - 1, 'nothing follows the picker group')

  // The count travels with the picker so the right edge stays one cluster.
  const groupNode = bar.children[group]
  const inner = groupNode.children.map(node => node?.props?.className ?? '')
  assert.ok(inner.includes('mem-range'), 'the select lives in the group')
  assert.ok(inner.includes('mem-count'), 'the count sits beside the select')
  assert.ok(!classes.includes('mem-count'), 'the count is not a loose sibling')

  // Right alignment comes from the group auto margin, not from a spacer.
  const source = await readFile(CLIENT, 'utf8')
  const rule = /\.mem-range-group\s*\{([^}]*)\}/.exec(source)
  assert.ok(rule !== null, '.mem-range-group is styled')
  assert.match(rule[1], /margin-left:\s*auto/, 'the group is pushed to the right')
})

test('the custom date inputs precede the select so the select cannot drift', async () => {
  const cards = await renderWith(datedRecords(3), '', 'custom')
  const bar = cards.tree.children.find(node => node?.props?.className === 'mem-bar')
  const groupNode = bar.children.find(node => node?.props?.className === 'mem-range-group')
  assert.ok(groupNode !== undefined, 'the picker group renders')

  const inner = groupNode.children.map(node => node?.props?.className ?? '')
  const dates = inner.indexOf('mem-range-dates')
  const select = inner.indexOf('mem-range')
  assert.notEqual(dates, -1, 'the date inputs render for a custom range')
  assert.notEqual(select, -1, 'the select renders')

  // The group is right-aligned: its last children stay put and it grows
  // leftward. With the dates after the select, switching to a custom range
  // widened the group on the left and shoved the select sideways.
  assert.ok(dates < select, 'the dates sit before the select, never after it')
  assert.equal(inner[inner.length - 1], 'mem-count', 'the count anchors the right edge')

  // Both fixed-width, so neither a longer label nor more digits moves the row.
  const source = await readFile(CLIENT, 'utf8')
  assert.match(/\.mem-range\s*\{([^}]*)\}/.exec(source)[1], /width:\s*\d+px/,
    'the select has a fixed width')
  assert.match(/\.mem-count\s*\{([^}]*)\}/.exec(source)[1], /min-width:\s*\d+px/,
    'the count has a floor width')
})
