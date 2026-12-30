#include <ESP32Servo.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_system.h>

// ==================== 1. CẤU HÌNH WI-FI (BẮT BUỘC 2.4GHz) ====================
const char *WIFI_SSID = "Wifi free";
const char *WIFI_PASSWORD = "26072025";
// ==================== 2. CẤU HÌNH MQTT ====================
const char *MQTT_BROKER = "broker.emqx.io";
const int MQTT_PORT = 1883;
const char *MQTT_USER = "";
const char *MQTT_PASS = "";

const char *TOPIC_TRIGGER = "phanloairac/trigger"; // ESP32 -> Python: "DETECT"
const char *TOPIC_RESULT =
    "phanloairac/result"; // Python -> ESP32: giay / lon / nhua / khac
const char *TOPIC_DATA =
    "phanloairac/data"; // ESP32 -> Web/PC: đếm rác + trạng thái
const char *TOPIC_ALERT =
    "phanloairac/alert"; // ESP32 -> Web/PC: cảnh báo đầy (> 10s)
const char *TOPIC_CMD =
    "phanloairac/cmd"; // Web/PC -> ESP32: START / STOP / RESET
const char *TOPIC_ACK = "phanloairac/ack"; // ESP32 -> HMI: xác nhận lệnh

// ==================== 2B. CẤU HÌNH BACKEND FASTAPI (POST /api/bo-rac)
// ====================
const bool BACKEND_ENABLED = true; // Đổi thành false nếu không dùng backend
const char *BACKEND_API_URL =
    "http://192.168.1.100:8000/api/bo-rac"; // Đổi IP LAN máy chạy uvicorn
const int BACKEND_DIEM_ID = 1;              // ID điểm thu gom trong MySQL
const char *BIN_BACKEND_CODES[4] = {"giay", "lon", "nhua", "hon_hop"};

// ==================== 3. SƠ ĐỒ CHÂN GPIO (ĐÃ BỎ TIỆM CẬN 2 & 3)
// ====================
const int PIN_PROX_1 = 13; // Tiệm cận 1 (đặt dưới Camera)
const int BIN_PINS[4] = {
    32, 17, 33, 23}; // Rổ 1 (Giấy: 32), Rổ 2 (Lon: GPIO 17), Rổ 3 (Nhựa: 33), Rổ 4 (Khác: 23)
const int SERVO_PINS[3] = {22, 21,
                           4}; // Servo 1 (Giấy), Servo 2 (Lon), Servo 3 (Nhựa)
const int PIN_RELAY_1 = 25;    // Relay 1 (COM1 nối motor)
const int PIN_RELAY_2 = 26;    // Relay 2 (COM2 nối motor)

// ==================== 4. THÔNG SỐ PHẦN CỨNG & CHỐNG NHIỄU ====================
#define SENSOR_ACTIVE LOW   // Đổi thành HIGH nếu cảm biến kích mức cao
#define RELAY_ON LOW        // Đổi thành HIGH nếu module Relay kích mức cao
#define RELAY_OFF HIGH      // Ngược lại với RELAY_ON
#define MOTOR_REVERSE false // Đổi thành true nếu băng tải chạy ngược chiều

int servoHomeAngle = 0; // Góc đóng/chờ dùng chung cho cả 3 servo
int servoOpenAngle = 55; // Góc mở dùng chung cho cả 3 servo

#define CAMERA_SETTLE_MS                                                       \
  100UL // Đợi 0.1s sau khi dừng băng tải để vật ổn định rồi chụp ngay
#define CAMERA_TIMEOUT_MS                                                      \
  3500UL // Quá 3.5 giây không có kết quả Camera -> tự coi là "khac" (Rổ 4)
#define SERVO_SETTLE_MS                                                        \
  250UL // Đợi 0.25s để Servo qua đỉnh dòng khởi động rồi mới đóng Relay motor
#define BIN_GUARD_DELAY_MS                                                     \
  200UL // Bỏ qua 0.2s nhiễu khi motor vừa khởi động lại
#define FULL_BIN_TIME_MS 10000UL // Bị che liên tục 10 giây -> Cảnh báo đầy rác

#define PROX_DEBOUNCE_MS 25UL // Chống nhiễu nhanh Tiệm cận 1 (tránh bỏ sót vật nhanh)
#define PROX_RELEASE_MS 120UL // Trống ổn định 120ms sẵn sàng nhận vật tiếp theo
#define BIN_DETECT_MS 0UL     // Thấy vật rơi qua cảm biến rổ là đếm ngay lập tức (0ms)
#define BIN_RELEASE_MS 150UL  // Rổ trống ổn định 150ms mới reset để tránh 1 vật đếm 2 lần

