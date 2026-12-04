/* 首尔之夜 1979 —— 本地联机服务器（零依赖，Node >= 14）
 * 用法: node server.js [端口]   默认 7788
 * 静态页面 + /api/*（逻辑在 core.js）；服务器上只有一局，
 * 双方在同一网络下打开本机内网 IP 选阵营即可。对局状态落盘 data/rooms.json（重启后继续）。
 */
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const Core = require('./core.js');

// 打包成 exe（Node 单文件程序 SEA）时，页面资源内嵌在 exe 里，存档放到用户目录
let SEA = null;
try { const s = require('node:sea'); if (s.isSea()) SEA = s; } catch (e) { /* 普通 node 运行 */ }

const PORT = parseInt(process.argv.find(a => /^\d+$/.test(a)), 10) || 7788;
const OPEN_BROWSER = (!!SEA || process.argv.includes('--open')) && !process.argv.includes('--no-open');
const PUB = path.resolve(__dirname, 'public');
const DATA_ARG = (process.argv.find(a => a.startsWith('--data-dir=')) || '').slice(11);
const DATA_DIR = DATA_ARG
  ? path.resolve(DATA_ARG)
  : process.env.SEOUL_DATA_DIR
    ? path.resolve(process.env.SEOUL_DATA_DIR)
    : (SEA ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'SeoulNight1979', 'data') : path.join(__dirname, 'data'));
const SAVE_FILE = path.join(DATA_DIR, 'rooms.json');
let actualPort = PORT;

// exe 是 GUI 子系统（不弹黑色控制台窗口），日志写文件；源码方式照旧打印到控制台
const LOG_FILE = path.join(DATA_DIR, 'server.log');
function log(...a) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, '[' + new Date().toLocaleString('zh-CN', { hour12: false }) + '] ' + a.map(String).join(' ') + '\n');
  } catch (e) { /* 日志写不进去不影响对局 */ }
}
if (SEA) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(LOG_FILE, ''); } catch (e) { } // 每次启动重开日志
  console.log = log; console.error = log; console.warn = log;
}
// 安装版自动退出：页面每 1.5 秒轮询一次，只要还有任何人开着页面（包括同学远程连着）就不会触发
let lastApiTouch = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

// ---------------- 存档（原子写盘） ----------------
let atomicSeq = 0;
function atomicWriteFileSync(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.' + process.pid + '.' + Date.now() + '.' + (++atomicSeq) + '.tmp';
  try {
    fs.writeFileSync(tmp, content, 'utf8');
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { }
    throw e;
  }
  try {
    fs.renameSync(tmp, filePath);
  } catch (e) {
    // Windows 上杀毒/索引偶尔短暂占用目标文件，失败时兜底覆盖并清理临时文件
    try { fs.copyFileSync(tmp, filePath); }
    finally { try { fs.unlinkSync(tmp); } catch (_) { } }
  }
}
function loadSaved() {
  try {
    const text = fs.readFileSync(SAVE_FILE, 'utf8');
    const raw = JSON.parse(text);
    const r = (raw && raw.rooms) ? raw.rooms.MAIN : null;
    if (r && r.game && typeof r.game === 'object') {
      console.log('已恢复上次的对局（第 ' + (r.game.turn || 1) + ' 回合）');
      return { game: r.game, players: r.players || {}, spectators: Array.isArray(r.spectators) ? r.spectators : [], version: r.version || 1 };
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('读取存档失败，将开启新对局:', e.message);
  }
  return null;
}
let saveTimer = null, pending = null;
function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!pending) return;
  const snap = pending;
  pending = null;
  try {
    atomicWriteFileSync(SAVE_FILE, JSON.stringify({ rooms: { MAIN: snap } }));
  } catch (e) { console.error('保存失败:', e.message); }
}
function scheduleSave(data) {
  pending = data;
  if (saveTimer) return;
  saveTimer = setTimeout(flushSave, 300);
}
if (SEA) setInterval(() => {
  if (Date.now() - lastApiTouch > 5 * 60 * 1000) {
    flushSave();
    log('5 分钟没有任何页面访问，服务器自动退出');
    process.exit(0);
  }
}, 30 * 1000).unref();
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(sig, () => { flushSave(); process.exit(0); });
}
const store = Core.memoryStore(loadSaved(), scheduleSave);

