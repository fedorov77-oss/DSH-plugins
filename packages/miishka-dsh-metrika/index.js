/**
 * Metrika plugin: a «Метрика» view and a metrika_report tool over the Yandex
 * Metrika stat API. Read-only, token from a file, 5-minute cache.
 */
import { existsSync, readFileSync } from 'node:fs'

const API = 'https://api-metrika.yandex.net'
const DEFAULT_TOKEN_FILE = 'D:\\Private\\metrika_oauth.txt'
const CACHE_SECONDS = 300
const SOURCE_RU = {
  'direct': 'прямые', 'link': 'переходы по ссылке', 'messenger': 'мессенджеры', 'organic': 'поиск',
  'internal': 'внутренние', 'referral': 'внешние ссылки', 'social': 'соцсети', 'ad': 'реклама',
  'recommendation': 'рекомендации', 'saved': 'закладки', 'email': 'почта', 'search': 'поиск',
}

function sourceLabel(raw) {
  const text = String(raw || '').toLowerCase().replace(/\s+traffic$/, '').replace(/\s+networks?$/, '')
  for (const [key, label] of Object.entries(SOURCE_RU)) {
    if (text.startsWith(key)) return label
  }
  return raw
}

export const name = 'miishka-dsh-metrika'
export const inject = ['webServer', 'tools']

function readToken(tokenFile) {
  const file = tokenFile || DEFAULT_TOKEN_FILE
  if (!existsSync(file)) return { ok: false, error: `токен не настроен: нет файла ${file}`, file }
  try {
    const text = readFileSync(file, 'utf8').trim()
    const match = /token\s*=\s*(\S+)/i.exec(text)
    const token = match ? match[1] : text
    if (!token) return { ok: false, error: `токен не настроен: файл ${file} пуст`, file }
    return { ok: true, token, file }
  } catch (error) {
    return { ok: false, error: `токен не читается: ${error instanceof Error ? error.message : error}`, file }
  }
}

function dates(period) {
  const now = new Date()
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const days = period === '24h' ? 0 : period === '30d' ? 29 : 6
  const start = new Date(end.getTime() - days * 86400000)
  const iso = (date) => date.toISOString().slice(0, 10)
  return { date1: iso(start), date2: iso(end) }
}

async function apiGet(token, path, params) {
  const url = new URL(API + path)
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { authorization: `OAuth ${token}` },
        signal: AbortSignal.timeout(15000),
      })
      if (response.status === 401 || response.status === 403) {
        return { ok: false, status: response.status, error: response.status === 401 ? 'токен без прав: нужен metrika:read' : '403, токен без прав' }
      }
      if (!response.ok) { lastError = `Метрика ответила ${response.status}`; continue }
      return { ok: true, data: await response.json() }
    } catch (error) {
      lastError = 'Метрика не ответила, попробуйте позже'
    }
  }
  return { ok: false, error: lastError }
}

function pickTotals(data) {
  const totals = (data && data.totals) || []
  return { visits: Number(totals[0] || 0), users: Number(totals[1] || 0) }
}

function rows(data) {
  const items = (data && data.data) || []
  return items.map((item) => ({
    name: (item.dimensions && item.dimensions[0] && (item.dimensions[0].name || item.dimensions[0].id)) || '—',
    visits: Number((item.metrics && item.metrics[0]) || 0),
  }))
}

