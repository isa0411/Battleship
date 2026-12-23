#!/usr/bin/env node
/* ==========================================================================
   Морской бой на четверых — сервер онлайн-игры (без внешних зависимостей)
   Раздаёт статику из папки проекта и обслуживает WebSocket на /ws.
   Запуск:  node server.js   (порт по умолчанию 3000, можно задать PORT=8080)
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const vm = require('vm');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

/* ==========================================================================
   Игровые правила: тот же js/engine.js, что и в браузере
   ========================================================================== */
const Engine = (function loadEngine() {
  const code = fs.readFileSync(path.join(ROOT, 'js', 'engine.js'), 'utf8');
  const win = { crypto: crypto.webcrypto };
  const sandbox = { window: win, console: console, Uint32Array: Uint32Array, Set: Set, Date: Date, Math: Math, crypto: crypto.webcrypto };
  vm.runInNewContext(code, sandbox, { filename: 'js/engine.js' });
  return win.SBEngine;
})();

const PLACE_MS = 60000;          // расстановка флота — 60 секунд
const TURN_GRACE_MS = 1500;      // пауза перед стартом часов хода (пока летит ракета и идут баннеры)
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const LOBBY_GRACE_MS = 20000;    // сколько место в лобби держится за отключившимся
const ROOM_IDLE_MS = 10 * 60 * 1000;   // пустая комната без подключений живёт 10 минут
const ROOM_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_FRAME = 64 * 1024;

/* ==========================================================================
   Комнаты
   ========================================================================== */
const rooms = new Map();

function now() { return Date.now(); }
function genToken() { return crypto.randomBytes(24).toString('hex'); }
function genRoomCode() {
  for (let i = 0; i < 500; i++) {
    const code = String(crypto.randomInt(1000, 10000));
    if (!rooms.has(code)) return code;
  }
  throw new Error('free room code not found');
}

function touch(room) { room.lastActivity = now(); }
function connectedSeats(room) { return room.seats.filter((s) => s.connected && s.conn); }
function seatById(room, id) { return room.seats.find((s) => s.id === id) || null; }

function createRoom() {
  const room = {
    code: genRoomCode(),
    createdAt: now(),
    lastActivity: now(),
    phase: 'lobby',
    hostId: null,
    seats: [],
    deadline: 0,
    clockStart: 0,
    totalMs: 0,
    deadlineTimer: null,
    deadlineKind: null,
    seq: 0,
    placements: {},
    ready: new Set(),
    game: null,
    winnerId: null,
    firstPlayerId: null
  };
  rooms.set(room.code, room);
  return room;
}

function deleteRoom(room) {
  clearDeadline(room);
  for (const s of room.seats) {
    if (s.graceTimer) { clearTimeout(s.graceTimer); s.graceTimer = null; }
    if (s.conn) {
      const c = s.conn;
      s.conn = null;
      c.room = null;
      c.seat = null;
      try { c.close(4000, 'room closed'); } catch (err) { /* ignore */ }
    }
  }
  rooms.delete(room.code);
}

function fixHost(room) {
  const cur = seatById(room, room.hostId);
  if (cur) return;
  const next = connectedSeats(room)[0] || room.seats[0] || null;
  room.hostId = next ? next.id : null;
}

function addSeat(room, conn, id) {
  const seat = {
    id: id,
    token: genToken(),
    conn: conn,
    connected: true,
    joinedAt: now(),
    graceTimer: null
  };
  room.seats.push(seat);
  if (!room.hostId) room.hostId = id;
  conn.room = room;
  conn.seat = seat;
  return seat;
}

/* ==========================================================================
   Снимок состояния для конкретного игрока (без чужих кораблей!)
   ========================================================================== */
function sanitizeShips(ships, full) {
  const out = [];
  for (const s of ships) {
    if (!full && !s.sunk) continue;
    out.push({
      id: s.id,
      len: s.len,
      orientation: s.orientation,
      r: s.r,
      c: s.c,
      cells: s.cells.map((x) => ({ r: x.r, c: x.c })),
      hits: full ? s.hits.map(Boolean) : s.cells.map(() => true),
      sunk: !!s.sunk
    });
  }
  return out;
}

