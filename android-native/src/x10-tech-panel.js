/* Mi Note — Panel técnico opcional de diagnóstico BLE Huion X10.
 * Oculto por defecto: controlado por Feature Flag `bleTechPanel` (default: false).
 * Solo lectura: nunca envía comandos destructivos ni almacena trazos manuscritos.
 */
(function (root) {
  'use strict';

  const FLAG_NAME = 'bleTechPanel';
  const STORAGE_KEY = 'minote_flag_bleTechPanel';

  const STATE_LABELS = Object.freeze({
    disconnected: 'Desconectado',
    connecting: 'Conectando',
    handshaking: 'Handshake agenda',
    agenda_ready: 'Agenda lista',
    syncing: 'Sincronizando',
    reconnecting: 'Reconectando',
    silent_disconnect: 'Corte silencioso',
    error: 'Error BLE'
  });

  function isBleTechPanelEnabled(options = {}) {
    if (options && typeof options.bleTechPanel === 'boolean') {
      return options.bleTechPanel;
    }
    if (options && options.flags && typeof options.flags[FLAG_NAME] === 'boolean') {
      return options.flags[FLAG_NAME];
    }
    if (root.MiNoteFlags && typeof root.MiNoteFlags[FLAG_NAME] === 'boolean') {
      return root.MiNoteFlags[FLAG_NAME];
    }
    if (root.MiNoteFeatureFlags && typeof root.MiNoteFeatureFlags[FLAG_NAME] === 'boolean') {
      return root.MiNoteFeatureFlags[FLAG_NAME];
    }
    try {
      const store = options.storage || root.localStorage;
      if (store && typeof store.getItem === 'function') {
        return store.getItem(STORAGE_KEY) === 'true';
      }
    } catch {
      // Ignorar restricciones de storage.
    }
    return false;
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMetric(value, suffix = '') {
    if (value === null || value === undefined || value === '') return 'N/D';
    return `${value}${suffix}`;
  }

  function renderMarkup(snapshot) {
    const state = snapshot?.state || 'disconnected';
    const stateLabel = STATE_LABELS[state] || state;
    const rssi = snapshot?.rssi !== null && snapshot?.rssi !== undefined ? `${snapshot.rssi} dBm` : 'N/D';
    const battery = snapshot?.battery && typeof snapshot.battery.level === 'number'
      ? `${snapshot.battery.level}%`
      : 'N/D';
    const p50 = snapshot?.latency?.p50Ms;
    const p95 = snapshot?.latency?.p95Ms;
    const latencyText = p50 !== null && p50 !== undefined
      ? `${p50} / ${p95 ?? p50} ms`
      : 'N/D';
    const packets = formatMetric(snapshot?.packetsReceived ?? 0);
    const hz = snapshot?.hz !== null && snapshot?.hz !== undefined ? `${snapshot.hz} Hz` : '0 Hz';
    const errors = formatMetric(snapshot?.errors ?? 0);
    const reconnects = formatMetric(snapshot?.reconnectCount ?? 0);
    const silentDrops = formatMetric(snapshot?.silentDisconnectCount ?? 0);
    const syncState = snapshot?.syncState || 'idle';
    const queueDepth = formatMetric(snapshot?.queueDepth ?? 0);
    const ring = snapshot?.ringBuffer
      ? `${snapshot.ringBuffer.size}/${snapshot.ringBuffer.capacity} (ovf ${snapshot.ringBuffer.overwritten})`
      : '0/0';

    const recentErrors = Array.isArray(snapshot?.recentErrors) ? snapshot.recentErrors.slice(-3) : [];
    const errorsHtml = recentErrors.length
      ? `<ul class="x10-tech-errors">${recentErrors
          .map(e => `<li><code>${escapeHtml(e.code || 'err')}</code> ${escapeHtml(e.message || '')}</li>`)
          .join('')}</ul>`
      : '<p class="x10-tech-empty">Sin errores recientes.</p>';

    return `
      <div class="x10-tech-header">
        <div class="x10-tech-title-wrap">
          <strong class="x10-tech-title">Diagnóstico técnico BLE X10</strong>
          <span class="x10-tech-badge x10-tech-state-${escapeHtml(state)}">${escapeHtml(stateLabel)}</span>
        </div>
        <div class="x10-tech-controls">
          <button type="button" class="x10-tech-btn" data-action="copy">Copiar JSON</button>
          <button type="button" class="x10-tech-btn" data-action="hide">Ocultar</button>
        </div>
      </div>
      <div class="x10-tech-grid">
        <div class="x10-tech-cell"><span>Estado</span><strong>${escapeHtml(state)}</strong></div>
        <div class="x10-tech-cell"><span>RSSI</span><strong>${escapeHtml(rssi)}</strong></div>
        <div class="x10-tech-cell"><span>Batería</span><strong>${escapeHtml(battery)}</strong></div>
        <div class="x10-tech-cell"><span>Latencia p50/p95</span><strong>${escapeHtml(latencyText)}</strong></div>
        <div class="x10-tech-cell"><span>Paquetes</span><strong>${escapeHtml(packets)}</strong></div>
        <div class="x10-tech-cell"><span>Tasa</span><strong>${escapeHtml(hz)}</strong></div>
        <div class="x10-tech-cell"><span>Errores</span><strong>${escapeHtml(errors)}</strong></div>
        <div class="x10-tech-cell"><span>Reconexiones</span><strong>${escapeHtml(reconnects)}</strong></div>
        <div class="x10-tech-cell"><span>Cortes silenciosos</span><strong>${escapeHtml(silentDrops)}</strong></div>
        <div class="x10-tech-cell"><span>Sync</span><strong>${escapeHtml(syncState)}</strong></div>
        <div class="x10-tech-cell"><span>Cola FIFO</span><strong>${escapeHtml(queueDepth)}</strong></div>
        <div class="x10-tech-cell"><span>Ring buffer</span><strong>${escapeHtml(ring)}</strong></div>
      </div>
      <div class="x10-tech-footer">
        <span class="x10-tech-note">Solo telemetría técnica. Sin coordenadas ni comandos destructivos.</span>
        ${errorsHtml}
      </div>
    `;
  }

  function createBleTechPanel({
    container = null,
    getSnapshot = () => null,
    refreshMs = 1000,
    flags = null,
    bleTechPanel = undefined,
    storage = null,
    onCopy = null
  } = {}) {
    let enabled = isBleTechPanelEnabled({ flags, bleTechPanel, storage });
    let timer = null;
    let panelEl = null;
    let lastSnapshot = null;

    function ensureElement() {
      if (panelEl || !container || typeof container.ownerDocument?.createElement !== 'function') {
        return panelEl;
      }
      panelEl = container.ownerDocument.createElement('section');
      panelEl.className = 'x10-tech-panel';
      panelEl.dataset.featureFlag = FLAG_NAME;
      panelEl.setAttribute('aria-label', 'Diagnóstico técnico BLE Huion X10');
      panelEl.addEventListener('click', evt => {
        const action = evt?.target?.dataset?.action;
        if (action === 'hide') {
          setEnabled(false);
        } else if (action === 'copy') {
          const payload = JSON.stringify(lastSnapshot || {}, null, 2);
          if (typeof onCopy === 'function') {
            onCopy(payload);
          } else if (root.navigator?.clipboard?.writeText) {
            void root.navigator.clipboard.writeText(payload).catch(() => {});
          }
        }
      });
      container.appendChild(panelEl);
      return panelEl;
    }

    function update() {
      if (!enabled) {
        if (panelEl) {
          panelEl.hidden = true;
          panelEl.setAttribute('aria-hidden', 'true');
        }
        return null;
      }
      lastSnapshot = typeof getSnapshot === 'function' ? getSnapshot() : null;
      const el = ensureElement();
      if (el) {
        el.hidden = false;
        el.setAttribute('aria-hidden', 'false');
        el.innerHTML = renderMarkup(lastSnapshot);
      }
      return lastSnapshot;
    }

    function stopPolling() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }

    function startPolling() {
      stopPolling();
      if (!enabled || refreshMs <= 0) return;
      timer = setInterval(update, refreshMs);
    }

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (enabled) {
        update();
        startPolling();
      } else {
        stopPolling();
        if (panelEl) {
          panelEl.hidden = true;
          panelEl.setAttribute('aria-hidden', 'true');
        }
      }
      return enabled;
    }

    function destroy() {
      stopPolling();
      if (panelEl && panelEl.parentNode) {
        panelEl.parentNode.removeChild(panelEl);
      }
      panelEl = null;
    }

    if (enabled) {
      update();
      startPolling();
    }

    return {
      flagName: FLAG_NAME,
      isEnabled: () => enabled,
      setEnabled,
      update,
      destroy,
      getLastSnapshot: () => lastSnapshot
    };
  }

  const api = {
    FLAG_NAME,
    STORAGE_KEY,
    DEFAULT_ENABLED: false,
    STATE_LABELS,
    isBleTechPanelEnabled,
    renderMarkup,
    createBleTechPanel
  };

  root.MiNoteX10TechPanel = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
