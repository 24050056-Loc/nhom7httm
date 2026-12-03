import AsyncStorage from '@react-native-async-storage/async-storage';
import mqtt, { MqttClient } from 'mqtt';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

type Tab = 'hmi' | 'bins' | 'alerts' | 'sites' | 'stats';
type ApiConfig = { baseUrl: string };
type MqttConfig = { url: string; root: string; clientId: string; username: string; password: string; enabled: boolean };
type Bin = {
  thung_id: number; diem_id: number; diem_thu_gom: string; loai_ma: string; loai_rac: string;
  so_luong: number; suc_chua: number; phan_tram_day: number; trang_thai: string;
};
type AlertItem = { id: number; tao_luc: string; diem?: string; loai_rac?: string; noi_dung: string };
type Site = { id: number; ten: string; vi_tri?: string; hoat_dong: boolean };
type Stat = { ngay: string; loai_rac: string; so_luong: number; khong_nhan_ra: number };
type EventItem = { id: number; time: string; title: string; detail: string };
type MqttBin = { count?: number; capacity?: number; percent?: number; status?: string };

const COLORS = {
  bg: '#0a1210', surface: '#101b18', surface2: '#14231c', line: '#26372f',
  text: '#e9f1ed', muted: '#87978e', mint: '#68e0a2', amber: '#f4bd61',
  red: '#ff7775', blue: '#78b9ff', violet: '#bd9bfa',
};
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'hmi', label: 'HMI', icon: '⌂' },
  { key: 'bins', label: 'Thùng', icon: '▤' },
  { key: 'alerts', label: 'Cảnh báo', icon: '!' },
  { key: 'sites', label: 'Điểm', icon: '⌖' },
  { key: 'stats', label: 'Thống kê', icon: '▥' },
];
const WASTE_TYPES = [
  { key: 'nhua', label: 'Nhựa' }, { key: 'lon', label: 'Lon' },
  { key: 'giay', label: 'Giấy' }, { key: '', label: 'Không nhận ra' },
];
const SENSOR_PINS = [25, 16, 27, 14, 12, 23, 22, 21, 13];
const MQTT_BIN_TYPES = [
  { key: 'plastic', label: 'Nhựa', aliases: ['plastic', 'nhua', 'nhựa'], color: COLORS.mint },
  { key: 'can', label: 'Lon', aliases: ['can', 'metal', 'lon', 'kim_loai'], color: COLORS.amber },
  { key: 'paper', label: 'Giấy', aliases: ['paper', 'giay', 'giấy'], color: COLORS.blue },
  { key: 'mixed', label: 'Hỗn hợp', aliases: ['mixed', 'other', 'hon_hop', 'hỗn hợp'], color: COLORS.violet },
];
const API_STORAGE = 'ecosort-mobile-api';
const MQTT_STORAGE = 'ecosort-mobile-mqtt';
const DEFAULT_MQTT: MqttConfig = {
  url: 'ws://broker.hivemq.com:8000/mqtt', root: 'nhom7httm/esp32-01',
  clientId: `eco-${Math.random().toString(16).slice(2, 10)}`, username: '', password: '', enabled: false,
};

function isActive(value: unknown): boolean {
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    value = item.active ?? item.value ?? item.state;
  }
  return value === true || value === 1 || ['1', 'true', 'on', 'active', 'detected', 'high'].includes(String(value).toLowerCase());
}

function displayStatus(status?: string): string {
  const names: Record<string, string> = {
    binh_thuong: 'Bình thường', sap_day: 'Sắp đầy', day: 'Đầy', loi: 'Lỗi',
    normal: 'Bình thường', warning: 'Sắp đầy', full: 'Đầy', error: 'Lỗi',
  };
  return names[String(status || '').toLowerCase()] || status || 'Chưa nhận';
}

function wasteName(raw?: string): string {
  const names: Record<string, string> = {
    nhua: 'Nhựa', plastic: 'Nhựa', lon: 'Lon', can: 'Lon', metal: 'Lon',
    giay: 'Giấy', paper: 'Giấy', hon_hop: 'Hỗn hợp', mixed: 'Hỗn hợp', other: 'Hỗn hợp',
  };
  return names[String(raw || '').toLowerCase()] || raw || 'Chưa có';
}

