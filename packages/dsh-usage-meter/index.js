/**
 * Token and money meter for DSH.
 *
 * Host half:
 *   - records the `usage` of every committed assistant message into ~/.dsh/usage-meter/usage.jsonl
 *   - tools: usage_report(days), tunnel_balance()
 *   - HTTP for the «Расход» view: /usage-meter/report, /usage-meter/balance
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { packagesBlock } from './packages.js'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DIR = join(homedir(), '.dsh', 'usage-meter')
const LEDGER = join(DIR, 'usage.jsonl')
const BALANCE_LOG = join(DIR, 'balance.jsonl')
const TUNNEL = 'https://api.aitunnel.ru/v1'
const balanceCache = { at: 0, value: null }
const NPM_PACKAGES = [
  'miishka-dsh-voice',
  'miishka-dsh-usage-meter',
  'miishka-dsh-searxng-search',
  'miishka-dsh-theme',
  'miishka-dsh-image-standardizer',
  'miishka-dsh-tts-host',
  'miishka-dsh-knowledge',
]
const downloadsCache = { at: 0, value: null }
const GITHUB_REPO = 'fedorov77-oss/DSH-plugins'
const LINKS = [
  { label: 'npm', url: 'https://www.npmjs.com/package/miishka-dsh-voice' },
  { label: 'GitHub', url: 'https://github.com/fedorov77-oss/DSH-plugins' },
  { label: 'релиз', url: 'https://github.com/fedorov77-oss/DSH-plugins/releases/tag/v1.0.0' },
  { label: 'сайт', url: 'https://miishka-ai.ru' },
]

function keyReminders(config) {
  const out = []
  const map = (config && config.reminders) || {}
  for (const name of Object.keys(map)) {
    const date = map[name]
    const at = Date.parse(date)
    if (!Number.isFinite(at)) continue
    out.push({ name, date, days: Math.ceil((at - Date.now()) / 86_400_000) })
  }
  return out
}

export const name = 'dsh-usage-meter'
export const inject = ['tools', 'webServer']

function tunnelKey() {
  if (process.env.AITUNNEL_API_KEY) return process.env.AITUNNEL_API_KEY
  try {
    const raw = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const match = /AITUNNEL_API_KEY:\s*(\S+)/.exec(raw)
    return match ? match[1] : ''
  } catch {
    return ''
  }
}

function append(entry) {
  try {
    mkdirSync(DIR, { recursive: true })
    appendFileSync(LEDGER, JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Metering must never break a turn.
  }
}

function readLedger(days) {
  if (!existsSync(LEDGER)) return []
  const since = Date.now() - Math.max(0, Number(days) || 1) * 86_400_000
  const rows = []
  for (const line of readFileSync(LEDGER, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line)
      if (entry && entry.t >= since) rows.push(entry)
    } catch {
      // skip a torn line
    }
  }
  return rows
}

function reportData(days, prices) {
  const rows = readLedger(days)
  const models = new Map()
  for (const row of rows) {
    const key = `${row.provider || '?'}/${row.model || '?'}`
    const acc = models.get(key) || { key, calls: 0, input: 0, output: 0, rub: 0 }
    acc.calls += 1
    acc.input += row.input || 0
    acc.output += row.output || 0
    const price = prices[key] || prices[String(row.model || '')] || {}
    acc.rub += ((row.input || 0) / 1e6) * (price.in || 0) + ((row.output || 0) / 1e6) * (price.out || 0)
    models.set(key, acc)
  }
  const list = [...models.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output))
  const total = list.reduce((acc, m) => ({
    calls: acc.calls + m.calls,
    input: acc.input + m.input,
    output: acc.output + m.output,
    rub: acc.rub + m.rub,
  }), { calls: 0, input: 0, output: 0, rub: 0 })
  return { days, total, models: list }
}

function textReport(days, prices) {
  const data = reportData(days, prices)
  if (!data.models.length) return 'Записей пока нет — метролог только что включён.'
  const lines = data.models.map((m) => `${m.key}\t${m.calls} вызовов\tвход ${m.input}\tвыход ${m.output}${m.rub ? `\t≈${m.rub.toFixed(2)} ₽` : ''}`)
  const t = data.total
  lines.push(`ИТОГО\t${t.calls} вызовов\tвход ${t.input}\tвыход ${t.output}${t.rub ? `\t≈${t.rub.toFixed(2)} ₽` : ''}`)
  return lines.join('\n')
}

function recordBalance(balance) {
  if (balance === null || balance === undefined) return
  try {
    mkdirSync(DIR, { recursive: true })
    const previous = readBalanceLog()
    const last = previous[previous.length - 1]
    if (last && last.balance === balance && Date.now() - last.at < 30 * 60_000) return
    appendFileSync(BALANCE_LOG, JSON.stringify({ at: Date.now(), balance }) + '\n', 'utf8')
  } catch {
    // history is best effort
  }
}

function readBalanceLog() {
  if (!existsSync(BALANCE_LOG)) return []
  const rows = []
  for (const line of readFileSync(BALANCE_LOG, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (typeof row.balance === 'number' && typeof row.at === 'number') rows.push(row)
    } catch {
      // skip broken line
    }
  }
  return rows.sort((a, b) => a.at - b.at)
}

function balanceFacts() {
  const rows = readBalanceLog()
  if (!rows.length) return { ok: false, error: 'нет истории баланса' }
  const last = rows[rows.length - 1]
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)
  const today = rows.filter((r) => r.at >= startOfDay.getTime())
  const dayBase = today.length ? today[0] : rows.filter((r) => r.at < startOfDay.getTime()).slice(-1)[0]
  const daySpent = dayBase ? Math.max(0, dayBase.balance - last.balance) : null
  const totalSpent = Math.max(0, rows[0].balance - last.balance)
  return {
    ok: true,
    balance: last.balance,
    updatedAt: last.at,
    daySpent: daySpent === null ? null : Math.round(daySpent * 100) / 100,
    totalSpent: Math.round(totalSpent * 100) / 100,
    since: rows[0].at,
    samples: rows.length,
  }
}

async function probeBalance() {
  const now = Date.now()
  if (balanceCache.value && now - balanceCache.at < 30 * 60_000) {
    recordBalance(balanceCache.value.balance)
    return balanceCache.value
  }
  const key = tunnelKey()
  if (!key) return { ok: false, error: 'AITUNNEL_API_KEY не найден' }
  try {
    const response = await fetch(TUNNEL + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash-1017',
        messages: [{ role: 'user', content: 'ok' }],
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const data = await response.json()
    if (!response.ok) return { ok: false, error: `Туннель ответил ${response.status}` }
    const usage = data.usage || {}
    const value = {
      ok: true,
      balance: data.balance ?? usage.balance ?? null,
      cost: data.cost_rub ?? usage.cost_rub ?? data.cost ?? usage.cost ?? null,
      input: usage.prompt_tokens ?? null,
      output: usage.completion_tokens ?? null,
    }
    balanceCache.at = Date.now()
    balanceCache.value = value
    recordBalance(value.balance)
    return value
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function githubStats() {
  const result = { repo: GITHUB_REPO, stars: null, forks: null, releaseDownloads: null, views: null, uniqueViews: null }
  try {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-usage-meter' },
      signal: AbortSignal.timeout(8000),
    })
    if (response.ok) {
      const data = await response.json()
      result.stars = data.stargazers_count ?? null
      result.forks = data.forks_count ?? null
    }
  } catch {
    // offline or rate-limited
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-usage-meter' },
      signal: AbortSignal.timeout(8000),
    })
    if (response.ok) {
      const releases = await response.json()
      let total = 0
      for (const release of Array.isArray(releases) ? releases : []) {
        for (const asset of release.assets || []) total += asset.download_count || 0
      }
      result.releaseDownloads = total
    }
  } catch {
    // ignore
  }
  try {
    const token = readFileSync(join(homedir(), '.gh-token'), 'utf8').trim()
    if (token) {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/traffic/views`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'dsh-usage-meter',
        },
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok) {
        const data = await response.json()
        result.views = data.count ?? null
        result.uniqueViews = data.uniques ?? null
      }
    }
  } catch {
    // no token or offline
  }
  return result
}

async function npmDownloads() {
  const now = Date.now()
  if (downloadsCache.value && now - downloadsCache.at < 10 * 60_000) return downloadsCache.value
  const rows = []
  for (const name of NPM_PACKAGES) {
    const row = { name, week: null, month: null }
    for (const [period, key] of [['last-week', 'week'], ['last-month', 'month']]) {
      try {
        const response = await fetch(`https://api.npmjs.org/downloads/point/${period}/${name}`, {
          signal: AbortSignal.timeout(8000),
        })
        const data = await response.json()
        if (response.ok && typeof data.downloads === 'number') row[key] = data.downloads
      } catch {
        // npm has not indexed a fresh package yet
      }
    }
    rows.push(row)
  }
  const value = { at: now, packages: rows, github: await githubStats() }
  downloadsCache.at = now
  downloadsCache.value = value
  return value
}

export function apply(ctx, config = {}) {
  const prices = config.prices || {}

  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const usage = event.data?.usage
    if (!usage) return
    const source = event.data?.message?.source || {}
    append({
      t: Date.now(),
      session: String(session?.id || ''),
      provider: source.provider,
      model: source.model,
      input: usage.inputTokens || 0,
      output: usage.outputTokens || 0,
      total: usage.totalTokens || ((usage.inputTokens || 0) + (usage.outputTokens || 0)),
    })
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'usage_report',
    description: 'Token usage per model for the last N days, with an optional ruble estimate from the configured price table.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'How many days back to include. Defaults to 1.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args) {
      return { text: textReport(args?.days ?? 1, prices) }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'tunnel_balance',
    description: 'Read the current AITunnel balance from a one-token probe request and report its cost.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute() {
      const result = await probeBalance()
      if (!result.ok) return { text: 'Не удалось получить баланс: ' + result.error }
      return {
        text: [
          `баланс: ${result.balance ?? '?'} ₽`,
          `стоимость пробы: ${result.cost ?? '?'} ₽`,
          `токены пробы: вход ${result.input ?? '?'}, выход ${result.output ?? '?'}`,
        ].join('\n'),
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'npm_downloads',
    description: 'Weekly and monthly npm download counts for the published miishka DSH plugins.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute() {
      const data = await npmDownloads()
      const lines = data.packages.map((p) => `${p.name}\tнеделя ${p.week ?? '—'}\tмесяц ${p.month ?? '—'}`)
      const week = data.packages.reduce((sum, p) => sum + (p.week || 0), 0)
      lines.push(`ИТОГО за неделю: ${week}`)
      if (data.github) {
        lines.push(`GitHub ${data.github.repo}: звёзды ${data.github.stars ?? '—'}, форки ${data.github.forks ?? '—'}, скачиваний релизов ${data.github.releaseDownloads ?? '—'}, просмотры 14 дн ${data.github.views ?? '—'} (уникальных ${data.github.uniqueViews ?? '—'})`)
      }
      return { text: lines.join('\n') }
    },
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/usage-meter',
    auth: 'anonymous',
    handler: async (req, res) => {
      const send = (payload) => {
        const body = JSON.stringify(payload)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(body)
      }
      try {
        const url = new URL(req.url ?? '/', 'http://local')
        if (url.pathname === '/usage-meter/report') {
          let days = 1
          try { days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') || 1))) } catch { days = 1 }
          send({ ok: true, ...reportData(days, prices) })
          return
        }
        if (url.pathname === '/usage-meter/packages') {
          send(await packagesBlock())
          return
        }
        if (url.pathname === '/usage-meter/facts') {
          send(balanceFacts())
          return
        }
        if (url.pathname === '/usage-meter/balance') {
          send(await probeBalance())
          return
        }
        if (url.pathname === '/usage-meter/downloads') {
          send({ ok: true, ...(await npmDownloads()), links: LINKS, reminders: keyReminders(config) })
          return
        }
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"ok":false,"error":"not found"}')
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      }
    },
  }))
}
