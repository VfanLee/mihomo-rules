/**
 * 对照上游 MetaCubeX/meta-rules-dat 同步检查 routing.yaml。
 *
 * GitHub Actions 每天 08:00（北京时间）自动运行；有变更时自动提交 PR，合并后生效。
 *
 * 同步规则：
 * - 已使用的 geosite 在上游存在同名 geoip 时，自动补充 `<name>-ip` 规则集，
 *   沿用同名 geosite 的策略组并插入到 `cn-ip`（或 `MATCH`）之前（无需补充的加入 `EXCLUDED_GEOIP`）
 * - 已使用的规则集在上游不存在时，Action 失败并在 Summary 中列出，需手动处理
 * - 不修改现有策略组和规则顺序
 *
 * 前置要求：
 * - 仓库需开启 Settings → Actions → General → Allow GitHub Actions to create and approve pull requests
 *
 * @example
 * ```sh
 * pnpm install
 * NODE_USE_ENV_PROXY=1 pnpm sync
 * ```
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { isMap, isScalar, isSeq, parseDocument, Scalar, YAMLMap, YAMLSeq } from 'yaml'

const UPSTREAM_REPO = 'MetaCubeX/meta-rules-dat'
const UPSTREAM_BRANCH = 'meta'
const URL_PREFIX = `https://gh-proxy.com/https://github.com/${UPSTREAM_REPO}/raw/refs/heads/${UPSTREAM_BRANCH}`
const CONFIG_PATH = new URL('../routing.yaml', import.meta.url)

// 不自动补全的 geoip 名称
const EXCLUDED_GEOIP: string[] = []

type GeoKind = 'geosite' | 'geoip'

async function listUpstream(kind: GeoKind): Promise<Set<string>> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`

  const api = `https://api.github.com/repos/${UPSTREAM_REPO}/git/trees/${UPSTREAM_BRANCH}:geo/${kind}`
  const res = await fetch(api, { headers })
  if (!res.ok) throw new Error(`获取上游 ${kind} 列表失败：${res.status} ${res.statusText}`)

  const data = (await res.json()) as { truncated: boolean; tree: { path: string; type: string }[] }
  if (data.truncated) throw new Error(`上游 ${kind} 列表被截断`)

  return new Set(data.tree.filter((e) => e.type === 'blob' && e.path.endsWith('.mrs')).map((e) => e.path.slice(0, -4)))
}

function parseUpstreamUrl(url: string): { kind: GeoKind; name: string } | undefined {
  const m = /\/geo\/(geosite|geoip)\/([^/]+)\.mrs$/.exec(url)
  return m ? { kind: m[1] as GeoKind, name: m[2] } : undefined
}

function quoted(value: string): Scalar {
  const s = new Scalar(value)
  s.type = Scalar.QUOTE_DOUBLE
  return s
}

const [geosite, geoip] = await Promise.all([listUpstream('geosite'), listUpstream('geoip')])

const doc = parseDocument(readFileSync(CONFIG_PATH, 'utf8'))
if (doc.errors.length > 0) {
  throw new Error(`routing.yaml 解析失败：\n${doc.errors.map((e) => e.message).join('\n')}`)
}
const providers = doc.get('rule-providers')
const rules = doc.get('rules')
if (!isMap(providers) || !isSeq(rules)) throw new Error('routing.yaml 缺少 rule-providers 或 rules')

const ruleItems = (rules as YAMLSeq).items.map((item) => (isScalar(item) ? String(item.value) : ''))

// provider key → 策略组
const groupOf = new Map<string, string>()
for (const rule of ruleItems) {
  const [type, key, group] = rule.split(',')
  if (type === 'RULE-SET' && key && group) groupOf.set(key, group)
}

const missing: string[] = []
const usedGeoip = new Set<string>()
const geositeProviders: { key: string; name: string }[] = []

for (const pair of (providers as YAMLMap).items) {
  const key = String(isScalar(pair.key) ? pair.key.value : pair.key)
  const url = isMap(pair.value) ? String(pair.value.get('url') ?? '') : ''
  const parsed = parseUpstreamUrl(url)
  if (!parsed) continue

  const upstream = parsed.kind === 'geosite' ? geosite : geoip
  if (!upstream.has(parsed.name)) missing.push(`${key}（geo/${parsed.kind}/${parsed.name}.mrs）`)

  if (parsed.kind === 'geoip') usedGeoip.add(parsed.name)
  else geositeProviders.push({ key, name: parsed.name })
}

const added: string[] = []
const skipped: string[] = []
const cnIpIndex = ruleItems.findIndex((r) => r.startsWith('RULE-SET,cn-ip,'))
const matchIndex = ruleItems.findIndex((r) => r.startsWith('MATCH,'))
let insertAt = cnIpIndex !== -1 ? cnIpIndex : matchIndex !== -1 ? matchIndex : ruleItems.length

for (const { key, name } of geositeProviders) {
  if (!geoip.has(name) || usedGeoip.has(name) || EXCLUDED_GEOIP.includes(name)) continue

  const ipKey = `${name}-ip`
  const group = groupOf.get(key)
  if (!group) {
    skipped.push(`${ipKey}：${key} 未被规则引用`)
    continue
  }
  if ((providers as YAMLMap).has(ipKey)) {
    skipped.push(`${ipKey}：provider 名称已存在`)
    continue
  }

  ;(providers as YAMLMap).set(
    ipKey,
    doc.createNode({
      type: 'http',
      format: 'mrs',
      behavior: 'ipcidr',
      url: `${URL_PREFIX}/geo/geoip/${name}.mrs`,
      path: quoted(`./ruleset/${ipKey}.mrs`),
      interval: 86400,
    }),
  )
  ;(rules as YAMLSeq).items.splice(insertAt++, 0, quoted(`RULE-SET,${ipKey},${group},no-resolve`))
  usedGeoip.add(name)
  added.push(`${ipKey} → ${group}`)
}

if (added.length > 0) {
  writeFileSync(CONFIG_PATH, doc.toString({ lineWidth: 0, indentSeq: false }))
}

const report = [
  added.length > 0 && ['### 新增 IP 规则集', ...added.map((s) => `- ${s}`)].join('\n'),
  missing.length > 0 && ['### 上游已不存在（需手动处理）', ...missing.map((s) => `- ${s}`)].join('\n'),
  skipped.length > 0 && ['### 跳过', ...skipped.map((s) => `- ${s}`)].join('\n'),
]
  .filter(Boolean)
  .join('\n\n')

console.log(report || '无变更')
if (process.env.REPORT_PATH) writeFileSync(process.env.REPORT_PATH, report || '无变更')
if (process.env.GITHUB_STEP_SUMMARY && report) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)

if (missing.length > 0) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'has_missing=true\n')
  } else {
    process.exitCode = 1
  }
}
