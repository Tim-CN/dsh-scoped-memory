/**
 * Deciding what a turn is worth remembering, and writing it down.
 *
 * Two layers, and the division of labour is the point:
 *
 * - the regex layer produces *hints*: sentences that might be about the person.
 *   It never decides. A hint list may be empty, incomplete, or wrong;
 * - the model decides what is actually remembered and how it is phrased.
 *
 * The filter is advisory in one direction only. It may say "look here", and it
 * may say nothing at all. It must never say "do not look here": an empty hint
 * list is not a verdict, and the model is asked anyway, because a keyword
 * pattern cannot see a preference expressed in words it did not anticipate.
 */
import { clip } from './capture.js'
import { tokenize } from './tokenize.js'
import { extractFacts } from './extract.js'

/** Topic every automatically captured entry lands under. */
export const AUTO_TOPIC = 'auto'

const MAX_SENTENCE = 200
const MAX_TITLE = 60
const MIN_SENTENCE = 4
const MAX_KEYWORDS = 6

/** An explicit "remember this" is captured whatever else it looks like. */
const EXPLICIT = [
  /记(?:住|一下|下来|着)/u,
  /\b(?:remember|note) that\b/i,
]

/**
 * Bare continuations.
 *
 * "特别是终端" following "我平时用 vim" carries the most specific part of the
 * preference. It has no subject of its own, so storing it verbatim would be a
 * fragment — but dropping it loses the detail entirely. It is admitted so the
 * model, which sees the sentence before it, can fold it into that fact.
 */
const CONTINUATION = [
  /^(?:特别|尤其|最|格外|主要|更)是?/u,
  /^(?:还有|另外|顺便|以及|而且|并且|加上|比如|例如|像是|就像|好比)/u,
]

/**
 * First-person shapes that might be about the person.
 *
 * This is a wide net on purpose. A hint costs the model one line of prompt; a
 * miss costs the whole memory, because a preference worded in terms no pattern
 * anticipated never reaches the judge. The list is deliberately biased towards
 * admitting too much: a sentence that turns out to be about the current task is
 * rejected by the model in one glance, while a sentence that never arrived
 * cannot be recovered.
 *
 * Patterns stay inside the first person. A bare "我喜欢" or an impersonal
 * "不错" is not evidence of anything, and matching those would put most of a
 * conversation into the hint list.
 */
