(() => {
  'use strict';

  const INPUTS = {
    prox: { label: 'Tiệm cận camera', pin: 13 },
    bin1: { label: 'Cảm biến rổ giấy', pin: 32 },
    bin2: { label: 'Cảm biến rổ lon', pin: 17 },
    bin3: { label: 'Cảm biến rổ nhựa', pin: 33 },
    bin4: { label: 'Cảm biến rổ khác', pin: 23 }
  };
  const BIN_DEFS = [
    { key: 'plastic', label: 'Nhựa', sub: 'Bao bì · chai · hộp', icon: '♧', color: '#10b981', aliases: ['plastic', 'nhua', 'nhựa'] },
    { key: 'can', label: 'Lon', sub: 'Kim loại · lon nhôm', icon: '▣', color: '#d97706', aliases: ['can', 'metal', 'lon', 'kim_loai'] },
    { key: 'paper', label: 'Giấy', sub: 'Giấy · bìa · hộp giấy', icon: '▤', color: '#0284c7', aliases: ['paper', 'giay', 'giấy'] },
    { key: 'mixed', label: 'Hỗn hợp', sub: 'Chưa nhận diện rõ', icon: '◈', color: '#9333ea', aliases: ['mixed', 'other', 'hon_hop', 'hỗn hợp'] }
  ];
  const WASTE_NAMES = { plastic: 'Nhựa', nhua: 'Nhựa', lon: 'Lon', can: 'Lon', metal: 'Lon', paper: 'Giấy', giay: 'Giấy', mixed: 'Hỗn hợp', hon_hop: 'Hỗn hợp', other: 'Hỗn hợp', khac: 'Hỗn hợp' };
  const STATUS_NAMES = { normal: 'Bình thường', binh_thuong: 'Bình thường', ok: 'Bình thường', sap_day: 'Sắp đầy', warning: 'Sắp đầy', nearly_full: 'Sắp đầy', full: 'Đầy', day: 'Đầy', error: 'Lỗi', loi: 'Lỗi' };
  const SIM_TYPES = {
    paper:   { key: 'paper',   label: 'Giấy',    icon: '▤', color: '#0284c7', servo: 1, targetX: 25 },
    can:     { key: 'can',     label: 'Lon',     icon: '▣', color: '#d97706', servo: 2, targetX: 50 },
    plastic: { key: 'plastic', label: 'Nhựa',    icon: '♧', color: '#10b981', servo: 3, targetX: 75 },
    mixed:   { key: 'mixed',   label: 'Hỗn hợp', icon: '◈', color: '#9333ea', servo: 0, targetX: 92 }
  };
  const DEFAULT_URL = 'wss://broker.emqx.io:8084/mqtt';
  const $ = (id) => document.getElementById(id);
  const state = {
    client: null, connected: false, mode: null, conveyor: null,
    sensors: Object.fromEntries(Object.keys(INPUTS).map((n) => [n, null])),
    bins: {}, binFull: { paper: false, can: false, plastic: false, mixed: false }, lastWaste: null, device: 'esp32-rac-camera', lastSeen: 0,
    reportedOnline: null, events: [], cameraStreamOnline: false, servoMode: 'auto',
    camera: { index: null, online: null, recognition: null, requested: null, requestTimer: null, error: null },
    sim: { items: [], pausedByCam: false, camTimer: null }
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
      const status = state.binFull[def.key] ? 'Đầy' : received || data.status || data.trang_thai ? statusName(data.status ?? data.trang_thai, percent ?? 0) : 'Chưa nhận';
      const statusClass = /đầy|lỗi/i.test(status) ? 'full' : /sắp/i.test(status) ? 'warn' : '';
      return `<article class="bin-card magic-card" style="--bin-color:${def.color}">
        <div class="bin-head"><div class="bin-name"><span class="bin-symbol">${def.icon}</span><span><strong>${def.label}</strong><small>${def.sub}</small></span></div><span class="bin-state ${statusClass}">${esc(status)}</span></div>
        <div class="bin-count"><strong>${received && Number.isFinite(count) ? count : '—'}</strong><span>${received ? `/ ${capacity} vật thể` : 'Chờ dữ liệu ESP32'}</span><span class="bin-percent">${percent === null ? '—' : `${percent.toFixed(0)}%`}</span></div>
        <div class="progress"><i style="width:${percent ?? 0}%"></i></div><div class="bin-foot"><span>Mức đầy</span><span>${data.updatedAt ? `Cập nhật ${stamp(data.updatedAt)}` : 'Chờ dữ liệu ESP32'}</span></div>
      </article>`;
    }).join('');
    const hasCounts = BIN_DEFS.some((def) => state.bins[def.key]?.count !== undefined || state.bins[def.key]?.so_luong !== undefined);
    $('total-count').textContent = hasCounts ? BIN_DEFS.reduce((sum, def) => sum + Number(state.bins[def.key]?.count ?? state.bins[def.key]?.so_luong ?? 0), 0) : '—';
    syncSimBinCounts();
  }

  function renderSensors() {
    $('sensor-grid').innerHTML = Object.entries(INPUTS).map(([id, input], index) => {
      const value = state.sensors[id];
      const active = value !== null && isActive(value);
      const unknown = value === null;
      return `<div class="sensor-card ${active ? 'active' : ''}"><span class="sensor-number">${index + 1}</span><span class="sensor-name"><strong>${input.label}</strong><small>${unknown ? 'Đang chờ tín hiệu' : active ? 'Đầu vào đang tác động' : 'Không phát hiện'}</small></span><span class="gpio-chip">GPIO ${input.pin}</span><span class="signal-state ${unknown ? 'unknown' : active ? 'on' : ''}">${unknown ? 'Chưa nhận' : active ? 'Kích hoạt' : 'Bình thường'}</span></div>`;
    }).join('');
    const known = Object.values(state.sensors).filter((v) => v !== null);
    $('active-sensors').textContent = known.filter(isActive).length;
    $('sensor-summary').textContent = known.length ? `${known.length}/5 đầu vào có dữ liệu` : 'Chưa nhận trạng thái đầu vào';
  }

  function renderControls() {
    const running = state.conveyor === true;
    $('mode-value').textContent = state.conveyor === null ? '—' : running ? 'Đang chạy' : 'Đã dừng';
    $('mode-subtitle').textContent = state.conveyor === null ? 'Chờ bản tin MQTT /data' : running ? 'Băng chuyền đang hoạt động' : 'Băng chuyền đang dừng';
    $('mode-auto').classList.toggle('selected', running);
    $('mode-manual').classList.toggle('selected', state.conveyor === false);
    $('mode-auto').disabled = !state.connected;
    $('mode-manual').disabled = !state.connected;
    $('control-lock').textContent = !state.connected ? '🔒 Chưa kết nối MQTT' : '● Gửi START / STOP qua MQTT';
    const toggle = $('conveyor-toggle');
    if (toggle) {
      toggle.disabled = !state.connected;
      toggle.classList.toggle('on', state.conveyor === true);
    }
    const conveyorStatus = $('conveyor-status');
    if (conveyorStatus) {
      conveyorStatus.textContent = state.conveyor === null ? 'Chờ ESP32 gửi trạng thái' : running ? 'ESP32 báo đang chạy' : 'ESP32 báo đã dừng';
    }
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

  function initCameraStream() {
    const image = $('camera-feed');
    const placeholder = $('camera-feed-empty');
    const status = $('camera-feed-status');
    const pageHost = (window.location.hostname || 'localhost').toLowerCase();
    const host = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(pageHost) ? '127.0.0.1' : pageHost;
    const streamUrl = `http://${host}:8766/stream`;
    let retryTimer = null;
    const connect = () => { image.src = `${streamUrl}?t=${Date.now()}`; };

    image.addEventListener('load', () => {
      state.cameraStreamOnline = true;
      placeholder.style.display = 'none';
      status.textContent = 'Luồng video HTTP đang phát';
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    });
    image.addEventListener('error', () => {
      state.cameraStreamOnline = false;
      placeholder.style.display = 'grid';
      status.textContent = 'Chưa kết nối luồng video HTTP';
      if (!retryTimer) retryTimer = setTimeout(connect, 3000);
    });
    connect();
  }

  function renderCameraControls() {
    for (const index of [0, 1]) {
      const button = $(`camera-select-${index}`);
      button.disabled = !state.connected;
      const selected = state.camera.online === true && state.camera.index === index;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }

    const status = $('camera-mqtt-status');
    status.className = 'camera-mqtt-status';
    if (!state.connected) {
      status.textContent = 'Kết nối HMI với MQTT trước khi chọn camera.';
    } else if (state.camera.error) {
      status.classList.add('error');
      status.textContent = state.camera.error;
    } else if (state.camera.requested !== null) {
      status.classList.add('pending');
      status.textContent = `Đã gửi yêu cầu Camera ${state.camera.requested}; đang chờ webcam phản hồi qua MQTT.`;
    } else if (state.camera.online === true) {
      status.classList.add('online');
      const recognition = state.camera.recognition === 'detecting' ? ' · đang nhận diện' : '';
      status.textContent = `Camera ${state.camera.index} đã kết nối qua MQTT${recognition}.`;
    } else if (state.camera.online === false) {
      status.classList.add('offline');
      status.textContent = `Camera ${state.camera.index} chưa mở được hoặc đã ngắt kết nối. Kiểm tra webcam và quyền truy cập camera.`;
    } else {
      status.textContent = 'Chưa nhận trạng thái webcam. Hãy chạy webcam_detect.py và kiểm tra kết nối MQTT.';
    }
  }

  function selectCamera(index) {
    if (!state.connected || !state.client) {
      renderCameraControls();
      return;
    }
    if (state.camera.online === true && state.camera.index === index) {
      renderCameraControls();
      return;
    }

    const root = $('topic-root').value.trim().replace(/\/+$/, '');
    state.camera.requested = index;
    state.camera.error = null;
    if (state.camera.requestTimer) clearTimeout(state.camera.requestTimer);
    state.camera.requestTimer = setTimeout(() => {
      if (state.camera.requested !== index) return;
      state.camera.requested = null;
      state.camera.requestTimer = null;
      state.camera.error = `Không nhận được phản hồi từ Camera ${index}. Kiểm tra webcam_detect.py có đang chạy và cùng broker/topic không.`;
      renderCameraControls();
    }, 8000);
    renderCameraControls();

    state.client.publish(`${root}/command`, `CAMERA:${index}`, { qos: 1, retain: false }, (error) => {
      if (error) {
        if (state.camera.requestTimer) clearTimeout(state.camera.requestTimer);
        state.camera.requestTimer = null;
        state.camera.requested = null;
        state.camera.error = `Gửi lệnh chọn Camera ${index} thất bại: ${error.message}`;
        renderCameraControls();
        addEvent('Lỗi gửi lệnh camera', error.message, 'HMI');
        return;
      }
      addEvent('Đã gửi yêu cầu chọn camera', `Camera ${index}`, 'HMI');
    });
  }

  function handleCameraStatus(payload) {
    let message;
    try { message = JSON.parse(payload); }
    catch {
      addEvent('Trạng thái camera không hợp lệ', payload.slice(0, 100), 'MQTT');
      return;
    }
    if (!message || typeof message !== 'object') return;
    const index = Number(message.camera);
    if (!Number.isInteger(index) || ![0, 1].includes(index) || typeof message.online !== 'boolean') return;

    state.camera.index = index;
    state.camera.online = message.online;
    state.camera.recognition = String(message.recognition ?? '');
    state.camera.error = null;
    if (state.camera.requested === index) {
      state.camera.requested = null;
      if (state.camera.requestTimer) clearTimeout(state.camera.requestTimer);
      state.camera.requestTimer = null;
    }
    renderCameraControls();
    const detail = message.online ? `Camera ${index} đang ${state.camera.recognition || 'hoạt động'}.` : `Camera ${index} không hoạt động (${state.camera.recognition || 'offline'}).`;
    addEvent('Trạng thái camera', detail, 'Webcam');
  }

  function renderConnection() {
    renderServoControls();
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
    // HMI subscribes to root/# and therefore receives its own raw command
    // publishes on /cmd. Commands are plain text by design, not JSON; ESP32
    // acknowledgements arrive separately on /ack.
    if (topic.endsWith('/cmd')) return;
    if (topic.endsWith('/command')) {
      addEvent('Lệnh chọn camera qua MQTT', payload.trim(), 'MQTT');
      return;
    }
    if (topic.endsWith('/camera')) {
      handleCameraStatus(payload);
      return;
    }
    if (topic.endsWith('/result') || topic.endsWith('/trigger')) {
      state.lastSeen = Date.now();
      const value = payload.trim();
      if (topic.endsWith('/result')) {
        const shouldAnimate = state.sim.pausedByCam;
        const changedClass = state.lastWaste?.type !== value;
        state.lastWaste = { type: value };
        renderWaste();
        if (changedClass || shouldAnimate) addEvent('Camera phân loại', `Kết quả: ${wasteName(value)}`, state.device);
        if (shouldAnimate) {
          state.sim.pausedByCam = false;
          spawnWaste(value, { fromCamera: true });
          updateSimConveyorVisual();
        }
      } else {
        addEvent('Đã kích hoạt camera', value === 'DETECT' ? 'ESP32 yêu cầu chụp ảnh và nhận diện.' : value, state.device);
        if (value === 'DETECT') {
          state.sim.pausedByCam = true;
          setCameraScanning(true, 'Đang chụp & nhận diện...');
          updateSimConveyorVisual();
        }
      }
      renderConnection();
      return;
    }
    let message;
    try { message = JSON.parse(payload); }
    catch { addEvent('Bản tin không phải JSON', payload.slice(0, 100), topic); return; }
    if (!message || typeof message !== 'object') return;
    state.lastSeen = Date.now();

    if (topic.endsWith('/data')) {
      const countMap = { paper: message.ro1_giay, can: message.ro2_lon, plastic: message.ro3_nhua, mixed: message.ro4_khac };
      for (const [key, count] of Object.entries(countMap)) {
        if (count !== undefined) state.bins[key] = { ...(state.bins[key] || {}), count: Number(count), capacity: 50 };
      }
      if (message.conveyor !== undefined) state.conveyor = ['ON', 'RUNNING', 'TRUE', '1'].includes(String(message.conveyor).toUpperCase());
      if (message.system_state === 'WAIT_CAMERA') {
        state.sim.pausedByCam = true;
        setCameraScanning(true, 'Đang nhận diện...');
      } else if (message.system_state === 'RUNNING') {
        state.sim.pausedByCam = false;
      }
      if (message.last_item && message.last_item !== 'none') state.lastWaste = { type: message.last_item };
      const sensors = { prox: message.prox_1, bin1: message.ro1_sensor, bin2: message.ro2_sensor, bin3: message.ro3_sensor, bin4: message.ro4_sensor };
      Object.entries(sensors).forEach(([key, value]) => { if (value !== undefined) state.sensors[key] = value; });
      state.lastSeen = Date.now();
      state.device = message.device ?? state.device;
      renderBins(); renderSensors(); renderWaste(); renderControls(); renderConnection(); updateSimConveyorVisual(); updateSimBadge();
      return;
    }
    if (topic.endsWith('/alert')) {
      const fullMap = { paper: message.ro1_full, can: message.ro2_full, plastic: message.ro3_full, mixed: message.ro4_full };
      Object.entries(fullMap).forEach(([key, value]) => { if (value !== undefined) state.binFull[key] = Boolean(value); });
      state.lastSeen = Date.now();
      renderBins(); renderConnection();
      Object.entries(fullMap).forEach(([key, value]) => { if (value) addEvent('Cảnh báo thùng đầy', `Ngăn ${BIN_DEFS.find((bin) => bin.key === key)?.label || key} cần được dọn.`, state.device); });
      return;
    }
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
      renderSensors(); renderWaste(); renderControls(); renderConnection();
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

    if (topic.endsWith('/ack')) {
      if (typeof message.command === 'string') {
        if (message.command === 'SERVO:GET' && Number.isInteger(Number(message.home_angle)) && Number.isInteger(Number(message.open_angle))) {
          const homeAngle = Number(message.home_angle);
          const openAngle = Number(message.open_angle);
          $('servo-home-angle').value = homeAngle;
          $('servo-open-angle').value = openAngle;
          localStorage.setItem('ecosort-servo-home', homeAngle);
          localStorage.setItem('ecosort-servo-open', openAngle);
          $('servo-angle-status').textContent = `ESP32 đang dùng: đóng ${homeAngle}°, mở ${openAngle}°`;
        } else if (message.command === 'SERVO:GET' && message.ok === false) {
          $('servo-angle-status').textContent = 'Firmware ESP32 chưa hỗ trợ đọc góc; hãy nạp sketch mới.';
        }
        if (message.command === 'SERVO:MODE:MANUAL' && message.ok !== false) state.servoMode = 'manual';
        if (message.command === 'SERVO:MODE:AUTO' && message.ok !== false) state.servoMode = 'auto';
        const homeAngleMatch = message.command.match(/^SERVO:HOME:(\d{1,2})$/);
        if (homeAngleMatch && message.ok !== false) {
          $('servo-home-angle').value = homeAngleMatch[1];
          localStorage.setItem('ecosort-servo-home', homeAngleMatch[1]);
          $('servo-angle-status').textContent = `ESP32 đã lưu góc đóng ${homeAngleMatch[1]}° cho cả 3 servo.`;
        }
        const openAngleMatch = message.command.match(/^SERVO:OPEN:(\d{1,2})$/);
        if (openAngleMatch && message.ok !== false) {
          $('servo-open-angle').value = openAngleMatch[1];
          localStorage.setItem('ecosort-servo-open', openAngleMatch[1]);
          $('servo-angle-status').textContent = `ESP32 đã lưu góc mở ${openAngleMatch[1]}°; áp dụng ở lần mở tiếp theo.`;
        }
        renderServoControls();
      }
      addEvent(message.ok === false ? 'Lệnh bị từ chối' : 'ESP32 xác nhận', message.message ?? message.command ?? payload.slice(0, 100), state.device, message.timestamp ?? message.ts);
      renderConnection();
    }
  }

  function renderServoButtons() {
    $('servo-list').innerHTML = [1, 2, 3].map((number) => `<div class="servo-button">Servo ${number}<span>GPIO ${[22, 21, 4][number - 1]} · ${state.servoMode === 'auto' ? 'tự động' : 'thủ công'}</span><div class="servo-actions"><button type="button" data-servo="${number}" data-action="OPEN">Mở</button><button type="button" data-servo="${number}" data-action="CLOSE">Đóng</button></div></div>`).join('');
    $('servo-list').querySelectorAll('button[data-servo]').forEach((button) => {
      button.disabled = !state.connected || state.servoMode !== 'manual';
      button.addEventListener('click', () => sendCommand(`SERVO:${button.dataset.servo}:${button.dataset.action}`));
    });
    renderServoControls();
  }

  function renderServoControls() {
    const automatic = $('servo-mode-auto');
    const manual = $('servo-mode-manual');
    if (!automatic || !manual) return;
    automatic.disabled = !state.connected;
    manual.disabled = !state.connected;
    $('servo-home-save').disabled = !state.connected;
    $('servo-open-save').disabled = !state.connected;
    automatic.classList.toggle('selected', state.servoMode === 'auto');
    manual.classList.toggle('selected', state.servoMode === 'manual');
    $('servo-mode-status').textContent = !state.connected
      ? 'Kết nối MQTT để điều khiển servo'
      : state.servoMode === 'manual' ? 'Chế độ thủ công · chọn Mở hoặc Đóng' : 'Chế độ tự động';
    $('servo-list').querySelectorAll('button[data-servo]').forEach((button) => {
      button.disabled = !state.connected || state.servoMode !== 'manual';
    });
  }

  function sendCommand(command) {
    if (!state.connected || !state.client) return;
    const root = $('topic-root').value.trim().replace(/\/+$/, '');
    const mqttCommand = typeof command === 'string' ? command : command.command;
    state.client.publish(`${root}/cmd`, mqttCommand, { qos: 1, retain: false }, (error) => {
      if (error) addEvent('Lỗi gửi lệnh', error.message, 'HMI');
      else addEvent('Đã gửi lệnh', mqttCommand, 'HMI');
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
        else {
          $('form-message').textContent = `Đã kết nối và theo dõi ${root}/#`;
          client.publish(`${root}/cmd`, 'SERVO:GET', { qos: 1, retain: false });
        }
      });
      renderConnection(); renderControls(); renderCameraControls(); updateSimBadge(); updateSimConveyorVisual();
    });
    client.on('reconnect', () => { $('form-message').textContent = 'Mất kết nối, đang thử kết nối lại…'; });
    client.on('offline', () => { state.connected = false; renderConnection(); renderControls(); renderCameraControls(); updateSimBadge(); updateSimConveyorVisual(); });
    client.on('close', () => { state.connected = false; renderConnection(); renderControls(); renderCameraControls(); updateSimBadge(); updateSimConveyorVisual(); });
    client.on('error', (error) => { $('form-message').textContent = `MQTT: ${error.message}`; renderConnection(); });
    client.on('message', (topic, bytes) => handlePayload(topic, bytes.toString()));
  }

  function initDialog() {
    const dialog = $('mqtt-dialog');
    const saved = JSON.parse(localStorage.getItem('ecosort-mqtt') || '{}');
    $('broker-url').value = saved.url && saved.url !== 'ws://broker.hivemq.com:8000/mqtt' ? saved.url : DEFAULT_URL;
    $('topic-root').value = saved.root && saved.root !== 'nhom7httm/esp32-01' ? saved.root : 'phanloairac';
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
      renderConnection(); renderControls(); updateSimBadge(); updateSimConveyorVisual();
    });
  }

  function normalizeSimType(raw) {
    const k = String(raw ?? '').trim().toLowerCase();
    if (['paper', 'giay', 'giấy'].includes(k)) return SIM_TYPES.paper;
    if (['can', 'lon', 'metal', 'kim_loai'].includes(k)) return SIM_TYPES.can;
    if (['plastic', 'nhua', 'nhựa'].includes(k)) return SIM_TYPES.plastic;
    return SIM_TYPES.mixed;
  }

  function syncSimBinCounts() {
    for (const key of ['paper', 'can', 'plastic', 'mixed']) {
      const live = state.bins[key]?.count ?? state.bins[key]?.so_luong;
      const value = live !== undefined ? Number(live) : '—';
      const el = $(`sim-count-${key}`);
      if (el) el.textContent = value;
      const el3d = $(`sim3d-count-${key}`);
      if (el3d) el3d.textContent = value;
    }
  }

  function updateSimBadge() {
    const badge = $('sim-status-badge');
    const text = $('sim-status-text');
    if (!badge || !text) return;
    if (!state.connected) {
      badge.className = 'sim-badge paused';
      text.textContent = 'Chờ kết nối MQTT';
    } else if (!state.lastSeen) {
      badge.className = 'sim-badge paused';
      text.textContent = 'Đã kết nối · chờ ESP32';
    } else if (state.conveyor === true) {
      badge.className = 'sim-badge live';
      text.textContent = 'Đang chạy theo ESP32';
    } else {
      badge.className = 'sim-badge paused';
      text.textContent = 'ESP32 đang dừng băng chuyền';
    }
  }

  function updateSimConveyorVisual() {
    const conv = $('sim-conveyor');
    const prox = $('sim-prox');
    const running = state.connected && state.conveyor === true && !state.sim.pausedByCam;
    const proxActive = state.connected && ((state.sensors.prox !== null && isActive(state.sensors.prox)) || state.sim.pausedByCam);
    if (conv) conv.classList.toggle('paused', !running);
    if (prox) prox.classList.toggle('active', proxActive);
    window.EcoSortTwin3D?.setConveyorRunning(running);
    window.EcoSortTwin3D?.setProxActive(proxActive);
  }

  function setCameraScanning(scanning, label = null) {
    const cam = $('sim-camera');
    const badge = $('cam-detect-badge');
    if (cam) cam.classList.toggle('scanning', scanning);
    if (badge) {
      badge.classList.toggle('scanning', scanning);
      if (label) badge.textContent = label;
      else if (!scanning) badge.textContent = 'Sẵn sàng quét';
    }
    window.EcoSortTwin3D?.setCameraScanning(scanning);
  }

  function triggerServo(servoNum) {
    if (!servoNum) return;
    window.EcoSortTwin3D?.triggerServo(servoNum);
    const el = $(`sim-servo-${servoNum}`);
    if (!el) return;
    el.classList.add('active');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('active'), 550);
  }

  function hitBin(key) {
    window.EcoSortTwin3D?.hitBin(key);
    const bin = $(`sim-bin-${key}`);
    if (bin) {
      bin.classList.remove('hit');
      void bin.offsetWidth;
      bin.classList.add('hit');
      clearTimeout(bin._timer);
      bin._timer = setTimeout(() => bin.classList.remove('hit'), 420);
    }
  }

  function spawnWaste(rawType, { fromCamera = false } = {}) {
    const layer = $('waste-layer');
    const info = normalizeSimType(rawType);
    if (fromCamera) {
      setCameraScanning(true, `✓ ${info.label}`);
      clearTimeout(state.sim.camTimer);
      state.sim.camTimer = setTimeout(() => setCameraScanning(false), 900);
      if (info.servo === 1) triggerServo(1);
    }
    window.EcoSortTwin3D?.spawnWaste(info, { fromCamera });
    if (!layer || document.getElementById('sim-stage')?.classList.contains('has-3d')) {
      updateSimConveyorVisual();
      return;
    }
    const el = document.createElement('div');
    el.className = 'waste-item';
    el.style.setProperty('--wcolor', info.color);
    el.innerHTML = `<span class="w-ico">${info.icon}</span><span class="w-lbl">${info.label}</span>`;
    layer.appendChild(el);

    const item = {
      el,
      info,
      x: 25,
      y: 132,
      phase: info.servo === 1 ? 'dropping' : 'moving'
    };
    state.sim.items.push(item);
    updateSimConveyorVisual();
  }

  function initSimulation() {
    let lastTs = performance.now();

    updateSimBadge();
    syncSimBinCounts();
    updateSimConveyorVisual();

    function tick(now) {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      for (let i = state.sim.items.length - 1; i >= 0; i--) {
        const item = state.sim.items[i];
        if (item.phase === 'moving') {
          if (state.conveyor !== false) {
            item.x += 19 * dt;
          }
          if (item.x >= item.info.targetX) {
            item.x = item.info.targetX;
            item.phase = 'dropping';
            if (item.info.servo) triggerServo(item.info.servo);
          }
        } else if (item.phase === 'dropping') {
          item.y += 165 * dt;
          if (item.y >= 242) {
            hitBin(item.info.key);
            item.el.remove();
            state.sim.items.splice(i, 1);
            continue;
          }
        }

        item.el.style.left = `${item.x}%`;
        item.el.style.top = `${item.y}px`;
        if (item.phase === 'dropping') {
          const progress = Math.min(1, (item.y - 132) / 110);
          item.el.style.opacity = String(1 - progress * 0.55);
          item.el.style.transform = `translate(-50%,-50%) scale(${1 - progress * 0.18}) rotate(${progress * 18}deg)`;
        }
      }

      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
  }

  function initMagicCards() {
    document.addEventListener('mousemove', (event) => {
      const card = event.target.closest('.magic-card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
      card.style.setProperty('--my', `${event.clientY - rect.top}px`);
    });
  }

  function init() {
    $('clock').textContent = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('vi-VN', { hour12: false }); renderConnection(); }, 1000);
    $('mode-auto').addEventListener('click', () => sendCommand('START'));
    $('mode-manual').addEventListener('click', () => sendCommand('STOP'));
    $('conveyor-toggle')?.addEventListener('click', () => sendCommand(state.conveyor ? 'STOP' : 'START'));
    $('camera-select-0').addEventListener('click', () => selectCamera(0));
    $('camera-select-1').addEventListener('click', () => selectCamera(1));
    $('clear-events').addEventListener('click', () => { state.events = []; $('event-list').innerHTML = '<tr><td colspan="4" class="empty-cell">Chưa có sự kiện MQTT.</td></tr>'; });
    $('servo-mode-auto').addEventListener('click', () => sendCommand('SERVO:MODE:AUTO'));
    $('servo-mode-manual').addEventListener('click', () => sendCommand('SERVO:MODE:MANUAL'));
    $('servo-home-angle').value = localStorage.getItem('ecosort-servo-home') || '0';
    $('servo-open-angle').value = localStorage.getItem('ecosort-servo-open') || '55';
    $('servo-home-save').addEventListener('click', () => {
      const angle = Number($('servo-home-angle').value);
      if (!Number.isInteger(angle) || angle < 0 || angle > 90) {
        addEvent('Góc servo không hợp lệ', 'Nhập số nguyên từ 0 đến 90 độ.', 'HMI');
        return;
      }
      sendCommand(`SERVO:HOME:${angle}`);
    });
    $('servo-open-save').addEventListener('click', () => {
      const angle = Number($('servo-open-angle').value);
      if (!Number.isInteger(angle) || angle < 0 || angle > 90) {
        addEvent('Góc servo không hợp lệ', 'Nhập số nguyên từ 0 đến 90 độ.', 'HMI');
        return;
      }
      sendCommand(`SERVO:OPEN:${angle}`);
    });
    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.view-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        window.EcoSortTwin3D?.setView(btn.dataset.view);
      });
    });
    renderServoButtons(); renderServoControls(); renderSensors(); renderBins(); renderWaste(); renderControls(); renderCameraControls(); renderConnection(); initCameraStream(); initDialog(); initSimulation(); initMagicCards();
  }
  init();
})();