const unsigned long BIN_CAPACITY[4] = {50, 50, 50, 50};
const unsigned long BIN_NEAR_FULL_COUNT[4] = {40, 40, 40, 40};

// ==================== 5. BIẾN TRẠNG THÁI HỆ THỐNG ====================
WiFiClient espClient;
PubSubClient mqttClient(espClient);
Servo servos[3];

enum SystemState {
  SYS_RUNNING,     // Băng tải đang chạy bình thường, chờ vật tại Tiệm cận 1
  SYS_WAIT_CAMERA, // Băng tải dừng, đã thấy vật -> gửi DETECT và chờ kết quả từ
                   // Camera
  SYS_SERVO_SETTLE // Đã mở Servo 75 độ -> chờ 0.3s ổn định trước khi chạy lại
                   // băng tải
};

SystemState sysState = SYS_RUNNING;
unsigned long stateStartTime = 0;
unsigned long conveyorResumedAt = 0;
bool triggerSent = false;
String lastItemLabel = "none";
bool servoManualMode = false;

// Trạng thái 3 Servo (true = đang mở góc chờ vật rơi vào rổ tương ứng)
bool servoWaitingBin[3] = {false, false, false};
int currentServoAngle[3] = {-1, -1, -1};

// Chống nhiễu Tiệm cận 1
unsigned long proxActiveSince = 0;
unsigned long proxInactiveSince = 0;
bool proxReady = true;

// Chống nhiễu & theo dõi 4 rổ rác
unsigned long binActiveSince[4] = {0, 0, 0, 0};
unsigned long binInactiveSince[4] = {0, 0, 0, 0};
unsigned long binCount[4] = {0, 0, 0, 0};
bool binBlocked[4] = {false, false, false, false};
bool binFull[4] = {false, false, false, false};
unsigned long binBlockStart[4] = {0, 0, 0, 0};

// Trạng thái băng tải & mạng
bool conveyorRunning = true;
bool remoteStop = false;
bool wifiConnected = false;
unsigned long lastMqttReconnectAttempt = 0;
uint8_t lastPublishedSensorMask = 0xFF;

// Hàng đợi gửi sự kiện bỏ rác lên Backend FastAPI (chạy nền trên Core 0, không
// chặn băng tải/servo)
QueueHandle_t backendQueue = nullptr;

void publishData();
void publishAlert();
void enqueueBackendDrop(int binIdx);

// ==================== XỬ LÝ WI-FI ====================
void onWiFiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  switch (event) {
  case ARDUINO_EVENT_WIFI_STA_GOT_IP:
    wifiConnected = true;
    Serial.print("[Wi-Fi] Da ket noi! IP: ");
    Serial.println(WiFi.localIP());
    break;

  case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
    wifiConnected = false;
    Serial.printf("[Wi-Fi] Bi ngat, ly do %u\n",
                  info.wifi_sta_disconnected.reason);
    break;

  default:
    break;
  }
}

void setServoAngle(int idx, int angle) {
  if (idx < 0 || idx >= 3)
    return;
  if (currentServoAngle[idx] == angle)
    return;
  servos[idx].write(angle);
  currentServoAngle[idx] = angle;
}

void initWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect(true);
  WiFi.setSleep(false);
  // Giảm nhẹ công suất phát TX (15 dBm thay vì 19.5 dBm mặc định) để tránh đỉnh dòng Wi-Fi gây sụt áp
  WiFi.setTxPower(WIFI_POWER_15dBm);
  WiFi.onEvent(onWiFiEvent);
  WiFi.setAutoReconnect(true);
  WiFi.persistent(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

// ==================== ĐIỀU KHIỂN 2 RELAY (CẦU H) ====================
void setRelays(bool run) {
  conveyorRunning = run;
  if (run) {
    digitalWrite(PIN_RELAY_1, MOTOR_REVERSE ? RELAY_OFF : RELAY_ON);
    digitalWrite(PIN_RELAY_2, MOTOR_REVERSE ? RELAY_ON : RELAY_OFF);
  } else {
    digitalWrite(PIN_RELAY_1, RELAY_OFF);
    digitalWrite(PIN_RELAY_2, RELAY_OFF);
  }
}

void updateConveyorState(bool publishImmediately = true) {
  bool shouldRun = !remoteStop && (sysState == SYS_RUNNING);
  if (shouldRun != conveyorRunning) {
    setRelays(shouldRun);
    if (shouldRun)
      conveyorResumedAt = millis();
    Serial.printf("[BANG TAI] %s\n", shouldRun ? "CHAY" : "DUNG");
    if (publishImmediately)
      publishData();
  }
}

// ==================== XỬ LÝ KẾT QUẢ PHÂN LOẠI TỪ CAMERA ====================
void applyCameraResult(String label, unsigned long now) {
  if (sysState != SYS_WAIT_CAMERA)
    return;

  label.trim();
  label.toLowerCase();

  if (label == "giay" || label == "paper" || label == "cuc giay") {
    lastItemLabel = "giay";
    if (!servoManualMode) {
      setServoAngle(0, servoOpenAngle);
      servoWaitingBin[0] = true;
    }
    Serial.printf(
        "[CAMERA] Nhan dien: GIAY -> Mo Servo 1 (%d do), cho roi vao Ro 1.\n",
        servoOpenAngle);
  } else if (label == "lon" || label == "can" || label == "metal" ||
             label == "lon nuoc") {
    lastItemLabel = "lon";
    if (!servoManualMode) {
      setServoAngle(1, servoOpenAngle);
      servoWaitingBin[1] = true;
    }
    Serial.printf(
        "[CAMERA] Nhan dien: LON -> Mo Servo 2 (%d do), cho roi vao Ro 2.\n",
        servoOpenAngle);
  } else if (label == "nhua" || label == "plastic" || label == "cap" ||
             label == "nap chai nhua") {
    lastItemLabel = "nhua";
    if (!servoManualMode) {
      setServoAngle(2, servoOpenAngle);
      servoWaitingBin[2] = true;
    }
    Serial.printf(
        "[CAMERA] Nhan dien: NHUA -> Mo Servo 3 (%d do), cho roi vao Ro 3.\n",
        servoOpenAngle);
  } else {
    lastItemLabel = "khac";
    Serial.println(
        "[CAMERA] Nhan dien: KHAC -> Khong mo Servo, chay thang ve Ro 4.");
  }

  sysState = SYS_SERVO_SETTLE;
  stateStartTime = now;
  publishData();
}

// ==================== GIAO THỨC MQTT ====================
void publishData() {
  if (!mqttClient.connected())
    return;
  uint8_t sensorMask = 0;
  if (digitalRead(PIN_PROX_1) == SENSOR_ACTIVE)
    sensorMask |= 1U;
  for (int i = 0; i < 4; ++i) {
    if (digitalRead(BIN_PINS[i]) == SENSOR_ACTIVE)
      sensorMask |= (1U << (i + 1));
  }
  const char *stateName = (sysState == SYS_RUNNING)       ? "RUNNING"
                          : (sysState == SYS_WAIT_CAMERA) ? "WAIT_CAMERA"
                                                          : "SERVO_SETTLE";
  char payload[700];
  unsigned long roPercent[4];
  for (int i = 0; i < 4; ++i) {
    roPercent[i] = binCount[i] * 100UL / BIN_CAPACITY[i];
    if (roPercent[i] > 100UL)
      roPercent[i] = 100UL;
  }
  snprintf(payload, sizeof(payload),
           "{\"device\":\"esp32-rac-camera\",\"ro1_giay\":%lu,\"ro2_lon\":%lu,"
           "\"ro3_nhua\":%lu,\"ro4_khac\":%lu,"
           "\"ro1_capacity\":%lu,\"ro2_capacity\":%lu,\"ro3_capacity\":%lu,\"ro4_capacity\":%lu,"
           "\"ro1_percent\":%lu,\"ro2_percent\":%lu,\"ro3_percent\":%lu,\"ro4_percent\":%lu,"
           "\"ro1_full\":%s,\"ro2_full\":%s,\"ro3_full\":%s,\"ro4_full\":%s,"
           "\"ro1_near_full\":%s,\"ro2_near_full\":%s,\"ro3_near_full\":%s,\"ro4_near_full\":%s,"
           "\"conveyor\":\"%s\",\"system_state\":\"%s\",\"last_item\":\"%s\",\"prox_1\":%d,"
           "\"ro1_sensor\":%d,\"ro2_sensor\":%d,\"ro3_sensor\":%d,\"ro4_sensor\":%d}",
           binCount[0], binCount[1], binCount[2], binCount[3],
           BIN_CAPACITY[0], BIN_CAPACITY[1], BIN_CAPACITY[2], BIN_CAPACITY[3],
           roPercent[0], roPercent[1], roPercent[2], roPercent[3],
           binFull[0] ? "true" : "false", binFull[1] ? "true" : "false",
           binFull[2] ? "true" : "false", binFull[3] ? "true" : "false",
           (!binFull[0] && binCount[0] >= BIN_NEAR_FULL_COUNT[0]) ? "true" : "false",
           (!binFull[1] && binCount[1] >= BIN_NEAR_FULL_COUNT[1]) ? "true" : "false",
           (!binFull[2] && binCount[2] >= BIN_NEAR_FULL_COUNT[2]) ? "true" : "false",
           (!binFull[3] && binCount[3] >= BIN_NEAR_FULL_COUNT[3]) ? "true" : "false",
           conveyorRunning ? "ON" : "OFF", stateName, lastItemLabel.c_str(),
           (sensorMask & 1U) ? 1 : 0,
           (sensorMask & (1U << 1)) ? 1 : 0,
           (sensorMask & (1U << 2)) ? 1 : 0,
           (sensorMask & (1U << 3)) ? 1 : 0,
           (sensorMask & (1U << 4)) ? 1 : 0);
  if (mqttClient.publish(TOPIC_DATA, payload, true))
    lastPublishedSensorMask = sensorMask;
}

void publishSensorChanges(unsigned long now) {
  static unsigned long lastSensorPub = 0;
  if (!mqttClient.connected() || now - lastSensorPub < 60UL)
    return;
  uint8_t sensorMask = 0;
  if (digitalRead(PIN_PROX_1) == SENSOR_ACTIVE)
    sensorMask |= 1U;
  for (int i = 0; i < 4; ++i) {
    if (digitalRead(BIN_PINS[i]) == SENSOR_ACTIVE)
      sensorMask |= (1U << (i + 1));
  }
  if (sensorMask != lastPublishedSensorMask) {
    lastSensorPub = now;
    publishData();
  }
}

void publishAlert() {
  if (!mqttClient.connected())
    return;
  char payload[400];
  snprintf(payload, sizeof(payload),
           "{\"ro1_full\":%s,\"ro2_full\":%s,\"ro3_full\":%s,\"ro4_full\":%s,"
           "\"ro1_near_full\":%s,\"ro2_near_full\":%s,\"ro3_near_full\":%s,"
           "\"ro4_near_full\":%s}",
           binFull[0] ? "true" : "false", binFull[1] ? "true" : "false",
           binFull[2] ? "true" : "false", binFull[3] ? "true" : "false",
           (!binFull[0] && binCount[0] >= BIN_NEAR_FULL_COUNT[0]) ? "true" : "false",
           (!binFull[1] && binCount[1] >= BIN_NEAR_FULL_COUNT[1]) ? "true" : "false",
           (!binFull[2] && binCount[2] >= BIN_NEAR_FULL_COUNT[2]) ? "true" : "false",
           (!binFull[3] && binCount[3] >= BIN_NEAR_FULL_COUNT[3]) ? "true" : "false");
  mqttClient.publish(TOPIC_ALERT, payload, true);
}

void publishCommandAck(const char *command, const char *message, bool ok) {
  if (!mqttClient.connected())
    return;
  char payload[256];
  snprintf(payload, sizeof(payload),
           "{\"ok\":%s,\"command\":\"%s\",\"message\":\"%s\"}",
           ok ? "true" : "false", command, message);
  mqttClient.publish(TOPIC_ACK, payload, false);
}

void mqttCallback(char *topic, byte *payload, unsigned int length) {
  String msg;
  msg.reserve(length);
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }
  msg.trim();

  Serial.printf("[MQTT RX] %s -> %s\n", topic, msg.c_str());

  if (strcmp(topic, TOPIC_RESULT) == 0) {
    applyCameraResult(msg, millis());
    return;
  }

  if (strcmp(topic, TOPIC_CMD) == 0) {
    msg.toUpperCase();
    if (msg.startsWith("SERVO:")) {
      if (msg == "SERVO:GET") {
        char payload[192];
        snprintf(payload, sizeof(payload),
                 "{\"ok\":true,\"command\":\"SERVO:GET\",\"message\":\"Cau hinh servo hien tai\",\"home_angle\":%d,\"open_angle\":%d}",
                 servoHomeAngle, servoOpenAngle);
        mqttClient.publish(TOPIC_ACK, payload, false);
        Serial.printf("[SERVO] Cau hinh dang dung: dong=%d, mo=%d do.\n",
                      servoHomeAngle, servoOpenAngle);
        return;
      }
      if (msg.startsWith("SERVO:HOME:")) {
        String angleText = msg.substring(11);
        bool validNumber = angleText.length() > 0;
        for (unsigned int i = 0; i < angleText.length(); ++i)
          validNumber = validNumber && isDigit(angleText[i]);
        int requestedAngle = validNumber ? angleText.toInt() : -1;
        if (requestedAngle < 0 || requestedAngle > 90) {
          publishCommandAck(msg.c_str(), "Goc mac dinh phai tu 0 den 90 do", false);
          return;
        }
        Preferences preferences;
        preferences.begin("ecosort", false);
        preferences.putUChar("servoHome", (uint8_t)requestedAngle);
        preferences.end();
        servoHomeAngle = requestedAngle;
        for (int i = 0; i < 3; ++i) {
          if (currentServoAngle[i] != servoHomeAngle) {
            setServoAngle(i, servoHomeAngle);
            delay(50); // Tránh 3 servo kéo dòng khởi động cùng lúc
          }
          servoWaitingBin[i] = false;
        }
        Serial.printf("[SERVO] Dat goc dong chung: %d do.\n", servoHomeAngle);
        publishCommandAck(msg.c_str(), "Da luu goc mac dinh cho ca 3 servo", true);
        return;
      }
      if (msg.startsWith("SERVO:OPEN:")) {
        String angleText = msg.substring(11);
        bool validNumber = angleText.length() > 0;
        for (unsigned int i = 0; i < angleText.length(); ++i)
          validNumber = validNumber && isDigit(angleText[i]);
        int requestedAngle = validNumber ? angleText.toInt() : -1;
        if (requestedAngle < 0 || requestedAngle > 90) {
          publishCommandAck(msg.c_str(), "Goc mo phai tu 0 den 90 do", false);
          return;
        }
        Preferences preferences;
        preferences.begin("ecosort", false);
        preferences.putUChar("servoOpen", (uint8_t)requestedAngle);
        preferences.end();
        servoOpenAngle = requestedAngle;
        Serial.printf("[SERVO] Dat goc mo chung: %d do.\n", servoOpenAngle);
        char response[96];
        snprintf(response, sizeof(response), "Da luu goc mo %d do cho ca 3 servo",
                 servoOpenAngle);
        publishCommandAck(msg.c_str(), response, true);
        return;
      }
      if (msg == "SERVO:MODE:MANUAL") {
        servoManualMode = true;
        Serial.println("[SERVO] Chuyen sang che do THU CONG.");
        publishCommandAck(msg.c_str(), "Đã chuyển sang thủ công", true);
        return;
      }
      if (msg == "SERVO:MODE:AUTO") {
        servoManualMode = false;
        for (int i = 0; i < 3; ++i) {
          if (currentServoAngle[i] != servoHomeAngle) {
            setServoAngle(i, servoHomeAngle);
            delay(50);
          }
          servoWaitingBin[i] = false;
        }
        Serial.println("[SERVO] Chuyen sang che do TU DONG.");
        publishCommandAck(msg.c_str(), "Đã chuyển sang tự động", true);
        return;
      }
      int separator = msg.indexOf(':', 6);
      if (separator < 0) {
        publishCommandAck(msg.c_str(), "Lệnh servo sai định dạng", false);
        return;
      }
      int servoNumber = msg.substring(6, separator).toInt();
      String action = msg.substring(separator + 1);
      if (servoNumber < 1 || servoNumber > 3) {
        publishCommandAck(msg.c_str(), "Số servo phải từ 1 đến 3", false);
        return;
      }
      if (!servoManualMode) {
        publishCommandAck(msg.c_str(), "Hãy chuyển sang chế độ thủ công trước", false);
        return;
      }
      int servoIndex = servoNumber - 1;
      if (action == "OPEN") {
        setServoAngle(servoIndex, servoOpenAngle);
        servoWaitingBin[servoIndex] = true;
        Serial.printf("[SERVO] Mo Servo %d theo lenh HMI.\n", servoNumber);
        publishCommandAck(msg.c_str(), "Đã mở servo", true);
      } else if (action == "CLOSE") {
        setServoAngle(servoIndex, servoHomeAngle);
        servoWaitingBin[servoIndex] = false;
        Serial.printf("[SERVO] Dong Servo %d theo lenh HMI.\n", servoNumber);
        publishCommandAck(msg.c_str(), "Đã đóng servo", true);
      } else {
        publishCommandAck(msg.c_str(), "Lệnh servo phải là OPEN hoặc CLOSE", false);
      }
    } else if (msg == "STOP") {
      remoteStop = true;
      updateConveyorState();
    } else if (msg == "START") {
      remoteStop = false;
      updateConveyorState();
    } else if (msg == "RESET") {
      for (int i = 0; i < 4; i++) {
        binCount[i] = 0;
        binFull[i] = false;
      }
      publishData();
      publishAlert();
      Serial.println("[HE THONG] Da reset bo dem 4 ro.");
    }
  }
}

