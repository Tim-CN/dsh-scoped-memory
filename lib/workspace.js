/**
 * Workspace identity: which project a session belongs to.
 *
 * The git `origin` remote is read from `.git/config` directly instead of
 * spawning `git`, so a session never pays process-start cost to answer this.
 * Clones and worktrees of one repository therefore share one workspace scope.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/** Normalize the many remote URL spellings to `org/repo`. */
export function normalizeRemote(url) {
  const value = String(url ?? '').trim()
  if (value === '') return ''
  // git@github.com:org/repo.git | https://github.com/org/repo.git | ssh://git@host/org/repo
  const scp = /^[^@/\s]+@[^:/\s]+:(.+)$/.exec(value)
  if (scp !== null) return stripGitSuffix(scp[1])
  const ssh = /^ssh:\/\/[^/]+\/(.+)$/.exec(value)
  if (ssh !== null) return stripGitSuffix(ssh[1])
  const http = /^https?:\/\/[^/]+\/(.+)$/.exec(value)
  if (http !== null) return stripGitSuffix(http[1])
  return stripGitSuffix(value)
}

function stripGitSuffix(value) {
  return value.trim().replace(/\/+$/, '').replace(/\.git$/, '')
}

/** Read the `origin` URL from a repository's config without spawning git. */
export async function readOrigin(directory) {
  const configPath = join(directory, '.git', 'config')
  const text = await readFile(configPath, 'utf8').catch(() => undefined)
  if (text === undefined) return ''
  let inOrigin = false
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[remote\s+"([^"]+)"\]\s*$/.exec(line)
    if (section !== null) {
      inOrigin = section[1] === 'origin'
      continue
    }
    if (/^\s*\[/.test(line)) {
      inOrigin = false
      continue
    }
    if (!inOrigin) continue
    const url = /^\s*url\s*=\s*(.+)$/.exec(line)
    if (url !== null) return url[1].trim()
  }
  return ''
}

/** Directory name for one workspace: `slug-hash8`, stable per repository. */
export function workspaceSlug(identity) {
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 8)
  const name = identity.split('/').filter(Boolean).pop() ?? 'workspace'
  const slug = name.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return `${slug || 'workspace'}-${hash}`
}

/**
 * Resolve the workspace scope directory name for a session.
 * @param cwd - the session working directory; absent means no workspace scope.
 * @returns slug, or empty string when there is no usable directory.
 */
export async function resolveWorkspace(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return ''
  const directory = resolve(cwd)
  const origin = normalizeRemote(await readOrigin(directory))
  return workspaceSlug(origin !== '' ? origin : directory)
}

export { dirname }
