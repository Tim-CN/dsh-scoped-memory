# Memory

Cross-session memory for one person.

## How recall works

Your own words for the incoming turn are ranked against every stored entry with
BM25. Latin words become whole tokens; Chinese text is indexed as unigrams plus
bigrams, so a query matches without a segmenter. Only matched entries are added
to that turn, as titles with a short preview. An unrelated turn adds nothing, so
the feature is close to free when nothing is relevant.

## Scopes

`global` memories follow you across every project. `workspace` memories belong
to one project, identified by its git `origin` (or its directory when there is
no remote), so clones and worktrees of one repository share them. Ids are unique
per scope.

## Session capture

Each finished turn is appended to a dated Markdown log under
`$DSH_HOME/memory/sessions/`. Capture is deterministic: no model call, no
tokens. Logs older than the retention window are removed on load. Set
`capture: false` to disable it or `retentionDays: 0` to keep logs forever.

Captured turns are indexed separately from saved memories and are searchable
with `target: "session"`. They never appear as a saved fact: a transcript is
evidence of what was said, not something the user wrote down as lasting.

## Optional widening

`semanticRecall: true` lets recall ask the model you already configured for
alternate search terms when a plain search finds nothing. It costs one small
call, runs at most once per turn, and degrades quietly: a missing route, a
refusal, an unparsable answer or a timeout all leave the original query in
place. It is off by default.

## Managing entries

Settings → **Memory** lists every entry, filters by scope, searches across
titles, topics, keywords and bodies, and lets you create, edit, or delete one.
Creating an entry by hand is identical to the agent saving one.

Its **Settings** button opens capture, log retention, and widening, plus the
timeout for the widening call. Changes apply immediately and are written back to
the profile.

## Where entries live

`$DSH_HOME/memory/{global,<project>-<hash8>}/<topic>/<id>.md`. Each file carries
`title`, `keywords`, `createdAt` and `updatedAt` in its frontmatter and the
memory itself as the body. The files are authoritative; the search index is
rebuilt from them at startup.

## Limitations

- Matching is lexical, not semantic. An entry whose keywords miss your wording
  will not be recalled, even with widening enabled.
- Capture records what was said, not what it meant.
- Entries are shared by every session in this profile and are not synchronized
  across machines.
- A matched memory is visible to the model, so credentials do not belong in one.