function sanitizeGame(room, viewerId) {
  const g = room.game;
  return {
    currentPlayerId: g.currentPlayerId,
    targetId: g.targetId,
    round: g.round,
    shotsThisTurn: g.shotsThisTurn,
    eliminationOrder: g.eliminationOrder.slice(),
    players: g.players.map((p) => {
      const shots = {};
      for (const k of Object.keys(p.shots)) {
        const sh = p.shots[k];
        shots[k] = { result: sh.result, random: !!sh.random };
      }
      return {
        id: p.id,
        alive: !!p.alive,
        shots: shots,
        timeoutStreak: p.timeoutStreak || 0,
        eliminatedBy: p.eliminatedBy || null,
        eliminatedAt: p.eliminatedAt || null,
        lastTargetId: p.lastTargetId || null,
        ships: sanitizeShips(p.ships || [], p.id === viewerId)
      };
    }),
    matchStats: g.matchStats.map((s) => ({
      shots: s.shots, hits: s.hits, sunk: s.sunk, turnStreak: s.turnStreak, bestStreak: s.bestStreak
    }))
  };
}

function buildState(room, viewerId) {
  const base = {
    code: room.code,
    phase: room.phase,
    you: viewerId,
    hostId: room.hostId,
    seq: room.seq,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    players: room.seats.map((s) => ({
      id: s.id,
      connected: !!s.connected,
      isHost: s.id === room.hostId,
      ready: room.ready.has(s.id)
    }))
  };
  if (room.phase === 'placement') {
    base.deadline = room.deadline;
    base.clockStart = room.clockStart;
    base.totalMs = room.totalMs;
    base.placement = {
      readyCount: room.ready.size,
      needed: room.seats.length,
      myReady: room.ready.has(viewerId)
    };
  } else if (room.phase === 'battle' || room.phase === 'finished') {
    base.deadline = room.phase === 'battle' ? room.deadline : 0;
    base.clockStart = room.phase === 'battle' ? room.clockStart : 0;
    base.totalMs = room.totalMs;
    base.firstPlayerId = room.firstPlayerId;
    base.winnerId = room.winnerId;
    base.game = sanitizeGame(room, viewerId);
  }
  return base;
}

function stateMessage(room, seat, event, extra) {
  const msg = { t: 'state', now: now(), state: buildState(room, seat.id) };
  if (event) msg.event = event;
  if (extra) Object.assign(msg, extra);
  return msg;
}

function sendToSeat(room, seat, event, extra) {
  if (seat && seat.conn && seat.conn.open) {
    seat.conn.send(stateMessage(room, seat, event, extra));
  }
}

function broadcast(room, event) {
  touch(room);
  for (const seat of room.seats) sendToSeat(room, seat, event);
}

/* ==========================================================================
   Таймеры: сервер — единственный судья времени
   ========================================================================== */
function clearDeadline(room) {
  if (room.deadlineTimer) { clearTimeout(room.deadlineTimer); room.deadlineTimer = null; }
  room.deadlineKind = null;
}

function armDeadline(room, kind, delayMs, clockStartOffsetMs) {
  clearDeadline(room);
  const start = now();
  room.deadlineKind = kind;
  room.totalMs = delayMs;
  room.clockStart = clockStartOffsetMs ? now() + clockStartOffsetMs : now();
  room.deadline = room.clockStart + delayMs;
  const expected = room.deadline;
  const fireIn = Math.max(0, expected - start) + 35;
  room.deadlineTimer = setTimeout(() => {
    if (rooms.get(room.code) !== room) return;
    if (room.deadline !== expected) return;
    room.deadlineTimer = null;
    if (room.deadlineKind === 'placement' && room.phase === 'placement') {
      finalizePlacement(room, true);
    } else if (room.deadlineKind === 'shot' && room.phase === 'battle') {
      doShot(room, { timeout: true });
    }
  }, fireIn);
}

