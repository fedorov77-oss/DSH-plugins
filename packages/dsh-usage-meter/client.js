window.__ModuleLoader__.load({
  id: 'miishka-dsh-usage-meter',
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

    function UsageView() {
      const [data, setData] = useState(null);
      const [balance, setBalance] = useState(null);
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
      }, []);

      useEffect(() => {
        load();
        const timer = setInterval(load, 15000);
        return () => clearInterval(timer);
      }, [load]);

      const total = (data && data.total) || { calls: 0, input: 0, output: 0, rub: 0 };
      const models = (data && data.models) || [];

      return h('div', { style: { padding: '18px 22px', fontSize: 13, overflow: 'auto', height: '100%' } },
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
                ),
              ),
              h('tbody', null,
                models.map((m) => h('tr', { key: m.key, style: { borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)' } },
                  h('td', { style: cell }, m.key),
                  h('td', { style: { ...cell, textAlign: 'right' } }, m.calls),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(m.input)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(m.output)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, m.rub ? m.rub.toFixed(2) + ' ₽' : '—'),
                )),
                h('tr', { style: { borderTop: '2px solid var(--dsw-alias-border-l2, #cbd5e1)', fontWeight: 700 } },
                  h('td', { style: cell }, 'итого'),
                  h('td', { style: { ...cell, textAlign: 'right' } }, total.calls),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(total.input)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, human(total.output)),
                  h('td', { style: { ...cell, textAlign: 'right' } }, total.rub ? total.rub.toFixed(2) + ' ₽' : '—'),
                ),
              ),
            ),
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
