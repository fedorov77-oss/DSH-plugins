/**
 * Local SearXNG search provider for DSH.
 *
 * Registers a `searxng` search provider backed by the local SearXNG instance
 * (default http://127.0.0.1:8080) and returns its JSON results as DSH sources.
 * Requires `web.searchProvider: searxng` in the profile patch layer.
 */
const DEFAULT_BASE = 'http://127.0.0.1:8080'

export const name = 'dsh-searxng-search'
export const inject = ['web']

/**
 * Query SearXNG and normalize its JSON reply.
 * Exported so it can be exercised without a DSH context.
 */
export async function searchSearxng(baseUrl, query, maxResults = 8, language = 'ru', signal) {
  const url = new URL(String(baseUrl).replace(/\/+$/, '') + '/search')
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  url.searchParams.set('language', language)

  const timeout = AbortSignal.timeout(20_000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(url, {
    signal: combined,
    headers: { accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`SearXNG answered ${response.status}`)
  }
  const type = response.headers.get('content-type') || ''
  if (!type.includes('json')) {
    throw new Error('SearXNG did not return JSON (format=json must be enabled)')
  }

  const data = await response.json()
  const results = Array.isArray(data.results) ? data.results : []
  const limit = Math.max(1, Math.min(Number(maxResults) || 8, 20))

  const sources = results.slice(0, limit).map((item) => {
    const source = {
      url: String(item.url || ''),
      title: item.title ? String(item.title) : undefined,
      snippet: item.content ? String(item.content) : undefined,
    }
    if (item.publishedDate) source.publishedAt = String(item.publishedDate)
    return source
  }).filter((source) => source.url)

  const content = sources
    .map((source, index) => {
      const head = source.title || source.url
      const body = source.snippet ? `\n${source.snippet}` : ''
      return `[${index + 1}] ${head}\n${source.url}${body}`
    })
    .join('\n\n')

  return {
    content: content || undefined,
    sources,
    truncated: results.length > sources.length,
  }
}

export function apply(ctx, config = {}) {
  const baseUrl = String(config.baseUrl || process.env.SEARXNG_URL || DEFAULT_BASE)
  const language = String(config.language || 'ru')

  ctx.effect(() => ctx.web.registerSearchProvider({
    id: 'searxng',
    title: 'SearXNG (local)',
    description: 'Local meta-search at ' + baseUrl,
    available() {
      return true
    },
    async search(request, signal) {
      return searchSearxng(baseUrl, String(request.query || ''), request.maxResults, language, signal)
    },
  }))
}
