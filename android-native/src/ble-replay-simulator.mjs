/**
 * Mi Note X10 — Deterministic BLE Packet Replay Simulator (Pure ESM, Zero Deps)
 *
 * Simulates Huion Note X10 BLE GATT frames (0x81, 0x82, 0x85, 0x86, 0x87, 0x88,
 * 0x8D, 0x8E, 0x8F, 0x95, 0x96) with deterministic fault injection:
 *   - packet drop
 *   - silent disconnect
 *   - out-of-order delivery
 *   - latency & jitter injection
 *   - 0x8D fragmentation / batching
 *
 * SAFETY & HONESTY GUARANTEES:
 * 1. Strictly read-only / non-destructive: NEVER emits 0x8B (DELETE_PAGE) or
 *    0x8C (CLEAR_CACHE). Any attempt to build, enqueue, or transmit them is
 *    blocked and recorded.
 * 2. Clearly labeled as automated simulation (`source: 'ble-replay-simulator'`,
 *    `isPhysicalHardware: false`, `hardwareValidationRequired: true`) — never
 *    presented as physical Huion Note X10 hardware validation.
 */

export const SIMULATOR_SOURCE = 'ble-replay-simulator';

export const DEFAULT_X10_LIMITS = Object.freeze({
  maxX: 28200,
  maxY: 37400,
  maxPressure: 8191,
});

export const SUPPORTED_OPCODES = Object.freeze([
  0x81, // CHALLENGE
  0x82, // AUTH_RESPONSE
  0x85, // PAGE_COUNT
  0x86, // PAGE_PACKET_COUNT
  0x87, // OFFLINE_INK_PACKET
  0x88, // OFFLINE_INK_LAST_OR_RETRANSMIT
  0x8d, // ONLINE_PEN_DATA / ACK
  0x8e, // VENDOR_BATTERY (ELECTRICITY)
  0x8f, // VENDOR_MEMORY (ROM)
  0x95, // DEVICE_DIMENSIONS
  0x96, // CONFIG_ACK
]);

export const FORBIDDEN_OPCODES = Object.freeze([
  0x8b, // DELETE_PAGE — strictly forbidden
  0x8c, // CLEAR_CACHE — strictly forbidden
]);

const SUPPORTED_SET = new Set(SUPPORTED_OPCODES);
const FORBIDDEN_SET = new Set(FORBIDDEN_OPCODES);

/**
 * Mulberry32 deterministic PRNG (pure, reproducible across platforms).
 */
export function createPrng(seed = 20260401) {
  let state = (Number(seed) >>> 0) || 1;
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toBytes(input) {
  if (input instanceof Uint8Array) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice();
  }
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError('Frame must be a Uint8Array, TypedArray, or byte array.');
}

function assertNotForbiddenOpcode(opcode, context = 'frame') {
  if (FORBIDDEN_SET.has(opcode)) {
    const hex = '0x' + opcode.toString(16).toUpperCase();
    throw new Error(
      `Destructive Huion X10 opcode ${hex} is strictly forbidden in ${context} (read-only simulator).`
    );
  }
}

export function isForbiddenOpcode(opcode) {
  return FORBIDDEN_SET.has(opcode);
}

export function isSupportedOpcode(opcode) {
  return SUPPORTED_SET.has(opcode);
}

export function computeChecksum(bytesWithoutChecksum) {
  let sum = 0;
  for (let i = 0; i < bytesWithoutChecksum.length; i++) {
    sum = (sum + bytesWithoutChecksum[i]) & 0xff;
  }
  return sum;
}

export function computeAuthResponse(a, v, c) {
  return [
    ((a + v) * 4) % 255,
    ((v + c) * 4) % 255,
    ((c + 10) * 4) % 255,
  ];
}

// ---------------------------------------------------------------------------
// Frame Builders (all 11 supported Huion Note X10 opcodes)
// ---------------------------------------------------------------------------

export function buildCommandFrame(opcode, a = 0, b = 0, c = 0, d = 0) {
  assertNotForbiddenOpcode(opcode, 'buildCommandFrame');
  return Uint8Array.from([0xcd, opcode & 0xff, 0x08, a & 0xff, b & 0xff, c & 0xff, d & 0xff, 0xed]);
}

export function buildChallengeFrame(a = 12, v = 34, c = 56) {
  return Uint8Array.from([0xcd, 0x81, 0x06, a & 0xff, v & 0xff, c & 0xff]);
}

