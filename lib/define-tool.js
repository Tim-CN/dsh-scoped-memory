/**
 * A dependency-free, `defineTool`-compatible builder.
 *
 * DSH's `@deepseek-ai/dsh-tools` helper is the canonical builder, but a
 * zero-dependency profile bundle must not install a second copy of the whole
 * tool runtime (and its peer tree) merely to construct plain definition
 * objects. This module implements the same authoring shape used by this
 * plugin: a compact parameter DSL, a strict JSON-Schema `output.schema`, and a
 * single canonical return value from `execute`.
 */

const JSON_SCHEMA_TYPES = new Set([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
])

function annotation(spec) {
  const result = {}
  for (const key of ['description', 'title', 'default', 'examples']) {
    if (spec[key] !== undefined) result[key] = spec[key]
  }
  return result
}

function scalarConstraints(spec) {
  const result = {}
  if (spec.enum !== undefined) result.enum = spec.enum
  if (spec.const !== undefined) result.const = spec.const
  return result
}

function toJsonSchema(spec, path = 'parameters') {
  if (spec === true) return {}
  if (!spec || typeof spec !== 'object') {
    throw new TypeError(`defineTool: ${path} must be a schema object`)
  }

  if (spec.oneOf !== undefined) {
    if (!Array.isArray(spec.oneOf) || spec.oneOf.length === 0) {
      throw new TypeError(`defineTool: ${path}.oneOf must be a non-empty array`)
    }
    return {
      oneOf: spec.oneOf.map((item, index) => toJsonSchema(item, `${path}.oneOf[${index}]`)),
      ...annotation(spec),
    }
  }

  const type = spec.type === 'json' ? undefined : spec.type
  if (type !== undefined && !JSON_SCHEMA_TYPES.has(type)) {
    throw new TypeError(`defineTool: ${path}.type '${String(spec.type)}' is unsupported`)
  }

  const schema = {
    ...(type === undefined ? {} : { type }),
    ...scalarConstraints(spec),
    ...annotation(spec),
  }

  if (type === 'object') {
    const properties = spec.properties || {}
    schema.properties = {}
    const required = []
    for (const [key, property] of Object.entries(properties)) {
      schema.properties[key] = toJsonSchema(property, `${path}.properties.${key}`)
      if (property && typeof property === 'object' && property.required === true) {
        required.push(key)
      }
    }
    if (spec.required !== undefined) {
      if (!Array.isArray(spec.required)) {
        throw new TypeError(`defineTool: ${path}.required must be an array`)
      }
      for (const key of spec.required) {
        if (!required.includes(key)) required.push(key)
      }
    }
    if (required.length > 0) schema.required = required
    if (spec.additionalProperties !== undefined) {
      schema.additionalProperties = spec.additionalProperties
    }
  } else if (type === 'array') {
    if (spec.items === undefined) {
      throw new TypeError(`defineTool: ${path}.items is required for an array`)
    }
    schema.items = toJsonSchema(spec.items, `${path}.items`)
  }

  return schema
}

function describeValue(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function validateValue(value, schema, path, violations) {
  if (!schema || typeof schema !== 'object') return
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((item) => {
      const nested = []
      validateValue(value, item, path, nested)
      return nested.length === 0
    })
    if (matches.length !== 1) violations.push(`${path}: must match exactly one oneOf branch`)
    return
  }
  if (schema.type !== undefined) {
    const actual = describeValue(value)
    const expected = schema.type
    const matches =
      expected === 'integer'
        ? actual === 'number' && Number.isInteger(value)
        : expected === 'number'
          ? actual === 'number' && Number.isFinite(value)
          : actual === expected
    if (!matches) {
      violations.push(`${path}: expected ${expected}, got ${actual}`)
      return
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    violations.push(`${path}: expected constant ${JSON.stringify(schema.const)}`)
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    violations.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`)
  }
  if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties || {}
    for (const key of schema.required || []) {
      if (value[key] === undefined) violations.push(`${path}.${key}: required`)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) violations.push(`${path}.${key}: not allowed`)
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (value[key] !== undefined) {
        validateValue(value[key], propertySchema, `${path}.${key}`, violations)
      }
    }
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateValue(item, schema.items, `${path}[${index}]`, violations))
  }
}

/**
 * Build one registry-ready tool definition.
 *
 * @param {{
 *   name: string,
 *   description: string,
 *   parameters?: Record<string, unknown>,
 *   output: { schema: Record<string, unknown>, render(args: unknown, value: unknown): unknown[] },
 *   execute(args: any, exec: { signal: AbortSignal }): Promise<any>,
 *   isConcurrencySafe?: (args: any) => boolean,
 * }} options
 */
export function defineTool(options) {
  if (!options || typeof options !== 'object') throw new TypeError('defineTool: options are required')
  if (typeof options.name !== 'string' || options.name.trim() === '') {
    throw new TypeError('defineTool: name must be a non-empty string')
  }
  if (typeof options.execute !== 'function') {
    throw new TypeError(`defineTool(${options.name}): execute must be a function`)
  }
  if (!options.output || !options.output.schema || typeof options.output.render !== 'function') {
    throw new TypeError(`defineTool(${options.name}): output.schema and output.render are required`)
  }

  const parameters = toJsonSchema({ type: 'object', properties: options.parameters || {} }, 'parameters')
  // Validate the output schema through the same conservative walker. The Host
  // registry will also enforce its supported JSON-Schema subset.
  const outputSchema = toJsonSchema(options.output.schema, 'output.schema')
  const { execute } = options

  return {
    name: options.name.trim(),
    description: options.description,
    parameters,
    output: {
      schema: outputSchema,
      render(args, value) {
        return options.output.render(args, value)
      },
    },
    async execute(args, exec) {
      const violations = []
      validateValue(args ?? {}, parameters, 'arguments', violations)
      if (violations.length > 0) {
        throw new Error(`invalid arguments for ${options.name}: ${violations.join('; ')}`)
      }
      return execute(args ?? {}, exec)
    },
    ...(options.isConcurrencySafe ? { isConcurrencySafe: options.isConcurrencySafe } : {}),
  }
}
