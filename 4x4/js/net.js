/* ==========================================================================
   Морской бой на четверых — сетевой транспорт (WebSocket + переподключение)
   Не знает правил игры: только соединение, токен возврата и статусы.
   ========================================================================== */
(function () {
  'use strict';

  const STORE_KEY = 'sb4_rooms_v1';
  const FATAL_CODES = ['bad_code', 'not_found', 'room_full', 'in_progress', 'seat_lost'];

  let ws = null;
  let wantOpen = false;
  let everOpened = false;      // было ли соединение установлено в текущей попытке
  let attempt = 0;
  let reconnectTimer = 0;
  let status = 'idle';         // idle | connecting | connected | reconnecting | error | closed
  let mode = 'none';           // none | create | join
  let roomCode = null;         // код комнаты (после welcome)
  let token = null;            // личный токен возврата
  let playerId = null;
  let handlers = { onMessage: null, onStatus: null };

  /* --- Хранилище токенов: код комнаты -> { token, playerId } --- */
  function readStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' ? obj : {};
    } catch (err) { return {}; }
  }
  function writeStore(obj) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(obj)); } catch (err) { /* приватный режим */ }
  }
  function getSaved(code) {
    const all = readStore();
    const rec = all[String(code)];
    return rec && typeof rec.token === 'string' ? rec : null;
  }
  function saveSession(code, tok, pid) {
    const all = readStore();
    all[String(code)] = { token: tok, playerId: pid, at: Date.now() };
    // Держим не больше 12 последних комнат
    const keys = Object.keys(all);
    if (keys.length > 12) {
      keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      for (let i = 0; i < keys.length - 12; i++) delete all[keys[i]];
    }
    writeStore(all);
  }
  function forgetSession(code) {
    const all = readStore();
    if (all[String(code)]) { delete all[String(code)]; writeStore(all); }
  }

  function wsURL() {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return proto + location.host + '/ws';
  }

  function available() {
    return location.protocol === 'http:' || location.protocol === 'https:';
  }

  function setStatus(next, info) {
    status = next;
    try {
      if (handlers.onStatus) handlers.onStatus(next, info || null);
    } catch (err) { /* обработчик не должен ломать транспорт */ }
  }

  function emit(msg) {
    try {
      if (handlers.onMessage) handlers.onMessage(msg);
    } catch (err) {
      if (window.console && console.error) console.error('[net] handler error', err);
    }
  }

  function clearReconnect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; }
  }

  function scheduleReconnect() {
    clearReconnect();
    if (!wantOpen) return;
    // Если первая попытка соединения вообще не удалась — не мучаем пользователя вечно
    if (!everOpened && attempt >= 4) {
      stop(false);
      setStatus('error', 'connect_failed');
      emit({ t: 'local-error', code: 'connect_failed' });
      return;
    }
    const delay = Math.min(5000, 500 * Math.pow(1.6, Math.min(attempt, 6)));
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = 0;
      if (wantOpen) openSocket();
    }, delay);
  }

  function openSocket() {
    clearReconnect();
    if (!available() || typeof WebSocket === 'undefined') {
      wantOpen = false;
      setStatus('error', 'unavailable');
      emit({ t: 'local-error', code: 'unavailable' });
      return;
    }
    let sock;
    try { sock = new WebSocket(wsURL()); } catch (err) {
      scheduleReconnect();
      return;
    }
    ws = sock;
    setStatus(attempt === 0 && !everOpened ? 'connecting' : 'reconnecting');

    sock.onopen = function () {
      if (ws !== sock) return;
      everOpened = true;
      attempt = 0;
      if (!wantOpen) { try { sock.close(); } catch (err) { /* ignore */ } return; }
      try {
        sock.send(JSON.stringify({
          t: 'hello',
          code: mode === 'join' ? String(roomCode || '') : '',
          token: mode === 'join' && token ? token : ''
        }));
      } catch (err) { /* close прилетит следом */ }
    };

    sock.onmessage = function (ev) {
      if (ws !== sock) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (err) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'welcome') {
        roomCode = String(msg.code || '');
        token = String(msg.token || '');
        playerId = Number(msg.playerId) || 0;
        mode = 'join';
        if (roomCode && token) saveSession(roomCode, token, playerId);
        setStatus('connected', { code: roomCode, playerId: playerId });
        emit(msg);
        return;
      }
      if (msg.t === 'error') {
        const code = msg.code || 'server_error';
        // При переподключении к уже идущей игре место могло потеряться — это фатально
        if (FATAL_CODES.indexOf(code) !== -1 || status === 'connecting' || status === 'reconnecting') {
          stop(false);
          if (code === 'not_found' || code === 'seat_lost') forgetSession(roomCode || msg.code);
          setStatus('error', code);
          emit(msg);
          return;
        }
        emit(msg);
        return;
      }
      if (msg.t === 'state' && status !== 'connected') setStatus('connected', { code: roomCode, playerId: playerId });
      emit(msg);
    };

    sock.onclose = function () {
      if (ws !== sock) return;
      ws = null;
      if (!wantOpen) { setStatus('closed'); return; }
      const wasConnected = everOpened;
      if (!wasConnected) {
        // соединение не установилось — попробуем ещё
        scheduleReconnect();
      } else {
        setStatus('reconnecting');
        scheduleReconnect();
      }
    };

    sock.onerror = function () { /* onclose придёт следом */ };
  }

  /* --- Публичный API --- */

  function init(h) {
    handlers.onMessage = h && h.onMessage ? h.onMessage : null;
    handlers.onStatus = h && h.onStatus ? h.onStatus : null;
  }

  /* Создать комнату (code = null) или войти в комнату по коду */
  function connect(opts) {
    close();
    opts = opts || {};
    roomCode = opts.code ? String(opts.code) : '';
    token = opts.token ? String(opts.token) : '';
    playerId = 0;
    mode = opts.code ? 'join' : 'create';
    if (!opts.code) roomCode = '';
    everOpened = false;
    attempt = 0;
    wantOpen = true;
    openSocket();
  }

  /* После обрыва — попробовать подключиться немедленно */
  function reconnectNow() {
    if (!wantOpen || ws) return;
    clearReconnect();
    openSocket();
  }

  function send(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (err) { return false; }
  }

  function stop(notify) {
    wantOpen = false;
    clearReconnect();
    const old = ws;
    ws = null;
    if (old) {
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      const oc = old.onclose;
      old.onclose = null;
      try { old.close(1000, 'bye'); } catch (err) { /* ignore */ }
      void oc;
    }
    if (notify !== false) setStatus('closed');
  }

  function close() {
    stop(true);
  }

  function isOpen() {
    return !!(ws && ws.readyState === 1 && status === 'connected');
  }

  window.SBNet = {
    init: init,
    connect: connect,
    reconnectNow: reconnectNow,
    send: send,
    close: close,
    isOpen: isOpen,
    available: available,
    getSaved: getSaved,
    saveSession: saveSession,
    forgetSession: forgetSession,
    get status() { return status; },
    get code() { return roomCode; },
    get token() { return token; },
    get playerId() { return playerId; }
  };
})();
