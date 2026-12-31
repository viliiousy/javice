// api/tripdocs.js — 여행계획서(bashy.app/trip/)의 '잠금 서류'(각자 여권 사진·입국 QR코드).
//
// 저장소가 공개라 이 사진들은 절대 저장소·정적 파일에 두지 않는다. 데이터베이스(서버만 읽을 수 있음)에 두고,
// 비밀번호(PIN)를 맞힌 기기에만 일주일짜리 토큰을 주어 그 토큰으로만 내려준다.
//   POST { op:'status' }                 → { pinSet }
//   POST { op:'pinset', pin }            → PIN 이 아직 없을 때만 정한다(숫자 4~8자리). PIN 은 scrypt 해시로만 저장
//   POST { op:'unlock', pin }            → { token, exp }   (연속 5번 틀리면 15분 잠금 — 4자리 대입 방지)
//   POST { op:'get', token, who }        → { qr, pp }       (data: URI)
//   POST { op:'put', token, who, kind, data } → 사진 올리기(kind: qr|pp)
// 저장 위치: RTDB /trip_locked/kyushu2612  (auth · tokens · docs)
const crypto = require('crypto');
const { fbFetch } = require('../lib/fb-admin');

const BASE = '/trip_locked/kyushu2612';
const WHO = new Set(['soo', 'sis', 'dad', 'mom']), KIND = new Set(['qr', 'pp']);
const WEEK = 7 * 24 * 3600e3, MAX_FAIL = 5, LOCK_MS = 15 * 60e3, MAX_IMG = 900e3;

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}
async function get(path) { const r = await fbFetch(`${BASE}${path}.json`); if (!r.ok) throw new Error('RTDB ' + r.status); return r.json(); }
async function put(path, method, body) {
  const r = await fbFetch(`${BASE}${path}.json`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('RTDB ' + r.status);
}
const okPin = p => typeof p === 'string' && /^\d{4,8}$/.test(p);
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
async function tokenOk(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return false;
  const exp = await get(`/tokens/${sha(token)}`);
  return Number(exp) > Date.now();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  try {
    const b = readBody(req), now = Date.now();
    if (b.op === 'status') { res.status(200).json({ pinSet: !!(await get('/auth/hash')) }); return; }

    if (b.op === 'pinset') {
      if (!okPin(b.pin)) { res.status(400).json({ error: '숫자 4~8자리로 정해 주세요' }); return; }
      if (await get('/auth/hash')) { res.status(409).json({ error: '비밀번호가 이미 정해져 있습니다' }); return; }
      const salt = crypto.randomBytes(16).toString('hex');
      await put('/auth', 'PUT', { salt, hash: hashPin(b.pin, salt), fails: 0, until: 0 });
      res.status(200).json({ ok: true }); return;
    }

    if (b.op === 'unlock') {
      const a = (await get('/auth')) || {};
      if (!a.hash) { res.status(409).json({ error: '아직 비밀번호가 정해지지 않았습니다' }); return; }
      if (Number(a.until) > now) { res.status(429).json({ error: `여러 번 틀려 잠시 잠겼습니다. ${Math.ceil((a.until - now) / 60e3)}분 뒤에 다시 해 주세요` }); return; }
      const good = okPin(b.pin) && crypto.timingSafeEqual(Buffer.from(hashPin(b.pin, a.salt)), Buffer.from(a.hash));
      if (!good) {
        const fails = Number(a.fails || 0) + 1;
        await put('/auth', 'PATCH', fails >= MAX_FAIL ? { fails: 0, until: now + LOCK_MS } : { fails });
        res.status(403).json({ error: '비밀번호가 맞지 않습니다' }); return;
      }
      const token = crypto.randomBytes(24).toString('hex'), exp = now + WEEK;
      const old = (await get('/tokens')) || {}, patch = { [sha(token)]: exp };
      for (const [k, v] of Object.entries(old)) if (!(Number(v) > now)) patch[k] = null;   // 기한 지난 토큰은 치운다
      await put('/tokens', 'PATCH', patch);
      await put('/auth', 'PATCH', { fails: 0, until: 0 });
      res.status(200).json({ token, exp }); return;
    }

    if (b.op === 'get' || b.op === 'put') {
      if (!(await tokenOk(b.token))) { res.status(401).json({ error: '비밀번호를 다시 입력해 주세요' }); return; }
      if (!WHO.has(b.who)) { res.status(400).json({ error: '모르는 사람' }); return; }
      if (b.op === 'get') { const d = (await get(`/docs/${b.who}`)) || {}; res.status(200).json({ qr: d.qr || null, pp: d.pp || null }); return; }
      if (!KIND.has(b.kind) || typeof b.data !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.data) || b.data.length > MAX_IMG) {
        res.status(400).json({ error: '사진 형식이나 크기를 확인해 주세요' }); return;
      }
      await put(`/docs/${b.who}/${b.kind}`, 'PUT', b.data);
      res.status(200).json({ ok: true }); return;
    }
    if (b.op === 'purge') {   // 여행이 끝나 모든 저장 데이터를 지운다(잠금 서류·비밀번호·토큰·준비물 목록)
      if (!(await tokenOk(b.token))) { res.status(401).json({ error: '비밀번호를 다시 입력해 주세요' }); return; }
      for (const path of ['/trip_shared/kyushu2612', BASE]) {
        const r = await fbFetch(`${path}.json`, { method: 'DELETE' });
        if (!r.ok) throw new Error('RTDB ' + r.status);
      }
      res.status(200).json({ ok: true }); return;
    }
    res.status(400).json({ error: '모르는 요청' });
  } catch (e) {
    console.error('[tripdocs]', e);
    res.status(502).json({ error: '저장소에 닿지 못했습니다' });
  }
};