void maintainMQTT(unsigned long now) {
  if (!wifiConnected || WiFi.status() != WL_CONNECTED)
    return;

  if (!mqttClient.connected()) {
    if (now - lastMqttReconnectAttempt >= 5000UL) {
      lastMqttReconnectAttempt = now;
      String clientId =
          "ESP32_RacCam_" + String((uint32_t)ESP.getEfuseMac(), HEX);
      Serial.print("[MQTT] Dang ket noi Broker...");

      bool ok = (strlen(MQTT_USER) > 0)
                    ? mqttClient.connect(clientId.c_str(), MQTT_USER, MQTT_PASS)
                    : mqttClient.connect(clientId.c_str());

      if (ok) {
        Serial.println(" Thanh cong!");
        mqttClient.subscribe(TOPIC_RESULT);
        mqttClient.subscribe(TOPIC_CMD);
        publishData();
        publishAlert();
      } else {
        Serial.printf(" That bai (rc=%d), thu lai sau 5s\n",
                      mqttClient.state());
      }
    }
  } else {
    mqttClient.loop();
  }
}

// ==================== GỬI DỮ LIỆU BỎ RÁC LÊN BACKEND FASTAPI
// ====================
void enqueueBackendDrop(int binIdx) {
  if (!BACKEND_ENABLED || backendQueue == nullptr || binIdx < 0 || binIdx >= 4)
    return;
  if (xQueueSend(backendQueue, &binIdx, 0) != pdTRUE) {
    Serial.println("[BACKEND] Hang doi day, bo qua ban ghi bo rac.");
  }
}