function armPlacement(room) {
  armDeadline(room, 'placement', PLACE_MS, 0);
}

function armShot(room) {
  const dur = room.game.shotDuration() * 1000;
  armDeadline(room, 'shot', dur, TURN_GRACE_MS);
}

/* ==========================================================================
   Расстановка и переход к бою
   ========================================================================== */
function beginPlacement(room) {
  clearDeadline(room);
  room.phase = 'placement';
  room.placements = {};
  room.ready = new Set();
  room.game = null;
  room.winnerId = null;
  room.firstPlayerId = null;
  for (const s of room.seats) {
    if (s.graceTimer) { clearTimeout(s.graceTimer); s.graceTimer = null; }
  }
  fixHost(room);
  armPlacement(room);
  broadcast(room, null);
}

function validateFleet(list) {
  if (!Array.isArray(list) || list.length !== Engine.FLEET.length) return null;
  const tmp = new Engine.Placement();
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const it of list) {
    if (!it || typeof it !== 'object') return null;
    const len = Number(it.len);
    const r = Number(it.r);
    const c = Number(it.c);
    const ori = it.orientation === 'v' || it.orientation === 'V' ? 'v' : (it.orientation === 'h' || it.orientation === 'H' ? 'h' : null);
    if (!Number.isInteger(len) || len < 1 || len > 4 || !ori || !Number.isInteger(r) || !Number.isInteger(c)) return null;
    if (!tmp.canPlace(len, ori, r, c)) return null;
    tmp.place(len, ori, r, c);
    counts[len] += 1;
  }
  const need = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const len of Engine.FLEET) need[len] += 1;
  for (const len of [1, 2, 3, 4]) if (counts[len] !== need[len]) return null;
  return tmp;
}

function handlePlace(room, seat, msg) {
  if (room.phase !== 'placement') return;
  if (room.ready.has(seat.id)) return;
  const tmp = validateFleet(msg.ships);
  if (!tmp) return;
  room.placements[seat.id] = tmp;
  room.ready.add(seat.id);
  broadcast(room, null);
  maybeFinalizePlacement(room);
}

function maybeFinalizePlacement(room) {
  if (room.phase !== 'placement') return;
  for (const s of room.seats) {
    if (!room.ready.has(s.id) && s.connected) return; // кто-то ещё расставляет
  }
  finalizePlacement(room, false);
}

function finalizePlacement(room, byTimeout) {
  if (room.phase !== 'placement') return;
  clearDeadline(room);
  let autoPlaced = false;
  for (const s of room.seats) {
    if (!room.ready.has(s.id) || !room.placements[s.id]) {
      const pl = new Engine.Placement();
      if (!pl.randomize()) {
        // практически невозможно, но на всякий случай пробуем ещё раз
        pl.randomize();
      }
      room.placements[s.id] = pl;
      room.ready.add(s.id);
      autoPlaced = true;
    }
  }
  const presentIds = room.seats.map((s) => s.id);
  const game = new Engine.Game();
  for (const id of presentIds) game.setFleet(id, room.placements[id].toBattleShips());
  const firstId = presentIds[crypto.randomInt(presentIds.length)];
  game.startBattle(firstId);
  for (const id of Engine.PLAYER_IDS) {
    if (presentIds.indexOf(id) === -1) game.eliminatePlayer(id, 'absent');
  }
  const target = game.nextAliveAfter(firstId);
  game.targetId = target ? target.id : null;
  game.getPlayer(firstId).lastTargetId = game.targetId;
  room.game = game;
  room.firstPlayerId = firstId;
  room.winnerId = null;
  room.phase = 'battle';
  armShot(room);
  room.seq += 1;
  const ev = {
    type: 'battleStart',
    seq: room.seq,
    firstPlayerId: firstId,
    autoPlaced: autoPlaced || !!byTimeout,
    presentIds: presentIds
  };
  broadcast(room, ev);
}

/* ==========================================================================
   Выстрелы
   ========================================================================== */
