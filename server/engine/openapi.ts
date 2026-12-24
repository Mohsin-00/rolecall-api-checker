import { parse as parseYaml } from 'yaml'
import type { Method } from '../../shared/types.ts'
import { HttpError } from '../http.ts'
import { isSensitiveName } from './fields.ts'

type Json = Record<string, any>

export interface SpecEndpoint {
  method: Method
  path: string
  summary: string | null
  tag: string | null
  /** true: the file asks for a login, false: it says public, null: it does not say. */
  secured: boolean | null
  scopes: string[]
  params: Record<string, string>
  query: Record<string, string>
  body: unknown
}

export interface Spec {
  title: string
  version: string
  server: string | null
  endpoints: SpecEndpoint[]
  sensitiveFields: string[]
}

const METHODS = ['get', 'head', 'options', 'post', 'put', 'patch', 'delete'] as const
const MAX_ENDPOINTS = 2000

/** Reads Swagger 2.0 and OpenAPI 3.x, as JSON or YAML. */
export function parseSpec(text: string): Spec {
  let root: Json
  try {
    root = parseYaml(text.replace(/^\uFEFF/, ''), { maxAliasCount: 100 }) as Json
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : ''
    throw new HttpError(400, `This file is not valid JSON or YAML. ${reason}`.trim())
  }
  if (!root || typeof root !== 'object' || (!root.swagger && !root.openapi)) {
    throw new HttpError(400, 'This is not a Swagger or OpenAPI file. It should start with "openapi" or "swagger".')
  }
  if (!root.paths || typeof root.paths !== 'object' || Object.keys(root.paths).length === 0) {
    throw new HttpError(400, 'This file has no endpoints in "paths".')
  }

  const resolve = (node: any, depth = 0): any => {
    if (!node || typeof node !== 'object' || typeof node.$ref !== 'string' || depth > 10) return node
    if (!node.$ref.startsWith('#/')) return {}
    const target = node.$ref
      .slice(2)
      .split('/')
      .reduce((value: any, key: string) => value?.[decodeURIComponent(key).replace(/~1/g, '/').replace(/~0/g, '~')], root)
    return resolve(target ?? {}, depth + 1)
  }

  const version2 = Boolean(root.swagger)
  const endpoints: SpecEndpoint[] = []
  const sensitive = new Set<string>()

  for (const [path, rawItem] of Object.entries(root.paths as Json)) {
    if (!path.startsWith('/')) continue
    const item = resolve(rawItem) as Json
    for (const verb of METHODS) {
      const operation = item?.[verb] as Json | undefined
      if (!operation || typeof operation !== 'object') continue
      if (endpoints.length >= MAX_ENDPOINTS) throw new HttpError(400, `This file has more than ${MAX_ENDPOINTS} endpoints.`)

      const params: Record<string, string> = {}
      const query: Record<string, string> = {}
      let body: unknown = null
      for (const raw of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
        const parameter = resolve(raw) as Json
        const schema = resolve(parameter.schema) ?? parameter
        if (parameter.in === 'path') params[parameter.name] = exampleText(parameter, schema, parameter.name)
        if (parameter.in === 'query' && parameter.required) query[parameter.name] = exampleText(parameter, schema, parameter.name)
        if (parameter.in === 'body') body = sample(schema, resolve)
      }
      for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) params[name] ??= guessParam(name)

      const content = resolve(operation.requestBody)?.content as Json | undefined
      const media = content?.['application/json'] ?? Object.values(content ?? {})[0]
      if (media) body = media.example ?? resolve(Object.values(media.examples ?? {})[0])?.value ?? sample(media.schema, resolve)

      const security = operation.security ?? root.security
      const secured = Array.isArray(security) ? security.length > 0 && security.every((entry) => Object.keys(entry ?? {}).length > 0) : null
      const scopes = Array.isArray(security) ? security.flatMap((entry) => Object.values(entry ?? {}).flat().map(String)) : []
      if (Array.isArray(operation['x-roles'])) scopes.push(...operation['x-roles'].map(String))

      for (const rawResponse of Object.values((operation.responses ?? {}) as Json)) {
        const response = resolve(rawResponse) as Json
        const schema = version2 ? response?.schema : (Object.values(response?.content ?? {})[0] as Json)?.schema
        collectNames(schema, resolve, sensitive)
      }

      endpoints.push({
        method: verb.toUpperCase() as Method,
        path,
        summary: operation.summary ? String(operation.summary).slice(0, 200) : null,
        tag: operation.tags?.[0] ? String(operation.tags[0]).slice(0, 80) : null,
        secured, scopes, params, query, body,
      })
    }
  }
  if (endpoints.length === 0) throw new HttpError(400, 'This file has no endpoints in "paths".')

  return {
    title: String(root.info?.title ?? 'Untitled API').slice(0, 120),
    version: String(root.info?.version ?? '').slice(0, 40),
    server: version2
      ? root.host ? `${root.schemes?.[0] ?? 'https'}://${root.host}${root.basePath ?? ''}` : null
      : /^https?:\/\//.test(root.servers?.[0]?.url ?? '') ? root.servers[0].url : null,
    endpoints,
    sensitiveFields: [...sensitive].sort(),
  }
}

