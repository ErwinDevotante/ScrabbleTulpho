import { useEffect, useState } from 'react';

// Native WebSocket client for Cloudflare Workers Durable Objects (/ws).
// Preserves the exact event/ack API used across the app with auto-reconnect and heartbeat.
class WSClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.listeners = new Map(); // event -> Set<fn>
    this.statusListeners = new Set();
    this.pendingAcks = new Map(); // id -> { resolve, timer }
    this.nextAckId = 1;
    this.reconnectDelay = 500;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.pongTimer = null;
    this.manualClose = false;
    this.status = 'connecting';
    this.connect();
    // Phones freeze sockets when locked or when they switch networks; check at once instead of showing a stale "Online".
    const wake = () => { if (document.visibilityState === 'visible') this.checkAlive(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
  }

  /** Ping now; if nothing answers within 5 s the socket is dead, so replace it. */
  checkAlive() {
    if (this.manualClose) return;
    if (!this.ws || this.ws.readyState > WebSocket.OPEN) { this.connect(); return; }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    try { this.ws.send('ping'); } catch { /* handled by the timer */ }
    if (!this.pongTimer) this.pongTimer = setTimeout(() => { this.disconnect(); this.connect(); }, 5000);
  }

  _url() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }

  _setStatus(next) {
    if (this.status === next) return;
    this.status = next;
    for (const fn of this.statusListeners) fn(next);
  }

  _dispatch(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch { /* ignore listener errors */ }
    }
  }

  connect() {
    this.manualClose = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this._setStatus('connecting');
    try {
      const ws = new WebSocket(this._url());
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.connected = true;
        this.reconnectDelay = 500;
        this._setStatus('connected');
        this._startPing();
        this._dispatch('connect');
      };

      ws.onmessage = (ev) => {
        clearTimeout(this.pongTimer); this.pongTimer = null; // any traffic proves the link is alive
        if (ev.data === 'pong') return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.ack !== undefined) {
          const entry = this.pendingAcks.get(msg.ack);
          if (entry) {
            clearTimeout(entry.timer);
            this.pendingAcks.delete(msg.ack);
            entry.resolve(msg.d || {});
          }
          return;
        }
        if (typeof msg.e === 'string') this._dispatch(msg.e, msg.d);
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        const wasConnected = this.connected;
        this.connected = false;
        this._stopPing();
        this._failPending();
        this._setStatus('offline');
        if (wasConnected) this._dispatch('disconnect');
        if (!this.manualClose) this._scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose always follows onerror in browsers
      };
    } catch {
      this._setStatus('offline');
      if (!this.manualClose) this._scheduleReconnect();
    }
  }

  disconnect() {
    this.manualClose = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this._stopPing();
    this._failPending();
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    this.connected = false;
    this._setStatus('offline');
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => this.checkAlive(), 25000);
  }

  _stopPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    clearTimeout(this.pongTimer);
    this.pongTimer = null;
  }

  _failPending() {
    for (const [id, entry] of this.pendingAcks) {
      clearTimeout(entry.timer);
      entry.resolve({ error: 'Connection lost. Reconnecting…' });
      this.pendingAcks.delete(id);
    }
  }

  _scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(3000, Math.round(this.reconnectDelay * 1.6));
    this.reconnectTimer = setTimeout(() => {
      this._setStatus('connecting');
      this.connect();
    }, delay);
  }

  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(fn);
  }

  off(event, fn) {
    this.listeners.get(event)?.delete(fn);
  }

  emit(event, payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try { this.ws.send(JSON.stringify({ e: event, d: payload })); } catch { /* ignore */ }
  }

  request(event, payload, timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        resolve({ error: 'Server did not respond.' });
        return;
      }
      const id = this.nextAckId++;
      const timer = setTimeout(() => {
        this.pendingAcks.delete(id);
        resolve({ error: 'Server did not respond.' });
      }, timeoutMs);
      this.pendingAcks.set(id, { resolve, timer });
      try {
        this.ws.send(JSON.stringify({ e: event, d: payload, id }));
      } catch {
        clearTimeout(timer);
        this.pendingAcks.delete(id);
        resolve({ error: 'Server did not respond.' });
      }
    });
  }
}

export const socket = new WSClient();

export function emit(event, payload) {
  return socket.request(event, payload, 8000);
}

/** 'connected' | 'connecting' | 'offline' */
export function useConnection() {
  const [status, setStatus] = useState(socket.status);
  useEffect(() => {
    setStatus(socket.status);
    socket.statusListeners.add(setStatus);
    return () => { socket.statusListeners.delete(setStatus); };
  }, []);
  return status;
}

/** Estimated server clock offset for countdowns. */
let offset = 0;
export function syncClock(serverNow) { if (serverNow) offset = serverNow - Date.now(); }
export function serverNow() { return Date.now() + offset; }

export function useNow(intervalMs = 250) {
  const [t, setT] = useState(serverNow());
  useEffect(() => { const id = setInterval(() => setT(serverNow()), intervalMs); return () => clearInterval(id); }, [intervalMs]);
  return t;
}

export const storage = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

export function fmtClock(ms) {
  const neg = ms < 0; const s = Math.ceil(Math.abs(ms) / 1000);
  return `${neg ? '-' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* iOS / unsupported */ }
}
