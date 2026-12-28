// ─── value_questions.js — Business and Management questions, Value 3.0 view ──
//
// Three layers per question, never mixed: the figure from the accounts
// (valueFacts in value_engine.js), the AI's draft with its sources (Worker,
// shared by all users), and the user's own answer (private), which wins and
// which a new draft cannot change. There is no total score on purpose: a sum
// would hide a failed price test behind a good business.

const VALUE_QUESTION_GROUPS = [
  ['Business', [['share', 'Low share of its market?'], ['market', 'Large and growing market?'], ['moat', 'Clear competitive advantage?']]],
  ['Management', [['owners', 'Do managers act like owners?'], ['drivers', 'Do they understand what drives value?']]],
];
const VALUE_VERDICTS = {
  yes:     { label: 'Yes',     tone: 'bg-emerald-50 text-emerald-700' },
  partly:  { label: 'Partly',  tone: 'bg-amber-50 text-amber-700' },
  no:      { label: 'No',      tone: 'bg-red-50 text-red-600' },
  unknown: { label: 'Unknown', tone: 'bg-gray-100 text-gray-500' },
};
const valueDate = s => String(s || '').slice(0, 10).split('-').reverse().join('.');

function ValueSources({ sources }) {
  if (!sources?.length) return <span className="text-amber-700">No source found for this one.</span>;
  return (
    <span>Sources: {sources.map((s, i) => (
      <React.Fragment key={i}>
        {i > 0 && ', '}
        {/^https?:\/\//i.test(s.url || '')
          ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">{s.title || 'link'}</a>
          : s.title}
      </React.Fragment>
    ))}</span>
  );
}

function ValueQuestion({ id, label, fact, draft, own, onSave }) {
  const [editing, setEditing] = useState(null);      // null, or {verdict, note}
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showDraft, setShowDraft] = useState(false);
  const shown = own || draft;
  const v = shown && (VALUE_VERDICTS[shown.verdict] || VALUE_VERDICTS.unknown);

  const save = async (answer) => {
    setSaving(true); setFailed(false);
    const ok = await onSave(id, answer);
    setSaving(false);
    if (ok) setEditing(null); else setFailed(true);
  };

  return (
    <div className="py-3 border-t border-gray-100 first:border-t-0">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-gray-900">{label}</div>
          {fact && <div className="text-[11px] text-gray-400 mt-0.5">{fact}</div>}
        </div>
        {v && !editing && <span className={`text-[11px] font-semibold rounded-full px-2 py-0.5 whitespace-nowrap ${v.tone}`}>{v.label}</span>}
      </div>

      {editing ? (
        <div className="mt-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Your answer: ${label}`}>
            {Object.entries(VALUE_VERDICTS).map(([k, o]) => (
              <button key={k} aria-pressed={editing.verdict === k} onClick={() => setEditing({ ...editing, verdict: k })}
                className={`text-[12px] font-medium rounded-full px-3 py-1.5 border ${editing.verdict === k ? `${o.tone} border-current` : 'border-gray-200 text-gray-500'}`}>
                {o.label}
              </button>
            ))}
          </div>
          <textarea value={editing.note} maxLength={2000} rows={4} aria-label={`Your reasoning: ${label}`}
            onChange={e => setEditing({ ...editing, note: e.target.value })} placeholder="Why? (optional)"
            className="mt-2 w-full border border-gray-200 rounded-lg px-3 py-2 text-[13px] text-gray-800" />
          <div className="flex items-center gap-4 mt-1 text-[12px]">
            <button disabled={!editing.verdict || saving} onClick={() => save(editing)}
              className="font-semibold text-white bg-gray-900 rounded-lg px-3 py-1.5 disabled:opacity-40">{saving ? 'Saving…' : 'Save'}</button>
            <button onClick={() => { setEditing(null); setFailed(false); }} className="text-gray-500">Cancel</button>
          </div>
        </div>
      ) : (
        <>
          {shown && (own ? own.note : draft.why) && <p className="text-[12px] text-gray-700 mt-1.5 whitespace-pre-wrap">{own ? own.note : draft.why}</p>}
          <div className="text-[11px] text-gray-400 mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {own ? <span>Your answer, {valueDate(own.updated_at)}</span> : draft && <ValueSources sources={draft.sources} />}
            <button onClick={() => setEditing({ verdict: shown?.verdict || null, note: own ? own.note : (draft?.why || '') })}
              className="text-blue-500 font-medium">{own ? 'Edit' : draft ? 'Change' : 'Answer it yourself'}</button>
            {own && draft && <button onClick={() => setShowDraft(s => !s)} className="text-blue-500 font-medium">{showDraft ? 'Hide AI draft' : 'Show AI draft'}</button>}
            {own && <button disabled={saving} onClick={() => save(null)} className="text-blue-500 font-medium">Remove my answer</button>}
          </div>
          {own && draft && showDraft && (
            <div className="mt-2 bg-gray-50 rounded-lg px-3 py-2 text-[12px] text-gray-600">
              <span className="font-semibold">AI draft: {(VALUE_VERDICTS[draft.verdict] || VALUE_VERDICTS.unknown).label}.</span> {draft.why}
              <div className="text-[11px] text-gray-400 mt-1"><ValueSources sources={draft.sources} /></div>
            </div>
          )}
        </>
      )}
      {failed && <div className="mt-1 text-[11px] text-red-500">That could not be saved. Try again.</div>}
    </div>
  );
}

