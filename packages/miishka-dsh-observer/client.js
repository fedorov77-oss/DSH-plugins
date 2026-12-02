window.__ModuleLoader__.load({
  id: 'miishka-dsh-observer',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useState } = React;
    const h = React.createElement;

    const muted = { color: 'var(--dsw-alias-label-secondary, #64748b)' };
    const btn = {
      padding: '3px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)', background: 'transparent', color: 'inherit',
    };
    const cell = { padding: '6px 10px 6px 0', whiteSpace: 'nowrap' };
    const chip = (active) => ({
      padding: '3px 10px', borderRadius: 999, fontSize: 11, cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)',
      background: active ? 'var(--dsw-alias-bg-layer-2, #dce5ef)' : 'transparent', color: 'inherit',
    });

    const PRODUCT = { green: 'в норме', yellow: 'в работе', grey: 'не начат', paused: 'припаркован' };
    const PRODUCT_DOT = { green: '#16a34a', yellow: '#d97706', grey: '#94a3b8', paused: '#64748b' };
    const SPEC = { ready: 'есть', partial: 'частично', none: 'нет', not_needed: 'не нужна' };
    const SEVERITY = { critical: '#dc2626', medium: '#d97706', small: '#64748b' };

    async function api(path, options) {
      const response = await fetch(path, options);
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    }

    function fmt(value) {
      if (!value) return '—';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    function bucketOf(project) {
      if (project.product === 'paused') return 'paused';
      if (project.spec === 'ready') return 'ready';
      if (project.product === 'yellow') return 'work';
      if (project.spec === 'none') return 'nospec';
      return 'work';
    }

    function HistoryPicker({ dates, value, onChange }) {
      return h('select', {
        value: value || '',
        onChange: (event) => onChange(event.target.value),
        style: { ...btn, paddingRight: 6 },
      },
        h('option', { value: '' }, 'История за 7 дней'),
        dates.slice(0, 7).map((date) => h('option', { key: date, value: date }, date)));
    }

    function RunButton({ onRun, busy }) {
      return h('button', {
        type: 'button', onClick: onRun, disabled: busy,
        style: { ...btn, background: 'var(--dsw-alias-brand-primary, #2563eb)', color: '#fff', border: 'none', opacity: busy ? 0.6 : 1 },
      }, busy ? 'Идёт проверка…' : 'Прогнать проверку');
    }

    // ---------- Projects view ----------

    function ProjectsView(props) {
      const inputActions = props && props.inputActions;
      const [projects, setProjects] = useState(null);
      const [quotePopup, setQuotePopup] = useState(null);
      const [report, setReport] = useState(null);
      const [dates, setDates] = useState([]);
      const [date, setDate] = useState('');
      const [selected, setSelected] = useState('');
      const [filter, setFilter] = useState('all');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [modal, setModal] = useState(null);
      const [today, setToday] = useState(null);
      const [todayOpen, setTodayOpen] = useState(false);

      const load = useCallback(async (forDate) => {
        setError('');
        const result = await api('/observer/projects');
        if (!result.data.ok) { setError('Ошибка ядра: ' + (result.data.error || result.data.code || 'неизвестно')); return; }
        setProjects(result.data.projects || []);
        const history = await api('/observer/history');
        if (history.data.ok) setDates(history.data.dates || []);
        const target = forDate || (history.data.dates || [])[0] || '';
        if (target) {
          const rep = await api('/observer/report?date=' + encodeURIComponent(target));
          setReport(rep.data.ok ? rep.data.report : null);
        }
      }, []);

      useEffect(() => { load(); }, [load]);

      useEffect(() => {
        api('/observer/today').then(({ data }) => { if (data.ok) setToday(data); }).catch(() => {});
      }, []);

      const run = useCallback(async () => {
        setBusy(true);
        const result = await api('/observer/run', { method: 'POST' });
        setBusy(false);
        if (!result.data.ok) { setError('Ошибка ядра: ' + (result.data.error || result.data.code || 'неизвестно')); return; }
        await load();
      }, [load]);

      const openStatus = useCallback(async (project) => {
        const result = await api('/observer/status?project=' + encodeURIComponent(project));
        setModal(result.data.ok ? result.data : { error: result.data.error || 'не удалось прочитать STATUS.yaml' });
      }, []);

      const list = projects || [];
      const counts = useMemo(() => {
        const result = { all: list.length, nospec: 0, work: 0, ready: 0, paused: 0 };
        for (const project of list) result[bucketOf(project)] += 1;
        return result;
      }, [list]);

      const visible = useMemo(() => {
        const rows = filter === 'all' ? list.slice() : list.filter((project) => bucketOf(project) === filter);
        const weight = (project) => (project.spec === 'none' ? 0 : project.product === 'yellow' ? 1 : 2);
        return rows.sort((a, b) => weight(a) - weight(b) || a.project.localeCompare(b.project));
      }, [list, filter]);

      const findingsFor = useCallback((project) => {
        if (!report) return [];
        return (report.findings || []).filter((item) => item.project === project).slice(0, 3);
      }, [report]);

      const current = list.find((project) => project.project === selected) || null;

      const quoteSelection = useCallback(() => {
        const text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        if (!text) return;
        const body = '> ' + text.slice(0, 2000).replace(/\r?\n+/g, '\n> ') + '\n\n— Проекты';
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
        
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 4 } },
          h('div', { style: { fontWeight: 700, fontSize: 16 } }, `Проекты · ${report ? report.at.slice(0, 16).replace('T', ', ') : 'нет данных'}`),
          h('div', null)),
        h('div', { style: { ...muted, fontSize: 12, marginBottom: 10 } },
          'Источник: STATUS.yaml · отчёт observer_YYYY-MM-DD · сортировка «требует внимания»'),
        error ? h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(220,38,38,0.12)', color: '#b91c1c', marginBottom: 10 } }, error) : null,
        h('div', { style: { marginBottom: 10 } },
          h('button', {
            type: 'button', onClick: () => setTodayOpen(!todayOpen),
            style: { ...btn, fontWeight: 600, fontSize: 12 },
          }, (todayOpen ? '▾ ' : '▸ ') + 'Сегодня'),
          todayOpen && today
            ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, marginTop: 8 } },
                [
                  ['Коммитов', today.commits === null ? '—' : today.commits, `${today.mine ?? '—'} моих · ${today.others ?? '—'} других`],
                  ['Файлов', today.files === null ? '—' : today.files, 'затронуто за день'],
                  ['Новых файлов', today.newFiles === null ? '—' : today.newFiles, 'в library и проектах'],
                  ['Находок', today.findings === null ? '—' : today.findings, `отфильтровано ${today.noise ?? '—'}`],
                  ['Проектов в норме', today.projectsTotal ? `${today.projectsOk} из ${today.projectsTotal}` : '—', 'зелёный статус'],
                  ['Расход', today.rub === null || today.rub === undefined ? '—' : today.rub.toFixed(2) + ' ₽', 'по прайсу'],
                  ['Checko', today.counters && today.counters.checko && today.counters.checko.used !== null
                    ? `${today.counters.checko.used} / ${today.counters.checko.limit}`
                    : '—',
                    (today.counters && today.counters.checko ? (today.counters.checko.source || '') : '') || 'нет данных'],
                  ['Дадата', today.counters && today.counters.dadata && today.counters.dadata.used !== null
                    ? `${today.counters.dadata.used} / ${today.counters.dadata.limit}`
                    : '—', 'локальный счётчик'],
                ].map(([label, value, hint]) => {
                  const counters = today.counters || {};
                  const low = (label === 'Checko' && counters.checko && counters.checko.used !== null)
                    ? (counters.checko.limit - counters.checko.used) < 10
                    : (label === 'Дадата' && counters.dadata && counters.dadata.used !== null)
                      ? (counters.dadata.limit - counters.dadata.used) < 500
                      : false;
                  return h('div', {
                    key: label,
                    style: {
                      border: '1px solid ' + (low ? '#dc2626' : 'var(--dsw-alias-border-l1, #e2e8f0)'),
                      borderRadius: 10, padding: '8px 10px',
                    },
                  },
                    h('div', { style: { ...muted, fontSize: 10 } }, String(label).toUpperCase()),
                    h('div', { style: { fontSize: 18, fontWeight: 700, color: low ? '#dc2626' : undefined } }, String(value)),
                    h('div', { style: { ...muted, fontSize: 10 } }, hint));
                }))
            : null),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
          [['all', `всего ${counts.all}`], ['nospec', `без спеки ${counts.nospec}`], ['work', `в работе ${counts.work}`],
            ['ready', `готовы к передаче ${counts.ready}`], ['paused', `припаркован ${counts.paused}`]]
            .map(([key, label]) => h('button', { key, type: 'button', onClick: () => setFilter(key), style: chip(filter === key) }, label))),
        !projects
          ? h('div', { style: muted }, 'Загружаю…')
          : !list.length
            ? h('div', { style: muted }, 'Нет данных STATUS.yaml — запустите проверку.')
            : h('div', { style: { border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)', borderRadius: 10, overflow: 'hidden' } },
                h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
                  h('thead', null, h('tr', { style: { ...muted, fontSize: 11, textAlign: 'left' } },
                    h('th', { style: cell }, 'ПРОЕКТ'), h('th', { style: cell }, 'ПРОДУКТ'),
                    h('th', { style: cell }, 'СПЕКА'), h('th', { style: cell }, 'ПОСЛЕДНИЙ КОММИТ'),
                    h('th', { style: cell }, 'ВЛАДЕЛЕЦ'))),
                  h('tbody', null, visible.map((project) => h('tr', {
                    key: project.project,
                    onClick: () => setSelected(project.project === selected ? '' : project.project),
                    onDoubleClick: () => openStatus(project.project),
                    style: {
                      cursor: 'pointer', borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
                      background: project.project === selected ? 'var(--dsw-alias-bg-layer-2, #dce5ef)' : 'transparent',
                    },
                  },
                    h('td', { style: { ...cell, fontWeight: 600 } }, project.project),
                    h('td', { style: cell },
                      h('span', { style: { display: 'inline-block', width: 8, height: 8, borderRadius: 4, marginRight: 6, background: PRODUCT_DOT[project.product] || '#94a3b8' } }),
                      PRODUCT[project.product] || project.product),
                    h('td', { style: cell }, SPEC[project.spec] || project.spec),
                    h('td', { style: { ...cell, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 } }, fmt(project.lastCommit)),
                    h('td', { style: cell }, project.owner || '—')))))),
        current ? h('div', { style: { marginTop: 14, border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)', borderRadius: 10, padding: 12, display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 } },
          h('div', null, h('div', { style: { ...muted, fontSize: 11, marginBottom: 4 } }, 'ГОТОВО'),
            (current.ready || []).map((item, index) => h('div', { key: index, style: { fontSize: 12, marginBottom: 2 } }, '• ' + item))),
          h('div', null, h('div', { style: { ...muted, fontSize: 11, marginBottom: 4 } }, 'ОСТАЛОСЬ'),
            (current.left || []).map((item, index) => h('div', { key: index, style: { fontSize: 12, marginBottom: 2 } },
              h('span', { style: { color: '#dc2626', marginRight: 4 } }, '•'), item))),
          h('div', null, h('div', { style: { ...muted, fontSize: 11, marginBottom: 4 } }, 'НАХОДКИ НАБЛЮДАТЕЛЯ'),
            findingsFor(current.project).length
              ? findingsFor(current.project).map((item) => h('div', { key: item.source + item.title, style: { fontSize: 12, marginBottom: 2 } },
                  h('span', { style: { color: item.kind === 'Д' ? '#2563eb' : '#d97706', marginRight: 4 } }, item.kind), item.title))
              : h('div', { style: { ...muted, fontSize: 12 } }, 'нет')),
          h('div', null, h('div', { style: { ...muted, fontSize: 11, marginBottom: 4 } }, 'СЛЕДУЮЩИЙ ШАГ'),
            current.limitHit ? h('div', { style: { ...muted, fontSize: 11 } }, `файлов ${current.scannedFiles} из ${current.totalFiles} — упёрлись в лимит`) : null,
            h('div', { style: { fontSize: 12 } }, current.next_step || '—'))) : null,
        h('div', { style: { ...muted, fontSize: 11, marginTop: 12 } }, 'Клик по строке раскрывает детализацию · двойной клик открывает STATUS.yaml'),
        modal ? h('div', {
          onClick: () => setModal(null),
          style: { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 },
        }, h('div', {
          onClick: (event) => event.stopPropagation(),
          style: { background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', borderRadius: 12, padding: 16, width: 760, maxHeight: '80vh', overflow: 'auto' },
        },
          h('div', { style: { fontWeight: 600, marginBottom: 6 } }, modal.path || 'STATUS.yaml'),
          modal.error
            ? h('div', { style: { color: '#b91c1c' } }, modal.error)
            : h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.5 } }, modal.content))) : null);
    }

    // ---------- Findings view ----------

    function FindingsView(props) {
      const inputActions = props && props.inputActions;
      const [report, setReport] = useState(null);
      const [quotePopup, setQuotePopup] = useState(null);
      const [dates, setDates] = useState([]);
      const [date, setDate] = useState('');
      const [filter, setFilter] = useState('all');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);

      const load = useCallback(async (forDate) => {
        const history = await api('/observer/history');
        const list = history.data.ok ? history.data.dates || [] : [];
        setDates(list);
        const target = forDate || list[0] || '';
        if (!target) { setError('Отчётов ещё нет — запустите проверку.'); return; }
        const result = await api('/observer/report?date=' + encodeURIComponent(target));
        if (!result.data.ok) { setError('Ошибка чтения отчёта: ' + (result.data.error || 'неизвестно')); return; }
        setError('');
        setReport(result.data.report);
      }, []);

      useEffect(() => { load(); }, [load]);

      const run = useCallback(async () => {
        setBusy(true);
        const result = await api('/observer/run', { method: 'POST' });
        setBusy(false);
        if (!result.data.ok) { setError('Ошибка ядра: ' + (result.data.error || result.data.code || 'неизвестно')); return; }
        await load();
      }, [load]);

      const quoteSelection = useCallback(() => {
        const text = String(typeof window !== 'undefined' && window.getSelection ? window.getSelection() : '').trim();
        if (!text) return;
        const body = '> ' + text.slice(0, 2000).replace(/\r?\n+/g, '\n> ') + '\n\n— Находки';
        if (inputActions && typeof inputActions.insertQuote === 'function') inputActions.insertQuote(text.slice(0, 2000), 'Находки');
        else if (inputActions && typeof inputActions.setDraft === 'function') inputActions.setDraft(body);
      }, [inputActions]);

      const findings = report ? report.findings || [] : [];
      const visible = useMemo(() => {
        if (filter === 'all') return findings;
        if (filter === 'Д' || filter === 'Э') return findings.filter((item) => item.kind === filter);
        return findings.filter((item) => item.severity === filter);
      }, [findings, filter]);

      const counts = report ? report.counts : { total: 0, deterministic: 0, expert: 0, critical: 0, medium: 0, small: 0 };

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
        
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 4 } },
          h('div', { style: { fontWeight: 700, fontSize: 16 } }, `Наблюдатель · ${report ? report.at.slice(0, 16).replace('T', ', ') : 'нет данных'}`),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h(HistoryPicker, { dates, value: date, onChange: (value) => { setDate(value); load(value); } }),
            h(RunButton, { onRun: run, busy }))),
        h('div', { style: { ...muted, fontSize: 12, marginBottom: 10 } },
          report
            ? `${report.rules} проверок · ${report.projects.length} проектов · ${report.seconds} с · ${report.tokens} токенов`
            : 'источник: library/personal_reports/observer_YYYY-MM-DD.md'),
        error ? h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(220,38,38,0.12)', color: '#b91c1c', marginBottom: 10 } }, error) : null,
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
          [['all', `всего ${counts.total}`], ['Д', `детерминированных ${counts.deterministic}`], ['Э', `на проверку ${counts.expert}`],
            ['critical', `критичных ${counts.critical}`], ['medium', `средних ${counts.medium}`], ['small', `мелких ${counts.small}`]]
            .map(([key, label]) => h('button', { key, type: 'button', onClick: () => setFilter(key), style: chip(filter === key) }, label))),
        h('div', { style: { border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)', borderRadius: 10, overflow: 'hidden' } },
          h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
            h('thead', null, h('tr', { style: { ...muted, fontSize: 11, textAlign: 'left' } },
              h('th', { style: cell }, 'ТИП'), h('th', { style: cell }, 'НАХОДКА'),
              h('th', { style: cell }, 'ИСТОЧНИК'), h('th', { style: cell }, 'ЧТО СДЕЛАТЬ'))),
            h('tbody', null, visible.length
              ? visible.map((item) => h('tr', { key: item.kind + item.title + item.source, style: { borderTop: '1px solid var(--dsw-alias-border-l1, #e2e8f0)' } },
                  h('td', { style: cell },
                    h('span', {
                      style: {
                        display: 'inline-block', padding: '1px 6px', borderRadius: 6, fontSize: 11, marginRight: 6,
                        background: item.kind === 'Д' ? 'rgba(37,99,235,0.15)' : 'rgba(217,119,6,0.15)',
                        color: item.kind === 'Д' ? '#1d4ed8' : '#b45309',
                      },
                    }, item.kind),
                    h('span', { style: { ...muted, fontSize: 10, fontFamily: 'ui-monospace, Consolas, monospace' } }, item.rule || '')),
                  h('td', { style: { padding: '6px 10px 6px 0' } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                      h('span', { style: { width: 3, height: 16, borderRadius: 2, background: SEVERITY[item.severity] || '#94a3b8' } }),
                      h('span', { style: { fontWeight: 600 } }, item.title)),
                    h('div', { style: { ...muted, fontSize: 11 } }, item.detail),
                    item.target && item.target !== item.detail
                      ? h('div', { style: { ...muted, fontSize: 10, fontFamily: 'ui-monospace, Consolas, monospace' } }, item.target)
                      : null),
                  h('td', { style: { ...cell, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11 } }, item.source),
                  h('td', { style: cell }, item.action)))
              : h('tr', null, h('td', { style: { ...cell, ...muted } }, 'Находок нет.'))))),
        h('div', { style: { ...muted, fontSize: 11, marginTop: 12, display: 'flex', gap: 18, flexWrap: 'wrap' } },
          h('span', null, `покрытие ${report ? report.coverage : '—'}%`),
          h('span', null, report ? `файлов ${report.scannedFiles} из ${report.totalFiles}` : 'файлов —'),
          h('span', null, `время ${report ? report.seconds : '—'} с`),
          h('span', null, report && report.counts && report.counts.external ? `внешних ссылок ${report.counts.external}` : null),
          h('span', null, 'точность: нет данных'),
          report && report.noise
            ? h('span', null, 'шум отфильтрован: ' + Object.entries(report.noise).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · '))
            : null,
          report && report.disabledRules && report.disabledRules.length
            ? h('span', null, 'отключено: ' + report.disabledRules.map((rule) => rule.id).join(', '))
            : null));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'observer-projects', order: 80, label: 'Проекты',
        }, ProjectsView));
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'observer-findings', order: 81, label: 'Наблюдатель',
        }, FindingsView));
      },
    };
  },
});
