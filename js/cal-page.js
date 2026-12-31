// js/cal-page.js — 월간 캘린더(/cal) 화면
//
// 원본은 구글 캘린더다. 이 화면은 구글 일정을 통째로 받아 직접 펼쳐 그리고(반복 규칙 계산은 cal-core.js),
// 고친 내용은 곧바로 구글 캘린더 API 로 보낸다. 구글에서 고친 것은 syncToken 으로 1분마다 받아 온다.
// 카테고리 = 구글의 캘린더. 구글에 없는 기능은 일정의 extendedProperties.private 에 얹어 둔다:
//   bashyRank  하루 안 순서(작을수록 위)      bashyLunar  음력 반복 '월-일'
//   bashyUid   iCal 에서 불러온 원래 UID       bdYYMM      그 달에 완료 체크한 날짜들 '3,10,25'
(function () {
  'use strict';
  const C = window.Cal, $ = (id) => document.getElementById(id);
  const API = 'https://www.googleapis.com/calendar/v3';
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';
  const enc = encodeURIComponent, p2 = C.p2;
  const h = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const PALETTE = ['#FF6A2B', '#3B82F6', '#10B981', '#EF4444', '#8B5CF6', '#F59E0B', '#0EA5A4', '#EC4899', '#6B7280', '#16171A'];
  const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 못 해도 화면은 돈다 */ } } };

  const S = { cats: [], events: new Map(), done: new Set(), set: Object.assign({ lunar: true, hol: true }, ls.get('bcal_set', {})), y: 0, m: 0, ready: false, lastCat: ls.get('bcal_lastcat', null) };
  const G = { cals: [], raw: new Map(), tokens: new Map(), changed: false };
  let hidden = null;                                   // 꺼 둔 캘린더 id
  const roDone = new Set(ls.get('bcal_done_ro', []));  // 읽기 전용 캘린더 일정의 완료 표시(이 브라우저에만)
  const roRank = ls.get('bcal_rank_ro', {});           // 읽기 전용 일정의 순서(이 브라우저에만)
  const pend = new Set();                              // 아직 구글에 보내는 중인 변경(다시 그릴 때마다 덧입힌다)
  let curMap = new Map(), occIndex = new Map(), queue = Promise.resolve(), busy = 0;
  let inlineBusy = false, renderPending = false, drag = null;

  // ---------- 작은 도구 ----------
  let toastT = 0;
  function toast(msg, onUndo) {
    const t = $('toast'), b = $('toastBtn');
    $('toastMsg').textContent = msg; b.hidden = !onUndo; b.onclick = onUndo ? () => { t.classList.remove('on'); onUndo(); } : null;
    t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), onUndo ? 7000 : 3200);
  }
  function note(msg, warn) { const n = $('note'); n.textContent = msg || ''; n.classList.toggle('warn', !!warn); }
  function setSync(state, text) { const s = $('sync'); s.className = 'sync ' + state; s.textContent = text || { ok: '구글 캘린더와 동기화됨', busy: '저장하는 중…', err: '동기화 실패' }[state] || ''; }
  function ask(msg, buttons) {
    return new Promise((res) => {
      const d = $('askDlg'), box = $('askBtns');
      $('askMsg').textContent = msg; box.textContent = '';
      let val = null;
      for (const b of buttons) {
        const el = document.createElement('button');
        el.type = 'button'; el.className = 'pill' + (b.solid ? ' solid' : '') + (b.danger ? ' danger' : ''); el.textContent = b.label;
        el.onclick = () => { val = b.value; d.close(); };
        box.appendChild(el);
      }
      d.onclose = () => res(val);
      d.showModal();
    });
  }
  const canEdit = () => { if (S.ready) return true; toast('구글 캘린더를 불러오는 중입니다. 잠시 뒤에 다시 해 주세요.'); return false; };
  const catOf = (id) => S.cats.find((c) => c.id === id) || { id, name: '', color: '#888', write: false };
  const writable = () => S.cats.filter((c) => c.write);
  const defaultCat = () => writable().find((c) => c.id === S.lastCat && c.on) || writable().find((c) => c.primary && c.on) || writable().find((c) => c.on) || writable()[0];
  const doneKey = (id, rec) => id + '_' + rec;
  const isTmp = (ev) => ev.gid == null;
  const localDate = (x) => C.mk(x.getFullYear(), x.getMonth() + 1, x.getDate());
  const hhmm = (x) => p2(x.getHours()) + ':' + p2(x.getMinutes());
  const dnum = (s) => s.replace(/-/g, '');
  function nextLunar(from, lm, ld) { for (let i = 0, d = from; i < 800; i++, d = C.addDays(d, 1)) if (C.isLunarDay(d, lm, ld)) return d; return from; }

  // ---------- 구글 로그인 ----------
  // Bashy 본 화면에서 로그인해 둔 토큰(gl_token)을 같이 쓴다. 만료됐으면 서버(/api/gauth)가 팝업 없이 새로 내준다.
  // 둘 다 안 되면 이 페이지에서 캘린더 권한만 받는 구글 팝업을 띄운다(그 토큰은 이 탭에서만 쓴다).
  const AUTH_ERR = () => Object.assign(new Error('구글 로그인이 필요합니다'), { auth: true });
  const Auth = {
    token: null, exp: 0, _p: null,
    fromStore() {
      for (const [st, tk, ek] of [[localStorage, 'gl_token', 'gl_expiry'], [sessionStorage, 'bcal_tok', 'bcal_exp']]) {
        try { const t = st.getItem(tk), e = +st.getItem(ek) || 0; if (t && Date.now() < e - 60000) { this.token = t; this.exp = e; return true; } } catch (e) { /* 다음 */ }
      }
      return false;
    },
    async idToken() {
      if (typeof firebase === 'undefined' || !firebase.auth || typeof CONFIG === 'undefined') return null;
      if (!firebase.apps.length) firebase.initializeApp(CONFIG.FIREBASE_CONFIG);
      const u = await new Promise((res) => {
        let done = false;
        const off = firebase.auth().onAuthStateChanged((x) => { if (!done) { done = true; off(); res(x); } });
        setTimeout(() => { if (!done) { done = true; res(firebase.auth().currentUser); } }, 6000);
      });
      return u ? u.getIdToken() : null;
    },
    async serverRefresh() {
      try {
        const idToken = await this.idToken();
        if (!idToken) return false;
        const r = await fetch('/api/gauth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refresh', idToken }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.access_token) return false;
        this.token = d.access_token; this.exp = Date.now() + (d.expires_in || 3600) * 1000;
        localStorage.setItem('gl_token', this.token); localStorage.setItem('gl_expiry', String(this.exp));
        if (d.scope) localStorage.setItem('gl_scope', d.scope);
        return true;
      } catch (e) { return false; }
    },
    popup() {
      return new Promise((res) => {
        if (!(window.google && google.accounts && google.accounts.oauth2) || typeof CONFIG === 'undefined') { res(false); return; }
        const c = google.accounts.oauth2.initTokenClient({
          client_id: CONFIG.GOOGLE_CLIENT_ID, scope: 'https://www.googleapis.com/auth/calendar', prompt: '',
          callback: (r) => {
            if (!r || r.error || !r.access_token) { res(false); return; }
            this.token = r.access_token; this.exp = Date.now() + (r.expires_in || 3600) * 1000;
            try { sessionStorage.setItem('bcal_tok', this.token); sessionStorage.setItem('bcal_exp', String(this.exp)); } catch (e) { /* 무시 */ }
            res(true);
          },
          error_callback: () => res(false),
        });
        c.requestAccessToken();
      });
    },
    async ensure(force) {
      if (!force && this.token && Date.now() < this.exp - 60000) return true;
      if (!force && this.fromStore()) return true;
      if (!this._p) this._p = this.serverRefresh().finally(() => { this._p = null; });
      return this._p;
    },
    async fetch(url, opts) {
      if (!(await this.ensure())) throw AUTH_ERR();
      const go = () => fetch(url, Object.assign({}, opts, { headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' } }));
      let r = await go();
      if (r.status === 401) { this.token = null; if (!(await this.ensure(true))) throw AUTH_ERR(); r = await go(); if (r.status === 401) throw AUTH_ERR(); }
      return r;
    },
  };

  // ---------- 구글 캘린더 API ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function g(method, path, body, query) {
    const u = new URL(API + path);
    for (const k in query || {}) if (query[k] != null) u.searchParams.set(k, query[k]);
    for (let n = 0; ; n++) {
      const r = await Auth.fetch(u, { method, body: body ? JSON.stringify(body) : undefined });
      if (r.status === 204) return null;
      const d = await r.json().catch(() => ({}));
      if (r.ok) return d;
      const reason = d.error && d.error.errors && d.error.errors[0] && d.error.errors[0].reason || '';
      if (n < 5 && (r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimit|quota/i.test(reason)))) { await sleep(600 * 2 ** n + Math.random() * 300); continue; }
      throw Object.assign(new Error((d.error && d.error.message) || 'HTTP ' + r.status), { status: r.status });
    }
  }
  const evPath = (calId, gid) => `/calendars/${enc(calId)}/events` + (gid ? '/' + enc(gid) : '');
  function rawPut(calId, it) {
    let m = G.raw.get(calId);
    if (!m) G.raw.set(calId, (m = new Map()));
    G.changed = true;
    if (it.status === 'cancelled' && !it.recurringEventId) m.delete(it.id); else m.set(it.id, it);
  }
  async function loadCals() {
    const d = await g('GET', '/users/me/calendarList', null, { maxResults: 250 });
    G.cals = (d.items || []).filter((c) => !c.deleted).map((c) => ({
      id: c.id, name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor || '#888',
      write: c.accessRole === 'owner' || c.accessRole === 'writer', owner: c.accessRole === 'owner', primary: !!c.primary, selected: c.selected !== false,
    })).sort((a, b) => (b.primary - a.primary) || (b.write - a.write) || a.name.localeCompare(b.name, 'ko'));
    if (!hidden) { const saved = ls.get('bcal_hidden', null); hidden = new Set(saved || G.cals.filter((c) => !c.selected).map((c) => c.id)); }
  }
  // 한 캘린더를 통째로(처음) 또는 바뀐 것만(syncToken) 받는다.
  async function syncCal(cal, full) {
    let tok = full ? null : G.tokens.get(cal.id), page = null;
    if (!tok) { G.raw.set(cal.id, new Map()); G.changed = true; }
    try {
      do {
        const d = await g('GET', evPath(cal.id), null, { maxResults: 2500, singleEvents: false, syncToken: tok || null, pageToken: page });
        for (const it of d.items || []) rawPut(cal.id, it);
        page = d.nextPageToken;
        if (d.nextSyncToken) G.tokens.set(cal.id, d.nextSyncToken);
      } while (page);
    } catch (e) {
      if (e.status === 410 && tok) { G.tokens.delete(cal.id); return syncCal(cal, true); }
      throw e;
    }
  }
  async function syncAll(full) {
    let authErr = null, failed = 0;
    await Promise.all(G.cals.filter((c) => !hidden.has(c.id)).map((c) => syncCal(c, full).catch((e) => { if (e.auth) authErr = e; else { failed++; console.warn('[cal]', c.name, e.message); } })));
    if (authErr) throw authErr;
    return failed;
  }
  async function opInsert(calId, body) {
    let it;
    try { it = await g('POST', evPath(calId), body); }
    catch (e) {
      // 음력 반복은 날짜 목록(RDATE)으로 넣는다. 구글이 거절하면 반복 없이 넣는다 — 이 화면에서는 bashyLunar 로 해마다 그린다.
      if (e.status === 400 && (body.recurrence || []).some((l) => /^RDATE/.test(l))) it = await g('POST', evPath(calId), Object.assign({}, body, { recurrence: undefined }));
      else throw e;
    }
    rawPut(calId, it); if (curHist) curHist.created.push([calId, it.id]); return it;
  }
  async function opPatch(calId, gid, body) { const it = await g('PATCH', evPath(calId, gid), body); rawPut(calId, it); return it; }
  async function opDelete(calId, gid) {
    try { await g('DELETE', evPath(calId, gid)); } catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    const m = G.raw.get(calId), it = m && m.get(gid);
    if (!it) return;
    G.changed = true;
    if (it.recurringEventId) m.set(gid, Object.assign({}, it, { status: 'cancelled' }));
    else { m.delete(gid); for (const [k, v] of m) if (v.recurringEventId === gid) m.delete(k); }
  }
  async function opMove(calId, gid, dest) {
    await g('POST', evPath(calId, gid) + '/move', null, { destination: dest });
    for (const id of [calId, dest]) { const c = G.cals.find((x) => x.id === id); if (c) await syncCal(c, true); }
  }
  // 반복 일정의 한 날짜(rec)에 해당하는 인스턴스를 찾는다 — '이 일정만' 고칠 때 그 인스턴스를 PATCH 한다.
  async function findInstance(calId, gid, rec) {
    const t0 = new Date(rec + 'T00:00:00').getTime();
    const d = await g('GET', evPath(calId, gid) + '/instances', null, { timeMin: new Date(t0 - 864e5).toISOString(), timeMax: new Date(t0 + 2 * 864e5).toISOString(), showDeleted: true, maxResults: 50 });
    return (d.items || []).find((it) => { const o = it.originalStartTime || it.start || {}; return (o.date || (o.dateTime && localDate(new Date(o.dateTime)))) === rec; }) || null;
  }
  async function doneOp(calId, gid, rec, on) {
    const m = G.raw.get(calId), it = m && m.get(gid), key = 'bd' + rec.slice(2, 4) + rec.slice(5, 7);
    const cur = new Set(String(((it && it.extendedProperties && it.extendedProperties.private) || {})[key] || '').split(',').filter(Boolean));
    const d = String(+rec.slice(8));
    if (on) cur.add(d); else cur.delete(d);
    await opPatch(calId, gid, { extendedProperties: { private: { [key]: [...cur].join(',') } } });
  }

  // ---------- 구글 일정 ↔ 화면 모델 ----------
  function timesBody(start, time, days, dur, forPatch) {
    if (!time) {
      const o = { start: { date: start }, end: { date: C.addDays(start, Math.max(1, days || 1)) } };
      if (forPatch) { o.start.dateTime = null; o.start.timeZone = null; o.end.dateTime = null; o.end.timeZone = null; }
      return o;
    }
    const s = new Date(`${start}T${time}:00`), e = new Date(s.getTime() + (dur > 0 ? dur : 60) * 6e4);
    const o = { start: { dateTime: `${start}T${time}:00`, timeZone: TZ }, end: { dateTime: `${localDate(e)}T${hhmm(e)}:00`, timeZone: TZ } };
    if (forPatch) { o.start.date = null; o.end.date = null; }
    return o;
  }
  function recLines(ev) {
    const rr = ev.rr, out = [];
    if (!rr) return out;
    if (rr.f === 'L') {
      const ds = C.ruleDates(ev, C.addDays(ev.start, 1), rr.until || C.mk(+ev.start.slice(0, 4) + 40, 12, 31));
      if (ds.length) out.push('RDATE;VALUE=DATE:' + ds.map(dnum).join(','));
    } else {
      let t = C.rruleText(rr);
      if (ev.time && rr.until) { const u = new Date(rr.until + 'T23:59:59'); t = t.replace(/UNTIL=\d{8}/, `UNTIL=${u.getUTCFullYear()}${p2(u.getUTCMonth() + 1)}${p2(u.getUTCDate())}T${p2(u.getUTCHours())}${p2(u.getUTCMinutes())}${p2(u.getUTCSeconds())}Z`); }
      out.push('RRULE:' + t);
    }
    const ex = [...new Set(ev.ex || [])].filter((d) => !(ev.ov && ev.ov[d]));
    if (ex.length) out.push(ev.time ? `EXDATE;TZID=${TZ}:` + ex.map((d) => dnum(d) + 'T' + ev.time.replace(':', '') + '00').join(',') : 'EXDATE;VALUE=DATE:' + ex.map(dnum).join(','));
    return out;
  }
  function fullBody(ev, isInsert) {
    const pv = { bashyRank: ev.rank, bashyLunar: ev.rr && ev.rr.f === 'L' ? `${ev.rr.lm}-${ev.rr.ld}` : '' };
    if (isInsert && !pv.bashyLunar) delete pv.bashyLunar;
    const b = Object.assign({ summary: ev.title, description: ev.desc || '' }, timesBody(ev.start, ev.time, ev.days, ev.dur, !isInsert), { extendedProperties: { private: pv } });
    const lines = recLines(ev);
    if (lines.length || !isInsert) b.recurrence = lines;
    return b;
  }
  function basics(it) {
    const s = it.start || {}, e = it.end || {};
    if (s.date) return { start: s.date, time: null, days: Math.max(1, C.diffDays(s.date, e.date || C.addDays(s.date, 1))), dur: 60 };
    if (!s.dateTime) return null;
    const a = new Date(s.dateTime), b = new Date(e.dateTime || s.dateTime), start = localDate(a);
    return { start, time: hhmm(a), days: Math.max(1, C.diffDays(start, localDate(new Date(Math.max(a.getTime(), b.getTime() - 1)))) + 1), dur: Math.max(0, Math.round((b - a) / 6e4)) };
  }
  function toModel(it, cal, done) {
    const b = basics(it);
    if (!b) return null;
    const pv = (it.extendedProperties && it.extendedProperties.private) || {}, id = cal.id + '|' + it.id;
    let rr = null; const ex = [];
    for (const ln of it.recurrence || []) {
      if (/^RRULE:/i.test(ln)) rr = C.parseRRule(ln.slice(6));
      else if (/^EXDATE/i.test(ln)) for (const x of ln.slice(ln.indexOf(':') + 1).split(',')) { const d = C.parseDT(x.trim()); if (d) ex.push(d.d); }
    }
    const lm = /^(\d+)-(\d+)$/.exec(pv.bashyLunar || '');
    if (lm) rr = { f: 'L', i: 1, lm: +lm[1], ld: +lm[2] };
    for (const k in pv) {
      const m = /^bd(\d\d)(\d\d)$/.exec(k);
      if (m) for (const d of String(pv[k]).split(',')) if (+d) done.add(doneKey(id, `20${m[1]}-${m[2]}-${p2(+d)}`));
    }
    const created = String(it.created || '').replace(/[-:]/g, '').replace(/\.\d+/, '') || '99999999T999999Z';
    return Object.assign(b, {
      id, gid: it.id, cal: cal.id, cat: cal.id, uid: pv.bashyUid || it.iCalUID || it.id, title: it.summary || '(제목 없음)', desc: it.description || '',
      rr, ex, ov: {}, rank: (cal.write ? pv.bashyRank : roRank[id]) || created, alarm: '', ro: !cal.write,
    });
  }
  // 받아 둔 구글 원본(G.raw)에서 화면 모델을 새로 만들고, 아직 보내는 중인 변경을 덧입힌다.
  function rebuild() {
    const events = new Map(), done = new Set();
    for (const cal of G.cals) {
      const m = G.raw.get(cal.id);
      if (!m) continue;
      const exc = [];
      for (const it of m.values()) {
        if (it.recurringEventId) { exc.push(it); continue; }
        if (it.status === 'cancelled') continue;
        const ev = toModel(it, cal, done);
        if (ev) events.set(ev.id, ev);
      }
      for (const it of exc) {
        const ms = events.get(cal.id + '|' + it.recurringEventId), o = it.originalStartTime;
        if (!ms || !o) continue;
        const rec = o.date || localDate(new Date(o.dateTime));
        if (it.status === 'cancelled') { ms.ex.push(rec); continue; }
        const b = basics(it);
        if (!b) continue;
        const v = { gid: it.id };
        if ((it.summary || '(제목 없음)') !== ms.title) v.title = it.summary || '(제목 없음)';
        if ((it.description || '') !== ms.desc) v.desc = it.description || '';
        if (b.start !== rec) v.start = b.start;
        if (b.time !== ms.time) v.time = b.time;
        ms.ov[rec] = v;
      }
    }
    for (const k of roDone) done.add(k);
    S.cats = G.cals.map((c) => Object.assign({}, c, { on: !hidden.has(c.id) }));
    S.events = events; S.done = done;
    for (const fn of pend) { try { fn(); } catch (e) { console.warn(e); } }
    G.changed = false;
  }
  // 사용자 동작 하나: 화면은 바로 바꾸고(mutate), 구글에는 차례대로 보낸다(run). 실패하면 구글 쪽 상태로 되돌린다.
  function act(mutate, run, label, hist) {
    if (mutate) { pend.add(mutate); try { mutate(); } catch (e) { console.warn(e); } renderAll(); }
    busy++; setSync('busy', typeof label === 'string' ? label : undefined);
    queue = queue.then(async () => {
      let failed = null, hrec = null;
      // 되돌리기용: 고치기 직전의 구글 원본(반복 일정이면 예외 날짜들까지)을 떠 둔다.
      if (hist) { hrec = { t: Date.now(), label: hist.label, snaps: hist.targets.map((x) => snap(x[0], x[1])).filter(Boolean), created: [], inst: [] }; curHist = hrec; }
      try { await run(); } catch (e) { failed = e; console.error('[cal]', e); }
      curHist = null;
      if (mutate) pend.delete(mutate);
      busy--;
      if (failed) {
        if (failed.auth) { showGate('구글 로그인이 만료되었습니다. 다시 연결해 주세요.'); return; }
        toast('구글 캘린더에 저장하지 못했습니다: ' + (failed.message || '알 수 없는 오류'));
        try { await syncAll(true); } catch (e) { /* 아래에서 다시 그림 */ }
      } else if (hrec) {
        HIST.unshift(hrec); HIST.length = Math.min(HIST.length, 30); saveHist();
        toast(hrec.label, () => undo(hrec));
      }
      rebuild();
      if (inlineBusy || drag) renderPending = true; else renderAll();
      if (!busy) setSync(failed ? 'err' : 'ok');
    });
    return queue;
  }

  // ---------- 되돌리기 · 백업 ----------
  let curHist = null;
  const HIST = ls.get('bcal_history', []);
  function saveHist() {
    // 용량이 모자라면 오래된 기록부터 버린다.
    for (;;) { try { localStorage.setItem('bcal_history', JSON.stringify(HIST)); return; } catch (e) { if (HIST.length <= 1) return; HIST.pop(); } }
  }
  function snap(cal, gid) {
    const m = G.raw.get(cal), it = m && m.get(gid);
    if (!it) return null;
    return { cal, master: clone(it), excs: [...m.values()].filter((x) => x.recurringEventId === gid).map(clone) };
  }
  const tnorm = (t, patch) => (t && t.date ? Object.assign({ date: t.date }, patch ? { dateTime: null, timeZone: null } : {}) : Object.assign({ dateTime: t && t.dateTime, timeZone: (t && t.timeZone) || TZ }, patch ? { date: null } : {}));
  const bodyOf = (it, patch) => ({ summary: it.summary || '', description: it.description || '', start: tnorm(it.start, patch), end: tnorm(it.end, patch) });
  const recOf = (x) => { const o = x.originalStartTime || {}; return o.date || (o.dateTime ? localDate(new Date(o.dateTime)) : null); };
  function undo(h) {
    if (!h || h.undone) return;
    if (!S.ready) { canEdit(); return; }
    act(null, async () => {
      for (const [c, id] of h.created) await opDelete(c, id);
      for (const s of h.snaps) {
        const gid = s.master.id, oldPv = (s.master.extendedProperties && s.master.extendedProperties.private) || {};
        let curCal = null;
        for (const [c, m] of G.raw) { const it = m.get(gid); if (it && it.status !== 'cancelled') { curCal = c; break; } }
        if (curCal) {
          if (curCal !== s.cal) await opMove(curCal, gid, s.cal);
          const now = G.raw.get(s.cal) && G.raw.get(s.cal).get(gid), nowPv = (now && now.extendedProperties && now.extendedProperties.private) || {}, pv = Object.assign({}, oldPv);
          for (const k in nowPv) if (!(k in oldPv)) pv[k] = '';
          await opPatch(s.cal, gid, Object.assign(bodyOf(s.master, true), { recurrence: s.master.recurrence || [], extendedProperties: { private: pv } }));
          const b = basics(s.master);
          for (const [c, ig, rec] of h.inst) if (!s.excs.some((x) => x.id === ig) && b) await opPatch(c, ig, Object.assign({ summary: s.master.summary || '', description: s.master.description || '' }, timesBody(rec, b.time, b.days, b.dur, true)));
          for (const x of s.excs) { if (x.status === 'cancelled') await opDelete(s.cal, x.id); else await opPatch(s.cal, x.id, Object.assign({ status: 'confirmed' }, bodyOf(x, true))); }
        } else {
          const body = bodyOf(s.master, false);
          if (s.master.recurrence && s.master.recurrence.length) body.recurrence = s.master.recurrence;
          body.extendedProperties = { private: oldPv };
          const it = await opInsert(s.cal, body);
          for (const x of s.excs) {
            const rec = recOf(x), inst = rec && await findInstance(s.cal, it.id, rec);
            if (!inst) continue;
            if (x.status === 'cancelled') await opDelete(s.cal, inst.id); else await opPatch(s.cal, inst.id, bodyOf(x, true));
          }
        }
      }
      await syncAll(false);
      h.undone = true; saveHist();
      toast('되돌렸습니다: ' + h.label);
      if ($('histDlg').open) drawHist();
    }, '되돌리는 중…');
  }
  const fmtT = (t) => { const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()} ${hhmm(x)}`; };
  function drawHist() {
    $('histList').innerHTML = HIST.length ? HIST.map((x, i) => `<li class="${x.undone ? 'undone' : ''}"><time>${fmtT(x.t)}</time><span title="${h(x.label)}">${h(x.label)}</span>${x.undone ? '<em class="empty">되돌림</em>' : `<button type="button" class="pill" data-undo="${i}">되돌리기</button>`}</li>`).join('') : '<li class="empty">아직 기록이 없습니다.</li>';
    const days = Object.keys(localStorage).filter((k) => /^bcal_bk_\d{4}-\d\d-\d\d$/.test(k)).sort().reverse();
    $('bkList').innerHTML = days.length ? days.map((k) => `<li><time>${k.slice(8)}</time><span>그날 처음 열었을 때의 전체 일정</span><button type="button" class="pill" data-bk="${k}">.ics 받기</button></li>`).join('') : '<li class="empty">아직 백업이 없습니다.</li>';
  }
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar' })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const allICS = () => { const evs = [...S.events.values()].filter((e) => !e.ro && !isTmp(e)); return evs.length ? C.toICS(evs, S.cats, [...S.done], TZ) : ''; };
  function dailyBackup() {
    const key = 'bcal_bk_' + C.today();
    try {
      if (localStorage.getItem(key)) return;
      const ics = allICS();
      if (!ics) return;
      const old = Object.keys(localStorage).filter((k) => /^bcal_bk_/.test(k)).sort();
      while (old.length >= 7) localStorage.removeItem(old.shift());
      localStorage.setItem(key, ics);
    } catch (e) { /* 용량이 모자라면 백업은 건너뛴다 */ }
  }
  async function poll() {
    if (!S.ready || busy || document.visibilityState !== 'visible') return;
    try {
      const failed = await syncAll(false);
      if (busy) return;
      if (G.changed) { rebuild(); if (inlineBusy || drag || document.querySelector('dialog[open]')) renderPending = true; else renderAll(); }
      setSync(failed ? 'err' : 'ok');
    } catch (e) { if (e.auth) showGate('구글 로그인이 만료되었습니다. 다시 연결해 주세요.'); else setSync('err'); }
  }

  // ---------- 그리기 ----------
  function cellsHTML(y, m, forPrint) {
    const gr = C.gridRange(y, m), map = C.monthMap(S.events.values(), gr.from, gr.to, new Set(S.cats.filter((c) => !c.on).map((c) => c.id)));
    const td = C.today(), mm = p2(m), weeks = gr.weeks;
    const rowHTML = (o, cls, style, attrs) => {
      const done = S.done.has(doneKey(o.ev.id, o.rec)), c = catOf(o.ev.cat), text = (o.time ? o.time + ' ' : '') + o.title, tmp = isTmp(o.ev);
      return `<div class="ev${cls}${done ? ' done' : ''}${o.ev.ro ? ' ro' : ''}${tmp ? ' pend' : ''}" style="--c:${h(c.color)};${style}"` +
        (forPrint ? `><i class="pk${done ? ' on' : ''}"></i>` : `${attrs && !tmp ? ' draggable="true"' : ''} data-id="${h(o.ev.id)}" data-rec="${o.rec}" title="${h(text + (o.desc ? '\n' + o.desc : '') + (o.ev.rr ? '\n↻ 반복 일정' : '') + '\n· ' + c.name)}"><input type="checkbox" class="ck"${done ? ' checked' : ''} aria-label="완료">`) +
        `<span class="et">${h(text)}</span>${o.ev.rr ? '<span class="rp" aria-label="반복">↻</span>' : ''}</div>`;
    };
    // 여러 날 일정은 주마다 한 줄(막대)로 이어 그린다: 주별로 구간을 모으고 겹치지 않게 줄(lane)을 배정
    const days = [], segs = [];
    for (let d = gr.from, i = 0; d <= gr.to; d = C.addDays(d, 1), i++) {
      days.push(d);
      const row = Math.floor(i / 7), col = i % 7;
      for (const o of map.get(d) || []) {
        if (o.span < 2) continue;
        const key = row + '|' + o.ev.id + '|' + o.rec;
        let sg = segs.find((x) => x.key === key);
        if (!sg) segs.push((sg = { key, o, row, c0: col, c1: col, cl: o.first < d }));
        sg.c1 = col;
      }
    }
    const pad = new Array(days.length).fill(0);
    let bars = '';
    for (let row = 0; row < weeks; row++) {
      const lanes = [];
      for (const sg of segs.filter((x) => x.row === row).sort((a, b) => a.c0 - b.c0 || (b.c1 - b.c0) - (a.c1 - a.c0) || C.byRank(a.o, b.o))) {
        let ln = 0;
        while (lanes[ln] != null && lanes[ln] >= sg.c0) ln++;
        lanes[ln] = sg.c1;
        for (let c = sg.c0; c <= sg.c1; c++) pad[row * 7 + c] = Math.max(pad[row * 7 + c], ln + 1);
        const cr = C.addDays(sg.o.first, sg.o.span - 1) > days[row * 7 + sg.c1];
        bars += rowHTML(sg.o, ' bar' + (sg.cl ? ' cl' : '') + (cr ? ' cr' : ''),
          `left:calc(${sg.c0} / 7 * 100% + 4px);width:calc(${sg.c1 - sg.c0 + 1} / 7 * 100% - 8px);top:calc(${row} / ${weeks} * 100% + var(--hd) + ${ln} * var(--bh))`, false);
      }
    }
    let out = '';
    days.forEach((d, i) => {
      const w = C.dow(d), hol = S.set.hol ? C.holiday(d) : '', l = S.set.lunar && C.lunarOK ? C.lunar(d) : null;
      const cls = ['cell', d.slice(5, 7) !== mm ? 'out' : '', w === 0 ? 'sun' : w === 6 ? 'sat' : '', hol ? 'hol' : '', d === td && !forPrint ? 'today' : ''].filter(Boolean).join(' ');
      out += `<div class="${cls}" data-d="${d}"><div class="ch"><b class="dn">${+d.slice(8)}</b>` +
        (hol ? `<span class="hn">${h(hol)}</span>` : '') +
        (l && (l.d === 1 || l.d === 15) ? `<span class="ln">음 ${l.leap ? '윤' : ''}${l.m}.${l.d}</span>` : '') +
        '</div><div class="evs">' + (pad[i] ? `<div class="sp" style="--n:${pad[i]}"></div>` : '');
      for (const o of map.get(d) || []) if (o.span < 2) out += rowHTML(o, '', '', true);
      out += '</div></div>';
    });
    return { html: out + bars, map };
  }
  function renderGrid() {
    const r = cellsHTML(S.y, S.m, false);
    curMap = r.map; occIndex = new Map();
    for (const a of curMap.values()) for (const o of a) occIndex.set(doneKey(o.ev.id, o.rec), o);
    $('grid').innerHTML = r.html;
    $('tm').textContent = S.m; $('ty').textContent = S.y; $('ten').textContent = MONTHS[S.m - 1];
    $('pick').value = `${S.y}-${p2(S.m)}`;
    requestAnimationFrame(fit);
  }
  const fit = () => C.fitGrid($('grid'), matchMedia('(max-width: 860px)').matches ? 7 : 8);
  function renderSide() {
    const counts = new Map();
    for (const e of S.events.values()) counts.set(e.cat, (counts.get(e.cat) || 0) + 1);
    $('cats').innerHTML = S.cats.map((c) => `<li style="--c:${h(c.color)}" class="${c.on ? '' : 'off'}"><label><input type="checkbox" data-cat="${h(c.id)}"${c.on ? ' checked' : ''}><span class="nm" title="${h(c.name)}">${h(c.name)}</span></label>${c.write ? '' : '<span class="ro">읽기 전용</span>'}<span class="cnt">${c.on ? counts.get(c.id) || 0 : ''}</span><button type="button" data-edit="${h(c.id)}" aria-label="${h(c.name)} 고치기">⋯</button></li>`).join('');
    $('optLunar').checked = !!S.set.lunar; $('optLunar').disabled = !C.lunarOK;
    $('optHol').checked = !!S.set.hol;
  }
  function renderAll() { renderPending = false; renderSide(); renderGrid(); }
  function go(y, m) { while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } S.y = y; S.m = m; renderGrid(); }

  // ---------- 순서 바꾸기 ----------
  // 그 날 목록의 새 순서(일정 id 배열)에 맞게 순위 값을 서로 바꿔 준다. 반복 일정이면 다른 달에도 같은 순서가 된다.
  function applyOrder(date, ids) {
    const ranks = (curMap.get(date) || []).map((o) => o.ev.rank);
    for (let i = 1; i < ranks.length; i++) if (ranks[i] <= ranks[i - 1]) ranks[i] = ranks[i - 1] + '1';
    const ch = [];
    ids.forEach((id, i) => { const ev = S.events.get(id); if (ev && ev.rank !== ranks[i]) ch.push({ id, rank: ranks[i], cal: ev.cal, gid: ev.gid, ro: ev.ro }); });
    if (!ch.length) return;
    for (const c of ch) if (c.ro) roRank[c.id] = c.rank;
    ls.set('bcal_rank_ro', roRank);
    act(() => { for (const c of ch) { const e = S.events.get(c.id); if (e) e.rank = c.rank; } },
      async () => { for (const c of ch) if (!c.ro && c.gid) await opPatch(c.cal, c.gid, { extendedProperties: { private: { bashyRank: c.rank } } }); });
  }
  function moveInDay(date, id, dir) {
    const ids = [...new Set((curMap.get(date) || []).map((o) => o.ev.id))], i = ids.indexOf(id), j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    applyOrder(date, ids);
  }

  // ---------- 새 일정 ----------
  function tempEvent(f, date, rule) {
    const id = 'tmp' + C.newId();
    return Object.assign({ id, gid: null, uid: id, start: date, dur: 60, rr: rule, ex: [], ov: {}, rank: C.stamp(), alarm: '', ro: false }, f, { cal: f.cat });
  }
  function createEvent(f, date, rule, wantDone) {
    const tmp = tempEvent(f, date, rule);
    act(() => { S.events.set(tmp.id, tmp); if (wantDone) S.done.add(doneKey(tmp.id, date)); },
      async () => { const it = await opInsert(f.cat, fullBody(tmp, true)); if (wantDone) await doneOp(f.cat, it.id, date, true); }, null, { label: '추가: ' + f.title.split('\n')[0], targets: [] });
  }
  function quickAdd(cell) {
    if (!canEdit() || inlineBusy) return;
    const cat = defaultCat();
    if (!cat) { toast('일정을 넣을 수 있는 구글 캘린더가 없습니다.'); return; }
    const date = cell.dataset.d, list = cell.querySelector('.evs');
    const ta = document.createElement('textarea');
    ta.className = 'qa'; ta.rows = 1; ta.placeholder = '일정 입력';
    list.appendChild(ta); inlineBusy = true; ta.focus(); list.scrollTop = list.scrollHeight;
    let finished = false;
    const finish = (again) => {
      if (finished) return; finished = true;
      const title = ta.value.replace(/\s+$/, '');
      inlineBusy = false;
      if (title.trim()) createEvent({ title, desc: '', cat: cat.id, days: 1, time: null }, date, null, false); else renderAll();
      if (again && title.trim()) { const c = $('grid').querySelector(`.cell[data-d="${date}"]`); if (c) quickAdd(c); }
    };
    ta.addEventListener('input', () => { ta.rows = Math.min(4, ta.value.split('\n').length); });
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { ta.value = ''; finish(false); }
    });
    ta.addEventListener('blur', () => finish(false));
  }

  // ---------- 일정 편집 ----------
  let ctx = null; // {isNew, id, rec, date, rrDirty, keepRule}
  const UNIT = { D: '일마다', W: '주마다', M: '개월마다', Y: '년마다' };
  function syncRepUI() {
    const f = $('fRep').value, date = $('fDate').value;
    $('intWrap').hidden = !f || f === 'L';
    $('intLabel').textContent = UNIT[f === 'ML' ? 'M' : f] || '마다';
    const [y, m, d] = date ? C.ymd(date) : [0, 0, 0];
    $('lastWrap').hidden = !(f === 'Y' && date && d === C.dim(y, m));
    $('lunarWrap').hidden = f !== 'L';
    $('untilWrap').hidden = !f;
    const timed = !($('fAllday').checked || f === 'L');
    $('fTime').hidden = !timed; $('fTime2').hidden = !timed;
    for (const b of $('repChips').children) b.classList.toggle('on', b.dataset.v === f);
    $('fCatDot').style.setProperty('--c', catOf($('fCat').value).color);
    let hint = '';
    if (f === 'L') hint = C.lunarOK ? '해마다 음력 그 날에 표시됩니다(종일 일정). 30일이 없는 달은 그믐날로 당겨집니다. 구글 캘린더에는 앞으로 40년 치 날짜로 들어갑니다.' : '이 브라우저는 음력 계산을 지원하지 않습니다.';
    else if (f === 'ML') hint = '달마다 그 달의 마지막 날(28·29·30·31일)에 표시됩니다. 날짜는 그 달 말일로 맞춰집니다.';
    else if (ctx && ctx.keepRule && !ctx.rrDirty) hint = '원래 반복 규칙을 그대로 유지합니다. 반복 설정을 바꾸면 새 규칙으로 바뀝니다.';
    $('repHint').textContent = hint;
    // 반복 일정의 적용 범위: 반복 규칙 자체를 바꾸면 '이 일정만'은 고를 수 없다.
    const one = document.querySelector('input[name=fScope][value=one]');
    if (ctx && !$('scopeWrap').hidden) { one.disabled = !!ctx.rrDirty; if (one.disabled && one.checked) document.querySelector('input[name=fScope][value=all]').checked = true; }
  }
  function openEditor(o, date) {
    if (!canEdit()) return;
    if (o && isTmp(o.ev)) { toast('저장하는 중입니다. 잠시 뒤에 다시 눌러 주세요.'); return; }
    if (o && o.ev.ro) { toast(`'${catOf(o.ev.cat).name}'은(는) 읽기 전용 캘린더라 고칠 수 없습니다.`); return; }
    if (!writable().length) { toast('일정을 넣을 수 있는 구글 캘린더가 없습니다.'); return; }
    const isNew = !o, ev = o ? o.ev : null, rr = ev && ev.rr;
    ctx = { isNew, id: ev ? ev.id : null, rec: o ? o.rec : null, date: o ? o.first || o.date : date, rrDirty: false, keepRule: !!(rr && (rr.bd || rr.count || (rr.md && rr.md.length > 1) || (rr.mo && rr.mo.length > 1) || (rr.wd && rr.wd.length > 1))) };
    $('edH').textContent = isNew ? 'NEW · 새 일정' : 'EDIT · 일정 고치기';
    $('fCat').innerHTML = writable().map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join('');
    $('fCat').value = ev ? ev.cat : defaultCat().id;
    $('fTitle').value = o ? o.title : '';
    $('fDesc').value = o ? o.desc : '';
    $('fDate').value = ctx.date;
    $('fDays').value = ev ? ev.days || 1 : 1;
    $('fEnd').value = C.addDays(ctx.date, (ev ? ev.days || 1 : 1) - 1);
    { const t = (o && o.time) || '09:00', e = new Date(new Date(`${ctx.date}T${t}:00`).getTime() + ((ev && ev.dur) || 60) * 6e4); $('fTime2').value = hhmm(e); if (o && o.time) $('fEnd').value = localDate(e); }
    $('edRep').hidden = !rr;
    $('fAllday').checked = !(o && o.time);
    $('fTime').value = (o && o.time) || '09:00';
    $('fDone').checked = !!o && S.done.has(doneKey(ev.id, o.rec));
    $('fRep').value = rr ? (rr.f === 'M' && rr.md && rr.md.length === 1 && rr.md[0] === -1 && !rr.bd ? 'ML' : rr.f) : '';
    $('fInt').value = rr ? rr.i || 1 : 1;
    $('fLast').checked = !!(rr && rr.md && rr.md.includes(-1));
    const l = C.lunarOK ? C.lunar(ctx.date) : null;
    $('fLm').value = rr && rr.f === 'L' ? rr.lm : l ? l.m : 1;
    $('fLd').value = rr && rr.f === 'L' ? rr.ld : l ? l.d : 1;
    $('fUntil').value = (rr && rr.until) || '';
    $('fDel').hidden = isNew; $('orderWrap').hidden = isNew;
    $('scopeWrap').hidden = !rr;
    if (rr) {
      ctx.first = C.ruleDates(ev, ev.start, o.rec)[0] === o.rec || o.rec <= ev.start;
      const nx = document.querySelector('input[name=fScope][value=next]');
      nx.disabled = ctx.first; nx.parentNode.title = ctx.first ? '첫 번째 일정이라 전체 일정과 같습니다' : '';
      document.querySelector('input[name=fScope][value=one]').checked = true;
    }
    syncRepUI();
    $('ed').showModal(); $('fTitle').focus(); growTitle();
  }
  function growTitle() { const t = $('fTitle'); t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight) + 'px'; }
  function formRule(date) {
    const f = $('fRep').value;
    if (!f) return null;
    if (f === 'ML') { const r = { f: 'M', i: Math.max(1, parseInt($('fInt').value, 10) || 1), md: [-1] }; if ($('fUntil').value) r.until = $('fUntil').value; return r; }
    const rr = { f, i: Math.max(1, parseInt($('fInt').value, 10) || 1) }, [, m] = C.ymd(date);
    if (f === 'L') { rr.i = 1; rr.lm = Math.min(12, Math.max(1, parseInt($('fLm').value, 10) || 1)); rr.ld = Math.min(30, Math.max(1, parseInt($('fLd').value, 10) || 1)); }
    else if (!$('lastWrap').hidden && $('fLast').checked) { rr.md = [-1]; rr.mo = [m]; }
    else if (f === 'M') rr.md = [+date.slice(8)];
    if ($('fUntil').value) rr.until = $('fUntil').value;
    return rr;
  }
  // 완료 표시를 (어느 일정, 어느 날짜)에서 (어느 일정, 어느 날짜)로 맞춘다
  async function fixDone(calId, gid, was, wasRec, want, wantRec) {
    if (was && (!want || wasRec !== wantRec)) await doneOp(calId, gid, wasRec, false);
    if (want && (!was || wasRec !== wantRec)) await doneOp(calId, gid, wantRec, true);
  }
  async function saveEditor() {
    const title = $('fTitle').value.replace(/\s+$/, '');
    let date = $('fDate').value;
    if (!title.trim()) { toast('제목을 입력해 주세요.'); return; }
    if (!date) { toast('날짜를 골라 주세요.'); return; }
    if ($('fRep').value === 'L' && !C.lunarOK) { toast('이 브라우저에서는 음력 반복을 쓸 수 없습니다.'); return; }
    const rule = formRule(date);
    if (rule && rule.f === 'L') date = nextLunar(date, rule.lm, rule.ld);
    if ($('fRep').value === 'ML') { const [y, m] = C.ymd(date); date = C.mk(y, m, C.dim(y, m)); }
    if (rule && rule.until && rule.until < date) { toast('종료일이 시작 날짜보다 빠릅니다.'); return; }
    const allDay = $('fAllday').checked || !!(rule && rule.f === 'L'), end = $('fEnd').value && $('fEnd').value >= $('fDate').value ? $('fEnd').value : $('fDate').value;
    const f = { title, desc: $('fDesc').value, cat: $('fCat').value, days: C.diffDays($('fDate').value, end) + 1, time: allDay ? null : $('fTime').value || '09:00', dur: 60 };
    if (!allDay) { const mins = Math.round((new Date(`${end}T${$('fTime2').value || f.time}:00`) - new Date(`${$('fDate').value}T${f.time}:00`)) / 6e4); f.dur = mins > 0 ? mins : 60; }
    const want = $('fDone').checked;
    S.lastCat = f.cat; ls.set('bcal_lastcat', f.cat);
    if (ctx.isNew) { createEvent(f, date, rule, want); $('ed').close(); return; }
    const ev0 = S.events.get(ctx.id);
    if (!ev0) { $('ed').close(); return; }
    const rec = ctx.rec, moved = date !== ctx.date, cal0 = ev0.cal, gid = ev0.gid, was = S.done.has(doneKey(ev0.id, rec)), newId = f.cat + '|' + gid;
    const hs = { label: '수정: ' + ev0.title.split('\n')[0], targets: [[cal0, gid]] };
    const swap = (nv, wantRec) => () => {
      if (!S.events.has(ev0.id) && !S.events.has(newId)) return;
      S.events.delete(ev0.id); nv.id = newId; nv.cal = nv.cat = f.cat; S.events.set(newId, nv);
      S.done.delete(doneKey(ev0.id, rec)); if (want) S.done.add(doneKey(newId, wantRec));
    };
    if (!ev0.rr) {
      const nv = clone(ev0); Object.assign(nv, f, { start: date, rr: rule, cat: f.cat });
      if (moved || rule) { nv.ex = []; nv.ov = {}; }
      act(swap(nv, date), async () => {
        if (f.cat !== cal0) await opMove(cal0, gid, f.cat);
        await opPatch(f.cat, gid, fullBody(nv, false));
        await fixDone(f.cat, gid, was, rec, want, date);
      }, null, hs);
    } else {
      let scope = (document.querySelector('input[name=fScope]:checked') || {}).value || 'all';
      if (scope === 'one' && ctx.rrDirty) scope = 'all';
      if (scope === 'next' && ctx.first) scope = 'all';
      const rrDirty = ctx.rrDirty;
      if (scope === 'one') {
        const old = ev0.ov[rec] || {}, v = { gid: old.gid };
        if (f.title !== ev0.title) v.title = f.title;
        if (f.desc !== (ev0.desc || '')) v.desc = f.desc;
        if (moved || old.start) v.start = date;
        if (f.time !== (ev0.time || null)) v.time = f.time;
        act(() => { const e = S.events.get(ev0.id); if (!e) return; e.ov[rec] = v; e.ex = e.ex.filter((d) => d !== rec); if (want) S.done.add(doneKey(e.id, rec)); else S.done.delete(doneKey(e.id, rec)); },
          async () => {
            let ig = old.gid;
            if (!ig) { const inst = await findInstance(cal0, gid, rec); if (!inst) throw new Error('그 날짜의 반복 일정을 구글 캘린더에서 찾지 못했습니다'); ig = inst.id; if (curHist) curHist.inst.push([cal0, ig, rec]); }
            await opPatch(cal0, ig, Object.assign({ summary: f.title, description: f.desc }, timesBody(date, f.time, f.days, f.dur, true)));
            if (was !== want) await doneOp(cal0, gid, rec, want);
          }, null, hs);
      } else if (scope === 'next') {
        const old = clone(ev0), gone = [];
        old.rr.until = C.addDays(rec, -1); old.ex = old.ex.filter((d) => d < rec);
        for (const k in old.ov) if (k >= rec) { if (old.ov[k].gid) gone.push(old.ov[k].gid); delete old.ov[k]; }
        const nv = tempEvent(f, date, rrDirty ? rule : clone(ev0.rr));
        if (nv.rr) delete nv.rr.count;
        nv.rank = ev0.rank;
        if (!moved && !rrDirty) nv.ex = ev0.ex.filter((d) => d > rec);
        act(() => { if (S.events.has(ev0.id)) S.events.set(ev0.id, old); S.events.set(nv.id, nv); S.done.delete(doneKey(ev0.id, rec)); if (want) S.done.add(doneKey(nv.id, date)); },
          async () => {
            await opPatch(cal0, gid, { recurrence: recLines(old) });
            for (const x of gone) await opDelete(cal0, x);
            const it = await opInsert(f.cat, fullBody(nv, true));
            if (was) await doneOp(cal0, gid, rec, false);
            if (want) await doneOp(f.cat, it.id, date, true);
          }, null, hs);
      } else {
        const nv = clone(ev0), gone = [];
        Object.assign(nv, f);
        if (rrDirty) nv.rr = rule;
        const reset = moved || rrDirty;
        if (reset) {
          const delta = C.diffDays(ctx.date, date);
          nv.start = nv.rr && nv.rr.f === 'L' ? nextLunar(C.addDays(ev0.start, delta), nv.rr.lm, nv.rr.ld) : C.addDays(ev0.start, delta);
          if (nv.rr && nv.rr.f === 'M' && !rrDirty && nv.rr.md && nv.rr.md.length === 1 && nv.rr.md[0] > 0) nv.rr.md = [+date.slice(8)];
          for (const k in nv.ov) if (nv.ov[k].gid) gone.push(nv.ov[k].gid);
          nv.ex = []; nv.ov = {};
        } else if (nv.ov[rec]) { if (nv.ov[rec].gid) gone.push(nv.ov[rec].gid); delete nv.ov[rec]; }
        const wantRec = reset ? date : rec;
        act(swap(nv, wantRec), async () => {
          if (f.cat !== cal0) await opMove(cal0, gid, f.cat);
          await opPatch(f.cat, gid, fullBody(nv, false));
          for (const x of gone) await opDelete(f.cat, x);
          await fixDone(f.cat, gid, was, rec, want, wantRec);
        }, null, hs);
      }
    }
    $('ed').close();
  }
  async function deleteFromEditor() {
    const ev0 = S.events.get(ctx.id);
    if (!ev0) { $('ed').close(); return; }
    const rec = ctx.rec, cal0 = ev0.cal, gid = ev0.gid, hs = { label: '삭제: ' + ev0.title.split('\n')[0], targets: [[cal0, gid]] };
    if (!ev0.rr) {
      if (!(await ask('이 일정을 삭제할까요?\n구글 캘린더에서도 삭제됩니다. 삭제한 뒤에도 \'되돌리기\'로 복구할 수 있습니다.', [{ label: '취소', value: null }, { label: '삭제', value: 1, danger: true }]))) return;
      act(() => { S.events.delete(ev0.id); }, () => opDelete(cal0, gid), null, hs);
    } else {
      let scope = (document.querySelector('input[name=fScope]:checked') || {}).value || 'one';
      if (scope === 'next' && ctx.first) scope = 'all';
      const what = { one: `${rec} 하루의 이 일정만`, next: `${rec} 부터 이후의 일정 모두`, all: '이 반복 일정 전체' }[scope];
      if (!(await ask(`${what} 삭제할까요?\n구글 캘린더에서도 삭제됩니다. 삭제한 뒤에도 '되돌리기'로 복구할 수 있습니다.`, [{ label: '취소', value: null }, { label: '삭제', value: 1, danger: true }]))) return;
      if (scope === 'one') {
        const ig = ev0.ov[rec] && ev0.ov[rec].gid, nv = clone(ev0);
        delete nv.ov[rec]; nv.ex = [...new Set([...nv.ex, rec])];
        act(() => { if (S.events.has(ev0.id)) S.events.set(ev0.id, nv); },
          async () => { if (ig) await opDelete(cal0, ig); else await opPatch(cal0, gid, { recurrence: recLines(nv) }); }, null, hs);
      } else if (scope === 'next') {
        const nv = clone(ev0), gone = [];
        nv.rr.until = C.addDays(rec, -1); nv.ex = nv.ex.filter((d) => d < rec);
        for (const k in nv.ov) if (k >= rec) { if (nv.ov[k].gid) gone.push(nv.ov[k].gid); delete nv.ov[k]; }
        act(() => { if (S.events.has(ev0.id)) S.events.set(ev0.id, nv); },
          async () => { await opPatch(cal0, gid, { recurrence: recLines(nv) }); for (const x of gone) await opDelete(cal0, x); }, null, hs);
      } else act(() => { S.events.delete(ev0.id); }, () => opDelete(cal0, gid), null, hs);
    }
    $('ed').close();
  }

  // ---------- 캘린더(카테고리) ----------
  let catCtx = null;
  function openCat(id) {
    if (!canEdit()) return;
    const c = id ? S.cats.find((x) => x.id === id) : null;
    catCtx = { id: c ? c.id : null, color: c ? c.color : PALETTE[S.cats.length % PALETTE.length], name0: c ? c.name : '', color0: c ? c.color : '', owner: c ? c.owner : true };
    $('catH').textContent = c ? '캘린더 고치기' : '새 캘린더';
    $('cName').value = c ? c.name : '';
    drawSwatches(); $('catDlg').showModal(); $('cName').focus();
  }
  function drawSwatches() {
    $('swatches').innerHTML = PALETTE.map((p) => `<button type="button" data-c="${p}" style="--c:${p}" class="${p.toLowerCase() === String(catCtx.color).toLowerCase() ? 'on' : ''}" aria-label="${p}"></button>`).join('') + `<input type="color" id="cColor" value="${h(/^#[0-9a-f]{6}$/i.test(catCtx.color) ? catCtx.color : '#888888')}" aria-label="직접 고르기">`;
  }
  const colorBody = (color) => ({ backgroundColor: color, foregroundColor: '#ffffff' });
  function saveCat() {
    const name = $('cName').value.trim(), c = catCtx;
    if (!name) { toast('이름을 입력해 주세요.'); return; }
    $('catDlg').close();
    if (!c.id) {
      act(null, async () => {
        const made = await g('POST', '/calendars', { summary: name, timeZone: TZ });
        await g('PATCH', '/users/me/calendarList/' + enc(made.id), colorBody(c.color), { colorRgbFormat: true });
        await loadCals(); await syncAll(false);
      }, '캘린더 만드는 중…');
      return;
    }
    act(() => { const x = G.cals.find((k) => k.id === c.id); if (x) { x.name = name; x.color = c.color; } const y = S.cats.find((k) => k.id === c.id); if (y) { y.name = name; y.color = c.color; } },
      async () => {
        if (name !== c.name0) { if (c.owner) await g('PATCH', '/calendars/' + enc(c.id), { summary: name }); else await g('PATCH', '/users/me/calendarList/' + enc(c.id), { summaryOverride: name }); }
        if (c.color !== c.color0) await g('PATCH', '/users/me/calendarList/' + enc(c.id), colorBody(c.color), { colorRgbFormat: true });
        await loadCals();
      });
  }
  function toggleCat(id, on) {
    if (on) hidden.delete(id); else hidden.add(id);
    ls.set('bcal_hidden', [...hidden]);
    const c = S.cats.find((x) => x.id === id); if (c) c.on = on;
    renderAll();
    const cal = G.cals.find((x) => x.id === id);
    if (on && cal && !G.tokens.has(id)) act(null, () => syncCal(cal, true), '불러오는 중…');
  }

  // ---------- iCal 불러오기(구글 캘린더에 넣기) / 내보내기 ----------
  let impCtx = null;
  async function pickedFile(file) {
    if (!file || !canEdit()) return;
    let parsed;
    try { parsed = C.parseICS(await file.text()); } catch (e) { parsed = null; }
    if (!parsed || !parsed.events.length) { toast('이 파일에서 일정을 찾지 못했습니다.'); return; }
    const have = new Set([...S.events.values()].map((e) => e.uid));
    const fresh = parsed.events.filter((e) => !have.has(e.uid));
    impCtx = { parsed, fresh };
    $('impInfo').textContent = `일정 ${parsed.events.length}개(반복 ${parsed.events.filter((e) => e.rr).length}개)를 찾았습니다.` + (fresh.length < parsed.events.length ? ` 이미 들어 있는 ${parsed.events.length - fresh.length}개는 건너뛰고 ${fresh.length}개를 넣습니다.` : '');
    $('impCat').innerHTML = '<option value="">새 캘린더 만들기</option>' + writable().map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join('');
    $('impCat').value = ''; $('impNew').value = (parsed.calName || file.name.replace(/\.[^.]+$/, '')).slice(0, 60);
    $('impNewWrap').hidden = false;
    $('impDlg').showModal();
  }
  async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); }
  function runImport() {
    const { parsed, fresh } = impCtx, sel = $('impCat').value, newName = $('impNew').value.trim() || '불러온 일정';
    $('impDlg').close();
    if (!fresh.length) { toast('새로 넣을 일정이 없습니다.'); return; }
    const doneBy = new Map();
    for (const k of parsed.done) { const i = k.lastIndexOf('_'), id = k.slice(0, i); if (!doneBy.has(id)) doneBy.set(id, []); doneBy.get(id).push(k.slice(i + 1)); }
    act(null, async () => {
      let calId = sel;
      if (!calId) {
        const made = await g('POST', '/calendars', { summary: newName, timeZone: TZ }); calId = made.id;
        await g('PATCH', '/users/me/calendarList/' + enc(calId), colorBody(PALETTE[0]), { colorRgbFormat: true }).catch(() => {});
        await loadCals(); hidden.delete(calId);
      }
      let n = 0, fail = 0;
      await pool(fresh, 3, async (ev) => {
        try {
          const ovs = ev.ov; ev.ov = {};
          ev.ex = (ev.ex || []).filter((d) => !ovs[d]);
          const body = fullBody(ev, true), pv = body.extendedProperties.private;
          pv.bashyUid = String(ev.uid).slice(0, 900);
          for (const d of doneBy.get(ev.id) || []) { const key = 'bd' + d.slice(2, 4) + d.slice(5, 7); pv[key] = (pv[key] ? pv[key] + ',' : '') + +d.slice(8); }
          const it = await opInsert(calId, body);
          for (const rec in ovs) {
            const o = ovs[rec], inst = await findInstance(calId, it.id, rec);
            if (!inst) continue;
            await g('PATCH', evPath(calId, inst.id), Object.assign({ summary: o.title != null ? o.title : ev.title, description: o.desc != null ? o.desc : ev.desc || '' }, timesBody(o.start || rec, 'time' in o ? o.time : ev.time, ev.days, ev.dur, true)));
          }
        } catch (e) { if (e.auth) throw e; fail++; console.warn('[cal] 불러오기 실패:', ev.title, e.message); }
        n++;
        if (n % 5 === 0 || n === fresh.length) setSync('busy', `구글 캘린더에 넣는 중 ${n}/${fresh.length}`);
      });
      const cal = G.cals.find((c) => c.id === calId);
      if (cal) await syncCal(cal, true);
      toast(fail ? `${fresh.length - fail}개를 넣었고 ${fail}개는 실패했습니다.` : `일정 ${fresh.length}개를 구글 캘린더에 넣었습니다.`);
    }, `구글 캘린더에 넣는 중 0/${fresh.length}`);
  }
  function exportICS() {
    const evs = [...S.events.values()].filter((e) => !e.ro && !isTmp(e) && catOf(e.cat).on);
    if (!evs.length) { toast('내보낼 일정이 없습니다.'); return; }
    const ics = C.toICS(evs, S.cats, [...S.done], TZ);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' })); a.download = `bashy-calendar-${C.today()}.ics`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`켜 둔 캘린더의 일정 ${evs.length}개를 내보냈습니다.`);
  }

  // ---------- 인쇄 ----------
  function doPrint() {
    const r = cellsHTML(S.y, S.m, true), root = $('printRoot');
    root.innerHTML = `<div class="paper"><div class="ph"><span class="big">${S.y}. ${S.m}</span><span class="sub">${MONTHS[S.m - 1]}</span></div>` +
      '<div class="pw"><span class="sun">일<i>SUN</i></span><span>월<i>MON</i></span><span>화<i>TUE</i></span><span>수<i>WED</i></span><span>목<i>THU</i></span><span>금<i>FRI</i></span><span class="sat">토<i>SAT</i></span></div>' +
      `<div class="pg">${r.html}</div></div>`;
    C.fitGrid(root, 5.5, true);
    const t = document.title; document.title = `${S.y}년 ${S.m}월`;
    window.print();
    document.title = t;
  }

  // ---------- 구글 연결 화면 ----------
  function showGate(msg) { if (msg) $('gateMsg').textContent = msg; $('gate').hidden = false; S.ready = false; setSync('err', '연결 안 됨'); }
  async function start() {
    try {
      setSync('busy', '구글 캘린더 불러오는 중…');
      await loadCals();
      $('gate').hidden = true;
      rebuild(); renderAll();
      const failed = await syncAll(true);
      S.ready = true; rebuild(); renderAll();
      setSync(failed ? 'err' : 'ok');
      dailyBackup();
      note(writable().length ? '여기서 고친 내용은 구글 캘린더에 바로 저장되고, 구글에서 고친 내용은 1분 안에 여기에 나타납니다.' : '쓸 수 있는 구글 캘린더가 없습니다.', !writable().length);
    } catch (e) {
      console.error('[cal]', e);
      if (e.auth) showGate();
      else if (e.status === 403) showGate('구글 캘린더 권한이 없습니다. 아래 버튼으로 캘린더 접근을 허용해 주세요.');
      else { setSync('err'); note('구글 캘린더를 불러오지 못했습니다: ' + e.message, true); }
    }
  }

  // ---------- 이벤트 연결 ----------
  function wire() {
    const grid = $('grid');
    grid.addEventListener('change', (e) => {
      if (!e.target.classList.contains('ck')) return;
      const row = e.target.closest('.ev'), on = e.target.checked, key = doneKey(row.dataset.id, row.dataset.rec), o = occIndex.get(key);
      if (!S.ready || !o || isTmp(o.ev)) { e.target.checked = !on; canEdit(); return; }
      row.classList.toggle('done', on);
      if (o.ev.ro) { if (on) { roDone.add(key); S.done.add(key); } else { roDone.delete(key); S.done.delete(key); } ls.set('bcal_done_ro', [...roDone]); return; }
      act(() => { if (on) S.done.add(key); else S.done.delete(key); }, () => doneOp(o.ev.cal, o.ev.gid, o.rec, on));
    });
    grid.addEventListener('click', (e) => {
      if (e.target.classList.contains('ck') || e.target.classList.contains('qa')) return;
      const row = e.target.closest('.ev');
      let cell = e.target.closest('.cell');
      if (cell && !cell.isConnected) cell = grid.querySelector(`.cell[data-d="${cell.dataset.d}"]`);
      if (row && !row.isConnected) return;
      if (row) { const o = occIndex.get(doneKey(row.dataset.id, row.dataset.rec)); if (o) openEditor(o); }
      else if (cell) openEditor(null, cell.dataset.d);
    });
    // 끌어서 순서 바꾸기 / 날짜 옮기기
    const clearMarks = () => grid.querySelectorAll('.before,.after,.dropto').forEach((x) => x.classList.remove('before', 'after', 'dropto'));
    grid.addEventListener('dragstart', (e) => {
      const row = e.target.closest && e.target.closest('.ev');
      if (!row || !S.ready) { e.preventDefault(); return; }
      drag = { id: row.dataset.id, rec: row.dataset.rec, date: row.closest('.cell').dataset.d };
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.textContent);
      setTimeout(() => row.classList.add('drag'), 0);
    });
    grid.addEventListener('dragover', (e) => {
      if (!drag) return;
      const cell = e.target.closest('.cell');
      if (!cell) return;
      e.preventDefault(); clearMarks();
      if (cell.dataset.d !== drag.date) { cell.classList.add('dropto'); return; }
      const row = e.target.closest('.ev');
      if (row && row.dataset.id !== drag.id) { const b = row.getBoundingClientRect(); row.classList.add(e.clientY < b.top + b.height / 2 ? 'before' : 'after'); }
    });
    grid.addEventListener('drop', (e) => {
      if (!drag) return;
      const cell = e.target.closest('.cell');
      if (!cell) return;
      e.preventDefault();
      const d = drag, to = cell.dataset.d;
      drag = null;
      if (to === d.date) {
        const mark = cell.querySelector('.before,.after');
        const ids = [...new Set((curMap.get(to) || []).map((o) => o.ev.id))].filter((id) => id !== d.id);
        let at = ids.length;
        if (mark) at = ids.indexOf(mark.dataset.id) + (mark.classList.contains('after') ? 1 : 0);
        ids.splice(at, 0, d.id);
        clearMarks(); applyOrder(to, ids);
      } else {
        clearMarks();
        const ev = S.events.get(d.id);
        if (!ev || ev.ro) toast('읽기 전용 캘린더의 일정은 옮길 수 없습니다.');
        else if (ev.rr) toast('반복 일정의 날짜는 일정을 눌러 편집 창에서 바꿔 주세요.');
        else {
          const was = S.done.has(doneKey(ev.id, d.rec)), cal = ev.cal, gid = ev.gid, days = ev.days, time = ev.time, dur = ev.dur;
          act(() => { const x = S.events.get(d.id); if (!x) return; x.start = to; if (was) { S.done.delete(doneKey(x.id, d.rec)); S.done.add(doneKey(x.id, to)); } },
            async () => { await opPatch(cal, gid, timesBody(to, time, days, dur, true)); await fixDone(cal, gid, was, d.rec, was, to); }, null, { label: '날짜 이동: ' + ev.title.split('\n')[0], targets: [[cal, gid]] });
        }
      }
    });
    grid.addEventListener('dragend', () => { drag = null; clearMarks(); grid.querySelectorAll('.drag').forEach((x) => x.classList.remove('drag')); if (renderPending) renderAll(); });

    $('prev').onclick = () => go(S.y, S.m - 1);
    $('next').onclick = () => go(S.y, S.m + 1);
    $('todayBtn').onclick = () => { const [y, m] = C.ymd(C.today()); go(y, m); };
    $('pick').onchange = (e) => { const m = /^(\d{4})-(\d\d)$/.exec(e.target.value); if (m) go(+m[1], +m[2]); };
    $('btnSide').onclick = () => $('app').classList.toggle('side-open');
    document.querySelector('main').addEventListener('click', (e) => { if (!e.target.closest('#btnSide')) $('app').classList.remove('side-open'); });
    document.addEventListener('keydown', (e) => {
      if (e.target.closest('input,textarea,select,dialog') || document.querySelector('dialog[open]')) return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(S.y, S.m - 1);
      else if (e.key === 'ArrowRight' || e.key === 'PageDown') go(S.y, S.m + 1);
    });
    let rt = 0;
    addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(fit, 120); });
    addEventListener('afterprint', () => { $('printRoot').innerHTML = ''; });
    document.addEventListener('visibilitychange', poll);
    setInterval(poll, 60000);
    for (const d of document.querySelectorAll('dialog')) d.addEventListener('close', () => { if (renderPending && !document.querySelector('dialog[open]')) renderAll(); });

    $('cats').addEventListener('change', (e) => { const id = e.target.dataset.cat; if (!id) return; if (!S.ready) { e.target.checked = !e.target.checked; canEdit(); return; } toggleCat(id, e.target.checked); });
    $('cats').addEventListener('click', (e) => { const id = e.target.dataset.edit; if (id) openCat(id); });
    $('addCat').onclick = () => openCat(null);
    $('optLunar').onchange = (e) => { S.set.lunar = e.target.checked; ls.set('bcal_set', S.set); renderGrid(); };
    $('optHol').onchange = (e) => { S.set.hol = e.target.checked; ls.set('bcal_set', S.set); renderGrid(); };
    $('swatches').addEventListener('click', (e) => { const c = e.target.dataset.c; if (c) { catCtx.color = c; drawSwatches(); } });
    $('swatches').addEventListener('input', (e) => { if (e.target.id === 'cColor') catCtx.color = e.target.value; });
    $('catForm').onsubmit = (e) => { e.preventDefault(); saveCat(); };
    $('cCancel').onclick = () => $('catDlg').close();

    $('edForm').onsubmit = (e) => { e.preventDefault(); saveEditor(); };
    $('fTitle').addEventListener('keydown', (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEditor(); } });
    $('fCancel').onclick = $('fCancel2').onclick = () => $('ed').close();
    $('repChips').addEventListener('click', (e) => { const v = e.target.dataset.v; if (v == null) return; $('fRep').value = v; ctx.rrDirty = true; syncRepUI(); });
    $('fCat').addEventListener('change', syncRepUI);
    $('fTitle').addEventListener('input', growTitle);
    $('fEnd').addEventListener('input', () => { if ($('fEnd').value < $('fDate').value) $('fEnd').value = $('fDate').value; $('fDays').value = C.diffDays($('fDate').value, $('fEnd').value) + 1; });
    // 마우스 휠로 달 넘기기 (일정이 많아 스크롤되는 칸 안에서는 그 칸을 먼저 스크롤)
    let wheelAt = 0, wheelSum = 0;
    document.querySelector('main').addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return;
      const list = e.target.closest && e.target.closest('.evs');
      if (list && list.scrollHeight > list.clientHeight + 1 && (e.deltaY < 0 ? list.scrollTop > 0 : list.scrollTop + list.clientHeight < list.scrollHeight - 1)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - wheelAt < 380) return;
      wheelSum += e.deltaY;
      if (Math.abs(wheelSum) < 30) return;
      go(S.y, S.m + (wheelSum > 0 ? 1 : -1)); wheelSum = 0; wheelAt = now;
    }, { passive: false });
    $('fDel').onclick = deleteFromEditor;
    $('fUp').onclick = () => moveInDay(ctx.date, ctx.id, -1);
    $('fDown').onclick = () => moveInDay(ctx.date, ctx.id, 1);
    for (const id of ['fRep', 'fInt', 'fLast', 'fLm', 'fLd', 'fUntil']) $(id).addEventListener('input', () => { ctx.rrDirty = true; syncRepUI(); });
    $('fAllday').onchange = syncRepUI;
    $('fDate').addEventListener('input', () => {
      const d = $('fDate').value;
      if (d && C.lunarOK && $('fRep').value !== 'L') { const l = C.lunar(d); $('fLm').value = l.m; $('fLd').value = l.d; }
      if (d) { $('fEnd').value = C.addDays(d, Math.max(0, (+$('fDays').value || 1) - 1)); }
      syncRepUI();
    });

    $('btnImport').onclick = () => { if (canEdit()) $('fileIn').click(); };
    $('fileIn').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; pickedFile(f); };
    $('impCat').onchange = () => { $('impNewWrap').hidden = $('impCat').value !== ''; };
    $('impForm').onsubmit = (e) => { e.preventDefault(); runImport(); };
    $('impCancel').onclick = () => $('impDlg').close();
    $('btnExport').onclick = exportICS;
    $('btnHist').onclick = () => { drawHist(); $('histDlg').showModal(); };
    $('histClose').onclick = () => $('histDlg').close();
    $('histDlg').addEventListener('click', (e) => {
      const u = e.target.dataset.undo, b = e.target.dataset.bk;
      if (u != null) undo(HIST[+u]);
      else if (b) { const t = localStorage.getItem(b); if (t) download(`bashy-calendar-backup-${b.slice(8)}.ics`, t); }
    });
    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
      if (e.target.closest('input,textarea,select') || document.querySelector('dialog[open]')) return;
      const last = HIST.find((x) => !x.undone);
      if (last) { e.preventDefault(); undo(last); } else toast('되돌릴 변경이 없습니다.');
    });
    $('btnPrint').onclick = doPrint;
    $('gateBtn').onclick = async () => {
      $('gateBtn').disabled = true;
      const ok = await Auth.popup();
      $('gateBtn').disabled = false;
      if (ok) start(); else $('gateMsg').textContent = '구글 연결이 끝나지 않았습니다. 팝업이 막혔다면 허용한 뒤 다시 눌러 주세요. Bashy 에서 구글로 로그인해 두면 여기서도 자동으로 연결됩니다.';
    };
  }

  async function boot() {
    const [y, m] = C.ymd(C.today());
    S.y = y; S.m = m; hidden = null;
    wire(); S.cats = []; renderAll();
    setSync('busy', '연결하는 중…');
    if (await Auth.ensure()) start(); else showGate();
  }
  boot();
})();
