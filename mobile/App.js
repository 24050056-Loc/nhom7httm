import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { MqttWebSocketClient } from './src/mqttClient';

const C = {
  bg: '#08110D', panel: '#101B15', panel2: '#14231B', line: '#26372C',
  text: '#EEF5EF', muted: '#8A9A8D', dim: '#5F7164', lime: '#BCF56B',
  green: '#70D89A', amber: '#F2C16B', red: '#F17B72', blue: '#80B8FF', violet: '#C1A0FF',
};
const TOPIC_DEFAULT = 'phanloairac';
const SAMPLE_BINS = [
  { key: 'plastic', title: 'Nhựa', icon: '♧', count: 17, capacity: 40, color: C.green, state: 'Bình thường' },
  { key: 'can', title: 'Lon', icon: '▣', count: 22, capacity: 40, color: C.amber, state: 'Bình thường' },
  { key: 'paper', title: 'Giấy', icon: '▤', count: 34, capacity: 40, color: C.blue, state: 'Sắp đầy' },
  { key: 'mixed', title: 'Hỗn hợp', icon: '◈', count: 5, capacity: 40, color: C.violet, state: 'Bình thường' },
];
const WASTE = [
  { key: 'plastic', title: 'Nhựa', icon: '♧', color: C.green, examples: 'Chai, túi nilon, hộp nhựa', tip: 'Làm rỗng và tráng sạch trước khi bỏ.' },
  { key: 'can', title: 'Lon', icon: '▣', color: C.amber, examples: 'Lon nước, vỏ hộp kim loại', tip: 'Ép gọn lon nếu có thể.' },
  { key: 'paper', title: 'Giấy', icon: '▤', color: C.blue, examples: 'Giấy, bìa carton, hộp giấy', tip: 'Giữ giấy khô, không dính thức ăn.' },
  { key: 'mixed', title: 'Hỗn hợp', icon: '◈', color: C.violet, examples: 'Rác chưa phân loại được', tip: 'Pin và rác nguy hại cần thu gom riêng.' },
];

const normalizeBin = (name, item) => {
  const aliases = { plastic: 'plastic', nhua: 'plastic', 'nhựa': 'plastic', can: 'can', lon: 'can', metal: 'can', paper: 'paper', giay: 'paper', 'giấy': 'paper', ro1_giay: 'paper', ro2_lon: 'can', ro3_nhua: 'plastic', ro4_khac: 'mixed', mixed: 'mixed', hon_hop: 'mixed', other: 'mixed', khac: 'mixed' };
  const key = aliases[String(name).toLowerCase()];
  if (!key || item === undefined || item === null) return null;
  if (typeof item !== 'object') item = { count: item, capacity: 50 };
  const count = Number(item.count ?? item.so_luong);
  const capacity = Number(item.capacity ?? item.suc_chua ?? 40);
  const percent = Number(item.percent ?? item.phan_tram_day ?? (Number.isFinite(count) ? count / Math.max(1, capacity) * 100 : 0));
  let state = item.status ?? item.trang_thai;
  const full = Boolean(item.full ?? item.day);
  const nearFull = Boolean(item.nearFull ?? item.sap_day);
  if (full) state = 'Đầy';
  else if (nearFull) state = 'Sắp đầy';
  else if (!state) state = 'Bình thường';
  if (['normal', 'ok', 'binh_thuong'].includes(String(state).toLowerCase())) state = 'Bình thường';
  if (['warning', 'nearly_full', 'sap_day'].includes(String(state).toLowerCase())) state = 'Sắp đầy';
  if (['full', 'day'].includes(String(state).toLowerCase())) state = 'Đầy';
  return { key, count: Number.isFinite(count) ? count : 0, capacity: Number.isFinite(capacity) ? capacity : 40, percent: Math.max(0, Math.min(100, percent)), state: String(state) };
};

const mqttBool = (value) => value === true || value === 1 || String(value).toLowerCase() === 'true';

function Label({ children, color = C.muted, style }) {
  return <Text style={[styles.label, { color }, style]}>{children}</Text>;
}

function Pill({ children, color = C.green, style }) {
  return <View style={[styles.pill, { borderColor: `${color}55`, backgroundColor: `${color}12` }, style]}><View style={[styles.pillDot, { backgroundColor: color }]} /><Text style={[styles.pillText, { color }]}>{children}</Text></View>;
}

function SectionTitle({ eyebrow, title, right }) {
  return <View style={styles.sectionTitleRow}><View><Label>{eyebrow}</Label><Text style={styles.sectionTitle}>{title}</Text></View>{right}</View>;
}

function BinCard({ bin, demo }) {
  const percent = bin.percent ?? (bin.count / bin.capacity) * 100;
  const alert = /đầy|sắp/i.test(bin.state);
  return (
    <View style={styles.binCard}>
      <View style={styles.binTop}>
        <View style={[styles.binIcon, { backgroundColor: `${bin.color}18` }]}><Text style={{ color: bin.color, fontSize: 18 }}>{bin.icon}</Text></View>
        <View style={{ flex: 1 }}><Text style={styles.binTitle}>{bin.title}</Text><Text style={styles.binSub}>Ngăn phân loại</Text></View>
        <View style={[styles.miniDot, { backgroundColor: alert ? C.amber : C.green }]} />
      </View>
      <View style={styles.binCountLine}><Text style={styles.binCount}>{demo ? bin.count : bin.count ?? '—'}</Text><Text style={styles.binCapacity}>/ {bin.capacity} món</Text><Text style={[styles.binPercent, { color: alert ? C.amber : C.muted }]}>{Math.round(percent)}%</Text></View>
      <View style={styles.track}><View style={[styles.fill, { width: `${percent}%`, backgroundColor: alert ? C.amber : bin.color }]} /></View>
      <View style={styles.binFoot}><Text style={[styles.binState, { color: alert ? C.amber : C.muted }]}>{bin.state}</Text><Text style={styles.binNote}>{demo ? 'DỮ LIỆU MẪU' : 'ESP32'}</Text></View>
    </View>
  );
}

