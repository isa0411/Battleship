/* Морской бой на четверых — игровая логика без привязки к DOM */
(function () {
  const SIZE = 10;
  const FLEET = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
  const PLAYER_IDS = [1, 2, 3, 4];
  const MAX_SHOTS_PER_TURN = 3;

  function key(r, c) { return r + ',' + c; }

  function shipCells(r, c, len, orientation) {
    const cells = [];
    for (let i = 0; i < len; i++) {
      cells.push({ r: r + (orientation === 'v' ? i : 0), c: c + (orientation === 'h' ? i : 0) });
    }
    return cells;
  }

  function inBounds(r, c) { return r >= 0 && r < SIZE && c >= 0 && c < SIZE; }

  function randomInt(n) {
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0] % n;
    }
    return Math.floor(Math.random() * n);
  }

  function pick(arr) { return arr[randomInt(arr.length)]; }

  function cloneCells(cells) { return cells.map((x) => ({ r: x.r, c: x.c })); }

  /* Может ли корабль встать в клетки: в пределах поля и без касаний (включая диагонали) */
  function canPlaceAt(ships, len, orientation, r, c) {
    if (!Number.isInteger(r) || !Number.isInteger(c) || !inBounds(r, c)) return false;
    const cells = shipCells(r, c, len, orientation);
    for (const cell of cells) {
      if (!inBounds(cell.r, cell.c)) return false;
      for (const ship of ships) {
        for (const sc of ship.cells) {
          if (Math.abs(cell.r - sc.r) <= 1 && Math.abs(cell.c - sc.c) <= 1) return false;
        }
      }
    }
    return true;
  }

  function candidatePlacements(ships, len) {
    const out = [];
    for (const orientation of ['h', 'v']) {
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          if (canPlaceAt(ships, len, orientation, r, c)) out.push({ r, c, orientation });
        }
      }
    }
    return out;
  }

  function generateFleetShips() {
    for (let attempt = 0; attempt < 400; attempt++) {
      const ships = [];
      let failed = false;
      for (const len of FLEET) {
        let placed = null;
        for (let tries = 0; tries < 80; tries++) {
          const orientation = randomInt(2) === 0 ? 'h' : 'v';
          const r = randomInt(SIZE);
          const c = randomInt(SIZE);
          if (canPlaceAt(ships, len, orientation, r, c)) {
            placed = { len, orientation, r, c, cells: shipCells(r, c, len, orientation) };
            break;
          }
        }
        if (!placed) { failed = true; break; }
        ships.push(placed);
      }
      if (!failed) return ships;
    }
    return null;
  }

  /* Расстановка одного игрока (в доке и на поле) */
  class Placement {
    constructor() {
      this.ships = [];
      this.selectedLen = 4;
      this.orientation = 'h';
      this.nextId = 1;
    }

    reset() {
      this.ships = [];
      this.selectedLen = 4;
      this.orientation = 'h';
      this.nextId = 1;
      return this;
    }

    remainingCounts() {
      const counts = { 4: 0, 3: 0, 2: 0, 1: 0 };
      for (const len of FLEET) counts[len]++;
      for (const ship of this.ships) counts[ship.len]--;
      return counts;
    }

    remainingTotal() { return FLEET.length - this.ships.length; }

    isComplete() { return this.ships.length === FLEET.length; }

    shipAt(r, c) {
      for (const ship of this.ships) {
        const idx = ship.cells.findIndex((x) => x.r === r && x.c === c);
        if (idx !== -1) return { ship, index: idx };
      }
      return null;
    }

    canPlace(len, orientation, r, c) { return canPlaceAt(this.ships, len, orientation, r, c); }

    place(len, orientation, r, c) {
      if (!canPlaceAt(this.ships, len, orientation, r, c)) return null;
      const ship = {
        id: this.nextId++,
        len,
        orientation,
        r,
        c,
        cells: shipCells(r, c, len, orientation)
      };
      this.ships.push(ship);
      this.afterChange();
      return ship;
    }

    placeSelected(r, c) {
      const counts = this.remainingCounts();
      const len = counts[this.selectedLen] > 0 ? this.selectedLen : this.firstAvailableLen();
      if (!len) return null;
      const ship = this.place(len, this.orientation, r, c);
      return ship;
    }

    remove(shipId) {
      const idx = this.ships.findIndex((s) => s.id === shipId);
      if (idx === -1) return null;
      const [ship] = this.ships.splice(idx, 1);
      this.selectedLen = ship.len;
      this.orientation = ship.orientation;
      return ship;
    }

    removeAt(r, c) {
      const hit = this.shipAt(r, c);
      if (!hit) return null;
      return this.remove(hit.ship.id);
    }

    rotate() {
      this.orientation = this.orientation === 'h' ? 'v' : 'h';
      return this.orientation;
    }

    firstAvailableLen() {
      const counts = this.remainingCounts();
      for (const len of [4, 3, 2, 1]) if (counts[len] > 0) return len;
      return null;
    }

    afterChange() {
      const counts = this.remainingCounts();
      if (counts[this.selectedLen] > 0) return;
      const next = this.firstAvailableLen();
      if (next) this.selectedLen = next;
    }

    selectLen(len) {
      const counts = this.remainingCounts();
      if (counts[len] > 0) {
        this.selectedLen = len;
        return true;
      }
      return false;
    }

    randomize() {
      const generated = generateFleetShips();
      if (!generated) return false;
      this.ships = generated.map((s, i) => ({
        id: i + 1,
        len: s.len,
        orientation: s.orientation,
        r: s.r,
        c: s.c,
        cells: cloneCells(s.cells)
      }));
      this.nextId = this.ships.length + 1;
      this.selectedLen = 4;
      return true;
    }

    /* Доставляет оставшиеся корабли случайно. Если мешает уже стоящий флот — переставляет весь. */
    autoComplete() {
      if (this.isComplete()) return { ok: true, fallback: false };
      const counts = this.remainingCounts();
      const remaining = [];
      for (const len of [4, 3, 3, 2, 2, 2, 1, 1, 1, 1]) if (counts[len] > 0) remaining.push(len);
      const backup = this.ships.map((s) => ({ ...s, cells: cloneCells(s.cells), id: s.id }));
      const backupNext = this.nextId;
      let allPlaced = true;
      for (const len of remaining) {
        const options = candidatePlacements(this.ships, len);
        if (!options.length) { allPlaced = false; break; }
        const pos = pick(options);
        this.ships.push({
          id: this.nextId++,
          len,
          orientation: pos.orientation,
          r: pos.r,
          c: pos.c,
          cells: shipCells(pos.r, pos.c, len, pos.orientation)
        });
      }
      this.afterChange();
      if (allPlaced) return { ok: true, fallback: false };
      this.ships = backup;
      this.nextId = backupNext;
      const ok = this.randomize();
      return { ok, fallback: ok };
    }

    toBattleShips() {
      return this.ships.map((s) => ({
        id: s.id,
        len: s.len,
        orientation: s.orientation,
        r: s.r,
        c: s.c,
        cells: cloneCells(s.cells),
        hits: s.cells.map(() => false),
        sunk: false
      }));
    }
  }

  /* Состояние партии */
  class Game {
    constructor() {
      this.players = PLAYER_IDS.map((id) => this.createPlayer(id));
      this.currentPlayerId = null;
      this.targetId = null;
      this.round = 1;
      this.actedThisRound = new Set();
      this.shotsThisTurn = 0;
      this.started = false;
      this.eliminationOrder = [];
      this.matchStats = PLAYER_IDS.map(() => ({ shots: 0, hits: 0, sunk: 0, turnStreak: 0, bestStreak: 0 }));
    }

    createPlayer(id) {
      return {
        id,
        alive: true,
        ships: [],
        shots: {},
        timeoutStreak: 0,
        lastTargetId: null,
        eliminatedBy: null,
        eliminatedAt: null
      };
    }

    getPlayer(id) { return this.players.find((p) => p.id === id) || null; }
    getIndex(id) { return id - 1; }
    getStats(id) { return this.matchStats[id - 1]; }
    aliveList() { return this.players.filter((p) => p.alive); }
    countAlive() { return this.aliveList().length; }

    setFleet(playerId, battleShips) {
      const p = this.getPlayer(playerId);
      p.ships = battleShips.map((s) => ({
        id: s.id,
        len: s.len,
        orientation: s.orientation,
        r: s.r,
        c: s.c,
        cells: cloneCells(s.cells),
        hits: s.hits ? s.hits.slice() : s.cells.map(() => false),
        sunk: !!s.sunk
      }));
    }

    nextAliveAfter(playerId) {
      if (this.countAlive() === 0) return null;
      for (let step = 1; step <= PLAYER_IDS.length; step++) {
        const idx = (playerId - 1 + step) % PLAYER_IDS.length;
        const id = PLAYER_IDS[idx];
        const p = this.getPlayer(id);
        if (p && p.alive) return p;
      }
      return null;
    }

    isDuel() { return this.countAlive() === 2; }
    shotDuration() { return this.isDuel() ? 15 : 10; }
    hasBonusRound() { return this.round > 1; }

    startBattle(firstPlayerId) {
      this.started = true;
      for (const p of this.players) {
        p.alive = true;
        p.shots = {};
        p.timeoutStreak = 0;
        p.eliminatedBy = null;
        p.eliminatedAt = null;
        if (p.ships) {
          for (const s of p.ships) {
            s.hits = s.cells.map(() => false);
            s.sunk = false;
          }
        }
      }
      this.matchStats = PLAYER_IDS.map(() => ({ shots: 0, hits: 0, sunk: 0, turnStreak: 0, bestStreak: 0 }));
      this.eliminationOrder = [];
      this.round = 1;
      this.actedThisRound = new Set([firstPlayerId]);
      this.shotsThisTurn = 0;
      this.currentPlayerId = firstPlayerId;
      const target = this.nextAliveAfter(firstPlayerId);
      this.targetId = target.id;
      this.getPlayer(firstPlayerId).lastTargetId = target.id;
    }

    /* --- Запросы по полю --- */

    findShipAt(player, r, c) {
      for (const ship of player.ships) {
        const index = ship.cells.findIndex((x) => x.r === r && x.c === c);
        if (index !== -1) return { ship, index };
      }
      return null;
    }

    sunkShips(player) { return player.ships.filter((s) => s.sunk); }
    sunkCount(player) { return player.ships.reduce((n, s) => n + (s.sunk ? 1 : 0), 0); }
    isEliminatedByTimeout(player) { return player.eliminatedBy === 'timeout'; }

    haloSet(player) {
      const halo = new Set();
      for (const ship of player.ships) {
        if (!ship.sunk) continue;
        for (const cell of ship.cells) {
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (!dr && !dc) continue;
              const rr = cell.r + dr;
              const cc = cell.c + dc;
              if (!inBounds(rr, cc)) continue;
              const k = key(rr, cc);
              if (!player.shots[k]) halo.add(k);
            }
          }
        }
      }
      return halo;
    }

    cellState(player, r, c) {
      const shot = player.shots[key(r, c)];
      if (shot) return shot.result;
      if (this.haloSet(player).has(key(r, c))) return 'halo';
      return 'unknown';
    }

    canShootAt(player, r, c) {
      if (!player.alive) return false;
      if (!inBounds(r, c)) return false;
      const state = this.cellState(player, r, c);
      return state === 'unknown';
    }

    availableCells(player) {
      const halo = this.haloSet(player);
      const out = [];
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) {
          const k = key(r, c);
          if (!player.shots[k] && !halo.has(k)) out.push({ r, c });
        }
      }
      return out;
    }

    randomCellFor(player) {
      const cells = this.availableCells(player);
      if (!cells.length) return null;
      return pick(cells);
    }

    /* --- Таймауты --- */

    registerTimeout(playerId) {
      const p = this.getPlayer(playerId);
      p.timeoutStreak = Math.min(3, (p.timeoutStreak || 0) + 1);
      return p.timeoutStreak;
    }

    resetTimeoutStreak(playerId) {
      const p = this.getPlayer(playerId);
      p.timeoutStreak = 0;
    }

    /* --- Выстрел --- */

    resolveShot(shooterId, targetId, r, c, opts) {
      opts = opts || {};
      const shooter = this.getPlayer(shooterId);
      const target = this.getPlayer(targetId);
      const k = key(r, c);
      if (!shooter || !target || !inBounds(r, c)) return null;
      if (target.shots[k]) return null;

      const stats = this.getStats(shooterId);
      stats.shots += 1;
      this.shotsThisTurn += 1;

      const found = this.findShipAt(target, r, c);
      const result = {
        shooterId,
        targetId,
        r,
        c,
        coord: k,
        random: !!opts.random,
        result: 'miss',
        sunkShipId: null,
        sunkLen: 0,
        targetEliminated: false,
        winnerId: null,
        aliveCount: this.countAlive(),
        normalShot: false
      };

      if (!found) {
        target.shots[k] = { result: 'miss', shooterId, random: !!opts.random };
        stats.turnStreak = 0;
        return result;
      }

      const { ship, index } = found;
      ship.hits[index] = true;
      target.shots[k] = { result: 'hit', shooterId, shipId: ship.id, random: !!opts.random };
      result.result = 'hit';
      stats.hits += 1;
      stats.turnStreak += 1;
      if (stats.turnStreak > stats.bestStreak) stats.bestStreak = stats.turnStreak;

      const allHit = ship.hits.every(Boolean);
      if (allHit) {
        ship.sunk = true;
        stats.sunk += 1;
        result.result = 'sunk';
        result.sunkShipId = ship.id;
        result.sunkLen = ship.len;
      }

      const allSunk = target.ships.length > 0 && target.ships.every((s) => s.sunk);
      if (allSunk && target.alive) {
        target.alive = false;
        target.eliminatedBy = 'fleet';
        target.eliminatedAt = Date.now();
        this.eliminationOrder.push(targetId);
        result.targetEliminated = true;
      }

      result.aliveCount = this.countAlive();
      if (result.aliveCount === 1) result.winnerId = this.aliveList()[0].id;
      return result;
    }

    canBonusContinue(shooterId, noBonus) {
      if (noBonus) return false;
      if (this.round <= 1) return false;
      if (this.shotsThisTurn >= MAX_SHOTS_PER_TURN) return false;
      const p = this.getPlayer(shooterId);
      return !!(p && p.alive) && this.countAlive() > 1;
    }

    /* Выбывание (таймаут). Возвращает { winnerId } если остался один живой. */
    eliminatePlayer(playerId, reason) {
      const p = this.getPlayer(playerId);
      if (!p || !p.alive) return { winnerId: null, aliveCount: this.countAlive() };
      p.alive = false;
      p.eliminatedBy = reason || 'timeout';
      p.eliminatedAt = Date.now();
      this.eliminationOrder.push(playerId);
      const alive = this.aliveList();
      return { winnerId: alive.length === 1 ? alive[0].id : null, aliveCount: alive.length };
    }

    /* Передача хода следующему живому. Возвращает данные для экрана передачи. */
    advanceTurn() {
      const next = this.nextAliveAfter(this.currentPlayerId);
      if (!next) return null;
      let newRound = false;
      if (this.actedThisRound.has(next.id)) {
        this.round += 1;
        this.actedThisRound = new Set();
        newRound = true;
      }
      const nextPlayer = this.getPlayer(next.id);
      const oldTarget = nextPlayer.lastTargetId;
      const newTarget = this.nextAliveAfter(next.id);
      this.currentPlayerId = next.id;
      this.actedThisRound.add(next.id);
      this.targetId = newTarget.id;
      this.shotsThisTurn = 0;
      nextPlayer.lastTargetId = newTarget.id;
      const stats = this.getStats(next.id);
      stats.turnStreak = 0;
      return {
        nextPlayerId: next.id,
        targetId: newTarget.id,
        round: this.round,
        newRound,
        targetChanged: !!(oldTarget && oldTarget !== newTarget.id),
        targetChangedFrom: oldTarget || null,
        duel: this.isDuel()
      };
    }

    /* После выбывания цели в серии: новая цель — следующий живой после стрелка. */
    retargetAfterElimination(shooterId) {
      const newTarget = this.nextAliveAfter(shooterId);
      if (!newTarget) return null;
      this.targetId = newTarget.id;
      this.getPlayer(shooterId).lastTargetId = newTarget.id;
      return newTarget.id;
    }
  }

  window.SBEngine = {
    SIZE,
    FLEET,
    PLAYER_IDS,
    MAX_SHOTS_PER_TURN,
    key,
    inBounds,
    shipCells,
    canPlaceAt,
    generateFleetShips,
    Placement,
    Game,
    randomInt
  };
})();
