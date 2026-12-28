// v7 – fix stale intraday change%: don't trust Yahoo's regularMarketChangePercent
// v8 – add ?score_ticker= endpoint
// v10 – Gemini scores all 18 criteria (YF blocks fundamental data from CF Workers)
// v11 – screener rework: computed fundamentals (EDGAR/Yahoo/FMP) + grounded AI,
//       0/1/2/null scoring with a dynamic denominator, multibagger rubric.
// v12 – screener upstreams cached; ?refresh=1 bypasses every layer.
// v13 – screener: verify the token before scoring, and report whether the
//       result actually persisted instead of swallowing the failure.
// v14 – add ?quote= : the full ticker snapshot the shared company page needs.
// v15 – valuation rework. Actuals from filings via the per-field waterfall;
//       Gemini supplies forward assumptions only, reconciled against market cap.
// v16 – ?generate_valuation= and ?yh_symbol= are two different symbols: a
//       storage key ("ASML") and a listing ("ASML.AS").
// v17 – news rework. ?news= passed the exchange-suffixed listing symbol to a
//       free-text search endpoint; NOVO-B.CO matched nothing.
// v18 – ?symbols= returns WHEN each price is from. It returned price and
//       change% and nothing else, so the client used `new Date()` under the
//       label "Prices as of" and every quote looked current.
// v19 – capped edge caching at 60s. Achieved nothing.
// v20 – added a minute-bucketed cache buster. Also achieved nothing.
// v21 – ?symbols=SYM&diag=1, and with it the answer both attempts lacked:
//
//         CPH   chart 200, cf-cache MISS, age 1, date now, 32,969 bytes,
//               regularMarketTime 376 MINUTES old
//         IAD   chart 200, cf-cache MISS, age 1, date now, 38,999 bytes,
//               regularMarketTime 1 minute old
//
//       Yahoo's Copenhagen edge stopped refreshing at ~09:40 and kept serving
//       one snapshot — website included. Not a cache we own; Yahoo's own header
//       says max-age=10.
// v22 – removed the v7 batch branch (401 everywhere) and probed FMP rather
//       than wiring it in blind.
// v23 – probed alternate hosts and third parties. Every Yahoo surface stale
//       together; FMP 402 on .CO; Finnhub and Twelve Data US-only on free
//       tiers. No free API quotes Nasdaq Copenhagen.
// v24 – GOOGLEFINANCE does, so google-sheets/ publishes a sheet as a JSON
//       endpoint and this file falls back to it.
//
//       The selection rule is per symbol: take whichever source has the newer
//       quote time, Yahoo winning ties and anything inside FRESHER_BY_SECONDS.
//       Yahoo therefore stays primary while healthy and loses every row today.
//
//       Comparing the two sources against each other — rather than asking "is
//       this stale?" — is the point. That question has no wall-clock answer: a
//       US quote timestamped yesterday 22:00 is correct at 09:00 CET and broken
//       at 17:00, and separating those needs market calendars, holidays and
//       half-days. Comparison needs none, and unwinds itself when Yahoo
//       recovers, with no flag left set.
//
//       FX pairs carry no tradetime from Google and cannot be compared, so they
//       follow a batch-level verdict instead. Without it, base-currency
//       conversion would have run on frozen rates all afternoon while every
//       equity row was fresh.
// v25 – Gemini calls go through gemini.js, and both AI endpoints accept
//       ?model= (allowlisted), ?onepass=1 (screener) and ?dry=1. Any of them
//       makes the run a trial that is returned but never saved, so models can
//       be compared on live data without overwriting stored results.
// v27 – the Google Sheet fallback (v24) is gone (2026-12-19). It needed every
//       symbol typed into the sheet by hand and only ever won during a Yahoo
//       outage; the app now shows the last stored quote with its real date
//       instead (php/quotes.php). ?symbols= is Yahoo-only again.
// v28 – Yahoo quoteSummary retries once with a fresh cookie + crumb, and a
//       handshake that returns no real crumb is no longer cached. A stale
//       crumb left the screener with "No market cap" / "No insider data".
// v26 – ?index_movers=SP500|NDX|DJI|OMXC25 : constituents ranked by their
//       contribution to the index move (weight × return), not by raw % change.
//       See markets.js.
// v29 – both AI endpoints check the login while the filings load instead of
//       before (the valuation endpoint never checked it at all until saving),
//       and ?stream=1 reports each part as it lands. See respondStaged().
// v31 – ?value_questions=SYMBOL : AI drafts for the Business and Management
//       questions of the Value 3.0 view. See value_questions.js.
// v30 – ?value_view=SYMBOL : the figures behind the Value 3.0 view. See value_data.js.
import { scoreTicker } from './screener_score.js';
import { yahooSummary } from './screener_data.js';
import { resolveValueInputs } from './value_data.js';
import { draftQuestions } from './value_questions.js';
import { generateValuation } from './valuation_model.js';
import { ALLOWED_MODELS } from './gemini.js';
import { companyNews } from './news.js';
import { indexMovers, INDEX_DEFS } from './markets.js';

