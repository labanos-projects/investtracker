// ─── Accounts ────────────────────────────────────────────────────────────────────
// Sign-in screen with "Request access" and "Forgot password", the pages behind the
// mailed links (#/confirm, #/approve, #/reset ?t=TOKEN) and the account sheet
// (change password, AI assistants, delete account). Same flow as Cellar; server side is
// php/auth.php, php/account.php, php/me.php and php/tokens.php. The mailed pages act only on a
// button tap, because mail scanners open links.

const authLinkFromHash = () => {
  const m = (window.location.hash || '').match(/^#\/(confirm|approve|reset)\?t=([a-f0-9]{48})$/);
  return m ? { route: m[1], token: m[2] } : null;
};

const postJSON = async (url, body) => {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { ok: res.ok, status: res.status, data };
  } catch (_) {
    return { ok: false, status: 0, data: { error: 'Could not connect — check your connection.' } };
  }
};

const AccField = ({ label, ...props }) => (
  <div>
    <label className="block text-[11px] text-gray-400 uppercase tracking-wide mb-1">{label}</label>
    <input {...props}
      className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
  </div>
);

const AccError = ({ error }) => error
  ? <p className="text-red-500 text-[12px] bg-red-50 px-3 py-2 rounded-lg">{error}</p>
  : null;

const AccButton = ({ busy, children, tone = 'dark', ...props }) => (
  <button {...props} disabled={busy || props.disabled}
    className={`w-full ${tone === 'danger' ? 'bg-red-600 hover:bg-red-500' : tone === 'blue' ? 'bg-blue-600 hover:bg-blue-500' : 'bg-gray-900 hover:bg-gray-700'} text-white font-semibold py-3 rounded-xl text-[14px] disabled:opacity-50 transition-colors`}>
    {children}
  </button>
);

const AccLink = ({ children, ...props }) => (
  <button type="button" {...props} className="text-[12px] text-blue-600 hover:underline">{children}</button>
);

// While a sheet is open the page behind it must not scroll (html + body, so iOS Safari obeys too).
const useScrollLock = () => useEffect(() => {
  const els = [document.documentElement, document.body];
  const before = els.map(e => e.style.overflow);
  els.forEach(e => { e.style.overflow = 'hidden'; });
  return () => els.forEach((e, i) => { e.style.overflow = before[i]; });
}, []);