export default function App() {
  const [tab, setTab] = useState('home');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [brokerUrl, setBrokerUrl] = useState('wss://broker.emqx.io:8084/mqtt');
  const [topicRoot, setTopicRoot] = useState(TOPIC_DEFAULT);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mqttState, setMqttState] = useState('offline');
  const [mqttMessage, setMqttMessage] = useState('Chưa kết nối thiết bị');
  const [client, setClient] = useState(null);
  const [telemetry, setTelemetry] = useState(null);
  const [alertStatus, setAlertStatus] = useState(null);
  const [lastEvent, setLastEvent] = useState(null);
  const [search, setSearch] = useState('');
  const notifiedLevelsRef = useRef({});
  const [lastEspDataAt, setLastEspDataAt] = useState(null);

  useEffect(() => () => client?.close(), [client]);

  useEffect(() => {
    if (mqttState !== 'online' || lastEspDataAt) return;
    const timeout = setTimeout(() => {
      console.log('[EcoSort][APP] No phanloairac/data received from ESP32 after 10 seconds');
      setMqttMessage('Đã MQTT online nhưng chưa nhận dữ liệu /data từ ESP32');
    }, 10000);
    return () => clearTimeout(timeout);
  }, [mqttState, lastEspDataAt]);

  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });

    (async () => {
      const { status: existingStatus } = await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;
      if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }
      if (finalStatus !== 'granted') {
        setMqttMessage('Chưa cấp quyền thông báo trên điện thoại');
      }
    })();
  }, []);

  const demo = mqttState !== 'online' && !telemetry;
  const todayLabel = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toUpperCase();
  const bins = useMemo(() => {
    if (demo) return SAMPLE_BINS;
    const incoming = telemetry?.bins ?? telemetry ?? {};
    const realBins = {};
    Object.entries(incoming || {}).forEach(([name, value]) => {
      const bin = normalizeBin(name, value);
      if (bin) realBins[bin.key] = bin;
    });
    const fullFlag = { paper: 'ro1_full', can: 'ro2_full', plastic: 'ro3_full', mixed: 'ro4_full' };
    const nearFullFlag = { paper: 'ro1_near_full', can: 'ro2_near_full', plastic: 'ro3_near_full', mixed: 'ro4_near_full' };
    return SAMPLE_BINS.map((sample) => {
      const bin = realBins[sample.key] ? { ...sample, ...realBins[sample.key] } : { ...sample, count: 0, percent: 0, state: 'Chưa nhận' };
      if (alertStatus?.[fullFlag[sample.key]]) return { ...bin, state: 'Đầy', percent: 100 };
      if (alertStatus?.[nearFullFlag[sample.key]]) return { ...bin, state: 'Sắp đầy' };
      return bin;
    });
  }, [demo, telemetry, alertStatus]);

  const alerts = useMemo(() => {
    const live = bins.filter((bin) => /đầy|sắp|lỗi/i.test(bin.state));
    if (live.length) return live.map((bin) => ({ title: `${bin.title} ${bin.state.toLowerCase()}`, detail: `Mức chứa hiện tại ${Math.round(bin.percent ?? bin.count / bin.capacity * 100)}%.`, time: 'Vừa cập nhật', color: /đầy|lỗi/i.test(bin.state) ? C.red : C.amber }));
    if (demo) return [{ title: 'Ngăn giấy sắp đầy', detail: 'Đây là thông báo minh họa trong bản xem trước.', time: 'Dữ liệu mẫu', color: C.amber }];
    return [{ title: 'Chưa có cảnh báo', detail: 'Các ngăn đang ở trạng thái bình thường.', time: 'Vừa cập nhật', color: C.green }];
  }, [bins, demo]);

  useEffect(() => {
    if (demo) return;

    bins.forEach((bin) => {
      const percent = bin.percent ?? (bin.count / bin.capacity) * 100;
      const isFull = bin.state === 'Đầy';
      const isNearFull = bin.state === 'Sắp đầy';
      const notified = notifiedLevelsRef.current[bin.key] ?? {};

      if (isNearFull && !notified.nearFull) {
        Notifications.scheduleNotificationAsync({
          content: {
            title: `${bin.title} sắp đầy`,
            body: `Ngăn ${bin.title} đang đạt ${Math.round(percent)}%. Hãy chuẩn bị dọn rác.`,
            sound: 'default',
            color: C.amber,
          },
          trigger: null,
        }).catch(() => {});
        notified.nearFull = true;
      }

      if (isFull && !notified.full) {
        Notifications.scheduleNotificationAsync({
          content: {
            title: `${bin.title} đã đầy`,
            body: `Ngăn ${bin.title} cần được dọn ngay.`,
            sound: 'default',
            color: C.red,
          },
          trigger: null,
        }).catch(() => {});
        notified.full = true;
      }

      if (!isNearFull && !isFull) {
        notifiedLevelsRef.current[bin.key] = {};
        return;
      }

      notifiedLevelsRef.current[bin.key] = notified;
    });
  }, [bins, demo]);

  function disconnect() {
    client?.close();
    setClient(null);
    setTelemetry(null);
    setAlertStatus(null);
    setLastEvent(null);
    setLastEspDataAt(null);
    notifiedLevelsRef.current = {};
    setMqttState('offline');
    setMqttMessage('Đã ngắt kết nối MQTT');
  }

  function connect() {
    try {
      client?.close();
      setTelemetry(null);
      setAlertStatus(null);
      setLastEvent(null);
      setLastEspDataAt(null);
      notifiedLevelsRef.current = {};
      console.log('[EcoSort][APP] Connecting', {
        brokerUrl: brokerUrl.trim(),
        topicRoot: topicRoot.trim(),
        usernameConfigured: Boolean(username.trim()),
      });
      const next = new MqttWebSocketClient({
        url: brokerUrl.trim(), clientId: `ecosort-mobile-${Math.random().toString(16).slice(2, 8)}`,
        username: username.trim(), password, topicRoot: topicRoot.trim(),
        onStatus: (status, message) => {
          console.log('[EcoSort][APP] MQTT status', status, message);
          if (status === 'offline' || status === 'error') {
            setTelemetry(null);
            setAlertStatus(null);
            setLastEvent(null);
            setLastEspDataAt(null);
            notifiedLevelsRef.current = {};
          }
          setMqttState(status);
          setMqttMessage(message);
        },
        onMessage: (topic, raw) => {
          console.log('[EcoSort][APP] MQTT message', topic, raw);
          if (topic.endsWith('/result')) { setLastEvent({ type: raw.trim() }); console.log('[EcoSort][APP] Received result', raw.trim()); return; }
          if (topic.endsWith('/trigger')) { setMqttMessage(`ESP32 yêu cầu camera: ${raw.trim()}`); console.log('[EcoSort][APP] Received trigger', raw.trim()); return; }
          try {
            const data = JSON.parse(raw);
            if (topic.endsWith('/data')) {
              console.log('[EcoSort][APP] Parsed /data', JSON.stringify({
                ro1: data.ro1_giay,
                ro2: data.ro2_lon,
                ro3: data.ro3_nhua,
                ro4: data.ro4_khac,
                conveyor: data.conveyor,
                systemState: data.system_state,
              }));
              setLastEspDataAt(Date.now());
              const bins = {
                ro1_giay: {
                  count: Number(data.ro1_giay ?? 0),
                  capacity: Number(data.ro1_capacity ?? 50),
                  percent: Number(data.ro1_percent ?? 0),
                  full: mqttBool(data.ro1_full),
                  nearFull: mqttBool(data.ro1_near_full),
                  sensor: Number(data.ro1_sensor ?? 0),
                },
                ro2_lon: {
                  count: Number(data.ro2_lon ?? 0),
                  capacity: Number(data.ro2_capacity ?? 50),
                  percent: Number(data.ro2_percent ?? 0),
                  full: mqttBool(data.ro2_full),
                  nearFull: mqttBool(data.ro2_near_full),
                  sensor: Number(data.ro2_sensor ?? 0),
                },
                ro3_nhua: {
                  count: Number(data.ro3_nhua ?? 0),
                  capacity: Number(data.ro3_capacity ?? 50),
                  percent: Number(data.ro3_percent ?? 0),
                  full: mqttBool(data.ro3_full),
                  nearFull: mqttBool(data.ro3_near_full),
                  sensor: Number(data.ro3_sensor ?? 0),
                },
                ro4_khac: {
                  count: Number(data.ro4_khac ?? 0),
                  capacity: Number(data.ro4_capacity ?? 50),
                  percent: Number(data.ro4_percent ?? 0),
                  full: mqttBool(data.ro4_full),
                  nearFull: mqttBool(data.ro4_near_full),
                  sensor: Number(data.ro4_sensor ?? 0),
                },
              };
              setTelemetry({ ...data, bins });
              if (data.last_item) setLastEvent({ type: data.last_item });
            } else if (topic.endsWith('/alert')) {
              console.log('[EcoSort][APP] Parsed /alert', JSON.stringify(data));
              setAlertStatus(data);
            } else if (topic.endsWith('/status') || topic.endsWith('/telemetry')) {
              setTelemetry(data);
              if (data.lastWaste || data.detection) setLastEvent(data.lastWaste ?? data.detection);
            } else if (topic.endsWith('/bins')) setTelemetry((old) => ({ ...(old || {}), bins: data.bins ?? data }));
            else if (topic.endsWith('/event')) setLastEvent(data);
            else if (topic.endsWith('/camera')) {
              setLastEvent({
                type: data.recognition === 'detecting' ? 'Đang nhận diện' : 'Camera sẵn sàng',
                camera: data.camera,
              });
              console.log('[EcoSort][APP] Camera status', data);
            }
            else console.log('[EcoSort][APP] JSON topic not handled', topic);
          } catch (error) {
            console.log('[EcoSort][APP] JSON parse failed', topic, error?.message ?? error);
          }
        },
      });
      setClient(next);
      next.connect();
      setSettingsOpen(false);
    } catch (error) {
      setMqttState('error');
      setMqttMessage(error.message || 'Không thể kết nối MQTT');
    }
  }

  function sendCommand(command) {
    if (mqttState !== 'online' || !client?.connected) {
      Alert.alert('Chưa kết nối', 'Hãy kết nối MQTT trước khi gửi lệnh.');
      return;
    }
    const payload = command === 'STOP' || command?.command === 'stop' ? 'STOP' : 'START';
    client.publish(`${topicRoot.replace(/\/+$/, '')}/cmd`, payload);
    Alert.alert('Đã gửi lệnh', command.command === 'set_mode' ? 'Đã gửi yêu cầu đổi chế độ.' : 'Đã gửi lệnh đến ESP32.');
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor={C.bg} />
      <View style={styles.app}>
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <View style={styles.logo}><Text style={styles.logoText}>E</Text></View>
            <View><Text style={styles.brand}>ECOSORT</Text><Text style={styles.brandSub}>NHÓM 7 · 27TH02</Text></View>
          </View>
          <View style={styles.headerActions}>
            <Pressable style={styles.headerIcon} onPress={() => setTab('alerts')}><Text style={styles.headerIconText}>♧</Text>{alerts.length > 0 && <View style={styles.alertBadge} />}</Pressable>
            <Pressable style={styles.headerIcon} onPress={() => setSettingsOpen(true)}><Text style={styles.headerIconText}>⚙</Text></Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {tab === 'home' && <>
            <View style={styles.greetingRow}><View><Label>{todayLabel}</Label><Text style={styles.greeting}>Xin chào 👋</Text><Text style={styles.greetingSub}>Cùng giữ khuôn viên xanh sạch nhé.</Text></View><Pill color={mqttState === 'online' ? C.green : C.amber}>{mqttState === 'online' ? 'ĐANG TRỰC TUYẾN' : 'CHẾ ĐỘ XEM TRƯỚC'}</Pill></View>

            <Pressable style={styles.locationStrip} onPress={() => setTab('points')}>
              <View style={styles.locationIcon}><Text style={{ color: C.lime, fontSize: 17 }}>⌖</Text></View>
              <View style={{ flex: 1 }}><Label>ĐIỂM THU GOM ĐANG XEM</Label><Text style={styles.locationName}>Mô hình thùng rác · Phòng thực hành</Text></View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>

            <View style={styles.heroCard}>
              <View style={styles.heroCopy}><Label color="#B9ED82">SỐNG XANH MỖI NGÀY</Label><Text style={styles.heroTitle}>Phân loại đúng,{ '\n' }tương lai xanh.</Text><Text style={styles.heroBody}>4 loại rác · 1 hành động tử tế{ '\n' }với môi trường.</Text></View>
              <View style={styles.heroArt}><View style={styles.heroOrbit}><Text style={styles.heroLeaf}>✳</Text></View><View style={styles.heroBadge}><Text style={styles.heroBadgeNumber}>4</Text><Text style={styles.heroBadgeText}>NGĂN RÁC</Text></View></View>
            </View>

            <View style={styles.sectionTitleRow}><View><Label>TRẠNG THÁI HIỆN TẠI</Label><Text style={styles.sectionTitle}>Các ngăn phân loại</Text></View><Text style={styles.demoFlag}>{demo ? 'DỮ LIỆU MINH HỌA' : 'MQTT · REALTIME'}</Text></View>
            <View style={styles.binGrid}>{bins.map((bin) => <BinCard key={bin.key} bin={bin} demo={demo} />)}</View>

            <View style={styles.summaryRow}>
              <View style={[styles.summaryCard, { marginRight: 7 }]}><View style={styles.summaryIcon}><Text style={{ color: C.lime }}>♻</Text></View><Text style={styles.summaryValue}>{bins.reduce((total, bin) => total + (bin.count || 0), 0)}</Text><Text style={styles.summaryCaption}>VẬT THỂ ĐÃ GHI NHẬN</Text></View>
              <View style={[styles.summaryCard, { marginLeft: 7 }]}><View style={[styles.summaryIcon, { backgroundColor: '#292218' }]}><Text style={{ color: C.amber }}>⌁</Text></View><Text style={styles.summaryValue}>{String(telemetry?.conveyor ?? '').toUpperCase() === 'ON' ? 'Đang chạy' : telemetry ? 'Đã dừng' : 'Tự động'}</Text><Text style={styles.summaryCaption}>BĂNG CHUYỀN</Text></View>
            </View>

            <SectionTitle eyebrow="HOẠT ĐỘNG MỚI NHẤT" title="Hành trình xanh" right={<Text style={styles.smallLink} onPress={() => setTab('alerts')}>Xem tất cả ›</Text>} />
            <View style={styles.activityCard}><View style={styles.activityIcon}><Text style={{ color: C.green }}>♧</Text></View><View style={{ flex: 1 }}><Text style={styles.activityTitle}>{lastEvent ? `Đã nhận diện ${lastEvent.type ?? lastEvent.waste_type ?? 'rác'}` : 'Sẵn sàng phân loại rác'}</Text><Text style={styles.activityDesc}>{demo ? 'Kết nối ESP32 để xem hoạt động mới nhất.' : 'Trạng thái nhận từ thiết bị qua MQTT.'}</Text></View><Text style={styles.activityTime}>{demo ? '—' : 'MỚI'}</Text></View>
          </>}

          {tab === 'points' && <>
            <View style={styles.pageIntro}><Label>ĐỊA ĐIỂM · TRẠNG THÁI THÙNG</Label><Text style={styles.pageTitle}>Điểm thu gom</Text><Text style={styles.pageSub}>Tìm thùng phân loại gần bạn trong khuôn viên.</Text></View>
            <View style={styles.searchBox}><Text style={styles.searchIcon}>⌕</Text><TextInput value={search} onChangeText={setSearch} placeholder="Tìm theo tên hoặc vị trí" placeholderTextColor={C.dim} style={styles.searchInput} /></View>
            <View style={styles.mapCard}><View style={styles.mapGrid}><View style={styles.mapPathA} /><View style={styles.mapPathB} /><View style={styles.mapBlock} /><View style={styles.mapPin}><Text style={{ color: C.bg, fontSize: 16 }}>⌖</Text></View><View style={styles.mapLabel}><Text style={styles.mapLabelText}>PHÒNG THỰC HÀNH</Text></View></View><View style={styles.mapCaption}><View style={styles.mapDot} /><Text style={styles.mapCaptionText}>Mô hình thùng rác thông minh · Nhóm 7</Text></View></View>
            {(!search || 'mô hình thùng rác phòng thực hành'.includes(search.toLowerCase())) && <View style={styles.pointCard}><View style={styles.pointCardTop}><View style={styles.locationIcon}><Text style={{ color: C.lime }}>⌖</Text></View><View style={{ flex: 1 }}><Text style={styles.pointTitle}>Mô hình thùng rác</Text><Text style={styles.pointAddress}>Phòng thực hành · Trường học</Text></View><Pill color={mqttState === 'online' ? C.green : C.amber}>{mqttState === 'online' ? 'ĐANG HOẠT ĐỘNG' : 'BẢN MẪU'}</Pill></View><View style={styles.pointDivider} /><View style={styles.pointStats}>{bins.map((bin) => <View key={bin.key} style={styles.pointStat}><View style={[styles.pointStatDot, { backgroundColor: bin.color }]} /><Text style={styles.pointStatName}>{bin.title}</Text><Text style={styles.pointStatCount}>{demo ? `${bin.count}/${bin.capacity}` : `${bin.count ?? '—'}/${bin.capacity}`}</Text></View>)}</View><Text style={styles.pointNote}>Vị trí minh họa, chưa dùng GPS hoặc bản đồ trực tuyến.</Text></View>}
            <View style={styles.infoBox}><Text style={styles.infoIcon}>i</Text><Text style={styles.infoText}>Ứng dụng hiện điểm mô hình của nhóm. Có thể bổ sung nhiều điểm thu gom khi backend cung cấp danh sách vị trí.</Text></View>
          </>}

          {tab === 'alerts' && <>
            <View style={styles.pageIntro}><Label>CẬP NHẬT TỪ THÙNG RÁC</Label><Text style={styles.pageTitle}>Thông báo</Text><Text style={styles.pageSub}>Cảnh báo ngăn gần đầy và hoạt động thiết bị.</Text></View>
            <View style={styles.alertSummary}><Text style={styles.alertSummaryIcon}>♧</Text><View style={{ flex: 1 }}><Text style={styles.alertSummaryTitle}>{alerts.length} thông báo</Text><Text style={styles.alertSummarySub}>{demo ? 'Dữ liệu mẫu để xem giao diện' : 'Tổng hợp trạng thái nhận từ MQTT'}</Text></View><Pill color={demo ? C.amber : C.green}>{demo ? 'MẪU' : 'LIVE'}</Pill></View>
            {alerts.map((item, index) => <View key={`${item.title}-${index}`} style={styles.alertCard}><View style={[styles.alertAccent, { backgroundColor: item.color }]} /><View style={[styles.alertIcon, { backgroundColor: `${item.color}18` }]}><Text style={{ color: item.color, fontSize: 17 }}>{item.color === C.amber ? '!' : '✓'}</Text></View><View style={{ flex: 1 }}><Text style={styles.alertTitle}>{item.title}</Text><Text style={styles.alertDetail}>{item.detail}</Text><Text style={styles.alertTime}>{item.time}</Text></View></View>)}
            <View style={styles.infoBox}><Text style={styles.infoIcon}>i</Text><Text style={styles.infoText}>Thông báo đẩy sẽ cần cấu hình dịch vụ notification riêng. Bản Expo Go hiện hiển thị cảnh báo ngay trong ứng dụng.</Text></View>
          </>}

          {tab === 'learn' && <>
            <View style={styles.pageIntro}><Label>CẨM NANG SỐNG XANH</Label><Text style={styles.pageTitle}>Bỏ rác đúng ngăn</Text><Text style={styles.pageSub}>Một bước nhỏ để vật liệu được tái sử dụng.</Text></View>
            <View style={styles.learnHero}><Text style={styles.learnHeroIcon}>✳</Text><Text style={styles.learnHeroTitle}>Bạn đã sẵn sàng?</Text><Text style={styles.learnHeroBody}>Chọn đúng nhóm rác trước khi bỏ vào thùng.</Text></View>
            {WASTE.map((item, index) => <View key={item.key} style={styles.learnCard}><View style={[styles.learnIcon, { backgroundColor: `${item.color}18` }]}><Text style={{ color: item.color, fontSize: 20 }}>{item.icon}</Text></View><View style={{ flex: 1 }}><View style={styles.learnTitleRow}><Text style={styles.learnTitle}>{index + 1}. {item.title}</Text><View style={[styles.learnBar, { backgroundColor: item.color }]} /></View><Text style={styles.learnExamples}>{item.examples}</Text><Text style={styles.learnTip}>MẸO  ·  {item.tip}</Text></View></View>)}
            <View style={styles.infoBox}><Text style={styles.infoIcon}>i</Text><Text style={styles.infoText}>Pin, bóng đèn và rác nguy hại cần điểm thu gom chuyên biệt, không bỏ vào bốn ngăn mô hình.</Text></View>
          </>}

          <View style={styles.footer}><Text style={styles.footerText}>ECOSORT · NHÓM 7 · CK-E02</Text><Text style={styles.footerText}>INF1203 · 27TH02</Text></View>
        </ScrollView>

        <View style={styles.tabBar}>
          <TabButton active={tab === 'home'} label="Tổng quan" icon="⌂" onPress={() => setTab('home')} />
          <TabButton active={tab === 'points'} label="Điểm thu gom" icon="⌖" onPress={() => setTab('points')} />
          <TabButton active={tab === 'alerts'} label="Thông báo" icon="♧" onPress={() => setTab('alerts')} />
          <TabButton active={tab === 'learn'} label="Phân loại" icon="▤" onPress={() => setTab('learn')} />
        </View>
      </View>

      <Modal visible={settingsOpen} animationType="slide" transparent onRequestClose={() => setSettingsOpen(false)}>
        <KeyboardAvoidingView style={styles.modalShade} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHead}><View><Label>KẾT NỐI THIẾT BỊ</Label><Text style={styles.modalTitle}>Cấu hình MQTT</Text></View><Pressable onPress={() => setSettingsOpen(false)} style={styles.closeButton}><Text style={{ color: C.muted, fontSize: 20 }}>×</Text></Pressable></View>
            <Text style={styles.modalDesc}>Điện thoại và ESP32 phải truy cập cùng broker.</Text>
            <Text style={styles.inputLabel}>Địa chỉ WebSocket broker</Text><TextInput value={brokerUrl} onChangeText={setBrokerUrl} autoCapitalize="none" autoCorrect={false} placeholder="wss://broker.example.com:8884/mqtt" placeholderTextColor={C.dim} style={styles.input} />
            <Text style={styles.inputLabel}>Topic gốc</Text><TextInput value={topicRoot} onChangeText={setTopicRoot} autoCapitalize="none" autoCorrect={false} placeholder="phanloairac" placeholderTextColor={C.dim} style={styles.input} />
            <View style={styles.credentialsRow}><View style={{ flex: 1 }}><Text style={styles.inputLabel}>Tài khoản</Text><TextInput value={username} onChangeText={setUsername} autoCapitalize="none" placeholder="Không bắt buộc" placeholderTextColor={C.dim} style={styles.input} /></View><View style={{ flex: 1 }}><Text style={styles.inputLabel}>Mật khẩu</Text><TextInput value={password} onChangeText={setPassword} secureTextEntry placeholder="Không bắt buộc" placeholderTextColor={C.dim} style={styles.input} /></View></View>
            <View style={styles.modalHint}><Text style={styles.modalHintText}>Broker demo mặc định là công khai. Không dùng để gửi mật khẩu, dữ liệu cá nhân hoặc thông tin riêng tư.</Text></View>
            <Text style={[styles.connectionMessage, { color: mqttState === 'online' ? C.green : mqttState === 'error' ? C.red : C.muted }]}>{mqttMessage}</Text>
            <View style={styles.modalButtons}><Pressable style={styles.disconnectButton} onPress={disconnect}><Text style={styles.disconnectText}>Ngắt kết nối</Text></Pressable><Pressable style={styles.connectButton} onPress={connect}><Text style={styles.connectText}>Kết nối</Text></Pressable></View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

