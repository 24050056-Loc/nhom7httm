const utf8 = (value) => {
  const text = String(value ?? '');
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  const binary = unescape(encodeURIComponent(text));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const readUtf8 = (bytes) => {
  const escaped = Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
  try { return decodeURIComponent(escaped); } catch { return String.fromCharCode(...bytes); }
};

const concat = (...parts) => {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  parts.forEach((part) => { output.set(part, offset); offset += part.length; });
  return output;
};

const mqttString = (value) => {
  const data = utf8(value);
  return concat(new Uint8Array([(data.length >> 8) & 255, data.length & 255]), data);
};

const remainingLength = (length) => {
  const encoded = [];
  do {
    let digit = length % 128;
    length = Math.floor(length / 128);
    if (length > 0) digit |= 128;
    encoded.push(digit);
  } while (length > 0);
  return new Uint8Array(encoded);
};

const packet = (header, body) => concat(new Uint8Array([header]), remainingLength(body.length), body);

export class MqttWebSocketClient {
  constructor({ url, clientId, username, password, topicRoot, onStatus, onMessage }) {
    Object.assign(this, { url, clientId, username, password, topicRoot, onStatus, onMessage });
    this.socket = null;
    this.connected = false;
    this.keepAlive = null;
    this.packetId = 1;
  }

  connect() {
    if (!/^wss?:\/\//i.test(this.url)) throw new Error('Địa chỉ broker phải bắt đầu bằng ws:// hoặc wss://');
    console.log('[EcoSort][MQTT] Connecting', this.url, 'topic=', this.topicRoot);
    this.onStatus?.('connecting', 'Đang kết nối broker…');
    const socket = new WebSocket(this.url, ['mqtt']);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      console.log('[EcoSort][MQTT] WebSocket connected');
      this.sendConnect();
    };
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) this.readPackets(new Uint8Array(event.data));
      else if (ArrayBuffer.isView(event.data)) this.readPackets(new Uint8Array(event.data.buffer));
      else this.onStatus?.('error', 'Broker trả dữ liệu MQTT không hợp lệ.');
    };
    socket.onerror = (event) => {
      console.log('[EcoSort][MQTT] WebSocket error', event?.message ?? event?.type ?? 'unknown');
      this.onStatus?.('error', 'Không kết nối được broker. Kiểm tra URL, Wi‑Fi và tài khoản.');
    };
    socket.onclose = () => {
      this.connected = false;
      clearInterval(this.keepAlive);
      console.log('[EcoSort][MQTT] WebSocket closed');
      this.onStatus?.('offline', 'Đã ngắt kết nối MQTT.');
    };
  }

  sendConnect() {
    const hasUser = Boolean(this.username);
    const hasPassword = Boolean(this.password);
    const flags = 0x02 | (hasUser ? 0x80 : 0) | (hasPassword ? 0x40 : 0);
    const fields = [mqttString('MQTT'), new Uint8Array([4, flags, 0, 30]), mqttString(this.clientId)];
    if (hasUser) fields.push(mqttString(this.username));
    if (hasPassword) fields.push(mqttString(this.password));
    this.send(packet(0x10, concat(...fields)));
  }

  send(data) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  }

  subscribe() {
    const id = this.packetId++;
    const topic = mqttString(`${this.topicRoot.replace(/\/+$/, '')}/#`);
    console.log('[EcoSort][MQTT] Subscribing', `${this.topicRoot.replace(/\/+$/, '')}/#`);
    this.send(packet(0x82, concat(new Uint8Array([id >> 8, id & 255]), topic, new Uint8Array([0]))));
  }

  publish(topic, payload) {
    const id = this.packetId++;
    const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const body = concat(mqttString(topic), new Uint8Array([id >> 8, id & 255]), utf8(content));
    this.send(packet(0x32, body)); // QoS 1
  }

  readPackets(bytes) {
    let offset = 0;
    while (offset + 2 <= bytes.length) {
      const header = bytes[offset++];
      let multiplier = 1;
      let size = 0;
      let digit;
      do {
        if (offset >= bytes.length) return;
        digit = bytes[offset++];
        size += (digit & 127) * multiplier;
        multiplier *= 128;
      } while ((digit & 128) !== 0 && multiplier <= 128 ** 4);
      if (offset + size > bytes.length) return;
      const body = bytes.subarray(offset, offset + size);
      offset += size;
      const type = header >> 4;

      if (type === 2) {
        if (body.length > 1 && body[1] !== 0) {
          console.log('[EcoSort][MQTT] Broker rejected connection code', body[1]);
          this.onStatus?.('error', `Broker từ chối kết nối (mã ${body[1]}).`);
          this.close();
          return;
        }
        this.connected = true;
        this.subscribe();
        console.log('[EcoSort][MQTT] MQTT CONNACK received');
        this.onStatus?.('online', 'Đã kết nối MQTT');
        clearInterval(this.keepAlive);
        this.keepAlive = setInterval(() => this.send(new Uint8Array([0xc0, 0x00])), 20000);
      } else if (type === 3) {
        if (body.length < 2) continue;
        const topicLength = (body[0] << 8) | body[1];
        const topic = readUtf8(body.subarray(2, 2 + topicLength));
        let payloadOffset = 2 + topicLength;
        const qos = (header >> 1) & 3;
        if (qos > 0) {
          const id = (body[payloadOffset] << 8) | body[payloadOffset + 1];
          payloadOffset += 2;
          if (qos === 1) this.send(packet(0x40, new Uint8Array([id >> 8, id & 255])));
        }
        const raw = readUtf8(body.subarray(payloadOffset));
        console.log('[EcoSort][MQTT] PUBLISH', topic, raw);
        this.onMessage?.(topic, raw);
      }
    }
  }

  close() {
    clearInterval(this.keepAlive);
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close();
    this.connected = false;
  }
}