export function buildAuthFrame(status = 1) {
  if (![0, 1, 2].includes(status)) {
    throw new RangeError('Auth status (0x82) must be 0 (rejected), 1 (authorized), or 2 (PIN required).');
  }
  return Uint8Array.from([0xcd, 0x82, 0x04, status]);
}

export function buildPageCountFrame(lastIndex = 0) {
  const idx = Math.max(0, Math.min(65535, lastIndex | 0));
  return Uint8Array.from([0xcd, 0x85, 0x05, idx & 0xff, (idx >> 8) & 0xff]);
}

export function buildPagePacketCountFrame(packetCount = 0) {
  const count = Math.max(0, Math.min(65535, packetCount | 0));
  return Uint8Array.from([0xcd, 0x86, 0x05, count & 0xff, (count >> 8) & 0xff]);
}

/**
 * Builds an offline ink packet (0x87 or 0x88) matching offline-x10.js decodePacket():
 *   [0xCD, op, totalLen, seqLo, seqHi, ...(xLo, xHi, yLo, yHi, pressLo, (status<<5)|(pressHi&0x1F)), checksum]
 */
export function buildOfflineInkPacket(seq, points = [], { opcode = 0x87 } = {}) {
  if (opcode !== 0x87 && opcode !== 0x88) {
    assertNotForbiddenOpcode(opcode, 'buildOfflineInkPacket');
    throw new RangeError('Offline ink packet opcode must be 0x87 or 0x88.');
  }
  const count = Math.max(1, points.length);
  const totalLen = 6 + count * 6;
  if (totalLen > 255) {
    throw new RangeError(`Offline ink packet too large (${totalLen} bytes > 255). Max 41 points per packet.`);
  }
  const buf = new Uint8Array(totalLen);
  buf[0] = 0xcd;
  buf[1] = opcode;
  buf[2] = totalLen;
  buf[3] = seq & 0xff;
  buf[4] = (seq >> 8) & 0xff;

  for (let k = 0; k < count; k++) {
    const pt = points[k] || { x: 0, y: 0, press: 0, pen_down: false };
    const x = Math.max(0, Math.min(65535, Math.round(pt.x || 0)));
    const y = Math.max(0, Math.min(65535, Math.round(pt.y || 0)));
    const press = Math.max(0, Math.min(8191, Math.round(pt.press || 0)));
    const status = pt.pen_down && press > 0 ? (pt.status ?? 1) & 0x07 : 0;
    const base = 5 + k * 6;
    buf[base] = x & 0xff;
    buf[base + 1] = (x >> 8) & 0xff;
    buf[base + 2] = y & 0xff;
    buf[base + 3] = (y >> 8) & 0xff;
    buf[base + 4] = press & 0xff;
    buf[base + 5] = ((status & 0x07) << 5) | ((press >> 8) & 0x1f);
  }

  buf[totalLen - 1] = computeChecksum(buf.subarray(0, totalLen - 1));
  return buf;
}

export function buildOnlineAckFrame(status = 1) {
  return Uint8Array.from([0xcd, 0x8d, 0x04, status & 0xff]);
}

/**
 * Builds one or more batched 11-byte 0x8D ONLINE_DATA frames matching x10-ble.js parseNotePenFrames().
 */
export function buildOnlinePenFrame(points = []) {
  const list = Array.isArray(points) ? points : [points];
  if (!list.length) {
    throw new RangeError('buildOnlinePenFrame requires at least one point.');
  }
  const out = new Uint8Array(list.length * 11);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const base = i * 11;
    const x = Math.max(0, Math.min(65535, Math.round(p.x || 0)));
    const y = Math.max(0, Math.min(65535, Math.round(p.y || 0)));
    const press = Math.max(0, Math.min(16383, Math.round(p.press || 0)));
    const status = p.status !== undefined ? (p.status & 0x07) : (p.touch && press > 0 ? 2 : 0);
    out[base] = 0xcd;
    out[base + 1] = 0x8d;
    out[base + 2] = 0x0b;
    out[base + 3] = status;
    out[base + 4] = x & 0xff;
    out[base + 5] = (x >> 8) & 0xff;
    out[base + 6] = y & 0xff;
    out[base + 7] = (y >> 8) & 0xff;
    out[base + 8] = press & 0xff;
    out[base + 9] = (press >> 8) & 0xff;
    out[base + 10] = 0x00;
  }
  return out;
}