export function apply(ctx, config = {}) {
  const sites = Array.isArray(config.sites) && config.sites.length
    ? config.sites
    : [{ id: 'miishka', title: 'miishka-ai.ru', counter: '114069523' }]
  const tokenFile = config.tokenFile || DEFAULT_TOKEN_FILE
  const cache = new Map()
  const inflight = new Map()

  const cacheKey = (site, period) => `${site}|${period}`
  const fromCache = (key, fresh) => {
    const hit = cache.get(key)
    if (!fresh && hit && Date.now() - hit.at < (config.cacheSeconds || CACHE_SECONDS) * 1000) return hit.value
    return null
  }

  async function buildReport(siteId, period, fresh) {
    const site = sites.find((item) => item.id === siteId) || sites[0]
    if (!site) return { ok: false, error: 'сайты не настроены' }
    if (!site.counter) return { ok: false, error: 'счётчик не подключён', site: { id: site.id, title: site.title } }
    const key = cacheKey(site.id, period)
    const cached = fromCache(key, fresh)
    if (cached) return { ...cached, cached: true }
    if (inflight.has(key)) return inflight.get(key)
    const token = readToken(tokenFile)
    if (!token.ok) return { ok: false, error: token.error, tokenFile: token.file }
    const { date1, date2 } = dates(period)

    const job = (async () => {
      const sources = await apiGet(token.token, '/stat/v1/data', {
        id: site.counter, date1, date2,
        metrics: 'ym:s:visits,ym:s:users',
        dimensions: 'ym:s:lastsignTrafficSource',
        sort: '-ym:s:visits', limit: 20,
      })
      if (!sources.ok) return { ok: false, error: sources.error, site: { id: site.id, title: site.title, counter: site.counter } }
      const pages = await apiGet(token.token, '/stat/v1/data', {
        id: site.counter, date1, date2, metrics: 'ym:s:visits', dimensions: 'ym:s:startURLPath',
        sort: '-ym:s:visits', limit: 20,
      })
      const daily = await apiGet(token.token, '/stat/v1/data', {
        id: site.counter, date1, date2, metrics: 'ym:s:visits', dimensions: 'ym:s:date', sort: 'ym:s:date',
      })
      const channel = await apiGet(token.token, '/stat/v1/data', {
        id: site.counter, date1, date2, metrics: 'ym:s:visits', filters: "ym:s:UTMSource=='telegram'",
      })
      const goalsList = await apiGet(token.token, `/management/v1/counter/${site.counter}/goals`)
      const totals = pickTotals(sources.data)
      const sourceRows = rows(sources.data).map((row) => ({ ...row, label: sourceLabel(row.name) }))
      const goalRows = []
      if (goalsList.ok) {
        const goals = (goalsList.data && goalsList.data.goals) || []
        for (const goal of goals.slice(0, 8)) {
          const reached = await apiGet(token.token, '/stat/v1/data', {
            id: site.counter, date1, date2, metrics: `ym:s:goal${goal.id}reaches`,
          })
          if (reached.ok) goalRows.push({ id: goal.id, name: goal.name, reaches: Number(pickTotals(reached.data).visits || 0) })
        }
      }
      const value = {
        ok: true,
        at: new Date().toISOString(),
        site: { id: site.id, title: site.title, counter: site.counter },
        period,
        date1, date2,
        visits: totals.visits,
        users: totals.users,
        perUser: totals.users ? Number((totals.visits / totals.users).toFixed(1)) : 0,
        sources: sourceRows,
        pages: pages.ok ? rows(pages.data) : [],
        daily: daily.ok ? rows(daily.data).map((row) => ({ date: row.name, visits: row.visits })) : [],
        channel: channel.ok ? pickTotals(channel.data).visits : 0,
        goals: goalRows,
        goalsReadable: goalsList.ok,
        goalsError: goalsList.ok ? '' : 'цели не читаются',
      }
      cache.set(key, { at: Date.now(), value })
      return value
    })()
    inflight.set(key, job)
    try {
      return await job
    } finally {
      inflight.delete(key)
    }
  }

  function reportText(report) {
    if (!report.ok) return 'Метрика: ' + report.error
    const lines = [
      `Метрика · ${report.site.title} · ${report.date1}–${report.date2}`,
      `визиты ${report.visits}, посетители ${report.users} (${report.perUser} на человека)`,
      'источники: ' + (report.sources.slice(0, 4).map((row) => `${row.label} ${row.visits}`).join(', ') || 'нет данных'),
      `из канала: ${report.channel}`,
    ]
    if (report.pages.length) lines.push('страницы: ' + report.pages.slice(0, 2).map((row) => `${row.name} ${row.visits}`).join(', '))
    lines.push(report.goals.length ? 'цели: ' + report.goals.slice(0, 3).map((goal) => `${goal.name} ${goal.reaches}`).join(', ') : 'цели: не настроены')
    return lines.slice(0, 12).join('\n')
  }

  function toCsv(report) {
    const lines = ['metric,key,value']
    lines.push(`site,title,${report.site.title}`)
    lines.push(`site,counter,${report.site.counter}`)
    lines.push(`period,${report.period},${report.date1}..${report.date2}`)
    lines.push(`visits,total,${report.visits}`)
    lines.push(`users,total,${report.users}`)
    lines.push(`channel,telegram,${report.channel}`)
    for (const row of report.sources) lines.push(`source,${row.label},${row.visits}`)
    for (const row of report.pages) lines.push(`page,"${String(row.name).replace(/"/g, '""')}",${row.visits}`)
    for (const row of report.daily) lines.push(`day,${row.date},${row.visits}`)
    for (const goal of report.goals) lines.push(`goal,"${String(goal.name).replace(/"/g, '""')}",${goal.reaches}`)
    return '\uFEFF' + lines.join('\n')
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/metrika',
    auth: 'required',
    handler: async (req, res) => {
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://local')
        if (req.method === 'GET' && url.pathname === '/metrika/sites') {
          send(200, { ok: true, sites: sites.map(({ id, title, counter }) => ({ id, title, counter: counter || null })), tokenFile })
          return
        }
        if (req.method === 'GET' && (url.pathname === '/metrika/report' || url.pathname === '/metrika/export.csv')) {
          const site = url.searchParams.get('site') || (sites[0] && sites[0].id) || ''
          const period = url.searchParams.get('period') || '7d'
          const fresh = url.searchParams.get('fresh') === '1'
          const report = await buildReport(site, period, fresh)
          if (url.pathname === '/metrika/export.csv') {
            if (!report.ok) { send(400, { ok: false, error: report.error }); return }
            const csv = toCsv(report)
            res.writeHead(200, {
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': `attachment; filename="metrika_${report.site.id}_${report.period}.csv"`,
              'cache-control': 'no-store',
            })
            res.end(csv)
            return
          }
          send(report.ok ? 200 : 400, report)
          return
        }
        send(404, { ok: false, error: 'not found' })
      } catch (error) {
        send(500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'metrika_report',
    description: 'Yandex Metrika summary for a site and period, as plain text.',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'site id from plugin settings; default is the first one' },
        period: { type: 'string', enum: ['24h', '7d', '30d'] },
        preset: { type: 'string', enum: ['summary', 'sources', 'pages', 'goals'] },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, render: (_a, v) => [{ type: 'text', text: v.text }] },
    async execute(args) {
      const report = await buildReport(args?.site || (sites[0] && sites[0].id) || '', args?.period || '7d', false)
      if (!report.ok) return { text: 'Метрика: ' + report.error }
      if (args?.preset === 'sources') return { text: report.sources.map((row) => `${row.label}: ${row.visits}`).join('\n') || 'нет данных' }
      if (args?.preset === 'pages') return { text: report.pages.slice(0, 10).map((row) => `${row.name}: ${row.visits}`).join('\n') || 'нет данных' }
      if (args?.preset === 'goals') return { text: report.goals.length ? report.goals.map((goal) => `${goal.name}: ${goal.reaches}`).join('\n') : 'цели не настроены' }
      return { text: reportText(report) }
    },
  }))
}