// A centred card on the dark background — the whole screen while logged out.
const AccCard = ({ title, subtitle, children, onClose }) => { useScrollLock(); return (
  <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center overscroll-none">
    <div className={`absolute inset-0 ${onClose ? 'bg-black/50' : 'bg-gray-900'}`} onClick={onClose || undefined} />
    <div className="relative bg-white w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl shadow-2xl px-6 pt-5 pb-8 max-h-[95vh] overflow-y-auto overscroll-contain">
      <div className="flex items-center justify-between mb-1">
        <h2 className="font-bold text-gray-900 text-[16px]">{title}</h2>
        {onClose && <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl px-1">✕</button>}
      </div>
      {subtitle ? <p className="text-[12px] text-gray-400 mb-5">{subtitle}</p> : <div className="mb-4" />}
      {children}
    </div>
  </div>
); };

function SignInScreen({ onLogin }) {
  const [mode,     setMode]     = useState(        // login | signup | forgot | sent
    window.location.hash === '#/signup' ? 'signup' : 'login');   // linked from labanos.dk
  const [sentText, setSentText] = useState('');
  const [name,     setName]     = useState('');
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [note,     setNote]     = useState('');
  const [website,  setWebsite]  = useState('');        // honeypot
  const [error,    setError]    = useState(null);
  const [busy,     setBusy]     = useState(false);

  const go = (m) => { setMode(m); setError(null); };

  const login = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(AUTH_API, { email, password });
    setBusy(false);
    if (r.ok) onLogin(r.data); else setError(r.data.error || 'Login failed');
  };
  const signup = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(ACCOUNT_API, { action: 'signup', name, email, password, note, website });
    setBusy(false);
    if (!r.ok) return setError(r.data.error || 'Something went wrong — please try again.');
    setSentText(`We sent a mail to ${email}. Open the link in it to confirm your address; Peter then gets your request and you'll get a mail when you're in.`);
    go('sent');
  };
  const forgot = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(ACCOUNT_API, { action: 'forgot', email });
    setBusy(false);
    if (!r.ok) return setError(r.data.error || 'Something went wrong — please try again.');
    setSentText(`If ${email} has access, a link to choose a new password is on its way. It works for an hour.`);
    go('sent');
  };

  if (mode === 'sent') return (
    <AccCard title="Check your mail">
      <p className="text-[13px] text-gray-600 mb-5">{sentText}</p>
      <AccButton onClick={() => go('login')}>Back to sign in</AccButton>
    </AccCard>
  );

  if (mode === 'signup') return (
    <AccCard title="Request access" subtitle="InvestTracker is private. Ask for access and Peter decides.">
      <form onSubmit={signup} className="space-y-4">
        <AccField label="Your name" type="text" value={name} onChange={e => setName(e.target.value)} required autoFocus />
        <AccField label="Email" type="email" value={email} onChange={e => setEmail(e.target.value)} required />
        <AccField label="Choose a password" type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} placeholder="At least 8 characters" />
        <AccField label="Note to Peter (optional)" type="text" value={note} onChange={e => setNote(e.target.value)} maxLength={500} />
        <input type="text" tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)}
          className="hidden" aria-hidden="true" />
        <AccError error={error} />
        <AccButton busy={busy} type="submit" tone="blue">{busy ? 'Sending…' : 'Send request'}</AccButton>
        <div className="text-center"><AccLink onClick={() => go('login')}>I already have access</AccLink></div>
      </form>
    </AccCard>
  );

  if (mode === 'forgot') return (
    <AccCard title="Forgot your password?" subtitle="We'll mail you a link to choose a new one.">
      <form onSubmit={forgot} className="space-y-4">
        <AccField label="Email" type="email" value={email} onChange={e => setEmail(e.target.value)} required autoFocus />
        <AccError error={error} />
        <AccButton busy={busy} type="submit">{busy ? 'Sending…' : 'Send link'}</AccButton>
        <div className="text-center"><AccLink onClick={() => go('login')}>Back to sign in</AccLink></div>
      </form>
    </AccCard>
  );

  return (
    <AccCard title="Sign in to InvestTracker">
      <form onSubmit={login} className="space-y-4">
        <AccField label="Email" type="email" value={email} onChange={e => setEmail(e.target.value)} required autoFocus placeholder="you@example.com" />
        <AccField label="Password" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
        <AccError error={error} />
        <AccButton busy={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</AccButton>
        <div className="flex justify-between">
          <AccLink onClick={() => go('forgot')}>Forgot password?</AccLink>
          <AccLink onClick={() => go('signup')}>Request access</AccLink>
        </div>
      </form>
    </AccCard>
  );
}

// The page behind a mailed link. onLogin(data) after a reset; onDone() leaves the page.
function AuthLinkPage({ route, token, onLogin, onDone }) {
  const [state,    setState]    = useState('loading');  // loading | ready | done | gone
  const [info,     setInfo]     = useState(null);
  const [password, setPassword] = useState('');
  const [error,    setError]    = useState(null);
  const [busy,     setBusy]     = useState(false);

  useEffect(() => {
    if (route === 'confirm') { setState('ready'); return; }
    const action = route === 'approve' ? 'decision' : 'reset';
    fetch(`${ACCOUNT_API}?action=${action}&t=${token}`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => { setInfo(d); setState(route === 'approve' && d.status !== 'pending' ? 'gone' : 'ready'); })
      .catch(() => setState('gone'));
  }, [route, token]);

  const act = async (body) => {
    setBusy(true); setError(null);
    const r = await postJSON(ACCOUNT_API, { ...body, token });
    setBusy(false);
    if (r.status === 410) return setState('gone');
    if (!r.ok) return setError(r.data.error || 'Something went wrong — please try again.');
    if (route === 'reset') { onLogin(r.data); onDone(); return; }
    setInfo({ ...(info || {}), ...r.data });
    setState('done');
  };

  if (state === 'loading') return <div className="min-h-screen bg-gray-900" />;
  if (state === 'gone') return (
    <AccCard title="This link no longer works">
      <p className="text-[13px] text-gray-600 mb-5">It has expired or has already been used.</p>
      <AccButton onClick={onDone}>Go to InvestTracker</AccButton>
    </AccCard>
  );

  if (route === 'confirm') return state === 'done' ? (
    <AccCard title="Thanks — your email is confirmed">
      <p className="text-[13px] text-gray-600 mb-5">Peter has your request now. You'll get a mail as soon as you're let in.</p>
      <AccButton onClick={onDone}>OK</AccButton>
    </AccCard>
  ) : (
    <AccCard title="Confirm your email">
      <AccError error={error} />
      <div className="mt-3"><AccButton busy={busy} tone="blue" onClick={() => act({ action: 'confirm' })}>{busy ? 'Confirming…' : 'Confirm my email'}</AccButton></div>
    </AccCard>
  );

  if (route === 'approve') return state === 'done' ? (
    <AccCard title={info.status === 'approved' ? `${info.name} is in` : `${info.name} was turned down`}>
      <p className="text-[13px] text-gray-600 mb-5">They've been told by mail.</p>
      <AccButton onClick={onDone}>Go to InvestTracker</AccButton>
    </AccCard>
  ) : (
    <AccCard title="Access request">
      <div className="text-[13px] text-gray-700 space-y-1 mb-5">
        <div><span className="font-semibold">{info.name}</span> &lt;{info.email}&gt;</div>
        {info.note && <div className="text-gray-500">“{info.note}”</div>}
      </div>
      <AccError error={error} />
      <div className="space-y-2 mt-3">
        <AccButton busy={busy} tone="blue" onClick={() => act({ action: 'decide', decision: 'approve' })}>Let them in</AccButton>
        <AccButton busy={busy} tone="danger" onClick={() => act({ action: 'decide', decision: 'reject' })}>Turn down</AccButton>
      </div>
    </AccCard>
  );

  // reset
  return (
    <AccCard title="Choose a new password" subtitle={info?.email}>
      <form onSubmit={e => { e.preventDefault(); act({ action: 'reset', password }); }} className="space-y-4">
        <AccField label="New password" type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoFocus placeholder="At least 8 characters" />
        <AccError error={error} />
        <AccButton busy={busy} type="submit">{busy ? 'Saving…' : 'Save and sign in'}</AccButton>
      </form>
    </AccCard>
  );
}

