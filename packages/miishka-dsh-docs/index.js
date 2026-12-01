/**
 * Documents plugin: read, inspect, convert and OCR files for the agent.
 *
 * The heavy lifting lives in worker.py (python-docx, openpyxl, python-pptx,
 * pypdf). This half only validates arguments, spawns the worker and formats
 * the answer. Sources are never modified; outputs go to ~/.dsh/tmp/dsh-docs.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKER = join(HERE, 'worker.py')
const PYTHON = process.env.DSH_DOCS_PYTHON
  || 'C:\\Users\\admin\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe'

export const name = 'miishka-dsh-docs'
export const inject = ['tools']

const BRIDGE = process.env.DSH_DOCS_BRIDGE || 'http://127.0.0.1:8096'

async function bridgeCall(command, target, flags = {}) {
  try {
    const response = await fetch(`${BRIDGE}/${command}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target, to: flags.to, lang: flags.lang }),
      signal: AbortSignal.timeout(180000),
    })
    return await response.json()
  } catch {
    return null
  }
}

function spawnWorker(command, target, flags = {}) {
  return new Promise((resolve) => {
    const args = [WORKER, command, target]
    for (const [key, value] of Object.entries(flags)) {
      if (value !== undefined && value !== null && value !== '') args.push(`--${key}`, String(value))
    }
    const child = spawn(PYTHON, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => resolve({ ok: false, error: 'не запустился python: ' + error.message }))
    child.on('exit', () => {
      const line = out.trim().split('\n').filter(Boolean).pop() || ''
      try {
        resolve(JSON.parse(line))
      } catch {
        resolve({ ok: false, error: (err || out || 'пустой ответ воркера').slice(0, 400) })
      }
    })
  })
}

async function runWorker(command, target, flags = {}) {
  const viaBridge = await bridgeCall(command, target, flags)
  if (viaBridge && typeof viaBridge === 'object') return viaBridge
  return spawnWorker(command, target, flags)
}

function header(result) {
  const meta = result.meta || {}
  const bits = []
  if (meta.path) bits.push(meta.path)
  if (meta.size) bits.push(`${(meta.size / 1024).toFixed(1)} КБ`)
  if (meta.pages) bits.push(`страниц ${meta.pages}`)
  if (meta.sheets) bits.push(`листов ${Array.isArray(meta.sheets) ? meta.sheets.length : meta.sheets}`)
  if (meta.slides) bits.push(`слайдов ${meta.slides}`)
  if (meta.sha256) bits.push('sha256 ' + meta.sha256.slice(0, 12))
  if (result.seconds !== undefined) bits.push(`${result.seconds} с`)
  return bits.join(' · ')
}

function textOut(result, body) {
  const lines = []
  const head = header(result)
  if (head) lines.push(head)
  if (body) lines.push(body)
  if (Array.isArray(result.warnings) && result.warnings.length) {
    lines.push('Предупреждения: ' + result.warnings.join('; '))
  }
  return lines.join('\n\n')
}

const output = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  render: (_a, v) => [{ type: 'text', text: v.text }],
}

export function apply(ctx) {
  const tool = (definition) => ctx.effect(() => ctx.tools.register(definition))

  tool({
    name: 'doc_read',
    description: 'Read a document as markdown: DOCX, XLSX, PPTX, PDF, CSV, HTML, MD, TXT. Accepts an absolute path or an attachmentId (sha256:...).',
    parameters: {
      type: 'object',
      properties: { target: { type: 'string', description: 'Absolute path or sha256:<hex> attachment id' } },
      required: ['target'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const result = await runWorker('read', String(args.target || ''))
      if (!result.ok) return { text: 'Ошибка: ' + (result.error || 'неизвестная') }
      return { text: textOut(result, result.content) }
    },
  })

  tool({
    name: 'doc_meta',
    description: 'Inspect a document without reading its contents: type, size, pages or sheets, author, date.',
    parameters: {
      type: 'object',
      properties: { target: { type: 'string' } },
      required: ['target'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const result = await runWorker('meta', String(args.target || ''))
      if (!result.ok) return { text: 'Ошибка: ' + (result.error || 'неизвестная') }
      return { text: textOut(result, Object.entries(result.meta || {}).map(([k, v]) => `${k}: ${v}`).join('\n')) }
    },
  })

  tool({
    name: 'doc_convert',
    description: 'Convert a document into the plugin temp directory: md→docx, md→pdf, docx→pdf, xlsx→csv. Sources are never modified.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        to: { type: 'string', enum: ['docx', 'pdf', 'csv'] },
      },
      required: ['target', 'to'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const result = await runWorker('convert', String(args.target || ''), { to: args.to })
      if (!result.ok) return { text: 'Ошибка: ' + (result.error || 'неизвестная') }
      return { text: textOut(result, 'Готово: ' + result.path) }
    },
  })

  tool({
    name: 'img_ocr',
    description: 'OCR an image or PDF through tesseract. Returns text and mean confidence; fails explicitly when tesseract is missing.',
    parameters: {
      type: 'object',
      properties: { target: { type: 'string' }, lang: { type: 'string', description: 'tesseract languages, default rus+eng' } },
      required: ['target'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const result = await runWorker('ocr', String(args.target || ''), { lang: args.lang })
      if (!result.ok) return { text: 'Ошибка: ' + (result.error || 'неизвестная') }
      const confidence = result.confidence === null || result.confidence === undefined
        ? 'уверенность: нет данных'
        : `средняя уверенность: ${(result.confidence * 100).toFixed(1)}%`
      return { text: textOut(result, result.content + '\n\n' + confidence) }
    },
  })
}
