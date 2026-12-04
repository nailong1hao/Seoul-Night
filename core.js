/* 首尔之夜 1979 —— 服务端核心逻辑（HTTP 无关，server.js 与测试共用）
 * 只有一局。数据 = { game, players: {gov:{token,name}, reb:{...}}, spectators: [], version }
 * 存储由调用方注入：
 *   store.load()               -> { data|null, etag }
 *   store.save(data, etag)     -> true（写入成功）/ false（被别人抢先改过，需要重试）
 *   store.loadPresence()       -> { gov: 时间戳, reb: 时间戳 }
 *   store.touch(side, now)     -> 更新在线心跳
 */
'use strict';
const crypto = require('crypto');
const Engine = require('./public/engine.js');

const ONLINE_MS = 12000;   // 超过这么久没轮询就算离线
const TOUCH_MS = 4000;     // 心跳最短写入间隔，减少存储写入次数
const SPEC_ONLINE_MS = 60000; // 观战者超过 1 分钟无轮询视为离线
const MAX_SPECTATORS = 20;

function sideLabel(s) { return s === 'gov' ? '政府军' : '反叛军'; }
function newToken() { return crypto.randomBytes(16).toString('hex'); }
function isPlainObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function cleanName(raw, fallback) {
  const s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12);
  return s || fallback;
}
function defaultName(want) {
  return want === 'gov' ? '政府军指挥官' : want === 'reb' ? '反叛军指挥官' : '观战';
}
function freshData() { return { game: serialize(new Engine.Game()), players: {}, spectators: [], version: 1 }; }
function serialize(game) { return JSON.parse(JSON.stringify(game, (k, v) => (k.startsWith('_') ? undefined : v))); }
function normalizeData(raw) {
  const d = isPlainObj(raw) ? raw : freshData();
  if (!isPlainObj(d.game)) d.game = serialize(new Engine.Game());
  if (!isPlainObj(d.players)) d.players = {};
  for (const s of ['gov', 'reb']) {
    const p = d.players[s];
    if (p != null) {
      if (!isPlainObj(p) || typeof p.token !== 'string' || !p.token) {
        delete d.players[s];
      } else {
        d.players[s] = { token: p.token, name: cleanName(p.name, defaultName(s)) };
      }
    }
  }
  if (!Array.isArray(d.spectators)) d.spectators = [];
  d.spectators = [...new Set(d.spectators.filter(t => typeof t === 'string' && t.length > 0))];
  if (typeof d.version !== 'number' || !Number.isFinite(d.version) || d.version < 1) d.version = 1;
  return d;
}
function sideOf(data, token) {
  if (typeof token !== 'string' || !token) return null;
  for (const s of ['gov', 'reb']) if (data.players[s] && data.players[s].token === token) return s;
  return null;
}
function isSeatOnline(data, presence, side, now) {
  return !!(data.players[side] && now - (presence[side] || 0) < ONLINE_MS);
}
function seatInfo(data, presence, now) {
  return Object.fromEntries(['gov', 'reb'].map(s => [s, data.players[s]
    ? { name: data.players[s].name, online: now - (presence[s] || 0) < ONLINE_MS } : null]));
}
async function loadSpecPresence(store) {
  if (store && typeof store.loadSpecPresence === 'function') return (await store.loadSpecPresence()) || {};
  return null;
}
async function touchSpec(store, token, now) {
  if (store && typeof store.touchSpec === 'function') await store.touchSpec(token, now);
}
function countActiveSpectators(data, specPresence, now) {
  if (!specPresence) return data.spectators.length;
  let n = 0;
  for (const t of data.spectators) {
    if (now - (specPresence[t] || 0) < SPEC_ONLINE_MS) n++;
  }
  return n;
}

async function loadData(store) {
  const r = await store.load();
  return { data: r.data ? normalizeData(r.data) : freshData(), etag: r.etag, isNew: !r.data };
}
async function applyMeta(store, meta) {
  if (!meta) return;
  if (meta.clearSide) await store.touch(meta.clearSide, 0);
  if (meta.touchSide) await store.touch(meta.touchSide, meta.at);
  if (meta.clearSpec) await touchSpec(store, meta.clearSpec, 0);
  if (meta.touchSpec) await touchSpec(store, meta.touchSpec, meta.at);
  if (Array.isArray(meta.pruneSpecs)) {
    for (const t of meta.pruneSpecs) await touchSpec(store, t, 0);
  }
}
/** 读-改-写，带乐观锁重试：mutate(data, game) 返回 {code, body, dirty?}；dirty 为真才写回 */
async function mutate(store, fn) {
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await loadData(store);
    const game = Engine.Game.restore(data.game);
    const out = await fn(data, game);
    if (!out.dirty) return { code: out.code, body: out.body };
    data.game = serialize(game);
    data.version = (data.version || 0) + 1;
    if (await store.save(data, etag)) {
      await applyMeta(store, out._meta);
      return { code: out.code, body: out.body };
    }
  }
  return { code: 409, body: { error: '服务器繁忙，请重试' } };
}

