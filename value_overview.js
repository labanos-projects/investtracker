// ─── value_overview.js — holdings and watchlists by bucket and earnings yield ──
//
// Lists, own choices and answers come in one call (php/value_overview.php). The
// figures are one Worker call per company, so they are fetched a few at a time,
// shown as they land, and kept in this browser for some hours. The maths is
// valueResolve() in value_engine.js, the same as on the company page.

const VALUE_FIGURES_HOURS = 6;
const VALUE_FIGURES_KEY   = 'value_figures_v2:';
const VALUE_MARKS = { yes: '✓', partly: '~', no: '✕', unknown: '?' };
const VALUE_YIELD_TONE = { pass: 'text-emerald-600', near: 'text-amber-600', fail: 'text-red-500', none: 'text-gray-400' };

function valueStoredFigures(symbol) {
  try {
    const hit = JSON.parse(localStorage.getItem(VALUE_FIGURES_KEY + symbol));
    return hit && Date.now() - hit.at < VALUE_FIGURES_HOURS * 3600 * 1000 ? hit : null;
  } catch { return null; }
}
function valueStoreFigures(symbol, data) {
  const hit = { at: Date.now(), data };
  try { localStorage.setItem(VALUE_FIGURES_KEY + symbol, JSON.stringify(hit)); } catch { /* full or blocked: just not kept */ }
  return hit;
}

/** One entry per company, however many lists it is in. */
function valueCompanies(overview, chosen) {
  const by = new Map();
  for (const list of overview.lists) {
    if (!chosen.includes(`${list.kind}${list.id}`)) continue;
    for (const i of list.items) {
      const symbol = i.yh_ticker.toUpperCase();
      if (!by.has(symbol)) by.set(symbol, { ...i, symbol, tickers: [], held: false });
      const c = by.get(symbol);
      if (!c.tickers.includes(i.ticker)) c.tickers.push(i.ticker);
      if (list.kind === 'portfolio') c.held = true;
    }
  }
  return [...by.values()].map(c => {
    const own = c.tickers.find(t => overview.views[t]);
    const answered = c.tickers.find(t => overview.answers[t]);
    return { ...c, mine: own ? overview.views[own] : null, answers: (answered && overview.answers[answered]) || {}, draft: overview.drafts[c.symbol] || {} };
  });
}

function ValueMarks({ answers, draft }) {
  if (!Object.keys(answers).length && !Object.keys(draft).length) return <span className="text-[11px] text-gray-300">–</span>;
  return (
    <span className="inline-flex gap-2">
      {VALUE_QUESTION_GROUPS.map(([group, questions]) => (
        <span key={group} className="inline-flex gap-0.5">
          {questions.map(([id, label]) => {
            const verdict = answers[id] || draft[id];
            const v = VALUE_VERDICTS[verdict];
            const text = `${label} ${v ? `${v.label} (${answers[id] ? 'your answer' : 'AI draft'})` : 'No answer yet'}`;
            return <span key={id} title={text} aria-label={text} role="img"
              className={`w-4 h-4 rounded text-[10px] font-bold inline-flex items-center justify-center ${v ? v.tone : 'bg-gray-50 text-gray-300'}`}>{VALUE_MARKS[verdict] || '·'}</span>;
          })}
        </span>
      ))}
    </span>
  );
}

function ValueOverviewRow({ c, showBucket, onOpen }) {
  const times = x => x == null ? '–' : `${n(x, 1)}×`;
  const v = c.view;
  // A pass can rest on a margin the company has never earned; say so in the list too.
  const today = valueTraits(c.data).margin;
  const leap = v.earnYield != null && c.bucket !== 'bank' && today !== null && c.margin >= today * 100 + 5;
  const other = c.options?.some(o => o.bucket === c.bucket) ? c.options.find(o => o.bucket !== c.bucket) : null;
  const pc = x => `${x < 0 ? '−' : ''}${n(Math.abs(x), 0)}%`;
  const answered = Object.keys(c.answers).length + Object.keys(c.draft).length > 0;
  const own = c.mine && (c.mine.bucket !== null || c.mine.growth !== null || c.mine.margin !== null);
  return (
    <tr onClick={onOpen} className="border-b border-gray-100 bg-white hover:bg-blue-50 cursor-pointer">
      <td className="px-4 py-2.5 max-w-[190px] sm:max-w-none">
        <button className="text-left w-full" onClick={e => { e.stopPropagation(); onOpen(); }}>
          <span className="font-semibold text-gray-900 text-[13px]">{c.ticker}</span>
          {!c.held && <span className="ml-1.5 text-[10px] text-gray-400">watching</span>}
          <span className="block text-[11px] text-gray-400 truncate">{c.company}</span>
          {(showBucket || own) && <span className="block text-[11px] text-gray-500">
            {[showBucket && VALUE_BUCKETS[c.bucket].label, own && 'your assumptions'].filter(Boolean).join(' · ')}</span>}
          {other && <span className="block text-[11px] text-amber-700">borderline: {other.view.earnYield < 0 ? '−' : ''}{n(Math.abs(other.view.earnYield), 1)}% as {VALUE_BUCKETS[other.bucket].label.toLowerCase()}</span>}
          {leap && <span className="block text-[11px] text-amber-700">counts on a {pc(c.margin)} margin, {pc(today * 100)} today</span>}
        </button>
        {/* No room for a column of its own on a phone. */}
        {answered && <span className="block mt-1 sm:hidden"><ValueMarks answers={c.answers} draft={c.draft} /></span>}
      </td>
      <td className="px-3 py-2.5 text-right mono text-[13px] text-gray-600 hidden sm:table-cell">{v.clean == null ? 'Loss' : times(v.clean)}</td>
      <td className="px-3 py-2.5 text-right mono text-[13px] text-gray-600">{times(v.power)}</td>
      <td className={`px-3 py-2.5 text-right mono text-[13px] font-semibold ${VALUE_YIELD_TONE[v.verdict]}`}>
        {v.earnYield == null ? '–' : `${v.earnYield < 0 ? '−' : ''}${n(Math.abs(v.earnYield), 1)}%`}
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap hidden sm:table-cell"><ValueMarks answers={c.answers} draft={c.draft} /></td>
    </tr>
  );
}