function finishBattle(room, winnerId, ev) {
  clearDeadline(room);
  room.phase = 'finished';
  room.winnerId = winnerId;
  room.deadline = 0;
  room.clockStart = 0;
  ev.winnerId = winnerId;
  broadcast(room, ev);
}

function doShot(room, opts) {
  if (room.phase !== 'battle' || !room.game) return;
  const game = room.game;
  const shooterId = game.currentPlayerId;
  const shooter = game.getPlayer(shooterId);
  if (!shooter || !shooter.alive) { advanceWithoutShot(room); return; }
  const timeout = !!(opts && opts.timeout);
  let timeoutStreak = 0;

  if (timeout) {
    timeoutStreak = game.registerTimeout(shooterId);
    if (timeoutStreak >= 3 && game.countAlive() === 2) {
      // Дуэль: третий таймаут подряд — стрелок выбывает, соперник побеждает
      const opponent = game.nextAliveAfter(shooterId);
      game.eliminatePlayer(shooterId, 'timeout');
      if (opponent) game.targetId = opponent.id;
      room.seq += 1;
      const ev = {
        type: 'duelTimeout',
        seq: room.seq,
        shooter: shooterId,
        eliminatedId: shooterId,
        timeoutStreak: timeoutStreak,
        winnerId: opponent ? opponent.id : null
      };
      finishBattle(room, ev.winnerId, ev);
      return;
    }
  } else {
    game.resetTimeoutStreak(shooterId);
  }

  const targetId = game.targetId;
  const target = game.getPlayer(targetId);
  if (!target) { advanceWithoutShot(room); return; }
  let r = opts.r;
  let c = opts.c;
  if (timeout) {
    const cell = game.randomCellFor(target);
    if (!cell) { advanceWithoutShot(room); return; }
    r = cell.r;
    c = cell.c;
  } else if (!Number.isInteger(r) || !Number.isInteger(c) || !game.canShootAt(target, r, c)) {
    // Некорректный выстрел (клетка уже обстреляна/в ореоле) — просто игнорируем, таймер продолжает идти
    return;
  }

  const result = game.resolveShot(shooterId, targetId, r, c, { random: timeout });
  if (!result) return;

  room.seq += 1;
  const ev = {
    type: 'shot',
    seq: room.seq,
    shooter: shooterId,
    target: targetId,
    r: r,
    c: c,
    random: timeout,
    result: result.result,
    sunkShipId: result.sunkShipId || null,
    sunkLen: result.sunkLen || 0,
    targetEliminated: !!result.targetEliminated,
    retargetedTo: null,
    shooterEliminated: false,
    winnerId: null,
    bonusContinue: false,
    advanced: false,
    nextPlayerId: null,
    targetId: null,
    round: null,
    newRound: false,
    targetChanged: false,
    targetChangedFrom: null,
    duel: false
  };

  const shooterAlive = !!shooter.alive;
  if (result.targetEliminated && game.countAlive() > 1 && shooterAlive) {
    const newTarget = game.retargetAfterElimination(shooterId);
    if (newTarget) ev.retargetedTo = newTarget;
  }

  if (game.countAlive() <= 1) {
    const alive = game.aliveList();
    const winnerId = result.winnerId || (alive[0] && alive[0].id) || shooterId;
    finishBattle(room, winnerId, ev);
    return;
  }

  if (timeout && timeoutStreak >= 3) {
    ev.shooterEliminated = true;
    const elim = game.eliminatePlayer(shooterId, 'timeout');
    if (elim.winnerId) { finishBattle(room, elim.winnerId, ev); return; }
  }

  if (game.canBonusContinue(shooterId, timeout || result.result === 'miss')) {
    ev.bonusContinue = true;
    ev.targetId = game.targetId;
    ev.round = game.round;
    ev.duel = game.isDuel();
    armShot(room);
    broadcast(room, ev);
    return;
  }

  const adv = game.advanceTurn();
  if (!adv) {
    const alive = game.aliveList();
    finishBattle(room, alive[0] ? alive[0].id : shooterId, ev);
    return;
  }
  ev.advanced = true;
  ev.nextPlayerId = adv.nextPlayerId;
  ev.targetId = adv.targetId;
  ev.round = adv.round;
  ev.newRound = adv.newRound;
  ev.duel = adv.duel;
  ev.targetChanged = !!adv.targetChanged;
  ev.targetChangedFrom = adv.targetChangedFrom || null;
  armShot(room);
  broadcast(room, ev);
}