const PERSONAL = [
  // Tastes, positive and negative, with any intensifier between 我 and the verb:
  // 我好喜欢 / 我很讨厌 / 我不太喜欢 / 我特别偏爱.
  /我(?:很|好|最|超|特别|真的|非常|挺|有点|不太|不|也|还|一直|就)?(?:喜欢|爱|偏爱|讨厌|反感|迷恋|欣赏|青睐)/u,
  // Wants and intentions: how a preference is often stated in passing,
  // 我希望 / 我打算 / 我准备 / 我需要.
  /我(?:希望|想要|想|打算|计划|准备|需要|想要|盼着|期待)/u,
  // Habits and recurring behaviour, including the softer hedges. 我一般用 /
  // 我更倾向于 / 我平时都 are all the same act of stating a habit.
  /我(?:更|比较|一般|通常|基本|大都|也)?(?:习惯|平时|总是|经常|常常|一向|从来不|很少|大多|多半|倾向于|偏好|偏向|一般|通常)/u,
  // Tools. A bare 我用了 is included on purpose: "我用了这个接口" is about the
  // current task, and the model rejects it in one glance, but "我用 vim" is a
  // lasting fact in exactly the same shape. The filter cannot tell them apart,
  // so it admits both and the model decides.
  /我(?:在用|用的是|常用|用|使用|靠|都是用的)/u,
  /我的(?:电脑|手机|系统|编辑器|终端|工作台|环境|配置|设备|键盘|鼠标)/u,
  // Possessions and dependants, which carry lasting context.
  /我(?:养|养了|有(?:一|两|三|几)?(?:只|个|条|台|辆))/u,
  // Place, origin, and movement.
  /我(?:住|住在|来自|老家|在.{1,10}(?:工作|上班|生活|读书))/u,
  // Identity and naming.
  /我(?:叫|的名字是|的昵称是|是(?:一个)?(?:程序员|开发者|工程师|设计师|学生|研究生|老师|医生|律师|作者|画师|自由职业者|创业者|产品经理|运营|测试|前端|后端|全栈))/u,
  /我(?:会|懂|不会|不懂|擅长|不擅长|熟悉)(?:一点|一些)?(?:编程|前端|后端|设计|写作|日语|英语|法语|德语|摄影|画画)/u,
  // Boundaries: allergies, sensitivities, and things to avoid.
  /我对.{1,12}(?:过敏|敏感|反感|不舒服)/u,
  /我(?:不|不能|受不了|吃不了|碰不了)/u,
  // Language preference is a classic lasting fact.
  /我(?:更|比较|喜欢|习惯)(?:用|讲|说)?(?:中文|英文|英语|日语)/u,
  // The same shapes in English.
  /\bi (?:really |just |also |do )?(?:like|love|prefer|enjoy|hate|dislike|adore|avoid)\b/i,
  /\bi (?:always|usually|tend to|normally|never|rarely|often|mostly)\b/i,
  /\bi (?:want|need|plan|intend|hope) to\b/i,
  /\bi(?:'m| am) (?:a|an|the)\b/i,
  /\bi (?:use|work with|live in|come from)\b/i,
  /\bmy name is\b|\bcall me\b/i,
  /\bi(?:'m| am) (?:allergic|sensitive) to\b/i,
]

/**
 * A sentence with no pronoun can still be a durable statement about the person
 * when it is short, declarative, and closed: "喝茶，不喝咖啡。" This is the
 * narrowest admission in the file, because the shape is indistinguishable from
 * an instruction ("把这段循环改成尾递归试试看效果如何") apart from how it ends.
 * A closed sentence is required, and the model still has the final word.
 */
const IMPERSONAL_HINT = /^[^我？?！!]{2,24}[。.]$/u

/**
 * Split into sentences, keeping each terminator so a question stays visibly a
 * question. Commas do not split: "我喜欢 X，尤其是 Y" is one statement.
 * @param text - the user's own words.
 */
function sentencesOf(text) {
  return String(text ?? '')
    .split(/(?<=[。！？!?；;\n])/u)
    .map(part => part.replace(/^[\s>*\-#\d.、)）]+/u, '').trim())
    .filter(part => part !== '')
}

/** A question asks for an answer, not for a memory. */
function isQuestion(sentence) {
  return /[?？]\s*$/u.test(sentence) || /(?:吗|呢|么)\s*[。！!]?\s*$/u.test(sentence)
}

/** The sentence as it will be stored: one line, no trailing punctuation. */
function cleanBody(sentence) {
  return clip(sentence.replace(/\s+/gu, ' ').replace(/[。；;，,、\s]+$/u, ''), MAX_SENTENCE)
}

/**
 * Keywords for a sentence stored verbatim.
 *
 * Only multi-character tokens are kept: CJK unigrams are mostly grammar, and a
 * Latin one-letter token is not a word. This is the fallback path only — the
 * model supplies better keywords whenever it is available, because it can name
 * the thing a person would actually search for instead of slicing the sentence
 * into character pairs.
 * @param text - the stored sentence.
 */
function keywordsOf(text) {
  const kept = []
  for (const token of tokenize(text)) {
    if (token.length < 2 || kept.includes(token)) continue
    kept.push(token)
    if (kept.length >= MAX_KEYWORDS) break
  }
  return kept
}

/**
 * Sentences in `text` that might be about the person.
 *
 * These are hints for the model, not memories: they say where to look, not what
 * to keep. A bare continuation ("特别是终端") is deliberately included — it is
 * meaningless alone, which is exactly why the model, seeing it beside the
 * sentence before it, has to fold it into that fact rather than store it.
 *
 * `strength` widens or narrows which sentences are handed over. It cannot
 * change what is stored, and it cannot stop the model being asked: at every
 * setting the model still receives the turn and judges it. The bands only
 * decide how much of the turn it is pointed at.
 * @param text - the user's own words for one turn.
 * @param strength - `strict`, `standard`, or `loose`.
 * @returns candidate sentences to hand the model.
 */
export function detectPreferences(text, strength = 'standard') {
  const found = []
  const loose = strength === 'loose'
  for (const sentence of sentencesOf(text)) {
    if (isQuestion(sentence) || sentence.length < MIN_SENTENCE) continue
    const explicit = EXPLICIT.some(pattern => pattern.test(sentence))
    const personal = PERSONAL.some(pattern => pattern.test(sentence))

    let admitted
    if (strength === 'strict') {
      // Only shapes that name the person's taste, habit, or identity directly.
      admitted = explicit || personal
    } else if (loose) {
      // Anything with a first person at all, plus the closed impersonal form.
      admitted = explicit || personal || CONTINUATION.some(p => p.test(sentence))
        || /我/u.test(sentence) || IMPERSONAL_HINT.test(sentence)
    } else {
      admitted = explicit || personal || CONTINUATION.some(p => p.test(sentence))
        || IMPERSONAL_HINT.test(sentence)
    }
    if (!admitted) continue

    const body = cleanBody(sentence)
    if (body.length < MIN_SENTENCE) continue
    found.push({
      body,
      title: clip(body, MAX_TITLE),
      keywords: keywordsOf(body),
    })
  }
  return found
}

/**
 * Store every fact that the store does not already carry.
 *
 * `written` entries come from the model and are stored as given. `pending`
 * hints are stored verbatim only when the model was never consulted: a
 * verbatim sentence is a weaker memory, but it is a true record of what the
 * user said, and losing the turn entirely would be worse.
 * @param store - a loaded memory store.
 * @param written - facts the model wrote.
 * @param pending - hints to fall back on, used only when `consulted` is false.
 * @param consulted - whether the model actually answered.
 * @returns the records that were written.
 */
async function storeAll(store, written, pending, consulted) {
  const saved = []
  for (const fact of written) {
    if (store.hasSimilar(fact.body)) continue
    saved.push(await store.put({
      scope: 'global',
      topic: AUTO_TOPIC,
      title: fact.title,
      keywords: fact.keywords,
      body: fact.body,
    }))
  }
  // An explicit empty verdict is respected: nothing is stored. Only a call that
  // never produced an answer falls through to the verbatim path.
  if (consulted) return saved
  for (const hint of pending) {
    if (store.hasSimilar(hint.body)) continue
    saved.push(await store.put({
      scope: 'global',
      topic: AUTO_TOPIC,
      title: hint.title,
      keywords: hint.keywords,
      body: hint.body,
    }))
  }
  return saved
}

/**
 * Remember what this turn said about the user, in the model's words.
 *
 * The model is always asked. The filter supplies hints, or none, and either way
 * the turn is judged by the model: a preference worded in terms the patterns
 * never anticipated is exactly the case a hint list cannot cover, and skipping
 * the call on an empty list would be the filter quietly saying "not worth
 * remembering" — a negative signal it is not entitled to give.
 * @param store - a loaded memory store.
 * @param turn - the user's own words, and the assistant reply that followed.
 * @param options - `llm`, `timeoutMs`, `signal`, `strength`.
 * @returns the records that were written.
 */
export async function capturePreferences(store, turn, options = {}) {
  const user = String(turn?.user ?? turn ?? '').trim()
  if (user === '') return []
  const hints = detectPreferences(user, options.strength)

  const written = await extractFacts(
    options.llm,
    { user, assistant: turn?.assistant ?? '' },
    hints.map(hint => hint.body),
    { timeoutMs: options.timeoutMs, signal: options.signal },
  )
  // `undefined` means the model was not consulted or its answer was unusable;
  // `[]` means it was consulted and judged this turn not worth keeping. Only
  // the first case may fall back to verbatim storage.
  if (written === undefined) return storeAll(store, [], hints, false)
  return storeAll(store, written, hints, true)
}