export function guessParam(name: string) {
  return /uuid|guid/i.test(name) ? '00000000-0000-4000-8000-000000000001' : /date/i.test(name) ? '2026-01-01' : '1'
}

function exampleText(parameter: Json, schema: Json, name: string) {
  const example =
    parameter.example ?? (Object.values(parameter.examples ?? {})[0] as Json)?.value ??
    schema?.example ?? schema?.examples?.[0] ?? schema?.default ?? schema?.enum?.[0] ?? parameter['x-example']
  if (example !== undefined && typeof example !== 'object') return String(example)
  if (schema?.format === 'uuid') return guessParam('uuid')
  return guessParam(name)
}

/** Builds a small request body from a schema, so write requests get past basic validation. */
function sample(raw: any, resolve: (node: any) => any, depth = 0): unknown {
  const schema = resolve(raw) as Json | undefined
  if (!schema || typeof schema !== 'object' || depth > 6) return null
  if (schema.example !== undefined) return schema.example
  if (schema.default !== undefined) return schema.default
  if (schema.enum) return schema.enum[0]
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((part: any) => sample(part, resolve, depth + 1) ?? {}))
  const choice = schema.oneOf?.[0] ?? schema.anyOf?.[0]
  if (choice) return sample(choice, resolve, depth + 1)
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'object' || schema.properties) {
    return Object.fromEntries(
      Object.entries((schema.properties ?? {}) as Json).map(([key, value]) => [key, sample(value, resolve, depth + 1)]),
    )
  }
  if (type === 'array') return [sample(schema.items, resolve, depth + 1)]
  if (type === 'integer' || type === 'number') return schema.minimum ?? 1
  if (type === 'boolean') return false
  if (schema.format === 'email') return 'test@example.com'
  if (schema.format === 'date') return '2026-01-01'
  if (schema.format === 'date-time') return '2026-01-01T09:00:00Z'
  if (schema.format === 'uuid') return guessParam('uuid')
  return 'test'
}

function collectNames(raw: any, resolve: (node: any) => any, found: Set<string>, depth = 0, seen = new Set<any>()) {
  const schema = resolve(raw) as Json | undefined
  if (!schema || typeof schema !== 'object' || depth > 8 || seen.has(schema)) return
  seen.add(schema)
  for (const [name, value] of Object.entries((schema.properties ?? {}) as Json)) {
    if (isSensitiveName(name)) found.add(name)
    collectNames(value, resolve, found, depth + 1, seen)
  }
  for (const part of [schema.items, ...(schema.allOf ?? []), ...(schema.oneOf ?? []), ...(schema.anyOf ?? [])]) {
    collectNames(part, resolve, found, depth + 1, seen)
  }
}
