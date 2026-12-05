/* Mi Note — Motor avanzado BLE Huion X10 (pure ESM, zero deps).
 *
 * Diagnóstico del timeout en el primer cambio a Modo Agenda (LED azul):
 * 1) Concurrencia GATT: en x10-ble.js, send() no serializa escrituras; enableNoteLive(),
 *    respuestas 0x82 desde _onData y lecturas auxiliares (batería/MTU) pueden colisionar
 *    causando GATT_BUSY o pérdida silenciosa en Android.
 * 2) Handshake 0x81 sin cola ni reintento: si 0x81 se envía antes de que Android termine
 *    de estabilizar CCCD tras startNotifications(), el desafío 0x81 se pierde y la sesión
 *    queda indefinidamente en agenda-pendiente.
 * 3) Desconexiones silenciosas: sin watchdog, un corte RF sin gattserverdisconnected
 *    congela la sesión y pierde puntos si no existe buffer circular no destructivo.
 *
 * Seguridad de protocolo:
 * - Solo permite comandos validados de Modo Agenda / lectura no destructiva.
 * - NUNCA envía 0x8B (DELETE_PAGE), 0x8C (CLEAR_CACHE) ni comandos inventados.
 */

export const X10_BLE_STATES = Object.freeze({
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  HANDSHAKING: 'handshaking',
  AGENDA_READY: 'agenda_ready',
  SYNCING: 'syncing',
  RECONNECTING: 'reconnecting',
  SILENT_DISCONNECT: 'silent_disconnect',
  ERROR: 'error'
});

export const X10_VALID_STATE_LIST = Object.freeze(Object.values(X10_BLE_STATES));

export const X10_FORBIDDEN_OPCODES = Object.freeze(new Set([
  0x8b, // DELETE_PAGE (destructivo)
  0x8c  // CLEAR_CACHE (destructivo)
]));

export const X10_ALLOWED_AGENDA_OPCODES = Object.freeze(new Set([
  0x81, // Challenge request
  0x82, // Challenge response / auth status
  0x83, // PIN auth (lectura protegida)
  0x85, // Page count / index (solo lectura)
  0x86, // Page packet count (solo lectura)
  0x88, // Retransmit single offline packet (solo lectura)
  0x8d, // ONLINE_DATA enable
  0x91, // Device name / info
  0x95, // Physical dimensions
  0x96  // Agenda configuration
]));

