/**
 * Observer plugin: two views over data produced by the standalone core.
 *
 * The core (D:\Tools\Observer\observer.py) runs with or without DSH; this
 * plugin only spawns it, reads STATUS.yaml through it and shows reports.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const OBSERVER = process.env.DSH_OBSERVER_PY || 'D:\\Tools\\Observer\\observer.py'
const REPORTS = process.env.DSH_OBSERVER_REPORTS || 'D:\\Projects\\miishka-redesign\\library\\personal_reports'
const PYTHON = process.env.DSH_OBSERVER_PYTHON
  || 'C:\\Users\\admin\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe'

export const name = 'miishka-dsh-observer'
export const inject = ['webServer', 'tools']

const BRIDGE = process.env.DSH_OBSERVER_BRIDGE || 'http://127.0.0.1:8097'

async function bridgeGet(path) {
  try {
    const response = await fetch(BRIDGE + path, { signal: AbortSignal.timeout(120000) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) return { ok: false, code: response.status, error: data.error || `HTTP ${response.status}`, data }
    return { ok: true, code: response.status, data }
  } catch {
    return null
  }
}

function spawnCore(args) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, [OBSERVER, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => resolve({ ok: false, code: -1, error: error.message }))
    child.on('exit', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop() || ''
      try {
        resolve({ ok: code === 0, code, data: JSON.parse(line) })
      } catch {
        resolve({ ok: false, code, error: (err || out || 'пустой ответ ядра').slice(0, 400) })
      }
    })
  })
}

async function runCore(args) {
  const viaBridge = args.includes('--projects') ? '/projects'
    : args.includes('--report') ? '/run'
    : args.includes('--json') ? '/report'
    : null
  if (viaBridge) {
    const result = await bridgeGet(viaBridge)
    if (result) {
      if (viaBridge === '/projects') return { ok: true, code: 200, data: result.data }
      if (viaBridge === '/run') return { ok: true, code: 200, data: result.data.report }
      return { ok: true, code: 200, data: result.data.report }
    }
  }
  return spawnCore(args)
}

function reportDates() {
  if (!existsSync(REPORTS)) return []
  return readdirSync(REPORTS)
    .filter((name) => /^observer_\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .map((name) => name.slice(9, 19))
    .sort()
    .reverse()
}

function readReport(date) {
  const file = join(REPORTS, `observer_${date}.json`)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/observer',
    auth: 'required',
    handler: async (req, res) => {
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://local')
        if (req.method === 'GET' && url.pathname === '/observer/projects') {
          const result = await runCore(['--projects'])
          send(result.ok ? 200 : 500, result.ok ? { ok: true, ...result.data } : { ok: false, error: result.error, code: result.code })
          return
        }
        if (req.method === 'GET' && url.pathname === '/observer/today') {
          const result = await bridgeGet('/today')
          if (!result) { send(500, { ok: false, error: 'мост не отвечает' }); return }
          let rub = null
          try {
            const origin = ctx.webServer.getOrigin()
            const response = await fetch(origin + '/usage-meter/report?days=1', { signal: AbortSignal.timeout(8000) })
            if (response.ok) {
              const data = await response.json()
              rub = data && data.total ? data.total.rub ?? null : null
            }
          } catch {
            rub = null
          }
          let counters = null
          try {
            const extra = await bridgeGet('/usage-counters')
            if (extra) counters = extra.data
          } catch {
            counters = null
          }
          send(200, { ...result.data, rub, counters })
          return
        }
        if (req.method === 'GET' && url.pathname === '/observer/history') {
          send(200, { ok: true, dates: reportDates().slice(0, 30) })
          return
        }
        if (req.method === 'GET' && url.pathname === '/observer/report') {
          const date = url.searchParams.get('date') || reportDates()[0]
          const report = date ? readReport(date) : null
          send(report ? 200 : 404, report ? { ok: true, date, report } : { ok: false, error: 'отчёт не найден', date })
          return
        }
        if (req.method === 'GET' && url.pathname === '/observer/status') {
          const project = url.searchParams.get('project') || ''
          const result = await runCore(['--projects'])
          if (!result.ok) { send(500, { ok: false, error: result.error, code: result.code }); return }
          const row = (result.data.projects || []).find((item) => item.project === project)
          if (!row || !row.statusFile) { send(404, { ok: false, error: 'STATUS.yaml не найден' }); return }
          try {
            send(200, { ok: true, path: row.statusFile, content: readFileSync(row.statusFile, 'utf8') })
          } catch (error) {
            send(404, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
          return
        }
        if (req.method === 'POST' && url.pathname === '/observer/run') {
          const result = await runCore(['--check', '--report', '--json'])
          send(result.ok ? 200 : 500, result.ok ? { ok: true, report: result.data } : { ok: false, error: result.error, code: result.code })
          return
        }
        send(404, { ok: false, error: 'not found' })
      } catch (error) {
        send(500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'observer_report',
    description: 'Run the observer checks and return the current findings summary.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, render: (_a, v) => [{ type: 'text', text: v.text }] },
    async execute() {
      const result = await runCore(['--check', '--json'])
      if (!result.ok) return { text: 'Ошибка ядра: ' + (result.error || 'код ' + result.code) }
      const data = result.data
      const head = `находок ${data.counts.total} · детерминированных ${data.counts.deterministic} · ` +
        `критичных ${data.counts.critical} · ${data.seconds} с`
      const lines = data.findings.slice(0, 10).map((f) => `[${f.kind}] ${f.severity}: ${f.title} — ${f.source}`)
      return { text: [head, ...lines].join('\n') }
    },
  }))
}