void backendHttpTask(void *param) {
  int binIdx = 0;
  for (;;) {
    if (xQueueReceive(backendQueue, &binIdx, portMAX_DELAY) == pdTRUE) {
      if (!BACKEND_ENABLED || !wifiConnected || WiFi.status() != WL_CONNECTED) {
        Serial.println(
            "[BACKEND] Chua co Wi-Fi, khong gui duoc POST /api/bo-rac.");
        continue;
      }

      WiFiClient httpWifiClient;
      HTTPClient http;
      http.setConnectTimeout(1500);
      http.setTimeout(2000);

      if (http.begin(httpWifiClient, BACKEND_API_URL)) {
        http.addHeader("Content-Type", "application/json");
        char body[128];
        snprintf(body, sizeof(body), "{\"diem_id\":%d,\"loai_ma\":\"%s\"}",
                 BACKEND_DIEM_ID, BIN_BACKEND_CODES[binIdx]);

        int code = http.POST((uint8_t *)body, strlen(body));
        if (code > 0) {
          Serial.printf("[BACKEND] POST /api/bo-rac (%s) -> HTTP %d\n",
                        BIN_BACKEND_CODES[binIdx], code);
        } else {
          Serial.printf("[BACKEND] Loi gui (%s): %s\n",
                        BIN_BACKEND_CODES[binIdx],
                        http.errorToString(code).c_str());
        }
        http.end();
      } else {
        Serial.println("[BACKEND] Khong khoi tao duoc HTTPClient.");
      }
    }
  }
}