/**
 * 处理一次 API 请求
 * @param {object} store 存储适配器
 * @param {string} op    接口名（status/ping/state/join/side/action/reset）
 * @param {object} q     查询参数（URLSearchParams）
 * @param {object} body  POST 体
 * @param {object} extra 额外信息（本地服务器的内网地址等）
 */
async function handle(store, op, q, body, extra) {
  const now = Date.now();
  body = isPlainObj(body) ? body : {};
  const getParam = k => (q && typeof q.get === 'function' ? q.get(k) || '' : '');
  if (op === 'status') {
    const { data } = await loadData(store);
    const presence = await store.loadPresence();
    const g = data.game;
    return { code: 200, body: Object.assign({ players: seatInfo(data, presence, now), phase: g.phase, turn: g.turn }, extra || {}) };
  }
  if (op === 'ping') {
    const { data } = await loadData(store);
    const token = getParam('token');
    return { code: 200, body: { exists: sideOf(data, token) !== null || (!!token && data.spectators.indexOf(token) >= 0) } };
  }
  if (op === 'state') { // 轮询：v 与当前版本相同时只回 unchanged
    const { data } = await loadData(store);
    const token = getParam('token');
    const side = sideOf(data, token);
    const isSpec = !side && !!token && data.spectators.indexOf(token) >= 0;
    if (!side && !isSpec) return { code: 200, body: { exists: false } };
    let presence = await store.loadPresence();
    if (side && now - (presence[side] || 0) > TOUCH_MS) {
      presence = Object.assign({}, presence, { [side]: now });
      await store.touch(side, now);
    }
    let specPresence = await loadSpecPresence(store);
    if (isSpec && specPresence && now - (specPresence[token] || 0) > TOUCH_MS) {
      specPresence = Object.assign({}, specPresence, { [token]: now });
      await touchSpec(store, token, now);
    }
    const seats = seatInfo(data, presence, now);
    const specCount = countActiveSpectators(data, specPresence, now);
    const vv = String(data.version) + '|' + (side || 'spec') + '|' + specCount + '|' + JSON.stringify(seats);
    if (getParam('v') === vv) return { code: 200, body: { exists: true, unchanged: true, version: vv } };
    const view = Engine.Game.restore(data.game).view(side);
    view.youSide = side;
    view.players = seats;
    view.spectators = specCount;
    return { code: 200, body: { exists: true, version: vv, state: view } };
  }
  if (op === 'join') {
    const want = body.side == null || body.side === '' ? 'spectator' : body.side;
    if (want !== 'gov' && want !== 'reb' && want !== 'spectator') {
      return { code: 400, body: { error: '无效的阵营参数' } };
    }
    const out = await mutate(store, async (data, game) => {
      const curNow = Date.now();
      const presence = await store.loadPresence();
      const name = cleanName(body.name, defaultName(want));
      const token = newToken();
      if (want === 'gov' || want === 'reb') {
        const seat = data.players[want];
        if (seat && curNow - (presence[want] || 0) < ONLINE_MS) {
          return { code: 400, body: { error: sideLabel(want) + '已有玩家在线（' + seat.name + '）' } };
        }
        data.players[want] = { token: token, name: name };
        if (game.phase === 'lobby' && game.ready) game.ready[want] = false;
        return { code: 200, body: { room: 'MAIN', token: token, side: want }, dirty: true, _meta: { touchSide: want, at: curNow } };
      }
      const specPresence = await loadSpecPresence(store);
      const pruneSpecs = [];
      if (specPresence) {
        // 清理已离线的观战者，避免僵尸观战者占满席位或挤掉在线观战者
        const kept = [];
        for (const t of data.spectators) {
          if (curNow - (specPresence[t] || 0) < SPEC_ONLINE_MS) kept.push(t);
          else pruneSpecs.push(t);
        }
        data.spectators = kept;
        if (data.spectators.length >= MAX_SPECTATORS) {
          return { code: 400, body: { error: '观战席已满（最多 ' + MAX_SPECTATORS + ' 人）' } };
        }
      } else if (data.spectators.length >= MAX_SPECTATORS) {
        const dropped = data.spectators.shift();
        if (dropped) pruneSpecs.push(dropped);
      }
      data.spectators.push(token);
      return { code: 200, body: { room: 'MAIN', token: token, side: 'spectator' }, dirty: true, _meta: { touchSpec: token, pruneSpecs: pruneSpecs, at: curNow } };
    });
    return { code: out.code, body: out.body };
  }
  if (op !== 'reset' && op !== 'side' && op !== 'action') {
    return { code: 404, body: { error: '未知接口' } };
  }
  // 以下需要有效身份
  const token = typeof body.token === 'string' ? body.token : '';
  const out = await mutate(store, async (data, game) => {
    const curNow = Date.now();
    const side = sideOf(data, token);
    const isSpec = !side && !!token && data.spectators.indexOf(token) >= 0;
    if (!side && !isSpec) return { code: 403, body: { error: '身份失效，请重新选择阵营' } };
    if (op === 'reset') {
      if (!side) return { code: 403, body: { error: '观战者不能重开对局' } };
      const g = new Engine.Game();
      g.say('系统', sideLabel(side) + '（' + data.players[side].name + '）重新开了一局。', 'sys');
      Object.keys(game).forEach(k => delete game[k]);
      Object.assign(game, g);
      return { code: 200, body: { ok: true }, dirty: true, _meta: { touchSide: side, at: curNow } };
    }
    if (op === 'side') {
      if (game.phase !== 'lobby') return { code: 400, body: { error: '对局已开始，不能换边' } };
      const want = body.side;
      if (want !== 'gov' && want !== 'reb') return { code: 400, body: { error: '阵营无效' } };
      if (side === want) return { code: 200, body: { ok: true, side: want } };
      const presence = await store.loadPresence();
      if (isSeatOnline(data, presence, want, curNow)) {
        return { code: 400, body: { error: '该阵营已有玩家在线（' + data.players[want].name + '）' } };
      }
      let me;
      let oldSide = null;
      if (isSpec) {
        const idx = data.spectators.indexOf(token);
        if (idx >= 0) data.spectators.splice(idx, 1);
        me = { token: token, name: cleanName(body.name, defaultName(want)) };
      } else {
        me = data.players[side];
        oldSide = side;
        delete data.players[side];
        if (game.ready) game.ready[side] = false;
      }
      data.players[want] = me;
      if (game.ready) game.ready[want] = false;
      return { code: 200, body: { ok: true, side: want }, dirty: true, _meta: { touchSide: want, clearSide: oldSide, clearSpec: isSpec ? token : null, at: curNow } };
    }
    if (op === 'action') {
      if (!side) return { code: 403, body: { error: '观战者不能操作' } };
      if (!isPlainObj(body.action)) return { code: 400, body: { error: '无效的操作参数' } };
      let err;
      try {
        err = game.action(side, body.action);
      } catch (e) {
        return { code: 400, body: { error: '操作异常: ' + (e && e.message || String(e)) } };
      }
      if (err) return { code: 400, body: { error: err } };
      return { code: 200, body: { ok: true }, dirty: true, _meta: { touchSide: side, at: curNow } };
    }
    return { code: 404, body: { error: '未知接口' } };
  });
  return { code: out.code, body: out.body };
}

/** 本地用的内存 + 文件存储（单进程，无并发冲突） */
function memoryStore(initial, onSave) {
  let data = initial ? normalizeData(initial) : null, etag = 1;
  const presence = {};
  const specPresence = {};
  return {
    async load() { return { data: data && JSON.parse(JSON.stringify(data)), etag: etag }; },
    async save(d, tag) {
      if (tag !== etag) return false;
      data = JSON.parse(JSON.stringify(d));
      etag++;
      if (onSave) onSave(data);
      return true;
    },
    async loadPresence() { return Object.assign({}, presence); },
    async touch(side, now) {
      if (now) presence[side] = now;
      else delete presence[side];
    },
    async loadSpecPresence() { return Object.assign({}, specPresence); },
    async touchSpec(token, now) {
      if (now) specPresence[token] = now;
      else delete specPresence[token];
    },
  };
}

module.exports = { handle, memoryStore, freshData };