// Opened from the name in the header.
function AccountSheet({ user, onClose, onLogout }) {
  const [mode,     setMode]     = useState('menu');    // menu | password | ai | delete
  const [current,  setCurrent]  = useState('');
  const [password, setPassword] = useState('');
  const [error,    setError]    = useState(null);
  const [notice,   setNotice]   = useState(null);
  const [busy,     setBusy]     = useState(false);

  const go = (m) => { setMode(m); setError(null); setCurrent(''); setPassword(''); };

  const changePassword = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(ME_API, { action: 'password', current, password });
    setBusy(false);
    if (!r.ok) return setError(r.data.error || 'Could not change the password.');
    setNotice('Password changed. Your other devices are logged out.');
    go('menu');
  };
  const deleteAccount = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(ME_API, { action: 'delete', password: current });
    setBusy(false);
    if (!r.ok) return setError(r.data.error || 'Could not delete the account.');
    localStorage.removeItem('auth_token');
    window.location.reload();
  };

  if (mode === 'password') return (
    <AccCard title="Change password" onClose={onClose}>
      <form onSubmit={changePassword} className="space-y-4">
        <AccField label="Current password" type="password" value={current} onChange={e => setCurrent(e.target.value)} required autoFocus />
        <AccField label="New password" type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} placeholder="At least 8 characters" />
        <AccError error={error} />
        <AccButton busy={busy} type="submit">{busy ? 'Saving…' : 'Change password'}</AccButton>
        <div className="text-center"><AccLink onClick={() => go('menu')}>Back</AccLink></div>
      </form>
    </AccCard>
  );

  if (mode === 'ai') return <AiAssistants onClose={onClose} onBack={() => go('menu')} />;

  if (mode === 'delete') return (
    <AccCard title="Delete your account" onClose={onClose}>
      <p className="text-[13px] text-gray-600 mb-4">
        This deletes your login and everything you own here: portfolios, holdings, transactions, notes and watchlists. It can't be undone.
      </p>
      <form onSubmit={deleteAccount} className="space-y-4">
        <AccField label="Your password" type="password" value={current} onChange={e => setCurrent(e.target.value)} required autoFocus />
        <AccError error={error} />
        <AccButton busy={busy} type="submit" tone="danger">{busy ? 'Deleting…' : 'Delete everything'}</AccButton>
        <div className="text-center"><AccLink onClick={() => go('menu')}>Back</AccLink></div>
      </form>
    </AccCard>
  );

  return (
    <AccCard title={user.name} subtitle={user.email} onClose={onClose}>
      {notice && <p className="text-emerald-700 text-[12px] bg-emerald-50 px-3 py-2 rounded-lg mb-4">{notice}</p>}
      <div className="space-y-2">
        <AccButton onClick={() => go('password')}>Change password</AccButton>
        <AccButton onClick={() => go('ai')}>AI assistants</AccButton>
        <AccButton onClick={onLogout}>Sign out</AccButton>
        <div className="text-center pt-2"><AccLink onClick={() => go('delete')}>Delete my account…</AccLink></div>
      </div>
    </AccCard>
  );
}

