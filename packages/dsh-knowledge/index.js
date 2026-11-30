/**
 * DSH knowledge search: talks to the local DSHRAG service (127.0.0.1:8092)
 * and returns cited fragments with project and file paths.
 */
const BASE = process.env.DSHRAG_URL || 'http://127.0.0.1:8092'

export const name = 'dsh-knowledge'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'knowledge_search',
    description: 'Search the DSH-wide knowledge index over all projects (library, brain, redesign, docs) and return cited fragments with file paths.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for. Natural language or keywords.' },
        project: { type: 'string', description: 'Optional project label, e.g. bddeepseek, miishka-redesign, brain-system, dosie-miishka, fedorov-consulting, guitar-battle, event-agency.' },
        k: { type: 'number', description: 'How many fragments to return, 1-20. Defaults to 8.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args) {
      const url = new URL(BASE + '/search')
      url.searchParams.set('q', String(args.query || ''))
      if (args.project) url.searchParams.set('project', String(args.project))
      url.searchParams.set('k', String(args.k ?? 8))
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
        if (!response.ok) return { text: `Индекс ответил ${response.status}.` }
        const data = await response.json()
        const results = Array.isArray(data.results) ? data.results : []
        if (!results.length) return { text: 'Ничего не найдено.' }
        const lines = results.map((item, index) => {
          const head = `[S${index + 1}] ${item.title || item.path} (${item.project})`
          const body = (item.snippet || '').replace(/\s+/g, ' ').slice(0, 400)
          return `${head}\n${item.path}\n${body}`
        })
        return { text: lines.join('\n\n') }
      } catch (error) {
        return { text: 'DSHRAG недоступен: ' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  }))
}
