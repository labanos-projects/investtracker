// ─── App ────────────────────────────────────────────────────────────────────
function App() {
  const [prices, setPrices]           = useState({});
  const [fx, setFx]                   = useState(CACHED_FX);
  const [loading, setLoading]         = useState(true);
  const [refreshing, setRefreshing]   = useState(false);
  const [isLive, setIsLive]           = useState(false);
  // Two different facts, deliberately two different pieces of state:
  //   lastUpdated — the OLDEST exchange quote time on screen (from the payload)
  //   fetchedAt   — when we last asked (from this machine's clock)
  // Collapsing them is the bug this replaces: `new Date()` was being shown
  // under the label "Prices as of", which made every quote look current.
  const [lastUpdated, setLastUpdated] = useState(null);
  const [fetchedAt, setFetchedAt]     = useState(null);
  const [sortBy, setSortBy]           = useState('value');
  const [sortDir, setSortDir]         = useState('desc');
  const [sortMetric, setSortMetric]   = useState('pct'); // 'pct' | 'abs' — for Today and G/L
  const [notice, setNotice]           = useState(null);
  // A single route for the shared company page. Holdings, Watchlist and
  // Screener all open the same TickerPage; `origin` only decides the label on
  // the back button, so returning lands you on the tab you came from.
  const [tickerCtx, setTickerCtx] = useState(null);
  const [showClosed,    setShowClosed]    = useState(false);
  const [showAddModal,  setShowAddModal]  = useState(false);
  const [showInsights,  setShowInsights]  = useState(false);
  const [showHistory,   setShowHistory]   = useState(false);
  const [metaLoading,   setMetaLoading]   = useState(0);
  const metaAttempted      = React.useRef(new Set());
  const snapshotRecorded   = React.useRef(new Set());

  // ── Portfolios state ──
  const [portfolios,    setPortfolios]    = useState([]);
  const [portfolioId,   setPortfolioId]   = useState(null);
  const [baseCcy,       setBaseCcy]       = useState('DKK');
  const baseCcyRef = React.useRef('DKK');
  useEffect(() => { baseCcyRef.current = baseCcy; }, [baseCcy]);
  const [pfListLoaded,  setPfListLoaded]  = useState(false);

  // ── View / Watchlist state ──
  const [view,         setView]         = useState(() => localStorage.getItem('tracker_view') || 'portfolio');
  const [watchlists,   setWatchlists]   = useState([]);
  const [watchlistId,  setWatchlistId]  = useState(null);

  // ── Auth state ──
  const [user,         setUser]         = useState(null);
  const [authChecked,  setAuthChecked]  = useState(false);
  const [setupNeeded,  setSetupNeeded]  = useState(false);
  const [showLogin,    setShowLogin]    = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [authLink,     setAuthLink]     = useState(authLinkFromHash);   // #/confirm|approve|reset?t=…
  const [showAccount,  setShowAccount]  = useState(false);

  // ── Portfolio from DB ───────────────────────────────────────────────────────
  const portfolioRef = React.useRef([]);
  const [portfolio,       setPortfolio]       = useState([]);
  const [portfolioLoaded, setPortfolioLoaded] = useState(false);

  useEffect(() => {
    if (!portfolioId) return;
    fetch(`${PORTFOLIO_API}?portfolio_id=${portfolioId}`)
      .then(r => r.ok ? r.json() : [])
      .then(async rows => {
        const pf = rows.map(normalizePfRow);
        portfolioRef.current = pf;
        setPortfolio(pf);
        setPortfolioLoaded(true);
      })
      .catch(() => {
        portfolioRef.current = [];
        setPortfolio([]);
        setPortfolioLoaded(true);
      });
  }, [portfolioId]);

  useEffect(() => { if (portfolio.length > 0) portfolioRef.current = portfolio; }, [portfolio]);
  useEffect(() => { localStorage.setItem('tracker_view', view); }, [view]);

  // ── Fetch + cache sector/country metadata ──
  useEffect(() => {
    if (!portfolioLoaded || portfolio.length === 0) return;
    const missing = portfolio.filter(p =>
      p.id && (p.sector == null || p.sector === 'Unknown' || !p.company) && !metaAttempted.current.has(p.id)
    );
    if (missing.length === 0) return;
    missing.forEach(h => metaAttempted.current.add(h.id));
    let cancelled = false;
    setMetaLoading(missing.length);
    missing.forEach(async (holding) => {
      try {
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), 10000);
        let metaJson = null;
        try {
          const res = await fetch(`${META_API}?ticker=${encodeURIComponent(holding.yhTicker)}`, { signal: c.signal });
          clearTimeout(t);
          if (res.ok) metaJson = await res.json();
        } catch (e) { clearTimeout(t); }
        if (cancelled) return;
        const sector  = metaJson?.sector  || 'Unknown';
        const country = metaJson?.country || 'Unknown';
        const update  = { sector, country };
        if (!holding.company && metaJson?.companyName) update.company = metaJson.companyName;
        setPortfolio(prev => prev.map(p => p.id === holding.id ? { ...p, ...update } : p));
        fetch(`${PORTFOLIO_API}?_method=PUT&id=${holding.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify(update),
        }).catch(() => {});
      } catch (e) {
        if (!cancelled) {
          setPortfolio(prev => prev.map(p => p.id === holding.id ? { ...p, sector: 'Unknown', country: 'Unknown' } : p));
          if (holding.sector == null || holding.sector === 'Unknown') {
            fetch(`${PORTFOLIO_API}?_method=PUT&id=${holding.id}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders() },
              body: JSON.stringify({ sector: 'Unknown', country: 'Unknown' }),
            }).catch(() => {});
          }
        }
      } finally {
        if (!cancelled) setMetaLoading(prev => Math.max(0, prev - 1));
      }
    });
    return () => { cancelled = true; setMetaLoading(0); };
  }, [portfolioLoaded, portfolioId]);

  // ── Load portfolio list once logged in (every read needs a login) ──
  useEffect(() => {
    if (!user) return;
    fetch(PORTFOLIOS_API)
      .then(r => r.ok ? r.json() : [])
      .then(pfs => {
        if (pfs.length > 0) {
          setPortfolios(pfs);
          const saved = parseInt(localStorage.getItem('selected_portfolio_id'));
          const found = pfs.find(p => p.id === saved);
          const activePf = found || pfs[0];
          setPortfolioId(activePf.id);
          setBaseCcy(activePf.base_currency || 'DKK');
        }
        setPfListLoaded(true);
      })
      .catch(() => setPfListLoaded(true));
  }, [user]);

  // ── Load watchlists once logged in ──
  useEffect(() => {
    if (!user) return;
    fetch(WATCHLISTS_API)
      .then(r => r.ok ? r.json() : [])
      .then(wls => {
        if (wls.length > 0) {
          setWatchlists(wls);
          const saved = parseInt(localStorage.getItem('selected_watchlist_id'));
          const found = wls.find(w => w.id === saved);
          setWatchlistId((found || wls[0]).id);
        }
      })
      .catch(() => {});
  }, [user]);

  // A 401 from any API call: the session is gone (logged in elsewhere rotates the
  // token). Start over on the sign-in screen rather than show a half-empty app.
  useEffect(() => {
    const onExpired = () => {
      if (!localStorage.getItem('auth_token')) return;
      localStorage.removeItem('auth_token');
      window.location.reload();
    };
    window.addEventListener('tracker:auth-expired', onExpired);
    return () => window.removeEventListener('tracker:auth-expired', onExpired);
  }, []);

  const switchWatchlist = useCallback((id) => {
    setWatchlistId(id);
    localStorage.setItem('selected_watchlist_id', id);
  }, []);

  // ── Auth: check setup + restore session on mount ──
  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    fetch(`${AUTH_API}?setup_check=1`)
      .then(r => r.ok ? r.json() : { setupNeeded: false })
      .then(data => {
        if (data.setupNeeded) {
          setSetupNeeded(true);
          setAuthChecked(true);
          return;
        }
        if (token) {
          return fetch(AUTH_API, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { if (!r.ok) { localStorage.removeItem('auth_token'); return null; } return r.json(); })
            .then(u => { if (u) setUser(u); })
            .finally(() => setAuthChecked(true));
        }
        setAuthChecked(true);
      })
      .catch(() => setAuthChecked(true));
  }, []);

  const handlePortfolioAction = useCallback((pf) => {
    if (pf._deleted) {
      setPortfolios(prev => {
        const next = prev.filter(p => p.id !== pf.id);
        if (portfolioId === pf.id && next.length > 0) switchPortfolio(next[0].id, next[0].base_currency);
        return next;
      });
    } else if (pf._rename) {
      setPortfolios(prev => prev.map(p => p.id === pf.id ? { ...p, name: pf.name } : p));
    } else {
      setPortfolios(prev => [...prev, pf]);
      switchPortfolio(pf.id, pf.base_currency);
    }
  }, [portfolioId]);

  const switchPortfolio = useCallback((id, ccy) => {
    setPortfolioId(id);
    if (ccy) setBaseCcy(ccy);
    localStorage.setItem('selected_portfolio_id', id);
    setPortfolio([]);
    setPortfolioLoaded(false);
    setAllTxns({});
    setTxnsLoaded(false);
    setPrices({});
    setIsLive(false);
    setTickerCtx(null);
    portfolioRef.current = [];
  }, []);

  const openTicker = useCallback((ctx) => {
    setTickerCtx(ctx);
    window.scrollTo(0, 0);
  }, []);

  const requireLogin = useCallback((action) => {
    if (user) { action(); }
    else { setPendingAction(() => action); setShowLogin(true); }
  }, [user]);

  const handleLogin = useCallback((data) => {
    localStorage.setItem('auth_token', data.token);
    setUser({ id: data.id, name: data.name, email: data.email, is_admin: !!data.is_admin });
    setShowLogin(false);
    setPendingAction(prev => { if (prev) { prev(); return null; } return null; });
  }, []);

  const handleSetupComplete = useCallback((data) => {
    localStorage.setItem('auth_token', data.token);
    setUser({ id: data.id, name: data.name, email: data.email });
    setSetupNeeded(false);
  }, []);

  const handleCcyChange = useCallback(async (pfId, ccy) => {
    await fetch(`${PORTFOLIOS_API}?_method=PUT&id=${pfId}`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ base_currency: ccy }),
    });
    setBaseCcy(ccy);
    setPortfolios(prev => prev.map(p => p.id === pfId ? { ...p, base_currency: ccy } : p));
  }, []);

  const handleLogout = useCallback(async () => {
    const token = localStorage.getItem('auth_token');
    if (token) {
      fetch(`${AUTH_API}?_method=DELETE`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem('auth_token');
    // Reload so nothing of the signed-out user's data stays in memory.
    window.location.reload();
  }, []);

  // ── Transactions from DB ───────────────────────────────────────────────────────
  const [allTxns,    setAllTxns]    = useState({});
  const [txnsLoaded, setTxnsLoaded] = useState(false);

  useEffect(() => {
    if (!portfolioId) return;
    fetch(`${TRANSACTIONS_API}?portfolio_id=${portfolioId}`)
      .then(r => r.ok ? r.json() : [])
      .then(async rows => {
        const grouped = {};
        rows.forEach(t => { (grouped[t.ticker] = grouped[t.ticker] || []).push(t); });
        setAllTxns(grouped);
        setTxnsLoaded(true);
      })
      .catch(() => { setAllTxns({}); setTxnsLoaded(true); });
  }, [portfolioId]);

  const handleTxnsChanged = useCallback((ticker, updatedTxns) => {
    setAllTxns(prev => ({ ...prev, [ticker]: updatedTxns }));
  }, []);

  const handleRemoveHolding = useCallback((ticker) => {
    setPortfolio(prev => {
      const next = prev.filter(p => p.ticker !== ticker);
      portfolioRef.current = next;
      return next;
    });
    setAllTxns(prev => { const next = { ...prev }; delete next[ticker]; return next; });
    setTickerCtx(null);
  }, []);

  const handlePortfolioChanged = useCallback((newPfItem, firstTxn) => {
    setPortfolio(prev => {
      const next = [...prev, newPfItem];
      portfolioRef.current = next;
      return next;
    });
    if (firstTxn) setAllTxns(prev => ({ ...prev, [newPfItem.ticker]: [firstTxn] }));
    setTimeout(() => fetchPrices(true), 200);
  }, []);

  // Prices: one live source (the Worker, Yahoo underneath) and one memory
  // (quotes.php, the last quote seen per symbol, shared). Every live answer is
  // stored; any symbol the live source doesn't answer comes from the store with
  // the exchange time it really had, so a Yahoo outage shows yesterday's price
  // marked as yesterday's, never 0 and never a fake "now". Replaces the direct
  // Yahoo call (CORS-blocked), corsproxy.io and the Google Sheet fallback.
  const fetchPrices = useCallback(async (silent=false) => {
    const pf = portfolioRef.current;
    if (!silent) setLoading(true);
    setRefreshing(true);

    const stockSyms = [...new Set(pf.map(p => p.yhTicker).filter(Boolean))];
    const fxSyms    = fxSymbolsFor([...pf.map(p => p.ccy), baseCcyRef.current, 'USD', 'EUR']);
    const symbols   = [...stockSyms, ...fxSyms];
    if (symbols.length === 0) { setLoading(false); setRefreshing(false); return; }

    let rows = [];
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(`${WORKER_URL}?symbols=${symbols.map(encodeURIComponent).join(',')}`, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) rows = (await res.json())?.quoteResponse?.result || [];
    } catch (e) { /* live source down — the store covers it below */ }
    setFetchedAt(new Date());

    // Epoch SECONDS from the worker. Null = the source gave no time: rendered as
    // unknown, never replaced with the current time.
    const quotes = {};
    rows.forEach(q => {
      if (!q || !q.symbol || !(q.regularMarketPrice > 0)) return;
      quotes[q.symbol] = {
        price:     q.regularMarketPrice,
        chgPct:    (q.regularMarketChangePercent ?? 0) / 100,
        quoteTime: q.regularMarketTime ? new Date(q.regularMarketTime * 1000) : null,
        tz:        q.exchangeTimezoneName || null,
        stored:    false,
      };
    });

    if (Object.keys(quotes).length) {
      fetch(QUOTES_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.entries(quotes).map(([symbol, q]) => ({
          symbol, price: q.price, chgPct: q.chgPct, tz: q.tz, source: 'yahoo',
          quoteTime: q.quoteTime ? Math.floor(q.quoteTime.getTime() / 1000) : null,
        }))),
      }).catch(() => {});
    }

    const missing = symbols.filter(s => !quotes[s]);
    if (missing.length) {
      try {
        const res = await fetch(`${QUOTES_API}?symbols=${missing.map(encodeURIComponent).join(',')}`);
        const stored = res.ok ? await res.json() : {};
        const today = cphDay(new Date());
        missing.forEach(s => {
          const q = stored[s];
          if (!q || !(q.price > 0)) return;
          const quoteTime = q.quoteTime ? new Date(q.quoteTime * 1000) : null;
          quotes[s] = {
            price: q.price,
            // A stored quote from an earlier day has not moved today.
            chgPct: quoteTime && cphDay(quoteTime) === today ? (q.chgPct || 0) : 0,
            quoteTime, tz: q.tz || null, stored: true,
          };
        });
      } catch (e) { /* nothing stored either — keep what is on screen */ }
    }

    const newPrices = {};
    const newFx = {};
    Object.entries(quotes).forEach(([sym, q]) => {
      const m = sym.match(/^([A-Z]{3})DKK=X$/);
      if (m) newFx[m[1]] = q.price;
      else newPrices[sym] = q;
    });

    // Merge rather than replace: a symbol that failed this round keeps its last
    // value on screen. (Switching portfolio clears prices on purpose.)
    setPrices(prev => ({ ...prev, ...newPrices }));
    setFx(prev => ({ ...CACHED_FX, ...prev, ...newFx, DKK: 1 }));
    const stockQuotes = stockSyms.map(s => newPrices[s]).filter(Boolean);
    setIsLive(stockQuotes.length > 0 && stockQuotes.every(q => !q.stored));
    // The OLDEST quote, not the newest: the header should report the worst
    // case on screen. One holding stuck at Friday's close is the fact worth
    // surfacing, and a max() would hide it behind whatever ticked last.
    const stamps = stockQuotes.map(q => q.quoteTime).filter(Boolean).map(d => d.getTime());
    setLastUpdated(stamps.length ? new Date(Math.min(...stamps)) : null);
    setLoading(false);
    setRefreshing(false);
  }, []);

  // A new display currency may need an FX pair we haven't fetched.
  useEffect(() => {
    if (portfolioLoaded && baseCcy !== 'DKK' && !fx[baseCcy]) fetchPrices(true);
  }, [baseCcy]);

  useEffect(() => {
    if (!portfolioLoaded) return;
    fetchPrices();
    const iv = setInterval(() => fetchPrices(true), 5 * 60 * 1000);
    return () => clearInterval(iv);
  }, [portfolioLoaded]);

  const enriched = portfolio.map(p => {
    const { shares, avgCost } = computePosition(allTxns[p.ticker] || []);
    const pd         = prices[p.yhTicker] || { price: p.cachedPrice, chgPct: p.cachedChg };
    const fxToBase   = (fx[p.ccy] || 1) / (fx[baseCcy] || 1);
    const costBase   = shares * avgCost * fxToBase;
    const valueBase  = shares * pd.price * fxToBase;
    const glBase     = valueBase - costBase;
    const glPct      = costBase > 0 ? glBase / costBase : 0;
    const prevPrice  = pd.chgPct !== -1 ? pd.price / (1 + pd.chgPct) : pd.price;
    const todayBase  = shares * (pd.price - prevPrice) * fxToBase;
    return { ...p, shares, avgCost, price: pd.price, chgPct: pd.chgPct, quoteTime: pd.quoteTime ?? null, tz: pd.tz ?? null, fxToBase, costBase, valueBase, glBase, glPct, todayBase };
  });

  const totalValue  = enriched.reduce((s,p) => s + p.valueBase, 0);
  const totalCost   = enriched.reduce((s,p) => s + p.costBase, 0);
  const totalGL     = totalValue - totalCost;
  const totalGLPct  = totalCost > 0 ? totalGL / totalCost : 0;
  const todayTotal  = enriched.reduce((s,p) => s + p.todayBase, 0);
  const prevTotal   = totalValue - todayTotal;
  const todayPct    = prevTotal > 0 ? todayTotal / prevTotal : 0;

  const withWeight = enriched.map(p => ({ ...p, weight: totalValue > 0 ? p.valueBase / totalValue : 0 }));

  useEffect(() => {
    if (!user || !portfolioId || !isLive || totalValue <= 0) return;
    if (snapshotRecorded.current.has(portfolioId)) return;
    snapshotRecorded.current.add(portfolioId);
    fetch(HISTORY_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ portfolio_id: portfolioId, total_value: totalValue, base_ccy: baseCcy }),
    }).catch(() => {});
  }, [user, portfolioId, isLive, totalValue, baseCcy]);

  const activePositions = withWeight.filter(p => p.shares > 0);
  const closedPositions = withWeight.filter(p => p.shares === 0);

  // Nothing is readable without a login (since 2026-12-19): until the session is
  // known, show a blank screen; without one, the sign-in screen (or first-user setup).
  // A mailed link (confirm email, approve a request, reset password) works logged in or out.
  if (authLink) {
    return (
      <div className="min-h-screen bg-gray-900">
        <AuthLinkPage route={authLink.route} token={authLink.token} onLogin={handleLogin}
          onDone={() => { window.history.replaceState(null, '', window.location.pathname); setAuthLink(null); }} />
      </div>
    );
  }
  if (!authChecked) {
    return <div className="min-h-screen bg-gray-900" />;
  }
  if (!user) {
    return (
      <div className="min-h-screen bg-gray-900">
        {setupNeeded
          ? <SetupModal onComplete={handleSetupComplete} />
          : <SignInScreen onLogin={handleLogin} />}
      </div>
    );
  }

  // The company page renders for any ticker — held or not. A holding is looked
  // up by ticker and passed as `position`; when there is none the page falls
  // back to its own ?quote= snapshot instead of refusing to open.
  if (tickerCtx) {
    // Opened from the screener, `ticker` is a Yahoo symbol (NOVO-B.CO); the
    // holding is stored under the internal ticker (NOVO-B). Matching on only
    // one of them showed "not held" for companies actually in the portfolio.
    const norm  = v => (v || '').toUpperCase();
    const strip = v => norm(v).replace(/\.[A-Z]{1,3}$/, '');
    const pos = withWeight.find(p =>
      norm(p.ticker) === norm(tickerCtx.ticker) ||
      norm(p.yhTicker) === norm(tickerCtx.yhTicker) ||
      strip(p.yhTicker) === strip(tickerCtx.yhTicker || tickerCtx.ticker)
    ) || null;
    // When it IS a holding, the holding's own identifiers win, so notes and
    // valuations resolve to the same keys the portfolio view has always used.
    const ctx = pos
      ? { ...tickerCtx, ticker: pos.ticker, yhTicker: pos.yhTicker, company: pos.company || tickerCtx.company, ccy: pos.ccy }
      : tickerCtx;
    const backLabel = tickerCtx.origin === 'screener'  ? 'Screener'
                    : tickerCtx.origin === 'watchlist' ? 'Watchlist'
                    : tickerCtx.origin === 'markets'   ? 'Markets'
                    : tickerCtx.origin === 'value'     ? 'Value'
                    :                                    'Portfolio';
    return (
      <TickerPage
        ctx={ctx}
        position={pos}
        initialTxns={(allTxns[ctx.ticker] || []).slice().sort((a,b) => b.date.localeCompare(a.date) || b.id - a.id)}
        onBack={() => setTickerCtx(null)}
        backLabel={backLabel}
        onTxnsChanged={handleTxnsChanged}
        onRemoveHolding={handleRemoveHolding}
        onAddedHolding={handlePortfolioChanged}
        user={user}
        onRequireLogin={requireLogin}
        portfolioId={portfolioId}
        watchlists={watchlists}
        watchlistId={watchlistId}
        isLive={isLive}
        lastUpdated={lastUpdated}
        baseCcy={baseCcy}
      />
    );
  }

  const sortFn = (a, b) => {
    let diff = 0;
    if (sortBy === 'value') diff = b.valueBase - a.valueBase;
    const abs = sortMetric === 'abs';
    if (sortBy === 'today') diff = abs ? b.todayBase - a.todayBase : b.chgPct - a.chgPct;
    if (sortBy === 'gl')    diff = abs ? b.glBase - a.glBase       : b.glPct - a.glPct;
    return sortDir === 'asc' ? -diff : diff;
  };
  const sortedActive = [...activePositions].sort(sortFn);
  const sortedClosed = [...closedPositions].sort(sortFn);

  // Today and G/L show both % and absolute, so their header cycles through four
  // states: % ↓ → % ↑ → abs ↓ → abs ↑ → back to % ↓. Value keeps the plain toggle.
  const DUAL_COLS = ['today', 'gl'];
  const handleSort = (col) => {
    if (col !== sortBy) { setSortBy(col); setSortDir('desc'); setSortMetric('pct'); return; }
    if (!DUAL_COLS.includes(col)) { setSortDir(d => d === 'desc' ? 'asc' : 'desc'); return; }
    if (sortDir === 'desc') { setSortDir('asc'); return; }
    setSortDir('desc');
    setSortMetric(m => m === 'pct' ? 'abs' : 'pct');
  };

  const SortBtn = ({ col, label }) => (
    <th
      className={`px-3 py-2 text-right cursor-pointer select-none text-xs ${sortBy===col ? 'text-gray-700 font-semibold' : 'text-gray-400 font-normal'}`}
      onClick={() => handleSort(col)}
    >
      {label}{sortBy===col
        ? (DUAL_COLS.includes(col) ? (sortMetric === 'abs' ? ' abs' : ' %') : '') + (sortDir === 'desc' ? ' ↓' : ' ↑')
        : ''}
    </th>
  );

  // When the exchange last priced this row. Amber with a date means the quote
  // predates today in Copenhagen — normal for a US holding before 15:30 CET,
  // and the single most useful thing to know when the table looks frozen.
  const QuoteTime = ({ t }) => {
    const s = quoteStamp(t);
    const tone = s.unknown ? 'text-gray-300' : s.stale ? 'text-amber-600' : 'text-gray-400';
    const why  = s.unknown ? 'No quote time from the price source'
               : s.stale   ? 'Exchange last priced this before today (CET) — market closed'
               :             'Priced today (CET)';
    return <div className={`text-[10px] mono ${tone}`} title={why}>{s.label}</div>;
  };

  const priceStr = (p) => {
    const v = p.price;
    if (v == null) return '–';
    if (v >= 1000) return v.toLocaleString('da-DK', {maximumFractionDigits:0});
    if (v >= 10)   return v.toLocaleString('da-DK', {minimumFractionDigits:2, maximumFractionDigits:2});
    return v.toLocaleString('da-DK', {minimumFractionDigits:2, maximumFractionDigits:2});
  };

  const handleAddClick = () => {
    if (view === 'watchlist') { requireLogin(() => setShowAddModal(true)); }
    else { setShowAddModal(true); }
  };

  // Amber the header when anything on screen is from an earlier day, so the
  // bar agrees with the rows instead of showing green over stale prices.
  const anyStale = activePositions.some(p => quoteStamp(p.quoteTime).stale);

  return (
    <div className="min-h-screen bg-gray-50 pb-10">

      {/* ── Header ── */}
      <div className="bg-gray-900 text-white px-4 py-3 flex items-center justify-between sticky top-0 z-20">
        <div className="flex items-center gap-2">
          {view === 'portfolio' ? (
            pfListLoaded && portfolios.length > 0 ? (
              <PortfolioSwitcher
                portfolios={portfolios}
                portfolioId={portfolioId}
                onSwitch={switchPortfolio}
                onCreateNew={handlePortfolioAction}
                onCcyChange={handleCcyChange}
                user={user}
              />
            ) : (
              <span className="font-semibold text-[15px]">Portfolio</span>
            )
          ) : view === 'screener' ? (
            <span className="font-semibold text-[15px]">Screener</span>
          ) : view === 'markets' ? (
            <span className="font-semibold text-[15px]">Markets</span>
          ) : view === 'value' ? (
            <span className="font-semibold text-[15px]">Value 3.0</span>
          ) : (
            <span className="font-semibold text-[15px]">Watchlist</span>
          )}
          {view === 'portfolio' && (
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${isLive ? 'bg-emerald-500/20 text-emerald-400' : 'bg-gray-700 text-gray-400'}`}>
              {isLive ? '● live' : '○ cached'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {user ? (
            <div className="flex items-center gap-2">
              <button onClick={() => setShowAccount(true)} title="Your account"
                className="text-[11px] text-gray-400 hover:text-white transition-colors px-2 py-1 rounded-lg border border-gray-700 hover:border-gray-500">
                {user.name || 'Account'}
              </button>
            </div>
          ) : authChecked ? (
            <button onClick={() => setShowLogin(true)}
              className="text-xs bg-gray-700 hover:bg-gray-600 transition-colors px-3 py-1.5 rounded-full font-medium">
              Sign in
            </button>
          ) : null}
          {user && !['screener', 'value', 'markets'].includes(view) && (
          <button
            onClick={handleAddClick}
            title={view === 'watchlist' ? 'Add symbol to watchlist' : 'Add new holding'}
            className="text-xs bg-blue-600 hover:bg-blue-500 active:bg-blue-700 transition-colors px-3 py-1.5 rounded-full font-semibold"
          >
            + New
          </button>
          )}
          {view === 'portfolio' && (
            <button
              onClick={() => fetchPrices()}
              className="text-xs bg-gray-700 hover:bg-gray-600 active:bg-gray-500 transition-colors px-3 py-1.5 rounded-full"
            >
              {refreshing ? <span className="inline-block spin">↻</span> : '↻'}
            </button>
          )}
        </div>
      </div>

      {/* ── View tab strip ── */}
      <div className="bg-white border-b border-gray-100 px-4 py-1.5 flex items-center gap-1">
        {[
          ['portfolio', 'Holdings'],
          ['watchlist', 'Watchlist'],
          ['screener',  'Screener'],
          ['value',     'Value'],
          ['markets',   'Markets'],
        ].map(([v, label]) => (
          <button key={v} onClick={() => setView(v)}
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full transition-colors ${
              view === v ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'
            }`}>
            {label}
          </button>
        ))}
      </div>

      {/* ── Add Holding Modal (portfolio view only) ── */}
      {showAddModal && view === 'portfolio' && (
        <AddHoldingModal
          onClose={() => setShowAddModal(false)}
          onAdded={handlePortfolioChanged}
          user={user}
          portfolioId={portfolioId}
        />
      )}

      {/* ── Account sheet (name in the header) ── */}
      {showAccount && user && (
        <AccountSheet user={user} onClose={() => setShowAccount(false)} onLogout={handleLogout} />
      )}

      {/* ── Login Modal ── */}
      {showLogin && (
        <LoginModal onLogin={handleLogin} onClose={() => { setShowLogin(false); setPendingAction(null); }} />
      )}

      {/* ── First-time Setup Modal ── */}
      {setupNeeded && (
        <SetupModal onComplete={handleSetupComplete} />
      )}

      {/* ── Watchlist view ── */}
      {view === 'watchlist' && (
        watchlists.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 gap-3 text-gray-400 px-4 text-center">
            <span className="text-3xl">👁</span>
            <span className="text-sm">No watchlist yet.</span>
            {user && (
              <p className="text-[12px] max-w-xs">
                Once you have a watchlist set up on the server, this is where it'll show up.
              </p>
            )}
          </div>
        ) : (
          <WatchlistView
            user={user}
            onRequireLogin={requireLogin}
            watchlists={watchlists}
            watchlistId={watchlistId}
            onSwitchWatchlist={switchWatchlist}
            showAddModal={showAddModal}
            setShowAddModal={setShowAddModal}
            onOpenTicker={openTicker}
          />
        )
      )}

      {/* ── Screener view ── */}
      {view === 'screener' && (
        <ScreenerView user={user} onRequireLogin={requireLogin} onOpenTicker={openTicker} />
      )}

      {/* ── Value 3.0 overview ── */}
      {view === 'value' && (
        <ValueOverview portfolioId={portfolioId} onOpenTicker={openTicker} />
      )}

      {/* ── Markets view ── */}
      {view === 'markets' && (
        <MarketsView holdings={activePositions} onOpenTicker={openTicker} />
      )}

      {/* ── Portfolio view ── */}
      {view === 'portfolio' && (
        <>
          {/* Quote-freshness bar. Two facts, kept apart: the oldest quote on
              screen (from the payload) and when we last asked (our clock). */}
          {(lastUpdated || fetchedAt) && (
            <div className={`px-4 py-1.5 flex items-center justify-between text-[11px] border-b ${
              isLive && !anyStale ? 'bg-emerald-50 border-emerald-100 text-emerald-700'
                                  : 'bg-amber-50 border-amber-200 text-amber-700'}`}>
              <span>
                {!isLive ? (
                  <>
                    ⚠ Stored prices — oldest from{' '}
                    <span className="font-semibold mono">{lastUpdated ? cphTime(lastUpdated) : '–'}</span>
                    {' '}
                    <span className="opacity-70">{lastUpdated ? cphDate(lastUpdated) : ''}</span>
                  </>
                ) : lastUpdated ? (
                  <>
                    {anyStale ? '⚠ Oldest quote' : '● Oldest quote'}{' '}
                    <span className="font-semibold mono">{cphTime(lastUpdated)}</span>
                    {' '}
                    <span className="opacity-70">{cphDate(lastUpdated)}</span>
                  </>
                ) : (
                  <>⚠ Live prices — no quote times from source</>
                )}
              </span>
              {isLive
                ? <span className="opacity-70">checked <span className="mono">{fetchedAt ? cphTime(fetchedAt) : '–'}</span></span>
                : <span className="font-medium">Live source didn't answer for all holdings</span>}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center h-64 gap-2 text-gray-400">
              <span className="text-2xl spin">↻</span>
              <span className="text-sm">Fetching prices…</span>
            </div>
          ) : (
            <>
              {/* ── Summary row ── */}
              <div className="grid bg-white border-b border-gray-100" style={{ gridTemplateColumns: '1fr 1fr 1fr auto' }}>
                <div className="px-4 py-3 border-r border-gray-100">
                  <div className="text-[10px] text-gray-400 uppercase tracking-wide mb-1">Portfolio</div>
                  <div className="font-bold text-gray-900 mono text-base leading-tight">
                    {n(totalValue, 0)}<span className="text-xs font-normal text-gray-400"> {baseCcy}</span>
                  </div>
                </div>
                <div className="px-4 py-3 border-r border-gray-100">
                  <div className="text-[10px] text-gray-400 uppercase tracking-wide mb-1">Today</div>
                  <div className={`font-bold mono text-base leading-tight ${clr(todayTotal)}`}>{pct(todayPct)}</div>
                  <div className={`text-[11px] mono ${clr(todayTotal)}`}>{signed(todayTotal,0)} {baseCcy}</div>
                </div>
                <div className="px-4 py-3 border-r border-gray-100">
                  <div className="text-[10px] text-gray-400 uppercase tracking-wide mb-1">Total G/L</div>
                  <div className={`font-bold mono text-base leading-tight ${clr(totalGL)}`}>{pct(totalGLPct)}</div>
                  <div className={`text-[11px] mono ${clr(totalGL)}`}>{signed(totalGL,0)} {baseCcy}</div>
                </div>
                <div className="flex flex-col border-l border-gray-100 divide-y divide-gray-100">
                  <button
                    onClick={() => { setShowHistory(v => !v); setShowInsights(false); }}
                    title="Portfolio value history"
                    className={`flex-1 px-4 flex flex-col items-center justify-center gap-0.5 transition-colors ${
                      showHistory ? 'bg-gray-900 text-white' : 'text-gray-400 hover:text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
                    </svg>
                    <span className="text-[9px] uppercase tracking-wide font-medium">History</span>
                  </button>
                  <button
                    onClick={() => { setShowInsights(v => !v); setShowHistory(false); }}
                    title="Portfolio insights"
                    className={`flex-1 px-4 flex flex-col items-center justify-center gap-0.5 transition-colors ${
                      showInsights ? 'bg-gray-900 text-white' : 'text-gray-400 hover:text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>
                    </svg>
                    <span className="text-[9px] uppercase tracking-wide font-medium">Insights</span>
                  </button>
                </div>
              </div>

              {/* ── History panel ── */}
              {showHistory && (
                <div className="px-4 pt-3 pb-1 bg-gray-50 border-b border-gray-100">
                  <PortfolioChart positions={withWeight} allTxns={allTxns} baseCcy={baseCcy} />
                </div>
              )}

              {/* ── Insights panel ── */}
              {showInsights && (
                <InsightsPanel
                  positions={withWeight}
                  baseCcy={baseCcy}
                  metaLoading={metaLoading}
                />
              )}

              {/* ── Table ── */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="bg-gray-100 border-b border-gray-200">
                      <th className="px-4 py-2 text-left text-xs text-gray-400 font-normal">Stock</th>
                      <SortBtn col="value" label="Value" />
                      <SortBtn col="today" label="Today" />
                      <SortBtn col="gl"    label="G/L" />
                      <th className="px-3 py-2 text-right text-xs text-gray-400 font-normal">Wt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedActive.map((p, i) => (
                      <tr key={p.ticker} onClick={() => openTicker({ ...p, origin: 'portfolio' })} className={`border-b border-gray-100 cursor-pointer transition-colors ${i%2===0 ? 'bg-white hover:bg-blue-50' : 'bg-gray-50/60 hover:bg-blue-50'}`}>
                        <td className="px-4 py-2.5 min-w-[110px]">
                          <div className="font-semibold text-gray-900 text-[13px]">{p.ticker}</div>
                          <div className="text-[11px] text-gray-400 truncate max-w-[110px]">{p.company}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="font-medium text-gray-800 mono text-[13px]">{n(p.valueBase,0)}</div>
                          <div className="text-[11px] text-gray-400 mono">{priceStr(p)} <span className="text-[10px]">{p.ccy}</span></div>
                          <QuoteTime t={p.quoteTime} />
                        </td>
                        <td className={`px-3 py-2.5 text-right mono ${clr(p.chgPct)}`}>
                          <div className="text-[13px] font-semibold">{pct(p.chgPct)}</div>
                          <div className="text-[11px] opacity-80">{signed(p.todayBase,0)}</div>
                        </td>
                        <td className={`px-3 py-2.5 text-right mono ${clr(p.glPct)}`}>
                          <div className="text-[13px] font-semibold">{pct(p.glPct)}</div>
                          <div className="text-[11px] opacity-80">{signed(p.glBase,0)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right text-[11px] text-gray-400 mono">
                          {n(p.weight*100,1)}%
                        </td>
                      </tr>
                    ))}

                    {closedPositions.length > 0 && (
                      <tr className="border-t border-gray-200 bg-gray-50/50">
                        <td colSpan={5}>
                          <button
                            onClick={() => setShowClosed(s => !s)}
                            className="w-full px-4 py-2.5 text-left text-[12px] text-gray-400 hover:text-gray-600 flex items-center gap-1.5"
                          >
                            <span className="text-[10px]">{showClosed ? '▾' : '▸'}</span>
                            {showClosed ? 'Hide' : 'Show'} {closedPositions.length} closed position{closedPositions.length !== 1 ? 's' : ''}
                          </button>
                        </td>
                      </tr>
                    )}

                    {showClosed && sortedClosed.map((p) => (
                      <tr key={p.ticker} onClick={() => openTicker({ ...p, origin: 'portfolio' })}
                        className="border-b border-gray-50 cursor-pointer bg-gray-50/30 hover:bg-blue-50 opacity-50">
                        <td className="px-4 py-2.5 min-w-[110px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-gray-500 text-[13px]">{p.ticker}</span>
                            <span className="text-[9px] text-gray-400 bg-gray-100 px-1 py-0.5 rounded uppercase tracking-wide">closed</span>
                          </div>
                          <div className="text-[11px] text-gray-400 truncate max-w-[110px]">{p.company}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="text-[11px] text-gray-400 italic">—</div>
                          <div className="text-[11px] text-gray-300 mono">{priceStr(p)} <span className="text-[10px]">{p.ccy}</span></div>
                        </td>
                        <td className="px-3 py-2.5 text-right mono text-gray-300">
                          <div className="text-[13px]">{pct(p.chgPct)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right mono text-gray-300 text-[13px]">—</td>
                        <td className="px-3 py-2.5 text-right text-[11px] text-gray-300 mono">—</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* ── Footer: FX rates ── */}
              <div className="px-4 py-3 text-[11px] text-gray-400 text-center border-t border-gray-100 bg-white mt-0">
                FX → {baseCcy}: &nbsp;
                {Object.keys(fx).filter(c => c !== baseCcy).sort().map((c, i) => (
                  <React.Fragment key={c}>{i > 0 && <>&nbsp;·&nbsp;</>}{c} {(fx[c]/(fx[baseCcy]||1)).toFixed(4)}</React.Fragment>
                ))}
                {!isLive && <span className="ml-2 text-amber-500">cached</span>}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