// ==================== LOGIC TIỆM CẬN 1 & QUY TRÌNH CHỤP CAMERA
// ====================
void processCameraStation(unsigned long now) {
  bool rawProx = (digitalRead(PIN_PROX_1) == SENSOR_ACTIVE);

  if (rawProx) {
    proxInactiveSince = 0;
    if (proxActiveSince == 0)
      proxActiveSince = now;
  } else {
    proxActiveSince = 0;
    if (proxInactiveSince == 0)
      proxInactiveSince = now;
    if (now - proxInactiveSince >= PROX_RELEASE_MS) {
      proxReady = true;
    }
  }

  bool proxConfirmed =
      (proxActiveSince != 0) && (now - proxActiveSince >= PROX_DEBOUNCE_MS);

  switch (sysState) {
  case SYS_RUNNING:
    if (proxConfirmed && proxReady) {
      proxReady = false;
      sysState = SYS_WAIT_CAMERA;
      stateStartTime = now;
      triggerSent = false;
      Serial.println("[TIEM CAN 1] Phat hien vat -> Dung bang tai, chuan bi "
                     "chup Camera...");
      // Dừng relay ngay lập tức, không chặn bởi gói MQTT /data trước khi gửi DETECT
      updateConveyorState(false);
    }
    break;

  case SYS_WAIT_CAMERA:
    // Đợi vật dừng hẳn (0.3s) rồi gửi lệnh DETECT lên MQTT cho Python chụp ảnh
    if (!triggerSent && (now - stateStartTime >= CAMERA_SETTLE_MS)) {
      triggerSent = true;
      if (mqttClient.connected()) {
        mqttClient.publish(TOPIC_TRIGGER, "DETECT");
        Serial.println("[MQTT TX] Da gui lenh DETECT cho Camera Python.");
      } else {
        Serial.println("[CANH BAO] Chua co MQTT! Ban co the go "
                       "giay/lon/nhua/khac tren Serial de test.");
      }
    }

    // Chống treo băng tải: quá 6 giây không nhận được kết quả từ Camera -> mặc
    // định "khac"
    if (now - stateStartTime >= CAMERA_TIMEOUT_MS) {
      Serial.println("[TIMEOUT] Camera khong phan hoi sau 6s -> Mac dinh cho "
                     "vao Ro 4 (khac).");
      applyCameraResult("khac", now);
    }
    break;

  case SYS_SERVO_SETTLE:
    // Đợi 0.3s sau khi quay Servo rồi bật lại băng tải đẩy vật đi
    if (now - stateStartTime >= SERVO_SETTLE_MS) {
      sysState = SYS_RUNNING;
      Serial.println("[HE THONG] Bang tai chay tiep de dua vat vao ro.");
      updateConveyorState();
    }
    break;
  }
}

