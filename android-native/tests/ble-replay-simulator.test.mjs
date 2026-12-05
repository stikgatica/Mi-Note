import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SIMULATOR_SOURCE,
  SUPPORTED_OPCODES,
  FORBIDDEN_OPCODES,
  DEFAULT_X10_LIMITS,
  createPrng,
  isForbiddenOpcode,
  isSupportedOpcode,
  computeChecksum,
  computeAuthResponse,
  buildCommandFrame,
  buildChallengeFrame,
  buildAuthFrame,
  buildPageCountFrame,
  buildPagePacketCountFrame,
  buildOfflineInkPacket,
  buildOnlineAckFrame,
  buildOnlinePenFrame,
  buildVendorBatteryFrame,
  buildVendorMemoryFrame,
  buildDimensionsFrame,
  buildConfigAckFrame,
  fragmentBytes,
  decodeFrameMeta,
  BleReplaySimulator,
  createBleReplaySimulator,
  createAgendaSessionScenario,
  createMockX10Connection,
} from '../src/ble-replay-simulator.mjs';

import {
  parseStatusFrame,
  decodeVendorBattery,
  decodeVendorMemory,
  queryVendorStatus,
} from '../src/x10-vendor-status.mjs';

await import('../src/x10-ble.js');
await import('../src/offline-x10.js');
const x10Ble = globalThis.MiNoteX10Ble;
const offlineX10 = globalThis.MiNoteX10Offline;

test('soporta exactamente los 11 opcodes de protocolo X10 y prohíbe 0x8B/0x8C', () => {
  const expected = [0x81, 0x82, 0x85, 0x86, 0x87, 0x88, 0x8d, 0x8e, 0x8f, 0x95, 0x96];
  assert.deepEqual([...SUPPORTED_OPCODES], expected);
  assert.deepEqual([...FORBIDDEN_OPCODES], [0x8b, 0x8c]);
  for (const op of expected) {
    assert.equal(isSupportedOpcode(op), true);
    assert.equal(isForbiddenOpcode(op), false);
  }
  assert.equal(isForbiddenOpcode(0x8b), true);
  assert.equal(isForbiddenOpcode(0x8c), true);
});