export function buildVendorBatteryFrame(percent = 71) {
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  return Uint8Array.from([0xcd, 0x8e, 0x04, pct]);
}

export function buildVendorMemoryFrame(free = 46, total = 50, unknownTail = [0x03, 0x00, 0x01]) {
  const tail = Array.isArray(unknownTail) && unknownTail.length === 3 ? unknownTail : [0x03, 0x00, 0x01];
  return Uint8Array.from([0xcd, 0x8f, 0x08, free & 0xff, total & 0xff, tail[0] & 0xff, tail[1] & 0xff, tail[2] & 0xff]);
}

export function buildDimensionsFrame(limits = DEFAULT_X10_LIMITS) {
  const maxX = Math.round(limits.maxX ?? DEFAULT_X10_LIMITS.maxX);
  const maxY = Math.round(limits.maxY ?? DEFAULT_X10_LIMITS.maxY);
  const maxP = Math.round(limits.maxPressure ?? DEFAULT_X10_LIMITS.maxPressure);
  return Uint8Array.from([
    0xcd,
    0x95,
    0x0b,
    maxX & 0xff,
    (maxX >> 8) & 0xff,
    (maxX >> 16) & 0xff,
    maxY & 0xff,
    (maxY >> 8) & 0xff,
    (maxY >> 16) & 0xff,
    maxP & 0xff,
    (maxP >> 8) & 0xff,
  ]);
}

export function buildConfigAckFrame(a = 1, b = 3, c = 0, d = 0) {
  return Uint8Array.from([0xcd, 0x96, 0x08, a & 0xff, b & 0xff, c & 0xff, d & 0xff, 0xed]);
}

export function fragmentBytes(bytes, splitAt) {
  const b = toBytes(bytes);
  const idx = Math.max(1, Math.min(b.length - 1, splitAt | 0));
  return [b.slice(0, idx), b.slice(idx)];
}

export function decodeFrameMeta(input) {
  const b = toBytes(input);
  if (b.length < 3 || b[0] !== 0xcd) {
    return { valid: false, header: b[0] ?? null, opcode: null, length: b.length, forbidden: false };
  }
  const opcode = b[1];
  const forbidden = FORBIDDEN_SET.has(opcode);
  const supported = SUPPORTED_SET.has(opcode);
  let checksumValid = null;
  if ((opcode === 0x87 || opcode === 0x88) && b.length >= 6) {
    checksumValid = computeChecksum(b.subarray(0, b.length - 1)) === b[b.length - 1];
  }
  return {
    valid: !forbidden && supported,
    opcode,
    opcodeHex: '0x' + opcode.toString(16).toUpperCase(),
    declaredLength: b[2],
    length: b.length,
    supported,
    forbidden,
    checksumValid,
  };
}

function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return Number(sortedValues[idx].toFixed(3));
}

// ---------------------------------------------------------------------------
// Deterministic BLE Replay Simulator
// ---------------------------------------------------------------------------

export class BleReplaySimulator {
  constructor(options = {}) {
    this.seed = options.seed ?? 20260401;
    this.faults = {
      dropRate: Number(options.dropRate ?? 0),
      dropIndices: new Set(options.dropIndices || []),
      dropOpcodes: new Set(options.dropOpcodes || []),
      outOfOrderRate: Number(options.outOfOrderRate ?? 0),
      swapPairs: Array.isArray(options.swapPairs) ? options.swapPairs.map((pair) => [...pair]) : [],
      baseLatencyMs: Number(options.baseLatencyMs ?? 12),
      jitterMs: Number(options.jitterMs ?? 4),
      silentDisconnectAfterPackets:
        options.silentDisconnectAfterPackets !== undefined ? Number(options.silentDisconnectAfterPackets) : null,
      silentDisconnectAtMs: options.silentDisconnectAtMs !== undefined ? Number(options.silentDisconnectAtMs) : null,
      throwOnForbidden: options.throwOnForbidden !== false,
    };
    this.queue = [];
    this.blockedDestructiveAttempts = [];
    this.metadata = Object.freeze({
      source: SIMULATOR_SOURCE,
      isPhysicalHardware: false,
      hardwareValidationRequired: true,
      note: 'Automated deterministic BLE replay simulation — NOT a physical Huion Note X10 hardware test.',
    });
  }

