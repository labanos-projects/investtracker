// ─── value.js — the Value 3.0 section of the company page ────────────────────
//
// Figures from the Worker's ?value_view= (no AI, no login), maths in
// value_engine.js, the user's own choices in php/value_views.php. A field the
// user has not touched is stored as null and keeps following the data.

const VALUE_AUTO = { bucket: null, growth: null, margin: null };
const VALUE_TONE = {
  pass: { box: 'bg-emerald-50 border-emerald-100', text: 'text-emerald-700', bar: 'bg-emerald-500', title: 'Price passes the 5% test' },
  near: { box: 'bg-amber-50 border-amber-100',     text: 'text-amber-700',   bar: 'bg-amber-400',   title: 'Price is right on the line' },
  fail: { box: 'bg-red-50 border-red-100',         text: 'text-red-600',     bar: 'bg-red-400',     title: 'Price fails the 5% test' },
  none: { box: 'bg-gray-50 border-gray-100',       text: 'text-gray-600',    bar: 'bg-gray-300',    title: 'No price test' },
};

function ValueSlider({ id, label, value, note, max, own, onChange }) {
  return (
    <div>
      <label htmlFor={id} className="flex items-baseline justify-between text-[12px] text-gray-600">
        <span>{label}</span><span className="mono font-semibold text-gray-900">{n(value, 1)}%</span>
      </label>
      <input id={id} type="range" min="0" max={max} step="0.5" value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full h-8 accent-gray-900 cursor-pointer" />
      <div className="text-[11px] text-gray-400">{own ? 'your choice' : note}</div>
    </div>
  );
}