// ---------------- 内网地址 ----------------
let primaryIP = null; // 走默认路由的网卡地址（通常就是 WLAN/有线的真实内网 IP）
function detectPrimaryIP() {
  return new Promise(resolve => {
    const s = require('dgram').createSocket('udp4');
    let settled = false;
    const done = ip => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { s.close(); } catch (e) { }
      resolve(ip);
    };
    const timer = setTimeout(() => done(null), 1500);
    s.on('error', () => done(null));
    try { s.connect(53, '223.5.5.5', () => { try { done(s.address().address); } catch (e) { done(null); } }); } // UDP connect 只选路由，不发包
    catch (e) { done(null); }
  });
}
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  if (primaryIP && out.indexOf(primaryIP) > 0) { out.splice(out.indexOf(primaryIP), 1); out.unshift(primaryIP); }
  return out;
}
function isValidIPv4(ip) {
  const parts = String(ip || '').split('.');
  return parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}
// 公网 IP：用来和同学配对时核对「是不是同一个网络」（同一公网出口才能用内网 IP 直连）
let publicIP = null;
function fetchText(url) {
  return new Promise(resolve => {
    let settled = false;
    const done = val => { if (!settled) { settled = true; resolve(val); } };
    const req = https.get(url, { timeout: 4000, headers: { 'User-Agent': 'seoul-night-1979' } }, res => {
      const chunks = [];
      let n = 0;
      res.on('data', d => {
        n += d.length;
        if (n > 2000) { req.destroy(); done(''); return; }
        chunks.push(d);
      });
      res.on('end', () => done(res.statusCode === 200 ? Buffer.concat(chunks).toString('utf8') : ''));
      res.on('error', () => done(''));
    });
    req.on('timeout', () => { req.destroy(); done(''); });
    req.on('error', () => done(''));
  });
}
async function detectPublicIP() {
  for (const url of ['https://4.ipw.cn', 'https://myip.ipip.net/s', 'https://api.ipify.org']) {
    const m = (await fetchText(url)).match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (m && isValidIPv4(m[1])) { publicIP = m[1]; return publicIP; }
  }
  return null;
}

// ---------------- 公网中转（跨网络联机） ----------------
// 两台电脑不在同一网络时，可自建公网中转服务器（node relay.js 17788）当传话人：
// 本机主动连出去注册房间并长轮询取请求，对方经中转访问本机，本机不需要任何端口映射。
// 通过 --relay=http://你的服务器:17788 开启；--no-relay 强制关闭。
const RELAY_DEFAULT = '';
const RELAY_BASE = (process.argv.find(a => a.startsWith('--relay=')) || '--relay=' + RELAY_DEFAULT).slice(8).replace(/\/+$/, '');
const RELAY_ON = !!RELAY_BASE && !process.argv.includes('--no-relay') && (SEA || process.argv.includes('--relay') || process.argv.some(a => a.startsWith('--relay=')));
const RELAY_MAX_LOCAL_RESP = 1400 * 1024; // 1.4MB（base64 编码后约 1.87MB，低于中转 2MB 限制）
const RELAY_MAX_INBOUND_BODY = 1024 * 1024;
const RELAY_MAX_INBOUND_B64 = Math.ceil(RELAY_MAX_INBOUND_BODY * 4 / 3) + 8;
const MAX_URL_LEN = 4096;
const utf8FatalDecoder = new (typeof TextDecoder === 'function' ? TextDecoder : require('util').TextDecoder)('utf-8', { fatal: true });
const relayState = { on: false, code: null };