// ==================== LOGIC 4 RỔ & TRẢ SERVO VỀ 0 ĐỘ ====================
void processBins(unsigned long now) {
  bool dataChanged = false;
  bool alertChanged = false;

  for (int b = 0; b < 4; b++) {
    bool rawBin = (digitalRead(BIN_PINS[b]) == SENSOR_ACTIVE);

    if (rawBin) {
      binInactiveSince[b] = 0;
      if (binActiveSince[b] == 0)
        binActiveSince[b] = now;
    } else {
      binActiveSince[b] = 0;
      if (binInactiveSince[b] == 0)
        binInactiveSince[b] = now;
    }

    bool binConfirmedActive =
        (BIN_DETECT_MS == 0UL)
            ? rawBin
            : ((binActiveSince[b] != 0) &&
               (now - binActiveSince[b] >= BIN_DETECT_MS));
    bool binConfirmedClear = (binInactiveSince[b] != 0) &&
                             (now - binInactiveSince[b] >= BIN_RELEASE_MS);

    if (binConfirmedActive) {
      // Đếm số lượng rác rơi vào cả 4 rổ (bao gồm Rổ 4 nhận vật khác)
      if (!binBlocked[b]) {
        binBlocked[b] = true;
        binBlockStart[b] = now;
        binCount[b]++;
        dataChanged = true;
        if (!binFull[b] && binCount[b] == BIN_NEAR_FULL_COUNT[b])
          alertChanged = true;
        enqueueBackendDrop(b);
        Serial.printf("[RO %d] Tong so rac: %lu\n", b + 1, binCount[b]);

        // Rổ 1 (Giấy), Rổ 2 (Lon), Rổ 3 (Nhựa): Chỉ trả Servo về 0 độ khi
        // băng tải đã chạy lại và có vật MỚI rơi vào rổ (tránh đóng ngay nếu
        // cảm biến đang bị kẹt mức LOW, đặc biệt trên GPIO 2).
        if (!servoManualMode && b < 3 && servoWaitingBin[b] && sysState == SYS_RUNNING &&
            conveyorRunning &&
            (now - conveyorResumedAt >= BIN_GUARD_DELAY_MS)) {
          setServoAngle(b, servoHomeAngle);
          servoWaitingBin[b] = false;
          Serial.printf(
              "[RO %d] Vat da roi vao ro -> Servo %d quay ve %d do.\n", b + 1,
              b + 1, servoHomeAngle);
        }
      }

      // Bị che liên tục quá 10 giây -> Cảnh báo đầy rác
      if (!binFull[b] && (now - binBlockStart[b] >= FULL_BIN_TIME_MS)) {
        binFull[b] = true;
        alertChanged = true;
        Serial.printf(">>> [CANH BAO] RO %d DAY RAC (qua 10 giay)! <<<\n",
                      b + 1);
      }
    } else if (binConfirmedClear) {
      if (binBlocked[b]) {
        binBlocked[b] = false;
        if (binFull[b]) {
          binFull[b] = false;
          alertChanged = true;
          Serial.printf("[RO %d] Da don rac -> Tat canh bao day.\n", b + 1);
        }
      }
    }
  }

  if (dataChanged)
    publishData();
  if (alertChanged)
    publishAlert();
}