function ValuePanel({ ticker, yhTicker, user }) {
  const [data,  setData]  = useState(undefined);      // undefined = loading, null = failed
  const [error, setError] = useState(null);
  const [mine,  setMine]  = useState(VALUE_AUTO);
  const [saveFailed, setSaveFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const timer = React.useRef(null);
  const touched = React.useRef(false);

  useEffect(() => {
    let gone = false;
    setData(undefined); setError(null);
    fetch(`${WORKER_URL}?value_view=${encodeURIComponent(yhTicker)}${attempt ? '&refresh=1' : ''}`)
      .then(async r => { const d = await r.json(); if (!r.ok || !d.ttm) throw new Error(d.error || 'No figures found'); return d; })
      .then(d => { if (!gone) setData(d); })
      .catch(e => { if (!gone) { setData(null); setError(e.message); } });
    return () => { gone = true; };
  }, [yhTicker, attempt]);

  useEffect(() => {
    let gone = false;
    touched.current = false;
    setMine(VALUE_AUTO); setSaveFailed(false);
    if (user) {
      fetch(`${VALUE_VIEWS_API}?ticker=${encodeURIComponent(ticker)}`)
        .then(r => r.ok ? r.json() : null)
        // Something moved before the answer came: the newer choice stands.
        .then(row => { if (!gone && row && !touched.current) setMine({ ...VALUE_AUTO, ...row }); })
        .catch(() => {});
    }
    return () => { gone = true; };
  }, [ticker, user?.id]);

  // Saved shortly after the last change, so dragging a slider is one write. The
  // ticker is bound here: leaving the page must not save under the next company.
  const change = (next) => {
    touched.current = true;
    setMine(next); setSaveFailed(false);
    if (!user) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      fetch(VALUE_VIEWS_API, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ ticker, ...next }) })
        .then(r => { if (!r.ok) throw new Error(); })
        .catch(() => setSaveFailed(true));
    }, 600);
  };

  const shell = (body, right, below) => (
    <div className="mx-4 mb-4">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-[13px] font-semibold text-gray-600 uppercase tracking-wide">Value 3.0</h2>
        {right}
      </div>
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-4">{body}</div>
      {below}
    </div>
  );

  if (data === undefined) return shell(
    <div className="text-center text-gray-300 text-[12px]"><span className="spin inline-block mr-1">↻</span> Loading figures…</div>);
  if (data === null) return shell(
    <div className="text-center text-[12px] text-gray-400">
      Could not get the figures for {yhTicker}: {error}{' '}
      <button onClick={() => setAttempt(a => a + 1)} className="text-blue-500 font-medium hover:underline">Try again</button>
    </div>);

  const { auto, bucket, start, growth, margin, view: v, options } = valueResolve(data, mine);
  const pick = b => change({ bucket: b === auto ? null : b, growth: null, margin: null });
  const tone   = VALUE_TONE[v.verdict];
  const warnings = valueWarnings(data, bucket, v);
  const isBank = bucket === 'bank', isEarly = bucket === 'early';
  const changed = mine.bucket !== null || mine.growth !== null || mine.margin !== null;
  const times  = x => x == null ? '–' : `${n(x, 1)}×`;

  const prices = [
    { label: '1.0 Assets', value: times(v.assets), sub: v.assets == null ? 'no tangible book value' : 'price to tangible book' },
    { label: '2.0 Earnings', value: v.clean == null ? 'Loss' : times(v.clean), sub: isBank ? 'today’s net profit' : valueAcquirer(data) ? 'operating profit before amortisation, after tax' : 'today’s operating profit after tax' },
    isBank && v.rising ? { label: '3.0 Power', value: times(v.power), sub: growth > 0 ? `profit ${VALUE_YEARS} years ahead` : 'profit of the last 12 months, no growth' }
    : isBank ? { label: 'Normal year', value: times(v.power), sub: v.period ? `average profit ${v.period[0]}–${v.period[1]}` : '' }
    : isEarly ? { label: '3.0 Power', value: '–', sub: 'too early to say' }
    : bucket === 'cyclical' && growth === 0 ? { label: 'Normal year', value: times(v.power), sub: 'average margin on today’s sales' }
    : { label: '3.0 Power', value: times(v.power), sub: `earnings power ${VALUE_YEARS} years ahead` },
  ];

  return shell(
    <div>
      <div className={`rounded-lg border px-3 py-2.5 ${tone.box}`}>
        <div className={`text-[14px] font-semibold ${tone.text}`}>{tone.title}</div>
        <div className="text-[12px] text-gray-600 mt-0.5">
          {v.earnYield == null
            ? VALUE_BUCKETS.early.why
            : v.earnYield <= 0
              ? 'These assumptions give no earnings.'
              : <>Earnings yield {n(v.earnYield, 1)}%, or {times(v.power)}. The aim is at least {VALUE_HURDLE}%, or {100 / VALUE_HURDLE}×.</>}
        </div>
        {v.earnYield != null && (
          <div className="relative h-2 rounded-full bg-white mt-2.5 mb-1" aria-hidden="true">
            <div className={`h-2 rounded-full ${tone.bar}`} style={{ width: `${Math.max(0, Math.min(100, v.earnYield * 10))}%` }} />
            <div className="absolute -top-1 -bottom-1 w-0.5 bg-gray-900" style={{ left: `${VALUE_HURDLE * 10}%` }} />
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-3 mt-4">
        {prices.map(p => (
          <div key={p.label}>
            <div className="text-[11px] text-gray-400">{p.label}</div>
            <div className="text-[17px] font-semibold mono text-gray-900">{p.value}</div>
            <div className="text-[11px] text-gray-400 leading-tight">{p.sub}</div>
          </div>
        ))}
      </div>

      {options && (
        <div className="border-t border-gray-100 mt-4 pt-3">
          <div className="text-[13px] font-semibold text-gray-900">Borderline: two buckets fit</div>
          <p className="text-[12px] text-gray-500 mt-0.5 mb-2">The figures can’t settle it, and it decides the price test. Pick the one you believe.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {options.map(o => (
              <button key={o.bucket} aria-pressed={o.bucket === bucket} onClick={() => o.bucket !== bucket && pick(o.bucket)}
                className={`text-left rounded-lg border px-3 py-2.5 ${o.bucket === bucket ? 'border-gray-900 bg-gray-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-[12px] font-semibold text-gray-900">{VALUE_BUCKETS[o.bucket].label}</span>
                  <span className={`text-[14px] font-semibold mono ${VALUE_TONE[o.view.verdict].text}`}>{o.view.earnYield < 0 ? '−' : ''}{n(Math.abs(o.view.earnYield), 1)}%</span>
                </span>
                <span className="block text-[12px] text-gray-600 mt-1">{valueBelief(o)}</span>
                <span className="block text-[11px] text-gray-400 mt-1">{o.bucket !== bucket ? 'Use this one' : mine.bucket === null ? 'Counts now (automatic)' : 'Counts now (your choice)'}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="border-t border-gray-100 mt-4 pt-3">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="value-bucket" className="text-[12px] text-gray-600">Bucket</label>
          <select id="value-bucket" value={bucket}
            onChange={e => pick(e.target.value)}
            className="text-[13px] font-medium border border-gray-200 rounded-lg px-2 py-1.5 bg-white">
            {Object.entries(VALUE_BUCKETS).map(([k, b]) => <option key={k} value={k}>{b.label}{k === auto ? ' (automatic)' : ''}</option>)}
          </select>
        </div>
        {!isEarly && <p className="text-[12px] text-gray-500 mt-1.5">{VALUE_BUCKETS[bucket].why}</p>}
      </div>

      {!isBank && !isEarly && (
        <div className="border-t border-gray-100 mt-3 pt-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
            <ValueSlider id="value-growth" label="Growth a year, three years" max="60" value={growth} own={mine.growth !== null}
              note={start.growthNote} onChange={x => change({ ...mine, growth: x })} />
            <ValueSlider id="value-margin" label="Operating margin when mature" max="75" value={margin} own={mine.margin !== null}
              note={start.marginNote} onChange={x => change({ ...mine, margin: x })} />
          </div>
          {v.neededMargin != null && (
            <p className="text-[12px] text-gray-700 mt-3">
              <span className="font-semibold">What you have to believe: </span>
              {v.neededMargin > 75
                ? 'at this growth, no realistic margin gives 5%.'
                : `at this growth, an operating margin of ${n(v.neededMargin, 1)}% gives exactly 5%.`}
            </p>
          )}
        </div>
      )}
      {isBank && v.rising && (
        <div className="border-t border-gray-100 mt-3 pt-3">
          <ValueSlider id="value-growth" label="Profit growth a year, three years" max="60" value={growth} own={mine.growth !== null}
            note={start.growthNote} onChange={x => change({ ...mine, growth: x })} />
        </div>
      )}
      {isBank && v.roe != null && (
        <p className="text-[12px] text-gray-700 border-t border-gray-100 mt-3 pt-3">
          <span className="font-semibold">Return on equity {v.roe < 0 ? '−' : ''}{n(v.roe * 100, 1)}%.</span>{' '}
          Paying more than book value only makes sense while this stays above what you require, often around 10%.
        </p>
      )}

      {warnings.length > 0 && (
        <ul className="mt-3 text-[12px] text-amber-800 bg-amber-50 rounded-lg px-3 py-2 space-y-1">
          {warnings.map(w => <li key={w}>{w}</li>)}
        </ul>
      )}
      {saveFailed && <div className="mt-2 text-[11px] text-red-500">Your choices could not be saved.</div>}
      <div className="mt-3 text-[11px] text-gray-400">
        {data.ttm.basis === 'fiscal year' ? 'Fiscal year' : '12 months'} to {data.ttm.end.split('-').reverse().join('.')}, from Yahoo Finance. Share count held flat.
      </div>
    </div>,
    changed && (
      <button onClick={() => change(VALUE_AUTO)} className="text-[11px] text-gray-400 hover:text-gray-700">Reset to automatic</button>
    ),
    user && <ValueQuestions key={ticker} ticker={ticker} yhTicker={yhTicker} facts={valueFacts(data, bucket)} />
  );
}
