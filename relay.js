/* 首尔之夜 1979 —— 公网中转服务器（零依赖，Node >= 12）
 * 部署在一台有公网 IP 的机器上:  node relay.js [端口]   默认 17788
 *
 * 原理：两台电脑都在 NAT 后面谁也敲不到谁，于是一台公网机器当传话人：
 *   - 主机（游戏服务器）启动后主动 POST /register 注册房间，然后一直 POST /fetch 长轮询取请求；
 *   - 玩家浏览器请求 /x/<房间码>/<路径>，中转把请求排进房间队列，主机取走后在本地执行，
 *     再 POST /respond 把结果送回来，中转还给玩家。全程主机只出不进，不需要任何端口映射。
 *
 * 接口：
 *   POST /register          {code?, token}                      -> {code}
 *   POST /fetch             {code, token, wait}                 -> {req|null}（长轮询）
 *   POST /respond           {code, token, id, status, contentType, bodyB64} -> {ok}
 *   ANY  /x/<房间码>/<路径>  玩家的任意请求，原样转给主机执行
 *   GET  /ping              -> {ok, rooms}
 */
'use strict';
const http = require('http');
const PORT = parseInt(process.argv.filter(function (a) { return /^\d+$/.test(a); })[0], 10) || 17788;
const HOST_WAIT_MAX = 15000;    // 主机取请求的最长等待
const GUEST_WAIT_MAX = 25000;   // 玩家等主机结果的最长时间
const ROOM_IDLE_MS = 30 * 60 * 1000;  // 主机超过这么久没来取请求，房间回收
const MAX_GUEST_BODY = 1024 * 1024;   // 玩家请求体上限 1MB
const MAX_RESPOND_BODY = 2 * 1024 * 1024; // 主机回传 JSON（含 base64）上限 2MB
const MAX_ROOMS = 1000;
const MAX_QUEUE = 100;
const MAX_INFLIGHT = 100;
const MAX_WAITERS = 16;
const MAX_URL_LEN = 4096;
const utf8FatalDecoder = new (typeof TextDecoder === 'function' ? TextDecoder : require('util').TextDecoder)('utf-8', { fatal: true });

const rooms = new Map(); // code -> { token, queue: [], waiters: [], inflight: Map(id -> {res,method,done,timer}), lastFetch }
let seq = 0;

