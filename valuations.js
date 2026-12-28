// ─── Valuation calculation engine ─────────────────────────────────────
//
// NOTE: projectScenario/calcScenarioFV are mirrored server-side in
// cloudflare/valuation_model.js, which runs the same projection BEFORE saving so
// it can flag an implausible result. If you change the maths here, change it
// there — a divergence shows up as a model the sanity gate approved and this
// panel then renders differently.

// Project 5-year financials for a scenario, interpolating margins from Y0 to targets.
function projectScenario(sc, y0) {
  const n    = sc.proj_years || 5;
  const gm0  = y0.gross_profit / y0.revenue;
  const om0  = y0.op_income   / y0.revenue;
  let rev    = Number(y0.revenue);
  let shares = Number(y0.shares);
  const rows = [];
  for (let i = 1; i <= n; i++) {
    rev    = rev    * (1 + Number(sc.rev_growth));
    shares = shares * (1 + Number(sc.shr_chg));
    const t  = i / n;
    const gm = gm0 + (Number(sc.tgt_gm) - gm0) * t;
    const om = om0 + (Number(sc.tgt_om) - om0) * t;
    const ni = rev * om * Number(sc.op_conv);
    rows.push({ year: i, rev, gm, om, ni, shares, eps: ni / shares });
  }
  return rows;
}

// Compute weighted fair value (discounted terminal EPS × exit multiple) and buy target.
function calcScenarioFV(sc, projRows) {
  const termEPS = projRows[projRows.length - 1].eps;
  const n = sc.proj_years || 5;
  const r = Number(sc.disc_rt) || 0.08;
  const multiples = Array.isArray(sc.multiples) ? sc.multiples : [];
  let wFV = 0, wSum = 0;
  for (const m of multiples) {
    const px = termEPS * Number(m.multiple) / Math.pow(1 + r, n);
    wFV  += px * Number(m.weight);
    wSum += Number(m.weight);
  }
  const fv = wSum > 0 ? wFV / wSum : 0;
  return { fv, buyTarget: fv * (1 - Number(sc.mos || 0.20)), termEPS };
}

// ─── NewsPanel ─────────────────────────────────────────────────────────────
//
// Two buckets, because the worker now tells them apart.
//
//   news     — articles that name THIS company. The list proper.
//   related  — articles that name a peer or the sector but not the company.
//              Collapsed by default: "Lilly beats on Q2" is worth having on a
//              Novo page, but it is not Novo news and must not pretend to be.
//
// Anything matching neither is already gone before it reaches us. That is the
// fix for the panel that used to show Tibetan antelopes under NOVO-B.CO — the
// filtering belongs next to the resolution, in cloudflare/news.js, not here.
const NEWS_PREVIEW = 5;

