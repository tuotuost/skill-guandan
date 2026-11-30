/**
 * WebSocket client. Falls back to local/solo when server unavailable.
 */

export class NetClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.handlers = {};
    this.playerId = localStorage.getItem('gd-pid') || `p-${Math.random().toString(36).slice(2, 9)}`;
    localStorage.setItem('gd-pid', this.playerId);
    this.playerName = localStorage.getItem('gd-name') || `玩家${this.playerId.slice(-4)}`;
  }

  on(type, fn) {
    (this.handlers[type] ||= []).push(fn);
  }

  emit(type, data) {
    for (const fn of this.handlers[type] || []) fn(data);
  }

  connect(url) {
    return new Promise((resolve) => {
      try {
        const ws = new WebSocket(url);
        const timer = setTimeout(() => {
          try { ws.close(); } catch {}
          this.connected = false;
          resolve(false);
        }, 2000);

        ws.onopen = () => {
          clearTimeout(timer);
          this.ws = ws;
          this.connected = true;
          this.send({ type: 'hello', playerId: this.playerId, name: this.playerName });
          resolve(true);
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            this.emit(msg.type, msg);
            this.emit('message', msg);
          } catch {}
        };
        ws.onclose = () => {
          this.connected = false;
          this.emit('disconnect', {});
        };
        ws.onerror = () => {};
      } catch {
        resolve(false);
      }
    });
  }

  send(obj) {
    if (this.ws && this.connected) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  createRoom(goal = 'A') {
    this.send({ type: 'create_room', goal });
  }

  joinRoom(roomId) {
    this.send({ type: 'join_room', roomId: String(roomId) });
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

  dissolve() {
    this.send({ type: 'dissolve' });
  }
}

export function defaultWsUrl() {
  const loc = window.location;
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  // Same host, port 3080 for dedicated server, or same port if served by game server
  if (loc.port === '3080' || loc.port === '') {
    return `${proto}//${loc.hostname}:${loc.port || 3080}`;
  }
  return `${proto}//${loc.hostname}:3080`;
}