  enqueue(bytes, meta = {}) {
    const raw = toBytes(bytes);
    const decoded = decodeFrameMeta(raw);
    if (decoded.forbidden) {
      const record = {
        action: 'enqueue',
        opcode: decoded.opcode,
        opcodeHex: decoded.opcodeHex,
        blocked: true,
        reason: 'Destructive X10 command (0x8B/0x8C) blocked by read-only simulator.',
      };
      this.blockedDestructiveAttempts.push(record);
      if (this.faults.throwOnForbidden) {
        assertNotForbiddenOpcode(decoded.opcode, 'BleReplaySimulator.enqueue');
      }
      return false;
    }
    this.queue.push({
      seq: this.queue.length,
      bytes: raw,
      opcode: decoded.opcode,
      opcodeHex: decoded.opcodeHex || 'FRAGMENT',
      meta: { ...meta },
    });
    return true;
  }

  loadScenario(frames = []) {
    for (const item of frames) {
      if (item instanceof Uint8Array || Array.isArray(item)) {
        this.enqueue(item);
      } else if (item && item.bytes) {
        this.enqueue(item.bytes, item.meta || {});
      }
    }
    return this;
  }

  clear() {
    this.queue = [];
    this.blockedDestructiveAttempts = [];
  }

  /**
   * Computes a deterministic delivery plan from the enqueued frames without
   * mutating any original frame bytes.
   */
  planDelivery() {
    const rng = createPrng(this.seed);
    const {
      dropRate,
      dropIndices,
      dropOpcodes,
      outOfOrderRate,
      swapPairs,
      baseLatencyMs,
      jitterMs,
      silentDisconnectAfterPackets,
      silentDisconnectAtMs,
    } = this.faults;

    const delivered = [];
    const dropped = [];
    let currentTimeMs = 0;
    let silentDisconnectTriggered = false;
    let silentDisconnectReason = null;

    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      const jitter = jitterMs > 0 ? Math.round((rng() * 2 - 1) * jitterMs * 100) / 100 : 0;
      const latencyMs = Math.max(0, Number((baseLatencyMs + jitter).toFixed(3)));
      currentTimeMs = Number((currentTimeMs + latencyMs).toFixed(3));

      if (silentDisconnectAfterPackets !== null && delivered.length >= silentDisconnectAfterPackets) {
        silentDisconnectTriggered = true;
        silentDisconnectReason = `packet-threshold:${silentDisconnectAfterPackets}`;
        dropped.push({ ...item, bytes: item.bytes.slice(), reason: 'silent-disconnect', scheduledAtMs: currentTimeMs });
        continue;
      }

      if (silentDisconnectAtMs !== null && currentTimeMs >= silentDisconnectAtMs) {
        silentDisconnectTriggered = true;
        silentDisconnectReason = `time-threshold:${silentDisconnectAtMs}ms`;
        dropped.push({ ...item, bytes: item.bytes.slice(), reason: 'silent-disconnect', scheduledAtMs: currentTimeMs });
        continue;
      }

      const explicitDrop = dropIndices.has(i) || (item.opcode !== null && dropOpcodes.has(item.opcode));
      const randomDrop = !explicitDrop && dropRate > 0 && rng() < dropRate;

      if (explicitDrop || randomDrop) {
        dropped.push({
          ...item,
          bytes: item.bytes.slice(),
          reason: explicitDrop ? 'explicit-drop' : 'stochastic-drop',
          scheduledAtMs: currentTimeMs,
        });
        continue;
      }

      delivered.push({
        originalSeq: item.seq,
        bytes: item.bytes.slice(),
        opcode: item.opcode,
        opcodeHex: item.opcodeHex,
        latencyMs,
        scheduledAtMs: currentTimeMs,
        reordered: false,
        source: SIMULATOR_SOURCE,
        isPhysicalHardware: false,
        meta: { ...item.meta },
      });
    }

    // Apply explicit out-of-order swaps first
    let reorderedCount = 0;
    for (const [a, b] of swapPairs) {
      if (a >= 0 && b >= 0 && a < delivered.length && b < delivered.length && a !== b) {
        const tmp = delivered[a];
        delivered[a] = delivered[b];
        delivered[b] = tmp;
        delivered[a].reordered = true;
        delivered[b].reordered = true;
        reorderedCount += 2;
      }
    }