const VALID_TRANSITIONS = Object.freeze({
  [X10_BLE_STATES.DISCONNECTED]: new Set([
    X10_BLE_STATES.CONNECTING,
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.CONNECTING]: new Set([
    X10_BLE_STATES.HANDSHAKING,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.HANDSHAKING]: new Set([
    X10_BLE_STATES.AGENDA_READY,
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.SILENT_DISCONNECT,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.AGENDA_READY]: new Set([
    X10_BLE_STATES.SYNCING,
    X10_BLE_STATES.HANDSHAKING,
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.SILENT_DISCONNECT,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.SYNCING]: new Set([
    X10_BLE_STATES.AGENDA_READY,
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.SILENT_DISCONNECT,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.RECONNECTING]: new Set([
    X10_BLE_STATES.CONNECTING,
    X10_BLE_STATES.HANDSHAKING,
    X10_BLE_STATES.AGENDA_READY,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.SILENT_DISCONNECT]: new Set([
    X10_BLE_STATES.RECONNECTING,
    X10_BLE_STATES.CONNECTING,
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.ERROR
  ]),
  [X10_BLE_STATES.ERROR]: new Set([
    X10_BLE_STATES.DISCONNECTED,
    X10_BLE_STATES.CONNECTING,
    X10_BLE_STATES.RECONNECTING
  ])
});

const ACTIVE_WATCHDOG_STATES = new Set([
  X10_BLE_STATES.HANDSHAKING,
  X10_BLE_STATES.AGENDA_READY,
  X10_BLE_STATES.SYNCING
]);

const BUFFERING_STATES = new Set([
  X10_BLE_STATES.RECONNECTING,
  X10_BLE_STATES.SILENT_DISCONNECT,
  X10_BLE_STATES.CONNECTING,
  X10_BLE_STATES.HANDSHAKING
]);

function extractOpcode(frameOrOp) {
  if (typeof frameOrOp === 'number') return frameOrOp & 0xff;
  if (frameOrOp instanceof Uint8Array || Array.isArray(frameOrOp)) {
    if (frameOrOp.length < 2 || frameOrOp[0] !== 0xcd) {
      throw new Error('Trama X10 inválida: cabecera 0xCD requerida.');
    }
    return frameOrOp[1] & 0xff;
  }
  throw new Error('Comando X10 inválido: se esperaba opcode o Uint8Array.');
}

export function assertSafeCommand(frameOrOp) {
  const op = extractOpcode(frameOrOp);
  const hex = '0x' + op.toString(16).padStart(2, '0');
  if (X10_FORBIDDEN_OPCODES.has(op)) {
    throw new Error(`Comando destructivo bloqueado (${hex}): prohibido enviar 0x8B/0x8C.`);
  }
  if (!X10_ALLOWED_AGENDA_OPCODES.has(op)) {
    throw new Error(`Comando no validado bloqueado (${hex}): solo se permiten opcodes seguros de Modo Agenda.`);
  }
  return op;
}

export function buildAgendaFrame(op, a = 0, b = 0, c = 0, d = 0) {
  const safeOp = assertSafeCommand(op);
  return new Uint8Array([0xcd, safeOp, 0x08, a & 0xff, b & 0xff, c & 0xff, d & 0xff, 0xed]);
}

export function computeAgendaChallengeResponse(a, v, c) {
  return buildAgendaFrame(
    0x82,
    ((a + v) * 4) % 255,
    ((v + c) * 4) % 255,
    ((c + 10) * 4) % 255,
    0
  );
}

export const AGENDA_HANDSHAKE_FRAMES = Object.freeze([
  Object.freeze({ op: 0x95, args: [0, 0, 0, 0], label: 'dimensions' }),
  Object.freeze({ op: 0x96, args: [1, 3, 0, 0], label: 'config_1_3' }),
  Object.freeze({ op: 0x96, args: [3, 2, 0, 0], label: 'config_3_2' }),
  Object.freeze({ op: 0x91, args: [0, 0, 0, 0], label: 'device_name' }),
  Object.freeze({ op: 0x8d, args: [1, 0, 0, 0], label: 'online_enable' }),
  Object.freeze({ op: 0x81, args: [0, 0, 0, 0], label: 'challenge' })
]);

export class X10ConnectionStateMachine {
  constructor({ initialState = X10_BLE_STATES.DISCONNECTED, now = () => Date.now(), maxHistory = 64 } = {}) {
    if (!X10_VALID_STATE_LIST.includes(initialState)) {
      throw new Error(`Estado inicial BLE inválido: ${initialState}`);
    }
    this._state = initialState;
    this._now = now;
    this._maxHistory = maxHistory;
    this._listeners = new Set();
    this._history = [{ from: null, to: initialState, reason: 'init', at: this._now(), meta: null }];
  }

  get state() {
    return this._state;
  }

  canTransition(nextState) {
    if (!X10_VALID_STATE_LIST.includes(nextState)) return false;
    if (nextState === this._state) return false;
    return VALID_TRANSITIONS[this._state]?.has(nextState) || false;
  }

  transition(nextState, reason = '', meta = null) {
    if (!X10_VALID_STATE_LIST.includes(nextState)) {
      throw new Error(`Estado BLE desconocido: ${nextState}`);
    }
    if (nextState === this._state) {
      return { changed: false, from: this._state, to: nextState, reason, at: this._now(), meta };
    }
    if (!this.canTransition(nextState)) {
      throw new Error(`Transición BLE inválida: ${this._state} -> ${nextState}`);
    }
    const event = {
      changed: true,
      from: this._state,
      to: nextState,
      reason: String(reason || ''),
      at: this._now(),
      meta: meta ? { ...meta } : null
    };
    this._state = nextState;
    this._history.push(event);
    if (this._history.length > this._maxHistory) {
      this._history.shift();
    }
    for (const listener of this._listeners) {
      try {
        listener(event);
      } catch {
        // Los observadores nunca deben corromper la máquina de estados.
      }
    }
    return event;
  }

  onChange(listener) {
    if (typeof listener !== 'function') {
      throw new Error('Se requiere una función listener para onChange.');
    }
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  getHistory() {
    return this._history.map(item => ({ ...item, meta: item.meta ? { ...item.meta } : null }));
  }
}

export class X10CommandQueue {
  constructor({
    sender,
    now = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    baseDelayMs = 60,
    maxDelayMs = 1500,
    backoffFactor = 2,
    defaultMaxRetries = 2,
    interCommandDelayMs = 20,
    onCommandMetric = null
  } = {}) {
    if (typeof sender !== 'function') {
      throw new Error('X10CommandQueue requiere una función sender(bytes).');
    }
    this._sender = sender;
    this._now = now;
    this._sleep = sleep;
    this._baseDelayMs = Math.max(0, baseDelayMs);
    this._maxDelayMs = Math.max(this._baseDelayMs, maxDelayMs);
    this._backoffFactor = Math.max(1, backoffFactor);
    this._defaultMaxRetries = Math.max(0, defaultMaxRetries);
    this._interCommandDelayMs = Math.max(0, interCommandDelayMs);
    this._onCommandMetric = onCommandMetric;

    this._queue = [];
    this._running = false;
    this._exclusiveScope = null;
    this._seq = 0;
  }

  get depth() {
    return this._queue.length;
  }

  get busy() {
    return this._running;
  }

  get exclusiveScope() {
    return this._exclusiveScope;
  }

  setExclusiveScope(scope) {
    this._exclusiveScope = scope || null;
  }

  computeBackoffMs(attempt) {
    if (attempt <= 0) return 0;
    const raw = this._baseDelayMs * Math.pow(this._backoffFactor, attempt - 1);
    return Math.min(this._maxDelayMs, Math.round(raw));
  }

  enqueue(bytes, options = {}) {
    let frame;
    let op;
    try {
      frame = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      op = assertSafeCommand(frame);
    } catch (err) {
      return Promise.reject(err);
    }
    const scope = options.scope || 'agenda';

    if (this._exclusiveScope && scope !== this._exclusiveScope && !options.bypassScope) {
      return Promise.reject(
        new Error(`Comando 0x${op.toString(16)} incompatible durante alcance exclusivo "${this._exclusiveScope}".`)
      );
    }

    if (options.dedupeKey) {
      const existing = this._queue.find(item => item.dedupeKey === options.dedupeKey);
      if (existing) {
        return existing.promise;
      }
    }

    const id = ++this._seq;
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    const entry = {
      id,
      op,
      frame: new Uint8Array(frame),
      scope,
      label: options.label || `0x${op.toString(16).padStart(2, '0')}`,
      dedupeKey: options.dedupeKey || null,
      maxRetries: Number.isInteger(options.maxRetries) ? Math.max(0, options.maxRetries) : this._defaultMaxRetries,
      postDelayMs: Number.isInteger(options.postDelayMs) ? Math.max(0, options.postDelayMs) : this._interCommandDelayMs,
      enqueuedAt: this._now(),
      resolve: resolveFn,
      reject: rejectFn,
      promise
    };

    this._queue.push(entry);
    void this._drain();
    return promise;
  }

  clear(reason = 'Cola BLE cancelada') {
    const err = new Error(reason);
    const pending = this._queue.splice(0, this._queue.length);
    for (const item of pending) {
      item.reject(err);
    }
  }

  async _drain() {
    if (this._running) return;
    this._running = true;
    try {
      while (this._queue.length > 0) {
        const entry = this._queue.shift();
        await this._executeEntry(entry);
      }
    } finally {
      this._running = false;
    }
  }

  async _executeEntry(entry) {
    let lastError = null;
    const maxAttempts = entry.maxRetries + 1;
    const delaysUsed = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) {
        const delayMs = this.computeBackoffMs(attempt - 1);
        delaysUsed.push(delayMs);
        if (delayMs > 0) {
          await this._sleep(delayMs);
        }
      }

      const startedAt = this._now();
      try {
        const result = await this._sender(entry.frame, {
          op: entry.op,
          attempt,
          label: entry.label,
          scope: entry.scope
        });
        const finishedAt = this._now();
        const latencyMs = Math.max(0, finishedAt - startedAt);
        this._onCommandMetric?.({
          ok: true,
          op: entry.op,
          label: entry.label,
          attempts: attempt,
          delaysUsed,
          latencyMs,
          at: finishedAt
        });
        if (entry.postDelayMs > 0 && this._queue.length > 0) {
          await this._sleep(entry.postDelayMs);
        }
        entry.resolve({
          ok: true,
          op: entry.op,
          attempts: attempt,
          delaysUsed,
          latencyMs,
          result
        });
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        this._onCommandMetric?.({
          ok: false,
          op: entry.op,
          label: entry.label,
          attempts: attempt,
          delaysUsed,
          error: lastError.message,
          at: this._now()
        });
      }
    }

    entry.reject(lastError || new Error(`Fallo al enviar comando 0x${entry.op.toString(16)}`));
  }
}

export class X10SilentDisconnectWatchdog {
  constructor({
    silenceTimeoutMs = 15000,
    checkIntervalMs = 2000,
    now = () => Date.now(),
    setIntervalFn = (fn, ms) => setInterval(fn, ms),
    clearIntervalFn = id => clearInterval(id),
    isActive = () => true,
    onSilentDisconnect = () => {}
  } = {}) {
    this._silenceTimeoutMs = Math.max(100, silenceTimeoutMs);
    this._checkIntervalMs = Math.max(50, checkIntervalMs);
    this._now = now;
    this._setInterval = setIntervalFn;
    this._clearInterval = clearIntervalFn;
    this._isActive = isActive;
    this._onSilentDisconnect = onSilentDisconnect;

    this._timer = null;
    this._lastActivityAt = null;
    this._triggered = false;
  }

  get lastActivityAt() {
    return this._lastActivityAt;
  }

  get running() {
    return this._timer !== null;
  }

  start(at = this._now()) {
    this._lastActivityAt = at;
    this._triggered = false;
    if (this._timer !== null) return;
    this._timer = this._setInterval(() => {
      this.check();
    }, this._checkIntervalMs);
  }

  stop() {
    if (this._timer !== null) {
      this._clearInterval(this._timer);
      this._timer = null;
    }
    this._triggered = false;
  }

  touch(at = this._now()) {
    this._lastActivityAt = at;
    this._triggered = false;
  }

  check(at = this._now()) {
    if (!this._isActive()) return false;
    if (this._lastActivityAt === null) {
      this._lastActivityAt = at;
      return false;
    }
    const silentForMs = Math.max(0, at - this._lastActivityAt);
    if (silentForMs >= this._silenceTimeoutMs && !this._triggered) {
      this._triggered = true;
      this._onSilentDisconnect({
        silentForMs,
        lastActivityAt: this._lastActivityAt,
        detectedAt: at
      });
      return true;
    }
    return false;
  }
}

export class X10PointRingBuffer {
  constructor(capacity = 4096) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('La capacidad del ring buffer debe ser un entero positivo.');
    }
    this._capacity = capacity;
    this._buffer = new Array(capacity);
    this._head = 0;
    this._size = 0;
    this._totalPushed = 0;
    this._totalDrained = 0;
    this._overwritten = 0;
  }

  get capacity() {
    return this._capacity;
  }

  get size() {
    return this._size;
  }

  push(rawPoint) {
    if (!rawPoint || typeof rawPoint !== 'object') {
      throw new Error('Punto X10 inválido para el ring buffer.');
    }
    // Copia superficial congelada: preserva coordenadas y presión originales intactas.
    const preserved = Object.freeze({ ...rawPoint });
    const tail = (this._head + this._size) % this._capacity;
    if (this._size === this._capacity) {
      this._buffer[this._head] = preserved;
      this._head = (this._head + 1) % this._capacity;
      this._overwritten++;
    } else {
      this._buffer[tail] = preserved;
      this._size++;
    }
    this._totalPushed++;
    return preserved;
  }

  peekAll() {
    const out = new Array(this._size);
    for (let i = 0; i < this._size; i++) {
      out[i] = this._buffer[(this._head + i) % this._capacity];
    }
    return out;
  }

  drain(maxCount = this._size) {
    const count = Math.min(this._size, Math.max(0, Number.isInteger(maxCount) ? maxCount : this._size));
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const idx = (this._head + i) % this._capacity;
      out[i] = this._buffer[idx];
      this._buffer[idx] = undefined;
    }
    this._head = (this._head + count) % this._capacity;
    this._size -= count;
    this._totalDrained += count;
    if (this._size === 0) this._head = 0;
    return out;
  }

  clear() {
    this._buffer.fill(undefined);
    this._head = 0;
    this._size = 0;
  }

  stats() {
    return {
      size: this._size,
      capacity: this._capacity,
      totalPushed: this._totalPushed,
      totalDrained: this._totalDrained,
      overwritten: this._overwritten
    };
  }
}

function percentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const idx = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return sortedValues[idx];
}

export class X10DiagnosticsAggregator {
  constructor({ now = () => Date.now(), latencyWindow = 100, rateWindowMs = 2000, maxErrors = 20 } = {}) {
    this._now = now;
    this._latencyWindow = Math.max(10, latencyWindow);
    this._rateWindowMs = Math.max(250, rateWindowMs);
    this._maxErrors = Math.max(1, maxErrors);

    this._state = X10_BLE_STATES.DISCONNECTED;
    this._rssi = null;
    this._rssiUpdatedAt = null;
    this._battery = null;
    this._latencies = [];
    this._packetTimestamps = [];
    this._packetsReceived = 0;
    this._errors = [];
    this._errorCount = 0;
    this._reconnectCount = 0;
    this._silentDisconnectCount = 0;
    this._handshakeAttempts = 0;
    this._handshakeRecoveries = 0;
    this._syncState = 'idle';
    this._syncMeta = null;
    this._lastPacketAt = null;
  }

  setState(state) {
    this._state = state;
  }

  recordRssi(rssi, at = this._now()) {
    if (typeof rssi === 'number' && Number.isFinite(rssi)) {
      this._rssi = rssi;
      this._rssiUpdatedAt = at;
    }
  }

  recordBattery(level, { source = 'gatt-2a19', at = this._now() } = {}) {
    if (Number.isInteger(level) && level >= 0 && level <= 100) {
      this._battery = { level, source, updatedAt: at };
    }
  }

  recordLatency(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return;
    this._latencies.push(ms);
    if (this._latencies.length > this._latencyWindow) {
      this._latencies.shift();
    }
  }

  recordPacket(count = 1, at = this._now()) {
    const n = Math.max(1, Number.isInteger(count) ? count : 1);
    this._packetsReceived += n;
    this._lastPacketAt = at;
    for (let i = 0; i < n; i++) {
      this._packetTimestamps.push(at);
    }
    this._pruneRateWindow(at);
  }

  recordError(message, code = 'ble_error', at = this._now()) {
    this._errorCount++;
    this._errors.push({ code, message: String(message || 'Error BLE'), at });
    if (this._errors.length > this._maxErrors) {
      this._errors.shift();
    }
  }

  recordReconnect() {
    this._reconnectCount++;
  }

  recordSilentDisconnect() {
    this._silentDisconnectCount++;
  }

  recordHandshakeAttempt({ recovery = false } = {}) {
    this._handshakeAttempts++;
    if (recovery) this._handshakeRecoveries++;
  }

  setSyncState(syncState, meta = null) {
    this._syncState = String(syncState || 'idle');
    this._syncMeta = meta ? { ...meta } : null;
  }

  _pruneRateWindow(nowMs) {
    const cutoff = nowMs - this._rateWindowMs;
    while (this._packetTimestamps.length > 0 && this._packetTimestamps[0] < cutoff) {
      this._packetTimestamps.shift();
    }
  }

  snapshot({ queueDepth = 0, ringBuffer = null, now = this._now() } = {}) {
    this._pruneRateWindow(now);
    const sorted = [...this._latencies].sort((a, b) => a - b);
    const hz = Number(((this._packetTimestamps.length * 1000) / this._rateWindowMs).toFixed(1));
    return {
      state: this._state,
      rssi: this._rssi,
      rssiUpdatedAt: this._rssiUpdatedAt,
      battery: this._battery ? { ...this._battery } : null,
      latency: {
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        lastMs: this._latencies.length ? this._latencies[this._latencies.length - 1] : null,
        samples: this._latencies.length
      },
      packetsReceived: this._packetsReceived,
      hz,
      errors: this._errorCount,
      recentErrors: this._errors.map(e => ({ ...e })),
      reconnectCount: this._reconnectCount,
      silentDisconnectCount: this._silentDisconnectCount,
      handshakeAttempts: this._handshakeAttempts,
      handshakeRecoveries: this._handshakeRecoveries,
      syncState: this._syncState,
      syncMeta: this._syncMeta ? { ...this._syncMeta } : null,
      queueDepth,
      ringBuffer: ringBuffer ? { ...ringBuffer } : null,
      lastPacketAt: this._lastPacketAt,
      timestamp: now
    };
  }
}

export class X10BleEngine {
  constructor({
    transport,
    now = () => Date.now(),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = id => clearTimeout(id),
    setIntervalFn = (fn, ms) => setInterval(fn, ms),
    clearIntervalFn = id => clearInterval(id),
    notifySettleMs = 80,
    handshakeTimeoutMs = 2500,
    maxHandshakeAttempts = 3,
    handshakeBackoffBaseMs = 150,
    silenceTimeoutMs = 15000,
    watchdogIntervalMs = 2000,
    pointBufferCapacity = 4096,
    queueOptions = {},
    onEvent = null
  } = {}) {
    if (!transport || typeof transport.send !== 'function') {
      throw new Error('X10BleEngine requiere transport.send(bytes).');
    }

    this._transport = transport;
    this._now = now;
    this._sleep = sleep;
    this._setTimeout = setTimeoutFn;
    this._clearTimeout = clearTimeoutFn;
    this._notifySettleMs = Math.max(0, notifySettleMs);
    this._handshakeTimeoutMs = Math.max(50, handshakeTimeoutMs);
    this._maxHandshakeAttempts = Math.max(1, maxHandshakeAttempts);
    this._handshakeBackoffBaseMs = Math.max(0, handshakeBackoffBaseMs);
    this._onEvent = onEvent;

    this.stateMachine = new X10ConnectionStateMachine({ now });
    this.diagnostics = new X10DiagnosticsAggregator({ now });
    this.pointBuffer = new X10PointRingBuffer(pointBufferCapacity);
    this.commandQueue = new X10CommandQueue({
      sender: (bytes, ctx) => this._transport.send(bytes, ctx),
      now,
      sleep,
      ...queueOptions,
      onCommandMetric: metric => {
        if (metric.ok) {
          this.diagnostics.recordLatency(metric.latencyMs);
        } else {
          this.diagnostics.recordError(metric.error, 'command_send');
        }
      }
    });

    this.watchdog = new X10SilentDisconnectWatchdog({
      silenceTimeoutMs,
      checkIntervalMs: watchdogIntervalMs,
      now,
      setIntervalFn,
      clearIntervalFn,
      isActive: () => ACTIVE_WATCHDOG_STATES.has(this.stateMachine.state),
      onSilentDisconnect: detail => this._handleSilentDisconnect(detail)
    });

    this._pendingAuth = null;
    this._activeHandshakePromise = null;
    this._limits = { maxX: 28200, maxY: 37400, maxPressure: 8191 };

    this.stateMachine.onChange(evt => {
      this.diagnostics.setState(evt.to);
      this._onEvent?.({ type: 'state', ...evt });
    });
  }

  get state() {
    return this.stateMachine.state;
  }

  get limits() {
    return { ...this._limits };
  }

  beginConnect(reason = 'connect_requested') {
    const next = this.state === X10_BLE_STATES.RECONNECTING
      ? X10_BLE_STATES.CONNECTING
      : X10_BLE_STATES.CONNECTING;
    return this.stateMachine.transition(next, reason);
  }

  async startAgendaHandshake({ refreshOnRetry = true } = {}) {
    if (this._activeHandshakePromise) {
      return this._activeHandshakePromise;
    }

    const run = async () => {
      if (this.state !== X10_BLE_STATES.HANDSHAKING) {
        if (this.state === X10_BLE_STATES.DISCONNECTED) {
          this.stateMachine.transition(X10_BLE_STATES.CONNECTING, 'auto_connect_before_handshake');
        }
        this.stateMachine.transition(X10_BLE_STATES.HANDSHAKING, 'agenda_handshake_start');
      }

      this.watchdog.start();
      let lastError = null;

      for (let attempt = 1; attempt <= this._maxHandshakeAttempts; attempt++) {
        const isRecovery = attempt > 1;
        this.diagnostics.recordHandshakeAttempt({ recovery: isRecovery });

        if (isRecovery) {
          const backoffMs = this._handshakeBackoffBaseMs * Math.pow(2, attempt - 2);
          if (backoffMs > 0) await this._sleep(backoffMs);
          if (refreshOnRetry && typeof this._transport.refreshNotifications === 'function') {
            try {
              await this._transport.refreshNotifications();
            } catch (err) {
              this.diagnostics.recordError(err?.message || String(err), 'refresh_notifications');
            }
          }
        }

        if (this._notifySettleMs > 0) {
          await this._sleep(this._notifySettleMs);
        }

        const authPromise = this._waitForAuth(this._handshakeTimeoutMs);
        try {
          for (const step of AGENDA_HANDSHAKE_FRAMES) {
            const frame = buildAgendaFrame(step.op, ...step.args);
            await this.commandQueue.enqueue(frame, {
              scope: 'handshake',
              label: step.label,
              dedupeKey: step.op === 0x81 ? 'handshake_0x81' : null
            });
          }

          const authResult = await authPromise;
          if (authResult.status === 1) {
            // Confirmar modo escritura en vivo tras autorización 0x82 = 1.
            await this.commandQueue.enqueue(buildAgendaFrame(0x8d, 1, 0, 0, 0), {
              scope: 'agenda',
              label: 'online_confirm'
            });
            if (this.state === X10_BLE_STATES.HANDSHAKING) {
              this.stateMachine.transition(X10_BLE_STATES.AGENDA_READY, 'agenda_authorized', {
                attempt,
                recovered: isRecovery
              });
            }
            this.watchdog.touch();
            return { ok: true, attempt, recovered: isRecovery, limits: this.limits };
          }

          // Rechazo explícito o solicitud de PIN: no reintentar ciegamente.
          const rejectReason = authResult.status === 2
            ? 'La X10 solicita PIN para escribir en Modo Agenda.'
            : `La X10 rechazó el Modo Agenda (estado ${authResult.status}).`;
          const err = new Error(rejectReason);
          err.code = authResult.status === 2 ? 'pin_required' : 'agenda_rejected';
          throw err;
        } catch (err) {
          this._cancelPendingAuth();
          lastError = err instanceof Error ? err : new Error(String(err));
          this.diagnostics.recordError(lastError.message, lastError.code || 'handshake_timeout');
          if (lastError.code === 'pin_required' || lastError.code === 'agenda_rejected') {
            break;
          }
        }
      }

      if (this.stateMachine.canTransition(X10_BLE_STATES.ERROR)) {
        this.stateMachine.transition(X10_BLE_STATES.ERROR, lastError?.message || 'handshake_failed');
      }
      throw lastError || new Error('Timeout al activar Modo Agenda.');
    };

    this._activeHandshakePromise = run().finally(() => {
      this._activeHandshakePromise = null;
    });
    return this._activeHandshakePromise;
  }

  _waitForAuth(timeoutMs) {
    this._cancelPendingAuth();
    return new Promise((resolve, reject) => {
      const timer = this._setTimeout(() => {
        this._pendingAuth = null;
        const err = new Error(`Timeout de handshake Modo Agenda (${timeoutMs} ms).`);
        err.code = 'handshake_timeout';
        reject(err);
      }, timeoutMs);

      this._pendingAuth = {
        resolve: val => {
          this._clearTimeout(timer);
          this._pendingAuth = null;
          resolve(val);
        },
        reject: err => {
          this._clearTimeout(timer);
          this._pendingAuth = null;
          reject(err);
        },
        timer
      };
    });
  }

  _cancelPendingAuth() {
    if (this._pendingAuth) {
      this._clearTimeout(this._pendingAuth.timer);
      this._pendingAuth = null;
    }
  }

  handleIncomingFrame(rawBytes, at = this._now()) {
    const b = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    if (!b.length) return { handled: false };

    this.watchdog.touch(at);
    this.diagnostics.recordPacket(1, at);

    if (b.length < 3 || b[0] !== 0xcd) {
      return { handled: false, kind: 'non_protocol' };
    }

    const op = b[1];

    // Desafío 0x81 -> encolar respuesta 0x82 serializada (evita colisión GATT).
    if (op === 0x81 && b.length >= 6) {
      const reply = computeAgendaChallengeResponse(b[3], b[4], b[5]);
      void this.commandQueue
        .enqueue(reply, { scope: 'handshake', label: 'challenge_reply_0x82', dedupeKey: 'challenge_reply_0x82' })
        .catch(err => this.diagnostics.recordError(err?.message || String(err), 'challenge_reply'));
      return { handled: true, kind: 'challenge', op };
    }

    // Respuesta de autorización 0x82.
    if (op === 0x82 && b.length >= 4) {
      const status = b[3];
      if (this._pendingAuth) {
        this._pendingAuth.resolve({ status, at });
      }
      return { handled: true, kind: 'auth', op, status };
    }

    // Dimensiones físicas 0x95.
    if (op === 0x95 && b.length >= 11) {
      const maxX = b[3] | (b[4] << 8) | (b[5] << 16);
      const maxY = b[6] | (b[7] << 8) | (b[8] << 16);
      const maxPressure = (b[9] | (b[10] << 8)) || 8191;
      if (maxX >= 2000 && maxY >= 2000 && maxX <= 100000 && maxY <= 100000) {
        this._limits = { maxX, maxY, maxPressure };
      }
      return { handled: true, kind: 'limits', op, limits: this.limits };
    }

    return { handled: true, kind: 'frame', op };
  }

  ingestPenPoint(rawPoint, onDeliver = null, at = this._now()) {
    this.watchdog.touch(at);
    this.diagnostics.recordPacket(1, at);

    const shouldBuffer = BUFFERING_STATES.has(this.state) || typeof onDeliver !== 'function';
    if (shouldBuffer) {
      const stored = this.pointBuffer.push({ ...rawPoint, bufferedAt: at });
      return { delivered: false, buffered: true, point: stored, bufferSize: this.pointBuffer.size };
    }

    // Si hay puntos acumulados de una interrupción previa, entregarlos primero en orden FIFO.
    if (this.pointBuffer.size > 0) {
      this.flushBufferedPoints(onDeliver);
    }
    const frozen = Object.freeze({ ...rawPoint });
    onDeliver(frozen);
    return { delivered: true, buffered: false, point: frozen, bufferSize: this.pointBuffer.size };
  }

  flushBufferedPoints(onDeliver) {
    if (typeof onDeliver !== 'function') return 0;
    const points = this.pointBuffer.drain();
    for (const pt of points) {
      onDeliver(pt);
    }
    return points.length;
  }

  beginSync(meta = null) {
    this.stateMachine.transition(X10_BLE_STATES.SYNCING, 'offline_sync_start', meta);
    this.commandQueue.setExclusiveScope('sync');
    this.diagnostics.setSyncState('syncing', meta);
  }

  endSync({ ok = true, meta = null } = {}) {
    this.commandQueue.setExclusiveScope(null);
    this.diagnostics.setSyncState(ok ? 'completed' : 'error', meta);
    if (this.state === X10_BLE_STATES.SYNCING) {
      this.stateMachine.transition(X10_BLE_STATES.AGENDA_READY, ok ? 'offline_sync_done' : 'offline_sync_failed', meta);
    }
  }

  sendSafeCommand(bytes, options = {}) {
    return this.commandQueue.enqueue(bytes, options);
  }

  _handleSilentDisconnect(detail) {
    this.diagnostics.recordSilentDisconnect();
    this.diagnostics.recordError(
      `Desconexión silenciosa detectada tras ${detail.silentForMs} ms sin actividad.`,
      'silent_disconnect',
      detail.detectedAt
    );
    if (this.stateMachine.canTransition(X10_BLE_STATES.SILENT_DISCONNECT)) {
      this.stateMachine.transition(X10_BLE_STATES.SILENT_DISCONNECT, 'watchdog_silence', detail);
    }
    this._onEvent?.({ type: 'silent_disconnect', ...detail });
  }

  async reconnect({ handshake = true } = {}) {
    this.diagnostics.recordReconnect();
    this.commandQueue.setExclusiveScope(null);
    this.commandQueue.clear('Reconexión BLE en curso');
    this._cancelPendingAuth();

    if (this.state !== X10_BLE_STATES.RECONNECTING) {
      this.stateMachine.transition(X10_BLE_STATES.RECONNECTING, 'reconnect_started');
    }

    if (typeof this._transport.reconnect === 'function') {
      await this._transport.reconnect();
    }

    this.stateMachine.transition(X10_BLE_STATES.CONNECTING, 'reconnect_transport_ready');
    if (handshake) {
      return this.startAgendaHandshake();
    }
    return { ok: true, state: this.state };
  }

  disconnect(reason = 'user_disconnect') {
    this.watchdog.stop();
    this._cancelPendingAuth();
    this.commandQueue.setExclusiveScope(null);
    this.commandQueue.clear(reason);
    this.diagnostics.setSyncState('idle');
    if (this.state !== X10_BLE_STATES.DISCONNECTED && this.stateMachine.canTransition(X10_BLE_STATES.DISCONNECTED)) {
      this.stateMachine.transition(X10_BLE_STATES.DISCONNECTED, reason);
    }
  }

  getDiagnostics(now = this._now()) {
    return this.diagnostics.snapshot({
      queueDepth: this.commandQueue.depth,
      ringBuffer: this.pointBuffer.stats(),
      now
    });
  }
}

export function createX10BleEngine(options) {
  return new X10BleEngine(options);
}