function ValueOverview({ portfolioId, onOpenTicker }) {
  const [overview, setOverview] = useState(undefined);   // undefined = loading, null = failed
  const [figures, setFigures] = useState({});            // symbol → {at, data} | {error}
  const [chosen, setChosen] = useState(null);
  const [grouped, setGrouped] = useState(() => localStorage.getItem('value_overview_sort') !== 'yield');
  const [run, setRun] = useState(0);                     // raised by "Refresh figures"
  const forced = React.useRef(false);

  const load = () => {
    setOverview(undefined);
    fetch(VALUE_OVERVIEW_API)
      .then(r => { if (!r.ok) throw new Error(); return r.json(); })
      .then(d => {
        const keys = d.lists.map(l => `${l.kind}${l.id}`);
        let saved = [];
        try { saved = JSON.parse(localStorage.getItem('value_overview_lists')) || []; } catch {}
        saved = saved.filter(k => keys.includes(k));
        // First visit: the portfolio open in Holdings, plus every watchlist.
        const first = keys.filter(k => k === `portfolio${portfolioId}` || k.startsWith('watchlist'));
        setChosen(saved.length ? saved : first.length ? first : keys);
        setOverview(d);
      })
      .catch(() => setOverview(null));
  };
  useEffect(load, []);

  const companies = overview && chosen ? valueCompanies(overview, chosen) : [];
  const wanted = companies.map(c => c.symbol).join(',');

  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    const refresh = forced.current;
    forced.current = false;
    const queue = [], ready = {};
    for (const s of wanted.split(',')) {
      const hit = refresh ? null : valueStoredFigures(s);
      if (hit) ready[s] = hit; else queue.push(s);
    }
    setFigures(prev => ({ ...prev, ...ready }));

    const get = async (symbol, last) => {
      try {
        const r = await fetch(`${WORKER_URL}?value_view=${encodeURIComponent(symbol)}${refresh ? '&refresh=1' : ''}`);
        const d = await r.json();
        if (!r.ok || !d.ttm) throw new Error(d.error || 'No figures found');
        const hit = valueStoreFigures(symbol, d);
        if (!gone) setFigures(prev => ({ ...prev, [symbol]: hit }));
        return true;
      } catch (e) {
        if (last && !gone) setFigures(prev => (prev[symbol]?.data ? prev : { ...prev, [symbol]: { error: e.message } }));
        return false;
      }
    };
    // The first call alone, so the Worker signs in to Yahoo once and not three
    // times. Then three at a time: Yahoo refuses a burst (429). What failed gets
    // one more try after a pause.
    (async () => {
      const failed = [];
      const next = async () => {
        while (queue.length && !gone) { const s = queue.shift(); if (!await get(s, false)) failed.push(s); }
      };
      if (queue.length) { const s = queue.shift(); if (!await get(s, false)) failed.push(s); }
      await Promise.all([next(), next(), next()]);
      if (failed.length && !gone) await new Promise(r => setTimeout(r, 5000));
      for (const s of failed) { if (gone) return; await get(s, true); }
    })();
    return () => { gone = true; };
  }, [wanted, run]);

  if (overview === undefined) return <div className="text-center text-gray-300 text-[12px] py-12"><span className="spin inline-block mr-1">↻</span> Loading…</div>;
  if (overview === null) return (
    <div className="text-center text-[12px] text-gray-400 py-12">Could not load your lists.{' '}
      <button onClick={load} className="text-blue-500 font-medium">Try again</button></div>);
  if (!overview.lists.length) return <div className="text-center text-[13px] text-gray-400 py-12">Add a holding or a watchlist company first, and it will show up here.</div>;

  const toggle = key => {
    const next = chosen.includes(key) ? chosen.filter(k => k !== key) : [...chosen, key];
    if (!next.length) return;
    localStorage.setItem('value_overview_lists', JSON.stringify(next));
    setChosen(next);
  };
  const setSort = byBucket => { localStorage.setItem('value_overview_sort', byBucket ? 'bucket' : 'yield'); setGrouped(byBucket); };
  const refreshAll = () => { forced.current = true; setRun(r => r + 1); };

  const rows = [], broken = [], waiting = [];
  for (const c of companies) {
    const f = figures[c.symbol];
    if (f?.data) rows.push({ ...c, ...valueResolve(f.data, c.mine), name: c.company || c.ticker, data: f.data, at: f.at });
    else (f?.error ? broken : waiting).push(c);
  }
  rows.sort(valueByYield);
  const count = verdict => rows.filter(r => r.view.verdict === verdict).length;
  const oldest = rows.length ? new Date(Math.min(...rows.map(r => r.at))) : null;
  const groups = grouped
    ? Object.keys(VALUE_BUCKETS).map(b => [VALUE_BUCKETS[b], rows.filter(r => r.bucket === b)]).filter(([, r]) => r.length)
    : [[null, rows]];
  const chip = on => `text-[12px] font-medium px-3 py-1.5 rounded-full border ${on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-500 border-gray-200'}`;
  const open = c => onOpenTicker({ ticker: c.ticker, yhTicker: c.yh_ticker, company: c.company, ccy: c.ccy, origin: 'value' });

  return (
    <div>
      <div className="px-4 pt-3 pb-3 bg-white border-b border-gray-100">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Lists to show">
          {overview.lists.map(l => {
            const key = `${l.kind}${l.id}`, on = chosen.includes(key);
            return <button key={key} aria-pressed={on} onClick={() => toggle(key)} className={chip(on)}>{l.name}</button>;
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mt-3">
          <div className="text-[12px] text-gray-600">
            <span className="text-emerald-600 font-semibold">{count('pass')} pass</span> the 5% test,{' '}
            <span className="text-amber-600 font-semibold">{count('near')} on the line</span>,{' '}
            <span className="text-red-500 font-semibold">{count('fail')} fail</span>, {count('none')} without a test
            {waiting.length > 0 && <span className="text-gray-400"> · <span className="spin inline-block">↻</span> {waiting.length} to go</span>}
          </div>
          <div className="flex gap-3 text-[12px]" role="group" aria-label="Sort">
            <button aria-pressed={grouped} onClick={() => setSort(true)} className={grouped ? 'font-semibold text-gray-900' : 'text-gray-400'}>By bucket</button>
            <button aria-pressed={!grouped} onClick={() => setSort(false)} className={!grouped ? 'font-semibold text-gray-900' : 'text-gray-400'}>By yield</button>
          </div>
        </div>
      </div>

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-gray-100 border-b border-gray-200 text-xs text-gray-500">
                <th className="px-4 py-2 text-left font-normal">Company</th>
                <th className="px-3 py-2 text-right font-normal hidden sm:table-cell" title="Price against the last 12 months’ earnings">Today</th>
                <th className="px-3 py-2 text-right font-normal" title="Price against earnings power, or against a normal year">Power</th>
                <th className="px-3 py-2 text-right font-normal">Yield</th>
                <th className="px-3 py-2 text-right font-normal hidden sm:table-cell" title="Business (three questions) and Management (two)">Business, Mgmt</th>
              </tr>
            </thead>
            {groups.map(([bucket, list], g) => (
              <tbody key={bucket ? bucket.label : g}>
                {bucket && (
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th colSpan={5} scope="rowgroup" className="px-4 pt-4 pb-1.5 text-left text-[12px] font-semibold text-gray-700">{bucket.label} <span className="font-normal text-gray-400">{list.length}</span></th>
                  </tr>
                )}
                {list.map(c => <ValueOverviewRow key={c.symbol} c={c} showBucket={!grouped} onOpen={() => open(c)} />)}
              </tbody>
            ))}
          </table>
        </div>
      )}

      {broken.length > 0 && (
        <div className="mx-4 mt-4 text-[12px] text-gray-500">
          <div className="font-semibold text-gray-700">No figures</div>
          {broken.map(c => (
            <div key={c.symbol} className="mt-1">
              <button onClick={() => open(c)} className="font-medium text-blue-500">{c.ticker}</button> <span title={figures[c.symbol].error}>{c.company}. {/^404|no financial statements/i.test(figures[c.symbol].error) ? `Yahoo Finance has none for ${c.yh_ticker}.` : 'They could not be fetched just now. Refresh to try again.'}</span>
            </div>
          ))}
        </div>
      )}

      <div className="px-4 py-4 text-[11px] text-gray-400">
        ✓ yes, ~ partly, ✕ no, ? unknown. Your own answers count before the AI’s drafts.
        {oldest && <> Oldest figures here fetched {cphDate(oldest)} {cphTime(oldest)}.</>}{' '}
        <button disabled={waiting.length > 0} onClick={refreshAll} className="text-blue-500 font-medium disabled:opacity-40">Refresh figures</button>
      </div>
    </div>
  );
}
