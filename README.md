# dsh-scoped-memory

Cross-session memory for DeepSeek Harness: a preference stated once does not
have to be explained again in the next conversation.

- **Two scopes.** `global` memories follow you across every project; `workspace`
  memories belong to one project, identified by its git `origin` (or its
  directory when there is no remote).
- **BM25 recall, CJK-aware.** Entries are ranked with BM25, and Chinese text is
  indexed as unigrams plus bigrams, so a query matches without a segmenter.
  Only matched entries are injected, so an unrelated turn costs no tokens.
- **A memory index opens every session.** On the first step the model is handed a
  short list of titles you saved, so it starts the conversation already knowing
  what it learned last time instead of waiting to be asked. On by default, and
  switchable off, because it rides along on every turn.
- **Deterministic session capture, and it is searchable.** Each finished turn is
  appended to a dated Markdown log. Nothing is summarised by a model: capture
  costs no tokens and produces an auditable record. Those logs are indexed too,
  so the agent can search what was actually said, separately from what it saved
  as a durable fact.
- **Optional widening.** Recall is lexical, so `semanticRecall: true` lets the
  model you already configured suggest alternate search terms when a plain
  search finds nothing. It is off by default, runs at most once per turn, and
  never makes recall fail — a missing route, a refusal or a timeout all fall
  back to the original query.
- **Files are the source of truth.** One Markdown file per memory, with title,
  keywords and timestamps in the frontmatter. Edit a file by hand and the next
  turn sees the change; the index is rebuilt from the directory on load, so
  nothing ever needs repairing.
- **Settings panel.** Read, search, create, edit, and delete every entry, filter
  by scope, and toggle capture, retention, and widening — all from the panel.

## Install

From a GitHub checkout:

```bash
dsh plugin --profile "$DSH_PROFILE" add github:Tim-CN/dsh-scoped-memory
```

Or through a `plugin_manager` tool call:

```text
plugin_manager { action: "install_bundle", target: "github:Tim-CN/dsh-scoped-memory" }
```

For a local checkout, point `install_bundle` at the directory.

## Storage

```text
$DSH_HOME/memory/
├── global/                       # follows the user across projects
│   └── <topic>/<id>.md
├── <project>-<hash8>/            # one directory per workspace scope
│   └── <topic>/<id>.md
└── sessions/                     # deterministic capture, dated logs
    ├── global/<YYYY-MM-DD>-<session>.md
    └── <project>-<hash8>/<YYYY-MM-DD>-<session>.md
```

A memory file looks like this:

```markdown
---
title: "Prefer ESM over CommonJS"
topic: preference
createdAt: 2026-12-05T04:00:00.000Z
updatedAt: 2026-12-05T04:00:00.000Z
keywords:
  - esm
  - module
---

This project uses ES modules everywhere; do not add CommonJS files.
```

## Configuration

Every setting is editable from **Settings → Memory → Settings**; a change takes
effect immediately and is written back to the profile, so it survives a restart.
The same fields can be set in the row's `config` in your profile patch.

| Setting | Default | Meaning |
| --- | --- | --- |
| `capture` | `true` | Append finished turns to dated session logs. |
| `retentionDays` | `30` | Delete logs older than this; `0` keeps them forever. |
| `injectIndex` | `true` | List saved memory titles on the first step of a session. |
| `injectIndexLimit` | `12` | How many titles that index lists. |
| `semanticRecall` | `false` | Ask the configured model for alternate search terms on a miss. |
| `semanticTimeoutMs` | `8000` | Deadline for that auxiliary call. |
| `root` | `$DSH_HOME/memory` | Where memories and logs live. |

`injectIndex` and `semanticRecall` are the two options that spend tokens.
The index is the larger of the two in practice, because it stays in the prompt
for the whole session: it is titles only, and capped at 900 bytes regardless of
`injectIndexLimit`, but it is still re-sent on every turn. `semanticRecall` fires
at most once per turn and only when a plain search found nothing.

## Panel

Most memory plugins for DSH are reachable only through a tool call or a slash
command. This one ships a full panel at **Settings → Memory**:

- Search across titles, keywords and bodies, ranked in that order and with the
  matched term highlighted.
- Filter by scope and by age: latest ten (the default), today, this week, this
  month, everything, or a custom date range. The list pages as you scroll, so a
  large store never blocks the panel.
- Create, edit and delete entries, and move one between scopes.

The list is bounded on purpose. Every card highlights its whole body, so
rendering a few thousand at once would freeze the panel; the range picker and
the page size exist to keep that from happening.

## Tools

One tool, four actions:

| Action | Meaning |
| --- | --- |
| `list` | Every entry, optionally filtered by `scope`. |
| `search` | BM25-ranked matches for a free-text `query`. Add `target: "session"` to search captured conversation turns instead of saved facts. |
| `save` | Create, or update an entry by `id`, in one `scope`. |
| `delete` | Remove one entry by `id` and `scope`. |

Scopes are `global` and `workspace`. Ids are unique per scope, so the same id
may exist in both without one shadowing the other.

To move an entry between scopes, pass `id` with the destination `scope` **and**
`fromScope` naming where it lives now:

```json
{ "action": "save", "id": "preference", "scope": "workspace", "fromScope": "global",
  "topic": "preference", "title": "…", "body": "…" }
```

The file is written to the destination first, then the source copy is removed,
so an interrupted move never loses the entry. In the settings panel the same
move is just changing the Scope field while editing.

## Limits

- Recall is lexical, not semantic. An entry whose wording misses your query will
  not be recalled unless `semanticRecall` is on, and even then it depends on the
  model suggesting the right terms.
- Capture records what was said, not what it meant. It is evidence, not summary.
  Search it with `target: "session"`; it is never returned as a saved fact.
- Memories are per user and shared across every session in this profile. They are
  not synchronised between machines.
- Anything in a memory is visible to the model on a turn it matched, so
  credentials do not belong in one.

## Development

```bash
npm test     # node --test, no dependencies
npm run check
```

## License

MIT. See [LICENSE](./LICENSE).