function NewsPanel({ yhTicker, company }) {
  const [data,        setData]        = useState(null);  // null = loading
  const [error,       setError]       = useState(null);
  const [expanded,    setExpanded]    = useState(false);
  const [showRelated, setShowRelated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setData(null); setError(null); setExpanded(false); setShowRelated(false);

    // The company name goes with the request. The page already has it, and it
    // is the query the worker gets the most out of — resolution should not
    // depend on a quoteSummary round-trip we can spare it.
    const params = new URLSearchParams({ news: yhTicker });
    if (company) params.set('name', company);

    fetch(`${WORKER_URL}?${params}`)
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        if (d.error && !(d.news || []).length) setError(d.error);
        else setData(d);
      })
      .catch(() => { if (!cancelled) setError('network'); });
    return () => { cancelled = true; };
  }, [yhTicker, company]);

  const timeAgo = (unix) => {
    if (!unix) return '';
    const diff = Math.floor((Date.now() / 1000) - unix);
    if (diff < 3600)  return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  };

  const news    = data?.news || [];
  const related = data?.related || [];
  const visible = expanded ? news : news.slice(0, NEWS_PREVIEW);
  const hasMore = news.length > NEWS_PREVIEW;

  const Row = ({ item, dim, last }) => (
    <a href={item.link} target="_blank" rel="noopener noreferrer"
      className={`flex gap-3 items-start px-4 py-3 hover:bg-gray-50 transition-colors group ${last ? '' : 'border-b border-gray-100'}`}>
      {item.thumbnail && (
        <img src={item.thumbnail} alt="" className={`w-12 h-12 rounded-lg object-cover shrink-0 mt-0.5 bg-gray-100 ${dim ? 'opacity-60' : ''}`} />
      )}
      <div className="flex-1 min-w-0">
        <p className={`text-[13px] font-medium leading-snug group-hover:text-blue-700 transition-colors line-clamp-2 ${dim ? 'text-gray-500' : 'text-gray-800'}`}>
          {item.title}
        </p>
        <div className="flex items-center gap-2 mt-1">
          <span className="text-[11px] text-gray-400">{item.publisher}</span>
          {item.time && <><span className="text-gray-300 text-[10px]">·</span>
          <span className="text-[11px] text-gray-400 mono">{timeAgo(item.time)}</span></>}
        </div>
      </div>
      <span className="text-gray-300 group-hover:text-gray-400 text-[13px] shrink-0 mt-0.5 transition-colors">↗</span>
    </a>
  );

  return (
    <div className="mx-4 mb-6">
      <div className="flex items-baseline justify-between mb-2">
        <h2 className="text-[13px] font-semibold text-gray-600 uppercase tracking-wide">News</h2>
        {/* What the worker decided this ticker IS. A wrong resolution is the
            one failure this panel cannot detect on its own, so it says so
            out loud rather than silently listing someone else's news. */}
        {data?.resolved?.company && (
          <span className="text-[10px] text-gray-400 truncate ml-3">
            {data.resolved.company}
            {data.resolved.symbol && data.resolved.symbol !== yhTicker && (
              <span className="mono"> · {data.resolved.symbol}</span>
            )}
          </span>
        )}
      </div>

      {data === null && !error && (
        <div className="flex items-center gap-2 text-gray-400 text-[13px] py-4">
          <svg className="spin w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
          </svg>
          Loading news…
        </div>
      )}

      {error && (
        <div className="text-[13px] text-gray-400 py-4">Could not load news.</div>
      )}

      {data && news.length === 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-6 text-center text-gray-400 text-sm">
          No recent news found for {data.resolved?.company || yhTicker}.
        </div>
      )}

      {news.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
          {visible.map((item, i) => (
            <Row key={item.link || i} item={item} last={i === visible.length - 1 && !hasMore} />
          ))}
          {hasMore && (
            <button onClick={() => setExpanded(e => !e)}
              className="w-full px-4 py-2.5 text-[12px] text-blue-500 hover:text-blue-700 hover:bg-blue-50 transition-colors flex items-center justify-center gap-1 font-medium">
              {expanded
                ? <>Show less <span className="text-[10px]">▲</span></>
                : <>Show {news.length - NEWS_PREVIEW} more <span className="text-[10px]">▼</span></>}
            </button>
          )}
        </div>
      )}

      {/* Sector and peer coverage, one click away and visually subordinate. */}
      {related.length > 0 && (
        <div className="mt-2">
          <button onClick={() => setShowRelated(s => !s)}
            className="text-[11px] text-gray-400 hover:text-gray-600 transition-colors flex items-center gap-1">
            <span className="text-[9px]">{showRelated ? '▲' : '▼'}</span>
            {related.length} related {related.length === 1 ? 'story' : 'stories'} in the sector
          </button>
          {showRelated && (
            <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden mt-1.5">
              {related.map((item, i) => (
                <Row key={item.link || i} item={item} dim last={i === related.length - 1} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Model provenance ────────────────────────────────────────────────
//
// The panel used to render a fair value and an upside percentage with nothing
// to say where they came from, so a model built from a language model's memory
// was indistinguishable from one built from a 10-K. That is how ServiceNow came
// to show a large upside off a pre-split share count for months.
//
// Models generated before the rework carry no `data_quality`; their only tell
// was a parenthetical in the notes. Match it, and mark them unverified until
// they are regenerated.
const LEGACY_TRAINING_RE = /financials from training data/i;

const FLAG_TEXT = {
  share_count_reconciliation_failed:
    'Reported share count could not be reconciled with market cap ÷ price.',
  share_count_drift:
    'Diluted shares sit more than 20% from the market-implied count — check for a split or a restatement.',
  implausible_upside:
    'Blended fair value is more than double the current price. Treat the upside as a hypothesis, not a finding.',
  baseline_pe_diverges_from_market:
    'Baseline earnings imply an entry P/E well away from the market’s trailing P/E.',
  base_exit_multiple_above_current_pe:
    'The base case exits above today’s multiple, so it assumes a re-rating on top of growth.',
  exit_multiple_ignores_margin_expansion:
    'The base case expands operating margin AND still exits near today’s multiple. Today’s multiple is high partly because earnings are depressed, so this counts the same recovery twice.',
  no_observed_pe_range:
    'No five-year P/E range was found, so nothing has confirmed the exit multiple.',
  acquirer_check_failed:
    'Could not check whether this company keeps buying others. If it does, this method undervalues it: regenerate.',
  acquirer_multiple_above_ceiling:
    'The base case exits at a higher multiple than the observed one, so part of the value is a re-rating.',
  acquirer_no_multiple_range:
    'No range of multiples was found, so the exit multiple rests on today’s alone.',
  acquirer_margin_leap:
    'The base case needs a much higher margin than the accounts show today. Most of the value rests on that improvement.',
  acquirer_high_debt:
    'Net debt ends above four times profit in the base case, so the purchases assumed may need new shares.',
  acquirer_future_deals:
    'More than a third of the base value comes from purchases that have not been made yet.',
  acquirer_outside_owners_unknown:
    'Co-owners of the subsidiaries may be entitled to part of the profit. Their share was not found, so none is deducted.',
  baseline_year_stale:
    'The last full fiscal year is 9+ months old — results reported since it closed are not in the baseline.',
};

function ValuationQualityBanner({ model, pageCurrency }) {
  const [open, setOpen] = React.useState(false);

  const flags   = Array.isArray(model.flags) ? model.flags : [];
  const diag    = (model.diagnostics && typeof model.diagnostics === 'object') ? model.diagnostics : null;
  const legacy  = !model.data_quality && LEGACY_TRAINING_RE.test(model.notes || '');
  const manual  = !model.data_quality && !legacy;

  // The model is denominated in whatever currency the generator resolved. When
  // that disagrees with the currency this page is quoting, the fair value and
  // the price are not comparable and no percentage between them means anything.
  // Say so — this is a units error, and units errors are the one class this
  // panel has consistently rendered as a confident number.
  const ccyMismatch = !!(model.currency && pageCurrency && model.currency !== pageCurrency);

  // A clean generated model and a hand-built one both earn silence. Only
  // something actually worth knowing gets a banner.
  if (!legacy && !flags.length && !diag && !ccyMismatch) return null;
  if (manual && !flags.length && !diag && !ccyMismatch) return null;

  const tone = (legacy || flags.length || ccyMismatch)
    ? { box: 'bg-amber-50 border-amber-200', text: 'text-amber-800', sub: 'text-amber-700', icon: '⚠' }
    : { box: 'bg-gray-50 border-gray-200',   text: 'text-gray-600',  sub: 'text-gray-500',  icon: '✓' };

  const srcs = diag?.field_sources || {};
  const srcLabel = Object.keys(srcs).length
    ? Object.entries(srcs).map(([k, v]) => `${k.replace(/_/g, ' ')} ← ${v}`).join(' · ')
    : null;

  return (
    <div className={`rounded-xl border ${tone.box} px-3 py-2 mb-2`}>
      <div className="flex items-start gap-2">
        <span className={`text-[12px] leading-4 ${tone.text}`}>{tone.icon}</span>
        <div className="flex-1 min-w-0">
          {ccyMismatch && (
            <div className={`text-[11px] font-semibold ${tone.text}`}>
              Currency mismatch — model in {model.currency}, page quoting {pageCurrency}
            </div>
          )}
          {ccyMismatch && (
            <div className={`text-[10px] ${tone.sub} leading-relaxed mt-0.5`}>
              This model was built against a different listing than the one priced above, so the
              upside below is measured against the model’s own price rather than the page’s.
              Regenerate to rebuild it on the listing you hold.
            </div>
          )}

          {legacy && (
            <div className={`text-[11px] font-semibold ${tone.text} ${ccyMismatch ? 'mt-1.5' : ''}`}>
              Unverified — built from recalled financials, not filings
            </div>
          )}
          {legacy && (
            <div className={`text-[10px] ${tone.sub} leading-relaxed mt-0.5`}>
              This model predates the filings-backed generator. Its historical figures were
              never checked against a 10-K. Regenerate before trusting the fair value.
            </div>
          )}

          {flags.map(f => (
            <div key={f} className={`text-[10px] ${tone.sub} leading-relaxed ${(legacy || ccyMismatch) ? 'mt-1' : ''}`}>
              {FLAG_TEXT[f] || f}
            </div>
          ))}

          {!legacy && !ccyMismatch && !flags.length && diag && (
            <div className={`text-[10px] ${tone.sub}`}>Actuals resolved from filings; sanity checks passed.</div>
          )}

          {diag && (
            <button onClick={() => setOpen(o => !o)}
              className={`text-[10px] ${tone.sub} underline underline-offset-2 hover:opacity-70 mt-1`}>
              {open ? 'Hide provenance' : 'Show provenance'}
            </button>
          )}

          {open && diag && (
            <div className="mt-1.5 space-y-0.5">
              {srcLabel && (
                <div className="text-[10px] text-gray-500 mono break-words">{srcLabel}</div>
              )}
              {diag.resolved_symbol && (
                <div className="text-[10px] text-gray-500 mono">
                  resolved from {diag.resolved_symbol}
                  {diag.stored_as && diag.stored_as !== diag.resolved_symbol ? ` · stored as ${diag.stored_as}` : ''}
                </div>
              )}
              {diag.fx?.applied && (
                <div className="text-[10px] text-gray-500 mono">
                  {diag.fx.reporting_currency} → {diag.fx.quote_currency} at {diag.fx.rate}
                  {diag.fx.pair ? ` (${diag.fx.pair})` : ''}
                </div>
              )}
              {diag.baseline_pe != null && diag.market_pe != null && (
                <div className="text-[10px] text-gray-500 mono">
                  baseline P/E {diag.baseline_pe}x vs market {Number(diag.market_pe).toFixed(1)}x
                </div>
              )}
              {diag.method === 'acquirer' && (
                <div className="text-[10px] text-gray-500 mono">
                  EV/EBITA today {diag.ev_ebita_today != null ? `${diag.ev_ebita_today}x` : 'n/a'}
                  {diag.ev_ebita_range ? ` · ${diag.ev_ebita_range.basis === 'own' ? 'own 5-year' : 'peers today,'} median ${diag.ev_ebita_range.median}x` : ''}
                  {diag.ev_ebita_peers?.length > 0 && ` (${diag.ev_ebita_peers.map(p => `${p.symbol} ${p.multiple}x`).join(', ')})`}
                  {diag.base_multiple_ceiling != null ? ` · base ceiling ${diag.base_multiple_ceiling}x` : ''}
                </div>
              )}
              {diag.margin_adjusted_ceiling != null && (
                <div className="text-[10px] text-gray-500 mono">
                  exit multiple ceiling {diag.margin_adjusted_ceiling}x after {diag.margin_uplift}x margin uplift
                </div>
              )}
              {diag.years_resolved?.length > 0 && (
                <div className="text-[10px] text-gray-500 mono">
                  fiscal years {diag.years_resolved[0]}–{diag.years_resolved[diag.years_resolved.length - 1]}
                  {diag.edgar_cik ? ` · EDGAR CIK ${diag.edgar_cik}` : ''}
                </div>
              )}
              {Array.isArray(diag.sources) && diag.sources.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {diag.sources.slice(0, 5).map((u, i) => (
                    <a key={i} href={u} target="_blank" rel="noopener noreferrer"
                      className="text-[9px] text-blue-500 hover:text-blue-700 bg-white border border-gray-200 rounded px-1.5 py-0.5">
                      source {i + 1} ↗
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const VALUATION_STEPS = [
  ['data',     'Filed results and market data'],
  ['research', 'AI research on guidance, consensus and multiples'],
  ['done',     'Building the bear, base and bull cases'],
];

// ─── ValuationPanel component ─────────────────────────────────────────
//
// `ticker` and `yhTicker` are not interchangeable and the panel needs both.
// `ticker` is the storage key — valuation_models is keyed on it and loadModel
// looks up by it. `yhTicker` is the LISTING, which decides the exchange, the
// price and therefore the currency the entire model is denominated in. The
// panel used to send only `ticker`, so ASML.AS in EUR on this page was valued
// as bare ASML on Nasdaq in USD.
function ValuationPanel({ ticker, yhTicker, portfolioId, currentPrice, currency, user, onRequireLogin }) {
  const { useState, useEffect, useCallback } = React;
  const [model,      setModel]     = useState(null);
  const [loading,    setLoading]   = useState(true);
  const [expanded,   setExpanded]  = useState(false);
  const [activeTab,  setActiveTab] = useState('base');
  const [generating, setGenerating]= useState(false);
  const [reached,    setReached]   = useState([]);
  const [genError,   setGenError]  = useState(null);
  const [editMode,   setEditMode]  = useState(false);
  const [originalModel, setOriginalModel] = useState(null);
  const [showActuals, setShowActuals] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleActualsChange = (field, value) => {
    setModel(prevModel => {
      const newModel = { ...prevModel };
      const actualsY0 = newModel.actuals.find(a => a.label === 'Y0');
      if (actualsY0) {
        actualsY0[field] = value;
      }
      return newModel;
    });
  };

  const handleBasisChange = (field, value) =>
    setModel(prev => ({ ...prev, basis: { ...prev.basis, [field]: value } }));

  const handleSave = async () => {
    setSaving(true);
    setGenError(null);
    try {
      const today = new Date().toISOString().split('T')[0];
      const payload = {
        ...model,
        model_date: today,
        notes: `Model with manuel user input on ${today}`,
        portfolio_id: portfolioId,
        // `...model` above carries the generator's provenance forward, and a
        // hand-edited model is no longer the pipeline's claim. Without this the
        // banner would assert filings-backed sources and passed sanity checks
        // over figures a human has since changed by hand — which is the exact
        // failure this provenance was added to prevent.
        data_quality: null,
        flags: null,
        diagnostics: null,
      };
      const res = await fetch(VALUATIONS_API, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setGenError(data.error || 'Save failed');
        setSaving(false);
      } else {
        setEditMode(false);
        setSaving(false);
        loadModel();
      }
    } catch (e) {
      setGenError(e.message);
      setSaving(false);
    }
  };

  const handleCancel = () => {
    setModel(originalModel);
    setEditMode(false);
  };

  const handleScenarioChange = (field, value) => {
    setModel(prevModel => {
      const newModel = { ...prevModel };
      const scenario = newModel.scenarios.find(s => s.scenario === activeTab);
      if (scenario) {
        scenario[field] = value;
      }
      return newModel;
    });
  };

  const loadModel = useCallback(() => {
    if (!ticker) return;
    setLoading(true);
    setEditMode(false);
    fetch(`${VALUATIONS_API}?ticker=${encodeURIComponent(ticker)}`)
      .then(r => r.json())
      .then(data => {
        setModel(data || null);
        setOriginalModel(data ? JSON.parse(JSON.stringify(data)) : null); // Deep copy
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [ticker, portfolioId]);

  useEffect(() => { loadModel(); }, [loadModel]);

  const generateValuation = async () => {
    const token = localStorage.getItem('auth_token');
    if (!token) { onRequireLogin(() => generateValuation()); return; }
    setGenerating(true);
    setReached([]);
    setGenError(null);
    try {
      const params = new URLSearchParams({
        // Storage key. The worker writes valuation_models.ticker from this, so
        // it must stay the app's ticker or loadModel above will never find the
        // row it just wrote.
        generate_valuation: ticker,
        // Resolution key. This is what actually gets looked up on Yahoo, and
        // therefore which exchange, price and currency the model is built on.
        yh_symbol:          yhTicker || ticker,
        portfolio_id:       portfolioId,
        current_price:      currentPrice || 0,
      });
      const { ok, data } = await fetchStaged(`${WORKER_URL}?${params}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      }, stage => setReached(prev => [...prev, stage]));
      if (!ok || data.error) {
        // A 422 means the inputs failed to reconcile with the market and
        // nothing was saved. The reason is the useful part — show it whole
        // rather than collapsing it to "Generation failed".
        setGenError(data.error || 'Generation failed');
      } else {
        // Reload model from DB
        loadModel();
      }
    } catch (e) {
      setGenError(e.message);
    } finally {
      setGenerating(false);
    }
  };

  if (loading) return null;

  // ── No model yet — show empty state with Generate button ─────────────────
  if (!model) {
    return (
      <div className="mx-4 mb-4">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-[13px] font-semibold text-gray-600 uppercase tracking-wide">Valuation Model</h2>
        </div>
        <div className="bg-white rounded-xl border border-dashed border-gray-200 px-4 py-6 text-center">
          <div className="text-[13px] text-gray-400 mb-3">No valuation model yet</div>
          {genError && <div className="text-[11px] text-red-500 mb-2 text-left leading-relaxed">{genError}</div>}
          <button
            onClick={generateValuation}
            disabled={generating}
            className="inline-flex items-center gap-1.5 bg-gray-900 text-white text-[12px] font-medium px-4 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            {generating
              ? <><span className="animate-spin inline-block w-3 h-3 border border-white border-t-transparent rounded-full"></span> Generating…</>
              : '✦ Generate with AI'}
          </button>
          {generating && <div className="mt-3"><StagedProgress steps={VALUATION_STEPS} reached={reached} /></div>}
        </div>
      </div>
    );
  }

  const y0 = (model.actuals || []).find(a => a.label === 'Y0');
  if (!y0 || !model.scenarios?.length) return null;

  // A company that keeps buying others has its own method (acquirer_engine.js).
  const basis = model.basis?.method === 'acquirer' ? model.basis : null;

  // Per-scenario calculations
  const sdMap = {};
  let blendedFV = 0, blendedWt = 0;
  for (const sc of model.scenarios) {
    const proj = basis ? projectAcquirer(sc, basis) : projectScenario(sc, y0);
    const { fv, buyTarget } = basis ? calcAcquirerFV(sc, proj, basis) : calcScenarioFV(sc, proj);
    sdMap[sc.scenario] = { sc, proj, fv, buyTarget };
    blendedFV += fv * Number(sc.scenario_weight);
    blendedWt += Number(sc.scenario_weight);
  }
  if (blendedWt > 0) blendedFV /= blendedWt;
  const baseMOS      = Number(sdMap['base']?.sc?.mos || 0.20);
  const blendedBuy   = blendedFV * (1 - baseMOS);

  // ── Which currency is this fair value actually in? ────────────────────────
  //
  // `blendedFV` is derived from the model's own actuals, so it is in
  // `model.currency` — whatever valuation_data.js resolved, which for a company
  // that reports in one currency and trades in another is the QUOTE currency of
  // the listing that was valued. It is NOT necessarily the currency this page
  // is quoting, and the panel used to assume it was: it labelled the fair value
  // with the page's `currency` prop and divided it by the page's price.
  //
  // ASML shipped exactly that. Model in USD (fair value 2,322, built against a
  // $1,706 Nasdaq price), page in EUR (€1,473) — rendered as "2,322 EUR" and
  // "+57.7%", against the model's own diagnostics.upside of +36.8%.
  //
  // So: always label with the model's currency, and when the two disagree
  // measure the upside against the price the model was actually built against
  // rather than dividing by a number in a different unit. The live page price
  // is preferred when they agree, because it is fresher.
  const modelCcy    = model.currency || currency;
  const modelPrice  = Number(sdMap['base']?.sc?.current_price) || Number(model.scenarios[0]?.current_price) || null;
  const ccyMismatch = !!(model.currency && currency && model.currency !== currency);
  const priceRef    = ccyMismatch ? modelPrice : ((currentPrice > 0 ? currentPrice : modelPrice));
  const upside      = priceRef > 0 ? (blendedFV - priceRef) / priceRef : null;

  // Formatting helpers
  const f0 = v => v == null ? '—' : v.toLocaleString('en', {minimumFractionDigits:0, maximumFractionDigits:0});
  const f2 = v => v == null ? '—' : v.toLocaleString('en', {minimumFractionDigits:2, maximumFractionDigits:2});
  const fv_fmt = v => v == null ? '—' : (v >= 100 ? f0(v) : f2(v));
  const pct_fmt = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${(v*100).toFixed(1)}%`;
  const rev_fmt = v => v >= 1e6 ? `${(v/1e6).toFixed(1)}T` : v >= 1e3 ? `${(v/1e3).toFixed(v < 1e4 ? 1 : 0)}B` : `${v.toFixed(0)}M`;
  const p_fmt   = v => v == null || isNaN(v) ? '—' : `${(v*100).toFixed(1)}%`;


  const EditableField = ({ label, value, isPct, onChange }) => (
    <div className="px-3 py-2 border-b border-r border-gray-50 last:border-r-0">
      <div className="text-[9px] text-gray-400 uppercase tracking-wide">{label}</div>
      {editMode ? (
        <input
          type="number"
          step={isPct ? "0.001" : "1"}
          value={isPct ? (value * 100).toFixed(1) : value}
          onChange={e => onChange(isPct ? parseFloat(e.target.value) / 100 : parseFloat(e.target.value))}
          className="w-full text-[12px] font-semibold mono text-gray-800 bg-gray-50 border border-gray-200 rounded-md px-1 py-0.5"
        />
      ) : (
        <div className="text-[12px] font-semibold mono text-gray-800">{isPct ? p_fmt(value) : value}</div>
      )}
    </div>
  );

  const SC_LABEL = { bear:'Bear', base:'Base', bull:'Bull' };
  const SC_BADGE = {
    bear: 'bg-red-50 text-red-600',
    base: 'bg-blue-50 text-blue-600',
    bull: 'bg-emerald-50 text-emerald-600',
  };
  const SC_BORDER = {
    bear: 'border-red-200',
    base: 'border-blue-200',
    bull: 'border-emerald-200',
  };

  return (
    <div className="mx-4 mb-4">
      {/* ── Section header ── */}
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-[13px] font-semibold text-gray-600 uppercase tracking-wide">Valuation Model</h2>
        <div className="flex items-center gap-2">
          {genError && <span className="text-[10px] text-red-400">{genError}</span>}

          {editMode ? (
            <>
              <button onClick={handleCancel} className="text-[11px] text-gray-500 hover:text-gray-700 px-2 py-1 rounded-md hover:bg-gray-100">Cancel</button>
              <button onClick={handleSave} disabled={saving} className="text-[11px] font-semibold bg-blue-600 text-white px-3 py-1 rounded-md hover:bg-blue-500 disabled:opacity-50">
                {saving ? 'Saving…' : 'Save'}
              </button>
            </>
          ) : (
            <>
              {user && (
                <button
                  onClick={() => onRequireLogin(() => setEditMode(true))}
                  title="Edit model"
                  className="text-[10px] text-gray-400 hover:text-gray-700 disabled:opacity-40 transition-colors flex items-center gap-1">
                  <span>✎</span>
                  <span>Edit</span>
                </button>
              )}
              <button
                onClick={generateValuation}
                disabled={generating}
                title="Regenerate with AI"
                className="text-[10px] text-gray-400 hover:text-gray-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1">
                {generating
                  ? <><span className="animate-spin inline-block w-2.5 h-2.5 border border-gray-500 border-t-transparent rounded-full"></span> <span>Generating…</span></>
                  : <><span>✦</span> <span>Regenerate</span></>}
              </button>
            </>
          )}

          <span className="text-[10px] text-gray-300">·</span>
          <span className="text-[10px] text-gray-400">{model.model_date}</span>
        </div>
      </div>

      {generating && <div className="mb-2"><StagedProgress steps={VALUATION_STEPS} reached={reached} /></div>}

      {/* ── Provenance / sanity banner — above the number it qualifies ── */}
      <ValuationQualityBanner model={model} pageCurrency={currency} />

      {/* ── Edit Y0 Actuals (collapsible) ── */}
      {editMode && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm mb-2">
          <button onClick={() => setShowActuals(s => !s)} className="w-full text-left px-4 py-3 text-[12px] font-semibold text-gray-700 hover:bg-gray-50 flex justify-between items-center">
            <span>{basis ? 'Edit starting figures (last 12 months)' : 'Edit Y0 Baseline Actuals'}</span>
            <span className={`transition-transform transform ${showActuals ? 'rotate-180' : ''}`}>▼</span>
          </button>
          {showActuals && y0 && (
            <div className="px-4 pb-3 border-t border-gray-100">
              {basis ? <div className="grid grid-cols-2 gap-2 pt-2">
                <EditableField label="Revenue" value={basis.revenue} onChange={v => handleBasisChange('revenue', v)} />
                <EditableField label="Profit before write-downs" value={basis.ebita} onChange={v => handleBasisChange('ebita', v)} />
                <EditableField label="Net debt" value={basis.net_debt} onChange={v => handleBasisChange('net_debt', v)} />
                <EditableField label="Shares" value={basis.shares} onChange={v => handleBasisChange('shares', v)} />
                <EditableField label="Co-owners' share" value={basis.outside_share} isPct={true} onChange={v => handleBasisChange('outside_share', v)} />
                <EditableField label="Interest rate" value={basis.interest_rate} isPct={true} onChange={v => handleBasisChange('interest_rate', v)} />
              </div> : <div className="grid grid-cols-2 gap-2 pt-2">
                <EditableField label="Revenue" value={y0.revenue} onChange={v => handleActualsChange('revenue', v)} />
                <EditableField label="Gross Profit" value={y0.gross_profit} onChange={v => handleActualsChange('gross_profit', v)} />
                <EditableField label="Op. Income" value={y0.op_income} onChange={v => handleActualsChange('op_income', v)} />
                <EditableField label="Shares" value={y0.shares} onChange={v => handleActualsChange('shares', v)} />
              </div>}
            </div>
          )}
        </div>
      )}

      {/* ── Blended fair value summary card ── */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-3 mb-2">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Blended Fair Value</div>
            <div className="text-[22px] font-bold text-gray-900 mono">
              {fv_fmt(blendedFV)} <span className="text-[12px] font-normal text-gray-400">{modelCcy}</span>
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5">
              Buy target: <span className="mono font-medium text-gray-700">{fv_fmt(blendedBuy)}</span>
              <span className="mx-1">·</span>MOS {(baseMOS*100).toFixed(0)}%
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">vs Current</div>
            <div className={`text-[20px] font-bold mono ${(upside||0) >= 0 ? 'text-emerald-500' : 'text-red-500'}`}>
              {upside != null ? pct_fmt(upside) : '—'}
            </div>
            <div className="text-[11px] text-gray-400 mono">{fv_fmt(priceRef)} {modelCcy}</div>
          </div>
        </div>
      </div>

      {basis && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-2.5 mb-2 text-[11px] text-gray-500 leading-relaxed">
          <span className="font-semibold text-gray-700">Valued as a company that keeps buying others.</span>{' '}
          Profit is counted before the write-downs of what it bought ({p_fmt(basis.ebita / basis.revenue)} of sales in the 12 months to {basis.as_of}).
          Net debt of {rev_fmt(Number(basis.net_debt))} is subtracted, and new purchases add debt as well as profit.
          {Number(basis.outside_share) > 0 && ` ${p_fmt(basis.outside_share)} of the profit is left out, as it belongs to co-owners of the subsidiaries.`}
        </div>
      )}

      {/* ── Scenario cards ── */}
      <div className="grid grid-cols-3 gap-2 mb-1">
        {['bear','base','bull'].map(key => {
          const sd = sdMap[key]; if (!sd) return null;
          const { sc, fv, buyTarget } = sd;
          const scUpside = priceRef > 0 ? (fv - priceRef) / priceRef : null;
          const isActive = expanded && activeTab === key;
          return (
            <div key={key}
              onClick={() => { if (!editMode) { setActiveTab(key); setExpanded(true); } }}
              className={`bg-white rounded-xl border shadow-sm px-3 py-2.5 transition-all ${isActive ? SC_BORDER[key] : 'border-gray-100'} ${editMode ? 'cursor-default' : 'cursor-pointer hover:shadow'}`}>
              <span className={`inline-block text-[9px] font-bold rounded px-1.5 py-0.5 mb-1.5 ${SC_BADGE[key]}`}>{SC_LABEL[key]}</span>
              <div className="text-[15px] font-bold mono text-gray-900">{fv_fmt(fv)}</div>
              <div className={`text-[11px] font-semibold mono ${(scUpside||0) >= 0 ? 'text-emerald-500' : 'text-red-500'}`}>{pct_fmt(scUpside)}</div>
              <div className="text-[10px] text-gray-400 mono mt-0.5">buy &lt; {fv_fmt(buyTarget)}</div>
            </div>
          );
        })}
      </div>

      {/* ── Expand / collapse toggle ── */}
      <button onClick={() => setExpanded(e => !e)}
        className="w-full text-[11px] text-gray-400 hover:text-gray-600 text-center py-1.5 transition-colors">
        {expanded ? '▲ Hide details' : '▼ Show projection'}
      </button>

      {/* ── Detail panel ── */}
      {expanded && (() => {
        const sd = sdMap[activeTab]; if (!sd) return null;
        const { sc, proj } = sd;
        const rationale = model.diagnostics?.rationales?.[activeTab];
        return (
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm mt-1 overflow-hidden">
            {/* Scenario tabs */}
            <div className="flex border-b border-gray-100">
              {['bear','base','bull'].map(k => (
                <button key={k} onClick={() => setActiveTab(k)}
                  className={`flex-1 text-[11px] font-semibold py-2 transition-colors ${activeTab===k ? 'text-gray-900 border-b-2 border-gray-900 -mb-px' : 'text-gray-400 hover:text-gray-600'}`}>
                  {SC_LABEL[k]}
                </button>
              ))}
            </div>

            {/* Why this scenario looks like it does — the grounded rationale,
                so an assumption can be argued with rather than just accepted. */}
            {rationale && (
              <div className="px-3 py-2 border-b border-gray-50 bg-gray-50/50">
                <div className="text-[10px] text-gray-500 leading-relaxed">{rationale}</div>
              </div>
            )}

            {/* Assumptions chips */}
            <div className="grid grid-cols-3 border-b border-gray-100">
                <EditableField label={basis ? 'Organic growth' : 'Rev Growth'} value={sc.rev_growth} isPct={true} onChange={v => handleScenarioChange('rev_growth', v)} />
                {!basis && <EditableField label="Target GM"  value={sc.tgt_gm}     isPct={true} onChange={v => handleScenarioChange('tgt_gm', v)} />}
                <EditableField label={basis ? 'Target margin' : 'Target OM'}  value={sc.tgt_om}     isPct={true} onChange={v => handleScenarioChange('tgt_om', v)} />
                {basis && <EditableField label="Purchases/yr (M)" value={Math.round(sc.acq_spend)} onChange={v => handleScenarioChange('acq_spend', v)} />}
                {basis && <EditableField label="Price paid (× profit)" value={Number(sc.acq_multiple)} onChange={v => handleScenarioChange('acq_multiple', v)} />}
                <EditableField label={basis ? 'Kept after tax' : 'Op→Net'}     value={sc.op_conv}    isPct={true} onChange={v => handleScenarioChange('op_conv', v)} />
                <EditableField label="Shr Δ/yr"   value={sc.shr_chg}    isPct={true} onChange={v => handleScenarioChange('shr_chg', v)} />
                <EditableField label="Discount"   value={sc.disc_rt}    isPct={true} onChange={v => handleScenarioChange('disc_rt', v)} />
            </div>

            {basis && (
              <div className="px-3 py-2 border-b border-gray-100 text-[11px] text-gray-500">
                Without any new purchases: <span className="mono font-semibold text-gray-800">{fv_fmt(acquirerOwnedFV(sc, basis))}</span> per share.
                {' '}Exit at <span className="mono">{(sc.multiples || []).reduce((a, m) => a + m.multiple * m.weight, 0).toFixed(1)}×</span> profit.
              </div>
            )}

            {/* Projection table */}
            {basis ? <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b border-gray-100 text-gray-400 text-[10px] uppercase tracking-wide">
                  <th className="px-3 py-2 text-left font-medium">Year</th>
                  {['Revenue', 'Margin', 'Profit*', 'Net debt'].map(h => <th key={h} className="px-3 py-2 text-right font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {proj.map(row => (
                  <tr key={row.year} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="px-3 py-1.5 text-gray-500 font-semibold">Y+{row.year}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-700">{rev_fmt(row.rev)}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-500">{p_fmt(row.om)}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-700">{rev_fmt(row.ebita)}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-700">{rev_fmt(row.net_debt)}</td>
                  </tr>
                ))}
                <tr><td colSpan="5" className="px-3 py-1.5 text-[10px] text-gray-400">* before write-downs of purchased companies, with that year’s purchases counted in full</td></tr>
              </tbody>
            </table> : <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b border-gray-100 text-gray-400 text-[10px] uppercase tracking-wide">
                  <th className="px-3 py-2 text-left font-medium">Year</th>
                  <th className="px-3 py-2 text-right font-medium">Revenue</th>
                  <th className="px-3 py-2 text-right font-medium">GM%</th>
                  <th className="px-3 py-2 text-right font-medium">OM%</th>
                  <th className="px-3 py-2 text-right font-medium">NI</th>
                  <th className="px-3 py-2 text-right font-medium">EPS</th>
                </tr>
              </thead>
              <tbody>
                {proj.map(row => (
                  <tr key={row.year} className="border-b border-gray-50 last:border-b-0 hover:bg-gray-50">
                    <td className="px-3 py-1.5 text-gray-500 font-semibold">Y+{row.year}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-700">{rev_fmt(row.rev)}</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-500">{(row.gm*100).toFixed(1)}%</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-500">{(row.om*100).toFixed(1)}%</td>
                    <td className="px-3 py-1.5 text-right mono text-gray-700">{rev_fmt(row.ni)}</td>
                    <td className="px-3 py-1.5 text-right mono font-semibold text-gray-900">{row.eps >= 100 ? f0(row.eps) : f2(row.eps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>}

            {/* Model notes */}
            {editMode ? (
              <div className="px-3 py-2 border-t border-gray-50">
                <textarea
                  value={model.notes || ''}
                  onChange={e => setModel(m => ({ ...m, notes: e.target.value }))}
                  placeholder="Model notes..."
                  rows={2}
                  className="w-full text-[10px] text-gray-700 leading-relaxed bg-gray-50 border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-blue-300 resize-none"
                />
              </div>
            ) : model.notes && (
              <div className="px-3 py-2 border-t border-gray-50">
                <div className="text-[10px] text-gray-400 leading-relaxed">{model.notes}</div>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