function advanceWithoutShot(room) {
  const game = room.game;
  if (!game) return;
  const adv = game.advanceTurn();
  if (!adv) {
    const alive = game.aliveList();
    if (alive.length === 1) { finishBattle(room, alive[0].id, { type: 'skip', seq: ++room.seq }); return; }
  }
  armShot(room);
  broadcast(room, null);
}

function handleShoot(room, seat, msg) {
  if (room.phase !== 'battle' || !room.game) return;
  if (room.game.currentPlayerId !== seat.id) return;
  const r = Number(msg.r);
  const c = Number(msg.c);
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 9 || c < 0 || c > 9) return;
  if (!room.deadline) return;
  if (now() > room.deadline + 120) {
    // Выстрел опоздал — засчитываем таймаут
    doShot(room, { timeout: true });
    return;
  }
  doShot(room, { r: r, c: c, timeout: false });
}

function claimTimeout(room, seat) {
  if (room.phase !== 'battle' || !room.game) return;
  if (room.game.currentPlayerId !== seat.id) return;
  if (!room.deadline) return;
  if (now() < room.deadline - 150) return; // рано
  doShot(room, { timeout: true });
}

/* ==========================================================================
   Лобби: старт, реванш, выход
   ========================================================================== */
function handleStart(room, seat) {
  if (room.phase !== 'lobby') return;
  if (seat.id !== room.hostId) return;
  if (room.seats.length < MIN_PLAYERS) return;
  beginPlacement(room);
}

function handleRematch(room, seat) {
  if (room.phase !== 'finished') return;
  // Реванш для тех, кто на связи: отключившиеся места освобождаем
  const dropped = room.seats.filter((s) => !s.connected || !s.conn);
  if (dropped.length) {
    for (const s of dropped) { if (s.graceTimer) { clearTimeout(s.graceTimer); s.graceTimer = null; } }
    room.seats = room.seats.filter((s) => s.connected && s.conn);
    fixHost(room);
  }
  if (room.seats.length < MIN_PLAYERS) {
    if (seat.conn) sendError(seat.conn, 'not_enough');
    return;
  }
  beginPlacement(room);
}

function handleLeave(room, seat) {
  // В лобби и после конца партии место освобождается; в бою место сохраняется для переподключения
  if (room.phase !== 'lobby' && room.phase !== 'finished') return;
  const conn = seat.conn;
  if (seat.graceTimer) { clearTimeout(seat.graceTimer); seat.graceTimer = null; }
  room.seats = room.seats.filter((s) => s !== seat);
  if (conn) {
    conn.room = null;
    conn.seat = null;
    try { conn.close(4000, 'left'); } catch (err) { /* ignore */ }
  }
  if (!room.seats.length) { deleteRoom(room); return; }
  fixHost(room);
  broadcast(room, null);
}

/* ==========================================================================
   Отключение и переподключение
   ========================================================================== */
function onConnClosed(conn) {
  const room = conn.room;
  const seat = conn.seat;
  conn.room = null;
  conn.seat = null;
  if (!room || !seat) return;
  if (rooms.get(room.code) !== room) return;
  if (room.seats.indexOf(seat) === -1) return;
  if (seat.conn && seat.conn !== conn) return; // это старая замена сокета
  seat.conn = null;
  seat.connected = false;
  touch(room);

  if (room.phase === 'lobby') {
    broadcast(room, null);
    if (seat.graceTimer) clearTimeout(seat.graceTimer);
    seat.graceTimer = setTimeout(() => {
      seat.graceTimer = null;
      if (rooms.get(room.code) !== room || room.phase !== 'lobby') return;
      if (seat.connected) return;
      room.seats = room.seats.filter((s) => s !== seat);
      if (!room.seats.length) { deleteRoom(room); return; }
      fixHost(room);
      broadcast(room, null);
    }, LOBBY_GRACE_MS);
  } else if (room.phase === 'placement') {
    broadcast(room, null);
    maybeFinalizePlacement(room);
  } else {
    broadcast(room, null);
  }
}

