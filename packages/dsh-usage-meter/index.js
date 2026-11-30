/**
 * Token and money meter for DSH.
 *
 * Host half:
 *   - records the `usage` of every committed assistant message into ~/.dsh/usage-meter/usage.jsonl
 *   - tools: usage_report(days), tunnel_balance()
 *   - HTTP for the «Расход» view: /usage-meter/report, /usage-meter/balance
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DIR = join(homedir(), '.dsh', 'usage-meter')
const LEDGER = join(DIR, 'usage.jsonl')
const TUNNEL = 'https://api.aitunnel.ru/v1'
const balanceCache = { at: 0, value: null }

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

async function probeBalance() {
  const now = Date.now()
  if (balanceCache.value && now - balanceCache.at < 4 * 60 * 60_000) return balanceCache.value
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
    return value
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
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
        if (url.pathname === '/usage-meter/balance') {
          send(await probeBalance())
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