// ─── AI assistants (MCP) ─────────────────────────────────────────────────────────
// Claude, ChatGPT and other MCP clients reach the portfolios through php/mcp.php.
// Apps that sign in themselves (OAuth) only need the server address; others get
// a hand-made access token, shown once. Both can be disconnected here.
function AiAssistants({ onClose, onBack }) {
  const [info,   setInfo]   = useState(null);
  const [error,  setError]  = useState(null);
  const [name,   setName]   = useState('');
  const [fresh,  setFresh]  = useState(null);     // {name, token} just made — shown once
  const [busy,   setBusy]   = useState(false);
  const [copied, setCopied] = useState(null);

  const load = async () => {
    try {
      const res = await fetch(TOKENS_API);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load');
      setInfo(data);
    } catch (e) { setError(e.message || 'Could not load'); }
  };
  useEffect(() => { load(); }, []);

  const copy = (text, what) => {
    navigator.clipboard?.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(null), 1500); });
  };
  const create = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await postJSON(TOKENS_API, { name: name.trim() || 'AI assistant' });
    setBusy(false);
    if (!r.ok) return setError(r.data.error || 'Could not make a token.');
    setFresh(r.data); setName(''); load();
  };
  const remove = async (kind, id) => {
    setError(null);
    try {
      const res = await fetch(`${TOKENS_API}?_method=DELETE&${kind}=${id}`, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not remove');
      load();
    } catch (e) { setError(e.message); }
  };
  const when = (t) => t ? new Date(t.replace(' ', 'T') + 'Z').toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: 'numeric' }) : 'never';

  const url = info?.mcp_url || '';
  return (
    <AccCard title="AI assistants" subtitle="Let Claude, ChatGPT and other MCP apps read your portfolios and record trades, notes and watchlist entries." onClose={onClose}>
      <div className="space-y-5 text-[13px] text-gray-700">
        <div>
          <p className="text-[11px] text-gray-400 uppercase tracking-wide mb-1">Server address</p>
          <div className="flex gap-2 items-center">
            <code className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-2 py-2 text-[11px] break-all">{url || '…'}</code>
            <button onClick={() => copy(url, 'url')} disabled={!url} className="text-[12px] text-blue-600 hover:underline shrink-0">{copied === 'url' ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="text-[12px] text-gray-500 mt-1">In Claude or ChatGPT, add a custom connector with this address and sign in with your InvestTracker login.</p>
        </div>

        {info?.apps?.length > 0 && (
          <div>
            <p className="text-[11px] text-gray-400 uppercase tracking-wide mb-1">Connected apps</p>
            {info.apps.map(a => (
              <div key={a.id} className="flex items-center justify-between py-1.5 border-b border-gray-100">
                <div><p className="font-medium">{a.name}</p><p className="text-[11px] text-gray-400">{a.host} · last used {when(a.last_used_at)}</p></div>
                <AccLink onClick={() => remove('app', a.id)}>Disconnect</AccLink>
              </div>
            ))}
          </div>
        )}

        <div>
          <p className="text-[11px] text-gray-400 uppercase tracking-wide mb-1">Access tokens</p>
          <p className="text-[12px] text-gray-500 mb-2">For apps that can't sign in themselves, such as Claude Code: <code className="text-[11px]">Authorization: Bearer &lt;token&gt;</code>.</p>
          {(info?.tokens || []).map(t => (
            <div key={t.id} className="flex items-center justify-between py-1.5 border-b border-gray-100">
              <div><p className="font-medium">{t.name} <span className="text-gray-400 font-normal">…{t.token_hint}</span></p><p className="text-[11px] text-gray-400">last used {when(t.last_used_at)}</p></div>
              <AccLink onClick={() => remove('id', t.id)}>Revoke</AccLink>
            </div>
          ))}
          {fresh && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 my-2">
              <p className="text-[12px] text-amber-800 mb-1">Copy “{fresh.name}” now — it won't be shown again.</p>
              <div className="flex gap-2 items-center">
                <code className="flex-1 text-[11px] break-all">{fresh.token}</code>
                <button onClick={() => copy(fresh.token, 'token')} className="text-[12px] text-blue-600 hover:underline shrink-0">{copied === 'token' ? 'Copied' : 'Copy'}</button>
              </div>
            </div>
          )}
          <form onSubmit={create} className="flex gap-2 mt-2">
            <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="Name, e.g. Claude on my laptop"
              className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            <button type="submit" disabled={busy} className="bg-gray-900 hover:bg-gray-700 text-white text-[13px] font-semibold px-3 rounded-xl disabled:opacity-50">New token</button>
          </form>
        </div>

        <AccError error={error} />
        <div className="text-center"><AccLink onClick={onBack}>Back</AccLink></div>
      </div>
    </AccCard>
  );
}
