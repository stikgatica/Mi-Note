import test from 'node:test';
import assert from 'node:assert/strict';
import {
  X10_BLE_STATES,
  X10_VALID_STATE_LIST,
  X10_FORBIDDEN_OPCODES,
  assertSafeCommand,
  buildAgendaFrame,
  computeAgendaChallengeResponse,
  X10ConnectionStateMachine,
  X10CommandQueue,
  X10SilentDisconnectWatchdog,
  X10PointRingBuffer,
  X10DiagnosticsAggregator,
  createX10BleEngine
} from '../src/x10-ble-engine.mjs';
import '../src/x10-tech-panel.js';

const TechPanel = globalThis.MiNoteX10TechPanel;

test('máquina de estados valida los 8 estados BLE y rechaza transiciones inválidas', () => {
  assert.deepEqual([...X10_VALID_STATE_LIST].sort(), [
    'agenda_ready',
    'connecting',
    'disconnected',
    'error',
    'handshaking',
    'reconnecting',
    'silent_disconnect',
    'syncing'
  ]);

  let clock = 1000;
  const sm = new X10ConnectionStateMachine({ now: () => (clock += 10) });
  const events = [];
  const off = sm.onChange(evt => events.push(`${evt.from}->${evt.to}`));

  assert.equal(sm.state, X10_BLE_STATES.DISCONNECTED);
  assert.throws(() => sm.transition(X10_BLE_STATES.AGENDA_READY, 'salto_ilegal'), /Transición BLE inválida/);
  assert.throws(() => sm.transition(X10_BLE_STATES.SYNCING, 'salto_ilegal'), /Transición BLE inválida/);

  sm.transition(X10_BLE_STATES.CONNECTING, 'connect');
  sm.transition(X10_BLE_STATES.HANDSHAKING, 'gatt_ready');
  sm.transition(X10_BLE_STATES.AGENDA_READY, 'auth_ok');
  sm.transition(X10_BLE_STATES.SYNCING, 'offline_read');
  sm.transition(X10_BLE_STATES.AGENDA_READY, 'offline_done');
  sm.transition(X10_BLE_STATES.SILENT_DISCONNECT, 'watchdog');
  sm.transition(X10_BLE_STATES.RECONNECTING, 'auto_recover');
  sm.transition(X10_BLE_STATES.ERROR, 'fatal');
  sm.transition(X10_BLE_STATES.DISCONNECTED, 'reset');
  off();

  assert.equal(sm.state, X10_BLE_STATES.DISCONNECTED);
  assert.equal(events.length, 9);
  assert.equal(sm.getHistory().length, 10);
});

test('bloquea estrictamente 0x8B (DELETE_PAGE), 0x8C (CLEAR_CACHE) y comandos inventados', async () => {
  assert.equal(X10_FORBIDDEN_OPCODES.has(0x8b), true);
  assert.equal(X10_FORBIDDEN_OPCODES.has(0x8c), true);

  assert.throws(() => assertSafeCommand(0x8b), /destructivo bloqueado/i);
  assert.throws(() => assertSafeCommand(0x8c), /destructivo bloqueado/i);
  assert.throws(() => buildAgendaFrame(0x8b, 0, 0, 0, 0), /destructivo bloqueado/i);
  assert.throws(() => buildAgendaFrame(0x8c, 0, 0, 0, 0), /destructivo bloqueado/i);
  assert.throws(() => assertSafeCommand(0xc9), /no validado bloqueado/i);
  assert.throws(() => assertSafeCommand(0xff), /no validado bloqueado/i);

  const sent = [];
  const engine = createX10BleEngine({
    transport: { send: async bytes => sent.push(bytes) },
    sleep: async () => {}
  });

  await assert.rejects(
    () => engine.sendSafeCommand(Uint8Array.of(0xcd, 0x8b, 8, 0, 0, 0, 0, 0xed)),
    /destructivo bloqueado/i
  );
  await assert.rejects(
    () => engine.sendSafeCommand(Uint8Array.of(0xcd, 0x8c, 8, 0, 0, 0, 0, 0xed)),
    /destructivo bloqueado/i
  );
  await assert.rejects(
    () => engine.sendSafeCommand(Uint8Array.of(0xcd, 0xfe, 8, 0, 0, 0, 0, 0xed)),
    /no validado bloqueado/i
  );
  assert.equal(sent.length, 0);
});

