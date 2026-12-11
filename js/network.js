/**
 * WebSocket client with a mobile-friendly session resume.
 *
 * A phone that locks its screen, switches Wi-Fi or backgrounds the browser often
 * drops the socket for a few seconds. The playerId lives in localStorage, so the
 * server can keep the seat during a grace window and re-attach the same socket
 * when this client reconnects. Game actions tapped while offline are queued and
 * flushed on reconnect (with an expiry so a stale move is never replayed).
 */

const RECONNECT_DELAYS_MS = [800, 1500, 2500, 4000, 5000];
const QUEUEABLE_TYPES = new Set(['game_action']);
const QUEUE_TTL_MS = 20000;
const QUEUE_LIMIT = 20;

export class NetClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.handlers = {};
    this.playerId = localStorage.getItem('gd-pid') || `p-${Math.random().toString(36).slice(2, 9)}`;
    localStorage.setItem('gd-pid', this.playerId);
    this.playerName = localStorage.getItem('gd-name') || `玩家${this.playerId.slice(-4)}`;

    this.url = null;
    this.autoReconnect = false;
    this.everConnected = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.pending = [];
    this.closing = false;

    // Wake up immediately when a phone is unlocked or the network comes back.
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.retryNow();
      });
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', () => this.retryNow());
    }
  }

  on(type, fn) {
    (this.handlers[type] ||= []).push(fn);
  }

  emit(type, data) {
    for (const fn of this.handlers[type] || []) fn(data);
  }

  /** Initial connection resolves true/false; later drops are healed automatically. */
  connect(url, {auto = true} = {}) {
    this.url = url;
    this.autoReconnect = auto;
    this.closing = false;
    return this.openSocket();
  }

  openSocket() {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      try {
        const ws = new WebSocket(this.url);
        const timer = setTimeout(() => {
          try { ws.close(); } catch {}
          this.connected = false;
          finish(false);
        }, 2500);

        ws.onopen = () => {
          clearTimeout(timer);
          this.ws = ws;
          this.connected = true;
          const resumed = this.everConnected;
          this.everConnected = true;
          this.reconnectAttempt = 0;
          // hello re-registers this playerId; the server restores the seat if it is
          // still inside the reconnect grace window.
          this.sendRaw({type: 'hello', playerId: this.playerId, name: this.playerName, resume: resumed});
          this.flushPending();
          if (resumed) this.emit('reconnected', {playerId: this.playerId});
          finish(true);
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            this.emit(msg.type, msg);
            this.emit('message', msg);
          } catch {}
        };
        ws.onclose = () => {
          clearTimeout(timer);
          // A newer socket already owns this playerId (e.g. duplicate tab).
          if (this.ws && this.ws !== ws && this.ws.readyState === 1) {
            finish(false);
            return;
          }
          if (this.ws === ws) this.ws = null;
          this.connected = false;
          this.emit('disconnect', {});
          finish(false);
          if (this.autoReconnect && this.everConnected && !this.closing) this.scheduleReconnect();
        };
        ws.onerror = () => {};
      } catch {
        finish(false);
        if (this.autoReconnect && this.everConnected && !this.closing) this.scheduleReconnect();
      }
    });
  }

  scheduleReconnect() {
    if (this.connected || this.reconnectTimer || this.closing) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.reconnectAttempt++;
    this.emit('reconnecting', {attempt: this.reconnectAttempt, delay});
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.connected || this.closing) return;
      void this.openSocket();
    }, delay);
  }

  /** Skip the backoff when the phone wakes up or the network returns. */
  retryNow() {
    if (this.connected || this.closing || !this.everConnected || !this.autoReconnect) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.openSocket();
  }

  sendRaw(obj) {
    if (this.ws && this.connected && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  send(obj) {
    if (this.sendRaw(obj)) return;
    // Only short-lived game moves are worth replaying; never queue hello/list_rooms.
    if (QUEUEABLE_TYPES.has(obj.type)) {
      this.pending.push({obj, at: Date.now()});
      if (this.pending.length > QUEUE_LIMIT) this.pending.shift();
    }
  }

  flushPending() {
    const now = Date.now();
    const fresh = this.pending.filter(item => now - item.at < QUEUE_TTL_MS);
    this.pending = [];
    for (const item of fresh) this.sendRaw(item.obj);
  }

  createRoom(goal = 'A') {
    // The name can be edited after `hello`; send it with the action so the server
    // registers the current nickname instead of the one from socket open.
    this.send({ type: 'create_room', goal, name: this.playerName });
  }

  joinRoom(roomId) {
    this.send({ type: 'join_room', roomId: String(roomId), name: this.playerName });
  }

  listRooms() {
    this.send({ type: 'list_rooms' });
  }

  addBot() {
    this.send({ type: 'add_bot' });
  }

  startGame() {
    this.send({ type: 'start_game' });
  }

  gameAction(action, payload) {
    this.send({ type: 'game_action', action, ...payload });
  }

  leaveRoom() {
    this.send({ type: 'leave_room' });
  }

  rematch() {
    this.send({ type: 'rematch' });
  }

  /** 过A总结算的「再来一局」：整局从头开始，不走四家继续准备流程。 */
  newMatch() {
    this.send({ type: 'new_match' });
  }

  dissolve() {
    this.send({ type: 'dissolve' });
  }
}

export function defaultWsUrl() {
  const loc = window.location;
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  // The game server serves the page and the WebSocket on the very same port.
  // Using the page's own host works for localhost:3080, a LAN IP:3080 and a
  // reverse-proxied public https:// domain (where :3080 must NOT be appended).
  return `${proto}//${loc.host}`;
}
