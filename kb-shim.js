/* KINGSMAN BREW — standalone runtime.
   Gives the app the same window.claude.use('db' | 'user' | 'downloads') it had as a Claude artifact,
   backed by Supabase (sign-in, data, live updates). The database enforces every role rule. */
(function () {
  'use strict';
  const CFG = window.KB_CONFIG || {};
  const sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const KB = (window.KB = { sb, who: null, session: null });
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  function deep(a, b) { const o = { ...(a || {}) }; for (const k in b) { const v = b[k], c = o[k]; o[k] = v && typeof v === 'object' && !Array.isArray(v) && c && typeof c === 'object' && !Array.isArray(c) ? deep(c, v) : v && typeof v === 'object' ? clone(v) : v; } return o; }
  function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
  function mapErr(e) {
    if (!e) return err('unknown');
    const c = String(e.code || ''), m = String(e.message || '');
    if (c === '42501' || /not allowed/i.test(m)) return err('invalid_argument', 'Not allowed for your role.');
    if (c === 'P0002' || /not found/i.test(m)) return err('invalid_argument', 'Document does not exist yet.');
    if (c === '22023') return err('invalid_argument', m);
    if (/JWT|token|auth/i.test(m) && /expired|invalid/i.test(m)) return err('revoked', 'Signed out.');
    if (/fetch|network|Failed to|timeout|load failed/i.test(m) || c === '') return err('unavailable', 'Connection problem. Check the internet and try again.');
    return err('unknown', m);
  }
  async function rpc(name, args) { const { data, error } = await sb.rpc(name, args || {}); if (error) throw mapErr(error); return data; }
  const split = (p) => { const i = p.indexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  const newId = () => { const a = new Uint8Array(15); crypto.getRandomValues(a); return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('').slice(0, 20); };

  /* local copy of every document this user may read, kept fresh by polling the change feed */
  const C = {}; let lastSeq = 0, loaded = false, role = '', pollBusy = false, pollSoon = null, failures = 0;
  const qL = new Set(); const docL = {};
  const match = (d, fs) => fs.every(([f, o, v]) => { const x = d[f]; return o === '>=' ? x >= v : o === '>' ? x > v : o === '<=' ? x <= v : o === '<' ? x < v : o === '==' ? x === v : o === '!=' ? x !== v : true; });
  function snapQ(q) { const m = C[q.col] || {}; const docs = Object.keys(m).filter((id) => match(m[id], q.f)).map((id) => ({ id, exists: true, data: () => clone(m[id]), metadata: { fromCache: !loaded } })); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: !loaded, hasPendingWrites: false } }; }
  function snapDoc(p) { const [c, i] = split(p); const v = C[c] && C[c][i]; return { exists: v !== undefined, id: i, data: () => clone(v), metadata: { fromCache: !loaded, hasPendingWrites: false } }; }
  function emit(cols, paths) {
    for (const q of qL) if (cols.has(q.col)) try { q.ok(snapQ(q)); } catch (e) { console.error(e); }
    for (const p of paths) for (const f of docL[p] || []) try { f.ok(snapDoc(p)); } catch (e) { console.error(e); }
  }
  function emitAll() { emit(new Set([...qL].map((q) => q.col)), new Set(Object.keys(docL))); }
  function applyLocal(col, id, v) { if (v === undefined) { if (C[col]) delete C[col][id]; } else (C[col] || (C[col] = {}))[id] = v; }
  async function poll() {
    if (pollBusy) return; pollBusy = true;
    try {
      const w = await rpc('bw_whoami'); KB.who = w;
      if (w.role !== role) { const first = role === ''; role = w.role; lastSeq = 0; for (const k in C) delete C[k]; if (!first) { location.reload(); return; } }
      let more = true; const cols = new Set(), paths = new Set();
      while (more) {
        const rows = await rpc('docs_since', { p_seq: lastSeq });
        for (const r of rows || []) { applyLocal(r.col, r.id, r.deleted ? undefined : r.data); cols.add(r.col); paths.add(r.col + '/' + r.id); if (r.seq > lastSeq) lastSeq = r.seq; }
        more = (rows || []).length >= 5000;
      }
      failures = 0;
      if (!loaded) { loaded = true; emitAll(); } else if (cols.size) emit(cols, paths);
      setStatus('');
    } catch (e) {
      failures++;
      if (e.code === 'revoked') { location.reload(); return; }
      if (failures >= 3) setStatus('Reconnecting…');
    } finally { pollBusy = false; }
  }
  function pollNow() { clearTimeout(pollSoon); pollSoon = setTimeout(poll, 200); }
  setInterval(() => { if (!document.hidden && loaded) poll(); }, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && loaded) poll(); });
  window.addEventListener('online', () => loaded && poll());

  function docRef(p) {
    const [c, i] = split(p);
    return {
      id: i, path: p,
      async get() { const v = await rpc('doc_get', { p_col: c, p_id: i }); if (v == null) { applyLocal(c, i, undefined); return { exists: false, id: i, data: () => undefined, metadata: { fromCache: false } }; } applyLocal(c, i, v); return { exists: true, id: i, data: () => clone(v), metadata: { fromCache: false } }; },
      async set(d) { await rpc('doc_set', { p_col: c, p_id: i, p_data: d }); applyLocal(c, i, clone(d)); emit(new Set([c]), new Set([p])); pollNow(); },
      async update(d) { await rpc('doc_update', { p_col: c, p_id: i, p_patch: d }); if (C[c] && C[c][i] !== undefined) { applyLocal(c, i, deep(C[c][i], d)); emit(new Set([c]), new Set([p])); } pollNow(); },
      async delete() { await rpc('doc_delete', { p_col: c, p_id: i }); applyLocal(c, i, undefined); emit(new Set([c]), new Set([p])); pollNow(); },
      onSnapshot(ok, bad) { const f = { ok, bad }; (docL[p] || (docL[p] = new Set())).add(f); if (loaded) setTimeout(() => ok(snapDoc(p)), 0); return () => docL[p].delete(f); },
      collection(sub) { return query(p + '/' + sub, []); },
    };
  }
  function query(col, f) {
    const q = {
      path: col,
      where: (a, o, v) => query(col, [...f, [a, o, v]]), orderBy: () => q, limit: () => q,
      doc: (id) => docRef(col + '/' + (id || newId())),
      async add(d) { const r = docRef(col + '/' + newId()); await r.set(d); return r; },
      async get() { return snapQ({ col, f }); },
      onSnapshot(ok, bad) { const s = { col, f, ok, bad }; qL.add(s); if (loaded) setTimeout(() => ok(snapQ(s)), 0); return () => qL.delete(s); },
    };
    return q;
  }
  const db = { doc: docRef, collection: (c) => query(c, []) };

  const user = {
    async id() { return KB.session?.user?.id || null; },
    async isOwner() { return KB.who?.role === 'owner'; },
    async canEdit() { return KB.who?.role === 'owner'; },
    async can() { return null; },
    async email() { return (KB.session?.user?.email || '').toLowerCase() || null; },
    async name() { return KB.session?.user?.user_metadata?.name || ''; },
    async me() { return { id: KB.session?.user?.id || null, name: KB.session?.user?.user_metadata?.name || '', email: KB.session?.user?.email || null, avatarUrl: '', color: '#5b3b27', isOwner: KB.who?.role === 'owner', canEdit: KB.who?.role === 'owner' }; },
    async profiles(ids) { const o = {}; const me = KB.session?.user; for (const id of [].concat(ids || [])) o[id] = { id, name: id === me?.id ? (me.user_metadata?.name || '') : '', avatarUrl: '', color: '#5b3b27', email: null, isMe: id === me?.id, guest: false, roles: null }; return o; },
    async search() { return []; },
  };
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : String(data)]);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'download'; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); return { status: 'saved' };
    },
  };
  let readyResolve; const ready = new Promise((r) => (readyResolve = r));
  window.claude = { async use(name) { await ready; if (name === 'db') return db; if (name === 'user') return user; if (name === 'downloads') return downloads; return null; } };
  KB.signOut = async () => { await sb.auth.signOut(); location.hash = ''; location.reload(); };

  /* sign-in screen */
  function setStatus(t) { const s = $('#kb-status'); if (s) { s.textContent = t; s.hidden = !t; } }
  const gate = () => $('#kb-gate');
  function show(html) { const g = gate(); g.innerHTML = '<div class="kb-card"><img src="icon-192.png" alt="" class="kb-logo"><h1>Kingsman Brew</h1><p class="kb-tag">' + esc(CFG.biz || 'Mankapeta') + ' · Coffee bar & silog kitchen</p>' + html + '</div>'; g.hidden = false; const f = g.querySelector('input'); if (f) f.focus(); }
  function msg(t, bad) { const m = $('#kb-msg'); if (m) { m.textContent = t; m.className = bad ? 'kb-bad' : 'kb-ok'; } }
  function viewSignIn(note) {
    show((note ? '<p class="kb-ok">' + esc(note) + '</p>' : '') + '<form id="kb-in"><label>Email<input id="kb-em" type="email" autocomplete="email" required></label><label>Password<input id="kb-pw" type="password" autocomplete="current-password" required></label><button class="kb-btn">Sign in</button></form><p id="kb-msg"></p><p class="kb-links"><a href="#" data-kb="up">Create an account</a> · <a href="#" data-kb="forgot">Forgot password?</a></p>');
    $('#kb-in').onsubmit = async (e) => { e.preventDefault(); msg('Signing in…'); const { error } = await sb.auth.signInWithPassword({ email: $('#kb-em').value.trim(), password: $('#kb-pw').value }); if (error) msg(/confirm/i.test(error.message) ? 'Please confirm your email first. Open the link we sent you.' : 'Wrong email or password.', true); };
  }
  function viewSignUp() {
    show('<p>Use the same email the owner added you with. Your role and branch apply automatically.</p><form id="kb-up"><label>Your name<input id="kb-nm" autocomplete="name" required></label><label>Email<input id="kb-em" type="email" autocomplete="email" required></label><label>Password (at least 8 characters)<input id="kb-pw" type="password" autocomplete="new-password" minlength="8" required></label><button class="kb-btn">Create account</button></form><p id="kb-msg"></p><p class="kb-links"><a href="#" data-kb="in">I already have an account</a></p>');
    $('#kb-up').onsubmit = async (e) => { e.preventDefault(); msg('Creating your account…'); const { data, error } = await sb.auth.signUp({ email: $('#kb-em').value.trim(), password: $('#kb-pw').value, options: { data: { name: $('#kb-nm').value.trim() }, emailRedirectTo: location.origin + location.pathname } });
      if (error) return msg(error.message, true); if (!data.session) viewSignIn('Check your email and open the confirmation link, then sign in.'); };
  }
  function viewForgot() {
    show('<p>We will email you a link to set a new password.</p><form id="kb-fg"><label>Email<input id="kb-em" type="email" autocomplete="email" required></label><button class="kb-btn">Send the link</button></form><p id="kb-msg"></p><p class="kb-links"><a href="#" data-kb="in">Back to sign in</a></p>');
    $('#kb-fg').onsubmit = async (e) => { e.preventDefault(); const { error } = await sb.auth.resetPasswordForEmail($('#kb-em').value.trim(), { redirectTo: location.origin + location.pathname }); msg(error ? error.message : 'If that email has an account, the link is on its way.', !!error); };
  }
  function viewNewPassword(welcome) {
    show((welcome ? '<p><b>Welcome to Kingsman Brew.</b></p><p>Your email is confirmed. Choose a password for signing in next time.</p>' : '<p>Choose a new password.</p>') + '<form id="kb-np"><label>New password<input id="kb-pw" type="password" autocomplete="new-password" minlength="8" required></label><button class="kb-btn">Save password</button></form><p id="kb-msg"></p>');
    $('#kb-np').onsubmit = async (e) => { e.preventDefault(); const { error } = await sb.auth.updateUser({ password: $('#kb-pw').value }); if (error) return msg(error.message, true); location.hash = ''; location.reload(); };
  }
  const SKIP = new Set(['config', 'seen', 'staff', 'requests']);
  function viewClaim() {
    show('<p><b>Set up as the business owner.</b></p><p>This account (' + esc(KB.session.user.email) + ') is the one chosen to own Kingsman Brew.</p><p>To bring in your records from the Claude version, open it, go to <b>Settings → Full backup file</b>, then choose that file here.</p><label class="kb-file">Backup file (.json)<input id="kb-bk" type="file" accept=".json,application/json"></label><button class="kb-btn" id="kb-claim">Restore and open the app</button><p class="kb-links"><a href="#" id="kb-fresh">Start with an empty business instead</a></p><p id="kb-msg"></p><p class="kb-links"><a href="#" data-kb="out">Sign out</a></p>');
    $('#kb-claim').onclick = async () => {
      try {
        const f = $('#kb-bk').files[0]; if (!f) return msg('Choose the backup file first.', true);
        let j; try { j = JSON.parse(await f.text()); } catch (e) { return msg('That file is not a valid backup.', true); }
        if (!j || j.app !== 'Kingsman Brew' || !j.collections) return msg('That file is not a Kingsman Brew full backup.', true);
        msg('Setting up…'); await rpc('bw_claim_owner');
        const items = []; for (const [c, docs] of Object.entries(j.collections)) if (!SKIP.has(c) && /^[a-z]{1,40}$/.test(c)) for (const [id, v] of Object.entries(docs || {})) if (v && typeof v === 'object' && !Array.isArray(v)) items.push({ col: c, id, data: v });
        let done = 0; for (let i = 0; i < items.length; i += 200) { done += await rpc('doc_bulk_set', { p_items: items.slice(i, i + 200) }); msg('Restoring… ' + done.toLocaleString() + ' of ' + items.length.toLocaleString()); }
        msg('Restored ' + done.toLocaleString() + ' records. Opening…'); await sleep(600); location.reload();
      } catch (e) { msg('Could not finish: ' + e.message, true); }
    };
    $('#kb-fresh').onclick = async (e) => { e.preventDefault(); try { await rpc('bw_claim_owner'); location.reload(); } catch (x) { msg('Could not set up: ' + x.message, true); } };
  }
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-kb]'); if (!a) return; e.preventDefault();
    const k = a.dataset.kb;
    if (k === 'up') viewSignUp(); else if (k === 'forgot') viewForgot(); else if (k === 'in') viewSignIn(); else if (k === 'out') KB.signOut();
  });
  let started = false; const RECOVERY = /type=(recovery|invite)/.test(location.hash + location.search), INVITE = /type=invite/.test(location.hash + location.search);
  async function start(session) {
    KB.session = session; if (RECOVERY && session) { viewNewPassword(INVITE); return; }
    if (!session) { viewSignIn(); return; }
    if (started) return; started = true;
    try { KB.who = await rpc('bw_whoami'); } catch (e) { started = false; show('<p class="kb-bad">Cannot reach the database. Check your internet connection.</p><button class="kb-btn" onclick="location.reload()">Try again</button>'); return; }
    if (KB.who.canClaim) { started = false; viewClaim(); return; }
    gate().hidden = true; gate().innerHTML = '';
    role = KB.who.role; await poll(); readyResolve();
    const so = $('#kb-signout'); if (so) so.hidden = false;
  }
  sb.auth.onAuthStateChange((ev, session) => {
    if (ev === 'PASSWORD_RECOVERY') { KB.session = session; viewNewPassword(); return; }
    if (ev === 'SIGNED_OUT') { location.reload(); return; }
    if (ev === 'INITIAL_SESSION' || ev === 'SIGNED_IN') start(session);
  });
  if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
})();
