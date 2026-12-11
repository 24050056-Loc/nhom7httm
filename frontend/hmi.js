(() => {
  'use strict';

  const SENSOR_PINS = { 1: 25, 2: 16, 3: 27, 4: 14, 5: 12, 6: 23, 7: 22, 8: 21, 9: 13 };
  const BIN_DEFS = [
    { key: 'plastic', label: 'Nhựa', sub: 'Bao bì · chai · hộp', icon: '♧', color: '#65d9a0', aliases: ['plastic', 'nhua', 'nhựa'] },
    { key: 'can', label: 'Lon', sub: 'Kim loại · lon nhôm', icon: '▣', color: '#f2bd60', aliases: ['can', 'metal', 'lon', 'kim_loai'] },
    { key: 'paper', label: 'Giấy', sub: 'Giấy · bìa · hộp giấy', icon: '▤', color: '#78b9ff', aliases: ['paper', 'giay', 'giấy'] },
    { key: 'mixed', label: 'Hỗn hợp', sub: 'Chưa nhận diện rõ', icon: '◈', color: '#bd9bfa', aliases: ['mixed', 'other', 'hon_hop', 'hỗn hợp'] }
  ];
  const WASTE_NAMES = { plastic: 'Nhựa', nhua: 'Nhựa', lon: 'Lon', can: 'Lon', metal: 'Lon', paper: 'Giấy', giay: 'Giấy', mixed: 'Hỗn hợp', hon_hop: 'Hỗn hợp', other: 'Hỗn hợp', khac: 'Hỗn hợp' };
  const STATUS_NAMES = { normal: 'Bình thường', binh_thuong: 'Bình thường', ok: 'Bình thường', sap_day: 'Sắp đầy', warning: 'Sắp đầy', nearly_full: 'Sắp đầy', full: 'Đầy', day: 'Đầy', error: 'Lỗi', loi: 'Lỗi' };
  const DEFAULT_URL = 'ws://broker.hivemq.com:8000/mqtt';
  const $ = (id) => document.getElementById(id);
  const state = {
    client: null, connected: false, mode: null, conveyor: null,
    sensors: Object.fromEntries(Object.keys(SENSOR_PINS).map((n) => [n, null])),
    opto: null, bins: {}, lastWaste: null, device: 'esp32-01', lastSeen: 0,
    reportedOnline: null, camera: 0, cameraOnline: null, cameraStreamOnline: false, proximity: null,
    recognition: 'waiting', events: []
  };

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const stamp = (value) => {
    if (!value) return new Date().toLocaleTimeString('vi-VN', { hour12: false });
    const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
    return Number.isNaN(date.getTime()) ? new Date().toLocaleTimeString('vi-VN', { hour12: false }) : date.toLocaleTimeString('vi-VN', { hour12: false });
  };
  const isActive = (value) => {
    if (value && typeof value === 'object') value = value.active ?? value.value ?? value.state;
    return value === true || value === 1 || ['1', 'true', 'on', 'active', 'detected', 'high'].includes(String(value).toLowerCase());
  };
  const wasteName = (raw) => {
    const key = String(raw ?? '').toLowerCase();
    return WASTE_NAMES[key] || raw || 'Chưa có';
  };
  const statusName = (raw, percent) => {
    if (raw != null && STATUS_NAMES[String(raw).toLowerCase()]) return STATUS_NAMES[String(raw).toLowerCase()];
    if (percent >= 100) return 'Đầy';
    if (percent >= 80) return 'Sắp đầy';
    return raw ? String(raw) : 'Bình thường';
  };

  function renderBins() {
    $('bin-grid').innerHTML = BIN_DEFS.map((def) => {
      const data = state.bins[def.key] || {};
      const received = data.count !== undefined || data.so_luong !== undefined || data.percent !== undefined || data.phan_tram_day !== undefined;
      const count = Number(data.count ?? data.so_luong);
      const capacity = Math.max(1, Number(data.capacity ?? data.suc_chua ?? 50));
      const rawPercent = data.percent ?? data.phan_tram_day ?? (received && Number.isFinite(count) ? count / capacity * 100 : null);
      const percent = rawPercent === null ? null : Math.max(0, Math.min(100, Number(rawPercent)));
      const status = received || data.status || data.trang_thai ? statusName(data.status ?? data.trang_thai, percent ?? 0) : 'Chưa nhận';
      const statusClass = /đầy|lỗi/i.test(status) ? 'full' : /sắp/i.test(status) ? 'warn' : '';
      return `<article class="bin-card" style="--bin-color:${def.color}">
        <div class="bin-head"><div class="bin-name"><span class="bin-symbol">${def.icon}</span><span><strong>${def.label}</strong><small>${def.sub}</small></span></div><span class="bin-state ${statusClass}">${esc(status)}</span></div>
        <div class="bin-count"><strong>${received && Number.isFinite(count) ? count : '—'}</strong><span>${received ? `/ ${capacity} vật thể` : 'Chờ dữ liệu ESP32'}</span><span class="bin-percent">${percent === null ? '—' : `${percent.toFixed(0)}%`}</span></div>
        <div class="progress"><i style="width:${percent ?? 0}%"></i></div><div class="bin-foot"><span>Mức đầy</span><span>${data.updatedAt ? `Cập nhật ${stamp(data.updatedAt)}` : 'Chờ dữ liệu ESP32'}</span></div>
      </article>`;
    }).join('');
    const hasCounts = BIN_DEFS.some((def) => state.bins[def.key]?.count !== undefined || state.bins[def.key]?.so_luong !== undefined);
    $('total-count').textContent = hasCounts ? BIN_DEFS.reduce((sum, def) => sum + Number(state.bins[def.key]?.count ?? state.bins[def.key]?.so_luong ?? 0), 0) : '—';
  }

  function renderSensors() {
    $('sensor-grid').innerHTML = Object.entries(SENSOR_PINS).map(([number, pin]) => {
      const value = state.sensors[number];
      const active = value !== null && isActive(value);
      const unknown = value === null;
      return `<div class="sensor-card ${active ? 'active' : ''}"><span class="sensor-number">${number}</span><span class="sensor-name"><strong>Cảm biến ${number}</strong><small>${unknown ? 'Đang chờ tín hiệu' : active ? 'Đầu vào đang tác động' : 'Không phát hiện'}</small></span><span class="gpio-chip">GPIO ${pin}</span><span class="signal-state ${unknown ? 'unknown' : active ? 'on' : ''}">${unknown ? 'Chưa nhận' : active ? 'Kích hoạt' : 'Bình thường'}</span></div>`;
    }).join('');
    const known = Object.values(state.sensors).filter((v) => v !== null);
    $('active-sensors').textContent = known.filter(isActive).length;
    $('sensor-summary').textContent = known.length ? `${known.length}/9 cảm biến có dữ liệu` : 'Chưa nhận trạng thái cảm biến';
    const opto = $('opto-state');
    opto.className = `signal-state ${state.opto === null ? 'unknown' : isActive(state.opto) ? 'on' : ''}`;
    opto.textContent = state.opto === null ? 'Chưa nhận' : isActive(state.opto) ? 'Kích hoạt' : 'Bình thường';
  }

  function renderControls() {
    const manual = state.mode === 'manual';
    $('mode-value').textContent = state.mode === 'auto' ? 'Tự động' : manual ? 'Chạy tay' : '—';
    $('mode-subtitle').textContent = state.mode ? (manual ? 'Có thể thử servo' : 'Phân loại theo kết quả nhận diện') : 'Chờ ESP32 gửi trạng thái';
    $('mode-auto').classList.toggle('selected', state.mode === 'auto' || !state.mode);
    $('mode-manual').classList.toggle('selected', manual);
    $('mode-auto').disabled = !state.connected;
    $('mode-manual').disabled = !state.connected;
    $('control-lock').textContent = !state.connected ? '🔒 Chưa kết nối MQTT' : !manual ? '🔒 Chuyển sang chạy tay để thử' : '● Có thể điều khiển servo';
    document.querySelectorAll('.servo-button').forEach((button) => { button.disabled = !state.connected || !manual; });
    // GPIO34 is input-only on the classic ESP32. Keep this control locked until the wiring is remapped.
    $('conveyor-toggle').disabled = true;
    $('conveyor-toggle').classList.toggle('on', state.conveyor === true);
    $('conveyor-status').textContent = state.conveyor === null ? 'Chưa nhận trạng thái · relay GPIO34 cần sửa' : state.conveyor ? 'ESP32 báo đang chạy · relay GPIO34 cần sửa' : 'ESP32 báo đã dừng · relay GPIO34 cần sửa';
  }

  function renderWaste() {
    if (!state.lastWaste) {
      $('waste-value').textContent = 'Chưa có';
      $('waste-confidence').textContent = 'Chờ kết quả từ máy tính';
      return;
    }
    $('waste-value').textContent = wasteName(state.lastWaste.type ?? state.lastWaste.loai ?? state.lastWaste.class);
    const confidence = Number(state.lastWaste.confidence ?? state.lastWaste.do_tin_cay);
    $('waste-confidence').textContent = Number.isFinite(confidence) ? `Độ tin cậy ${(confidence <= 1 ? confidence * 100 : confidence).toFixed(1)}%` : `Nhận lúc ${stamp(state.lastWaste.at ?? state.lastWaste.timestamp)}`;
  }

  function renderCamera() {
    [0, 1].forEach((index) => {
      const button = $(`camera-${index}`);
      button.classList.toggle('selected', state.camera === index);
      button.setAttribute('aria-pressed', String(state.camera === index));
      button.disabled = !state.connected;
    });
    const indicator = $('camera-indicator');
    const cameraOnline = state.cameraStreamOnline || state.cameraOnline === true;
    indicator.className = `camera-indicator ${cameraOnline ? 'online' : state.cameraOnline === false ? 'offline' : ''}`;
    $('camera-status').textContent = cameraOnline
      ? `Camera ${state.camera} đang phát hình`
      : state.cameraOnline === false
        ? `Camera ${state.camera} chưa mở`
        : `Camera ${state.camera} · chờ trạng thái`;
    $('proximity-status').textContent = state.recognition === 'detecting'
      ? 'Model đang nhận diện liên tục'
      : state.proximity === true
        ? 'Tiệm cận: đã phát hiện vật'
        : state.proximity === false
          ? 'Tiệm cận: chưa phát hiện vật'
          : 'Chờ trạng thái tiệm cận';
  }

  function initCameraStream() {
    const image = $('camera-feed');
    const placeholder = $('camera-feed-empty');
    const host = window.location.hostname || 'localhost';
    const streamUrl = `http://${host}:8766/stream`;
    let retryTimer = null;
    const connect = () => { image.src = `${streamUrl}?t=${Date.now()}`; };

    image.addEventListener('load', () => {
      state.cameraStreamOnline = true;
      placeholder.classList.add('hidden');
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      renderCamera();
    });
    image.addEventListener('error', () => {
      state.cameraStreamOnline = false;
      placeholder.classList.remove('hidden');
      placeholder.innerHTML = 'Không kết nối được luồng camera<br><small>Chạy webcam_detect.py rồi thử lại</small>';
      renderCamera();
      if (!retryTimer) retryTimer = setTimeout(connect, 3000);
    });
    connect();
  }

  function renderConnection() {
    const pill = $('mqtt-pill');
    pill.className = `connection-pill ${state.connected ? 'online' : ''}`;
    $('mqtt-label').textContent = state.connected ? 'MQTT đã kết nối' : 'MQTT chưa kết nối';
    const deviceOnline = state.lastSeen && Date.now() - state.lastSeen < 25000 && state.reportedOnline !== false;
    const status = $('device-status');
    status.className = `device-status ${deviceOnline ? 'online' : state.lastSeen ? 'offline' : ''}`;
    status.querySelector('span').textContent = deviceOnline ? 'ESP32 trực tuyến' : state.lastSeen ? 'ESP32 mất tín hiệu' : 'Chưa có dữ liệu';
    $('device-name').textContent = state.device;
    $('last-seen').textContent = state.lastSeen ? `Bản tin cuối từ ESP32: ${new Date(state.lastSeen).toLocaleTimeString('vi-VN', { hour12: false })}` : 'Chưa nhận bản tin từ ESP32';
  }

  function addEvent(kind, detail, source = 'ESP32', when = null) {
    state.events.unshift({ kind, detail, source, at: stamp(when) });
    state.events = state.events.slice(0, 8);
    $('event-list').innerHTML = state.events.map((event) => `<tr><td>${esc(event.at)}</td><td><span class="event-kind">${esc(event.kind)}</span></td><td>${esc(event.detail)}</td><td>${esc(event.source)}</td></tr>`).join('');
  }

  function updateBins(input) {
    if (!input || typeof input !== 'object') return;
    const bins = input.bins && typeof input.bins === 'object' ? input.bins : input;
    for (const def of BIN_DEFS) {
      const key = Object.keys(bins).find((name) => def.aliases.includes(name.toLowerCase()));
      if (key && bins[key] && typeof bins[key] === 'object') state.bins[def.key] = { ...(state.bins[def.key] || {}), ...bins[key], updatedAt: bins[key].updatedAt ?? bins[key].updated_at ?? input.timestamp ?? input.ts };
    }
    renderBins();
  }

  function handlePayload(topic, payload) {
    if (topic.endsWith('/trigger')) return;
    if (topic.endsWith('/result')) {
      state.lastWaste = { type: payload.trim() };
      renderWaste();
      addEvent('Phân loại rác', wasteName(payload.trim()), 'Máy tính');
      renderConnection();
      return;
    }
    let message;
    try { message = JSON.parse(payload); }
    catch { addEvent('Bản tin không phải JSON', payload.slice(0, 100), topic); return; }
    if (!message || typeof message !== 'object') return;
    state.lastSeen = Date.now();

    if (topic.endsWith('/status') || topic.endsWith('/telemetry')) {
      state.device = message.device ?? message.device_id ?? message.ma_thiet_bi ?? state.device;
      if (message.online !== undefined) state.reportedOnline = Boolean(message.online);
      const mode = String(message.mode ?? message.che_do ?? '').toLowerCase();
      if (['auto', 'automatic', 'tu_dong', 'tự động'].includes(mode)) state.mode = 'auto';
      if (['manual', 'chay_tay', 'thủ công'].includes(mode)) state.mode = 'manual';
      if (message.conveyor !== undefined || message.bang_chuyen_chay !== undefined) state.conveyor = Boolean(message.conveyor ?? message.bang_chuyen_chay);
      const sensors = message.sensors ?? message.sensor ?? message.cam_bien;
      if (sensors && typeof sensors === 'object') Object.entries(sensors).forEach(([key, value]) => { const id = String(key).replace(/^sensor[_-]?/i, ''); if (id in state.sensors) state.sensors[id] = value; });
      if (message.opto !== undefined) state.opto = message.opto;
      updateBins(message.bins ?? message);
      const waste = message.lastWaste ?? message.last_waste ?? message.detection;
      if (waste) state.lastWaste = typeof waste === 'string' ? { type: waste } : waste;
      if (message.camera === 0 || message.camera === 1) state.camera = message.camera;
      if (message.proximity !== undefined || message.prox !== undefined) state.proximity = isActive(message.proximity ?? message.prox);
      if (message.recognition) state.recognition = String(message.recognition);
      renderSensors(); renderWaste(); renderControls(); renderConnection(); renderCamera();
      return;
    }

    if (topic.endsWith('/sensors')) {
      const sensors = message.sensors ?? message.values ?? message;
      if (sensors && typeof sensors === 'object') Object.entries(sensors).forEach(([key, value]) => { const id = String(key).replace(/^sensor[_-]?/i, ''); if (id in state.sensors) state.sensors[id] = value; });
      if (message.opto !== undefined) state.opto = message.opto;
      renderSensors(); renderConnection(); return;
    }

    if (topic.endsWith('/sensor')) {
      const id = String(message.id ?? message.sensor_id ?? message.sensor ?? '').replace(/^sensor[_-]?/i, '');
      if (id in state.sensors) state.sensors[id] = message.value ?? message.state ?? message.active;
      if (message.opto !== undefined) state.opto = message.opto;
      renderSensors(); renderConnection(); return;
    }

    if (topic.endsWith('/bins')) { updateBins(message); renderConnection(); return; }

    if (topic.endsWith('/event')) {
      const waste = message.waste ?? message.detection ?? message;
      if (waste && (waste.type || waste.loai || waste.class)) state.lastWaste = typeof waste === 'string' ? { type: waste } : waste;
      renderWaste();
      addEvent(message.event ?? message.type ?? 'Phân loại rác', message.message ?? message.detail ?? wasteName(message.waste_type ?? waste.type ?? waste.loai ?? waste.class), message.source ?? state.device, message.timestamp ?? message.ts);
      renderConnection(); return;
    }

    if (topic.endsWith('/camera')) {
      if (message.camera === 0 || message.camera === 1) state.camera = message.camera;
      if (message.online !== undefined) state.cameraOnline = Boolean(message.online);
      if (message.recognition) state.recognition = String(message.recognition);
      renderCamera(); renderConnection(); return;
    }

    if (topic.endsWith('/ack')) {
      addEvent(message.ok === false ? 'Lệnh bị từ chối' : 'ESP32 xác nhận', message.message ?? message.command ?? payload.slice(0, 100), state.device, message.timestamp ?? message.ts);
      renderConnection();
    }
  }

  function renderServoButtons() {
    $('servo-list').innerHTML = [1, 2, 3].map((number) => `<button class="servo-button" data-servo="${number}" disabled>Thử servo ${number}<span>GPIO ${[19, 18, 17][number - 1]} · phân loại</span></button>`).join('');
    document.querySelectorAll('.servo-button').forEach((button) => button.addEventListener('click', () => sendCommand({ command: 'move_servo', servo: Number(button.dataset.servo), target: 'sort' })));
  }

  function sendCommand(command) {
    if (!state.connected || !state.client) return;
    const root = $('topic-root').value.trim().replace(/\/+$/, '');
    const payload = { ...command, request_id: (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`), timestamp: new Date().toISOString() };
    state.client.publish(`${root}/command`, JSON.stringify(payload), { qos: 1, retain: false }, (error) => {
      if (error) addEvent('Lỗi gửi lệnh', error.message, 'HMI');
      else addEvent('Đã gửi lệnh', command.command, 'HMI');
    });
  }

  function selectCamera(index) {
    if (!state.connected || !state.client || ![0, 1].includes(index)) return;
    const root = $('topic-root').value.trim().replace(/\/+$/, '');
    state.client.publish(`${root}/command`, `CAMERA:${index}`, { qos: 1, retain: false }, (error) => {
      if (error) {
        addEvent('Lỗi gửi lệnh', error.message, 'HMI');
        return;
      }
      state.camera = index;
      renderCamera();
      addEvent('Đã gửi lệnh', `Chọn camera ${index}`, 'HMI');
    });
  }

  function connectMqtt(config) {
    if (!window.mqtt?.connect) {
      $('form-message').textContent = 'Không tải được MQTT.js. Kiểm tra Internet hoặc kết nối broker riêng sau khi thư viện được tải.';
      $('mqtt-pill').className = 'connection-pill error'; return;
    }
    if (state.client) { state.client.end(true); state.client = null; }
    const root = config.root.replace(/\/+$/, '');
    $('form-message').textContent = 'Đang kết nối broker…';
    const client = window.mqtt.connect(config.url, {
      clientId: config.clientId, username: config.username || undefined, password: config.password || undefined,
      clean: true, connectTimeout: 8000, reconnectPeriod: 3000, keepalive: 30,
      rejectUnauthorized: true
    });
    state.client = client;
    client.on('connect', () => {
      state.connected = true;
      $('form-message').textContent = 'Đã kết nối. Đang đăng ký nhận trạng thái ESP32…';
      client.subscribe(`${root}/#`, { qos: 0 }, (error) => {
        if (error) $('form-message').textContent = `Kết nối được nhưng đăng ký topic lỗi: ${error.message}`;
        else $('form-message').textContent = `Đã kết nối và theo dõi ${root}/#`;
      });
      renderConnection(); renderControls(); renderCamera();
    });
    client.on('reconnect', () => { $('form-message').textContent = 'Mất kết nối, đang thử kết nối lại…'; });
    client.on('offline', () => { state.connected = false; renderConnection(); renderControls(); renderCamera(); });
    client.on('close', () => { state.connected = false; renderConnection(); renderControls(); renderCamera(); });
    client.on('error', (error) => { $('form-message').textContent = `MQTT: ${error.message}`; renderConnection(); renderCamera(); });
    client.on('message', (topic, bytes) => handlePayload(topic, bytes.toString()));
  }

  function initDialog() {
    const dialog = $('mqtt-dialog');
    const saved = JSON.parse(localStorage.getItem('ecosort-mqtt') || '{}');
    $('broker-url').value = saved.url || DEFAULT_URL;
    $('topic-root').value = saved.root || 'nhom7httm/esp32-01';
    $('client-id').value = saved.clientId || `hmi-${Math.random().toString(16).slice(2, 10)}`;
    $('mqtt-user').value = saved.username || '';
    $('topic-root').addEventListener('input', () => { $('topic-preview').textContent = `${$('topic-root').value.replace(/\/+$/, '')}/#`; });
    $('settings-open').addEventListener('click', () => dialog.showModal());
    $('settings-close').addEventListener('click', () => dialog.close());
    $('mqtt-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const config = { url: $('broker-url').value.trim(), root: $('topic-root').value.trim(), clientId: $('client-id').value.trim(), username: $('mqtt-user').value.trim(), password: $('mqtt-pass').value };
      if (!config.root || !config.clientId) { $('form-message').textContent = 'Vui lòng nhập topic gốc và client ID.'; return; }
      localStorage.setItem('ecosort-mqtt', JSON.stringify({ url: config.url, root: config.root, clientId: config.clientId, username: config.username }));
      connectMqtt(config);
    });
    $('disconnect-btn').addEventListener('click', () => {
      if (state.client) state.client.end(true);
      state.client = null; state.connected = false;
      $('form-message').textContent = 'Đã ngắt MQTT.';
      renderConnection(); renderControls(); renderCamera();
    });
  }

  function init() {
    $('clock').textContent = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('vi-VN', { hour12: false }); renderConnection(); }, 1000);
    $('mode-auto').addEventListener('click', () => sendCommand({ command: 'set_mode', mode: 'auto' }));
    $('mode-manual').addEventListener('click', () => sendCommand({ command: 'set_mode', mode: 'manual' }));
    $('clear-events').addEventListener('click', () => { state.events = []; $('event-list').innerHTML = '<tr><td colspan="4" class="empty-cell">Chưa có sự kiện MQTT.</td></tr>'; });
    $('camera-0').addEventListener('click', () => selectCamera(0));
    $('camera-1').addEventListener('click', () => selectCamera(1));
    renderServoButtons(); renderSensors(); renderBins(); renderWaste(); renderControls(); renderConnection(); renderCamera(); initCameraStream(); initDialog();
  }
  init();
})();
