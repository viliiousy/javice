// js/cal-core.js — 월간 캘린더(/cal) 핵심 로직: 날짜 계산, 음력, 반복 일정 전개, iCal 읽기/쓰기, 글자 크기 자동 맞춤.
// 브라우저에서는 window.Cal, Node 에서는 module.exports 로 쓴다.
(function (root) {
  'use strict';

  // ---------- 날짜 ('YYYY-MM-DD' 문자열 기준) ----------
  const p2 = (n) => String(n).padStart(2, '0');
  const mk = (y, m, d) => `${y}-${p2(m)}-${p2(d)}`;
  const ymd = (s) => [+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)];
  const toT = (s) => { const [y, m, d] = ymd(s); return Date.UTC(y, m - 1, d); };
  const fromT = (t) => { const x = new Date(t); return mk(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()); };
  const addDays = (s, n) => fromT(toT(s) + n * 864e5);
  const diffDays = (a, b) => Math.round((toT(b) - toT(a)) / 864e5);
  const dow = (s) => new Date(toT(s)).getUTCDay();
  const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = () => { const x = new Date(); return mk(x.getFullYear(), x.getMonth() + 1, x.getDate()); };
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

  // ---------- 음력 (한국 음력 = dangi 달력) ----------
  let lunarFmt = null, lunarOK = false;
  const lunarCache = new Map();
  try {
    lunarFmt = new Intl.DateTimeFormat('en-u-ca-dangi', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
  } catch (e) { lunarFmt = null; }
  function lunar(s) {
    let v = lunarCache.get(s);
    if (v) return v;
    if (!lunarFmt) return null;
    const o = { y: 0, m: 0, d: 0, leap: false };
    for (const p of lunarFmt.formatToParts(new Date(toT(s) + 432e5))) {
      if (p.type === 'month') { o.m = parseInt(p.value, 10); o.leap = /\D/.test(p.value); }
      else if (p.type === 'day') o.d = parseInt(p.value, 10);
      else if (p.type === 'relatedYear' || p.type === 'year') o.y = parseInt(p.value, 10);
    }
    lunarCache.set(s, o);
    return o;
  }
  // 2027년 설날은 한국 기준 2월 7일. 이 값이 맞게 나올 때만 음력 기능을 켠다.
  try { const t = lunar('2027-02-07'); lunarOK = !!t && t.m === 1 && t.d === 1 && !t.leap; } catch (e) { lunarOK = false; }

  // 음력 m월 d일(평달)에 해당하는 날인가. 30일이 없는 달은 그믐(29일)로 당긴다.
  function isLunarDay(s, m, d) {
    const l = lunar(s);
    if (!l || l.leap || l.m !== m) return false;
    if (l.d === d) return true;
    return d === 30 && l.d === 29 && lunar(addDays(s, 1)).d === 1;
  }

  // ---------- 공휴일 (기본 법정공휴일만. 대체·임시공휴일은 없음) ----------
  const SOLAR_HOL = { '01-01': '새해 첫날', '03-01': '삼일절', '05-05': '어린이날', '06-06': '현충일', '08-15': '광복절', '10-03': '개천절', '10-09': '한글날', '12-25': '성탄절' };
  function holiday(s) {
    const names = [];
    const f = SOLAR_HOL[s.slice(5)];
    if (f) names.push(f);
    if (lunarOK) {
      const l = lunar(s);
      if (!l.leap) {
        if (l.m === 1 && l.d === 1) names.push('설날');
        else if (l.m === 1 && l.d === 2) names.push('설날 연휴');
        else if (l.m === 4 && l.d === 8) names.push('부처님오신날');
        else if (l.m === 8 && l.d === 15) names.push('추석');
        else if (l.m === 8 && (l.d === 14 || l.d === 16)) names.push('추석 연휴');
      }
      const n = lunar(addDays(s, 1));
      if (!n.leap && n.m === 1 && n.d === 1) names.push('설날 연휴');
    }
    return names.join(' · ');
  }

  // ---------- 반복 일정 전개 ----------
  // rr: {f:'D'|'W'|'M'|'Y'|'L', i, until, count, md:[..], mo:[..], wd:[0-6..], bd:[{n,w}], lm, ld}
  function nthWeekday(y, m, n, w) {
    const days = dim(y, m);
    if (n > 0) {
      const first = dow(mk(y, m, 1));
      const d = 1 + ((w - first + 7) % 7) + (n - 1) * 7;
      return d <= days ? d : 0;
    }
    const last = dow(mk(y, m, days));
    const d = days - ((last - w + 7) % 7) + (n + 1) * 7;
    return d >= 1 ? d : 0;
  }
  function monthDays(rr, y, m, startDay) {
    const days = dim(y, m), out = new Set();
    if (rr.bd && rr.bd.length) {
      for (const b of rr.bd) {
        if (b.n) { const d = nthWeekday(y, m, b.n, b.w); if (d) out.add(d); }
        else for (let d = 1; d <= days; d++) if (dow(mk(y, m, d)) === b.w) out.add(d);
      }
    } else {
      for (const x of (rr.md && rr.md.length ? rr.md : [startDay])) {
        const d = x > 0 ? x : days + 1 + x;
        if (d >= 1 && d <= days) out.add(d);
      }
    }
    return [...out].sort((a, b) => a - b);
  }
  // 규칙상 발생일 중 [from, to] 안에 드는 날짜 목록 (예외 처리 전)
  function ruleDates(ev, from, to) {
    const rr = ev.rr, st = ev.start, out = [];
    if (!rr) return st >= from && st <= to ? [st] : [];
    const end = rr.until && rr.until < to ? rr.until : to;
    if (end < st || end < from) return out;
    const iv = Math.max(1, rr.i || 1), cnt = rr.count || 0;
    let n = 0, stop = false;
    const push = (d) => {
      if (d < st) return;
      if (d > end) { stop = true; return; }
      n++;
      if (cnt && n > cnt) { stop = true; return; }
      if (d >= from) out.push(d);
    };
    const [sy, sm, sd] = ymd(st);
    if (rr.f === 'L') {
      for (let d = from > st ? from : st; d <= end && !stop; d = addDays(d, 1)) if (isLunarDay(d, rr.lm, rr.ld)) out.push(d);
    } else if (rr.f === 'D') {
      let k = cnt ? 0 : Math.max(0, Math.floor(diffDays(st, from) / iv));
      for (; !stop; k++) push(addDays(st, k * iv));
    } else if (rr.f === 'W') {
      const wds = (rr.wd && rr.wd.length ? rr.wd : [dow(st)]).slice().sort((a, b) => a - b);
      const w0 = addDays(st, -dow(st));
      let k = cnt ? 0 : Math.max(0, Math.floor(diffDays(w0, from) / (7 * iv)) - 1);
      for (; !stop; k++) {
        const ws = addDays(w0, k * 7 * iv);
        if (ws > end) break;
        for (const w of wds) { push(addDays(ws, w)); if (stop) break; }
      }
    } else if (rr.f === 'M') {
      const [fy, fm] = ymd(from);
      let k = cnt ? 0 : Math.max(0, Math.floor(((fy - sy) * 12 + (fm - sm)) / iv) - 1);
      for (; !stop; k++) {
        const t = sm - 1 + k * iv, y = sy + Math.floor(t / 12), m = (t % 12) + 1;
        if (mk(y, m, 1) > end) break;
        for (const d of monthDays(rr, y, m, sd)) { push(mk(y, m, d)); if (stop) break; }
      }
    } else if (rr.f === 'Y') {
      const mos = (rr.mo && rr.mo.length ? rr.mo : [sm]).slice().sort((a, b) => a - b);
      const fy = +from.slice(0, 4);
      let k = cnt ? 0 : Math.max(0, Math.floor((fy - sy) / iv) - 1);
      for (; !stop; k++) {
        const y = sy + k * iv;
        if (mk(y, 1, 1) > end) break;
        for (const m of mos) {
          for (const d of monthDays(rr, y, m, sd)) { push(mk(y, m, d)); if (stop) break; }
          if (stop) break;
        }
      }
    }
    return out;
  }
  // 한 일정이 [from, to] 에서 보이는 모든 칸: [{ev, rec, date, title, desc, time}]
  function occurrences(ev, from, to) {
    const out = [], span = Math.max(1, ev.days || 1);
    const ex = ev.ex && ev.ex.length ? new Set(ev.ex) : null, ov = ev.ov || {};
    const add = (rec, o) => {
      const s = (o && o.start) || rec, n = Math.max(1, (o && o.days) || span);
      for (let j = 0; j < n; j++) {
        const date = j ? addDays(s, j) : s;
        if (date < from || date > to) continue;
        out.push({
          ev, rec, date, first: s, span: n,
          title: o && o.title != null ? o.title : ev.title,
          desc: o && o.desc != null ? o.desc : (ev.desc || ''),
          time: o && 'time' in o ? o.time : (ev.time || null),
        });
      }
    };
    for (const rec of ruleDates(ev, addDays(from, 1 - span), to)) {
      if ((ex && ex.has(rec)) || ov[rec]) continue;
      add(rec, null);
    }
    for (const rec in ov) add(rec, ov[rec]);
    return out;
  }
  const byRank = (a, b) => (a.ev.rank < b.ev.rank ? -1 : a.ev.rank > b.ev.rank ? 1 : a.ev.id < b.ev.id ? -1 : a.ev.id > b.ev.id ? 1 : 0);
  // 날짜별 일정 목록. hidden: 꺼 둔 카테고리 id 집합
  function monthMap(events, from, to, hidden) {
    const map = new Map();
    for (const ev of events) {
      if (hidden && hidden.has(ev.cat)) continue;
      for (const o of occurrences(ev, from, to)) {
        let a = map.get(o.date);
        if (!a) map.set(o.date, (a = []));
        a.push(o);
      }
    }
    for (const a of map.values()) a.sort(byRank);
    return map;
  }
  // 달력에 그릴 주 단위 날짜 범위 (일요일 시작)
  function gridRange(y, m) {
    const first = mk(y, m, 1), last = mk(y, m, dim(y, m));
    const from = addDays(first, -dow(first)), to = addDays(last, 6 - dow(last));
    return { from, to, weeks: (diffDays(from, to) + 1) / 7 };
  }

  // ---------- iCal 읽기 ----------
  const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }, WDN = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const unesc = (s) => (s || '').replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
  const esc = (s) => (s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  function parseDT(v) {
    v = (v || '').trim();
    let m = /^(\d{4})(\d\d)(\d\d)$/.exec(v);
    if (m) return { d: `${m[1]}-${m[2]}-${m[3]}`, t: null };
    m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)?(Z?)$/.exec(v);
    if (!m) return null;
    if (m[7]) {
      const x = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
      return { d: mk(x.getFullYear(), x.getMonth() + 1, x.getDate()), t: `${p2(x.getHours())}:${p2(x.getMinutes())}` };
    }
    return { d: `${m[1]}-${m[2]}-${m[3]}`, t: `${m[4]}:${m[5]}` };
  }
  function parseRRule(v) {
    const o = {};
    for (const kv of v.split(';')) { const i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1); }
    const f = { DAILY: 'D', WEEKLY: 'W', MONTHLY: 'M', YEARLY: 'Y' }[o.FREQ];
    if (!f) return null;
    const rr = { f, i: Math.max(1, parseInt(o.INTERVAL || '1', 10) || 1) };
    if (o.UNTIL) { const u = parseDT(o.UNTIL); if (u) rr.until = u.d; }
    if (o.COUNT) rr.count = parseInt(o.COUNT, 10) || 0;
    const nums = (s) => s.split(',').map((x) => parseInt(x, 10)).filter((x) => !isNaN(x) && x !== 0);
    if (o.BYMONTHDAY) rr.md = nums(o.BYMONTHDAY);
    if (o.BYMONTH) rr.mo = nums(o.BYMONTH);
    if (o.BYDAY) {
      const bd = [];
      for (const x of o.BYDAY.split(',')) { const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim().toUpperCase()); if (m) bd.push({ n: m[1] ? parseInt(m[1], 10) : 0, w: WD[m[2]] }); }
      if (f === 'W') rr.wd = bd.map((b) => b.w); else if (bd.length) rr.bd = bd;
    }
    return rr;
  }
  let idSeq = 0;
  const newId = () => 'e' + Date.now().toString(36) + (idSeq++).toString(36) + Math.random().toString(36).slice(2, 7);

  function parseICS(text) {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
    const raw = [];
    let cur = null, alarm = false, calName = '';
    for (const ln of lines) {
      if (ln === 'BEGIN:VEVENT') { cur = { p: {}, ex: [], alarm: null }; alarm = false; continue; }
      if (ln === 'END:VEVENT') { if (cur) raw.push(cur); cur = null; continue; }
      const c = ln.indexOf(':');
      if (c < 0) continue;
      const name = ln.slice(0, c).split(';')[0].toUpperCase(), val = ln.slice(c + 1);
      if (!cur) { if (name === 'X-WR-CALNAME') calName = unesc(val); continue; }
      if (ln === 'BEGIN:VALARM') { alarm = true; continue; }
      if (ln === 'END:VALARM') { alarm = false; continue; }
      if (alarm) { if (name === 'TRIGGER' && !cur.alarm) cur.alarm = val.trim(); continue; }
      if (name === 'EXDATE') { for (const x of val.split(',')) { const d = parseDT(x); if (d) cur.ex.push(d.d); } continue; }
      cur.p[name] = val;
    }
    const build = (r) => {
      const s = parseDT(r.p.DTSTART);
      if (!s) return null;
      const e = parseDT(r.p.DTEND);
      const o = { title: unesc(r.p.SUMMARY).replace(/\s+$/, ''), desc: unesc(r.p.DESCRIPTION), start: s.d, time: s.t, days: 1, dur: 60 };
      if (e) {
        if (!s.t) o.days = Math.max(1, diffDays(s.d, e.d));
        else if (e.t) {
          o.dur = Math.max(0, diffDays(s.d, e.d) * 1440 + (+e.t.slice(0, 2) * 60 + +e.t.slice(3)) - (+s.t.slice(0, 2) * 60 + +s.t.slice(3)));
          o.days = diffDays(s.d, e.d) + 1;
        }
      }
      return o;
    };
    const masters = new Map(), overrides = [], out = [], done = [], cats = new Map();
    for (const r of raw) {
      const b = build(r);
      if (!b) continue;
      const uid = r.p.UID || newId();
      if (r.p['RECURRENCE-ID']) { overrides.push({ uid, rec: parseDT(r.p['RECURRENCE-ID']), b, r }); continue; }
      const um = /^(\d{8}T\d{6}Z)/.exec(uid);
      const ev = {
        id: newId(), uid, cat: null, title: b.title, desc: b.desc, start: b.start, days: b.days, time: b.time, dur: b.dur,
        rr: r.p.RRULE ? parseRRule(r.p.RRULE) : null, ex: [...new Set(r.ex)], ov: {},
        rank: r.p['X-CAL-RANK'] || (um ? um[1] : (r.p.CREATED || r.p.DTSTAMP || '99999999T999999Z').trim()),
        alarm: r.alarm || '',
      };
      const lm = /^(\d+)-(\d+)$/.exec(r.p['X-CAL-LUNAR'] || '');
      if (lm) ev.rr = Object.assign({ f: 'L', i: 1, lm: +lm[1], ld: +lm[2] }, ev.rr && ev.rr.until ? { until: ev.rr.until } : {});
      if (r.p['X-CAL-CAT']) { ev.catName = unesc(r.p['X-CAL-CAT']); if (!cats.has(ev.catName)) cats.set(ev.catName, r.p['X-CAL-COLOR'] || ''); }
      if (r.p['X-CAL-DONE']) for (const d of r.p['X-CAL-DONE'].split(',')) { const x = parseDT(d); if (x) done.push([ev, x.d]); }
      masters.set(uid, ev);
      out.push(ev);
    }
    for (const o of overrides) {
      const m = masters.get(o.uid);
      if (!m || !o.rec) {
        out.push({ id: newId(), uid: o.uid + '-' + (o.rec ? o.rec.d : 'x'), cat: null, title: o.b.title, desc: o.b.desc, start: o.b.start, days: o.b.days, time: o.b.time, dur: o.b.dur, rr: null, ex: [], ov: {}, rank: (o.r.p.CREATED || '99999999T999999Z').trim(), alarm: o.r.alarm || '' });
        continue;
      }
      const v = {};
      if (o.b.title !== m.title) v.title = o.b.title;
      if (o.b.desc !== (m.desc || '')) v.desc = o.b.desc;
      if (o.b.start !== o.rec.d) v.start = o.b.start;
      if (o.b.time !== m.time) v.time = o.b.time;
      m.ov[o.rec.d] = v;
    }
    return { events: out, done: done.map(([ev, d]) => ev.id + '_' + d), cats: [...cats].map(([name, color]) => ({ name, color })), calName };
  }

  // ---------- iCal 쓰기 ----------
  function fold(line) {
    const out = [];
    let cur = '', bytes = 0;
    for (const ch of line) {
      const b = ch.codePointAt(0) < 0x80 ? 1 : ch.codePointAt(0) < 0x800 ? 2 : ch.codePointAt(0) < 0x10000 ? 3 : 4;
      if (bytes + b > 73) { out.push(cur); cur = ' '; bytes = 1; }
      cur += ch; bytes += b;
    }
    out.push(cur);
    return out.join('\r\n');
  }
  const dnum = (s) => s.replace(/-/g, '');
  function rruleText(rr) {
    const a = ['FREQ=' + { D: 'DAILY', W: 'WEEKLY', M: 'MONTHLY', Y: 'YEARLY' }[rr.f]];
    if (rr.until) a.push('UNTIL=' + dnum(rr.until));
    if (rr.count) a.push('COUNT=' + rr.count);
    if ((rr.i || 1) > 1 || rr.f === 'M') a.push('INTERVAL=' + (rr.i || 1));
    if (rr.mo && rr.mo.length) a.push('BYMONTH=' + rr.mo.join(','));
    if (rr.md && rr.md.length) a.push('BYMONTHDAY=' + rr.md.join(','));
    if (rr.f === 'W' && rr.wd && rr.wd.length) a.push('BYDAY=' + rr.wd.map((w) => WDN[w]).join(','));
    if (rr.bd && rr.bd.length) a.push('BYDAY=' + rr.bd.map((b) => (b.n || '') + WDN[b.w]).join(','));
    return a.join(';');
  }
  function toICS(events, cats, doneKeys, tz) {
    const L = ['BEGIN:VCALENDAR', 'PRODID:-//Claude//Calendar//KO', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    const catOf = new Map(cats.map((c) => [c.id, c]));
    const doneBy = new Map();
    for (const k of doneKeys) { const i = k.lastIndexOf('_'); const id = k.slice(0, i); if (!doneBy.has(id)) doneBy.set(id, []); doneBy.get(id).push(k.slice(i + 1)); }
    const now = stamp();
    const times = (start, time, days, dur) => {
      if (!time) return ['DTSTART;VALUE=DATE:' + dnum(start), 'DTEND;VALUE=DATE:' + dnum(addDays(start, Math.max(1, days || 1)))];
      const s = new Date(toT(start) + (+time.slice(0, 2) * 60 + +time.slice(3)) * 6e4), e = new Date(s.getTime() + (dur || 60) * 6e4);
      const f = (x) => `${x.getUTCFullYear()}${p2(x.getUTCMonth() + 1)}${p2(x.getUTCDate())}T${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}00`;
      return [`DTSTART;TZID=${tz}:${f(s)}`, `DTEND;TZID=${tz}:${f(e)}`];
    };
    const alarmOf = (ev) => (ev.alarm ? ['BEGIN:VALARM', 'TRIGGER:' + ev.alarm, 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(ev.title.split('\n')[0]), 'END:VALARM'] : []);
    for (const ev of events) {
      const c = catOf.get(ev.cat);
      L.push('BEGIN:VEVENT', 'UID:' + ev.uid, 'DTSTAMP:' + now, 'SUMMARY:' + esc(ev.title), ...times(ev.start, ev.time, ev.days, ev.dur));
      if (ev.desc) L.push('DESCRIPTION:' + esc(ev.desc));
      if (ev.rr && ev.rr.f === 'L') {
        // 음력 반복은 표준 규칙이 없어서 앞으로 40년 치 날짜를 RDATE 로 풀어 쓴다.
        const ds = ruleDates(ev, addDays(ev.start, 1), ev.rr.until || mk(+ev.start.slice(0, 4) + 40, 12, 31));
        for (let i = 0; i < ds.length; i += 8) L.push('RDATE;VALUE=DATE:' + ds.slice(i, i + 8).map(dnum).join(','));
        L.push(`X-CAL-LUNAR:${ev.rr.lm}-${ev.rr.ld}`);
      } else if (ev.rr) L.push('RRULE:' + rruleText(ev.rr));
      const ex = (ev.ex || []).filter((d) => !(ev.ov && ev.ov[d]));
      if (ex.length) L.push((ev.time ? `EXDATE;TZID=${tz}:` : 'EXDATE;VALUE=DATE:') + ex.map((d) => dnum(d) + (ev.time ? 'T' + ev.time.replace(':', '') + '00' : '')).join(','));
      if (c) L.push('X-CAL-CAT:' + esc(c.name), 'X-CAL-COLOR:' + c.color, 'CATEGORIES:' + esc(c.name));
      L.push('X-CAL-RANK:' + ev.rank);
      const dn = doneBy.get(ev.id);
      if (dn && dn.length) L.push('X-CAL-DONE:' + dn.sort().map(dnum).join(','));
      L.push(...alarmOf(ev), 'END:VEVENT');
      for (const rec in ev.ov || {}) {
        const o = ev.ov[rec], time = 'time' in o ? o.time : ev.time;
        L.push('BEGIN:VEVENT', 'UID:' + ev.uid, 'DTSTAMP:' + now,
          (ev.time ? `RECURRENCE-ID;TZID=${tz}:${dnum(rec)}T${ev.time.replace(':', '')}00` : 'RECURRENCE-ID;VALUE=DATE:' + dnum(rec)),
          'SUMMARY:' + esc(o.title != null ? o.title : ev.title), ...times(o.start || rec, time, o.days || ev.days, ev.dur));
        const desc = o.desc != null ? o.desc : ev.desc;
        if (desc) L.push('DESCRIPTION:' + esc(desc));
        L.push(...alarmOf(ev), 'END:VEVENT');
      }
    }
    L.push('END:VCALENDAR');
    return L.map(fold).join('\r\n') + '\r\n';
  }

  // ---------- 글자 크기 자동 맞춤 ----------
  // 칸 너비보다 긴 줄은 그 줄만 줄인다. vertical 을 주면(인쇄) 칸 높이를 넘을 때 그 칸 전체도 줄인다.
  function fitGrid(root, minPx, vertical) {
    var cells = root.querySelectorAll('.cell');
    for (var c = 0; c < cells.length; c++) {
      var list = cells[c].querySelector('.evs');
      if (!list) continue;
      var rows = list.querySelectorAll('.ev');
      if (!rows.length) continue;
      var i, t, sizes = [];
      for (i = 0; i < rows.length; i++) { rows[i].style.fontSize = ''; rows[i].classList.remove('wrap'); }
      var base = parseFloat(getComputedStyle(rows[0]).fontSize), wrapSize = Math.max(minPx, base * 0.8);
      for (i = 0; i < rows.length; i++) {
        t = rows[i].querySelector('.et');
        sizes[i] = base;
        if (t && t.scrollWidth > t.clientWidth + 0.5) {
          sizes[i] = base * t.clientWidth / t.scrollWidth * 0.97;
          // 너무 작아질 만큼 긴 줄은 조금만 줄이고 여러 줄로 접는다
          if (sizes[i] < minPx) { sizes[i] = wrapSize; rows[i].classList.add('wrap'); }
        }
      }
      for (i = 0; i < rows.length; i++) if (sizes[i] < base) rows[i].style.fontSize = sizes[i].toFixed(2) + 'px';
      for (i = 0; i < rows.length; i++) { // 체크박스도 같이 줄어 자리가 달라지므로 한 번 더 확인
        t = rows[i].querySelector('.et');
        if (t && !rows[i].classList.contains('wrap') && t.scrollWidth > t.clientWidth + 0.5) {
          sizes[i] = Math.max(minPx, sizes[i] * t.clientWidth / t.scrollWidth * 0.97);
          rows[i].style.fontSize = sizes[i].toFixed(2) + 'px';
        }
      }
      // 칸 높이를 넘칠 때 칸 전체를 줄이는 것은 인쇄에서만 한다(화면에서는 그 칸만 스크롤).
      for (var n = 0; vertical && n < 5; n++) {
        if (list.scrollHeight <= list.clientHeight + 0.5) break;
        var k = list.clientHeight / list.scrollHeight * 0.98, any = false;
        for (i = 0; i < rows.length; i++) {
          var ns = Math.max(minPx, sizes[i] * k);
          if (ns < sizes[i] - 0.01) any = true;
          sizes[i] = ns;
          rows[i].style.fontSize = ns.toFixed(2) + 'px';
        }
        if (!any) break;
      }
    }
  }

  const Cal = { p2, mk, ymd, addDays, diffDays, dow, dim, today, stamp, lunar, isLunarDay, holiday, ruleDates, occurrences, monthMap, gridRange, parseICS, toICS, fitGrid, newId, byRank, parseDT, parseRRule, rruleText, get lunarOK() { return lunarOK; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = Cal; else root.Cal = Cal;
})(typeof window !== 'undefined' ? window : globalThis);