function genCode() {
  for (let i = 0; i < 100; i++) {
    const c = String(Math.floor(100000 + Math.random() * 900000));
    if (!rooms.has(c)) return c;
  }
  return null;
}
function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}
function readBody(req, cap) {
  return new Promise(function (resolve, reject) {
    const contentLen = Number(req.headers['content-length']);
    if (Number.isFinite(contentLen) && contentLen > cap) {
      req.pause();
      return reject(httpError(413, '请求体过大'));
    }
    const chunks = [];
    let n = 0;
    let settled = false;
    function fail(err) {
      if (settled) return;
      settled = true;
      reject(err);
    }
    req.on('data', function (d) {
      if (settled) return;
      n += d.length;
      if (n > cap) {
        req.pause();
        fail(httpError(413, '请求体过大'));
        return;
      }
      chunks.push(d);
    });
    req.on('end', function () {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', function () { fail(httpError(499, '客户端已断开')); });
    req.on('error', function (err) { fail(err); });
  });
}
async function readJson(req, cap) {
  const raw = await readBody(req, cap);
  let text;
  try { text = utf8FatalDecoder.decode(raw); }
  catch (e) { throw httpError(400, '请求体不是合法的 UTF-8 编码'); }
  let parsed;
  try { parsed = JSON.parse(text.trim() || '{}'); }
  catch (e) { throw httpError(400, '请求体不是 JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw httpError(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}
function json(res, code, obj, extraHeaders, headOnly) {
  if (res.writableEnded || res.destroyed) return;
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const h = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  }, extraHeaders || {});
  if (code === 413 && !h.Connection) h.Connection = 'close';
  res.writeHead(code, h);
  res.end(headOnly ? undefined : buf);
}
function evictRoom(code, room) {
  rooms.delete(code);
  room.queue.length = 0;
  room.inflight.forEach(function (entry) {
    if (entry.done) return;
    entry.done = true;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    try {
      if (!entry.res.writableEnded && !entry.res.destroyed) {
        entry.res.writeHead(504, { 'Content-Type': 'text/html; charset=utf-8' });
        entry.res.end(entry.method === 'HEAD' ? undefined : '主机已下线');
      }
    } catch (e) { }
  });
  room.inflight.clear();
  room.waiters.forEach(function (w) {
    if (w.done) return;
    w.done = true;
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    try { json(w.res, 200, { req: null }); } catch (e) { }
  });
  room.waiters.length = 0;
}
function sweepExpiredRooms(now) {
  rooms.forEach(function (room, code) {
    if (now - room.lastFetch <= ROOM_IDLE_MS) return;
    evictRoom(code, room);
    console.log('[' + new Date().toLocaleString() + '] 房间过期清理 ' + code);
  });
}
function getRoom(code) {
  return (typeof code === 'string' && /^\d{6}$/.test(code)) ? rooms.get(code) || null : null;
}
function cleanupWaiter(room, w) {
  if (w.done) return;
  w.done = true;
  if (w.timer) { clearTimeout(w.timer); w.timer = null; }
  const i = room.waiters.indexOf(w);
  if (i >= 0) room.waiters.splice(i, 1);
}
function shiftActiveRequest(room) {
  while (room.queue.length) {
    const item = room.queue.shift();
    const entry = room.inflight.get(item.id);
    if (entry && !entry.done) return item;
  }
  return null;
}
function dispatchWaiters(room) {
  while (room.waiters.length && room.queue.length) {
    const w = room.waiters.shift();
    if (!w || w.done) continue;
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.res.writableEnded || w.res.destroyed) { w.done = true; continue; }
    const item = shiftActiveRequest(room);
    if (!item) {
      // 队列里的请求全已取消，把 waiter 放回等待（重新设个保底超时或直接返回 null）
      w.done = true;
      try { json(w.res, 200, { req: null }); } catch (e) { }
      continue;
    }
    w.done = true;
    try {
      json(w.res, 200, { req: item });
    } catch (e) {
      // 写入失败不丢请求，若玩家仍在等待则放回队首
      const entry = room.inflight.get(item.id);
      if (entry && !entry.done) room.queue.unshift(item);
    }
  }
}

async function route(req, res) {
  let u;
  try { u = new URL(req.url, 'http://x'); }
  catch (_) { throw httpError(400, '无效的请求地址'); }
  const p = u.pathname;
  const isHead = req.method === 'HEAD';

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }

  if (p === '/ping') {
    if (req.method !== 'GET' && !isHead) return json(res, 405, { error: '该接口仅支持 GET 请求' }, { Allow: 'GET, HEAD, OPTIONS' });
    return json(res, 200, { ok: true, rooms: rooms.size }, null, isHead);
  }
  if (p === '/' || p === '/index.html') {
    if (req.method !== 'GET' && !isHead) return json(res, 405, { error: '该接口仅支持 GET 请求' }, { Allow: 'GET, HEAD, OPTIONS' });
    const html = Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>首尔之夜 · 联机中转</title>'
      + '<p style="font-family:sans-serif">这里是「首尔之夜 1979」的联机中转服务器，本身没有游戏页面。<br>'
      + '在游戏界面的「联机配对」里输入 6 位房间码即可加入主机的对局。</p>', 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
    res.end(isHead ? undefined : html);
    return;
  }

  // ---- 主机：注册 / 取请求 / 回结果 ----
  if (p === '/register') {
    if (req.method !== 'POST') return json(res, 405, { error: '该接口仅支持 POST 请求' }, { Allow: 'POST, OPTIONS' }, isHead);
    const b = await readJson(req, 4096);
    const token = typeof b.token === 'string' ? b.token : '';
    if (token.length < 16 || token.length > 128) return json(res, 400, { error: 'token 缺失或长度非法' });
    const want = b.code == null ? '' : String(b.code);
    if (want && !/^\d{6}$/.test(want)) return json(res, 400, { error: '房间码必须是 6 位数字' });
    const now = Date.now();
    if (want && rooms.has(want)) {
      const existing = rooms.get(want);
      if (now - existing.lastFetch > ROOM_IDLE_MS) {
        evictRoom(want, existing);
      } else if (existing.token === token) {
        existing.lastFetch = now;
        return json(res, 200, { code: want });
      } else {
        return json(res, 409, { error: '房间码已被占用' });
      }
    }
    if (rooms.size >= MAX_ROOMS) sweepExpiredRooms(now);
    if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: '中转服务器房间已满，请稍后再试' });
    const code = want || genCode();
    if (!code) return json(res, 503, { error: '无法分配房间码，请稍后再试' });
    rooms.set(code, { token: token, queue: [], waiters: [], inflight: new Map(), lastFetch: now });
    console.log('[' + new Date().toLocaleString() + '] 房间注册 ' + code + '（当前 ' + rooms.size + ' 个）');
    return json(res, 200, { code: code });
  }
  if (p === '/fetch') {
    if (req.method !== 'POST') return json(res, 405, { error: '该接口仅支持 POST 请求' }, { Allow: 'POST, OPTIONS' }, isHead);
    const b = await readJson(req, 4096);
    const room = getRoom(b.code);
    if (!room || typeof b.token !== 'string' || room.token !== b.token) return json(res, 403, { error: '房间不存在或令牌不对' });
    room.lastFetch = Date.now();
    const pendingReq = shiftActiveRequest(room);
    if (pendingReq) return json(res, 200, { req: pendingReq });
    while (room.waiters.length >= MAX_WAITERS) {
      const oldest = room.waiters.shift();
      if (oldest && !oldest.done) {
        oldest.done = true;
        if (oldest.timer) { clearTimeout(oldest.timer); oldest.timer = null; }
        try { json(oldest.res, 200, { req: null }); } catch (e) { }
      }
    }
    const ms = Math.max(1000, Math.min(Number(b.wait) || 10000, HOST_WAIT_MAX));
    const w = { res: res, done: false, timer: null };
    room.waiters.push(w);
    w.timer = setTimeout(function () {
      if (w.done) return;
      cleanupWaiter(room, w);
      try { json(res, 200, { req: null }); } catch (e) { }
    }, ms);
    const onDisconnect = function () { cleanupWaiter(room, w); };
    res.on('error', onDisconnect);
    res.on('close', onDisconnect);
    req.on('close', function () { if (!req.complete) onDisconnect(); });
    return;
  }
  if (p === '/respond') {
    if (req.method !== 'POST') return json(res, 405, { error: '该接口仅支持 POST 请求' }, { Allow: 'POST, OPTIONS' }, isHead);
    const b = await readJson(req, MAX_RESPOND_BODY);
    const room = getRoom(b.code);
    if (!room || typeof b.token !== 'string' || room.token !== b.token) return json(res, 403, { error: '房间不存在或令牌不对' });
    room.lastFetch = Date.now();
    const id = b.id == null ? '' : String(b.id);
    const entry = room.inflight.get(id);
    room.inflight.delete(id);
    if (entry && !entry.done) {
      entry.done = true;
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      const rawStatus = Number(b.status);
      const status = (Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599) ? rawStatus : 200;
      const contentType = (typeof b.contentType === 'string' ? b.contentType.replace(/[\r\n\0]/g, '') : '') || 'application/json; charset=utf-8';
      const bodyBuf = typeof b.bodyB64 === 'string' ? Buffer.from(b.bodyB64, 'base64') : Buffer.alloc(0);
      try {
        if (!entry.res.writableEnded && !entry.res.destroyed) {
          const headers = { 'Content-Type': contentType, 'Content-Length': bodyBuf.length, 'Cache-Control': 'no-store' };
          if (entry.method === 'HEAD') {
            entry.res.writeHead(status, headers);
            entry.res.end();
          } else {
            entry.res.writeHead(status, headers);
            entry.res.end(bodyBuf);
          }
        }
      } catch (e) { }
    }
    return json(res, 200, { ok: true });
  }

  // ---- 玩家：/x/<房间码> 自动补斜杠，/x/<房间码>/<路径> 原样转给主机 ----
  const shortMatch = p.match(/^\/x\/(\d{6})$/);
  if (shortMatch) {
    if (req.method !== 'GET' && !isHead) return json(res, 405, { error: '该地址仅支持 GET/HEAD 请求' }, { Allow: 'GET, HEAD, OPTIONS' });
    res.writeHead(302, { Location: '/x/' + shortMatch[1] + '/' + u.search });
    res.end();
    return;
  }
  const m = p.match(/^\/x\/(\d{6})(\/.*)$/);
  if (m) {
    if (req.method !== 'GET' && req.method !== 'POST' && !isHead) {
      return json(res, 405, { error: '仅支持 GET/POST/HEAD 请求' }, { Allow: 'GET, POST, HEAD, OPTIONS' });
    }
    const forwardPath = m[2];
    const fullForward = forwardPath + u.search;
    if (fullForward.length > MAX_URL_LEN) return json(res, 414, { error: '请求地址过长' }, null, isHead);
    if (forwardPath.startsWith('//') || /[\r\n\0\\]/.test(forwardPath) || /[\r\n\0]/.test(u.search)) {
      return json(res, 400, { error: '非法转发路径' }, null, isHead);
    }
    let decodedForward;
    try { decodedForward = decodeURIComponent(forwardPath); }
    catch (_) { return json(res, 400, { error: '转发路径编码无效' }, null, isHead); }
    if (/[\0\\]/.test(decodedForward) || /(^|\/)\.\.(\/|$)/.test(decodedForward)) {
      return json(res, 400, { error: '禁止路径穿越' }, null, isHead);
    }
    const sendMissingRoom = function () {
      const html = Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>房间不存在</title>'
        + '<p style="font-family:sans-serif">房间「' + m[1] + '」不存在，或主机已下线。<br>请让主机打开「首尔之夜 1979」之后再试。</p>', 'utf8');
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
      res.end(isHead ? undefined : html);
    };
    const room = rooms.get(m[1]);
    if (!room) {
      sendMissingRoom();
      return;
    }
    if (room.queue.length >= MAX_QUEUE || room.inflight.size >= MAX_INFLIGHT) {
      return json(res, 503, { error: '中转排队已满，请稍后再试' }, null, isHead);
    }
    const body = await readBody(req, MAX_GUEST_BODY);
    if (res.writableEnded || res.destroyed) return;
    if (rooms.get(m[1]) !== room) {
      sendMissingRoom();
      return;
    }
    if (room.queue.length >= MAX_QUEUE || room.inflight.size >= MAX_INFLIGHT) {
      return json(res, 503, { error: '中转排队已满，请稍后再试' }, null, isHead);
    }
    const id = String(++seq);
    const entry = { res: res, method: req.method, done: false, timer: null };
    room.inflight.set(id, entry);
    entry.timer = setTimeout(function () {
      if (entry.done) return;
      entry.done = true;
      entry.timer = null;
      room.inflight.delete(id);
      const qi = room.queue.findIndex(function (it) { return it.id === id; });
      if (qi >= 0) room.queue.splice(qi, 1);
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(504, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(isHead ? undefined : '<!doctype html><meta charset="utf-8"><title>主机没有响应</title><p style="font-family:sans-serif">等了很久主机都没有回应，请确认主机的电脑还开着「首尔之夜 1979」。</p>');
        }
      } catch (e) { }
    }, GUEST_WAIT_MAX);
    const cleanupEntry = function () {
      if (entry.done) return;
      entry.done = true;
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      room.inflight.delete(id);
      const qi = room.queue.findIndex(function (it) { return it.id === id; });
      if (qi >= 0) room.queue.splice(qi, 1);
    };
    res.on('error', cleanupEntry);
    res.on('close', function () { if (!entry.done) cleanupEntry(); });

    room.queue.push({
      id: id,
      method: req.method,
      path: fullForward,
      contentType: String(req.headers['content-type'] || ''),
      bodyB64: body.toString('base64'),
    });
    dispatchWaiters(room);
    return;
  }

  json(res, 404, { error: '未知接口' }, null, isHead);
}

// 定期回收主机长时间没来的房间
setInterval(function () {
  sweepExpiredRooms(Date.now());
}, 60 * 1000).unref();

const server = http.createServer(function (req, res) {
  route(req, res).catch(function (e) {
    if (e && e.statusCode === 499) return;
    const status = (e && e.statusCode >= 400 && e.statusCode < 600) ? e.statusCode : 500;
    const msg = status === 500 ? ('中转内部错误: ' + (e && e.message || String(e))) : (e && e.message || '请求错误');
    try { json(res, status, { error: msg }, status === 413 ? { Connection: 'close' } : null, req.method === 'HEAD'); } catch (e2) { }
  });
});
server.on('error', function (e) {
  if (e.code === 'EADDRINUSE') console.error('中转端口 ' + PORT + ' 已被占用，请更换端口: node relay.js 17789');
  else console.error('中转服务器错误:', e);
  process.exit(1);
});
server.listen(PORT, function () {
  console.log('首尔之夜中转服务器已启动: 0.0.0.0:' + PORT + '  （玩家从 /x/<房间码>/ 访问）');
});