let relayId = null;
try { relayId = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'relay.json'), 'utf8')); } catch (e) { }
if (!relayId || !/^\d{6}$/.test(relayId.code || '') || typeof relayId.token !== 'string' || relayId.token.length < 16) {
  relayId = { code: String(Math.floor(100000 + Math.random() * 900000)), token: require('crypto').randomBytes(16).toString('hex') };
}
function saveRelayId() {
  try { atomicWriteFileSync(path.join(DATA_DIR, 'relay.json'), JSON.stringify(relayId)); } catch (e) { }
}
function relayCall(p, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let h;
    try { h = new URL(RELAY_BASE); } catch (e) { return reject(new Error('中转地址格式错误: ' + RELAY_BASE)); }
    const mod = h.protocol === 'https:' ? https : http;
    const basePath = h.pathname === '/' ? '' : h.pathname.replace(/\/+$/, '');
    const data = Buffer.from(JSON.stringify(body || {}), 'utf8');
    let settled = false;
    const ok = v => { if (!settled) { settled = true; resolve(v); } };
    const fail = e => { if (!settled) { settled = true; reject(e); } };
    const req = mod.request({
      host: h.hostname,
      port: h.port || (h.protocol === 'https:' ? 443 : 80),
      path: basePath + p,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, res => {
      const chunks = [];
      let n = 0;
      res.on('data', d => {
        n += d.length;
        if (n > 2 * 1024 * 1024) { req.destroy(new Error('中转响应过大')); return; }
        chunks.push(d);
      });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch (e) { return fail(new Error('中转响应不是 JSON')); }
        if (!j || typeof j !== 'object') return fail(new Error('中转响应格式错误'));
        ok(res.statusCode >= 400 ? Object.assign({ status: res.statusCode }, j) : j);
      });
      res.on('error', fail);
    });
    req.setTimeout(timeoutMs || 15000, () => req.destroy(new Error('中转请求超时')));
    req.on('error', fail);
    req.end(data);
  });
}
// 经中转来的请求在本地原样执行（走 127.0.0.1 回环，存档、心跳、逻辑与本地访问完全一致）
function handleRelayed(env) {
  if (!env || typeof env !== 'object' || !env.id) return;
  let replied = false;
  const reply = (status, contentType, body) => {
    if (replied) return;
    replied = true;
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''), 'utf8');
    relayCall('/respond', {
      code: relayId.code,
      token: relayId.token,
      id: env.id,
      status: status,
      contentType: contentType,
      bodyB64: buf.toString('base64'),
    }, 15000).catch(() => { });
  };
  const method = String(env.method || '').toUpperCase();
  const reqPath = typeof env.path === 'string' ? env.path : '';
  if ((method !== 'GET' && method !== 'POST' && method !== 'HEAD')
    || !reqPath.startsWith('/') || reqPath.startsWith('//') || reqPath.length > MAX_URL_LEN
    || /[\r\n\0\\]/.test(reqPath)) {
    return reply(400, 'application/json; charset=utf-8', JSON.stringify({ error: '非法中转请求' }));
  }
  let decodedRelPath;
  try { decodedRelPath = decodeURIComponent(reqPath.split('?')[0]); }
  catch (_) { return reply(400, 'application/json; charset=utf-8', JSON.stringify({ error: '中转路径编码无效' })); }
  if (/[\0\\]/.test(decodedRelPath) || /(^|\/)\.\.(\/|$)/.test(decodedRelPath)) {
    return reply(400, 'application/json; charset=utf-8', JSON.stringify({ error: '非法中转路径' }));
  }
  if (typeof env.bodyB64 === 'string' && env.bodyB64.length > RELAY_MAX_INBOUND_B64) {
    return reply(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体过大' }));
  }
  const payload = typeof env.bodyB64 === 'string' ? Buffer.from(env.bodyB64, 'base64') : Buffer.alloc(0);
  if (payload.length > RELAY_MAX_INBOUND_BODY) {
    return reply(413, 'application/json; charset=utf-8', JSON.stringify({ error: '请求体过大' }));
  }
  const headers = { 'Content-Length': payload.length };
  if (typeof env.contentType === 'string' && env.contentType && !/[\r\n\0]/.test(env.contentType)) {
    headers['Content-Type'] = env.contentType;
  }
  const r = http.request({ host: '127.0.0.1', port: actualPort, path: reqPath, method: method, headers }, res => {
    const chunks = [];
    let total = 0;
    res.on('data', d => {
      total += d.length;
      if (total > RELAY_MAX_LOCAL_RESP) {
        r.destroy();
        reply(502, 'application/json; charset=utf-8', JSON.stringify({ error: '主机响应过大' }));
        return;
      }
      chunks.push(d);
    });
    res.on('end', () => reply(res.statusCode || 200, res.headers['content-type'] || 'application/octet-stream', Buffer.concat(chunks)));
    res.on('error', () => reply(502, 'application/json; charset=utf-8', JSON.stringify({ error: '主机响应读取失败' })));
  });
  r.setTimeout(15000, () => {
    r.destroy();
    reply(504, 'application/json; charset=utf-8', JSON.stringify({ error: '主机处理超时' }));
  });
  r.on('error', () => reply(502, 'application/json; charset=utf-8', JSON.stringify({ error: '主机内部错误' })));
  r.end(payload);
}
async function relayLoop() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let failCount = 0;
  let lastErrMsg = '';
  for (;;) {
    try {
      const reg = await relayCall('/register', { code: relayId.code, token: relayId.token });
      if (reg.status === 409) {
        relayId.code = String(Math.floor(100000 + Math.random() * 900000));
        saveRelayId();
        await wait(200);
        continue;
      }
      if (reg.error || (reg.status && reg.status >= 400) || !/^\d{6}$/.test(reg.code || '')) {
        throw new Error(reg.error || ('中转注册失败: HTTP ' + (reg.status || '?')));
      }
      relayId.code = reg.code; saveRelayId();
      relayState.on = true; relayState.code = reg.code;
      failCount = 0; lastErrMsg = '';
      console.log('公网中转已连接，跨网房间码 ' + reg.code + '（' + RELAY_BASE + '/x/' + reg.code + '/）');
      for (;;) {
        const f = await relayCall('/fetch', { code: relayId.code, token: relayId.token, wait: 10000 }, 20000);
        if (f.error || (f.status && f.status >= 400)) throw new Error(f.error || ('中转拉取失败: HTTP ' + f.status));
        if (f.req) handleRelayed(f.req); // 异步执行，不阻塞取下一个
      }
    } catch (e) {
      failCount++;
      const delay = failCount <= 2 ? 3000 : failCount <= 5 ? 5000 : 10000;
      const msg = (e && e.message) || String(e);
      if (relayState.on || msg !== lastErrMsg) {
        console.log('中转连接' + (relayState.on ? '断开' : '失败') + '，' + (delay / 1000) + ' 秒后重连：' + msg);
        lastErrMsg = msg;
      }
      relayState.on = false; relayState.code = null;
      await wait(delay);
    }
  }
}

