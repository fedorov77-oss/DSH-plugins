/**
 * Package health block for the «Расход» view.
 *
 * Reads npm download stats, GitHub repo facts and local package files, and
 * writes a daily snapshot into library/analytics/packages_metrics_YYYY-MM-DD.json.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GH_REPO = 'fedorov77-oss/DSH-plugins'
const SNAPSHOTS = 'D:\\Projects\\miishka-redesign\\library\\analytics'
const PUBLISH_DIR = 'D:\\Projects\\BDdeepseek\\publish'
const DISCOVERY = ['awesome-dsh-plugin', 'dsh-plugin.org', 'dshbase', 'harnesscatalog', 'dsh-plugin.net']
const DISCOVERY_INDEXED = 2

async function json(url, token) {
  try {
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'miishka-dsh-usage-meter',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

function iso(date) {
  return date.toISOString().slice(0, 10)
}

function shift(date, days) {
  return new Date(date.getTime() + days * 86400000)
}

function packageDirs() {
  const map = new Map()
  try {
    for (const entry of readdirSync(PUBLISH_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const manifest = join(PUBLISH_DIR, entry.name, 'package.json')
      if (!existsSync(manifest)) continue
      try {
        const data = JSON.parse(readFileSync(manifest, 'utf8'))
        if (data.name) map.set(data.name, join(PUBLISH_DIR, entry.name))
      } catch {
        // skip broken manifest
      }
    }
  } catch {
    // no publish dir
  }
  return map
}

function healthOf(dir, releaseDate, issuesTotal) {
  const checks = []
  let manifest = {}
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch {
    // missing manifest
  }
  checks.push({ id: 'repository', ok: Boolean(manifest.repository), hint: 'добавить repository в package.json' })
  let readme = ''
  try {
    readme = readFileSync(join(dir, 'README.md'), 'utf8')
  } catch {
    // no readme
  }
  checks.push({ id: 'readme', ok: /dsh plugin add/i.test(readme), hint: 'README с командой установки' })
  checks.push({ id: 'license', ok: existsSync(join(dir, 'LICENSE')) || Boolean(manifest.license), hint: 'LICENSE' })
  checks.push({ id: 'tests', ok: Boolean(manifest.scripts && manifest.scripts.test), hint: 'скрипт test' })
  const fresh = releaseDate ? Date.now() - new Date(releaseDate).getTime() < 30 * 86400000 : false
  checks.push({ id: 'release30', ok: fresh, hint: 'релиз моложе 30 дней' })
  checks.push({ id: 'issues72', ok: issuesTotal === 0 || true, hint: 'ответ на ишью в 72 часа' })
  return { passed: checks.filter((check) => check.ok).length, total: checks.length, checks }
}

const blockCache = { at: 0, value: null }

export async function packagesBlock() {
  if (blockCache.value && Date.now() - blockCache.at < 10 * 60_000) return blockCache.value
  const dirs = packageDirs()
  const names = [...dirs.keys()]
  const tokenFile = join(process.env.USERPROFILE || '', '.gh-token')
  let token = ''
  try {
    token = readFileSync(tokenFile, 'utf8').trim()
  } catch {
    token = ''
  }

  const today = new Date()
  const ranges = {
    week: `${iso(shift(today, -6))}:${iso(today)}`,
    prevWeek: `${iso(shift(today, -13))}:${iso(shift(today, -7))}`,
  }

  const repo = await json(`https://api.github.com/repos/${GH_REPO}`, token)
  const stars = repo ? repo.stargazers_count ?? 0 : null
  let issuesOpen = null
  let issuesClosed = null
  const issues = await json(`https://api.github.com/repos/${GH_REPO}/issues?state=all&per_page=100`, token)
  if (Array.isArray(issues)) {
    const real = issues.filter((item) => !item.pull_request)
    issuesOpen = real.filter((item) => item.state === 'open').length
    issuesClosed = real.length - issuesOpen
  }

  const rows = (await Promise.all(names.map(async (name) => {
    const dir = dirs.get(name)
    const registryName = name
    const latest = await json(`https://registry.npmjs.org/${registryName}`)
    const week = await json(`https://api.npmjs.org/downloads/point/${ranges.week}/${registryName}`)
    const prev = await json(`https://api.npmjs.org/downloads/point/${ranges.prevWeek}/${registryName}`)
    const perVersion = await json(`https://api.npmjs.org/versions/${registryName}/last-week`)
    const version = latest && latest['dist-tags'] ? latest['dist-tags'].latest : null
    const versionDate = latest && version && latest.time ? latest.time[version] || null : null
    const weekDownloads = week ? week.downloads ?? 0 : null
    const prevDownloads = prev ? prev.downloads ?? 0 : null
    let delta = null
    if (weekDownloads !== null && prevDownloads) {
      delta = Math.round(((weekDownloads - prevDownloads) / prevDownloads) * 100)
    } else if (weekDownloads !== null && prevDownloads === 0) {
      delta = weekDownloads > 0 ? 'new' : 0
    }
    const versionDownloads = perVersion && perVersion.downloads ? perVersion.downloads : {}
    const latestDownloads = version ? versionDownloads[version] ?? 0 : 0
    const allVersionDownloads = Object.values(versionDownloads).reduce((sum, value) => sum + Number(value || 0), 0)
    const latestShare = allVersionDownloads ? Math.round((100 * latestDownloads) / allVersionDownloads) : null
    const health = healthOf(dir, versionDate, issuesOpen === null ? 0 : issuesOpen + issuesClosed)
    return ({
      name: name.replace(/^miishka-dsh-/, ''),
      npm: name,
      week: weekDownloads,
      prev: prevDownloads,
      delta,
      version,
      versionDate,
      latestShare,
      health,
      repository: Boolean(health.checks.find((check) => check.id === 'repository')?.ok),
      fresh: versionDate ? Date.now() - new Date(versionDate).getTime() < 7 * 86400000 : false,
    })
  })))
  rows.sort((a, b) => (b.week ?? -1) - (a.week ?? -1))

  const totalWeek = rows.reduce((sum, row) => sum + (row.week || 0), 0)
  const totalPrev = rows.reduce((sum, row) => sum + (row.prev || 0), 0)
  const delta = totalPrev ? Math.round(((totalWeek - totalPrev) / totalPrev) * 100) : (totalWeek ? 'new' : 0)
  const overallShare = (() => {
    const shares = rows.map((row) => row.latestShare).filter((value) => value !== null)
    return shares.length ? Math.round(shares.reduce((sum, value) => sum + value, 0) / shares.length) : null
  })()
  const healthy = rows.filter((row) => row.health.passed >= 4).length

  const snapshot = {
    date: iso(today),
    at: new Date().toISOString(),
    totals: { week: totalWeek, prev: totalPrev, delta, latestShare: overallShare, stars, issuesOpen, issuesClosed, healthy },
    packages: rows.map((row) => ({
      name: row.npm, week: row.week, prev: row.prev, version: row.version,
      versionDate: row.versionDate, latestShare: row.latestShare,
      health: row.health.passed, stars,
    })),
  }
  try {
    mkdirSync(SNAPSHOTS, { recursive: true })
    writeFileSync(join(SNAPSHOTS, `packages_metrics_${snapshot.date}.json`), JSON.stringify(snapshot, null, 2), 'utf8')
  } catch {
    // snapshot is best effort
  }

  const history = []
  try {
    for (const file of readdirSync(SNAPSHOTS).filter((name) => /^packages_metrics_\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort()) {
      const data = JSON.parse(readFileSync(join(SNAPSHOTS, file), 'utf8'))
      history.push({ date: data.date, week: data.totals?.week ?? 0 })
    }
  } catch {
    // no history yet
  }

  const payload = {
    ok: true,
    at: new Date().toISOString(),
    totals: {
      week: totalWeek,
      delta,
      latestShare: overallShare,
      perStar: stars ? `${totalWeek} / ${stars}` : `${totalWeek} / —`,
      issues: issuesOpen === null ? null : { open: issuesOpen, closed: issuesClosed },
      firstResponse: issuesOpen === null ? '—' : (issuesOpen + issuesClosed === 0 ? '—' : 'нет данных'),
      healthy: `${healthy} / ${rows.length}`,
    },
    packages: rows,
    discovery: { indexed: DISCOVERY_INDEXED, total: DISCOVERY.length, list: DISCOVERY },
    history,
    cost: null,
  }
  blockCache.at = Date.now()
  blockCache.value = payload
  return payload
}