test('construye tramas compatibles con x10-ble.js, offline-x10.js y x10-vendor-status.mjs', () => {
  // 0x81 + 0x82
  const challenge = buildChallengeFrame(12, 34, 56);
  assert.equal(decodeFrameMeta(challenge).opcode, 0x81);
  assert.deepEqual(computeAuthResponse(12, 34, 56), [((12 + 34) * 4) % 255, ((34 + 56) * 4) % 255, ((56 + 10) * 4) % 255]);
  const auth = buildAuthFrame(1);
  assert.equal(decodeFrameMeta(auth).opcode, 0x82);
  assert.equal(auth[3], 1);

  // 0x85 + 0x86
  assert.equal(decodeFrameMeta(buildPageCountFrame(7)).opcode, 0x85);
  assert.equal(decodeFrameMeta(buildPagePacketCountFrame(12)).opcode, 0x86);

  // 0x87 + 0x88 compatibles con offline-x10.js
  const pkt87 = buildOfflineInkPacket(
    1,
    [
      { x: 4000, y: 6000, press: 2400, pen_down: true },
      { x: 4200, y: 6150, press: 2600, pen_down: true },
    ],
    { opcode: 0x87 }
  );
  const pkt88 = buildOfflineInkPacket(
    2,
    [
      { x: 4400, y: 6300, press: 2000, pen_down: true },
      { x: 4400, y: 6300, press: 0, pen_down: false },
    ],
    { opcode: 0x88 }
  );
  assert.equal(offlineX10.verifyPacketChecksum(pkt87).valid, true);
  assert.equal(offlineX10.verifyPacketChecksum(pkt88).valid, true);
  assert.equal(decodeFrameMeta(pkt87).checksumValid, true);
  assert.equal(decodeFrameMeta(pkt88).checksumValid, true);
  const decodedPage = offlineX10.decodePage([pkt87, pkt88], 0, DEFAULT_X10_LIMITS);
  assert.equal(decodedPage.strokes.length, 1);
  assert.equal(decodedPage.strokes[0].length, 3);

  // 0x8D compatible con x10-ble.js parseNotePenFrames
  const ack8d = buildOnlineAckFrame(1);
  assert.deepEqual([...ack8d], [0xcd, 0x8d, 0x04, 0x01]);
  const online = buildOnlinePenFrame([
    { x: 5000, y: 7000, press: 3100, touch: true },
    { x: 5250, y: 7150, press: 3200, touch: true },
  ]);
  const parsedOnline = x10Ble.parseNotePenFrames(online, DEFAULT_X10_LIMITS);
  assert.equal(parsedOnline.length, 2);
  assert.equal(parsedOnline[0].x, 5000);
  assert.equal(parsedOnline[0].touch, true);
  assert.equal(parsedOnline[1].x, 5250);

  // 0x8E + 0x8F compatibles con x10-vendor-status.mjs
  const batFrame = parseStatusFrame(buildVendorBatteryFrame(71), 0x8e);
  assert.equal(decodeVendorBattery(batFrame)?.percent, 71);
  const memFrame = parseStatusFrame(buildVendorMemoryFrame(46, 50), 0x8f);
  assert.deepEqual(decodeVendorMemory(memFrame), {
    free: 46,
    total: 50,
    used: 4,
    source: 'huion-0x8f',
    unknownTailHex: '03 00 01',
  });

  // 0x95 + 0x96
  const dim = buildDimensionsFrame({ maxX: 28200, maxY: 37400, maxPressure: 8191 });
  assert.equal(decodeFrameMeta(dim).opcode, 0x95);
  assert.equal(dim.length, 11);
  const cfg = buildConfigAckFrame(1, 3);
  assert.equal(decodeFrameMeta(cfg).opcode, 0x96);
});

test('bloquea estrictamente comandos destructivos 0x8B (DELETE_PAGE) y 0x8C (CLEAR_CACHE)', async () => {
  assert.throws(() => buildCommandFrame(0x8b), /0x8B.*forbidden/i);
  assert.throws(() => buildCommandFrame(0x8c), /0x8C.*forbidden/i);

  const strictSim = createBleReplaySimulator({ seed: 100 });
  assert.throws(() => strictSim.enqueue(Uint8Array.from([0xcd, 0x8b, 0x08, 0, 0, 0, 0, 0xed])), /0x8B/i);
  assert.throws(() => strictSim.enqueue(Uint8Array.from([0xcd, 0x8c, 0x08, 0, 0, 0, 0, 0xed])), /0x8C/i);
  assert.equal(strictSim.blockedDestructiveAttempts.length, 2);

  // Modo auditoría (throwOnForbidden: false) registra y jamás entrega 0x8B/0x8C
  const auditSim = createBleReplaySimulator({ seed: 100, throwOnForbidden: false });
  assert.equal(auditSim.enqueue(buildVendorBatteryFrame(80)), true);
  assert.equal(auditSim.enqueue(Uint8Array.from([0xcd, 0x8b, 0x08, 0, 0, 0, 0, 0xed])), false);
  assert.equal(auditSim.enqueue(Uint8Array.from([0xcd, 0x8c, 0x08, 0, 0, 0, 0, 0xed])), false);
  const report = auditSim.replaySync();
  assert.equal(report.delivered.length, 1);
  assert.equal(report.delivered[0].opcode, 0x8e);
  assert.equal(report.stats.blockedDestructiveCount, 2);

  // Mock connection también bloquea 0x8B y 0x8C
  const mockConn = createMockX10Connection();
  await assert.rejects(() => mockConn.send(Uint8Array.from([0xcd, 0x8b, 0x08, 0, 0, 0, 0, 0xed])), /0x8B/i);
  await assert.rejects(() => mockConn.send(Uint8Array.from([0xcd, 0x8c, 0x08, 0, 0, 0, 0, 0xed])), /0x8C/i);
  assert.equal(mockConn.blockedDestructiveAttempts.length, 2);
});

