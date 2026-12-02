window.__ModuleLoader__.load({
  id: 'miishka-dsh-crm',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useState } = React;
    const h = React.createElement;

    const muted = { color: 'var(--dsw-alias-label-secondary, #64748b)' };
    const btn = {
      padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit',
    };

    function CrmView() {
      const [status, setStatus] = useState(null);
      const [loading, setLoading] = useState(true);
      const [nonce, setNonce] = useState(0);

      const check = useCallback(async () => {
        setLoading(true);
        try {
          const response = await fetch('/crm/status');
          const data = await response.json().catch(() => ({}));
          setStatus(data);
        } catch (error) {
          setStatus({ ok: false, error: String(error && error.message || error) });
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => { check(); }, [check, nonce]);

      const url = (status && status.url) || 'http://127.0.0.1:8002';

      if (loading && !status) return h('div', { style: { padding: 20, ...muted } }, 'Проверяю CRM…');

      if (!status || !status.ok) {
        return h('div', { style: { padding: '18px 22px', fontSize: 13 } },
          h('div', { style: { padding: '10px 12px', borderRadius: 10, background: 'rgba(220,38,38,0.12)', color: '#b91c1c', marginBottom: 10 } },
            'CRM не отвечает: ' + ((status && status.error) || 'приложение не запущено')),
          h('div', { style: { ...muted, marginBottom: 10 } },
            'Запуск: python -m uvicorn app.main:app --host 127.0.0.1 --port 8002 --app-dir D:\\Projects\\miishka-crm'),
          h('button', { type: 'button', onClick: () => setNonce(nonce + 1), style: btn }, 'Проверить снова'));
      }

      return h('div', { style: { position: 'relative', height: '100%', display: 'flex', flexDirection: 'column' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', fontSize: 11, ...muted } },
          h('span', null, 'CRM · ' + url),
          h('span', null, status.db ? status.db + ' · ' + String(status.at) : ''),
          h('button', { type: 'button', onClick: () => setNonce(nonce + 1), style: btn }, '⟳'),
          h('button', { type: 'button', onClick: () => window.open(url + '/list', '_blank'), style: btn }, 'Открыть в браузере')),
        h('iframe', {
          key: nonce,
          src: url + '/list',
          title: 'Мини-CRM',
          style: { flex: 1, width: '100%', border: 'none', background: '#F5F7FA' },
        }));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'crm', order: 80, label: 'CRM',
        }, CrmView));
      },
    };
  },
});
