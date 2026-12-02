/**
 * Publication pipeline for DSH: drafts, human approval, scheduling, publishing
 * to Telegram and VK, plus statistics.
 *
 * Rules enforced here, not in the UI:
 *   - a client can never set the status through /publisher/save;
 *   - only /publisher/approve (human) moves a post to `approved`;
 *   - the agent may create, edit, request approval, publish approved posts;
 *   - editing an approved post returns it to `draft`;
 *   - delete archives the record instead of dropping it.
 *
 * Channels and tokens live outside the repo:
 *   %USERPROFILE%\.dsh\publisher\channels.json
 * Posts live in %USERPROFILE%\.dsh\publisher\posts.json
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, createReadStream } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

const DIR = join(homedir(), '.dsh', 'publisher')
const POSTS = join(DIR, 'posts.json')
const CHANNELS = join(DIR, 'channels.json')
const MEDIA = join(DIR, 'media')
const VK_VERSION = '5.199'
const TG_TEXT_LIMIT = 4096
const TG_CAPTION_LIMIT = 1024
const MAX_PHOTOS = 10
const MAX_PHOTO_BYTES = 10 * 1024 * 1024

export const name = 'dsh-publisher'
export const inject = ['tools', 'webServer']

const publishing = new Set()

function ensureDir() { mkdirSync(DIR, { recursive: true }); mkdirSync(MEDIA, { recursive: true }) }

function saveMedia(name, base64) {
  ensureDir()
  const safe = String(name || 'image.jpg').replace(/[^\w.\-]+/g, '_')
  const file = join(MEDIA, `${Date.now()}-${safe}`)
  writeFileSync(file, Buffer.from(base64, 'base64'))
  return file
}

function mimeFor(file) {
  const lower = String(file).toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/jpeg'
}

function insideMedia(file) {
  const rel = relative(resolve(MEDIA), resolve(file))
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

function tgFormat(text) {
  let out = escapeHtml(text)
  out = out.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
  return out
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function validateMedia(list) {
  const media = Array.isArray(list) ? list : []
  if (media.length > MAX_PHOTOS) throw new Error(`фото ${media.length}, максимум ${MAX_PHOTOS}`)
  for (const file of media) {
    if (typeof file !== 'string' || !file.trim()) throw new Error('пустой путь к фото')
    if (!existsSync(file)) throw new Error(`файл не найден: ${file}`)
    const stat = statSync(file)
    if (!stat.isFile()) throw new Error(`не файл: ${file}`)
    if (stat.size > MAX_PHOTO_BYTES) throw new Error(`файл больше 10 МБ: ${basename(file)}`)
  }
  return media
}

async function postMultipart(url, build) {
  const form = new FormData()
  await build(form)
  const response = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) })
  return response.json()
}

async function tgSendText(token, chat, text) {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text: tgFormat(text), parse_mode: 'HTML', disable_web_page_preview: false }),
    signal: AbortSignal.timeout(20_000),
  })
  const data = await response.json()
  if (!data.ok) throw new Error('Telegram: ' + (data.description || 'ошибка'))
  return String(data.result.message_id)
}

async function publishTelegram(channel, post) {
  const token = channel.token || process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('нет токена Telegram')
  const media = validateMedia(post.media)
  const text = String(post.body || '')
  if (text.length > TG_TEXT_LIMIT) throw new Error(`текст ${text.length} символов, лимит ${TG_TEXT_LIMIT}`)

  if (!media.length) return tgSendText(token, channel.target, text)

  const longText = text.length > TG_CAPTION_LIMIT
  const caption = longText ? '' : tgFormat(text)
  let messageId

  if (media.length === 1) {
    const data = await postMultipart(`https://api.telegram.org/bot${token}/sendPhoto`, async (form) => {
      form.append('chat_id', channel.target)
      if (caption) form.append('caption', caption)
      form.append('photo', new Blob([readFileSync(media[0])], { type: mimeFor(media[0]) }), basename(media[0]))
    })
    if (!data.ok) throw new Error('Telegram: ' + (data.description || 'ошибка'))
    messageId = String(data.result.message_id)
  } else {
    const mediaJson = media.map((file, index) => ({
      type: 'photo',
      media: `attach://file${index}`,
      ...(index === 0 && caption ? { caption } : {}),
    }))
    const data = await postMultipart(`https://api.telegram.org/bot${token}/sendMediaGroup`, async (form) => {
      form.append('chat_id', channel.target)
      form.append('media', JSON.stringify(mediaJson))
      media.forEach((file, index) => {
        form.append(`file${index}`, new Blob([readFileSync(file)], { type: mimeFor(file) }), basename(file))
      })
    })
    if (!data.ok) throw new Error('Telegram: ' + (data.description || 'ошибка'))
    messageId = String((data.result && data.result[0] && data.result[0].message_id) || 'album')
  }

  if (longText) {
    const extra = await tgSendText(token, channel.target, text)
    return `${messageId}+${extra}`
  }
  return messageId
}

async function vkUploadPhotos(channel, token, media) {
  const groupId = String(channel.target).replace('-', '')
  const attachments = []
  for (const file of media) {
    const upload = await fetch(`https://api.vk.com/method/photos.getWallUploadServer?group_id=${groupId}&access_token=${token}&v=${VK_VERSION}`, { signal: AbortSignal.timeout(30_000) })
    const uploadData = await upload.json()
    if (!uploadData.response) throw new Error('VK upload server: ' + (uploadData.error?.error_msg || 'ошибка'))
    const saved = await postMultipart(uploadData.response.upload_url, async (form) => {
      form.append('photo', new Blob([readFileSync(file)], { type: mimeFor(file) }), basename(file))
    })
    const params = new URLSearchParams({
      group_id: groupId,
      server: String(saved.server),
      photo: String(saved.photo),
      hash: String(saved.hash),
      access_token: token,
      v: VK_VERSION,
    })
    const savedResponse = await fetch('https://api.vk.com/method/photos.saveWallPhoto?' + params.toString(), { signal: AbortSignal.timeout(30_000) })
    const savedData = await savedResponse.json()
    const item = savedData.response && savedData.response[0]
    if (item) attachments.push(`photo${item.owner_id}_${item.id}`)
  }
  return attachments.join(',')
}

async function publishMax(channel, post) {
  const token = channel.token || process.env.MAX_BOT_TOKEN
  if (!token) throw new Error('нет токена MAX')
  const text = String(post.body || '').slice(0, 4000)
  if (!text.trim()) throw new Error('MAX: пустой текст')
  const response = await fetch(`https://platform-api2.max.ru/messages?chat_id=${encodeURIComponent(channel.target)}`, {
    method: 'POST',
    headers: { authorization: token, 'content-type': 'application/json' },
    body: JSON.stringify({ text, format: 'markdown', notify: true }),
    signal: AbortSignal.timeout(30_000),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error('MAX: ' + (data.message || `HTTP ${response.status}`))
  return String((data.message && data.message.mid) || 'max')
}


async function publishInstagram(channel, post) {
  const token = channel.token
  if (!token) throw new Error('нет токена Instagram')
  throw new Error('Instagram: нужна публичная ссылка на изображение; локальные файлы Graph API не принимает')
}


async function publishVk(channel, post) {
  const token = channel.token || process.env.VK_ACCESS_TOKEN
  if (!token) throw new Error('нет токена VK')
  const media = validateMedia(post.media)
  const attachments = media.length ? await vkUploadPhotos(channel, token, media) : ''
  const params = new URLSearchParams({
    owner_id: String(channel.target),
    from_group: '1',
    message: post.body,
    access_token: token,
    v: VK_VERSION,
    ...(attachments ? { attachments } : {}),
  })
  const response = await fetch('https://api.vk.com/method/wall.post', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(60_000),
  })
  const data = await response.json()
  if (data.error) throw new Error('VK: ' + (data.error.error_msg || 'ошибка'))
  return String(data.response.post_id)
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { return fallback }
}

function writeJson(file, data) {
  ensureDir()
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  writeFileSync(file, readFileSync(tmp))
}

function loadPosts() { return readJson(POSTS, { posts: [] }) }
function savePosts(data) { writeJson(POSTS, data) }
function loadChannels() { return readJson(CHANNELS, { channels: [] }) }
function channelOf(id) { return (loadChannels().channels || []).find((c) => c.id === id) || null }

function pushEvent(post, action, extra = {}) {
  const history = Array.isArray(post.history) ? post.history : []
  const actor = extra.actor || 'agent'
  const { actor: _a, ...rest } = extra
  history.push({
    at: Date.now(),
    action,
    actor,
    by: actor === 'human' ? (process.env.USERNAME || 'user') : 'agent',
    ...rest,
  })
  post.history = history.slice(-100)
}

function contentChanged(post, input) {
  if (input.title !== undefined && String(input.title).trim() !== post.title) return true
  if (input.body !== undefined && String(input.body) !== post.body) return true
  if (input.channel !== undefined && String(input.channel) !== post.channel) return true
  if (input.media !== undefined && JSON.stringify(input.media) !== JSON.stringify(post.media)) return true
  if (input.scheduledAt !== undefined && (input.scheduledAt ?? null) !== (post.scheduledAt ?? null)) return true
  return false
}

function normalizePost(input, existing) {
  const now = Date.now()
  const base = existing || {
    id: `post-${now}-${Math.random().toString(36).slice(2, 7)}`,
    status: 'draft',
    createdAt: now,
    publishedAt: null,
    externalId: null,
    error: null,
    stats: null,
    media: [],
    history: [],
    scheduledAt: null,
    title: '',
    body: '',
    channel: '',
  }
  const next = {
    ...base,
    title: String(input.title ?? base.title ?? '').trim(),
    body: String(input.body ?? base.body ?? ''),
    channel: String(input.channel ?? base.channel ?? ''),
    scheduledAt: input.scheduledAt !== undefined ? (input.scheduledAt ?? null) : (base.scheduledAt ?? null),
    media: input.media !== undefined ? (Array.isArray(input.media) ? input.media : []) : (base.media || []),
    history: base.history || [],
    updatedAt: now,
    error: null,
  }
  // status is owned by the server: drafts stay drafts, approved edits fall back to draft
  if (!existing) next.status = 'draft'
  else if (existing.status === 'approved' && contentChanged(existing, input)) next.status = 'draft'
  else if (existing.status === 'failed') next.status = 'draft'
  else next.status = existing.status
  return next
}

async function statsFor(channel, post) {
  const token = channel.token
  try {
    if (channel.platform === 'vk' && post.externalId) {
      const params = new URLSearchParams({
        posts: `${channel.target}_${post.externalId}`,
        access_token: token,
        v: VK_VERSION,
      })
      const response = await fetch('https://api.vk.com/method/wall.getById?' + params.toString(), { signal: AbortSignal.timeout(15000) })
      const data = await response.json()
      const item = data.response && data.response[0]
      if (item) return { at: Date.now(), views: item.views?.count ?? null, likes: item.likes?.count ?? null, reposts: item.reposts?.count ?? null }
    }
    if (channel.platform === 'telegram') {
      const response = await fetch(`https://api.telegram.org/bot${token}/getChatMemberCount?chat_id=${encodeURIComponent(channel.target)}`, { signal: AbortSignal.timeout(15000) })
      const data = await response.json()
      if (data.ok) return { at: Date.now(), subscribers: data.result, views: null, likes: null, reposts: null }
    }
  } catch {
    // stats are best effort
  }
  return null
}

async function checkChannel(channel) {
  const token = channel.token
  if (!token) return { ok: false, error: 'токен не заполнен' }
  try {
    if (channel.platform === 'telegram') {
      const me = await (await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15000) })).json()
      if (!me.ok) return { ok: false, error: 'токен бота: ' + (me.description || 'ошибка') }
      const chat = await (await fetch(`https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(channel.target)}`, { signal: AbortSignal.timeout(15000) })).json()
      if (!chat.ok) return { ok: false, error: 'канал: ' + (chat.description || 'ошибка') }
      return { ok: true, detail: `бот @${me.result.username} · канал ${chat.result.title || chat.result.username}` }
    }
    if (channel.platform === 'max') {
      const response = await fetch('https://platform-api2.max.ru/me', {
        headers: { authorization: token }, signal: AbortSignal.timeout(15000),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) return { ok: false, error: 'MAX: ' + (data.message || `HTTP ${response.status}`) }
      return { ok: true, detail: `бот ${data.name || data.username || data.user_id}` }
    }
    if (channel.platform === 'instagram') {
      const response = await fetch(`https://graph.facebook.com/v21.0/me?access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) return { ok: false, error: 'Instagram: ' + (data.error && data.error.message || `HTTP ${response.status}`) }
      return { ok: true, detail: `аккаунт ${data.name || data.id}` }
    }
    if (channel.platform === 'dzen' || channel.platform === 'habr') {
      return { ok: false, error: 'у платформы нет публичного API' }
    }
    const params = new URLSearchParams({ owner_id: String(channel.target), count: '1', access_token: token, v: VK_VERSION })
    const data = await (await fetch('https://api.vk.com/method/wall.get?' + params.toString(), { signal: AbortSignal.timeout(15000) })).json()
    if (data.error) return { ok: false, error: 'VK: ' + data.error.error_msg }
    return { ok: true, detail: `доступ к стене есть, постов ${data.response?.count ?? 0}` }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function publishPost(id) {
  if (publishing.has(id)) throw new Error('публикация уже идёт')
  publishing.add(id)
  try {
    const store = loadPosts()
    const post = store.posts.find((p) => p.id === id)
    if (!post) throw new Error('публикация не найдена')
    if (post.status !== 'approved') throw new Error('нужен апрув')
    const channel = channelOf(post.channel)
    if (!channel) throw new Error('канал не найден')
    post.status = 'publishing'
    post.updatedAt = Date.now()
    savePosts(store)
    try {
      const externalId = await (async () => {
        if (channel.platform === 'telegram') return publishTelegram(channel, post)
        if (channel.platform === 'vk') return publishVk(channel, post)
        if (channel.platform === 'max') return publishMax(channel, post)
        if (channel.platform === 'instagram') return publishInstagram(channel, post)
        if (channel.platform === 'dzen' || channel.platform === 'habr') {
          throw new Error(`${channel.platform}: у платформы нет публичного API — публикуйте вручную`)
        }
        throw new Error('платформа не поддерживается: ' + channel.platform)
      })()
      post.status = 'published'
      post.publishedAt = Date.now()
      post.externalId = externalId
      post.error = null
      post.stats = await statsFor(channel, post)
      pushEvent(post, 'published', { externalId })
    } catch (error) {
      post.status = 'failed'
      post.error = error instanceof Error ? error.message : String(error)
      pushEvent(post, 'failed', { error: post.error })
    }
    post.updatedAt = Date.now()
    savePosts(store)
    return post
  } finally {
    publishing.delete(id)
  }
}

function duePosts(now) {
  const store = loadPosts()
  return store.posts.filter((p) => p.status === 'approved' && p.scheduledAt && p.scheduledAt <= now && !publishing.has(p.id))
}

function resetStalePublishing(maxAgeMs = 5 * 60_000) {
  const store = loadPosts()
  let changed = false
  for (const post of store.posts) {
    if (post.status !== 'publishing') continue
    if (Date.now() - (post.updatedAt || 0) < maxAgeMs) continue
    post.status = 'failed'
    post.error = 'публикация прервана (перезапуск), повторите'
    post.updatedAt = Date.now()
    pushEvent(post, 'failed', { actor: 'system', error: post.error })
    changed = true
  }
  if (changed) savePosts(store)
}

export function apply(ctx, config = {}) {
  ensureDir()
  resetStalePublishing()

  const tick = async () => {
    for (const post of duePosts(Date.now())) {
      try { await publishPost(post.id) } catch { /* recorded on the post */ }
    }
  }
  const timer = setInterval(() => { void tick() }, 60_000)
  ctx.effect(() => () => clearInterval(timer))

  const tool = (definition) => ctx.effect(() => ctx.tools.register(definition))
  const textOut = { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, render: (_a, v) => [{ type: 'text', text: v.text }] }

  tool({
    name: 'post_list',
    description: 'List publications with status and channel.',
    parameters: { type: 'object', properties: { status: { type: 'string' } }, additionalProperties: false },
    output: textOut,
    async execute(args) {
      const posts = loadPosts().posts.filter((p) => !args?.status || p.status === args.status)
      if (!posts.length) return { text: 'Публикаций нет.' }
      return { text: posts.map((p) => `${p.id} [${p.status}] ${p.title} → ${p.channel}${p.scheduledAt ? ' · ' + new Date(p.scheduledAt).toLocaleString('ru-RU') : ''}`).join('\n') }
    },
  })

  tool({
    name: 'post_channels',
    description: 'List configured channels without exposing tokens.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: textOut,
    async execute() {
      const channels = loadChannels().channels || []
      if (!channels.length) return { text: 'Каналов нет: заполните channels.json.' }
      return { text: channels.map((c) => `${c.id} · ${c.platform} · ${c.title} · цель ${c.target} · ${c.token ? 'токен есть' : 'НЕТ ТОКЕНА'}`).join('\n') }
    },
  })

  tool({
    name: 'post_create',
    description: 'Create a publication draft. media is a list of absolute file paths on this machine.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        channel: { type: 'string' },
        scheduledAt: { type: 'number' },
        media: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'body', 'channel'],
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        validateMedia(args.media || [])
      } catch (error) {
        return { text: 'Ошибка: ' + (error instanceof Error ? error.message : String(error)) }
      }
      const store = loadPosts()
      const post = normalizePost({ title: args.title, body: args.body, channel: args.channel, scheduledAt: args.scheduledAt ?? null, media: args.media || [] })
      pushEvent(post, 'created', { channel: post.channel })
      store.posts.unshift(post)
      savePosts(store)
      return { text: `Черновик ${post.id} создан: ${post.title} → ${post.channel}` }
    },
  })

  tool({
    name: 'post_update',
    description: 'Update a draft (title, body, channel, schedule, media). Editing an approved post returns it to draft.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        channel: { type: 'string' },
        scheduledAt: { type: ['number', 'null'] },
        media: { type: 'array', items: { type: 'string' } },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      const store = loadPosts()
      const existing = store.posts.find((p) => p.id === args.id)
      if (!existing) return { text: 'Не найдено' }
      if (existing.status === 'published') return { text: 'Опубликованный пост не редактируется' }
      if (args.media !== undefined) {
        try { validateMedia(args.media) } catch (error) { return { text: 'Ошибка: ' + (error instanceof Error ? error.message : String(error)) } }
      }
      const { id, ...changes } = args
      const post = normalizePost(changes, existing)
      pushEvent(post, 'updated', { status: post.status })
      store.posts = store.posts.map((p) => (p.id === post.id ? post : p))
      savePosts(store)
      return { text: `Обновлено: ${post.title} [${post.status}]` }
    },
  })

  tool({
    name: 'post_request_approval',
    description: 'Ask a human to approve a draft. The agent cannot approve or publish without it.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, scheduledAt: { type: 'number' } }, required: ['id'], additionalProperties: false },
    output: textOut,
    async execute(args) {
      const store = loadPosts()
      const post = store.posts.find((p) => p.id === args.id)
      if (!post) return { text: 'Не найдено' }
      if (post.status === 'published') return { text: 'Уже опубликовано' }
      post.status = 'pending'
      if (args.scheduledAt !== undefined) post.scheduledAt = args.scheduledAt
      post.updatedAt = Date.now()
      pushEvent(post, 'approval_requested')
      savePosts(store)
      return { text: `Отправлено на апрув: ${post.title}` }
    },
  })

  tool({
    name: 'post_delete',
    description: 'Archive a publication (kept in history, media untouched).',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    output: textOut,
    async execute(args) {
      const store = loadPosts()
      const post = store.posts.find((p) => p.id === args.id)
      if (!post) return { text: 'Не найдено' }
      post.status = 'deleted'
      post.deletedAt = Date.now()
      post.updatedAt = Date.now()
      pushEvent(post, 'archived')
      savePosts(store)
      return { text: `В архиве: ${post.title}` }
    },
  })

  tool({
    name: 'post_stats',
    description: 'Refresh statistics for a published post.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    output: textOut,
    async execute(args) {
      const store = loadPosts()
      const post = store.posts.find((p) => p.id === args.id)
      if (!post) return { text: 'Не найдено' }
      if (post.status !== 'published') return { text: 'Статистика только у опубликованных' }
      const channel = channelOf(post.channel)
      if (!channel) return { text: 'Канал не найден' }
      post.stats = await statsFor(channel, post)
      savePosts(store)
      if (!post.stats) return { text: 'Статистика недоступна' }
      return { text: Object.entries(post.stats).filter(([k]) => k !== 'at').map(([k, v]) => `${k}: ${v ?? '—'}`).join(', ') }
    },
  })

  tool({
    name: 'post_publish',
    description: 'Publish an approved post immediately to its channel.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    output: textOut,
    async execute(args) {
      try {
        const post = await publishPost(args.id)
        return { text: post.status === 'published' ? `Опубликовано: ${post.title} (${post.externalId})` : `Ошибка: ${post.error}` }
      } catch (error) {
        return { text: 'Ошибка: ' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/publisher',
    auth: 'required',
    handler: async (req, res) => {
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      const body = async () => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      }
      try {
        const url = new URL(req.url ?? '/', 'http://local')
        if (req.method === 'GET' && url.pathname === '/publisher/posts') {
          send(200, { ok: true, posts: loadPosts().posts })
          return
        }
        if (req.method === 'GET' && url.pathname === '/publisher/limits') {
          send(200, { ok: true, tgText: TG_TEXT_LIMIT, tgCaption: TG_CAPTION_LIMIT, photos: MAX_PHOTOS, vkText: 16384 })
          return
        }
        if (req.method === 'GET' && url.pathname === '/publisher/channels') {
          send(200, { ok: true, channels: (loadChannels().channels || []).map(({ token, ...rest }) => ({ ...rest, configured: Boolean(token) })) })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/check') {
          const { id } = await body()
          const channel = channelOf(id)
          if (!channel) { send(404, { ok: false, error: 'канал не найден' }); return }
          send(200, await checkChannel(channel))
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/upload') {
          const input = await body()
          if (!input.data) { send(400, { ok: false, error: 'no data' }); return }
          const file = saveMedia(input.name, input.data)
          send(200, { ok: true, path: file })
          return
        }
        if (req.method === 'GET' && url.pathname === '/publisher/media') {
          const file = url.searchParams.get('path') || ''
          if (!insideMedia(file) || !existsSync(file)) { send(404, { ok: false }); return }
          const stat = statSync(file)
          res.writeHead(200, { 'content-type': mimeFor(file), 'content-length': stat.size, 'cache-control': 'private, max-age=300' })
          createReadStream(file).pipe(res)
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/save') {
          const input = await body()
          const store = loadPosts()
          const existing = store.posts.find((p) => p.id === input.id)
          const { status: _ignored, approvedAt: _a, ...clean } = input
          const post = normalizePost(clean, existing)
          pushEvent(post, existing ? 'updated' : 'created', { actor: 'human', status: post.status })
          if (existing) store.posts = store.posts.map((p) => (p.id === post.id ? post : p))
          else store.posts.unshift(post)
          savePosts(store)
          send(200, { ok: true, post })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/approve') {
          const { id } = await body()
          const store = loadPosts()
          const post = store.posts.find((p) => p.id === id)
          if (!post) { send(404, { ok: false }); return }
          if (post.status === 'published') { send(400, { ok: false, error: 'уже опубликовано' }); return }
          post.status = 'approved'
          post.approvedAt = Date.now()
          post.approvedBy = process.env.USERNAME || 'user'
          post.updatedAt = Date.now()
          pushEvent(post, 'approved', { actor: 'human', by: post.approvedBy })
          savePosts(store)
          send(200, { ok: true, post })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/draft') {
          const { id } = await body()
          const store = loadPosts()
          const post = store.posts.find((p) => p.id === id)
          if (!post) { send(404, { ok: false }); return }
          if (post.status === 'published') { send(400, { ok: false, error: 'уже опубликовано' }); return }
          post.status = 'draft'
          post.updatedAt = Date.now()
          pushEvent(post, 'returned_to_draft', { actor: 'human' })
          savePosts(store)
          send(200, { ok: true, post })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/publish') {
          const { id } = await body()
          const post = await publishPost(id)
          send(post.status === 'published' ? 200 : 400, { ok: post.status === 'published', post })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/stats') {
          const { id } = await body()
          const store = loadPosts()
          const post = store.posts.find((p) => p.id === id)
          if (!post) { send(404, { ok: false }); return }
          const channel = channelOf(post.channel)
          if (!channel || post.status !== 'published') { send(400, { ok: false, error: 'нет канала или пост не опубликован' }); return }
          post.stats = await statsFor(channel, post)
          savePosts(store)
          send(200, { ok: true, post })
          return
        }
        if (req.method === 'POST' && url.pathname === '/publisher/delete') {
          const { id } = await body()
          const store = loadPosts()
          const post = store.posts.find((p) => p.id === id)
          if (!post) { send(404, { ok: false }); return }
          post.status = 'deleted'
          post.deletedAt = Date.now()
          post.updatedAt = Date.now()
          pushEvent(post, 'archived', { actor: 'human' })
          savePosts(store)
          send(200, { ok: true, post })
          return
        }
        send(404, { ok: false, error: 'not found' })
      } catch (error) {
        send(500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))
}