test('reproducción 100% determinista con la misma semilla y distinción clara de hardware físico', () => {
  const scenario = createAgendaSessionScenario();
  const simA = createBleReplaySimulator({
    seed: 424242,
    dropRate: 0.2,
    outOfOrderRate: 0.25,
    baseLatencyMs: 15,
    jitterMs: 6,
  }).loadScenario(scenario);

  const simB = createBleReplaySimulator({
    seed: 424242,
    dropRate: 0.2,
    outOfOrderRate: 0.25,
    baseLatencyMs: 15,
    jitterMs: 6,
  }).loadScenario(scenario);

  const runA = simA.replaySync();
  const runB = simB.replaySync();

  assert.equal(runA.source, SIMULATOR_SOURCE);
  assert.equal(runA.isPhysicalHardware, false);
  assert.equal(runA.hardwareValidationRequired, true);
  assert.deepEqual(runA.stats, runB.stats);
  assert.deepEqual(
    runA.delivered.map((d) => [d.originalSeq, d.scheduledAtMs, [...d.bytes]]),
    runB.delivered.map((d) => [d.originalSeq, d.scheduledAtMs, [...d.bytes]])
  );
  assert.deepEqual(
    runA.dropped.map((d) => [d.seq, d.reason]),
    runB.dropped.map((d) => [d.seq, d.reason])
  );
});

test('inyección de fallos: packet drop explícito, silent disconnect, out-of-order y latencia', async () => {
  const scenario = createAgendaSessionScenario({ includeFragmented0x8D: false });

  // 1. Packet drop por índice y por opcode
  const dropSim = new BleReplaySimulator({
    seed: 1,
    dropIndices: [0],
    dropOpcodes: [0x8e],
    baseLatencyMs: 10,
    jitterMs: 0,
  }).loadScenario(scenario);
  const dropReport = dropSim.replaySync();
  assert.equal(dropReport.stats.droppedCount, 2);
  assert.equal(dropReport.delivered.some((d) => d.opcode === 0x8e), false);

  // 2. Silent disconnect tras 4 paquetes
  const silentSim = createBleReplaySimulator({
    seed: 2,
    silentDisconnectAfterPackets: 4,
    baseLatencyMs: 10,
    jitterMs: 0,
  }).loadScenario(scenario);
  const silentReport = silentSim.replaySync();
  assert.equal(silentReport.silentDisconnectTriggered, true);
  assert.equal(silentReport.stats.deliveredCount, 4);
  assert.equal(silentReport.stats.droppedCount, scenario.length - 4);
  assert.ok(silentReport.dropped.every((d) => d.reason === 'silent-disconnect'));

  // 3. Out-of-order explícito + latencia medida en replayAsync
  const oooSim = createBleReplaySimulator({
    seed: 3,
    swapPairs: [[1, 2]],
    baseLatencyMs: 18,
    jitterMs: 4,
  }).loadScenario(scenario);
  const seen = [];
  const asyncReport = await oooSim.replayAsync((bytes, meta) => {
    seen.push({ bytes, meta });
  });
  assert.equal(seen.length, scenario.length);
  assert.equal(seen[1].meta.originalSeq, 2);
  assert.equal(seen[2].meta.originalSeq, 1);
  assert.equal(seen[1].meta.reordered, true);
  assert.equal(seen[1].meta.isPhysicalHardware, false);
  assert.ok(asyncReport.stats.p50LatencyMs >= 14 && asyncReport.stats.p50LatencyMs <= 22);
  assert.ok(asyncReport.stats.p95LatencyMs >= asyncReport.stats.p50LatencyMs);
});

