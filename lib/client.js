/**
 * Memory plugin, browser half: a settings section that lists, creates, edits,
 * and deletes the user's memories.
 *
 * The panel talks to the Host over the plugin's own same-origin routes rather
 * than a Remote namespace: the application Remote set is fixed at build time,
 * so a plugin cannot add one. Every visible string comes from the registered
 * locale dictionaries, and every style comes from the host's theme tokens.
 */
window.__ModuleLoader__.load({
  id: 'dsh-scoped-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const ROUTE = '/api/memory'
    const NS = 'memory'

    const DICT = {
      en: {
        'section.title': 'Memory',
        'empty': 'No memories yet. The agent saves one when you state a lasting preference, or you can add one here.',
        'search.placeholder': 'Search memories',
        'action.new': 'New memory',
        'action.save': 'Save',
        'action.cancel': 'Cancel',
        'action.delete': 'Delete',
        'action.edit': 'Edit',
        'action.refresh': 'Refresh',
        'field.topic': 'Topic',
        'field.title': 'Title',
        'field.scope': 'Scope',
        'field.keywords': 'Keywords',
        'field.keywords.hint': 'Comma separated. Future prompts containing these words recall this entry.',
        'field.body': 'Memory',
        'scope.all': 'All',
        'scope.global': 'Global',
        'scope.workspace': 'Workspace',
        'scope.global.hint': 'Follows you across every project.',
        'scope.workspace.hint': 'This project only.',
        'confirm.delete': 'Delete this memory?',
        'count': 'entries',
        'range.label': 'Show',
        'range.recent10': 'Latest 10',
        'range.today': 'Today',
        'range.week': 'This week',
        'range.month': 'This month',
        'range.all': 'All',
        'range.custom': 'Custom range',
        'range.from': 'From',
        'range.to': 'To',
        'range.none': 'Nothing in this range.',
        'action.more': 'Show more',
        'error.load': 'Could not load memories.',
        'error.save': 'Could not save the memory.',
        'error.delete': 'Could not delete the memory.',
        'root': 'Stored in',
        'editing': 'Editing',
        'settings.title': 'Settings',
        'settings.open': 'Settings',
        'settings.close': 'Done',
        'settings.capture': 'Conversation logs',
        'settings.capture.hint': 'Each turn is appended to a dated log. No model call, no tokens.',
        'settings.autoCapture': 'Pre-filter',
        'settings.autoCapture.hint': 'A pre-filter picks out sentences that might say something lasting about you — a like, a habit, a tool, a place, your work — and the model then decides on every turn whether to remember them. The filter never decides, and an empty pick is not a "no". Never a question, never the task at hand.',
        'settings.strength': 'Pre-filter strength',
        'settings.strength.loose': 'Loose',
        'settings.strength.standard': 'Standard',
        'settings.strength.strict': 'Strict',
        'settings.strength.loose.hint': 'Pre-passes every first-person sentence to the model. Catches the most, and costs the most prompt text.',
        'settings.strength.standard.hint': 'Pre-passes sentences that look like a taste, habit, tool, or identity. The recommended balance.',
        'settings.strength.strict.hint': 'Pre-passes only shapes that name such a fact directly. Cheapest, and most likely to miss an unusual wording.',
        'settings.retention': 'Keep logs for',
        'settings.retention.days': 'days',
        'settings.retention.forever': '0 means keep forever.',
        'settings.injectIndex': 'First-turn injection',
        'settings.injectIndex.hint': 'The model opens each session already knowing what you saved, without calling a tool. Costs tokens on every turn.',
        'settings.injectIndexLimit': 'Entries listed',
        'settings.injectIndexLimit.hint': 'Titles only, and the block is capped well below this in size.',
        'settings.semantic': 'Model-assisted search',
        'settings.semantic.hint': 'When a search returns nothing, the configured model is asked for alternate terms and the search runs again. Each miss consumes extra tokens.',
        'settings.semantic.unavailable': 'No model route is configured, so this would do nothing.',
        'settings.readonly': 'This profile cannot save plugin settings.',
        'settings.loading': 'Loading…',
        'error.settings': 'Could not save the settings.',
      },
      zh: {
        'section.title': '记忆',
        'empty': '还没有记忆。当你说出关于自己的长期信息时，模型会记下一条，也可以在这里手动添加。',
        'search.placeholder': '搜索记忆',
        'action.new': '新建记忆',
        'action.save': '保存',
        'action.cancel': '取消',
        'action.delete': '删除',
        'action.edit': '编辑',
        'action.refresh': '刷新',
        'field.topic': '主题',
        'field.title': '标题',
        'field.scope': '作用域',
        'field.keywords': '关键词',
        'field.keywords.hint': '用逗号分隔。未来提示中提到这些词时会召回这条记忆。',
        'field.body': '记忆内容',
        'scope.all': '全部',
        'scope.global': '全局',
        'scope.workspace': '工作区',
        'scope.global.hint': '跨所有项目生效。',
        'scope.workspace.hint': '仅当前项目。',
        'confirm.delete': '确定删除这条记忆？',
        'count': '条',
        'range.label': '显示',
        'range.recent10': '最近十条',
        'range.today': '今天',
        'range.week': '本周',
        'range.month': '本月',
        'range.all': '全部',
        'range.custom': '自选时间',
        'range.from': '从',
        'range.to': '到',
        'range.none': '这个范围内没有记忆。',
        'action.more': '显示更多',
        'error.load': '记忆加载失败。',
        'error.save': '保存失败。',
        'error.delete': '删除失败。',
        'root': '存储位置',
        'editing': '编辑中',
        'settings.title': '设置',
        'settings.open': '设置',
        'settings.close': '完成',
        'settings.capture': '对话日志',
        'settings.capture.hint': '每轮结束追加到按日期命名的日志。不调用模型，不消耗 token。',
        'settings.autoCapture': '预筛选',
        'settings.autoCapture.hint': '预筛选负责挑出「可能」提到你的句子——喜好、习惯、工具、所在地、职业等；记录与否每轮都由模型自己判断。预筛选只挑不判，一句都没挑中也不代表「不用记」。疑问句和当前任务永远不会被记录。',
        'settings.strength': '预筛选强度',
        'settings.strength.loose': '宽松',
        'settings.strength.standard': '标准',
        'settings.strength.strict': '严格',
        'settings.strength.loose.hint': '所有含「我」的句子都会预筛给模型。抓得最多，占用的提示词也最多。',
        'settings.strength.standard.hint': '只把像喜好、习惯、工具、身份的句子预筛给模型。推荐的平衡档。',
        'settings.strength.strict.hint': '只把直接陈述这类信息的句式预筛给模型。最省，也最容易漏掉不常见的说法。',
        'settings.retention': '日志保留',
        'settings.retention.days': '天',
        'settings.retention.forever': '填 0 表示永久保留。',
        'settings.injectIndex': '首轮注入',
        'settings.injectIndex.hint': '不用调用工具，模型一开口就知道你存过什么。每轮对话会占用 token。',
        'settings.injectIndexLimit': '列出条数',
        'settings.injectIndexLimit.hint': '只列标题，整个块另有体积上限。',
        'settings.semantic': '模型扩展搜索',
        'settings.semantic.hint': '搜索没有命中时，交由已配置的模型生成同义表述并重新搜索。每次未命中都会消耗额外 token。',
        'settings.semantic.unavailable': '当前没有配置模型路由，开启后不会生效。',
        'settings.readonly': '当前 profile 无法保存插件设置。',
        'settings.loading': '加载中…',
        'error.settings': '设置保存失败。',
      },
    }

    const langOf = () => {
      const raw = (typeof document !== 'undefined' && document.documentElement.lang) || 'en'
      return raw.toLowerCase().startsWith('zh') ? 'zh' : 'en'
    }

    const t = key => (DICT[langOf()] ?? DICT.en)[key] ?? (DICT.en[key] ?? key)

    // Every colour resolves through a --dsw-alias-* token the theme actually
    // defines; inventing a name silently falls back to the literal and leaves
    // the panel light under the dark theme.
    const CSS = `
.mem-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 720px;
  padding: 4px 0 24px;
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.mem-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mem-search {
  flex: 1 1 220px;
  min-width: 150px;
  box-sizing: border-box;
  height: 36px;
  padding: 0 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-settings-card-fill);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
}
.mem-search::placeholder { color: var(--dsw-alias-label-tertiary); }
.mem-search:focus-visible,
.mem-field:focus-visible,
.mem-textarea:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.mem-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: var(--dsw-radius-md);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  cursor: pointer;
  white-space: nowrap;
}
.mem-btn-primary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.mem-btn-ghost {
  border: 0.5px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-primary);
}
.mem-btn-danger { background: transparent; color: var(--dsw-alias-state-error-primary); }
.mem-btn:disabled { opacity: 0.45; cursor: default; }
@media (hover: hover) {
  .mem-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
  .mem-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid); }
  .mem-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
  .mem-card:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.mem-count {
  /* Right-aligned text with a floor: the count is the last thing in the row, so
     a width that grew with the digits would move everything to its left. */
  min-width: 62px;
  text-align: right;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.mem-range-group {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  /* Pinned to the right edge of the toolbar. The auto margin lives here rather
     than on the count so the picker stays flush right whatever precedes it. */
  margin-left: auto;
}
.mem-range {
  box-sizing: border-box;
  flex: none;
  /* Fixed, not auto: the group is right-aligned, so a width that tracked the
     selected label would drag the whole cluster sideways on every change. */
  width: 104px;
  height: 32px;
  padding: 0 4px 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.mem-range:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.mem-range-dates {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.mem-date {
  box-sizing: border-box;
  height: 32px;
  padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  color-scheme: inherit;
}
.mem-date:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.mem-more {
  align-self: center;
  margin: 4px 0 0;
}
.mem-segmented {
  display: inline-flex;
  flex: none;
  padding: 2px;
  gap: 2px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.mem-segment {
  box-sizing: border-box;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.mem-segment[data-active='true'] {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
@media (hover: hover) {
  .mem-segment:hover:not([data-active='true']) { background: var(--dsw-alias-interactive-bg-hover-solid); }
}
.mem-hint {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.mem-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.42);
}
.mem-modal {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: min(460px, 100%);
  max-height: calc(100vh - 48px);
  overflow: auto;
  box-sizing: border-box;
  padding: 18px 20px 20px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.36);
}
.mem-settings-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.mem-settings-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mem-settings-title {
  flex: 1;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.mem-setting {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.mem-setting-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mem-setting-name {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.mem-setting-hint {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.mem-strength {
  align-self: flex-start;
  margin: 2px 0;
}
.mem-switch {
  flex: none;
  box-sizing: border-box;
  width: 36px;
  height: 20px;
  margin-top: 2px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  cursor: pointer;
  transition: background 120ms ease;
}
.mem-switch[data-on='true'] { background: var(--dsw-alias-button-primary-fill); }
.mem-switch:disabled { opacity: 0.45; cursor: default; }
.mem-switch-knob {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms ease;
}
.mem-switch[data-on='true'] .mem-switch-knob { transform: translateX(16px); }
.mem-days {
  box-sizing: border-box;
  width: 72px;
  height: 28px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-settings-card-fill);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.mem-error {
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
}
.mem-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.mem-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
}
.mem-card-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.mem-name {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.mem-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.mem-actions .mem-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm);
  font-size: 12px;
  line-height: 18px;
}
.mem-tag {
  flex: none;
  padding: 1px 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-xs);
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.mem-tag[data-scope='workspace'] {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.mem-keywords {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.mem-keyword {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
}
.mem-body {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* The matched term inside a result: a highlighter stroke.
   One colour cannot serve both themes. Two earlier attempts tried to: an opaque
   theme token resolved amber-100 on the light card but amber-900 on the dark one,
   darker than the card itself; and forcing one fixed light patch kept the light
   theme right while turning the dark one into a pale slab that fights the
   surrounding text. A highlighter reads as pale ink on dark, dark ink on pale,
   so the two themes need opposite values, which is what the pair below does.
   The dark half keys off body[data-ds-dark-theme], the attribute the shell and
   the theme plugin both toggle, so it tracks the real palette rather than a
   media query that ignores an in-app override. */
.mem-mark {
  padding: 0 1px;
  border-radius: 2px;
  background: #fef08a;
  color: #1e293b;
  box-shadow: inset 0 -1px 0 rgb(234, 179, 8);
}
body[data-ds-dark-theme] .mem-mark {
  background: #b45309;
  color: #fef9c3;
  box-shadow: inset 0 -1px 0 rgb(217, 119, 6);
}
.mem-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-layer-2);
}
.mem-editor-title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.mem-field-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mem-row-two {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 10px;
}
@media (max-width: 520px) {
  .mem-row-two { grid-template-columns: minmax(0, 1fr); }
}
.mem-label {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.mem-field,
.mem-textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 7px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-settings-card-fill);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.mem-field::placeholder,
.mem-textarea::placeholder { color: var(--dsw-alias-label-tertiary); }
.mem-textarea { min-height: 84px; line-height: 20px; resize: vertical; }
.mem-editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mem-empty {
  padding: 24px 16px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-xl);
  text-align: center;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.mem-foot {
  font-size: 11px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
`

    /**
     * Panel state that must survive a remount.
     *
     * The shell disposes and reinstalls a registration when its owning
     * declaration briefly collapses, which unmounts the section and would drop
     * any `useState` held here. Keeping the dialog flag outside the component
     * means the first click still opens it after such a cycle.
     */
    const panelState = { settingsOpen: false, settings: null }

    /** Inject the panel stylesheet once for the lifetime of the page. */
    function useStyles() {
      useEffect(() => {
        const id = 'memory-plugin-styles'
        const existing = document.getElementById(id)
        if (existing !== null) {
          // Reuse the node: a remount must not remove and re-add it, which is
          // what made the panel visibly flash.
          existing.textContent = CSS
          return undefined
        }
        const element = document.createElement('style')
        element.id = id
        element.textContent = CSS
        document.head.appendChild(element)
        // Deliberately not removed on unmount: the shell remounts this section
        // on a registration cycle, and tearing the sheet down mid-cycle is
        // what produced the flash.
        return undefined
      }, [])
    }

    /** One panel: a read list, a search field, and a small editor. */
    function MemorySection() {
      useStyles()
      const [state, setState] = useState({ records: [], root: '', loading: true, error: '' })
      const [query, setQuery] = useState('')
      const [scopeFilter, setScopeFilter] = useState('all')
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      // The range picker exists because an unbounded list is not just long, it
      // is slow: every card highlights its whole body, so a few thousand entries
      // freeze the panel on open. Ten is enough to see what was just recorded
      // and small enough to paint in one frame.
      const [range, setRange] = useState('recent10')
      const [rangeFrom, setRangeFrom] = useState('')
      const [rangeTo, setRangeTo] = useState('')
      const [visible, setVisible] = useState(10)
      const [settings, setSettings] = useState(panelState.settings)
      const [settingsOpen, setSettingsOpen] = useState(panelState.settingsOpen)
      const [settingsBusy, setSettingsBusy] = useState(false)
      const [settingsError, setSettingsError] = useState('')

      // Mirror the dialog flag outward so a remount restores it.
      useEffect(() => { panelState.settingsOpen = settingsOpen }, [settingsOpen])
      useEffect(() => { panelState.settings = settings }, [settings])

      const load = useCallback(async () => {
        setState(current => ({ ...current, loading: true, error: '' }))
        try {
          const response = await fetch(ROUTE, { credentials: 'same-origin', cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const data = await response.json()
          setState({ records: data.records ?? [], root: data.root ?? '', loading: false, error: '' })
        } catch {
          setState(current => ({ ...current, loading: false, error: t('error.load') }))
        }
      }, [])

      const loadSettings = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/settings`, { credentials: 'same-origin', cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          setSettings(await response.json())
        } catch {
          setSettingsError(t('error.settings'))
        }
      }, [])

      /**
       * Open the settings dialog immediately, loading only if needed.
       *
       * Opening must not wait on the first fetch: the button used to be
       * disabled until that fetch resolved, so an early click did nothing and
       * the panel felt like it needed two presses.
       */
      /**
       * Open the settings dialog immediately.
       *
       * The flag lives in `panelState` as well as this component: the shell can
       * remount the section between a click and its effect, and a local flag
       * would come back as `false`, making the button appear to need a second
       * press.
       */
      const openSettings = useCallback(() => {
        panelState.settingsOpen = true
        setSettingsOpen(true)
        setSettingsError('')
        if (settings === null) void loadSettings()
      }, [settings, loadSettings])

      const closeSettings = useCallback(() => {
        panelState.settingsOpen = false
        setSettingsOpen(false)
      }, [])

      // Escape closes the dialog, matching every other modal in the app.
      useEffect(() => {
        if (!settingsOpen) return undefined
        const onKey = event => { if (event.key === 'Escape') closeSettings() }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [settingsOpen, closeSettings])

      // A remount would otherwise leave a half-restored panel: reopen from the
      // shared flag when this instance comes back.
      useEffect(() => {
        if (panelState.settingsOpen && !settingsOpen) setSettingsOpen(true)
      }, [settingsOpen])

      useEffect(() => { void load() }, [load])
      useEffect(() => { void loadSettings() }, [loadSettings])

      /** Persist one changed setting; the host writes it into the profile. */
      const saveSettings = useCallback(async patch => {
        setSettingsBusy(true)
        setSettingsError('')
        try {
          const response = await fetch(`${ROUTE}/settings`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(data.message || t('error.settings'))
          setSettings(data)
        } catch (error) {
          setSettingsError(error?.message || t('error.settings'))
        } finally {
          setSettingsBusy(false)
        }
      }, [])

      /**
       * Split text into plain and highlighted runs for one search term.
       *
       * The result is a list of React children rather than HTML: memory bodies
       * are user text, and building markup from them would be an injection
       * point. A case-insensitive match keeps its original characters.
       */
      const highlight = useCallback((text, needle) => {
        if (needle === '' || text === undefined || text === null) return [String(text ?? '')]
        const source = String(text)
        const lower = source.toLowerCase()
        const children = []
        let from = 0
        for (;;) {
          const at = lower.indexOf(needle, from)
          if (at === -1) break
          if (at > from) children.push(source.slice(from, at))
          children.push(h('mark', { key: `h${at}`, className: 'mem-mark' }, source.slice(at, at + needle.length)))
          from = at + needle.length
        }
        if (from < source.length) children.push(source.slice(from))
        return children.length === 0 ? [source] : children
      }, [])

      /*
       * The range is applied before search, so the picker bounds what a search
       * has to scan as well as what the list has to paint. `updatedAt` decides
       * membership rather than `createdAt`: an entry edited today belongs in
       * "today" even if it was first written months ago.
       *
       * Boundaries are local-time day starts. `recent10` deliberately ignores
       * them: it keeps the newest ten in whatever order the ranker produced.
       */
      const rangeMatch = useCallback(record => {
        const stamp = String(record.updatedAt ?? '')
        if (range === 'all' || range === 'recent10') return true
        if (stamp === '') return false
        const when = new Date(stamp)
        if (Number.isNaN(when.getTime())) return false
        const dayStart = value => {
          const copy = new Date(value)
          copy.setHours(0, 0, 0, 0)
          return copy.getTime()
        }
        if (range === 'custom') {
          if (rangeFrom !== '' && when.getTime() < dayStart(rangeFrom)) return false
          // `rangeTo` names a whole day, so the comparison runs to its last ms.
          if (rangeTo !== '') {
            const end = new Date(rangeTo)
            end.setHours(23, 59, 59, 999)
            if (when.getTime() > end.getTime()) return false
          }
          return true
        }
        const now = new Date()
        if (range === 'today') return when.getTime() >= dayStart(now)
        if (range === 'week') {
          // Weeks start on Monday here; the panel is a local tool, not a spec.
          const start = new Date(now)
          start.setHours(0, 0, 0, 0)
          const weekday = (start.getDay() + 6) % 7
          start.setDate(start.getDate() - weekday)
          return when.getTime() >= start.getTime()
        }
        if (range === 'month') {
          const start = new Date(now.getFullYear(), now.getMonth(), 1)
          return when.getTime() >= start.getTime()
        }
        return true
      }, [range, rangeFrom, rangeTo])

      const records = useMemo(() => {
        const scoped = (scopeFilter === 'all'
          ? state.records
          : state.records.filter(record => (record.scope ?? 'global') === scopeFilter))
          .filter(rangeMatch)
        const needle = query.trim().toLowerCase()
        if (needle === '') {
          // Newest first, so "latest ten" is truly the latest ten rather than
          // whatever order the directory walk happened to produce.
          return [...scoped].sort((a, b) => String(b.updatedAt ?? '')
            .localeCompare(String(a.updatedAt ?? '')))
        }

        /*
         * Ranking runs title, then keywords, then body, and only then recency.
         * A title is the author's own statement of what the entry is about, so
         * it outranks a keyword that merely mentions the word; the body is the
         * weakest signal because any long entry could contain it in passing.
         */
        const scored = []
        for (const record of scoped) {
          const title = String(record.title ?? '').toLowerCase()
          const keywords = (record.keywords ?? []).join(' ').toLowerCase()
          const body = String(record.body ?? '').toLowerCase()
          let score = 0
          if (title.includes(needle)) score += 100
          if (keywords.includes(needle)) score += 10
          if (body.includes(needle)) score += 1
          if (score > 0) scored.push({ record, score })
        }
        scored.sort((a, b) => b.score - a.score
          || (b.record.updatedAt ?? '').localeCompare(a.record.updatedAt ?? ''))
        return scored.map(row => row.record)
      }, [state.records, query, scopeFilter, rangeMatch])

      /*
       * The list paints at most `visible` cards. `recent10` is already bounded,
       * but the wider ranges and an empty search need a page size or they
       * reintroduce the freeze the picker exists to prevent.
       */
      const shown = useMemo(
        () => (records.length <= visible ? records : records.slice(0, visible)),
        [records, visible],
      )

      /** The trimmed term in the form the highlighter matches against. */
      const needle = query.trim().toLowerCase()

      const save = useCallback(async () => {
        if (draft === null) return
        setBusy(true)
        try {
          const response = await fetch(`${ROUTE}/save`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              id: draft.id,
              scope: draft.scope,
              fromScope: draft.fromScope,
              topic: draft.topic || 'general',
              title: draft.title,
              keywords: draft.keywords
                .split(',')
                .map(value => value.trim())
                .filter(value => value.length > 0),
              body: draft.body,
            }),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(data.message || t('error.save'))
          setDraft(null)
          await load()
        } catch (error) {
          setState(current => ({ ...current, error: error?.message || t('error.save') }))
        } finally {
          setBusy(false)
        }
      }, [draft, load])

      const remove = useCallback(async (id, scope) => {
        if (!window.confirm(t('confirm.delete'))) return
        setBusy(true)
        try {
          const response = await fetch(`${ROUTE}/delete`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, scope }),
          })
          if (!response.ok) throw new Error(t('error.delete'))
          await load()
        } catch (error) {
          setState(current => ({ ...current, error: error?.message || t('error.delete') }))
        } finally {
          setBusy(false)
        }
      }, [load])

      const startNew = useCallback(() => {
        setDraft({
          id: undefined,
          scope: scopeFilter === 'workspace' ? 'workspace' : 'global',
          fromScope: undefined,
          topic: 'general',
          title: '',
          keywords: '',
          body: '',
        })
      }, [scopeFilter])

      const startEdit = useCallback(record => {
        setDraft({
          id: record.id,
          scope: record.scope ?? 'global',
          // Where the entry lives now. The save sends this separately so a
          // scope change reads as a move instead of a missing record.
          fromScope: record.scope ?? 'global',
          topic: record.topic,
          title: record.title,
          keywords: (record.keywords ?? []).join(', '),
          body: record.body,
        })
      }, [])

      const editor = draft === null ? null : h('div', { className: 'mem-editor' },
        h('div', { className: 'mem-editor-title' },
          draft.id === undefined ? t('action.new') : `${t('editing')}: ${draft.id}`),
        h('div', { className: 'mem-row-two' },
          h('div', { className: 'mem-field-group' },
            h('label', { className: 'mem-label' }, t('field.scope')),
            h('select', {
              className: 'mem-field',
              value: draft.scope,
              onChange: event => setDraft({ ...draft, scope: event.target.value }),
            },
            h('option', { value: 'global' }, t('scope.global')),
            h('option', { value: 'workspace' }, t('scope.workspace'))),
            h('span', { className: 'mem-hint' },
              draft.scope === 'workspace' ? t('scope.workspace.hint') : t('scope.global.hint')),
          ),
          h('div', { className: 'mem-field-group' },
            h('label', { className: 'mem-label' }, t('field.topic')),
            h('input', {
              className: 'mem-field',
              value: draft.topic,
              onChange: event => setDraft({ ...draft, topic: event.target.value }),
            }),
          ),
        ),
        h('div', { className: 'mem-field-group' },
          h('label', { className: 'mem-label' }, t('field.title')),
          h('input', {
            className: 'mem-field',
            value: draft.title,
            onChange: event => setDraft({ ...draft, title: event.target.value }),
          }),
        ),
        h('div', { className: 'mem-field-group' },
          h('label', { className: 'mem-label' }, t('field.keywords')),
          h('input', {
            className: 'mem-field',
            value: draft.keywords,
            placeholder: t('field.keywords.hint'),
            onChange: event => setDraft({ ...draft, keywords: event.target.value }),
          }),
        ),
        h('div', { className: 'mem-field-group' },
          h('label', { className: 'mem-label' }, t('field.body')),
          h('textarea', {
            className: 'mem-textarea',
            value: draft.body,
            onChange: event => setDraft({ ...draft, body: event.target.value }),
          }),
        ),
        h('div', { className: 'mem-editor-actions' },
          h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-primary',
            disabled: busy || draft.title.trim() === '' || draft.body.trim() === '',
            onClick: () => { void save() },
          }, t('action.save')),
          h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-ghost',
            disabled: busy,
            onClick: () => setDraft(null),
          }, t('action.cancel')),
        ),
      )

      const cards = shown.map(record => h('li', {
        key: `${record.scope ?? 'global'}:${record.id}`,
        className: 'mem-card',
      },
        h('div', { className: 'mem-card-head' },
          h('span', { className: 'mem-name' }, highlight(record.title, needle)),
          h('span', {
            className: 'mem-tag',
            'data-scope': record.scope ?? 'global',
          }, t(`scope.${record.scope ?? 'global'}`)),
          h('span', { className: 'mem-tag' }, highlight(record.topic, needle)),
          h('div', { className: 'mem-actions' },
            h('button', {
              type: 'button',
              className: 'mem-btn mem-btn-ghost',
              onClick: () => startEdit(record),
            }, t('action.edit')),
            h('button', {
              type: 'button',
              className: 'mem-btn mem-btn-danger',
              disabled: busy,
              onClick: () => { void remove(record.id, record.scope) },
            }, t('action.delete')),
          ),
        ),
        (record.keywords ?? []).length > 0
          ? h('div', { className: 'mem-keywords' },
            record.keywords.map((keyword, index) => h('span', {
              key: `${keyword}-${index}`,
              className: 'mem-keyword',
            }, highlight(keyword, needle))))
          : null,
        h('div', { className: 'mem-body' }, highlight(record.body, needle)),
      ))

      /*
       * Three different nothings, and the copy has to say which one it is: still
       * loading, no entries at all, or entries that the current range excludes.
       * Telling a user with two hundred memories that there are none would be
       * the sort of lie that makes them distrust the picker.
       */
      const filteredOut = state.records.length > 0
      const empty = state.loading && state.records.length === 0
        ? h('div', { className: 'mem-empty' }, '…')
        : h('div', { className: 'mem-empty' }, filteredOut ? t('range.none') : t('empty'))

      /**
       * The settings dialog.
       *
       * The Harness does not expose `useModalLayer` to plugins, so this draws
       * its own overlay: a fixed backdrop, a panel that stops propagation, and
       * Escape handled above. It renders while the first fetch is still in
       * flight, showing a placeholder rather than refusing to open.
       */
      const settingsDialog = !settingsOpen ? null : h('div', {
        className: 'mem-overlay',
        role: 'presentation',
        onMouseDown: event => { if (event.target === event.currentTarget) closeSettings() },
      },
        h('div', {
          className: 'mem-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('settings.title'),
        },
          h('div', { className: 'mem-settings-head' },
            h('span', { className: 'mem-settings-title' }, t('settings.title')),
            h('button', {
              type: 'button',
              className: 'mem-btn mem-btn-ghost',
              onClick: closeSettings,
            }, t('settings.close')),
          ),
          settings === null
            ? h('div', { className: 'mem-setting-hint' },
              settingsError !== '' ? settingsError : t('settings.loading'))
            : h('div', { className: 'mem-settings-body' },
              settings.editable !== true
                ? h('div', { className: 'mem-setting-hint' }, t('settings.readonly'))
                : null,
              h('div', { className: 'mem-setting' },
                h('button', {
                  type: 'button',
                  className: 'mem-switch',
                  'data-on': settings.capture ? 'true' : 'false',
                  role: 'switch',
                  'aria-checked': settings.capture ? 'true' : 'false',
                  'aria-label': t('settings.capture'),
                  disabled: settingsBusy || settings.editable !== true,
                  onClick: () => { void saveSettings({ capture: !settings.capture }) },
                }, h('span', { className: 'mem-switch-knob' })),
                h('div', { className: 'mem-setting-text' },
                  h('span', { className: 'mem-setting-name' }, t('settings.capture')),
                  h('span', { className: 'mem-setting-hint' }, t('settings.capture.hint')),
                ),
              ),
              settings.capture
                ? h('div', { className: 'mem-setting' },
                  h('input', {
                    className: 'mem-days',
                    type: 'number',
                    min: 0,
                    value: settings.retentionDays,
                    disabled: settingsBusy || settings.editable !== true,
                    onChange: event => {
                      const days = Number(event.target.value)
                      if (!Number.isFinite(days) || days < 0) return
                      void saveSettings({ retentionDays: Math.floor(days) })
                    },
                  }),
                  h('div', { className: 'mem-setting-text' },
                    h('span', { className: 'mem-setting-name' },
                      `${t('settings.retention')} ${settings.retentionDays} ${t('settings.retention.days')}`),
                    h('span', { className: 'mem-setting-hint' }, t('settings.retention.forever')),
                  ),
                )
                : null,
              // The one setting that writes without the model asking, so the
              // hint says outright what gets stored and what never does.
              h('div', { className: 'mem-setting' },
                h('button', {
                  type: 'button',
                  className: 'mem-switch',
                  'data-on': settings.autoCapture ? 'true' : 'false',
                  role: 'switch',
                  'aria-checked': settings.autoCapture ? 'true' : 'false',
                  'aria-label': t('settings.autoCapture'),
                  disabled: settingsBusy || settings.editable !== true,
                  onClick: () => { void saveSettings({ autoCapture: !settings.autoCapture }) },
                }, h('span', { className: 'mem-switch-knob' })),
                h('div', { className: 'mem-setting-text' },
                  h('span', { className: 'mem-setting-name' }, t('settings.autoCapture')),
                  h('span', { className: 'mem-setting-hint' }, t('settings.autoCapture.hint')),
                ),
              ),
              // Filter strength only changes how much of the turn the model is
              // pointed at; the model still judges every turn at every setting.
              settings.autoCapture
                ? h('div', { className: 'mem-setting' },
                  h('div', { className: 'mem-setting-text' },
                    h('span', { className: 'mem-setting-name' }, t('settings.strength')),
                    h('div', { className: 'mem-segmented mem-strength', role: 'radiogroup' },
                      ['loose', 'standard', 'strict'].map(level => h('button', {
                        key: level,
                        type: 'button',
                        className: 'mem-segment',
                        role: 'radio',
                        'aria-checked': settings.captureStrength === level ? 'true' : 'false',
                        'data-active': settings.captureStrength === level ? 'true' : undefined,
                        disabled: settingsBusy || settings.editable !== true,
                        onClick: () => { void saveSettings({ captureStrength: level }) },
                      }, t(`settings.strength.${level}`)))),
                    h('span', { className: 'mem-setting-hint' }, t(`settings.strength.${settings.captureStrength}.hint`)),
                  ),
                )
                : null,
              // The opening index: on by default, and the hint says plainly what
              // it costs, because it rides along on every turn of a session.
              h('div', { className: 'mem-setting' },
                h('button', {
                  type: 'button',
                  className: 'mem-switch',
                  'data-on': settings.injectIndex ? 'true' : 'false',
                  role: 'switch',
                  'aria-checked': settings.injectIndex ? 'true' : 'false',
                  'aria-label': t('settings.injectIndex'),
                  disabled: settingsBusy || settings.editable !== true,
                  onClick: () => { void saveSettings({ injectIndex: !settings.injectIndex }) },
                }, h('span', { className: 'mem-switch-knob' })),
                h('div', { className: 'mem-setting-text' },
                  h('span', { className: 'mem-setting-name' }, t('settings.injectIndex')),
                  h('span', { className: 'mem-setting-hint' }, t('settings.injectIndex.hint')),
                ),
              ),
              settings.injectIndex
                ? h('div', { className: 'mem-setting' },
                  h('input', {
                    className: 'mem-days',
                    type: 'number',
                    min: 1,
                    max: 50,
                    value: settings.injectIndexLimit,
                    disabled: settingsBusy || settings.editable !== true,
                    onChange: event => {
                      const count = Number(event.target.value)
                      if (!Number.isFinite(count) || count < 1) return
                      void saveSettings({ injectIndexLimit: Math.floor(count) })
                    },
                  }),
                  h('div', { className: 'mem-setting-text' },
                    h('span', { className: 'mem-setting-name' }, t('settings.injectIndexLimit')),
                    h('span', { className: 'mem-setting-hint' }, t('settings.injectIndexLimit.hint')),
                  ),
                )
                : null,
              h('div', { className: 'mem-setting' },
                h('button', {
                  type: 'button',
                  className: 'mem-switch',
                  'data-on': settings.semanticRecall ? 'true' : 'false',
                  role: 'switch',
                  'aria-checked': settings.semanticRecall ? 'true' : 'false',
                  'aria-label': t('settings.semantic'),
                  disabled: settingsBusy || settings.editable !== true || settings.semanticAvailable !== true,
                  onClick: () => { void saveSettings({ semanticRecall: !settings.semanticRecall }) },
                }, h('span', { className: 'mem-switch-knob' })),
                h('div', { className: 'mem-setting-text' },
                  h('span', { className: 'mem-setting-name' }, t('settings.semantic')),
                  h('span', { className: 'mem-setting-hint' },
                    settings.semanticAvailable === true
                      ? t('settings.semantic.hint')
                      : t('settings.semantic.unavailable')),
                ),
              ),
              settingsError !== '' ? h('div', { className: 'mem-error' }, settingsError) : null,
            ),
        ),
      )

      return h('div', { className: 'mem-root' },
        h('div', { className: 'mem-bar' },
          h('input', {
            className: 'mem-search',
            type: 'search',
            value: query,
            placeholder: t('search.placeholder'),
            onChange: event => setQuery(event.target.value),
          }),
          h('div', { className: 'mem-segmented', role: 'group' },
            ['all', 'global', 'workspace'].map(scope => h('button', {
              key: scope,
              type: 'button',
              className: 'mem-segment',
              'data-active': scopeFilter === scope ? 'true' : undefined,
              onClick: () => setScopeFilter(scope),
            }, t(`scope.${scope}`)))),
          h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-ghost',
            onClick: openSettings,
          }, t('settings.open')),
          h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-primary',
            onClick: startNew,
          }, t('action.new')),
          h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-ghost',
            disabled: busy || state.loading,
            onClick: () => { void load() },
          }, t('action.refresh')),
          // The picker shares the row with the buttons and sits at the far
          // right, against the count, so the row reads search, scope, actions,
          // then the view. A native select supplies its own popup, keyboard
          // handling, and screen-reader semantics, none of which a hand-rolled
          // menu gets for free inside the plugin sandbox.
          //
          // Order matters: the group is right-aligned, so whatever it holds last
          // stays put and the group grows leftward. The date inputs therefore
          // come before the select. With them after it, switching to a custom
          // range widened the group on the left and shoved the select sideways.
          h('div', { className: 'mem-range-group' },
            range === 'custom'
              ? h('div', { className: 'mem-range-dates' },
                h('span', null, t('range.from')),
                h('input', {
                  className: 'mem-date',
                  type: 'date',
                  value: rangeFrom,
                  'aria-label': t('range.from'),
                  onChange: event => { setRangeFrom(event.target.value); setVisible(10) },
                }),
                h('span', null, t('range.to')),
                h('input', {
                  className: 'mem-date',
                  type: 'date',
                  value: rangeTo,
                  'aria-label': t('range.to'),
                  onChange: event => { setRangeTo(event.target.value); setVisible(10) },
                }),
              )
              : null,
            h('select', {
              className: 'mem-range',
              'aria-label': t('range.label'),
              value: range,
              onChange: event => {
                setRange(event.target.value)
                // A new range is a new list, so the page size starts over.
                setVisible(10)
              },
            }, ['recent10', 'today', 'week', 'month', 'all', 'custom']
              .map(key => h('option', { key, value: key }, t(`range.${key}`)))),
            h('span', { className: 'mem-count' },
              shown.length < records.length
                ? `${String(shown.length)} / ${String(records.length)} ${t('count')}`
                : `${String(records.length)} ${t('count')}`),
          ),
        ),
        settingsDialog,
        state.error !== '' ? h('div', { className: 'mem-error' }, state.error) : null,
        editor,
        records.length === 0
          ? empty
          : h('ul', { className: 'mem-list' }, cards),
        records.length > shown.length
          ? h('button', {
            type: 'button',
            className: 'mem-btn mem-btn-ghost mem-more',
            onClick: () => setVisible(current => current + 10),
          }, t('action.more'))
          : null,
        state.root !== ''
          ? h('div', { className: 'mem-foot' }, `${t('root')}: ${state.root}`)
          : null,
      )
    }

    /** The plugin's own mark (icon.svg), drawn inline so it inherits the nav colour. */
    function MemoryIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 36 36',
        width: size,
        height: size,
        fill: 'none',
        'aria-hidden': true,
        style: { display: 'block' },
      },
      h('rect', {
        x: 7, y: 5, width: 22, height: 26, rx: 4,
        stroke: 'currentColor', strokeWidth: 2.4,
      }),
      h('path', {
        d: 'M12 12h12M12 18h12M12 24h7',
        stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round',
      }),
      h('circle', { cx: 26, cy: 26, r: 4.5, fill: 'currentColor' }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // Register the dictionary under this plugin's namespace so the host's
        // locale service owns language selection instead of the panel guessing.
        ctx.effect(() => ctx.locale.register(NS, DICT), 'memory: dictionaries')
        // The shell bumps its ledger whenever a registration's options change,
        // so the label must be a stable value rather than a fresh closure on
        // every call. It is resolved once here; a locale change reloads the
        // client bundle anyway.
        const sectionTitle = t('section.title')
        ctx.effect(
          () => ctx.slots.inject('settings.section', () => ctx.slots.register(
            {
              name: 'settings.section',
              id: 'memory',
              order: 26,
              locale: NS,
              label: sectionTitle,
            },
            MemorySection,
          )),
          'memory: settings section',
        )
        // Nav icons are addressed by the section id, so this replaces the
        // shell's generic gear with the plugin's own mark in the same row.
        ctx.effect(
          () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: 'memory',
              order: 26,
              locale: NS,
              label: sectionTitle,
            },
            ({ size }) => h(MemoryIcon, { size }),
          )),
          'memory: settings section icon',
        )
      },
    }
  },
})
