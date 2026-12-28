const { useState, useEffect, useCallback } = React;

// ─── APIs ──────────────────────────────────────────────────────────────────────
// PHP API on Google Cloud Run (moved from labanos.dk 2026-12-19, whose bot wall blocks calls from other sites).
const API_BASE            = 'https://investtracker-prod-nqmkadep6q-ew.a.run.app/';
const NOTES_API           = API_BASE + 'notes.php';
const TRANSACTIONS_API    = API_BASE + 'transactions.php';
const PORTFOLIO_API       = API_BASE + 'portfolio.php';
const META_API            = API_BASE + 'meta.php';
const AUTH_API            = API_BASE + 'auth.php';
const PORTFOLIOS_API      = API_BASE + 'portfolios.php';
const HISTORY_API         = API_BASE + 'portfolio_history.php';
const VALUATIONS_API      = API_BASE + 'valuations.php';
const WATCHLISTS_API      = API_BASE + 'watchlists.php';
const WATCHLIST_ITEMS_API = API_BASE + 'watchlist_items.php';
const SCREENER_API        = API_BASE + 'screener.php';
const QUOTES_API          = API_BASE + 'quotes.php';
const VALUE_VIEWS_API     = API_BASE + 'value_views.php';
const VALUE_QUESTIONS_API = API_BASE + 'value_questions.php';
const VALUE_OVERVIEW_API  = API_BASE + 'value_overview.php';
const ACCOUNT_API         = API_BASE + 'account.php';
const ME_API              = API_BASE + 'me.php';
const TOKENS_API          = API_BASE + 'tokens.php';   // MCP access tokens + connected AI apps
const WORKER_URL          = 'https://yf-proxy.labanos.workers.dev/';

// Returns fetch headers including auth token if logged in
const authHeaders = () => {
  const token = localStorage.getItem('auth_token');
  const h = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
};

// Every call to our own PHP API carries the login: since 2026-12-19 reads need it too.
// Wrapping fetch once beats threading authHeaders() through ~40 call sites (several
// GETs and the ticker page's deletes sent none). A 401 from any API call other than
// auth.php means the session is gone: the App drops it and shows the sign-in screen.
(() => {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.startsWith(API_BASE)) return nativeFetch(input, init);
    const token   = localStorage.getItem('auth_token');
    const headers = new Headers(init.headers || {});
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    return nativeFetch(input, { ...init, headers }).then(res => {
      if (res.status === 401 && !url.startsWith(AUTH_API)) window.dispatchEvent(new Event('tracker:auth-expired'));
      return res;
    });
  };
})();

// ─── fetchStaged — long Worker jobs that report progress ─────────────────────
// Asks the Worker for ?stream=1: one JSON object per line, { stage, data } as each
// part lands, then { stage: 'done', status, data }. Resolves to { ok, status, data }.
// Errors that come before the work starts (401, 400), and a Worker that predates
// streaming, answer with plain JSON, so that is handled too.
async function fetchStaged(url, init, onStage) {
  const res = await fetch(url + '&stream=1', init);
  if (!(res.headers.get('Content-Type') || '').includes('ndjson')) {
    return { ok: res.ok, status: res.status, data: await res.json() };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error('The connection dropped before the result arrived. Reload to see if it was saved.');
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.stage === 'done') return { ok: msg.status < 400, status: msg.status, data: msg.data };
      onStage(msg.stage, msg.data);
    }
  }
}

// ─── normalizePfRow — DB row → app format ─────────────────────────────────────────────────
const normalizePfRow = (row) => {
  const seed = {};  // seed data removed — DB is source of truth
  return {
    id:           row.id ? Number(row.id) : undefined,
    ticker:       row.ticker,
    yhTicker:     row.yh_ticker || row.yhTicker || row.ticker,
    company:      row.company,
    ccy:          row.ccy || seed.ccy || 'USD',
    sector:       row.sector  || null,
    country:      row.country || null,
    cachedPrice:  seed.cachedPrice  || 0,
    cachedChg:    seed.cachedChg    || 0,
  };
};

// Last resort only: used for a currency that neither the live source nor the
// stored quotes (quotes.php) have ever had. Normally FX comes live from the Worker
// (<CCY>DKK=X) and, when that fails, from the last stored rate with its date.
const CACHED_FX = { USD: 6.32546, EUR: 7.471825, CAD: 4.6206, DKK: 1.0 };

// The FX pairs a set of currencies needs, all quoted against DKK (<CCY>DKK=X).
const fxSymbolsFor = (ccys) =>
  [...new Set(ccys.filter(Boolean).map(c => c.toUpperCase()))]
    .filter(c => c !== 'DKK')
    .map(c => `${c}DKK=X`);

// ─── Formatters ──────────────────────────────────────────────────────────────────
const n = (v, d=0) => isNaN(v)||v==null ? '–' : Math.abs(v).toLocaleString('da-DK', {minimumFractionDigits:d, maximumFractionDigits:d});
const pct = (v) => v==null||isNaN(v) ? '–' : (v>=0?'+':'−') + n(Math.abs(v*100),2) + '%';
const signed = (v, d=0) => v==null||isNaN(v) ? '–' : (v>=0?'+':'−') + n(Math.abs(v),d);
const clr = (v) => Math.abs(v || 0) < 0.00005 ? 'text-gray-400' : v > 0 ? 'text-emerald-500' : 'text-red-500';

// ─── Quote freshness ─────────────────────────────────────────────────────────────
// Everything here is expressed in Copenhagen time, deliberately: "today" for
// this app means today where the user is, which is the same definition the
// worker uses when it decides which candle counts as the previous close.
const CPH     = 'Europe/Copenhagen';
const cphDay  = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: CPH }).format(d);
const cphTime = (d) => d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit', timeZone: CPH });
const cphDate = (d) => d.toLocaleDateString('da-DK', { day: '2-digit', month: '2-digit', timeZone: CPH });

// A quote is "stale" when the exchange last priced it on an earlier day than
// today in Copenhagen. For a US holding before 15:30 CET that is the normal,
// correct state — the market simply has not opened — so the caller shows it as
// information, not as an error.
//
// `unknown` is a third state and must not be collapsed into the other two: it
// means the source returned no timestamp at all. Rendering that as the current
// time is exactly the bug this replaces.
const quoteStamp = (t) => {
  if (!t) return { label: '–', stale: false, unknown: true };
  const stale = cphDay(t) !== cphDay(new Date());
  return {
    label:   stale ? `${cphDate(t)} ${cphTime(t)}` : cphTime(t),
    stale,
    unknown: false,
  };
};

// ─── computePosition ───────────────────────────────────────────────────────────────────
// Derives shares held and average cost from a transaction array
function computePosition(txns) {
  const buys  = txns.filter(t => t.type === 'buy');
  const sells = txns.filter(t => t.type === 'sell');
  const buyShares  = buys.reduce((s, t) => s + Number(t.shares), 0);
  const sellShares = sells.reduce((s, t) => s + Number(t.shares), 0);
  const buyCost    = buys.reduce((s, t) => s + Number(t.shares) * Number(t.price) + Number(t.fees || 0), 0);
  return {
    shares:  buyShares - sellShares,
    avgCost: buyShares > 0 ? buyCost / buyShares : 0,
  };
}
