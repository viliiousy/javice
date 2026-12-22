// api/trip.js — 가족 여행계획서(bashy.app/trip/)의 준비물 체크 상태를 기기끼리 맞춘다.
//
// 로그인 없이 쓰는 한 장짜리 페이지라, 아무 값이나 쓰지 못하게 서버가 아는 항목 id 만 받는다
// (저장되는 것은 항목 id → true/false 뿐이고 크기가 정해져 있다).
//   GET  /api/trip              → { items: { <id>: true|false }, at }
//   POST /api/trip { id, on }   → 한 항목만 바꾼다(다른 기기가 바꾼 항목을 덮어쓰지 않게)
//   POST /api/trip { reset:1 }  → 처음 상태로(저장된 체크를 지운다)
// 저장 위치: RTDB /trip_shared/kyushu2612
const { fbFetch } = require('../lib/fb-admin');

const BASE = '/trip_shared/kyushu2612';
const IDS = new Set(['c-passport', 'c-copy', 'c-yen', 'c-guide', 'c-card', 'c-ins', 'c-share', 'c-vjw', 'c-qr', 'c-addr', 'c-pen',
  'c-bag', 'c-weight', 'c-fold', 'c-day', 'c-batt', 'c-laptop', 'c-charger', 'c-plug', 'c-esim', 'c-coat', 'c-shoes', 'c-under',
  'c-umb', 'c-neck', 'c-razor', 'c-skin', 'c-med', 'c-motion', 'c-daily', 'c-wx', 'c-final', 'c-ride', 'c-full']);

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}
async function current() {
  const r = await fbFetch(`${BASE}.json`);
  if (!r.ok) throw new Error('RTDB ' + r.status);
  const d = (await r.json()) || {};
  const items = {};
  for (const [k, v] of Object.entries(d.items || {})) if (IDS.has(k)) items[k] = !!v;
  return { items, at: Number(d.at || 0) };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') { res.status(200).json(await current()); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    const b = readBody(req);
    const put = (path, method, body) => fbFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (b.reset) {
      const r = await put(`${BASE}.json`, 'PUT', { at: Date.now() });
      if (!r.ok) throw new Error('RTDB ' + r.status);
    } else {
      const id = String(b.id || '');
      if (!IDS.has(id) || typeof b.on !== 'boolean') { res.status(400).json({ error: '모르는 항목' }); return; }
      const r = await put(`${BASE}.json`, 'PATCH', { ['items/' + id]: b.on, at: Date.now() });
      if (!r.ok) throw new Error('RTDB ' + r.status);
    }
    res.status(200).json(await current());
  } catch (e) {
    console.error('[trip]', e);
    res.status(502).json({ error: '저장소에 닿지 못했습니다' });
  }
};