async function request<T>(baseUrl: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new Error('Hãy nhập địa chỉ backend trong Cài đặt.');
  let response: Response;
  try {
    response = await fetch(`${base}/api/${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Không kết nối được backend. Kiểm tra địa chỉ IP, Wi-Fi và máy chủ FastAPI.');
  }
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const error = await response.json();
      message = error.detail || message;
    } catch { /* Response may not contain JSON. */ }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

function Card({ children, style }: { children: React.ReactNode; style?: object }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

function Heading({ title, subtitle }: { title: string; subtitle?: string }) {
  return <View style={styles.heading}><Text style={styles.headingTitle}>{title}</Text>{subtitle ? <Text style={styles.muted}>{subtitle}</Text> : null}</View>;
}

function ActionButton({ label, onPress, secondary = false, disabled = false }: {
  label: string; onPress: () => void; secondary?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [
      styles.button, secondary ? styles.buttonSecondary : styles.buttonPrimary,
      disabled && styles.disabled, pressed && !disabled && styles.pressed,
    ]}>
      <Text style={[styles.buttonText, secondary && styles.buttonSecondaryText]}>{label}</Text>
    </Pressable>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>('hmi');
  const [apiConfig, setApiConfig] = useState<ApiConfig>({ baseUrl: 'http://localhost:8000' });
  const [mqttConfig, setMqttConfig] = useState<MqttConfig>(DEFAULT_MQTT);
  const [ready, setReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftApi, setDraftApi] = useState(apiConfig.baseUrl);
  const [draftMqtt, setDraftMqtt] = useState<MqttConfig>(DEFAULT_MQTT);
  const [bins, setBins] = useState<Bin[]>([]);
  const [priorities, setPriorities] = useState<Bin[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [stats, setStats] = useState<Stat[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mqttConnected, setMqttConnected] = useState(false);
  const [mqttError, setMqttError] = useState('');
  const [sensors, setSensors] = useState<(unknown | null)[]>(Array(9).fill(null));
  const [mqttBins, setMqttBins] = useState<Record<string, MqttBin>>({});
  const [opto, setOpto] = useState<unknown | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [lastWaste, setLastWaste] = useState<Record<string, unknown> | null>(null);
  const [device, setDevice] = useState('esp32-01');
  const [lastSeen, setLastSeen] = useState<number | null>(null);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [siteName, setSiteName] = useState('');
  const [siteAddress, setSiteAddress] = useState('');
  const clientRef = useRef<MqttClient | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [apiSaved, mqttSaved] = await Promise.all([
          AsyncStorage.getItem(API_STORAGE), AsyncStorage.getItem(MQTT_STORAGE),
        ]);
        if (apiSaved) setApiConfig(JSON.parse(apiSaved));
        if (mqttSaved) setMqttConfig({ ...DEFAULT_MQTT, ...JSON.parse(mqttSaved) });
      } catch {
        setError('Không đọc được cấu hình đã lưu trên thiết bị.');
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const refresh = useCallback(async (showSpinner = true) => {
    if (showSpinner) setLoading(true);
    setError('');
    try {
      const [binRows, priorityRows, alertRows, siteRows, statRows] = await Promise.all([
        request<Bin[]>(apiConfig.baseUrl, 'thung'),
        request<Bin[]>(apiConfig.baseUrl, 'uu-tien'),
        request<AlertItem[]>(apiConfig.baseUrl, 'canh-bao'),
        request<Site[]>(apiConfig.baseUrl, 'diem-thu-gom'),
        request<Stat[]>(apiConfig.baseUrl, 'thong-ke?so_ngay=7'),
      ]);
      setBins(binRows);
      setPriorities(priorityRows);
      setAlerts(alertRows);
      setSites(siteRows);
      setStats(statRows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được dữ liệu.');
    } finally {
      setLoading(false);
    }
  }, [apiConfig.baseUrl]);

  useEffect(() => {
    if (!ready) return;
    refresh();
    const timer = setInterval(() => refresh(false), 15000);
    return () => clearInterval(timer);
  }, [ready, refresh]);

  const addEvent = useCallback((title: string, detail: string) => {
    setEvents(current => [{ id: Date.now() + Math.random(), time: new Date().toLocaleTimeString('vi-VN'), title, detail }, ...current].slice(0, 8));
  }, []);

  const updateMqttBins = useCallback((input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const root = input as Record<string, unknown>;
    const binsInput = root.bins && typeof root.bins === 'object' && !Array.isArray(root.bins)
      ? root.bins as Record<string, unknown>
      : root;
    setMqttBins(current => {
      const next = { ...current };
      MQTT_BIN_TYPES.forEach(type => {
        const key = Object.keys(binsInput).find(name => type.aliases.includes(name.toLowerCase()));
        const value = key ? binsInput[key] : undefined;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const bin = value as Record<string, unknown>;
        const count = Number(bin.count ?? bin.so_luong);
        const capacity = Number(bin.capacity ?? bin.suc_chua);
        const percent = Number(bin.percent ?? bin.phan_tram_day ?? (Number.isFinite(count) && Number.isFinite(capacity) && capacity > 0 ? count / capacity * 100 : NaN));
        next[type.key] = {
          count: Number.isFinite(count) ? count : undefined,
          capacity: Number.isFinite(capacity) && capacity > 0 ? capacity : undefined,
          percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : undefined,
          status: String(bin.status ?? bin.trang_thai ?? ''),
        };
      });
      return next;
    });
  }, []);

  const handleMqttMessage = useCallback((topicName: string, bytes: Buffer) => {
    const payload = bytes.toString();
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      addEvent('Bản tin không phải JSON', payload.slice(0, 80));
      return;
    }
    setLastSeen(Date.now());
    if (topicName.endsWith('/status') || topicName.endsWith('/telemetry')) {
      setDevice(String(message.device ?? message.device_id ?? message.ma_thiet_bi ?? 'esp32-01'));
      const reportedMode = String(message.mode ?? message.che_do ?? '').toLowerCase();
      if (['auto', 'automatic', 'tu_dong', 'tự động'].includes(reportedMode)) setMode('auto');
      else if (['manual', 'chay_tay', 'thủ công'].includes(reportedMode)) setMode('manual');
      const incomingSensors = message.sensors ?? message.sensor ?? message.cam_bien;
      if (incomingSensors && typeof incomingSensors === 'object') {
        setSensors(current => {
          const next = [...current];
          Object.entries(incomingSensors).forEach(([key, value]) => {
            const id = Number(key.replace(/^sensor[_-]?/i, '')) - 1;
            if (id >= 0 && id < next.length) next[id] = value;
          });
          return next;
        });
      }
      if (message.opto !== undefined) setOpto(message.opto);
      const waste = message.lastWaste ?? message.last_waste ?? message.detection;
      if (waste) setLastWaste(typeof waste === 'object' && !Array.isArray(waste) ? waste as Record<string, unknown> : { type: String(waste) });
      updateMqttBins(message.bins ?? message);
      return;
    }
    if (topicName.endsWith('/sensors')) {
      const incomingSensors = message.sensors ?? message.values ?? message;
      if (incomingSensors && typeof incomingSensors === 'object') {
        setSensors(current => {
          const next = [...current];
          Object.entries(incomingSensors).forEach(([key, value]) => {
            const id = Number(key.replace(/^sensor[_-]?/i, '')) - 1;
            if (id >= 0 && id < next.length) next[id] = value;
          });
          return next;
        });
      }
      if (message.opto !== undefined) setOpto(message.opto);
      return;
    }
    if (topicName.endsWith('/bins')) {
      updateMqttBins(message);
      return;
    }
    if (topicName.endsWith('/event')) {
      const waste = message.waste ?? message.detection ?? message;
      const wasteData = waste && typeof waste === 'object' && !Array.isArray(waste) ? waste as Record<string, unknown> : null;
      if (typeof waste === 'string') setLastWaste({ type: waste });
      else if (wasteData?.type || wasteData?.loai || wasteData?.class) setLastWaste(wasteData);
      addEvent(
        String(message.event ?? message.type ?? 'Phân loại rác'),
        String(message.message ?? message.detail ?? wasteName(String(message.waste_type ?? wasteData?.type ?? wasteData?.loai ?? ''))),
      );
      return;
    }
    if (topicName.endsWith('/ack')) addEvent(message.ok === false ? 'Lệnh bị từ chối' : 'ESP32 xác nhận', String(message.message ?? message.command ?? payload.slice(0, 80)));
  }, [addEvent, updateMqttBins]);

  useEffect(() => {
    if (!ready || !mqttConfig.enabled) return;
    setMqttError('');
    const root = mqttConfig.root.trim().replace(/\/+$/, '');
    const client = mqtt.connect(mqttConfig.url, {
      clientId: mqttConfig.clientId,
      username: mqttConfig.username || undefined,
      password: mqttConfig.password || undefined,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000,
      keepalive: 30,
    });
    clientRef.current = client;
    client.on('connect', () => {
      setMqttConnected(true);
      client.subscribe(`${root}/#`, { qos: 0 }, error => {
        if (error) setMqttError(`Đăng ký topic lỗi: ${error.message}`);
      });
    });
    client.on('message', handleMqttMessage);
    client.on('error', error => setMqttError(error.message));
    client.on('offline', () => setMqttConnected(false));
    client.on('close', () => setMqttConnected(false));
    return () => {
      client.end(true);
      if (clientRef.current === client) clientRef.current = null;
      setMqttConnected(false);
    };
  }, [ready, mqttConfig, handleMqttMessage]);

  const saveApiConfig = async () => {
    const next = { baseUrl: draftApi.trim().replace(/\/+$/, '') };
    if (!/^https?:\/\//i.test(next.baseUrl)) {
      Alert.alert('Địa chỉ chưa hợp lệ', 'Địa chỉ backend cần bắt đầu bằng http:// hoặc https://');
      return;
    }
    try {
      await AsyncStorage.setItem(API_STORAGE, JSON.stringify(next));
      setApiConfig(next);
      setSettingsOpen(false);
      setTimeout(() => refresh(), 0);
    } catch {
      Alert.alert('Lỗi', 'Không lưu được cấu hình backend.');
    }
  };

  const saveMqttConfig = async (enabled: boolean) => {
    const next = { ...draftMqtt, enabled, root: draftMqtt.root.trim().replace(/\/+$/, '') };
    if (enabled && (!next.url.trim() || !next.root || !next.clientId.trim())) {
      Alert.alert('Thiếu cấu hình', 'Nhập broker, topic gốc và Client ID trước khi kết nối.');
      return;
    }
    try {
      await AsyncStorage.setItem(MQTT_STORAGE, JSON.stringify({ ...next, password: '' }));
      setMqttConfig(next);
      setSettingsOpen(false);
    } catch {
      Alert.alert('Lỗi', 'Không lưu được cấu hình MQTT.');
    }
  };

  const sendCommand = (command: Record<string, unknown>) => {
    const client = clientRef.current;
    if (!mqttConnected || !client) return;
    const payload = { ...command, request_id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`, timestamp: new Date().toISOString() };
    client.publish(`${mqttConfig.root.replace(/\/+$/, '')}/command`, JSON.stringify(payload), { qos: 1, retain: false }, error => {
      if (error) addEvent('Lỗi gửi lệnh', error.message);
      else addEvent('Đã gửi lệnh', String(command.command));
    });
  };

  const cleanBin = async (id: number) => {
    try {
      await request(apiConfig.baseUrl, `thung/${id}/don`, 'POST');
      await refresh(false);
      Alert.alert('Đã ghi nhận', 'Thùng đã được đánh dấu là đã dọn.');
    } catch (e) {
      Alert.alert('Không thể dọn thùng', e instanceof Error ? e.message : 'Có lỗi xảy ra.');
    }
  };

  const submitWaste = async (wasteType: string) => {
    const activeSite = sites.find(site => site.hoat_dong);
    if (!activeSite) {
      Alert.alert('Chưa có điểm thu gom', 'Hãy tạo hoặc bật một điểm thu gom trước.');
      return;
    }
    try {
      const result = await request<{ thung_id: number; trang_thai: string }>(apiConfig.baseUrl, 'bo-rac', 'POST', {
        diem_id: activeSite.id, loai_ma: wasteType || null, do_tin_cay: 0.9,
      });
      await refresh(false);
      Alert.alert('Đã gửi mô phỏng', `Thùng #${result.thung_id} · ${displayStatus(result.trang_thai)}`);
    } catch (e) {
      Alert.alert('Không gửi được', e instanceof Error ? e.message : 'Có lỗi xảy ra.');
    }
  };

  const createSite = async () => {
    if (!siteName.trim()) {
      Alert.alert('Thiếu tên điểm', 'Nhập tên điểm thu gom.');
      return;
    }
    try {
      await request(apiConfig.baseUrl, 'diem-thu-gom', 'POST', { ten: siteName.trim(), vi_tri: siteAddress.trim() || null });
      setSiteName('');
      setSiteAddress('');
      await refresh(false);
    } catch (e) {
      Alert.alert('Không tạo được điểm', e instanceof Error ? e.message : 'Có lỗi xảy ra.');
    }
  };

  const toggleSite = async (site: Site) => {
    try {
      await request(apiConfig.baseUrl, `diem-thu-gom/${site.id}`, 'PUT', {
        ten: site.ten, vi_tri: site.vi_tri || '', hoat_dong: !site.hoat_dong,
      });
      await refresh(false);
    } catch (e) {
      Alert.alert('Không cập nhật được', e instanceof Error ? e.message : 'Có lỗi xảy ra.');
    }
  };

  const statsMax = useMemo(() => Math.max(1, ...stats.map(item => Number(item.so_luong))), [stats]);
  const activeSensors = sensors.filter(value => value !== null && isActive(value)).length;
  const totalWaste = bins.reduce((total, bin) => total + Number(bin.so_luong || 0), 0);

  const renderHmi = () => (
    <>
      <Card style={styles.heroCard}>
        <Text style={styles.eyebrow}>SMART WASTE SORTING</Text>
        <Text style={styles.heroTitle}>Trung tâm vận hành</Text>
        <Text style={styles.muted}>Theo dõi thiết bị, cảm biến và phân loại rác.</Text>
        <View style={styles.deviceRow}>
          <View style={styles.deviceIcon}><Text style={styles.mintText}>⌘</Text></View>
          <View style={{ flex: 1 }}><Text style={styles.mutedSmall}>THIẾT BỊ ESP32</Text><Text style={styles.deviceName}>{device}</Text></View>
          <View style={[styles.statusDot, { backgroundColor: lastSeen && Date.now() - lastSeen < 25000 ? COLORS.mint : COLORS.amber }]} />
          <Text style={styles.statusText}>{lastSeen ? 'Có dữ liệu' : 'Chưa có dữ liệu'}</Text>
        </View>
      </Card>
      <View style={styles.metricRow}>
        <Card style={styles.metric}><Text style={styles.mutedSmall}>MQTT</Text><Text style={[styles.metricValue, { color: mqttConnected ? COLORS.mint : COLORS.amber }]}>{mqttConnected ? 'Đã kết nối' : 'Ngoại tuyến'}</Text></Card>
        <Card style={styles.metric}><Text style={styles.mutedSmall}>CHẾ ĐỘ</Text><Text style={styles.metricValue}>{mode === 'auto' || mode === 'tu_dong' ? 'Tự động' : mode ? 'Chạy tay' : '—'}</Text></Card>
      </View>
      <View style={styles.metricRow}>
        <Card style={styles.metric}><Text style={styles.mutedSmall}>TỔNG VẬT THỂ</Text><Text style={styles.metricValue}>{bins.length ? totalWaste : '—'}</Text></Card>
        <Card style={styles.metric}><Text style={styles.mutedSmall}>CẢM BIẾN KÍCH HOẠT</Text><Text style={styles.metricValue}>{activeSensors}<Text style={styles.metricDenom}> / 9</Text></Text></Card>
      </View>
      {mqttError ? <Text style={styles.errorText}>{mqttError}</Text> : null}
      <Card>
        <View style={styles.rowBetween}><Text style={styles.cardTitle}>Nhận diện gần nhất</Text><Text style={styles.mutedSmall}>{lastWaste ? 'MQTT' : 'ESP32'}</Text></View>
        <Text style={styles.wasteTitle}>{wasteName(String(lastWaste?.type ?? lastWaste?.loai ?? lastWaste?.class ?? ''))}</Text>
        {lastWaste ? <Text style={styles.muted}>Độ tin cậy: {(() => {
          const value = Number(lastWaste.confidence ?? lastWaste.do_tin_cay);
          return Number.isFinite(value) ? `${(value <= 1 ? value * 100 : value).toFixed(1)}%` : '—';
        })()}</Text> : <Text style={styles.muted}>Chờ kết quả nhận diện từ thiết bị.</Text>}
      </Card>
      <Card>
        <View style={styles.rowBetween}><Text style={styles.cardTitle}>Trạng thái các ngăn</Text><Text style={styles.mutedSmall}>MQTT</Text></View>
        {MQTT_BIN_TYPES.map(type => {
          const bin = mqttBins[type.key];
          const percent = bin?.percent;
          return <View key={type.key} style={styles.mqttBinRow}>
            <View style={styles.rowBetween}><Text style={styles.bodyText}>{type.label}</Text><Text style={[styles.mutedSmall, { color: type.color }]}>
              {percent === undefined ? displayStatus(bin?.status) : `${percent.toFixed(0)}%`}
            </Text></View>
            <View style={styles.rowBetween}><Text style={styles.mutedSmall}>
              {bin?.count === undefined ? 'Chờ dữ liệu ESP32' : `${bin.count} / ${bin.capacity ?? '—'} vật thể`}
            </Text></View>
            <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percent ?? 0}%`, backgroundColor: type.color }]} /></View>
          </View>;
        })}
      </Card>
      <Card>
        <View style={styles.rowBetween}><Text style={styles.cardTitle}>Cảm biến & GPIO</Text><Text style={styles.mutedSmall}>OPTO · GPIO 15</Text></View>
        <View style={styles.sensorGrid}>
          {SENSOR_PINS.map((pin, index) => {
            const value = sensors[index];
            const active = value !== null && isActive(value);
            return <View key={pin} style={styles.sensorItem}>
              <Text style={styles.sensorTitle}>CB {index + 1}</Text>
              <Text style={styles.mutedSmall}>GPIO {pin}</Text>
              <Text style={[styles.sensorState, { color: value === null ? COLORS.muted : active ? COLORS.mint : COLORS.blue }]}>{value === null ? 'Chưa nhận' : active ? 'Kích hoạt' : 'Bình thường'}</Text>
            </View>;
          })}
        </View>
        <Text style={styles.muted}>Opto: {opto === null ? 'Chưa nhận' : isActive(opto) ? 'Kích hoạt' : 'Bình thường'}</Text>
      </Card>
      <Card>
        <View style={styles.rowBetween}><Text style={styles.cardTitle}>Điều khiển cơ cấu</Text><Text style={styles.mutedSmall}>{mqttConnected ? 'MQTT trực tuyến' : 'Chưa kết nối'}</Text></View>
        <View style={styles.buttonRow}>
          <ActionButton label="Tự động" secondary onPress={() => sendCommand({ command: 'set_mode', mode: 'auto' })} disabled={!mqttConnected} />
          <ActionButton label="Chạy tay" secondary onPress={() => sendCommand({ command: 'set_mode', mode: 'manual' })} disabled={!mqttConnected} />
        </View>
        <Text style={styles.mutedSmall}>Thử servo chỉ khả dụng khi ESP32 đã xác nhận chế độ chạy tay.</Text>
        <View style={styles.buttonRow}>
          {[1, 2, 3].map(number => <ActionButton key={number} label={`Servo ${number}`} secondary onPress={() => sendCommand({ command: 'move_servo', servo: number, target: 'sort' })} disabled={!mqttConnected || !(mode === 'manual' || mode === 'chay_tay')} />)}
        </View>
        <Text style={styles.warningText}>Băng chuyền đang khóa do relay được khai báo ở GPIO34 (chân chỉ nhận tín hiệu trên ESP32 thường).</Text>
      </Card>
      <Card>
        <Text style={styles.cardTitle}>Thử bỏ rác</Text>
        <Text style={styles.muted}>Giả lập ESP32 gửi một vật thể tới điểm thu gom đang hoạt động.</Text>
        <View style={styles.wasteButtons}>
          {WASTE_TYPES.map(type => <ActionButton key={type.key || 'unknown'} label={type.label} secondary onPress={() => submitWaste(type.key)} disabled={loading} />)}
        </View>
      </Card>
      <Card>
        <View style={styles.rowBetween}><Text style={styles.cardTitle}>Sự kiện gần đây</Text><Pressable onPress={() => setEvents([])}><Text style={styles.mintText}>Xóa</Text></Pressable></View>
        {events.length ? events.map(event => <View key={event.id} style={styles.eventRow}><Text style={styles.mintText}>{event.time}</Text><View style={{ flex: 1 }}><Text style={styles.bodyText}>{event.title}</Text><Text style={styles.muted}>{event.detail}</Text></View></View>) : <Text style={styles.muted}>Chưa có sự kiện MQTT.</Text>}
      </Card>
    </>
  );

  const renderBins = () => (
    <>
      <Heading title="Trạng thái thùng" subtitle="Mức đầy và thứ tự ưu tiên dọn" />
      {priorities.length ? <Card><Text style={styles.cardTitle}>Cần dọn trước</Text>{priorities.slice(0, 5).map((bin, index) =>
        <Text key={bin.thung_id} style={styles.priorityLine}>{index + 1}. {bin.loai_rac} · {bin.diem_thu_gom} — {Number(bin.phan_tram_day).toFixed(0)}%</Text>)}</Card> : null}
      {bins.length ? bins.map(bin => {
        const percent = Math.max(0, Math.min(100, Number(bin.phan_tram_day || 0)));
        const tint = percent >= 100 ? COLORS.red : percent >= 80 ? COLORS.amber : COLORS.mint;
        return <Card key={bin.thung_id}>
          <View style={styles.rowBetween}><View><Text style={styles.cardTitle}>{bin.loai_rac}</Text><Text style={styles.muted}>{bin.diem_thu_gom}</Text></View><Text style={[styles.badge, { color: tint, borderColor: tint }]}>{displayStatus(bin.trang_thai)}</Text></View>
          <View style={styles.rowBetween}><Text style={styles.quantity}>{bin.so_luong}<Text style={styles.muted}> / {bin.suc_chua} vật thể</Text></Text><Text style={{ color: tint, fontWeight: '700' }}>{percent.toFixed(0)}%</Text></View>
          <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percent}%`, backgroundColor: tint }]} /></View>
          <ActionButton label="Đã dọn thùng" secondary onPress={() => cleanBin(bin.thung_id)} />
        </Card>;
      }) : <Card><Text style={styles.muted}>Chưa có dữ liệu thùng.</Text></Card>}
    </>
  );

  const renderAlerts = () => (
    <>
      <Heading title="Cảnh báo" subtitle="Cảnh báo chưa được xử lý" />
      {alerts.length ? alerts.map(item => <Card key={item.id}>
        <View style={styles.rowBetween}><Text style={styles.badgeWarning}>{item.loai_rac || 'Thiết bị'}</Text><Text style={styles.mutedSmall}>{item.tao_luc ? new Date(item.tao_luc).toLocaleString('vi-VN') : ''}</Text></View>
        <Text style={styles.cardTitle}>{item.noi_dung}</Text>
        <Text style={styles.muted}>{[item.diem, item.loai_rac].filter(Boolean).join(' · ')}</Text>
      </Card>) : <Card><Text style={styles.mintText}>Không có cảnh báo chưa xử lý.</Text></Card>}
      <Text style={styles.muted}>Cảnh báo tự đóng khi một thùng tại điểm đó được đánh dấu “Đã dọn thùng”.</Text>
    </>
  );

  const renderSites = () => (
    <>
      <Heading title="Điểm thu gom" subtitle="Tạo điểm và bật/tắt hoạt động" />
      <Card>
        <Text style={styles.cardTitle}>Thêm điểm mới</Text>
        <TextInput value={siteName} onChangeText={setSiteName} placeholder="Tên điểm" placeholderTextColor={COLORS.muted} style={styles.input} />
        <TextInput value={siteAddress} onChangeText={setSiteAddress} placeholder="Vị trí (không bắt buộc)" placeholderTextColor={COLORS.muted} style={styles.input} />
        <ActionButton label="Thêm điểm thu gom" onPress={createSite} disabled={loading} />
      </Card>
      {sites.map(site => <Card key={site.id}>
        <View style={styles.rowBetween}><View style={{ flex: 1 }}><Text style={styles.cardTitle}>{site.ten}</Text><Text style={styles.muted}>{site.vi_tri || 'Chưa có vị trí'}</Text></View><Switch value={Boolean(site.hoat_dong)} onValueChange={() => toggleSite(site)} trackColor={{ false: COLORS.line, true: '#286344' }} thumbColor={site.hoat_dong ? COLORS.mint : '#a9b5ae'} /></View>
        <Text style={site.hoat_dong ? styles.mintText : styles.muted}>{site.hoat_dong ? 'Đang hoạt động' : 'Đã tắt'}</Text>
      </Card>)}
      {!sites.length ? <Card><Text style={styles.muted}>Chưa có điểm thu gom.</Text></Card> : null}
    </>
  );

  const renderStats = () => (
    <>
      <Heading title="Thống kê" subtitle="Số vật thể được ghi nhận trong 7 ngày gần đây" />
      <Card>
        {stats.length ? stats.map((item, index) => {
          const count = Number(item.so_luong);
          const percent = Math.max(3, count / statsMax * 100);
          return <View key={`${item.ngay}-${item.loai_rac}-${index}`} style={styles.statRow}>
            <View style={styles.statLabels}><Text style={styles.bodyText}>{String(item.ngay).slice(0, 10)}</Text><Text style={styles.muted}>{item.loai_rac}</Text></View>
            <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percent}%`, backgroundColor: COLORS.mint }]} /></View>
            <Text style={styles.statCount}>{count}</Text>
          </View>;
        }) : <Text style={styles.muted}>Chưa có dữ liệu thống kê.</Text>}
      </Card>
    </>
  );

  const content = tab === 'hmi' ? renderHmi() : tab === 'bins' ? renderBins() : tab === 'alerts' ? renderAlerts() : tab === 'sites' ? renderSites() : renderStats();

  if (!ready) return <View style={styles.loading}><ActivityIndicator color={COLORS.mint} /><Text style={styles.muted}>Đang tải EcoSort…</Text></View>;

  return (
    <View style={styles.app}>
      <StatusBar style="light" />
      <View style={styles.topbar}>
        <View><Text style={styles.brand}>EcoSort</Text><Text style={styles.mutedSmall}>NHÓM 7 · SMART WASTE</Text></View>
        <Pressable style={styles.settingsButton} onPress={() => {
          setDraftApi(apiConfig.baseUrl);
          setDraftMqtt(mqttConfig);
          setSettingsOpen(true);
        }}><Text style={styles.settingsText}>⚙ Cài đặt</Text></Pressable>
      </View>
      {error ? <Pressable onPress={() => refresh()} style={styles.errorBanner}><Text style={styles.errorText}>{error}  ·  Thử lại</Text></Pressable> : null}
      {loading ? <View style={styles.loadingBar}><ActivityIndicator size="small" color={COLORS.mint} /><Text style={styles.mutedSmall}>Đang đồng bộ dữ liệu…</Text></View> : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => refresh()} tintColor={COLORS.mint} />}
      >
        {content}
        <Text style={styles.footer}>EcoSort · Hệ thống phân loại rác</Text>
      </ScrollView>
      <View style={styles.tabbar}>
        {TABS.map(item => <Pressable key={item.key} onPress={() => setTab(item.key)} style={styles.tabItem}>
          <Text style={[styles.tabIcon, tab === item.key && styles.tabSelected]}>{item.icon}</Text>
          <Text style={[styles.tabLabel, tab === item.key && styles.tabSelected]}>{item.label}</Text>
        </Pressable>)}
      </View>
      <Modal visible={settingsOpen} animationType="slide" transparent onRequestClose={() => setSettingsOpen(false)}>
        <View style={styles.modalBackdrop}>
          <ScrollView contentContainerStyle={styles.modalScroll}>
            <View style={styles.modalCard}>
              <View style={styles.rowBetween}><Text style={styles.modalTitle}>Cài đặt kết nối</Text><Pressable onPress={() => setSettingsOpen(false)}><Text style={styles.closeText}>Đóng</Text></Pressable></View>
              <Text style={styles.sectionLabel}>BACKEND REST API</Text>
              <TextInput value={draftApi} onChangeText={setDraftApi} autoCapitalize="none" keyboardType="url" placeholder="http://192.168.1.10:8000" placeholderTextColor={COLORS.muted} style={styles.input} />
              <Text style={styles.helpText}>Trên điện thoại thật, thay localhost bằng IP LAN của máy tính đang chạy FastAPI. Điện thoại và máy tính phải cùng Wi-Fi.</Text>
              <ActionButton label="Lưu địa chỉ backend" onPress={saveApiConfig} />
              <Text style={styles.sectionLabel}>MQTT OVER WEBSOCKET</Text>
              <TextInput value={draftMqtt.url} onChangeText={value => setDraftMqtt(current => ({ ...current, url: value }))} autoCapitalize="none" placeholder="ws://broker:8000/mqtt" placeholderTextColor={COLORS.muted} style={styles.input} />
              <TextInput value={draftMqtt.root} onChangeText={value => setDraftMqtt(current => ({ ...current, root: value }))} autoCapitalize="none" placeholder="Topic gốc" placeholderTextColor={COLORS.muted} style={styles.input} />
              <TextInput value={draftMqtt.clientId} onChangeText={value => setDraftMqtt(current => ({ ...current, clientId: value }))} autoCapitalize="none" placeholder="Client ID" placeholderTextColor={COLORS.muted} style={styles.input} />
              <TextInput value={draftMqtt.username} onChangeText={value => setDraftMqtt(current => ({ ...current, username: value }))} autoCapitalize="none" placeholder="Tài khoản (nếu có)" placeholderTextColor={COLORS.muted} style={styles.input} />
              <TextInput value={draftMqtt.password} onChangeText={value => setDraftMqtt(current => ({ ...current, password: value }))} secureTextEntry placeholder="Mật khẩu (không lưu)" placeholderTextColor={COLORS.muted} style={styles.input} />
              <Text style={styles.helpText}>Broker demo công khai không có phân quyền; chỉ gửi dữ liệu thử, không gửi thông tin riêng tư.</Text>
              <View style={styles.buttonRow}>
                <ActionButton label="Ngắt kết nối" secondary onPress={() => saveMqttConfig(false)} />
                <ActionButton label="Lưu & kết nối" onPress={() => saveMqttConfig(true)} />
              </View>
              <Text style={styles.topicHint}>ESP32 gửi /status, /sensors, /event, /ack · App nhận lệnh tại /command</Text>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: COLORS.bg },
  topbar: { paddingTop: 52, paddingBottom: 14, paddingHorizontal: 18, backgroundColor: '#0c1713', borderBottomWidth: 1, borderBottomColor: COLORS.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { color: COLORS.text, fontSize: 21, fontWeight: '800', letterSpacing: 0.2 },
  mutedSmall: { color: COLORS.muted, fontSize: 10, letterSpacing: 0.5 },
  settingsButton: { backgroundColor: COLORS.surface2, borderWidth: 1, borderColor: COLORS.line, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 9 },
  settingsText: { color: COLORS.mint, fontSize: 12, fontWeight: '700' },
  scroll: { flex: 1 },
  content: { padding: 14, paddingBottom: 25, gap: 11 },
  card: { backgroundColor: COLORS.surface, borderRadius: 12, borderWidth: 1, borderColor: COLORS.line, padding: 15, gap: 9 },
  heroCard: { backgroundColor: '#102019' },
  eyebrow: { color: COLORS.mint, fontSize: 10, fontWeight: '700', letterSpacing: 1.5 },
  heroTitle: { color: COLORS.text, fontSize: 24, fontWeight: '800', marginTop: 3 },
  muted: { color: COLORS.muted, fontSize: 12, lineHeight: 18 },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: 1, borderTopColor: COLORS.line, paddingTop: 12, marginTop: 7 },
  deviceIcon: { width: 35, height: 35, borderRadius: 9, backgroundColor: '#193425', alignItems: 'center', justifyContent: 'center' },
  mintText: { color: COLORS.mint, fontSize: 12, fontWeight: '700' },
  deviceName: { color: COLORS.text, fontSize: 14, fontWeight: '700', marginTop: 2 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { color: COLORS.muted, fontSize: 10 },
  metricRow: { flexDirection: 'row', gap: 10 },
  metric: { flex: 1, minHeight: 80, justifyContent: 'center' },
  metricValue: { color: COLORS.text, fontSize: 18, fontWeight: '800', marginTop: 5 },
  metricDenom: { color: COLORS.muted, fontSize: 13, fontWeight: '500' },
  cardTitle: { color: COLORS.text, fontSize: 15, fontWeight: '700' },
  wasteTitle: { color: COLORS.mint, fontSize: 22, fontWeight: '800' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  sensorGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  sensorItem: { width: '31%', minHeight: 66, borderRadius: 8, borderWidth: 1, borderColor: COLORS.line, backgroundColor: '#0d1814', padding: 8, gap: 3 },
  sensorTitle: { color: COLORS.text, fontSize: 11, fontWeight: '700' },
  sensorState: { fontSize: 9, marginTop: 2 },
  mqttBinRow: { gap: 5, borderTopWidth: 1, borderTopColor: COLORS.line, paddingTop: 8 },
  button: { minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 11, paddingVertical: 9, borderRadius: 8, flexGrow: 1 },
  buttonPrimary: { backgroundColor: COLORS.mint },
  buttonSecondary: { borderWidth: 1, borderColor: '#355342', backgroundColor: '#14241b' },
  buttonText: { color: '#071a10', fontWeight: '800', fontSize: 12, textAlign: 'center' },
  buttonSecondaryText: { color: '#b5d7c2' },
  disabled: { opacity: 0.38 },
  pressed: { opacity: 0.75 },
  buttonRow: { flexDirection: 'row', gap: 8, marginTop: 3 },
  wasteButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  warningText: { color: COLORS.amber, fontSize: 11, lineHeight: 17, marginTop: 2 },
  eventRow: { flexDirection: 'row', gap: 10, borderTopWidth: 1, borderTopColor: COLORS.line, paddingTop: 9 },
  bodyText: { color: COLORS.text, fontSize: 12 },
  heading: { gap: 3, marginBottom: 2 },
  headingTitle: { color: COLORS.text, fontSize: 23, fontWeight: '800' },
  priorityLine: { color: COLORS.muted, fontSize: 12 },
  badge: { borderWidth: 1, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, fontSize: 10, overflow: 'hidden' },
  badgeWarning: { color: COLORS.amber, fontSize: 11, fontWeight: '700' },
  quantity: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  progressTrack: { height: 6, backgroundColor: '#26372f', borderRadius: 5, overflow: 'hidden', flex: 1 },
  progressFill: { height: 6, borderRadius: 5 },
  input: { color: COLORS.text, backgroundColor: '#0b1511', borderWidth: 1, borderColor: COLORS.line, borderRadius: 8, minHeight: 44, paddingHorizontal: 12, fontSize: 13 },
  statRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginVertical: 5 },
  statLabels: { width: 98, gap: 2 },
  statCount: { color: COLORS.text, fontSize: 12, width: 24, textAlign: 'right', fontWeight: '700' },
  footer: { color: '#60736a', textAlign: 'center', fontSize: 10, paddingVertical: 12 },
  tabbar: { height: 66, backgroundColor: '#0c1713', borderTopWidth: 1, borderTopColor: COLORS.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingBottom: 5 },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  tabIcon: { color: COLORS.muted, fontSize: 20, fontWeight: '700' },
  tabLabel: { color: COLORS.muted, fontSize: 9, fontWeight: '600' },
  tabSelected: { color: COLORS.mint },
  errorText: { color: COLORS.red, fontSize: 12 },
  errorBanner: { backgroundColor: '#321b1a', paddingHorizontal: 14, paddingVertical: 9 },
  loadingBar: { backgroundColor: COLORS.surface2, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, paddingHorizontal: 14 },
  loading: { flex: 1, backgroundColor: COLORS.bg, alignItems: 'center', justifyContent: 'center', gap: 10 },
  modalBackdrop: { flex: 1, backgroundColor: '#000a', justifyContent: 'flex-end' },
  modalScroll: { flexGrow: 1, justifyContent: 'flex-end' },
  modalCard: { backgroundColor: COLORS.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderColor: COLORS.line, padding: 18, paddingBottom: 28, gap: 10 },
  modalTitle: { color: COLORS.text, fontSize: 20, fontWeight: '800' },
  closeText: { color: COLORS.mint, fontSize: 13, fontWeight: '700' },
  sectionLabel: { color: COLORS.mint, fontSize: 10, fontWeight: '800', letterSpacing: 1, marginTop: 8 },
  helpText: { color: COLORS.muted, fontSize: 11, lineHeight: 16 },
  topicHint: { color: COLORS.muted, fontSize: 10, lineHeight: 15, marginTop: 2 },
});