    // Apply stochastic adjacent out-of-order delivery
    if (outOfOrderRate > 0 && delivered.length > 1) {
      for (let i = 0; i < delivered.length - 1; i++) {
        if (rng() < outOfOrderRate) {
          const tmp = delivered[i];
          delivered[i] = delivered[i + 1];
          delivered[i + 1] = tmp;
          delivered[i].reordered = true;
          delivered[i + 1].reordered = true;
          reorderedCount += 2;
          i++; // avoid cascading the same packet across the entire stream
        }
      }
    }

    const latencies = delivered.map((d) => d.latencyMs).sort((x, y) => x - y);
    return {
      ...this.metadata,
      seed: this.seed,
      delivered,
      dropped,
      silentDisconnectTriggered,
      silentDisconnectReason,
      blockedDestructiveAttempts: this.blockedDestructiveAttempts.map((x) => ({ ...x })),
      stats: {
        totalInput: this.queue.length,
        deliveredCount: delivered.length,
        droppedCount: dropped.length,
        reorderedCount,
        blockedDestructiveCount: this.blockedDestructiveAttempts.length,
        minLatencyMs: latencies.length ? latencies[0] : 0,
        p50LatencyMs: percentile(latencies, 50),
        p95LatencyMs: percentile(latencies, 95),
        maxLatencyMs: latencies.length ? latencies[latencies.length - 1] : 0,
        totalVirtualDurationMs: currentTimeMs,
      },
    };
  }

  replaySync() {
    return this.planDelivery();
  }

  async replayAsync(onFrame, { realTime = false, maxWaitMs = 20 } = {}) {
    if (typeof onFrame !== 'function') {
      throw new TypeError('replayAsync requires an onFrame(bytes, meta) callback.');
    }
    const plan = this.planDelivery();
    for (const entry of plan.delivered) {
      if (realTime && entry.latencyMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(maxWaitMs, entry.latencyMs)));
      }
      await onFrame(entry.bytes.slice(), {
        originalSeq: entry.originalSeq,
        opcode: entry.opcode,
        opcodeHex: entry.opcodeHex,
        latencyMs: entry.latencyMs,
        scheduledAtMs: entry.scheduledAtMs,
        reordered: entry.reordered,
        source: SIMULATOR_SOURCE,
        isPhysicalHardware: false,
      });
    }
    return plan;
  }
}

export function createBleReplaySimulator(options = {}) {
  return new BleReplaySimulator(options);
}

// ---------------------------------------------------------------------------
// Realistic Huion Note X10 Scenario Builder (Simulated)
// ---------------------------------------------------------------------------

export function createAgendaSessionScenario(options = {}) {
  const limits = options.limits || DEFAULT_X10_LIMITS;
  const batteryPercent = options.batteryPercent ?? 71;
  const memoryFree = options.memoryFree ?? 46;
  const memoryTotal = options.memoryTotal ?? 50;
  const pageCount = options.pageCount ?? 3;
  const livePointCount = options.livePointCount ?? 6;
  const includeFragmented0x8D = options.includeFragmented0x8D !== false;

  const frames = [
    buildDimensionsFrame(limits),
    buildConfigAckFrame(1, 3),
    buildConfigAckFrame(3, 2),
    buildChallengeFrame(12, 34, 56),
    buildAuthFrame(1),
    buildOnlineAckFrame(1),
  ];

  // Live pen stroke (0x8D)
  const livePoints = [];
  for (let i = 0; i < livePointCount; i++) {
    livePoints.push({
      x: 4000 + i * 320,
      y: 6000 + i * 240,
      press: i === livePointCount - 1 ? 0 : 2400 + i * 180,
      touch: i < livePointCount - 1,
    });
  }
  // Batch pairs of 0x8D samples (22 bytes) just like real Huion Note firmware
  for (let i = 0; i < livePoints.length; i += 2) {
    const batch = livePoints.slice(i, i + 2);
    const frame = buildOnlinePenFrame(batch);
    if (includeFragmented0x8D && i === 0 && frame.length === 22) {
      const [part1, part2] = fragmentBytes(frame, 7);
      frames.push(part1, part2);
    } else {
      frames.push(frame);
    }
  }

  // Vendor battery (0x8E) & memory (0x8F)
  frames.push(buildVendorBatteryFrame(batteryPercent));
  frames.push(buildVendorMemoryFrame(memoryFree, memoryTotal));

  // Offline page metadata & packets (0x85, 0x86, 0x87, 0x88)
  frames.push(buildPageCountFrame(pageCount));
  frames.push(buildPagePacketCountFrame(2));
  frames.push(
    buildOfflineInkPacket(
      1,
      [
        { x: 5000, y: 7000, press: 2200, pen_down: true },
        { x: 5400, y: 7300, press: 2600, pen_down: true },
      ],
      { opcode: 0x87 }
    )
  );
  frames.push(
    buildOfflineInkPacket(
      2,
      [
        { x: 5800, y: 7600, press: 2100, pen_down: true },
        { x: 5800, y: 7600, press: 0, pen_down: false },
      ],
      { opcode: 0x88 }
    )
  );

  return frames;
}