// How long a Cloudflare colo may reuse a Yahoo quote response.
const QUOTE_CACHE_TTL = 60;

// Minute-bucketed cache buster. Kept as hygiene — it is correct, it just was
// never the problem. See v21.
const bust = () => `&_cb=${Math.floor(Date.now() / 60000)}`;

// ── Comparison mode (both AI endpoints) ──────────────────────────────────────
// ?model=<allowlisted> picks the Gemini model, ?onepass=1 the screener's
// single-call path, ?split=1 its two parallel research calls, ?dry=1 none of
// them. ANY of them makes the run a trial: the
// result is returned but never saved, so comparing models can never overwrite
// a stored score or valuation. Returns { model, onePass, split, dry } or { error }.
function trialParams(url) {
  const model = url.searchParams.get('model') || null;
  if (model && !ALLOWED_MODELS.includes(model)) {
    return { error: `Unknown model "${model}" — allowed: ${ALLOWED_MODELS.join(', ')}` };
  }
  const onePass = url.searchParams.get('onepass') === '1';
  const split = url.searchParams.get('split') === '1';
  const dry = url.searchParams.get('dry') === '1' || !!model || onePass || split;
  return { model, onePass, split, dry };
}

const API_BASE = 'https://investtracker-prod-nqmkadep6q-ew.a.run.app/';

/** Is this login still valid? Fails OPEN when the API cannot be reached. */
async function loginValid(authHeader) {
  try {
    const res = await fetch(`${API_BASE}auth.php`, { headers: { 'Authorization': authHeader } });
    return res.status !== 401;
  } catch { return true; }
}

/**
 * Run a long AI job and answer with it.
 *
 * `job(gate, onStage)` starts at once, so the free lookups overlap with the
 * login check; it must await `gate` before any paid AI call. It returns
 * { status, body }.
 *
 * Without ?stream=1 the answer is one JSON document with that status. With it,
 * the answer is one JSON object per line: { stage, data } as parts land, then
 * { stage: 'done', status, data }. The HTTP status is then 200 whatever
 * happened, because it is sent before the outcome is known.
 */