test('integración con x10-ble.js (_consumeNoteFrames fragmentado) y x10-vendor-status.mjs (queryVendorStatus)', async () => {
  // Reensamblaje de 0x8D fragmentado reproducido por el simulador
  const penFrame = buildOnlinePenFrame([
    { x: 6000, y: 8000, press: 2900, touch: true },
    { x: 6300, y: 8200, press: 3100, touch: true },
  ]);
  const [frag1, frag2] = fragmentBytes(penFrame, 5);
  const sim = createBleReplaySimulator({ seed: 7, baseLatencyMs: 5, jitterMs: 0 }).loadScenario([frag1, frag2]);

  const conn = new x10Ble.Connection();
  const receivedSamples = [];
  await sim.replayAsync((bytes) => {
    receivedSamples.push(...conn._consumeNoteFrames(bytes));
  });
  assert.equal(receivedSamples.length, 2);
  assert.equal(receivedSamples[0].x, 6000);
  assert.equal(receivedSamples[1].x, 6300);

  // Consulta 0x8E y 0x8F sobre conexión simulada
  const mockConn = createMockX10Connection({ batteryPercent: 68, memoryFree: 44, memoryTotal: 50 });
  assert.equal(mockConn.source, SIMULATOR_SOURCE);
  assert.equal(mockConn.isPhysicalHardware, false);
  const vendor = await queryVendorStatus(mockConn, { timeoutMs: 500 });
  assert.equal(vendor.battery?.percent, 68);
  assert.equal(vendor.memory?.free, 44);
  assert.equal(vendor.memory?.total, 50);

  // Simular silent disconnect en mockConn: connected sigue true, pero deja de responder
  const silentConn = createMockX10Connection({ silentDisconnectAfterCommands: 1 });
  const vendorPartial = await queryVendorStatus(silentConn, { timeoutMs: 260 });
  assert.equal(silentConn.connected, true);
  assert.equal(silentConn.silentDisconnected, true);
  assert.equal(vendorPartial.battery?.percent, 71);
  assert.equal(vendorPartial.memory, null);
});

test('silentDisconnectAtMs por tiempo virtual e inmutabilidad de tramas de entrada', () => {
  const original = buildOnlinePenFrame([{ x: 1000, y: 2000, press: 1500, touch: true }]);
  const snapshot = [...original];
  const sim = createBleReplaySimulator({
    seed: 99,
    baseLatencyMs: 25,
    jitterMs: 0,
    silentDisconnectAtMs: 60,
  });
  sim.enqueue(original);
  sim.enqueue(buildVendorBatteryFrame(85));
  sim.enqueue(buildVendorMemoryFrame(40, 50));

  const report = sim.replaySync();
  assert.equal(report.silentDisconnectTriggered, true);
  assert.equal(report.silentDisconnectReason, 'time-threshold:60ms');
  assert.equal(report.stats.deliveredCount, 2);
  assert.equal(report.stats.droppedCount, 1);

  // Mutar la trama entregada no muta el buffer original ni el plan futuro
  report.delivered[0].bytes[0] = 0x00;
  assert.deepEqual([...original], snapshot);
  const secondRun = sim.replaySync();
  assert.equal(secondRun.delivered[0].bytes[0], 0xcd);
});

test('descarga offline-x10.js completa sobre createMockX10Connection sin comandos destructivos', async () => {
  const page0Packet = buildOfflineInkPacket(
    1,
    [
      { x: 3000, y: 4000, press: 2200, pen_down: true },
      { x: 3400, y: 4300, press: 2600, pen_down: true },
      { x: 3800, y: 4600, press: 2400, pen_down: true },
    ],
    { opcode: 0x87 }
  );
  const mockConn = createMockX10Connection({ pages: [[page0Packet]] });
  const importedPages = [];

  const summary = await offlineX10.download(mockConn, {
    maxPages: 4,
    onPage: async (page) => {
      importedPages.push(page);
      return { status: 'imported' };
    },
  });

  assert.equal(summary.imported, 1);
  assert.equal(importedPages.length, 1);
  assert.equal(importedPages[0].strokes.length, 1);
  assert.equal(importedPages[0].strokes[0].length, 3);
  assert.equal(mockConn.blockedDestructiveAttempts.length, 0);
  assert.equal(
    mockConn.txLog.some((c) => c.opcode === 0x8b || c.opcode === 0x8c),
    false
  );
});