/* ==========================================================================
   Разбор сообщений
   ========================================================================== */
function sendError(conn, code, detail) {
  conn.send({ t: 'error', code: code, detail: detail || null });
}

/* Адреса, по которым можно открыть игру с других устройств в той же сети */
function lanUrls() {
  let port = PORT;
  try { const a = server.address(); if (a && a.port) port = a.port; } catch (err) { /* ignore */ }
  return localAddresses().map((ip) => 'http://' + ip + ':' + port);
}

function onHello(conn, msg) {
  if (conn.room) return;
  const rawCode = msg && msg.code != null ? String(msg.code) : '';
  const code = rawCode.replace(/\D/g, '');
  const token = msg && typeof msg.token === 'string' ? msg.token : '';

  if (!rawCode.trim()) {
    // Создаём новую комнату
    const room = createRoom();
    const seat = addSeat(room, conn, 1);
    conn.send({ t: 'welcome', code: room.code, token: seat.token, playerId: seat.id, lan: lanUrls() });
    broadcast(room, null);
    return;
  }
  if (code.length !== 4) { sendError(conn, 'bad_code'); return; }
  const room = rooms.get(code);
  if (!room) { sendError(conn, 'not_found'); return; }

  // Переподключение по токену
  const byToken = token ? room.seats.find((s) => s.token === token) : null;
  if (byToken) {
    if (byToken.graceTimer) { clearTimeout(byToken.graceTimer); byToken.graceTimer = null; }
    const old = byToken.conn;
    if (old && old !== conn) {
      byToken.conn = null;
      old.room = null;
      old.seat = null;
      try { old.close(4001, 'replaced'); } catch (err) { /* ignore */ }
    }
    byToken.conn = conn;
    byToken.connected = true;
    conn.room = room;
    conn.seat = byToken;
    conn.send({ t: 'welcome', code: room.code, token: byToken.token, playerId: byToken.id, lan: lanUrls() });
    touch(room);
    broadcast(room, null);
    return;
  }

  // Новый игрок может войти только в лобби (устаревший токен в лобби не мешает занять свободное место)
  if (room.phase !== 'lobby') { sendError(conn, token ? 'seat_lost' : 'in_progress'); return; }
  const taken = new Set(room.seats.map((s) => s.id));
  let freeId = 0;
  for (const id of Engine.PLAYER_IDS) { if (!taken.has(id)) { freeId = id; break; } }
  if (!freeId) { sendError(conn, 'room_full'); return; }
  const seat = addSeat(room, conn, freeId);
  conn.send({ t: 'welcome', code: room.code, token: seat.token, playerId: seat.id, lan: lanUrls() });
  broadcast(room, null);
}

function onMessage(conn, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (err) { return; }
  if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

  if (msg.t === 'hello') { onHello(conn, msg); return; }
  const room = conn.room;
  const seat = conn.seat;
  if (!room || !seat) return;
  if (rooms.get(room.code) !== room || room.seats.indexOf(seat) === -1) return;
  if (seat.conn !== conn) return;

  switch (msg.t) {
    case 'place': handlePlace(room, seat, msg); break;
    case 'shoot': handleShoot(room, seat, msg); break;
    case 'timeout': claimTimeout(room, seat); break;
    case 'start': handleStart(room, seat); break;
    case 'rematch': handleRematch(room, seat); break;
    case 'leave': handleLeave(room, seat); break;
    case 'state': sendToSeat(room, seat, null); break;
    case 'ping': conn.send({ t: 'pong', id: msg.id || 0, now: now() }); break;
    default: break;
  }
}