// ==================== TEST NHANH BẰNG SERIAL MONITOR (KHÔNG CẦN PYTHON)
// ====================
void handleSerialTest(unsigned long now) {
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd.length() > 0 && sysState == SYS_WAIT_CAMERA) {
      Serial.printf("[SERIAL TEST] Gia lap ket qua Camera: %s\n", cmd.c_str());
      applyCameraResult(cmd, now);
    }
  }
}

// ==================== SETUP & LOOP ====================
void setup() {
  Serial.begin(115200);
  Serial.setTimeout(10); // Tranh block loop toi 1s neu Serial chi nhan duoc mot phan dong.
  delay(200);
  Serial.println("\n=== HE THONG PHAN LOAI RAC BANG CAMERA + MQTT ===");
  Serial.printf("[RESET] Ly do khoi dong: %d (1=PowerOn, 9=Brownout)\n",
                (int)esp_reset_reason());

  Preferences preferences;
  preferences.begin("ecosort", true);
  servoHomeAngle = preferences.getUChar("servoHome", 0);
  servoOpenAngle = preferences.getUChar("servoOpen", 55);
  preferences.end();
  if (servoHomeAngle > 90)
    servoHomeAngle = 0;
  if (servoOpenAngle > 90)
    servoOpenAngle = 55;
  Serial.printf("[SERVO] Goc dong mac dinh: %d do.\n", servoHomeAngle);
  Serial.printf("[SERVO] Goc mo mac dinh: %d do.\n", servoOpenAngle);

  // 1. Giữ Relay TẮT lúc mới cấp nguồn để tránh sụt áp khi Servo & Wi-Fi khởi động
  digitalWrite(PIN_RELAY_1, RELAY_OFF);
  digitalWrite(PIN_RELAY_2, RELAY_OFF);
  pinMode(PIN_RELAY_1, OUTPUT);
  pinMode(PIN_RELAY_2, OUTPUT);
  conveyorRunning = false;

  // 2. Cấu hình Tiệm cận 1 & 4 cảm biến rổ
  pinMode(PIN_PROX_1, INPUT_PULLUP);
  for (int b = 0; b < 4; b++)
    pinMode(BIN_PINS[b], INPUT_PULLUP);

  // 3. Cấu hình từng Servo về góc chờ (cách nhau 80ms để không kéo dòng cùng lúc)
  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  ESP32PWM::allocateTimer(2);
  ESP32PWM::allocateTimer(3);
  for (int i = 0; i < 3; i++) {
    servos[i].setPeriodHertz(50);
    servos[i].attach(SERVO_PINS[i], 500, 2400);
    setServoAngle(i, servoHomeAngle);
    delay(80);
  }

  // 4. Cấu hình MQTT, Backend HTTP task & Wi-Fi
  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(1024);
  mqttClient.setSocketTimeout(2);
  if (BACKEND_ENABLED) {
    backendQueue = xQueueCreate(16, sizeof(int));
    if (backendQueue != nullptr) {
      xTaskCreatePinnedToCore(backendHttpTask, "BackendHTTP", 6144, nullptr, 1,
                              nullptr, 0);
    }
  }
  initWiFi();
  delay(150);

  // 5. Bật Relay chạy băng tải sau khi Servo và Wi-Fi đã qua đỉnh dòng khởi động
  setRelays(true);
  conveyorResumedAt = millis();

  Serial.println("He thong san sang. Bang tai dang chay.");
}

void loop() {
  unsigned long now = millis();
  if (now == 0)
    now = 1;

  processCameraStation(now);
  processBins(now);
  handleSerialTest(now);
  maintainMQTT(now);
  // Publish input transitions immediately (throttled to 60ms) instead of waiting for the 2s refresh.
  publishSensorChanges(now);

  // Refresh retained telemetry so the HMI can show sensor/conveyor state
  // even when no new item has been sorted recently.
  static unsigned long lastTelemetryPublish = 0;
  if (mqttClient.connected() && now - lastTelemetryPublish >= 2000UL) {
    lastTelemetryPublish = now;
    publishData();
  }

  // Nhường CPU 2ms mỗi vòng để giảm tiêu thụ điện & nhiệt trên ESP32 (vẫn đọc cảm biến ở 500Hz).
  delay(2);
}
