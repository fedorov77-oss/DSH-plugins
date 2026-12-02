window.__ModuleLoader__.load({
  id: '@local/dsh-publisher',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useState } = React;
    const h = React.createElement;

    const muted = { color: 'var(--dsw-alias-label-secondary, #64748b)' };
    const btn = {
      padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit',
    };
    const field = {
      width: '100%', padding: '5px 8px', borderRadius: 6, fontSize: 12, color: 'inherit',
      border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)', background: 'transparent',
    };

    const STATUS = {
      draft: 'черновик', pending: 'на апруве', approved: 'одобрено', publishing: 'публикуется',
      published: 'опубликовано', failed: 'ошибка', deleted: 'в архиве',
    };

    const ACTION = {
      created: 'создан', updated: 'правка', approval_requested: 'на апрув', approved: 'одобрен',
      published: 'опубликован', failed: 'ошибка', archived: 'в архив', returned_to_draft: 'в черновик',
    };

    async function api(path, options) {
      const response = await fetch(path, options);
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    }

    function toLocalInput(ms) {
      if (!ms) return '';
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function PublisherView(props) {
      const inputActions = props && props.inputActions;
      const [posts, setPosts] = useState([]);
      const [channels, setChannels] = useState([]);
      const [filter, setFilter] = useState('all');
      const [form, setForm] = useState({ id: null, title: '', body: '', channel: '', scheduled: '', media: [] });
      const [limits, setLimits] = useState({ tgText: 4096, tgCaption: 1024, photos: 10, vkText: 16384 });
      const [previewWide, setPreviewWide] = useState(false);
      const [previewOpen, setPreviewOpen] = useState(true);
      const [status, setStatus] = useState('');
      const [quote, setQuote] = useState(null);

      const load = useCallback(async () => {
        const [p, c] = await Promise.all([api('/publisher/posts'), api('/publisher/channels')]);
        if (p.data.ok) setPosts(p.data.posts || []);
        if (c.data.ok) setChannels(c.data.channels || []);
        const lim = await api('/publisher/limits');
        if (lim.data.ok) setLimits(lim.data);
      }, []);

      useEffect(() => { load(); }, [load]);

      const open = (post) => setForm({
        id: post.id, title: post.title, body: post.body, channel: post.channel,
        scheduled: toLocalInput(post.scheduledAt), media: Array.isArray(post.media) ? post.media : [],
      });

      const uploadMedia = useCallback(async (files) => {
        const added = [];
        for (const file of Array.from(files || []).slice(0, 10)) {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const { data } = await api('/publisher/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: file.name, data: base64 }),
          });
          if (data.ok) added.push(data.path);
        }
        if (added.length) setForm((f) => ({ ...f, media: [...f.media, ...added] }));
      }, []);

      const save = useCallback(async () => {
        if (!form.title.trim() || !form.channel) { setStatus('Нужны заголовок и канал'); return; }
        const scheduledAt = form.scheduled ? new Date(form.scheduled).getTime() : null;
        const { data } = await api('/publisher/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: form.id || undefined, title: form.title, body: form.body, channel: form.channel, scheduledAt, media: form.media }),
        });
        if (data.ok) { setForm((f) => ({ ...f, id: data.post.id })); setStatus('Сохранено'); await load(); }
        else setStatus(data.error || 'не сохранилось');
      }, [form, load]);

      const action = useCallback(async (name) => {
        if (!form.id) { setStatus('Сначала сохраните'); return; }
        const { data } = await api('/publisher/' + name, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: form.id }),
        });
        setStatus(data.ok ? name === 'publish' ? 'Опубликовано' : 'Готово' : (data.post?.error || data.error || 'ошибка'));
        await load();
      }, [form.id, load]);

      const checkChannel = useCallback(async () => {
        if (!form.channel) { setStatus('Выберите канал'); return; }
        setStatus('Проверяю канал…');
        const { data } = await api('/publisher/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: form.channel }),
        });
        setStatus(data.ok ? 'Канал готов: ' + (data.detail || '') : 'Канал: ' + (data.error || 'ошибка'));
      }, [form.channel]);

      const refreshStats = useCallback(async () => {
        if (!form.id) { setStatus('Сначала сохраните'); return; }
        const { data } = await api('/publisher/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: form.id }),
        });
        setStatus(data.ok ? 'Статистика обновлена' : (data.error || 'нет данных'));
        await load();
      }, [form.id, load]);

      const remove = useCallback(async () => {
        if (!form.id) return;
        await api('/publisher/delete', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: form.id }),
        });
        setForm({ id: null, title: '', body: '', channel: '', scheduled: '', media: [] });
        setStatus('В архиве');
        await load();
      }, [form.id, load]);

      const visible = useMemo(() => {
        const list = filter === 'all' ? posts : posts.filter((p) => p.status === filter);
        return list.slice().sort((a, b) => (b.scheduledAt || b.createdAt) - (a.scheduledAt || a.createdAt));
      }, [posts, filter]);

      const groups = useMemo(() => {
        const map = new Map();
        for (const post of visible) {
          const key = new Date(post.scheduledAt || post.createdAt).toLocaleDateString('ru-RU');
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(post);
        }
        return [...map.entries()];
      }, [visible]);

      const current = posts.find((p) => p.id === form.id) || null;

      const handleSelect = useCallback((event) => {
        const target = event.target;
        let text = '';
        if (target && target.tagName === 'TEXTAREA') {
          const start = target.selectionStart;
          const end = target.selectionEnd;
          if (end > start) text = target.value.slice(start, end);
        } else {
          text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        }
        const clean = text.trim();
        if (!clean) { setQuote(null); return; }
        setQuote({ text: clean.slice(0, 2000), x: event.clientX, y: event.clientY });
      }, []);

      const sendQuote = useCallback(() => {
        if (!quote) return;
        const channelTitle = (channels.find((c) => c.id === form.channel) || {}).title || form.channel || 'канал';
        const stamp = current && current.scheduledAt
          ? new Date(current.scheduledAt).toLocaleDateString('ru-RU')
          : (current && current.createdAt ? new Date(current.createdAt).toLocaleDateString('ru-RU') : '');
        const ref = [
          'публикация «' + (form.title || 'без названия') + '»',
          channelTitle,
          stamp,
          current && current.id ? 'id ' + current.id : '',
        ].filter(Boolean).join(' · ');
        const channel = channels.find((c) => c.id === form.channel) || null;
        let link = '';
        if (channel && channel.platform === 'telegram' && current && current.externalId && channel.target) {
          const name = String(channel.target).replace(/^@/, '');
          if (/^-100\d+$/.test(name)) link = 'https://t.me/c/' + name.slice(4) + '/' + current.externalId;
          else link = 'https://t.me/' + name + '/' + current.externalId;
        }
        const body = '> ' + quote.text.replace(/\r?\n+/g, '\n> ') + '\n\n— ' + ref + (link ? '\n' + link : '');
        if (inputActions && typeof inputActions.insertQuote === 'function') {
          inputActions.insertQuote(quote.text, 'Публикация');
          setStatus('Цитата в поле ввода');
        } else if (inputActions && typeof inputActions.setDraft === 'function') {
          inputActions.setDraft(body);
          setStatus('Цитата в поле ввода');
        } else {
          try { navigator.clipboard.writeText(body); } catch { /* ignore */ }
          setStatus('Цитата скопирована');
        }
        setQuote(null);
      }, [quote, form.title, inputActions]);


      const channel = channels.find((c) => c.id === form.channel) || null;
      const platform = channel ? channel.platform : 'telegram';
      const isTg = platform !== 'vk';
      const len = form.body.length;
      const photoCount = form.media.length;
      const textLimit = isTg ? limits.tgText : limits.vkText;
      const limit = isTg && photoCount ? limits.tgCaption : textLimit;
      const overHard = len > textLimit;
      const split = isTg && photoCount > 0 && len > limits.tgCaption && len <= limits.tgText;

      const mediaUrl = (path) => '/publisher/media?path=' + encodeURIComponent(path);

      const renderLite = (text) => {
        if (!text) return h('span', { style: muted }, 'Текст появится здесь');
        if (!isTg) return text;
        const parts = String(text).split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:[^)\s]+\))/g);
        return parts.map((part, index) => {
          if (!part) return null;
          if (/^\*\*[^*]+\*\*$/.test(part)) return h('b', { key: index }, part.slice(2, -2));
          const link = /^\[([^\]]+)\]\((https?:[^)\s]+)\)$/.exec(part);
          if (link) return h('a', { key: index, href: link[2], target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary, #1c5171)' } }, link[1]);
          return part;
        });
      };

      const bubbleStyle = {
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
        borderRadius: 14,
        overflow: 'hidden',
      };

      const photoEl = (path, style) => h('img', { key: path, src: mediaUrl(path), alt: '', style: { display: 'block', width: '100%', objectFit: 'cover', ...style } });

      const photosBlock = (height = 260) => {
        if (!photoCount) return null;
        if (photoCount === 1) return photoEl(form.media[0], { maxHeight: height });
        if (photoCount === 2) return h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 } }, form.media.slice(0, 2).map((path) => photoEl(path, { height: Math.round(height * 0.6) })));
        return h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 } },
          h('div', { style: { gridColumn: '1 / -1' } }, photoEl(form.media[0], { height: Math.round(height * 0.8) })),
          form.media.slice(1, 5).map((path) => photoEl(path, { height: Math.round(height * 0.45) })));
      };

      const plate = (text, tone) => h('div', {
        style: {
          padding: '6px 10px', borderRadius: 8, fontSize: 11, margin: '6px 0',
          background: tone === 'error' ? 'rgba(185,28,28,0.12)' : 'rgba(180,83,9,0.12)',
          color: tone === 'error' ? '#b91c1c' : '#b45309',
        },
      }, text);

      const copyBody = useCallback(async () => {
        const text = form.body || '';
        if (!text.trim()) { setStatus('Нечего копировать'); return; }
        try {
          await navigator.clipboard.writeText(text);
          setStatus('Текст скопирован');
        } catch {
          setStatus('Не удалось скопировать');
        }
      }, [form.body]);

      const copyPhoto = useCallback(async () => {
        const first = form.media && form.media[0];
        if (!first) { setStatus('Нет фото'); return; }
        try {
          const response = await fetch('/publisher/media?path=' + encodeURIComponent(first));
          const blob = await response.blob();
          const png = blob.type === 'image/png' ? blob : await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              const canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              canvas.getContext('2d').drawImage(img, 0, 0);
              canvas.toBlob((out) => resolve(out), 'image/png');
            };
            img.onerror = () => resolve(null);
            img.src = URL.createObjectURL(blob);
          });
          if (!png) { setStatus('Не удалось прочитать фото'); return; }
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
          setStatus('Фото скопировано — вставьте в чат');
        } catch {
          setStatus('Браузер не дал скопировать фото');
        }
      }, [form.media]);

      const preview = () => {
        const width = previewWide ? '100%' : 420;
        const photoHeight = previewWide ? 460 : 260;
        const head = h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h('div', { style: { fontWeight: 600, fontSize: 12 } }, 'Как это будет выглядеть'),
            h('button', { type: 'button', onClick: () => setPreviewWide(!previewWide), style: { ...btn, fontSize: 11 } }, previewWide ? 'Уже' : 'Развернуть'),
            h('button', { type: 'button', onClick: () => setPreviewOpen(!previewOpen), style: { ...btn, fontSize: 11 } }, previewOpen ? 'Свернуть' : 'Показать'),
            h('button', { type: 'button', onClick: copyBody, style: { ...btn, fontSize: 11 } }, 'Копировать'),
            photoCount ? h('button', { type: 'button', onClick: copyPhoto, style: { ...btn, fontSize: 11 } }, 'Копировать фото') : null),
          h('div', { style: { ...muted, fontSize: 11, textAlign: 'right' } },
            (channel ? `${channel.title} · ${platform}` : 'канал не выбран') +
            (channel && !channel.configured ? ' · нет токена' : '') +
            (photoCount ? ` · 1 / ${photoCount}` : '')));

        if (!previewOpen) return h('div', { style: { width, maxWidth: '100%', marginTop: 6 } }, head);

        const textBubble = (content) => h('div', {
          style: { padding: '10px 12px', fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap' },
        }, content);

        return h('div', { style: { width, maxWidth: '100%', marginTop: 6 } },
          head,
          overHard ? plate(`Не влезет: ${textLimit.toLocaleString('ru-RU')} знаков максимум, у вас ${len.toLocaleString('ru-RU')}`, 'error') : null,
          !isTg
            ? h('div', { style: bubbleStyle },
                photosBlock(photoHeight),
                textBubble(form.body || 'Текст появится здесь'))
            : h('div', null,
                photoCount
                  ? h('div', { style: bubbleStyle },
                      photosBlock(photoHeight),
                      split ? null : textBubble(renderLite(form.body)))
                  : h('div', { style: bubbleStyle }, textBubble(renderLite(form.body))),
                split
                  ? h('div', null,
                      plate('Текст уйдёт отдельным сообщением — в ленте это будет два поста', 'warn'),
                      h('div', { style: bubbleStyle }, textBubble(renderLite(form.body))))
                  : null),
          h('div', { style: { ...muted, fontSize: 11, marginTop: 6 } },
            `${len} / ${limit.toLocaleString('ru-RU')} ${photoCount && isTg ? 'знаков подписи' : 'знаков'}`),
          !isTg ? h('div', { style: { ...muted, fontSize: 11, marginTop: 2 } }, 'В VK разметка не поддерживается') : null,
          isTg ? h('div', { style: { ...muted, fontSize: 11, marginTop: 2 } }, 'HTML не работает, используйте **жирный** и [текст](ссылка)') : null,
        );
      };

      return h('div', { onMouseUp: handleSelect, style: { display: 'flex', gap: 16, padding: '16px 20px', height: '100%', overflow: 'hidden', fontSize: 13 } },
        h('div', { style: { width: 330, flexShrink: 0, overflow: 'auto' } },
          h('div', { style: { fontWeight: 700, marginBottom: 8 } }, 'Публикации'),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 } },
            ['all', 'draft', 'pending', 'approved', 'published', 'failed', 'deleted'].map((key) => h('button', {
              key, type: 'button', onClick: () => setFilter(key),
              style: { ...btn, fontSize: 11, background: filter === key ? 'var(--dsw-alias-bg-layer-2, #dce5ef)' : 'transparent' },
            }, key === 'all' ? 'все' : STATUS[key]))),
          h('button', {
            type: 'button', onClick: () => setForm({ id: null, title: '', body: '', channel: channels[0]?.id || '', scheduled: '', media: [] }),
            style: { ...btn, width: '100%', marginBottom: 8 },
          }, '+ новая публикация'),
          groups.map(([date, list]) => h('div', { key: date, style: { marginBottom: 10 } },
            h('div', { style: { ...muted, fontSize: 11, marginBottom: 4 } }, date),
            list.map((post) => h('button', {
              key: post.id, type: 'button', onClick: () => open(post),
              style: {
                display: 'block', width: '100%', textAlign: 'left', padding: '5px 7px', marginBottom: 2,
                borderRadius: 6, cursor: 'pointer', border: 'none', fontSize: 12, color: 'inherit',
                background: post.id === form.id ? 'var(--dsw-alias-bg-layer-2, #dce5ef)' : 'transparent',
              },
            }, `${post.title || 'без названия'} · ${STATUS[post.status] || post.status}`)))),
        ),
        quote ? h('button', {
          type: 'button',
          onMouseDown: (event) => event.preventDefault(),
          onClick: sendQuote,
          style: {
            position: 'fixed', left: Math.min(quote.x, 1200), top: Math.max(quote.y - 36, 8), zIndex: 90,
            padding: '4px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)',
            background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', fontSize: 12, cursor: 'pointer',
            boxShadow: '0 6px 18px rgba(15,23,42,0.2)',
          },
        }, 'Цитировать') : null,
        h('div', { style: { flex: 1, minWidth: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8 } },
          h('input', {
            value: form.title, placeholder: 'Название публикации',
            onChange: (e) => setForm({ ...form, title: e.target.value }),
            style: { ...field, fontWeight: 600, fontSize: 14 },
          }),
          h('div', { style: { display: 'flex', gap: 8 } },
            h('select', {
              value: form.channel, onChange: (e) => setForm({ ...form, channel: e.target.value }),
              style: { ...field, flex: 1, colorScheme: 'dark' },
            },
            channels.length
              ? channels.map((c) => h('option', {
                  key: c.id, value: c.id,
                  style: { background: 'var(--dsw-alias-bg-layer-1, #0f172a)', color: 'var(--dsw-alias-label-primary, #e2e8f0)' },
                }, `${c.title} (${c.platform}${c.configured ? '' : ', нет токена'})`))
              : h('option', { value: '' }, 'каналы не настроены')),
            h('input', {
              type: 'datetime-local', value: form.scheduled,
              onChange: (e) => setForm({ ...form, scheduled: e.target.value }),
              style: { ...field, width: 210 },
            }),
          ),
          h('textarea', {
            value: form.body, placeholder: 'Текст публикации',
            onChange: (e) => setForm({ ...form, body: e.target.value }),
            style: { ...field, minHeight: 240, flex: 1, resize: 'vertical', lineHeight: 1.5 },
          }),
          preview(),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('label', { style: { ...btn, display: 'inline-block' } }, 'Добавить фото',
              h('input', {
                type: 'file', accept: 'image/*', multiple: true,
                onChange: (event) => uploadMedia(event.target.files),
                style: { display: 'none' },
              })),
            form.media.map((path) => h('div', { key: path, style: { position: 'relative' } },
              h('img', { src: '/publisher/media?path=' + encodeURIComponent(path), alt: '', style: { width: 64, height: 64, objectFit: 'cover', borderRadius: 8 } }),
              h('button', {
                type: 'button',
                onClick: () => setForm((f) => ({ ...f, media: f.media.filter((p) => p !== path) })),
                style: { position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 11, lineHeight: '18px', padding: 0 },
              }, '×'))),
          ),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', onClick: save, style: btn }, 'Сохранить'),
            h('button', { type: 'button', onClick: () => action('approve'), style: btn }, 'Одобрить'),
            h('button', { type: 'button', onClick: () => action('publish'), style: btn }, 'Опубликовать'),
            h('button', { type: 'button', onClick: () => action('draft'), style: btn }, 'В черновик'),
            h('button', { type: 'button', onClick: refreshStats, style: btn }, 'Статистика'),
            h('button', { type: 'button', onClick: checkChannel, style: btn }, 'Проверить канал'),
            h('button', { type: 'button', onClick: remove, style: btn }, 'В архив'),
            status ? h('span', { style: muted }, status) : null,
          ),
          current && current.stats
            ? h('div', { style: { ...muted, fontSize: 12 } },
                'Статистика: ' + Object.entries(current.stats).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k} ${v}`).join(' · '))
            : null,
          current && current.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #b91c1c)', fontSize: 12 } }, current.error) : null,
          current && Array.isArray(current.history) && current.history.length
            ? h('div', { style: { ...muted, fontSize: 11, marginTop: 4 } },
                'Журнал: ' + current.history.slice(-6).map((e) => `${new Date(e.at).toLocaleString('ru-RU')} ${ACTION[e.action] || e.action}${e.actor === 'human' ? ' (' + (e.by || 'человек') + ')' : e.actor === 'system' ? ' (система)' : ' (агент)'}`).join(' · '))
            : null,
        ),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'publisher',
          order: 70,
          label: 'Публикации',
        }, PublisherView));
      },
    };
  },
});