/** Give it key={ticker}: an answer that arrives late must not land on the next company. */
function ValueQuestions({ ticker, yhTicker, facts }) {
  const [draft, setDraft] = useState(null);
  const [answers, setAnswers] = useState({});
  const [state, setState] = useState('loading');     // loading | ready | failed
  const [progress, setProgress] = useState(null);    // text while a draft is being made
  const [error, setError] = useState(null);

  const load = () => {
    setState('loading');
    fetch(`${VALUE_QUESTIONS_API}?ticker=${encodeURIComponent(ticker)}&symbol=${encodeURIComponent(yhTicker)}`)
      .then(r => { if (!r.ok) throw new Error(); return r.json(); })
      .then(d => { setDraft(d.draft); setAnswers(d.answers || {}); setState('ready'); })
      .catch(() => setState('failed'));
  };
  useEffect(load, []);

  const save = async (question, answer) => {
    try {
      const r = await fetch(VALUE_QUESTIONS_API, { method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ ticker, question, verdict: answer ? answer.verdict : null, note: answer ? answer.note : '' }) });
      if (!r.ok) return false;
    } catch { return false; }
    setAnswers(all => {
      const next = { ...all };
      if (answer) next[question] = { ...answer, updated_at: new Date().toISOString() }; else delete next[question];
      return next;
    });
    return true;
  };

  const makeDraft = async () => {
    setError(null); setProgress('Searching the web…');
    try {
      const r = await fetchStaged(`${WORKER_URL}?value_questions=${encodeURIComponent(yhTicker)}${draft ? '&refresh=1' : ''}`,
        { headers: authHeaders() }, stage => { if (stage === 'research') setProgress('Writing the answers…'); });
      if (!r.ok || !r.data.draft) throw new Error(r.data.error || 'No draft came back.');
      setDraft(r.data.draft);
      if (!r.data.persisted) setError('The draft below could not be saved, so it will be gone when you reload.');
    } catch (e) { setError(e.message); }
    setProgress(null);
  };

  if (state === 'loading') return null;
  if (state === 'failed') return (
    <div className="mt-3 text-center text-[12px] text-gray-400">
      Could not load the Business and Management answers.{' '}
      <button onClick={load} className="text-blue-500 font-medium">Try again</button>
    </div>);

  return (
    <div className="mt-3 bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[11px] text-gray-400">
          {draft ? `AI draft from ${valueDate(draft.drafted_at)}. It can be wrong, so check the sources.` : 'No AI draft yet.'}
        </div>
        <button disabled={!!progress} onClick={makeDraft}
          className={draft ? 'text-[11px] text-gray-400 hover:text-gray-700 whitespace-nowrap' : 'text-[12px] font-semibold text-white bg-gray-900 rounded-lg px-3 py-1.5 whitespace-nowrap disabled:opacity-60'}>
          {progress ? <><span className="spin inline-block mr-1">↻</span>{progress}</> : draft ? 'New draft' : 'Draft answers with AI'}
        </button>
      </div>
      {error && <div className="mt-2 text-[12px] text-red-600">{error}</div>}
      {VALUE_QUESTION_GROUPS.map(([group, questions]) => (
        <div key={group} className="mt-4">
          <h3 className="text-[12px] font-semibold text-gray-500">{group}</h3>
          {questions.map(([id, label]) => (
            <ValueQuestion key={id} id={id} label={label} fact={facts[id]} draft={draft?.answers?.[id]} own={answers[id]} onSave={save} />
          ))}
        </div>
      ))}
    </div>
  );
}