// ---------------- HTTP ----------------
const MAX_API_BODY = 65536;
function json(res, code, obj, cors, extraHeaders, headOnly) {
  if (res.writableEnded || res.destroyed) return;
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const h = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  }, extraHeaders || {});
  if (cors) h['Access-Control-Allow-Origin'] = '*'; // 只给状态接口：对方程序配对时要读本机公网 IP
  if (code === 413 && !h.Connection) h.Connection = 'close';
  res.writeHead(code, h);
  res.end(headOnly ? undefined : buf);
}
function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const contentLen = Number(req.headers['content-length']);
    if (Number.isFinite(contentLen) && contentLen > MAX_API_BODY) {
      req.pause();
      return reject(httpError(413, '请求体过大'));
    }
    const chunks = [];
    let n = 0;
    let settled = false;
    const fail = err => { if (!settled) { settled = true; reject(err); } };
    req.on('data', d => {
      if (settled) return;
      n += d.length;
      if (n > MAX_API_BODY) {
        req.pause();
        fail(httpError(413, '请求体过大'));
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      let text;
      try {
        text = utf8FatalDecoder.decode(Buffer.concat(chunks));
      } catch (e) {
        return reject(httpError(400, '请求体不是合法的 UTF-8 编码'));
      }
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(httpError(400, '请求体必须是 JSON 对象'));
        }
        resolve(parsed);
      } catch (e) {
        reject(httpError(400, '请求体不是合法的 JSON'));
      }
    });
    req.on('aborted', () => fail(httpError(499, '客户端已断开')));
    req.on('error', fail);
  });
}
function serveStatic(req, res, urlPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  let p = urlPath.split('?')[0];
  if (p === '/') p = '/index.html';
  if (!p.startsWith('/') || p.indexOf('\0') >= 0 || p.indexOf('\\') >= 0) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : '400 Bad Request');
    return;
  }
  try { p = decodeURIComponent(p); } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : '400 Bad Request');
    return;
  }
  if (p.indexOf('\0') >= 0 || p.indexOf('\\') >= 0) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : '400 Bad Request');
    return;
  }
  const send = (err, data) => {
    if (res.writableEnded || res.destroyed) return;
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : '404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  };
  if (SEA) { // 从 exe 内嵌资源读取
    if (!/^\/[\w.-]+$/.test(p) || p === '/.' || p === '/..') return send(new Error('404'));
    try { return send(null, Buffer.from(SEA.getAsset('public' + p))); } catch (e) { return send(e); }
  }
  const file = path.resolve(PUB, '.' + p);
  const rel = path.relative(PUB, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : '403 Forbidden');
    return;
  }
  fs.readFile(file, send);
}