// ---------------------------------------------------------------------------
// Mock X10 Connection Adapter (compatible with x10-vendor-status.mjs / offline-x10.js)
// ---------------------------------------------------------------------------

export function createMockX10Connection(options = {}) {
  const limits = options.limits || DEFAULT_X10_LIMITS;
  const batteryPercent = options.batteryPercent ?? 71;
  const memoryFree = options.memoryFree ?? 46;
  const memoryTotal = options.memoryTotal ?? 50;
  const pages = options.pages || [
    [
      buildOfflineInkPacket(
        1,
        [
          { x: 4000, y: 5000, press: 2500, pen_down: true },
          { x: 4300, y: 5250, press: 2900, pen_down: true },
        ],
        { opcode: 0x87 }
      ),
    ],
  ];
  const silentDisconnectAfterCommands = options.silentDisconnectAfterCommands ?? null;
  const listeners = new Set();
  const txLog = [];
  const blockedDestructiveAttempts = [];
  let connected = true;
  let silentDisconnected = false;
  let commandCount = 0;

  const emit = (bytes) => {
    const copy = toBytes(bytes);
    queueMicrotask(() => {
      for (const fn of listeners) {
        try {
          fn(copy);
        } catch {
          // listener isolation
        }
      }
    });
  };

  return {
    source: SIMULATOR_SOURCE,
    isPhysicalHardware: false,
    hardwareValidationRequired: true,
    sessionKind: 'agenda-pura',
    offlineReading: false,
    get connected() {
      return connected;
    },
    get silentDisconnected() {
      return silentDisconnected;
    },
    get txLog() {
      return txLog.map((entry) => ({ ...entry }));
    },
    get blockedDestructiveAttempts() {
      return blockedDestructiveAttempts.map((entry) => ({ ...entry }));
    },
    async getMtu() {
      return options.mtu ?? 247;
    },
    subscribeFrames(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async send(rawBytes) {
      if (!connected) throw new Error('Simulated X10 disconnected.');
      const bytes = toBytes(rawBytes);
      const op = bytes[1];
      if (FORBIDDEN_SET.has(op)) {
        const blocked = {
          opcode: op,
          opcodeHex: '0x' + op.toString(16).toUpperCase(),
          blocked: true,
        };
        blockedDestructiveAttempts.push(blocked);
        assertNotForbiddenOpcode(op, 'MockX10Connection.send');
      }
      commandCount++;
      txLog.push({ seq: commandCount, opcode: op, opcodeHex: '0x' + op.toString(16).toUpperCase(), length: bytes.length });

      if (silentDisconnectAfterCommands !== null && commandCount > silentDisconnectAfterCommands) {
        silentDisconnected = true;
        return; // Simulates silent BLE drop: no response emitted, GATT still looks connected
      }

      if (op === 0x81) {
        emit(buildChallengeFrame(10, 20, 30));
        emit(buildAuthFrame(1));
      } else if (op === 0x95) {
        emit(buildDimensionsFrame(limits));
      } else if (op === 0x96) {
        emit(buildConfigAckFrame(bytes[3], bytes[4]));
      } else if (op === 0x85) {
        emit(buildPageCountFrame(Math.max(0, pages.length - 1)));
      } else if (op === 0x86) {
        const idx = bytes[3] | (bytes[4] << 8);
        const pagePackets = pages[idx] || [];
        emit(buildPagePacketCountFrame(pagePackets.length));
        for (const pkt of pagePackets) emit(pkt);
      } else if (op === 0x8d) {
        emit(buildOnlineAckFrame(1));
      } else if (op === 0x8e) {
        emit(buildVendorBatteryFrame(batteryPercent));
      } else if (op === 0x8f) {
        emit(buildVendorMemoryFrame(memoryFree, memoryTotal));
      }
    },
    disconnect() {
      connected = false;
      listeners.clear();
    },
  };
}