async function respondStaged(url, ctx, corsHeaders, authHeader, job) {
  const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
  const streaming = url.searchParams.get('stream') === '1';
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  // A write fails once the reader has gone away; the job still finishes and saves.
  const send = line => writer.write(new TextEncoder().encode(JSON.stringify(line) + '\n')).catch(() => {});

  const login = loginValid(authHeader);
  const gate = login.then(ok => { if (!ok) throw new Error('Session expired'); });
  gate.catch(() => {});
  const outcome = job(gate, streaming ? (stage, data) => { send({ stage, data }); } : () => {})
    .catch(e => ({ status: 500, body: { error: String(e.message) } }));

  if (!(await login)) {
    return json(401, { error: 'Session expired — please sign in again', code: 'token_invalid' });
  }
  if (!streaming) {
    const { status, body } = await outcome;
    return json(status, body);
  }
  ctx.waitUntil(outcome.then(async ({ status, body }) => {
    await send({ stage: 'done', status, data: body });
    await writer.close().catch(() => {});
  }));
  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson', ...corsHeaders, 'Cache-Control': 'no-cache, no-transform' },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          ...corsHeaders,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': '*',
        },
      });
    }

    // ── AI Valuation Generator ───────────────────────────────────────────────────────────
    // Every historical figure is resolved from filings, and Gemini's response
    // schema has no field in which to return one, so it cannot contradict a 10-K.
    const genTicker = url.searchParams.get('generate_valuation');
    if (genTicker) {
      const authHeader = request.headers.get('Authorization') || '';
      if (!authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Authentication required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }

      const trial = trialParams(url);
      if (trial.error) {
        return new Response(JSON.stringify({ error: trial.error }), {
          status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }

      const portfolioId  = parseInt(url.searchParams.get('portfolio_id') || '0');
      const currentPrice = parseFloat(url.searchParams.get('current_price') || '0');
      const refresh      = url.searchParams.get('refresh') === '1';

      // storeAs — the app's own ticker ("ASML"), the STORAGE key.
      // symbol  — the Yahoo listing ("ASML.AS"), the RESOLUTION key, which
      //           decides exchange, price and therefore currency.
      const storeAs = genTicker.toUpperCase().trim();
      const yhParam = (url.searchParams.get('yh_symbol') || '').toUpperCase().trim();
      const symbol  = yhParam || storeAs;

      return respondStaged(url, ctx, corsHeaders, authHeader, async (gate, onStage) => {
        const result = await generateValuation(symbol, env, { currentPrice, portfolioId, refresh, model: trial.model, gate, onStage });

        // A model that survives the reconciliation gate is wrong in its
        // judgement; one that fails it is wrong in its arithmetic, and only the
        // second kind is silently unrecoverable.
        if (result.blocked) {
          return { status: 422, body: {
            error: `Valuation blocked: ${result.message}`,
            code: result.blocked,
            flags: result.flags,
            diagnostics: result.diagnostics,
            inputs_preview: result.inputs_preview,
          } };
        }

        result.payload.ticker = storeAs;
        if (result.diagnostics) {
          result.diagnostics.resolved_symbol = symbol;
          result.diagnostics.stored_as = storeAs;
        }

        if (trial.dry) {
          return { status: 200, body: {
            dry_run: true,
            persisted: false,
            payload: result.payload,
            data_quality: result.quality,
            flags: result.flags,
            diagnostics: result.diagnostics,
          } };
        }

        const saveRes = await fetch(`${API_BASE}valuations.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
          body: JSON.stringify(result.payload),
        });

        // A 401/500 here is a RESOLVED fetch, not an exception. The screener
        // learned this the hard way — every failed save vanished silently.
        const saveText = await saveRes.text();
        let saveData = null;
        try { saveData = JSON.parse(saveText); } catch { /* non-JSON error page */ }

        if (!saveRes.ok) {
          return { status: 502, body: {
            error: saveData?.error || `Save failed (${saveRes.status})`,
            persisted: false,
            persist_status: saveRes.status,
            diagnostics: result.diagnostics,
          } };
        }

        return { status: 200, body: {
          ...(saveData || {}),
          persisted: true,
          data_quality: result.quality,
          flags: result.flags,
          diagnostics: result.diagnostics,
        } };
      });
    }

    // ── Ticker snapshot: ?quote=SYMBOL ────────────────────────────────────────────────────
    // Price + chgPct from the chart series, fundamentals from yahooSummary().
    // Either half can fail alone, so we only 404 when NEITHER answered.
    const quoteSym = url.searchParams.get('quote');
    if (quoteSym) {
      const refreshQuote = url.searchParams.get('refresh') === '1';
      const [seriesSettled, summarySettled] = await Promise.allSettled([
        chartSnapshot(quoteSym),
        yahooSummary(quoteSym, refreshQuote),
      ]);
      const series  = seriesSettled.status  === 'fulfilled' ? seriesSettled.value  : null;
      const summary = summarySettled.status === 'fulfilled' ? summarySettled.value : null;

      if (!series && !summary) {
        return new Response(JSON.stringify({ error: `No data for ${quoteSym}` }), {
          status: 404, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }

      return new Response(JSON.stringify({
        symbol:       quoteSym,
        price:        series?.price ?? summary?.price ?? null,
        chgPct:       series?.chgPct ?? null,
        quoteTime:    series?.quoteTime ?? null,
        timezone:     series?.timezone ?? null,
        currency:     summary?.currency ?? series?.currency ?? null,
        company:      summary?.longName ?? null,
        sector:       summary?.sector ?? null,
        industry:     summary?.industry ?? null,
        mktcap:       summary?.mktcap_native ?? null,
        pe:           summary?.pe_trailing ?? null,
        gross_margin: summary?.gross_margin ?? null,
        payout_ratio: summary?.payout_ratio ?? null,
        insider_own:  summary?.insider_own ?? null,
        summary_ok:   !!summary,
      }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
    }

    // ── Value 3.0 view: ?value_view=SYMBOL ────────────────────────────────────────────────
    // Free lookups only, no AI. Buckets and yields are worked out in the browser.
    const valueSym = url.searchParams.get('value_view');
    if (valueSym) {
      const json = (status, body) => new Response(JSON.stringify(body), {
        status, headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
      try {
        return json(200, await resolveValueInputs(valueSym.toUpperCase().trim(), url.searchParams.get('refresh') === '1'));
      } catch (e) {
        return json(502, { error: String(e.message || e) });
      }
    }

    // ── Value 3.0 view: ?value_questions=SYMBOL ──────────────────────────────────────────
    // The draft is shared by all users, like a screener score; a user's own answers are
    // stored apart from it, so a new draft can never overwrite them.
    const questionsSym = url.searchParams.get('value_questions');
    if (questionsSym) {
      const json = (status, body) => new Response(JSON.stringify(body), {
        status, headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
      const authHeader = request.headers.get('Authorization') || '';
      if (!authHeader.startsWith('Bearer ')) return json(401, { error: 'Authentication required', code: 'no_token' });
      const trial = trialParams(url);
      if (trial.error) return json(400, { error: trial.error });

      return respondStaged(url, ctx, corsHeaders, authHeader, async (gate, onStage) => {
        const { draft, diagnostics } = await draftQuestions(questionsSym.toUpperCase().trim(), env, {
          model: trial.model, refresh: url.searchParams.get('refresh') === '1', gate, onStage,
        });
        if (trial.dry) return { status: 200, body: { dry_run: true, persisted: false, draft, diagnostics } };
        const saved = await fetch(`${API_BASE}value_questions.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
          body: JSON.stringify({ draft }),
        }).catch(() => null);
        return { status: 200, body: { persisted: !!saved?.ok, persist_status: saved?.status ?? null, draft, diagnostics } };
      });
    }

    // ── News endpoint ─────────────────────────────────────────────────────────────────────
    // &debug=1 reports what each source contributed and how much was dropped,
    // because "no news" and "everything was filtered out" look identical from
    // the outside and are very different bugs.
    const newsSymbol = url.searchParams.get('news');
    if (newsSymbol) {
      try {
        const payload = await companyNews(newsSymbol, url.searchParams.get('name'), {
          refresh: url.searchParams.get('refresh') === '1',
          debug:   url.searchParams.get('debug') === '1',
        });
        return new Response(JSON.stringify(payload), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (e) {
        return new Response(JSON.stringify({ news: [], related: [], error: String(e.message) }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // ── Search endpoint ───────────────────────────────────────────────────────────────────
    const searchQ = url.searchParams.get('search');
    if (searchQ) {
      const yfUrl = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(searchQ)}&quotesCount=8&newsCount=0&listsCount=0`;
      const res  = await fetch(yfUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } });
      const data = await res.json();
      const quotes = (data?.quotes || [])
        .filter(q => q.isYahooFinance && ['EQUITY', 'ETF', 'MUTUALFUND'].includes(q.quoteType))
        .slice(0, 8)
        .map(q => ({ symbol: q.symbol, name: q.shortname || q.longname || q.symbol, exchange: q.exchDisp || q.exchange || '', type: q.typeDisp || q.quoteType || '' }));
      return new Response(JSON.stringify({ quotes }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
    }

    // ── Chart endpoint ────────────────────────────────────────────────────────────────────
    // Historical series only — deliberately not cache-busted.
    const chart = url.searchParams.get('chart');
    if (chart) {
      const range = url.searchParams.get('range') || '3mo';
      const intervalMap = { '1d':'5m','5d':'5m','1mo':'1d','3mo':'1d','6mo':'1d','1y':'1wk','2y':'1wk','5y':'1mo','max':'1mo' };
      const interval = intervalMap[range] || '1d';
      const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(chart)}?interval=${interval}&range=${range}`;
      const res  = await fetch(yfUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } });
      const data = await res.json();
      const result = data?.chart?.result?.[0];
      if (!result) {
        return new Response(JSON.stringify({ error: 'No data' }), { status: 404, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
      const timestamps = result.timestamp ?? [];
      const closes     = result.indicators?.quote?.[0]?.close ?? [];
      const currency   = result.meta?.currency ?? null;
      const points     = timestamps.map((t, i) => ({ t, c: closes[i] ?? null })).filter(p => p.c !== null);
      const prevClose  = result.meta?.chartPreviousClose ?? null;
      return new Response(JSON.stringify({ symbol: chart, currency, points, prevClose }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
    }

    // ── Screener: score a ticker ───────────────────────────────────────────────────────────
    const scoreTickerSym = url.searchParams.get('score_ticker');
    if (scoreTickerSym) {
      const authHeader = request.headers.get('Authorization') || '';
      if (!authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Authentication required', code: 'no_token' }), {
          status: 401, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }

      const symbol = scoreTickerSym.toUpperCase().trim();
      const refresh = url.searchParams.get('refresh') === '1';
      const trial = trialParams(url);
      if (trial.error) {
        return new Response(JSON.stringify({ error: trial.error }), {
          status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }

      return respondStaged(url, ctx, corsHeaders, authHeader, async (gate, onStage) => {
        const scoreResult = await scoreTicker(symbol, env, refresh, {
          model: trial.model, onePass: trial.onePass, split: trial.split, gate, onStage,
        });

        if (trial.dry) {
          scoreResult.dry_run = true;
          scoreResult.persisted = false;
          return { status: 200, body: scoreResult };
        }

        await gate;
        let persisted = false, persistStatus = null, persistError = null;
        try {
          const saveRes = await fetch(`${API_BASE}screener.php`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
            body: JSON.stringify(scoreResult),
          });
          persistStatus = saveRes.status;
          persisted = saveRes.ok;
          if (!persisted) persistError = (await saveRes.text().catch(() => '')).slice(0, 200);
        } catch (e) {
          persistError = String(e.message);
        }

        scoreResult.persisted = persisted;
        scoreResult.persist_status = persistStatus;
        if (persistError) scoreResult.persist_error = persistError;
        return { status: 200, body: scoreResult };
      });
    }

    // ── Index movers: ?index_movers=SP500 ────────────────────────────────────────────────
    const moversKey = url.searchParams.get('index_movers');
    if (moversKey) {
      const key = moversKey.toUpperCase();
      if (!INDEX_DEFS[key]) {
        return new Response(JSON.stringify({ error: `Unknown index ${moversKey}`, known: Object.keys(INDEX_DEFS) }), {
          status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      try {
        const payload = await indexMovers(key, env, url.searchParams.get('refresh') === '1');
        return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      } catch (e) {
        return new Response(JSON.stringify({ error: String(e.message || e) }), {
          status: 502, headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // ── Quotes endpoint: ?symbols=X,Y,Z ────────────────────────────────────────────────
    const symbolsParam = url.searchParams.get('symbols');
    if (!symbolsParam) {
      return new Response(JSON.stringify({ error: 'Missing symbols parameter' }), { status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
    }
    const symbols = symbolsParam.split(',').map(s => s.trim()).filter(Boolean);

    const yfHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': 'https://finance.yahoo.com/',
    };

    const fetchWithTimeout = (url, opts, ms = 6000) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      return fetch(url, { ...opts, cf: { cacheTtl: QUOTE_CACHE_TTL, cacheEverything: true }, signal: ctrl.signal })
        .finally(() => clearTimeout(timer));
    };

    // Cache-busted first, plain URL as the fallback, so a rejected parameter
    // degrades to stale-but-present rather than to an empty table.
    const fetchYf = async (baseUrl, ms) => {
      const busted = await fetchWithTimeout(baseUrl + bust(), { headers: yfHeaders }, ms).catch(() => null);
      if (busted && busted.ok) return busted;
      return await fetchWithTimeout(baseUrl, { headers: yfHeaders }, ms).catch(() => null);
    };

    const fmtDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen' });
    const todayCph = fmtDate.format(new Date());

    // One chart request per symbol. This used to sit behind a v7 batch call;
    // since v22 it is the only Yahoo path, because the batch endpoint returns
    // 401 everywhere.
    const yahooSettled = await Promise.all(symbols.map(async symbol => {
        try {
          const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`;
          const res  = await fetchYf(yfUrl, 6000);
          if (!res) return null;
          const data = await res.json();
          const result     = data?.chart?.result?.[0];
          const meta       = result?.meta;
          if (!meta) return null;
          const price        = meta.regularMarketPrice ?? null;
          const timestamps   = result?.timestamp ?? [];
          const closes       = result?.indicators?.quote?.[0]?.close ?? [];
          // Walk back to the most recent close that is not today in Copenhagen.
          // This is what keeps a US holding at 0.00% before the US open instead
          // of reporting yesterday's move as today's.
          let prevClose = null;
          for (let i = timestamps.length - 1; i >= 0; i--) {
            if (closes[i] != null && fmtDate.format(new Date(timestamps[i] * 1000)) !== todayCph) { prevClose = closes[i]; break; }
          }
          prevClose = prevClose ?? meta.chartPreviousClose ?? meta.previousClose ?? null;
          const changePercent = (prevClose && price != null) ? ((price - prevClose) / prevClose) * 100 : 0;
          return {
            symbol,
            regularMarketPrice: price,
            regularMarketChangePercent: changePercent,
            // Epoch SECONDS. Null when Yahoo gave none — the client renders that
            // as unknown and must never substitute the current time.
            regularMarketTime: meta.regularMarketTime ?? null,
            exchangeTimezoneName: meta.exchangeTimezoneName ?? null,
            source: 'yahoo',
          };
        } catch { return null; }
      }));

    const result = yahooSettled.filter(Boolean);

    return new Response(JSON.stringify({ quoteResponse: { result, error: null } }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
  },
};

// ── Chart-derived price and today's change ──────────────────────────────────────────────────────────────
// Yahoo's regularMarketChangePercent goes stale intraday, so the change is
// rebuilt from the 5-day/5-minute series: walk back to the most recent close
// that is not today in Copenhagen time and treat that as the previous close.
// Lifted to module scope so ?quote= can reuse it.
//
// Returns chgPct as a FRACTION (0.0134), not a percentage. The frontend's pct()
// multiplies by 100, which is why app.js divides the ?symbols= value by 100.
async function chartSnapshot(symbol) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Referer': 'https://finance.yahoo.com/',
  };
  const opts = { headers, cf: { cacheTtl: QUOTE_CACHE_TTL, cacheEverything: true }, signal: ctrl.signal };
  try {
    const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`;
    let res = await fetch(yfUrl + bust(), opts).catch(() => null);
    if (!res || !res.ok) res = await fetch(yfUrl, opts).catch(() => null);
    if (!res || !res.ok) return null;
    const data   = await res.json();
    const result = data?.chart?.result?.[0];
    const meta   = result?.meta;
    if (!meta) return null;

    const timestamps = result.timestamp ?? [];
    const closes     = result.indicators?.quote?.[0]?.close ?? [];

    // Thinly traded names can have a null final candle; fall back to the last
    // close that exists rather than reporting no price at all.
    let last = null;
    for (let i = closes.length - 1; i >= 0; i--) { if (closes[i] != null) { last = closes[i]; break; } }
    const price = meta.regularMarketPrice ?? last ?? null;

    const fmt   = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen' });
    const today = fmt.format(new Date());
    let prevClose = null;
    for (let i = timestamps.length - 1; i >= 0; i--) {
      if (closes[i] != null && fmt.format(new Date(timestamps[i] * 1000)) !== today) { prevClose = closes[i]; break; }
    }
    prevClose = prevClose ?? meta.chartPreviousClose ?? meta.previousClose ?? null;

    return {
      price,
      chgPct:    (prevClose && price != null) ? (price - prevClose) / prevClose : null,
      currency:  meta.currency ?? null,
      quoteTime: meta.regularMarketTime ?? null,
      timezone:  meta.exchangeTimezoneName ?? null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
