/**
 * Deterministic session capture.
 *
 * Each completed turn is appended to a per-session Markdown log. Nothing is
 * summarised by a model: the transcript goes to disk as written, so capture
 * costs no tokens and produces an auditable record. Logs older than the
 * retention window are removed on load.
 */
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_FILE_BYTES = 2_000_000
const MAX_TURN_CHARS = 6000
const MAX_PART_CHARS = 2000

/** One dated log file per session per day, rotated by size. */
function logName(date, sessionId, part) {
  const day = date.toISOString().slice(0, 10)
  const short = String(sessionId ?? 'session').replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 24) || 'session'
  return part === 0 ? `${day}-${short}.md` : `${day}-${short}-part${part + 1}.md`
}

/**
 * Clip one message without splitting a surrogate pair.
 * @param value - raw text.
 * @param limit - maximum length.
 */
export function clip(value, limit = MAX_PART_CHARS) {
  const text = String(value ?? '').trim()
  if (text.length <= limit) return text
  // Array.from splits on code points, so an emoji never becomes half a pair.
  return `${Array.from(text).slice(0, limit).join('')}…`
}

/**
 * Turn one assistant/user exchange into a log entry.
 * @param turn - the user text and the assistant reply.
 * @returns Markdown block, or empty string when there is nothing worth keeping.
 */
export function renderTurn(turn) {
  const user = clip(turn?.user, MAX_PART_CHARS)
  const assistant = clip(turn?.assistant, MAX_PART_CHARS)
  if (user === '' && assistant === '') return ''
  const stamp = new Date(turn.timestamp ?? Date.now()).toISOString()
  const lines = [`## ${stamp}`]
  if (user !== '') lines.push(`**User:** ${user.replace(/\r?\n/g, ' ')}`)
  if (assistant !== '') lines.push(`**Assistant:** ${assistant.replace(/\r?\n/g, ' ')}`)
  const block = `${lines.join('\n')}\n`
  return block.length <= MAX_TURN_CHARS ? block : block.slice(0, MAX_TURN_CHARS)
}

/** Appender for one scope's session logs. */
export class SessionCapture {
  /**
   * @param root - directory holding session logs.
   * @param options - `retentionDays` (0 disables pruning).
   */
  constructor(root, options = {}) {
    this.root = root
    this.retentionDays = Number.isFinite(options.retentionDays) ? options.retentionDays : 30
  }

  /** Remove logs older than the retention window, then create the directory. */
  async prepare() {
    await mkdir(this.root, { recursive: true })
    if (this.retentionDays <= 0) return
    const cutoff = Date.now() - this.retentionDays * 86_400_000
    const files = await readdir(this.root).catch(() => [])
    for (const file of files) {
      if (!file.endsWith('.md')) continue
      // The filename carries the log's own day, which is what retention means.
      // mtime would be "when this line was last appended" and would keep a log
      // alive forever as long as it received one late entry.
      const match = /^(\d{4})-(\d{2})-(\d{2})-/.exec(file)
      if (match === null) continue
      const day = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`)
      if (Number.isNaN(day)) continue
      if (day < cutoff) await rm(join(this.root, file), { force: true })
    }
  }

  /** Append one turn, rotating to a new part when the current file is large. */
  async append(sessionId, block, now = new Date()) {
    if (block === '') return ''
    await mkdir(this.root, { recursive: true })
    for (let part = 0; part < 100; part += 1) {
      const path = join(this.root, logName(now, sessionId, part))
      const info = await stat(path).catch(() => undefined)
      if (info !== undefined && info.size >= MAX_FILE_BYTES) continue
      await appendFile(path, block, 'utf8')
      return path
    }
    return ''
  }
}

/** A log file's day, parsed from its name; `undefined` when it does not carry one. */
export function dayOfLog(file) {
  const match = /^(\d{4})-(\d{2})-(\d{2})-/.exec(file)
  if (match === null) return undefined
  const day = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`)
  return Number.isNaN(day) ? undefined : day
}

/**
 * One captured turn, split back out of a log file.
 * `## <iso>` starts an entry; the two bold lines carry the sides.
 */
function parseLog(text) {
  const entries = []
  let current = undefined
  for (const line of text.split(/\r?\n/)) {
    const heading = /^## (\S+)$/.exec(line)
    if (heading !== null) {
      if (current !== undefined) entries.push(current)
      current = { timestamp: heading[1], user: '', assistant: '' }
      continue
    }
    if (current === undefined) continue
    const user = /^\*\*User:\*\* (.*)$/.exec(line)
    if (user !== null) { current.user = user[1]; continue }
    const assistant = /^\*\*Assistant:\*\* (.*)$/.exec(line)
    if (assistant !== null) current.assistant = assistant[1]
  }
  if (current !== undefined) entries.push(current)
  return entries
}

/**
 * Read every log under one scope directory into searchable rows.
 *
 * Capture writes the transcript; this is what makes it retrievable. Entries are
 * bounded per file so one runaway session cannot dominate the index.
 * @param root - a scope's session-log directory.
 * @param options - `maxFiles`, `maxEntriesPerFile`.
 * @returns rows shaped like memory documents, tagged `source: 'session'`.
 */
export async function loadSessionEntries(root, options = {}) {
  const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : 500
  const maxEntries = Number.isFinite(options.maxEntriesPerFile) ? options.maxEntriesPerFile : 200
  const files = await readdir(root).catch(() => [])
  const logs = files
    .filter(file => file.endsWith('.md') && dayOfLog(file) !== undefined)
    // Newest first: an old log rarely matters when a fresh one answers.
    .sort((a, b) => b.localeCompare(a))
    .slice(0, maxFiles)
  const rows = []
  for (const file of logs) {
    const text = await readFile(join(root, file), 'utf8').catch(() => undefined)
    if (text === undefined) continue
    const entries = parseLog(text).slice(-maxEntries)
    entries.forEach((entry, index) => {
      const stamp = Date.parse(entry.timestamp)
      rows.push({
        id: `${file}#${index}`,
        source: 'session',
        file,
        timestamp: Number.isNaN(stamp) ? 0 : stamp,
        title: entry.user.slice(0, 120) || '(no user text)',
        text: [entry.user, entry.assistant].filter(Boolean).join('\n'),
      })
    })
  }
  return rows
}
