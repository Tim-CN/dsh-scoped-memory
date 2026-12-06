/**
 * Plugin configuration.
 *
 * The Loader validates a row's `config` through `Config['~standard'].validate`
 * and recognises a Schemastery schema by `Config['~standard'].vendor`, so the
 * object below implements that protocol directly. Importing
 * `@deepseek-ai/schemastery` would be the canonical route, but a plugin linked
 * into a profile cannot resolve a peer dependency from the Harness's own
 * node_modules, and a package that fails to import never activates. Declaring
 * the protocol by hand keeps this package dependency-free.
 *
 * Every field is marked volatile: a Settings write updates the value in place
 * instead of restarting the plugin, so a live session is never interrupted.
 */

/** One setting: its default and how to coerce an incoming value. */
const FIELDS = {
  /** Memory root. Empty means `$DSH_HOME/memory`. */
  root: { default: '', kind: 'string' },
  /** Append finished turns to session logs. */
  capture: { default: true, kind: 'boolean' },
  /** Save a preference the user states in passing, without asking. */
  autoCapture: { default: true, kind: 'boolean' },
  /**
   * How wide the hint filter casts its net before the model judges.
   *
   * `loose` admits more sentences (more context for the model, more prompt
   * text); `strict` admits fewer (cheaper, and more likely to miss a preference
   * phrased in unanticipated words). It never decides what is stored, and no
   * setting can stop the model from being asked — see `capturePreferences`.
   */
  captureStrength: { default: 'standard', kind: 'choice', choices: ['loose', 'standard', 'strict'] },
  /** Deadline for the call that writes that memory, in milliseconds. */
  extractTimeoutMs: { default: 15000, kind: 'milliseconds' },
  /** Delete session logs older than this many days; 0 keeps them forever. */
  retentionDays: { default: 30, kind: 'count' },
  /** Ask the configured model for alternate search terms when a plain search misses. */
  semanticRecall: { default: false, kind: 'boolean' },
  /** Deadline for that auxiliary call, in milliseconds. */
  semanticTimeoutMs: { default: 8000, kind: 'milliseconds' },
  /**
   * Show a compact memory index on the first step of a session.
   *
   * On by default: a stored memory the model never hears about is worth
   * nothing, and the first step is the only moment where it costs nothing to
   * be wrong. It is a setting rather than a constant because the index is
   * re-sent on every turn of a long conversation and that is a real token cost.
   */
  injectIndex: { default: true, kind: 'boolean' },
  /** How many entries the injected index lists. */
  injectIndexLimit: { default: 12, kind: 'count' },
}

/** Resolve one value, falling back to the default rather than throwing. */
function coerce(spec, value) {
  if (value === undefined || value === null) return spec.default
  switch (spec.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? value : spec.default
    case 'choice':
      return spec.choices.includes(value) ? value : spec.default
    case 'count': {
      const number = Number(value)
      if (!Number.isFinite(number) || number < 0) return spec.default
      return Math.floor(number)
    }
    case 'milliseconds': {
      const number = Number(value)
      if (!Number.isFinite(number) || number < 500) return spec.default
      return Math.floor(number)
    }
    default:
      return typeof value === 'string' ? value : spec.default
  }
}

/** Every setting at its default, which is what an empty row resolves to. */
function defaults() {
  const value = {}
  for (const [key, spec] of Object.entries(FIELDS)) value[key] = spec.default
  return value
}

export const Config = {
  /** Standard Schema protocol; the Loader reads `vendor` to identify the schema. */
  '~standard': {
    version: 1,
    vendor: 'schemastery',
    validate(value) {
      const input = value === undefined || value === null ? {} : value
      if (typeof input !== 'object' || Array.isArray(input)) {
        return { issues: [{ message: 'config must be an object' }] }
      }
      const result = defaults()
      for (const [key, spec] of Object.entries(FIELDS)) {
        result[key] = coerce(spec, input[key])
      }
      return { value: result }
    },
  },
  /** Unknown keys are dropped, so a typo cannot silently become a setting. */
  meta: { default: defaults() },
}

/**
 * Read one setting.
 *
 * A volatile field arrives as a live reference read through `.get()`, so a
 * Settings write is observed without re-running `apply`. A plain value is
 * accepted too, which keeps direct calls and tests simple.
 */
export function readSetting(config, key) {
  const field = config?.[key]
  if (field === undefined || field === null) return undefined
  if (typeof field === 'object' && typeof field.get === 'function') return field.get()
  return field
}

/** Coerce `retentionDays` to a non-negative integer, defaulting on garbage. */
export function readRetentionDays(config) {
  const value = Number(readSetting(config, 'retentionDays') ?? 30)
  if (!Number.isFinite(value) || value < 0) return 30
  return Math.floor(value)
}

/** Coerce `semanticTimeoutMs` to at least half a second. */
export function readSemanticTimeout(config) {
  const value = Number(readSetting(config, 'semanticTimeoutMs') ?? 8000)
  if (!Number.isFinite(value) || value < 500) return 8000
  return Math.floor(value)
}

/** Coerce `extractTimeoutMs`, the preference-writing call's deadline. */
export function readExtractTimeout(config) {
  const value = Number(readSetting(config, 'extractTimeoutMs') ?? 15000)
  if (!Number.isFinite(value) || value < 500) return 15000
  return Math.floor(value)
}

/** Coerce `captureStrength` to one of its three bands. */
export function readCaptureStrength(config) {
  const value = readSetting(config, 'captureStrength')
  return value === 'loose' || value === 'strict' ? value : 'standard'
}

/** Coerce `injectIndexLimit` to a positive count; 0 would inject nothing. */
export function readIndexLimit(config) {
  const value = Number(readSetting(config, 'injectIndexLimit') ?? 12)
  if (!Number.isFinite(value) || value < 1) return 12
  return Math.min(Math.floor(value), 50)
}