test('cola FIFO serializa comandos sin solapamiento y respeta alcance exclusivo sync', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];

  const queue = new X10CommandQueue({
    sender: async bytes => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(bytes[1]);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight--;
    },
    interCommandDelayMs: 0,
    sleep: async () => {}
  });

  const p1 = queue.enqueue(buildAgendaFrame(0x95), { scope: 'agenda' });
  const p2 = queue.enqueue(buildAgendaFrame(0x91), { scope: 'agenda' });
  const p3 = queue.enqueue(buildAgendaFrame(0x8d, 1), { scope: 'agenda' });
  const p4 = queue.enqueue(buildAgendaFrame(0x81), { scope: 'handshake', dedupeKey: 'h81' });
  const p4Dup = queue.enqueue(buildAgendaFrame(0x81), { scope: 'handshake', dedupeKey: 'h81' });

  await Promise.all([p1, p2, p3, p4, p4Dup]);

  assert.equal(maxInFlight, 1);
  assert.deepEqual(order, [0x95, 0x91, 0x8d, 0x81]);

  queue.setExclusiveScope('sync');
  await assert.rejects(
    () => queue.enqueue(buildAgendaFrame(0x8d, 1), { scope: 'agenda' }),
    /incompatible durante alcance exclusivo/i
  );
  await queue.enqueue(buildAgendaFrame(0x85), { scope: 'sync' });
  assert.equal(order[order.length - 1], 0x85);
});

test('reintentos con backoff adaptativo recuperan fallos transitorios de escritura GATT', async () => {
  const sleepCalls = [];
  let attempts = 0;
  const queue = new X10CommandQueue({
    sender: async () => {
      attempts++;
      if (attempts < 3) throw new Error('GATT_BUSY');
      return 'ok';
    },
    baseDelayMs: 50,
    backoffFactor: 2,
    maxDelayMs: 500,
    defaultMaxRetries: 3,
    interCommandDelayMs: 0,
    sleep: async ms => sleepCalls.push(ms)
  });

  const res = await queue.enqueue(buildAgendaFrame(0x95));
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.deepEqual(res.delaysUsed, [50, 100]);
  assert.deepEqual(sleepCalls, [50, 100]);
});

test('recupera timeout del primer cambio a Modo Agenda refrescando notificaciones sin comandos destructivos', async () => {
  const sentOpcodes = [];
  let challengeCalls = 0;
  let refreshCount = 0;
  let engine;

  engine = createX10BleEngine({
    transport: {
      refreshNotifications: async () => {
        refreshCount++;
      },
      send: async bytes => {
        const op = bytes[1];
        sentOpcodes.push(op);
        if (op === 0x81) {
          challengeCalls++;
          // Simular primer intento colgado (stale GATT notify state): no responder 0x81.
          if (challengeCalls === 2) {
            queueMicrotask(() => {
              engine.handleIncomingFrame(Uint8Array.of(0xcd, 0x81, 6, 12, 34, 56));
            });
          }
        } else if (op === 0x82) {
          const expected = computeAgendaChallengeResponse(12, 34, 56);
          assert.deepEqual(bytes, expected);
          queueMicrotask(() => {
            engine.handleIncomingFrame(Uint8Array.of(0xcd, 0x82, 4, 1));
          });
        }
      }
    },
    notifySettleMs: 0,
    handshakeTimeoutMs: 60,
    handshakeBackoffBaseMs: 10,
    maxHandshakeAttempts: 3,
    queueOptions: { interCommandDelayMs: 0, baseDelayMs: 0 }
  });

  const result = await engine.startAgendaHandshake();
  assert.equal(result.ok, true);
  assert.equal(result.attempt, 2);
  assert.equal(result.recovered, true);
  assert.equal(refreshCount, 1);
  assert.equal(engine.state, X10_BLE_STATES.AGENDA_READY);

  // Confirmar que ningún comando destructivo fue emitido jamás.
  assert.equal(sentOpcodes.includes(0x8b), false);
  assert.equal(sentOpcodes.includes(0x8c), false);
  // Confirmar que al final se re-habilitó ONLINE_DATA 0x8D.
  assert.equal(sentOpcodes[sentOpcodes.length - 1], 0x8d);

  const diag = engine.getDiagnostics();
  assert.equal(diag.handshakeAttempts, 2);
  assert.equal(diag.handshakeRecoveries, 1);
  engine.disconnect();
});