function TabButton({ active, label, icon, onPress }) {
  return <Pressable onPress={onPress} style={styles.tabButton}><Text style={[styles.tabIcon, { color: active ? C.lime : C.dim }]}>{icon}</Text><Text numberOfLines={1} style={[styles.tabLabel, { color: active ? C.lime : C.dim }]}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg }, app: { flex: 1, backgroundColor: C.bg },
  header: { minHeight: 66, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomColor: '#1A2920', borderBottomWidth: StyleSheet.hairlineWidth },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 }, logo: { width: 37, height: 37, borderRadius: 12, backgroundColor: C.lime, alignItems: 'center', justifyContent: 'center' }, logoText: { fontSize: 21, fontWeight: '900', color: '#15220E' }, brand: { color: C.text, fontSize: 14, fontWeight: '900', letterSpacing: 1.6 }, brandSub: { color: C.dim, fontSize: 8, letterSpacing: 1.1, marginTop: 2, fontWeight: '700' }, headerActions: { flexDirection: 'row', gap: 9 }, headerIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: C.panel, borderColor: C.line, borderWidth: 1, justifyContent: 'center', alignItems: 'center' }, headerIconText: { color: '#C1CEC3', fontSize: 18 }, alertBadge: { position: 'absolute', right: 7, top: 7, height: 6, width: 6, borderRadius: 4, backgroundColor: C.amber },
  scrollContent: { paddingHorizontal: 18, paddingTop: 20, paddingBottom: 26 }, label: { fontSize: 9, fontWeight: '800', letterSpacing: 1.3 }, greetingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }, greeting: { color: C.text, fontSize: 27, fontWeight: '800', letterSpacing: -0.7, marginTop: 6 }, greetingSub: { color: C.muted, fontSize: 11, marginTop: 2 }, pill: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 5 }, pillDot: { width: 5, height: 5, borderRadius: 3 }, pillText: { fontSize: 7, letterSpacing: 0.5, fontWeight: '900' },
  locationStrip: { minHeight: 63, borderRadius: 14, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }, locationIcon: { height: 34, width: 34, borderRadius: 11, borderWidth: 1, borderColor: '#365038', backgroundColor: '#18291D', alignItems: 'center', justifyContent: 'center' }, locationName: { color: C.text, fontSize: 10, fontWeight: '700', marginTop: 3 }, chevron: { color: C.dim, fontSize: 25, marginRight: 4 },
  heroCard: { minHeight: 169, borderRadius: 18, backgroundColor: '#16261A', borderColor: '#34482B', borderWidth: 1, padding: 18, flexDirection: 'row', overflow: 'hidden', marginBottom: 24 }, heroCopy: { flex: 1, zIndex: 1 }, heroTitle: { fontSize: 23, lineHeight: 27, color: '#F1F7E8', fontWeight: '900', marginTop: 8, letterSpacing: -0.5 }, heroBody: { fontSize: 10, color: '#B4C5AA', lineHeight: 16, marginTop: 8 }, heroArt: { width: 102, justifyContent: 'center', alignItems: 'center' }, heroOrbit: { width: 88, height: 88, borderRadius: 50, borderWidth: 1, borderColor: '#91BF57', backgroundColor: '#263C22', alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-10deg' }] }, heroLeaf: { fontSize: 42, color: C.lime }, heroBadge: { position: 'absolute', right: -7, bottom: 1, borderRadius: 10, backgroundColor: C.lime, paddingHorizontal: 9, paddingVertical: 5, alignItems: 'center' }, heroBadgeNumber: { color: '#17230D', fontSize: 16, fontWeight: '900', lineHeight: 17 }, heroBadgeText: { color: '#314423', fontSize: 6, fontWeight: '900', letterSpacing: 0.7 },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 11 }, sectionTitle: { color: C.text, fontWeight: '800', fontSize: 16, marginTop: 4, letterSpacing: -0.3 }, demoFlag: { color: C.amber, fontSize: 7, fontWeight: '900', letterSpacing: 0.7, marginBottom: 2 }, binGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5 }, binCard: { width: '50%', paddingHorizontal: 5, marginBottom: 10 }, binCard: { width: '48.5%', minHeight: 135, marginHorizontal: '0.75%', marginBottom: 9, borderRadius: 14, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, padding: 11 }, binTop: { flexDirection: 'row', alignItems: 'center', gap: 7 }, binIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }, binTitle: { color: C.text, fontSize: 11, fontWeight: '800' }, binSub: { color: C.dim, fontSize: 8, marginTop: 1 }, miniDot: { width: 6, height: 6, borderRadius: 4, marginBottom: 12 }, binCountLine: { flexDirection: 'row', alignItems: 'baseline', marginTop: 12 }, binCount: { color: C.text, fontSize: 22, fontWeight: '900', letterSpacing: -0.7 }, binCapacity: { color: C.dim, fontSize: 8, marginLeft: 4 }, binPercent: { marginLeft: 'auto', fontSize: 9, fontWeight: '800' }, track: { height: 4, backgroundColor: '#26372D', borderRadius: 4, overflow: 'hidden', marginTop: 7 }, fill: { height: 4, borderRadius: 4 }, binFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 }, binState: { fontSize: 8, fontWeight: '700' }, binNote: { color: C.dim, fontSize: 6, letterSpacing: 0.4, fontWeight: '800' },
  summaryRow: { flexDirection: 'row', marginTop: 4, marginBottom: 24 }, summaryCard: { flex: 1, minHeight: 104, borderRadius: 14, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line, padding: 12 }, summaryIcon: { width: 25, height: 25, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: '#202C1A' }, summaryValue: { color: C.text, fontSize: 18, fontWeight: '900', marginTop: 8 }, summaryCaption: { color: C.dim, fontSize: 7, fontWeight: '800', letterSpacing: 0.5, marginTop: 2 }, smallLink: { color: C.lime, fontSize: 9, fontWeight: '700', paddingBottom: 2 }, activityCard: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 13, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, padding: 12, marginTop: 2 }, activityIcon: { width: 32, height: 32, borderRadius: 11, backgroundColor: '#172B1D', alignItems: 'center', justifyContent: 'center' }, activityTitle: { color: C.text, fontSize: 10, fontWeight: '800' }, activityDesc: { color: C.muted, fontSize: 8, marginTop: 3 }, activityTime: { color: C.dim, fontSize: 7, fontWeight: '800' },
  pageIntro: { marginTop: 8, marginBottom: 18 }, pageTitle: { color: C.text, fontSize: 27, fontWeight: '900', marginTop: 6, letterSpacing: -0.7 }, pageSub: { color: C.muted, fontSize: 11, marginTop: 4 }, searchBox: { height: 45, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, marginBottom: 14 }, searchIcon: { fontSize: 22, color: C.dim, marginRight: 7 }, searchInput: { flex: 1, color: C.text, fontSize: 11 }, mapCard: { borderRadius: 16, borderWidth: 1, borderColor: C.line, overflow: 'hidden', backgroundColor: '#111E18', marginBottom: 13 }, mapGrid: { height: 170, backgroundColor: '#14251C', overflow: 'hidden', justifyContent: 'center', alignItems: 'center' }, mapPathA: { position: 'absolute', width: 360, height: 27, backgroundColor: '#1B3024', transform: [{ rotate: '-23deg' }] }, mapPathB: { position: 'absolute', width: 250, height: 18, backgroundColor: '#203529', transform: [{ rotate: '45deg' }] }, mapBlock: { width: 96, height: 62, borderRadius: 10, borderWidth: 1, borderColor: '#456049', backgroundColor: '#213C2A', transform: [{ rotate: '-8deg' }] }, mapPin: { position: 'absolute', top: 42, left: '54%', width: 34, height: 34, borderRadius: 17, backgroundColor: C.lime, alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: '#EBF8D5' }, mapLabel: { position: 'absolute', bottom: 20, left: '19%', backgroundColor: '#0A1510', borderRadius: 5, paddingHorizontal: 7, paddingVertical: 4 }, mapLabelText: { color: '#B5C7B8', fontSize: 7, fontWeight: '900', letterSpacing: 0.6 }, mapCaption: { flexDirection: 'row', alignItems: 'center', gap: 7, padding: 10 }, mapDot: { width: 6, height: 6, backgroundColor: C.lime, borderRadius: 4 }, mapCaptionText: { color: C.muted, fontSize: 9 }, pointCard: { borderRadius: 15, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, padding: 13 }, pointCardTop: { flexDirection: 'row', alignItems: 'center', gap: 9 }, pointTitle: { color: C.text, fontSize: 12, fontWeight: '800' }, pointAddress: { color: C.muted, fontSize: 9, marginTop: 3 }, pointDivider: { height: 1, backgroundColor: C.line, marginVertical: 12 }, pointStats: { flexDirection: 'row', justifyContent: 'space-between' }, pointStat: { alignItems: 'center', minWidth: 52 }, pointStatDot: { width: 7, height: 7, borderRadius: 5, marginBottom: 5 }, pointStatName: { color: C.muted, fontSize: 8 }, pointStatCount: { color: C.text, fontSize: 9, fontWeight: '800', marginTop: 3 }, pointNote: { color: C.dim, fontSize: 8, marginTop: 12 }, infoBox: { flexDirection: 'row', gap: 9, borderRadius: 11, backgroundColor: '#142019', borderWidth: 1, borderColor: '#2A3C2E', padding: 11, marginTop: 14 }, infoIcon: { color: C.lime, fontWeight: '900', fontSize: 12, width: 15, height: 15, borderRadius: 9, borderWidth: 1, borderColor: '#587943', textAlign: 'center', lineHeight: 14 }, infoText: { flex: 1, color: C.muted, fontSize: 9, lineHeight: 14 },
  alertSummary: { minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, backgroundColor: '#17241A', borderWidth: 1, borderColor: '#37442C', marginBottom: 13 }, alertSummaryIcon: { fontSize: 21, color: C.lime }, alertSummaryTitle: { color: C.text, fontSize: 12, fontWeight: '800' }, alertSummarySub: { color: C.muted, fontSize: 9, marginTop: 3 }, alertCard: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 13, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, padding: 13, marginBottom: 9, overflow: 'hidden' }, alertAccent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3 }, alertIcon: { width: 32, height: 32, borderRadius: 11, alignItems: 'center', justifyContent: 'center' }, alertTitle: { color: C.text, fontSize: 11, fontWeight: '800' }, alertDetail: { color: C.muted, fontSize: 9, marginTop: 3 }, alertTime: { color: C.dim, fontSize: 8, marginTop: 5 },
  learnHero: { borderRadius: 15, backgroundColor: '#17271A', borderWidth: 1, borderColor: '#35442D', padding: 16, marginBottom: 13 }, learnHeroIcon: { color: C.lime, fontSize: 24 }, learnHeroTitle: { color: C.text, fontSize: 16, fontWeight: '900', marginTop: 5 }, learnHeroBody: { color: C.muted, fontSize: 10, marginTop: 3 }, learnCard: { flexDirection: 'row', gap: 11, borderRadius: 13, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, padding: 12, marginBottom: 9 }, learnIcon: { width: 39, height: 39, borderRadius: 13, alignItems: 'center', justifyContent: 'center' }, learnTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, learnTitle: { color: C.text, fontSize: 11, fontWeight: '900' }, learnBar: { width: 18, height: 3, borderRadius: 3 }, learnExamples: { color: '#B4C0B6', fontSize: 9, marginTop: 5 }, learnTip: { color: C.muted, fontSize: 8, marginTop: 5, lineHeight: 12 },
  footer: { paddingTop: 22, flexDirection: 'row', justifyContent: 'space-between' }, footerText: { color: C.dim, fontSize: 7, fontWeight: '800', letterSpacing: 0.5 }, tabBar: { minHeight: 62, paddingBottom: Platform.OS === 'ios' ? 5 : 3, backgroundColor: '#0D1711', borderTopWidth: 1, borderTopColor: '#1C2A20', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' }, tabButton: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 6 }, tabIcon: { fontSize: 20, lineHeight: 23 }, tabLabel: { fontSize: 7, fontWeight: '800', marginTop: 2 },
  modalShade: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0009' }, modalCard: { backgroundColor: '#101B15', borderTopLeftRadius: 23, borderTopRightRadius: 23, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 28, borderWidth: 1, borderColor: C.line }, modalHandle: { alignSelf: 'center', width: 38, height: 4, borderRadius: 4, backgroundColor: '#3A4A3C', marginBottom: 17 }, modalHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, modalTitle: { color: C.text, fontSize: 22, fontWeight: '900', marginTop: 4 }, closeButton: { height: 32, width: 32, alignItems: 'center', justifyContent: 'center' }, modalDesc: { color: C.muted, fontSize: 10, marginTop: 5, marginBottom: 13 }, inputLabel: { color: '#B7C4B9', fontSize: 9, fontWeight: '800', marginTop: 9, marginBottom: 5 }, input: { minHeight: 42, borderRadius: 10, borderWidth: 1, borderColor: C.line, backgroundColor: '#0A140E', paddingHorizontal: 11, color: C.text, fontSize: 10 }, credentialsRow: { flexDirection: 'row', gap: 9 }, modalHint: { backgroundColor: '#211D14', borderWidth: 1, borderColor: '#463B22', borderRadius: 9, padding: 9, marginTop: 12 }, modalHintText: { color: '#CBB986', fontSize: 8, lineHeight: 13 }, connectionMessage: { fontSize: 9, marginTop: 10, minHeight: 14 }, modalButtons: { flexDirection: 'row', gap: 8, marginTop: 8 }, disconnectButton: { flex: 1, height: 43, borderRadius: 11, borderWidth: 1, borderColor: C.line, justifyContent: 'center', alignItems: 'center' }, disconnectText: { color: C.muted, fontSize: 10, fontWeight: '800' }, connectButton: { flex: 1.2, height: 43, borderRadius: 11, backgroundColor: C.lime, justifyContent: 'center', alignItems: 'center' }, connectText: { color: '#17220F', fontSize: 11, fontWeight: '900' },
});
