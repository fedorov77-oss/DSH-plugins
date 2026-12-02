window.__ModuleLoader__.load({
  id: '@local/dsh-usage-meter',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useState } = React;
    const h = React.createElement;

    function human(n) {
      if (!n) return '0';
      if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
      return String(n);
    }

    const muted = { color: 'var(--dsw-alias-label-secondary, #64748b)' };
    const cell = { padding: '4px 10px 4px 0', whiteSpace: 'nowrap' };
    const btn = {
      padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit',
    };

    function UsageView(props) {
      const inputActions = props && props.inputActions;
      const [data, setData] = useState(null);
      const [quotePopup, setQuotePopup] = useState(null);
      const [balance, setBalance] = useState(null);
      const [downloads, setDownloads] = useState(null);
      const [facts, setFacts] = useState(null);
      const [packages, setPackages] = useState(null);
      const [error, setError] = useState('');

      const load = useCallback(() => {
        fetch('/usage-meter/report?days=1')
          .then(async (r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.json();
          })
          .then((d) => { setData(d); setError(''); })
          .catch((e) => setError(String(e.message || e)));
        fetch('/usage-meter/balance')
          .then(async (r) => (r.ok ? r.json() : null))
          .then(setBalance)
          .catch(() => {});
        fetch('/usage-meter/downloads')
          .then(async (r) => (r.ok ? r.json() : null))
          .then(setDownloads)
          .catch(() => {});
        fetch('/usage-meter/facts')
          .then(async (r) => (r.ok ? r.json() : null))
          .then(setFacts)
          .catch(() => {});
        fetch('/usage-meter/packages')
          .then(async (r) => (r.ok ? r.json() : null))
          .then(setPackages)
          .catch(() => {});
      }, []);

      useEffect(() => {
        load();
        const timer = setInterval(load, 15000);
        return () => clearInterval(timer);
      }, [load]);

      const total = (data && data.total) || { calls: 0, input: 0, output: 0, rub: 0 };
      const models = (data && data.models) || [];

      const quoteSelection = useCallback(() => {
        const text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        if (!text) return;
        const body = '> ' + text.slice(0, 2000).replace(/\r?\n+/g, '\n> ') + '\n\n— Расход';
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
        
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 12 } },
          h('div', { style: { fontWeight: 700, fontSize: 15 } }, 'Расход за сутки'),
          h('button', {
            type: 'button',
            onClick: load,
            style: { fontSize: 11, padding: '2px 8px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit' },
          }, 'Обновить'),
          balance && balance.ok
            ? h('span', { style: muted }, `баланс Туннеля: ${balance.balance ?? '?'} ₽`)
            : null,
        ),
        error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #b91c1c)', marginBottom: 8 } }, error) : null,
        !models.length
          ? h('div', { style: muted }, 'Записей пока нет — метролог только что включён.')
          : h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
              h('thead', null,
                h('tr', { style: muted },
                  h('th', { style: { ...cell, textAlign: 'left' } }, 'модель'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'вызовов'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'вход'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'выход'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'оценка'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'факт день'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'факт всего'),
                ),
              ),
              h('tbody', null,
                models.map((m) => h('tr', { key: m.key, style: { borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)' } },
                  h('td', { style: cell }, m.key),
                  h('td', { style: { ...cell, textAlign: 'right' } }, m.calls),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(m.input)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(m.output)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, m.rub ? m.rub.toFixed(2) + ' ₽' : '—'),
                  h('td', { style: { ...cell, textAlign: 'right', ...muted } }, '—'),
                  h('td', { style: { ...cell, textAlign: 'right', ...muted } }, '—'),
                )),
                h('tr', { style: { borderTop: '2px solid var(--dsw-alias-border-l2, #cbd5e1)', fontWeight: 700 } },
                  h('td', { style: cell }, 'итого'),
                  h('td', { style: { ...cell, textAlign: 'right' } }, total.calls),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(total.input)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(total.output)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, total.rub ? total.rub.toFixed(2) + ' ₽' : '—'),
                  h('td', { style: { ...cell, textAlign: 'right' } }, facts && facts.ok && facts.daySpent !== null ? facts.daySpent.toFixed(2) + ' ₽' : '—'),
                  h('td', { style: { ...cell, textAlign: 'right' } }, facts && facts.ok ? facts.totalSpent.toFixed(2) + ' ₽' : '—'),
                ),
              ),
            ),
        packages && packages.ok
          ? h('div', { style: { marginTop: 24 } },
              h('div', { style: { fontWeight: 700, marginBottom: 8 } }, 'Пакеты'),
              h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap', ...muted, fontSize: 12, marginBottom: 8 } },
                h('span', null, `за неделю ${packages.totals.week.toLocaleString('ru-RU')}`),
                h('span', { style: { color: typeof packages.totals.delta === 'number' ? (packages.totals.delta >= 0 ? '#16a34a' : '#dc2626') : undefined } },
                  typeof packages.totals.delta === 'number' ? (packages.totals.delta > 0 ? `+${packages.totals.delta}%` : `${packages.totals.delta}%`) : 'новое'),
                h('span', null, `доля последней версии ${packages.totals.latestShare ?? '—'}%`),
                h('span', null, `на звезду ${packages.totals.perStar}`),
                h('span', null, packages.totals.issues ? `ишью ${packages.totals.issues.open} откр · ${packages.totals.issues.closed} закр` : 'ишью —'),
                h('span', null, `здоровье ${packages.totals.healthy}`)),
              h('table', { style: { borderCollapse: 'collapse', width: '100%', maxWidth: 820 } },
                h('thead', null, h('tr', { style: muted },
                  h('th', { style: { ...cell, textAlign: 'left' } }, 'пакет'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'неделя'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'Δ'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'версия'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'здоровье'),
                  h('th', { style: { ...cell, textAlign: 'right' } }, 'репозиторий'))),
                h('tbody', null, packages.packages.map((row) => h('tr', { key: row.npm, style: { borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)' } },
                  h('td', { style: { ...cell, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 } }, row.name),
                  h('td', { style: { ...cell, textAlign: 'right' } }, row.week === null ? '—' : row.week.toLocaleString('ru-RU')),
                  h('td', { style: { ...cell, textAlign: 'right', color: typeof row.delta === 'number' ? (row.delta >= 0 ? '#16a34a' : '#dc2626') : undefined } },
                    typeof row.delta === 'number' ? (row.delta > 0 ? `+${row.delta}%` : row.delta === 0 ? '0%' : `${row.delta}%`) : 'новое'),
                  h('td', { style: { ...cell, textAlign: 'right', fontSize: 11 } }, row.version ? `${row.version} · ${String(row.versionDate || '').slice(5, 10).replace('-', '.')}` : '—'),
                  h('td', { style: { ...cell, textAlign: 'right', color: row.health.passed < 4 ? '#dc2626' : undefined } }, `${row.health.passed}/${row.health.total}`),
                  h('td', { style: { ...cell, textAlign: 'right', title: row.repository ? '' : 'добавить repository в package.json' } }, row.repository ? '✓' : '✗'))))))
          : null,
        packages && packages.ok && packages.discovery
          ? h('div', { style: { ...muted, fontSize: 11, marginTop: 8 } },
              `проиндексирован в ${packages.discovery.indexed} из ${packages.discovery.total}: ` + packages.discovery.list.join(' · '))
          : null,
        packages && packages.ok
          ? h('div', { style: { ...muted, fontSize: 11, marginTop: 4 } },
              `₽ в день ${total.rub ? total.rub.toFixed(2) : '—'} · ₽ на закрытый артефакт — (счётчик артефактов не подключён)`)
          : null,
        packages && packages.ok && packages.history && packages.history.length
          ? h('div', { style: { ...muted, fontSize: 11, marginTop: 4 } }, `история: ${packages.history.length} дн. — спарклайн появится после 14 дней`)
          : null,
        downloads && downloads.packages
          ? h('div', { style: { marginTop: 24 } },
              h('div', { style: { fontWeight: 700, marginBottom: 8 } }, 'Ресурс'),
              h('table', { style: { borderCollapse: 'collapse', width: '100%', maxWidth: 720 } },
                h('thead', null,
                  h('tr', { style: muted },
                    h('th', { style: { ...cell, textAlign: 'left' } }, 'пакет'),
                    h('th', { style: { ...cell, textAlign: 'right' } }, 'неделя'),
                    h('th', { style: { ...cell, textAlign: 'right' } }, 'месяц'),
                  ),
                ),
                h('tbody', null,
                  downloads.packages.map((p) => h('tr', { key: p.name, style: { borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)' } },
                    h('td', { style: cell }, p.name),
                    h('td', { style: { ...cell, textAlign: 'right' } }, p.week ?? '—'),
                    h('td', { style: { ...cell, textAlign: 'right' } }, p.month ?? '—'),
                  )),
                ),
              ),
              h('div', { style: { ...muted, marginTop: 6 } },
                downloads.github
                  ? `GitHub ${downloads.github.repo}: звёзды ${downloads.github.stars ?? '—'}, форки ${downloads.github.forks ?? '—'}, скачиваний релизов ${downloads.github.releaseDownloads ?? '—'}, просмотры за 14 дней ${downloads.github.views ?? '—'} (уникальных ${downloads.github.uniqueViews ?? '—'})`
                  : 'npm обновляет счётчики с задержкой до суток после первой публикации.'),
              h('div', { style: { marginTop: 8, display: 'flex', gap: 12, flexWrap: 'wrap' } },
                (downloads.links || []).map((l) => h('a', {
                  key: l.label,
                  href: l.url,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: 'var(--dsw-alias-brand-primary, #1c5171)', fontSize: 12 },
                }, l.label))),
              downloads.reminders && downloads.reminders.length
                ? h('div', { style: { ...muted, marginTop: 6 } },
                    'Ключи: ' + downloads.reminders.map((r) => `${r.name} до ${r.date} (${r.days >= 0 ? 'осталось ' + r.days + ' дн' : 'истёк'})`).join(' · '))
                : null,
            )
          : null,
        h('div', { style: { ...muted, marginTop: 14, maxWidth: 720 } },
          'Считаются только вызовы модели. Оценка в рублях — по таблице цен в конфиге; фактический баланс показан сверху по данным Туннеля.'),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'usage',
          order: 50,
          label: 'Расход',
        }, UsageView));
      },
    };
  },
});
