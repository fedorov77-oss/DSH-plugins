/**
 * Host half: health check for the local CRM app.
 *
 * The FastAPI process cannot be started from the desktop app (child processes
 * are blocked), so the app is started by start-stack and this route only
 * reports whether it answers.
 */
const DEFAULT_URL = 'http://127.0.0.1:8002'

export const name = 'miishka-dsh-crm'
export const inject = ['webServer']

export function apply(ctx, config = {}) {
  const base = String(config.url || DEFAULT_URL)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/crm/status',
    auth: 'required',
    handler: async (req, res) => {
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      try {
        const response = await fetch(base + '/health', { signal: AbortSignal.timeout(4000) })
        if (!response.ok) { send(503, { ok: false, error: `CRM ответила ${response.status}` }); return }
        const data = await response.json()
        send(200, { ok: true, url: base, db: data.db, at: data.at })
      } catch {
        send(503, { ok: false, error: 'приложение не запущено', url: base })
      }
    },
  }))
}
