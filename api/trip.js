// api/trip.js — 가족 여행계획서(bashy.app/trip/)의 준비물 목록을 기기끼리 맞춘다.
//
// 로그인 없이 쓰는 한 장짜리 페이지다. 항목을 더하고 고치고 지울 수 있게 하되,
// 아무 값이나 쌓이지 않도록 모양과 크기를 서버가 정한다(항목 250개, 글자 수 제한).
//   GET  /api/trip                         → { list: { <id>: { w, g, t, n, on, o } } | null, at }   (w = 누구 것: all·soo·sis·dad·mom)
//   POST { op:'seed', items:[…] }          → 목록이 아직 없을 때만 처음 목록을 넣는다
//   POST { op:'set',  id, on }             → 체크만 바꾼다
//   POST { op:'put',  item:{ id,g,t,n,o } } → 항목 추가·수정(체크 상태는 그대로)
//   POST { op:'del',  id }                 → 항목 삭제
// 저장 위치: RTDB /trip_shared/kyushu2612/list
const { fbFetch } = require('../lib/fb-admin');

const BASE = '/trip_shared/kyushu2612';
const MAX = 250;
const WHO = new Set(['all', 'soo', 'sis', 'dad', 'mom']);   // 공통 · 각자
const okId = s => typeof s === 'string' && /^[a-z0-9-]{1,24}$/.test(s);
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
function clean(it) {
  if (!it || !okId(it.id)) return null;
  const t = str(it.t, 80); if (!t) return null;
  return { w: WHO.has(it.w) ? it.w : 'all', g: str(it.g, 20) || '기타', t, n: str(it.n, 120), on: !!it.on, o: Number.isFinite(+it.o) ? Math.max(0, Math.min(1e6, Math.round(+it.o))) : 0 };
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}
const send = (path, method, body) => fbFetch(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function must(p) { const r = await p; if (!r.ok) throw new Error('RTDB ' + r.status); return r; }
async function current() {
  const d = (await (await must(fbFetch(`${BASE}.json`))).json()) || {};
  let list = null;
  if (d.list && typeof d.list === 'object') {
    list = {};
    for (const [k, v] of Object.entries(d.list)) { const c = clean({ ...v, id: k }); if (c) list[k] = c; }
  }
  return { list, at: Number(d.at || 0) };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') { res.status(200).json(await current()); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    const b = readBody(req), cur = await current(), now = Date.now();
    if (b.op === 'seed') {
      if (!cur.list) {
        const list = {};
        for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, MAX)) { const c = clean(it); if (c) list[it.id] = c; }
        if (Object.keys(list).length) await must(send(`${BASE}.json`, 'PUT', { list, at: now }));
      }
    } else if (b.op === 'set') {
      if (!okId(b.id) || typeof b.on !== 'boolean' || !cur.list || !cur.list[b.id]) { res.status(400).json({ error: '모르는 항목' }); return; }
      await must(send(`${BASE}.json`, 'PATCH', { [`list/${b.id}/on`]: b.on, at: now }));
    } else if (b.op === 'put') {
      const c = clean(b.item);
      if (!c) { res.status(400).json({ error: '항목 내용을 확인해 주세요' }); return; }
      const old = cur.list && cur.list[b.item.id];
      if (!old && cur.list && Object.keys(cur.list).length >= MAX) { res.status(400).json({ error: '항목이 너무 많습니다' }); return; }
      c.on = old ? old.on : false;
      await must(send(`${BASE}.json`, 'PATCH', { [`list/${b.item.id}`]: c, at: now }));
    } else if (b.op === 'del') {
      if (!okId(b.id)) { res.status(400).json({ error: '모르는 항목' }); return; }
      await must(send(`${BASE}.json`, 'PATCH', { [`list/${b.id}`]: null, at: now }));
    } else { res.status(400).json({ error: '모르는 요청' }); return; }
    res.status(200).json(await current());
  } catch (e) {
    console.error('[trip]', e);
    res.status(502).json({ error: '저장소에 닿지 못했습니다' });
  }
};
