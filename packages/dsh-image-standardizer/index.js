import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PYTHON = process.env.DSH_PYTHON
  || 'C:\\Users\\admin\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe'
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scripts', 'standardize.py')

function runPython(payload, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [SCRIPT, JSON.stringify(payload)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let out = ''
    let err = ''
    const onAbort = () => child.kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      if (code !== 0) return reject(new Error(err.trim() || `standardize.py exited ${code}`))
      try { resolve(JSON.parse(out)) } catch (e) { reject(new Error(`Bad JSON from standardize.py: ${out.slice(0, 500)}`)) }
    })
  })
}

async function runApi(files, args, signal) {
  const url = process.env.IMAGE_API_URL || 'https://api.openai.com/v1/images/edits'
  const key = process.env.IMAGE_API_KEY
  const model = process.env.IMAGE_MODEL || 'gpt-image-1'
  const prompt = args.prompt || `Replace only the background with a solid ${args.background} color. Preserve the person's face, skin, hair, clothing and pose exactly. No border, no text, no gradient.`
  const outputs = []
  for (const file of files) {
    const buf = await readFile(file)
    const fd = new FormData()
    fd.append('model', model)
    fd.append('image', new Blob([buf], { type: 'image/jpeg' }), path.basename(file))
    fd.append('prompt', prompt)
    fd.append('size', args.size === 1024 ? '1024x1024' : `${args.size}x${args.size}`)
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: fd,
      signal,
    })
    if (!res.ok) throw new Error(`Image API ${res.status}: ${(await res.text()).slice(0, 500)}`)
    const data = await res.json()
    const b64 = data?.data?.[0]?.b64_json
    if (!b64) throw new Error('Image API returned no b64_json')
    const out = path.join(args.outputDir, `standardized-${path.basename(file).replace(/\.[^.]+$/, '')}.jpg`)
    await writeFile(out, Buffer.from(b64, 'base64'))
    outputs.push(out)
  }
  return { provider: 'api', outputs }
}

export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register({
    name: 'image_standardize',
    description: 'Batch-standardize 1–3 portrait images: replace the background with one color, preserve the face, and write square JPEGs. Uses the paid image-edit API when IMAGE_API_KEY and IMAGE_API_URL are set; otherwise uses a local background-removal fallback.',
    parameters: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Absolute paths to 1–3 source images (JPG/PNG/WebP).',
        },
        outputDir: {
          type: 'string',
          description: 'Absolute directory for the standardized JPEG files.',
        },
        background: {
          type: 'string',
          description: 'Background hex color. Defaults to #DFE5F1.',
        },
        size: {
          type: 'number',
          description: 'Square output size in pixels. Defaults to 1024.',
        },
        prompt: {
          type: 'string',
          description: 'Optional API prompt. Must preserve identity and change only the background.',
        },
      },
      required: ['files', 'outputDir'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          provider: { type: 'string' },
          outputs: { type: 'array', items: { type: 'string' } },
          background: { type: 'string' },
          size: { type: 'number' },
        },
        required: ['provider', 'outputs', 'background', 'size'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: `${value.provider}: ${value.outputs.length} file(s)\n${value.outputs.join('\n')}\nbackground ${value.background}, ${value.size}×${value.size}`,
      }],
    },
    async execute(args, exec) {
      if (!Array.isArray(args.files) || args.files.length < 1 || args.files.length > 3) {
        throw new Error('files must contain 1–3 absolute paths')
      }
      const outputDir = path.resolve(args.outputDir)
      await mkdir(outputDir, { recursive: true })
      const background = (args.background || '#DFE5F1').toUpperCase()
      const size = Number(args.size || 1024)
      if (!Number.isInteger(size) || size < 256 || size > 2048) throw new Error('size must be an integer 256–2048')
      const files = args.files.map((f) => path.resolve(f))
      const useApi = Boolean(process.env.IMAGE_API_KEY && process.env.IMAGE_API_URL)
      const result = useApi
        ? await runApi(files, { outputDir, background, size, prompt: args.prompt }, exec.signal)
        : await runPython({ files, outputDir, background, size }, exec.signal)
      return { ...result, background, size }
    },
  })
}
