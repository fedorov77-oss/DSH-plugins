window.__ModuleLoader__.load({
  id: 'miishka-dsh-metrika',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useState } = React;
    const h = React.createElement;

    const muted = { color: 'var(--dsw-alias-label-secondary, #64748b)' };
    const btn = {
      padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit',
    };
    const chip = (active) => ({
      padding: '3px 10px', borderRadius: 999, fontSize: 11, cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)',
      background: active ? 'var(--dsw-alias-bg-layer-2, #dce5ef)' : 'transparent', color: 'inherit',
    });
    const card = {
      border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)', borderRadius: 12, padding: 14, minWidth: 150,
    };

    const PERIODS = [['24h', '24 часа'], ['7d', '7 дней'], ['30d', '30 дней']];

    async function api(path) {
      const response = await fetch(path);
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    }

    function fmtNumber(value) {
      return Number(value || 0).toLocaleString('ru-RU');
    }

    function MetrikaView(props) {
      const inputActions = props && props.inputActions;
      const [sites, setSites] = useState([]);
      const [quotePopup, setQuotePopup] = useState(null);
      const [tokenFile, setTokenFile] = useState('');
      const [site, setSite] = useState('');
      const [period, setPeriod] = useState('7d');
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [loading, setLoading] = useState(false);
      const [pagesOpen, setPagesOpen] = useState(false);
      const [siteOpen, setSiteOpen] = useState(false);

      useEffect(() => {
        api('/metrika/sites').then(({ data }) => {
          if (!data.ok) { setError(data.error || 'сайты не настроены'); return; }
          setSites(data.sites || []);
          setTokenFile(data.tokenFile || '');
          setSite((current) => current || (data.sites && data.sites[0] && data.sites[0].id) || '');
        });
      }, []);

      const load = useCallback(async (fresh) => {
        if (!site) return;
        setLoading(true);
        const { data } = await api(`/metrika/report?site=${encodeURIComponent(site)}&period=${period}${fresh ? '&fresh=1' : ''}`);
        setLoading(false);
        if (!data.ok) { setError(data.error || 'нет данных'); setReport(null); return; }
        setError('');
        setReport(data);
      }, [site, period]);

      useEffect(() => { load(false); }, [load]);

      const current = sites.find((item) => item.id === site) || null;
      const maxSource = useMemo(() => Math.max(1, ...((report && report.sources) || []).map((row) => row.visits)), [report]);
      const maxDay = useMemo(() => Math.max(1, ...((report && report.daily) || []).map((row) => row.visits)), [report]);
      const today = report && report.daily && report.daily.length ? report.daily[report.daily.length - 1].visits : 0;
      const pages = report && report.pages ? report.pages.slice(0, pagesOpen ? 20 : 5) : [];

      const quoteSelection = useCallback(() => {
        const text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        if (!text) return;
        const body = '> ' + text.slice(0, 2000).replace(/\r?\n+/g, '\n> ') + '\n\n— Метрика';
        if (inputActions && typeof inputActions.insertQuote === 'function') inputActions.insertQuote(text.slice(0, 2000), 'Цитата');
        else if (inputActions && typeof inputActions.setDraft === 'function') inputActions.setDraft(body);
        else try { navigator.clipboard.writeText(body); } catch { /* ignore */ }
      }, [inputActions]);

      const handleSelect = useCallback((event) => {
        const text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        if (!text) { setQuotePopup(null); return; }
        setQuotePopup({ x: event.clientX, y: event.clientY });
      }, []);

      return h('div', { onMouseUp: handleSelect, style: { padding: '18px 22px', fontSize: 13, overflow: 'auto', height: '100%' } },
        quotePopup ? h('button', {
          type: 'button',
          onMouseDown: (event) => event.preventDefault(),
          onClick: () => { quoteSelection(); setQuotePopup(null); },
          style: {
            position: 'fixed', left: Math.min(quotePopup.x, 1400), top: Math.max(quotePopup.y - 36, 8), zIndex: 95,
            padding: '4px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)',
            background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', fontSize: 12, cursor: 'pointer',
            boxShadow: '0 6px 18px rgba(15,23,42,0.2)',
          },
        }, 'Цитировать') : null,
        
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 10 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('div', { style: { position: 'relative' } },
              h('button', { type: 'button', onClick: () => setSiteOpen(!siteOpen), style: { ...btn, fontWeight: 600 } },
                (current ? current.title : 'сайт') + ' ▾'),
              siteOpen ? h('div', {
                style: {
                  position: 'absolute', top: 30, left: 0, zIndex: 40, minWidth: 240, padding: 6,
                  background: 'var(--dsw-alias-bg-layer-1, #fff)', border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
                  borderRadius: 10, boxShadow: '0 8px 24px rgba(15,23,42,0.18)',
                },
              },
                sites.map((item) => h('button', {
                  key: item.id, type: 'button',
                  onClick: () => { setSite(item.id); setSiteOpen(false); },
                  style: { display: 'block', width: '100%', textAlign: 'left', padding: '5px 8px', border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12, borderRadius: 6 },
                }, item.title + (item.counter ? '' : ' · не подключён'))),
                h('div', { style: { ...muted, fontSize: 11, padding: '6px 8px' } }, '+ добавить сайт — в настройках плагина')) : null),
            current && current.counter ? h('span', { style: { ...muted, fontSize: 11 } }, `счётчик ${current.counter}`) : null,
            tokenFile ? h('span', { style: { ...muted, fontSize: 10 } }, tokenFile) : null),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            PERIODS.map(([value, label]) => h('button', {
              key: value, type: 'button', onClick: () => setPeriod(value), style: chip(period === value),
            }, label)),
            h('button', { type: 'button', onClick: () => load(true), style: btn }, loading ? '⟳ …' : '⟳'),
            h('button', {
              type: 'button',
              onClick: () => window.open(`/metrika/export.csv?site=${encodeURIComponent(site)}&period=${period}${report && report.cached ? '' : '&fresh=1'}`),
              style: btn,
            }, 'CSV'))),
        error ? h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(220,38,38,0.12)', color: '#b91c1c', marginBottom: 10 } }, error) : null,
        report ? h('div', null,
          h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 } },
            h('div', { style: card }, h('div', { style: { ...muted, fontSize: 11 } }, 'ВИЗИТЫ'),
              h('div', { style: { fontSize: 22, fontWeight: 700 } }, fmtNumber(report.visits)),
              h('div', { style: { ...muted, fontSize: 11 } }, `+${fmtNumber(today)} сегодня`)),
            h('div', { style: card }, h('div', { style: { ...muted, fontSize: 11 } }, 'ПОСЕТИТЕЛИ'),
              h('div', { style: { fontSize: 22, fontWeight: 700 } }, fmtNumber(report.users)),
              h('div', { style: { ...muted, fontSize: 11 } }, `${report.perUser} на человека`)),
            h('div', { style: card }, h('div', { style: { ...muted, fontSize: 11 } }, 'ИЗ КАНАЛА'),
              h('div', { style: { fontSize: 22, fontWeight: 700 } }, fmtNumber(report.channel)),
              h('div', { style: { ...muted, fontSize: 11 } }, report.channel ? 'utm_source=telegram' : 'метки не настроены')),
            h('div', { style: card }, h('div', { style: { ...muted, fontSize: 11 } }, 'ЦЕЛИ'),
              h('div', { style: { fontSize: 22, fontWeight: 700 } }, report.goals.length ? fmtNumber(report.goals.reduce((sum, goal) => sum + goal.reaches, 0)) : '—'),
              h('div', { style: { ...muted, fontSize: 11 } }, report.goals.length ? report.goals.slice(0, 3).map((goal) => goal.name).join(', ') : (report.goalsReadable ? 'не настроены · 4 события ждут' : 'не читаются')))),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 } },
            h('div', { style: card },
              h('div', { style: { fontWeight: 600, marginBottom: 8 } }, 'Источники'),
              (report.sources.length ? report.sources : [{ label: 'нет данных', visits: 0 }]).map((row) => h('div', { key: row.label, style: { marginBottom: 6 } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 12 } },
                  h('span', null, row.label), h('span', null, fmtNumber(row.visits))),
                h('div', { style: { height: 6, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-2, #e2e8f0)', marginTop: 2 } },
                  h('div', { style: { width: `${Math.round(100 * row.visits / maxSource)}%`, height: 6, borderRadius: 3, background: 'var(--dsw-alias-brand-primary, #2563eb)' } })))),
              report.daily.length
                ? h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 2, height: 46, marginTop: 10 } },
                    report.daily.map((row) => h('div', {
                      key: row.date,
                      title: `${row.date}: ${row.visits}`,
                      style: { flex: 1, height: `${Math.max(2, Math.round(46 * row.visits / maxDay))}px`, background: 'var(--dsw-alias-brand-primary, #2563eb)', borderRadius: 2, opacity: 0.7 },
                    })))
                : null),
            h('div', { style: card },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: 8 } },
                h('div', { style: { fontWeight: 600 } }, 'Страницы'),
                h('button', { type: 'button', onClick: () => setPagesOpen(!pagesOpen), style: { ...btn, fontSize: 11 } }, pagesOpen ? 'свернуть −' : '+')),
              (pages.length ? pages : [{ name: 'нет данных', visits: 0 }]).map((row) => h('div', {
                key: row.name,
                style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3, gap: 8 },
              },
                h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.name),
                h('span', null, fmtNumber(row.visits)))))),
          h('div', { style: { ...muted, fontSize: 11, marginTop: 12 } },
            'Считаются только посетители, согласившиеся на cookies; боты не исключены. ' +
            `Данные ${report.cached ? 'из кэша' : 'обновлены'} ${new Date(report.at).toLocaleTimeString('ru-RU')}.`))
          : h('div', { style: muted }, loading ? 'Загружаю…' : 'Нет данных'));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'metrika', order: 75, label: 'Метрика',
        }, MetrikaView));
      },
    };
  },
});