test('watchdog detecta desconexión silenciosa durante sesión activa y transiciona a silent_disconnect', () => {
  let clock = 10_000;
  const silentEvents = [];

  const engine = createX10BleEngine({
    transport: { send: async () => {} },
    now: () => clock,
    silenceTimeoutMs: 5000,
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
    onEvent: evt => {
      if (evt.type === 'silent_disconnect') silentEvents.push(evt);
    }
  });

  engine.beginConnect();
  engine.stateMachine.transition(X10_BLE_STATES.HANDSHAKING, 'test');
  engine.stateMachine.transition(X10_BLE_STATES.AGENDA_READY, 'test');
  engine.watchdog.start(clock);

  // Actividad a los 3s reinicia el reloj.
  clock += 3000;
  engine.handleIncomingFrame(Uint8Array.of(0xcd, 0x8d, 4, 1), clock);
  assert.equal(engine.watchdog.check(clock), false);
  assert.equal(engine.state, X10_BLE_STATES.AGENDA_READY);

  // 4.9s después aún no dispara.
  clock += 4900;
  assert.equal(engine.watchdog.check(clock), false);
  assert.equal(engine.state, X10_BLE_STATES.AGENDA_READY);

  // 5.1s sin paquetes dispara silent_disconnect.
  clock += 200;
  assert.equal(engine.watchdog.check(clock), true);
  assert.equal(engine.state, X10_BLE_STATES.SILENT_DISCONNECT);
  assert.equal(silentEvents.length, 1);
  assert.equal(engine.getDiagnostics(clock).silentDisconnectCount, 1);

  // Watchdog independiente no dispara cuando está inactivo.
  const wd = new X10SilentDisconnectWatchdog({
    silenceTimeoutMs: 1000,
    now: () => clock,
    isActive: () => false
  });
  wd.touch(clock);
  clock += 5000;
  assert.equal(wd.check(clock), false);
});

test('ring buffer no destructivo preserva puntos X10 crudos durante interrupciones y los entrega en orden FIFO', () => {
  const rb = new X10PointRingBuffer(3);
  const p1 = { x: 100, y: 200, press: 500, status: 2, touch: true };
  rb.push(p1);
  p1.x = 9999; // Mutar entrada externa no debe alterar el punto preservado.
  rb.push({ x: 110, y: 210, press: 520, status: 2, touch: true });
  rb.push({ x: 120, y: 220, press: 540, status: 2, touch: true });
  rb.push({ x: 130, y: 230, press: 560, status: 2, touch: true }); // Sobrescribe el más antiguo (100).

  const stats = rb.stats();
  assert.equal(stats.size, 3);
  assert.equal(stats.overwritten, 1);

  const drained = rb.drain();
  assert.deepEqual(
    drained.map(p => [p.x, p.y, p.press]),
    [
      [110, 210, 520],
      [120, 220, 540],
      [130, 230, 560]
    ]
  );
  assert.equal(Object.isFrozen(drained[0]), true);

  // Integrado con el motor durante silent_disconnect -> reconnecting -> agenda_ready.
  let clock = 1000;
  const delivered = [];
  const engine = createX10BleEngine({
    transport: { send: async () => {} },
    now: () => (clock += 10)
  });

  engine.beginConnect();
  engine.stateMachine.transition(X10_BLE_STATES.HANDSHAKING, 'h');
  engine.stateMachine.transition(X10_BLE_STATES.AGENDA_READY, 'ready');
  engine.stateMachine.transition(X10_BLE_STATES.SILENT_DISCONNECT, 'drop');

  const r1 = engine.ingestPenPoint({ x: 500, y: 600, press: 300, touch: true }, pt => delivered.push(pt));
  const r2 = engine.ingestPenPoint({ x: 510, y: 610, press: 320, touch: true }, pt => delivered.push(pt));
  assert.equal(r1.buffered, true);
  assert.equal(r2.buffered, true);
  assert.equal(delivered.length, 0);

  engine.stateMachine.transition(X10_BLE_STATES.RECONNECTING, 'recover');
  engine.stateMachine.transition(X10_BLE_STATES.AGENDA_READY, 'restored');

  engine.ingestPenPoint({ x: 520, y: 620, press: 340, touch: true }, pt => delivered.push(pt));
  assert.deepEqual(
    delivered.map(p => [p.x, p.y, p.press]),
    [
      [500, 600, 300],
      [510, 610, 320],
      [520, 620, 340]
    ]
  );
  assert.equal(engine.pointBuffer.size, 0);
});