function openUI(url) {
  if (!OPEN_BROWSER) return;
  // 应用窗口优先用 Chrome：Edge 不认页面 theme-color，标题栏会变成它自己的青色主题，和游戏配色不搭
  const candidates = [
    ['ProgramFiles', 'Google', 'Chrome', 'Application', 'chrome.exe'],
    ['ProgramFiles(x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'],
    ['LOCALAPPDATA', 'Google', 'Chrome', 'Application', 'chrome.exe'],
    ['ProgramFiles(x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ['ProgramFiles', 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ];
  const browser = candidates
    .map(parts => process.env[parts[0]] ? path.join(process.env[parts[0]], ...parts.slice(1)) : null)
    .find(f => f && fs.existsSync(f));
  try {
    if (browser) spawn(browser, ['--app=' + url, '--window-size=1440,900'], { detached: true, stdio: 'ignore' }).unref(); // 应用窗口，像独立程序
    else spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) { console.log('请手动用浏览器打开 ' + url); }
}

const GET_OPS = new Set(['status', 'ping', 'state']);
const POST_OPS = new Set(['join', 'side', 'action', 'reset']);
const server = http.createServer(async (req, res) => {
  try {
    lastApiTouch = Date.now();
    let u;
    try { u = new URL(req.url, 'http://x'); }
    catch (_) { throw httpError(400, '无效的请求地址'); }
    if (u.pathname.startsWith('/api/')) {
      const op = u.pathname.slice(5);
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
      if (!GET_OPS.has(op) && !POST_OPS.has(op)) {
        return json(res, 404, { error: '未知接口' }, false, null, req.method === 'HEAD');
      }
      if (POST_OPS.has(op) && req.method !== 'POST') {
        return json(res, 405, { error: '该接口仅支持 POST 请求' }, false, { Allow: 'POST, OPTIONS' }, req.method === 'HEAD');
      }
      if (GET_OPS.has(op) && req.method !== 'GET' && req.method !== 'HEAD') {
        return json(res, 405, { error: '该接口仅支持 GET 请求' }, op === 'status', { Allow: 'GET, HEAD, OPTIONS' }, false);
      }
      const body = req.method === 'POST' ? await readBody(req) : {};
      const out = await Core.handle(store, op, u.searchParams, body, {
        addresses: lanAddresses(),
        primary: primaryIP,
        publicIP: publicIP,
        port: actualPort,
        relay: { on: relayState.on, code: relayState.code, base: RELAY_ON ? RELAY_BASE : null },
      });
      return json(res, out.code, out.body, op === 'status', null, req.method === 'HEAD');
    }
    serveStatic(req, res, req.url);
  } catch (e) {
    if (e && e.statusCode === 499) return;
    const status = (e && e.statusCode >= 400 && e.statusCode < 600) ? e.statusCode : 500;
    try { json(res, status, { error: (e && e.message) || '服务器内部错误' }, false, status === 413 ? { Connection: 'close' } : null, req.method === 'HEAD'); } catch (_) { }
  }
});

server.listen(PORT, async () => {
  const addr = server.address();
  actualPort = (addr && typeof addr === 'object' && addr.port) ? addr.port : PORT;
  primaryIP = await detectPrimaryIP();
  const ips = lanAddresses();
  const portSuffix = actualPort !== 7788 ? ':' + actualPort : '';
  openUI('http://localhost:' + actualPort);
  if (RELAY_ON) relayLoop();
  console.log('==============================================');
  console.log('  首尔之夜 1979 · 联机服务器' + (SEA ? '（后台运行，没有控制台窗口）' : '（关闭此窗口即停止）'));
  console.log('  本机打开:   http://localhost:' + actualPort);
  if (primaryIP && ips.indexOf(primaryIP) >= 0) console.log('  对方打开:   http://' + primaryIP + ':' + actualPort + '   <- 推荐（当前上网的网卡）');
  for (const ip of ips) if (ip !== primaryIP) console.log('  其他网卡:   http://' + ip + ':' + actualPort + (primaryIP ? '   （多半是虚拟网卡，上面连不上再试）' : ''));
  if (!ips.length) console.log('  未检测到内网 IPv4，请用 ipconfig 查看本机地址');
  if (primaryIP) console.log('  内网配对:   ' + primaryIP + portSuffix + '   （同网络可直连，公网 IP 正在后台查询）');
  if (RELAY_ON) console.log('  跨网联机:   已启用公网中转（跨网房间码稍后输出，界面里也会显示）');
  console.log('  存档位置:   ' + SAVE_FILE);
  console.log('==============================================');
  detectPublicIP().then(ip => {
    if (ip) {
      console.log('  公网 IP:    ' + ip + (primaryIP ? '   配对码: ' + ip + '-' + primaryIP + portSuffix : ''));
    }
  }).catch(() => { });
  setInterval(() => { detectPublicIP().catch(() => { }); }, 10 * 60 * 1000).unref();
});
server.on('error', async e => {
  if (e.code === 'EADDRINUSE') {
    // 程序已经开着：确认确实是首尔之夜服务后再打开界面
    const alive = await new Promise(resolve => {
      let settled = false;
      const done = v => { if (!settled) { settled = true; resolve(v); } };
      const req = http.get('http://127.0.0.1:' + PORT + '/api/status', { timeout: 2000 }, res => {
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => {
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            done(res.statusCode === 200 && !!j && typeof j.players === 'object');
          } catch (_) { done(false); }
        });
        res.on('error', () => done(false));
      });
      req.on('timeout', () => { req.destroy(); done(false); });
      req.on('error', () => done(false));
    });
    if (alive && OPEN_BROWSER) { console.log('首尔之夜已经在运行，已为你打开界面。'); openUI('http://localhost:' + PORT); setTimeout(() => process.exit(0), 1500); return; }
    console.error('端口 ' + PORT + ' 已被占用' + (alive ? '（已有首尔之夜实例在运行）' : '') + '，请换一个端口: node server.js 8090');
    process.exit(1);
  } else {
    console.error('服务器启动失败:', e);
    process.exit(1);
  }
});