/* ==========================================================================
   WebSocket (RFC 6455) без внешних библиотек
   ========================================================================== */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const connections = new Set();

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.open = true;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragments = [];
    this.fragSize = 0;
    this.alive = true;
    this.room = null;
    this.seat = null;
    this.msgWindow = 0;
    this.msgCount = 0;
    this.closed = false;
    connections.add(this);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    socket.on('end', () => this.finish());
  }

  send(obj) {
    if (!this.open) return;
    this.sendText(JSON.stringify(obj));
  }

  sendFrame(opcode, payload) {
    if (!this.open || this.socket.destroyed) return;
    const len = payload ? payload.length : 0;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 4294967296), 2);
      header.writeUInt32BE(len >>> 0, 6);
    }
    try {
      if (payload && len) this.socket.write(Buffer.concat([header, payload]));
      else this.socket.write(header);
    } catch (err) {
      this.finish();
    }
  }

  sendText(str) { this.sendFrame(0x1, Buffer.from(str, 'utf8')); }

  ping() { this.sendFrame(0x9, Buffer.alloc(0)); }

  close(code, reason) {
    if (!this.open) return;
    const r = Buffer.from(reason || '', 'utf8');
    const payload = Buffer.alloc(2 + r.length);
    payload.writeUInt16BE(code || 1000, 0);
    r.copy(payload, 2);
    try { this.sendFrame(0x8, payload); } catch (err) { /* ignore */ }
    this.open = false;
    try { this.socket.end(); } catch (err) { /* ignore */ }
    setTimeout(() => { try { this.socket.destroy(); } catch (err) { /* ignore */ } }, 400);
    this.finish();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    connections.delete(this);
    onConnClosed(this);
  }

  onData(chunk) {
    if (this.closed) return;
    this.alive = true;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (this.buffer.length > MAX_FRAME * 4) { this.close(1009, 'too big'); return; }

    while (this.open && this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const hi = this.buffer.readUInt32BE(2);
        const lo = this.buffer.readUInt32BE(6);
        if (hi !== 0) { this.close(1009, 'too big'); return; }
        len = lo;
        off = 10;
      }
      if (!masked) { this.close(1002, 'mask required'); return; }
      if ((b0 & 0x70) !== 0) { this.close(1002, 'rsv'); return; }
      if (len > MAX_FRAME) { this.close(1009, 'too big'); return; }
      if (this.buffer.length < off + 4 + len) return;
      const mask = this.buffer.subarray(off, off + 4);
      off += 4;
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = this.buffer[off + i] ^ mask[i & 3];
      this.buffer = this.buffer.subarray(off + len);
      this.onFrame(fin, opcode, payload);
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x8) { // close
      let code = 1000;
      if (payload.length >= 2) code = payload.readUInt16BE(0);
      this.close(code, '');
      return;
    }
    if (opcode === 0x9) { this.sendFrame(0xA, payload); return; } // ping → pong
    if (opcode === 0xA) { this.alive = true; return; } // pong
    if (opcode === 0x1 || opcode === 0x2) {
      if (opcode === 0x2) { this.close(1003, 'text only'); return; }
      if (!fin) {
        this.fragOpcode = opcode;
        this.fragments = [payload];
        this.fragSize = payload.length;
        return;
      }
      this.handleText(payload);
      return;
    }
    if (opcode === 0x0) {
      if (!this.fragOpcode) { this.close(1002, 'unexpected continuation'); return; }
      this.fragments.push(payload);
      this.fragSize += payload.length;
      if (this.fragSize > MAX_FRAME) { this.close(1009, 'too big'); return; }
      if (!fin) return;
      const full = Buffer.concat(this.fragments);
      this.fragOpcode = 0;
      this.fragments = [];
      this.fragSize = 0;
      this.handleText(full);
      return;
    }
    this.close(1002, 'bad opcode');
  }

  handleText(payload) {
    if (payload.length > MAX_FRAME) { this.close(1009, 'too big'); return; }
    const t = now();
    if (t - this.msgWindow > 1000) { this.msgWindow = t; this.msgCount = 0; }
    this.msgCount += 1;
    if (this.msgCount > 60) { this.close(1008, 'flood'); return; }
    let text;
    try { text = payload.toString('utf8'); } catch (err) { return; }
    try { onMessage(this, text); } catch (err) { console.error('[ws] message handler error:', err && err.message); }
  }
}