test('agregador de diagnóstico calcula RSSI, batería, latencia p50/p95, tasa Hz, errores y sync', () => {
  let clock = 5000;
  const diag = new X10DiagnosticsAggregator({ now: () => clock, rateWindowMs: 1000 });

  diag.setState(X10_BLE_STATES.AGENDA_READY);
  diag.recordRssi(-62, clock);
  diag.recordBattery(84, { source: 'gatt-2a19', at: clock });
  for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 200]) {
    diag.recordLatency(ms);
  }
  for (let i = 0; i < 25; i++) {
    diag.recordPacket(1, clock + i * 20);
  }
  diag.recordError('timeout_0x81', 'handshake_timeout', clock + 500);
  diag.recordReconnect();
  diag.setSyncState('syncing', { page: 2 });

  const snap = diag.snapshot({ queueDepth: 1, ringBuffer: { size: 4, capacity: 4096, overwritten: 0 }, now: clock + 600 });
  assert.equal(snap.state, 'agenda_ready');
  assert.equal(snap.rssi, -62);
  assert.equal(snap.battery.level, 84);
  assert.equal(snap.latency.p50Ms, 50);
  assert.equal(snap.latency.p95Ms, 200);
  assert.equal(snap.packetsReceived, 25);
  assert.equal(snap.hz, 25);
  assert.equal(snap.errors, 1);
  assert.equal(snap.reconnectCount, 1);
  assert.equal(snap.syncState, 'syncing');
  assert.equal(snap.queueDepth, 1);
  assert.equal(snap.ringBuffer.size, 4);
});

test('panel técnico BLE permanece oculto por defecto (bleTechPanel = false) y solo renderiza cuando se activa', () => {
  assert.equal(TechPanel.FLAG_NAME, 'bleTechPanel');
  assert.equal(TechPanel.DEFAULT_ENABLED, false);
  assert.equal(TechPanel.isBleTechPanelEnabled(), false);

  const created = [];
  const mockContainer = {
    ownerDocument: {
      createElement: tag => {
        const el = {
          tagName: tag.toUpperCase(),
          className: '',
          dataset: {},
          hidden: false,
          innerHTML: '',
          attrs: {},
          setAttribute(k, v) {
            this.attrs[k] = v;
          },
          addEventListener() {},
          parentNode: null
        };
        created.push(el);
        return el;
      }
    },
    appendChild(el) {
      el.parentNode = this;
    },
    removeChild(el) {
      el.parentNode = null;
    }
  };

  let snapshotCalls = 0;
  const panel = TechPanel.createBleTechPanel({
    container: mockContainer,
    refreshMs: 0,
    getSnapshot: () => {
      snapshotCalls++;
      return {
        state: 'agenda_ready',
        rssi: -58,
        battery: { level: 92 },
        latency: { p50Ms: 18, p95Ms: 42 },
        packetsReceived: 120,
        hz: 60,
        errors: 0,
        reconnectCount: 1,
        silentDisconnectCount: 0,
        syncState: 'idle',
        queueDepth: 0,
        ringBuffer: { size: 0, capacity: 4096, overwritten: 0 },
        recentErrors: []
      };
    }
  });

  // Por defecto: oculto, sin crear nodos DOM ni consultar snapshots.
  assert.equal(panel.isEnabled(), false);
  assert.equal(created.length, 0);
  assert.equal(snapshotCalls, 0);

  // Al activar el Feature Flag: renderiza métricas técnicas.
  panel.setEnabled(true);
  assert.equal(panel.isEnabled(), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].hidden, false);
  assert.match(created[0].innerHTML, /-58 dBm/);
  assert.match(created[0].innerHTML, /92%/);
  assert.match(created[0].innerHTML, /18 \/ 42 ms/);
  assert.match(created[0].innerHTML, /60 Hz/);

  // Al desactivar: se oculta sin borrar datos.
  panel.setEnabled(false);
  assert.equal(created[0].hidden, true);
  assert.equal(created[0].attrs['aria-hidden'], 'true');
  panel.destroy();
});