const server = http.createServer((req, res) => {
  try { handleHttp(req, res); } catch (err) {
    console.error('[http]', err && err.message);
    try { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Internal Server Error'); } catch (e) { /* ignore */ }
  }
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (err) { pathname = ''; }
  if (pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const key = req.headers['sec-websocket-key'];
  const version = String(req.headers['sec-websocket-version'] || '');
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (upgrade !== 'websocket' || !key || version !== '13') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);
  const conn = new Conn(socket);
  if (head && head.length) conn.onData(head);
});

/* ==========================================================================
   Статика
   ========================================================================== */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg'
};
const ALLOWED_DIRS = ['css/', 'js/', 'assets/'];

function safeRelPath(pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (err) { return null; }
  if (rel.indexOf('\0') !== -1) return null;
  rel = rel.replace(/\\/g, '/');
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/favicon.ico') return '/favicon.ico';
  if (rel === '/index.html' || rel === '/sw.js' || rel === '/manifest.webmanifest') {
    return rel === '/sw.js' || rel === '/manifest.webmanifest' ? null : rel;
  }
  let ok = false;
  for (const dir of ALLOWED_DIRS) if (rel.indexOf('/' + dir) === 0) ok = true;
  if (!ok) return null;
  if (rel.indexOf('..') !== -1 || rel.indexOf('//') !== -1) return null;
  if (!/^\/[a-zA-Z0-9_\-./]+$/.test(rel)) return null;
  return rel;
}

function handleHttp(req, res) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (err) { pathname = '/'; }

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('ok');
    return;
  }
  const rel = safeRelPath(pathname);
  if (!rel) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (rel === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
    res.end();
    return;
  }
  const file = path.join(ROOT, rel);
  const resolved = path.resolve(file);
  if (resolved.indexOf(path.resolve(ROOT) + path.sep) !== 0) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  fs.readFile(resolved, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': (ext === '.html' || ext === '.js' || ext === '.css') ? 'no-cache' : 'public, max-age=86400'
    };
    res.writeHead(200, headers);
    res.end(method === 'HEAD' ? undefined : buf);
  });
}

/* ==========================================================================
   Фоновые задачи: пинг сокетов и уборка комнат
   ========================================================================== */
setInterval(() => {
  for (const conn of connections) {
    if (!conn.alive) {
      try { conn.socket.destroy(); } catch (err) { /* ignore */ }
      conn.finish();
      continue;
    }
    conn.alive = false;
    try { conn.ping(); } catch (err) { /* ignore */ }
  }
}, 20000).unref();

setInterval(() => {
  const t = now();
  for (const room of Array.from(rooms.values())) {
    const live = connectedSeats(room).length > 0;
    if (!live && t - room.lastActivity > ROOM_IDLE_MS) { deleteRoom(room); continue; }
    if (t - room.createdAt > ROOM_MAX_AGE_MS) deleteRoom(room);
  }
}, 60000).unref();

/* ==========================================================================
   Запуск
   ========================================================================== */
function localAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const info of ifs[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ⚓  Морской бой на четверых — сервер запущен');
  console.log('  ──────────────────────────────────────────────');
  console.log('  На этом компьютере:  http://localhost:' + PORT);
  for (const ip of localAddresses()) {
    console.log('  В той же Wi-Fi сети: http://' + ip + ':' + PORT);
  }
  console.log('  Комнаты создаются кнопкой «Играть по сети» в меню.');
  console.log('  Остановить сервер: Ctrl+C');
  console.log('');
});

process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[server] unhandledRejection:', err && err.stack ? err.stack : err);
});
