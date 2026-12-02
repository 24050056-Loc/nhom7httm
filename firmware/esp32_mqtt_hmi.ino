// EcoSort Group 7: MQTT bridge sample for a classic ESP32.
// Libraries: PubSubClient, ArduinoJson, ESP32Servo.
// Configure Wi-Fi and broker values before flashing. See docs/HMI_MQTT.md.

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <ESP32Servo.h>

// Replace these values locally. Do not publish real credentials to a public repo.
const char *WIFI_SSID = "YOUR_WIFI_NAME";
const char *WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char *MQTT_HOST = "broker.hivemq.com";
const uint16_t MQTT_PORT = 1883; // TCP MQTT for ESP32; browser HMI uses WebSocket on the same broker.
const char *MQTT_USERNAME = "";
const char *MQTT_PASSWORD = "";
const char *DEVICE_ID = "esp32-01";
const char *TOPIC_ROOT = "nhom7httm/esp32-01";

// GPIO34 is input-only on a classic ESP32. Relay output is intentionally disabled.
const int RELAY_GPIO = 34;
const int OPTO_GPIO = 15;
const int SENSOR_PINS[] = {25, 16, 27, 14, 12, 23, 22, 21, 13};
const int SERVO_PINS[] = {19, 18, 17};
const int SENSOR_COUNT = sizeof(SENSOR_PINS) / sizeof(SENSOR_PINS[0]);
const int SERVO_COUNT = sizeof(SERVO_PINS) / sizeof(SERVO_PINS[0]);

// Change this if the sensor/opto output is active HIGH instead of active LOW.
const bool INPUT_ACTIVE_LOW = true;
// Adjust the test/home angles to fit the mechanical gates before use.
const int SERVO_HOME_ANGLE = 0;
const int SERVO_TEST_ANGLE = 90;
const unsigned long STATUS_INTERVAL_MS = 2000;

WiFiClient network;
PubSubClient mqtt(network);
Servo servos[SERVO_COUNT];
bool manualMode = false;
unsigned long lastStatusMs = 0;
String topic(const char *suffix) { return String(TOPIC_ROOT) + "/" + suffix; }

bool activeLevel(int pin) {
  const int value = digitalRead(pin);
  return INPUT_ACTIVE_LOW ? value == LOW : value == HIGH;
}

void publishAck(const char *requestId, bool ok, const char *message) {
  StaticJsonDocument<256> doc;
  doc["request_id"] = requestId;
  doc["ok"] = ok;
  doc["message"] = message;
  char payload[256];
  const size_t length = serializeJson(doc, payload, sizeof(payload));
  mqtt.publish(topic("ack").c_str(), reinterpret_cast<const uint8_t *>(payload), length, false);
}

void handleCommand(char *topicName, byte *bytes, unsigned int length) {
  (void)topicName;
  StaticJsonDocument<384> command;
  if (deserializeJson(command, reinterpret_cast<char *>(bytes), length)) {
    publishAck("", false, "JSON command khong hop le");
    return;
  }

  const char *name = command["command"] | "";
  const char *requestId = command["request_id"] | "";

  if (strcmp(name, "set_mode") == 0) {
    const char *mode = command["mode"] | "";
    if (strcmp(mode, "manual") == 0) {
      manualMode = true;
      publishAck(requestId, true, "Da chuyen sang chay tay");
    } else if (strcmp(mode, "auto") == 0) {
      manualMode = false;
      publishAck(requestId, true, "Da chuyen sang tu dong");
    } else {
      publishAck(requestId, false, "Mode khong hop le");
    }
    return;
  }

  if (strcmp(name, "move_servo") == 0) {
    const int servoNumber = command["servo"] | 0;
    if (!manualMode) {
      publishAck(requestId, false, "Hay chuyen sang manual truoc");
      return;
    }
    if (servoNumber < 1 || servoNumber > SERVO_COUNT) {
      publishAck(requestId, false, "Servo phai trong khoang 1..3");
      return;
    }
    Servo &servo = servos[servoNumber - 1];
    servo.write(SERVO_TEST_ANGLE);
    delay(400);
    servo.write(SERVO_HOME_ANGLE);
    publishAck(requestId, true, "Da thu servo");
    return;
  }

  if (strcmp(name, "set_conveyor") == 0) {
    // GPIO34 cannot drive the relay on a classic ESP32. Remap the relay and
    // add a verified driver control before enabling conveyor commands.
    publishAck(requestId, false, "Relay GPIO34 chi la input; bang chuyen dang khoa");
    return;
  }

  publishAck(requestId, false, "Lenh khong duoc ho tro");
}

void publishStatus() {
  StaticJsonDocument<1024> doc;
  doc["device"] = DEVICE_ID;
  doc["online"] = true;
  doc["mode"] = manualMode ? "manual" : "auto";
  doc["conveyor"] = false;
  doc["opto"] = activeLevel(OPTO_GPIO) ? 1 : 0;
  JsonObject sensors = doc.createNestedObject("sensors");
  for (int i = 0; i < SENSOR_COUNT; ++i) {
    sensors[String(i + 1)] = activeLevel(SENSOR_PINS[i]) ? 1 : 0;
  }
  doc["relay_gpio"] = RELAY_GPIO;

  char payload[1024];
  const size_t length = serializeJson(doc, payload, sizeof(payload));
  mqtt.publish(topic("status").c_str(), reinterpret_cast<const uint8_t *>(payload), length, true);
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) delay(300);
}

void connectMqtt() {
  const String clientId = String(DEVICE_ID) + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  StaticJsonDocument<96> offline;
  offline["device"] = DEVICE_ID;
  offline["online"] = false;
  char willPayload[96];
  serializeJson(offline, willPayload, sizeof(willPayload));

  bool connected;
  if (strlen(MQTT_USERNAME) > 0) {
    connected = mqtt.connect(clientId.c_str(), MQTT_USERNAME, MQTT_PASSWORD,
                             topic("status").c_str(), 1, true, willPayload);
  } else {
    connected = mqtt.connect(clientId.c_str(), topic("status").c_str(), 1, true, willPayload);
  }
  if (connected) {
    mqtt.subscribe(topic("command").c_str(), 1);
    publishStatus();
  }
}

void setup() {
  Serial.begin(115200);
  for (int pin : SENSOR_PINS) pinMode(pin, INPUT_PULLUP);
  pinMode(OPTO_GPIO, INPUT_PULLUP);
  // Do not configure RELAY_GPIO as OUTPUT: GPIO34 is input-only on classic ESP32.
  for (int i = 0; i < SERVO_COUNT; ++i) {
    servos[i].setPeriodHertz(50);
    servos[i].attach(SERVO_PINS[i], 500, 2400);
    servos[i].write(SERVO_HOME_ANGLE);
  }

  connectWifi();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(1024);
  mqtt.setCallback(handleCommand);
  connectMqtt();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) connectWifi();
  if (!mqtt.connected()) {
    static unsigned long retryAt = 0;
    if (millis() - retryAt > 3000) {
      retryAt = millis();
      connectMqtt();
    }
  } else {
    mqtt.loop();
    if (millis() - lastStatusMs >= STATUS_INTERVAL_MS) {
      lastStatusMs = millis();
      publishStatus();
    }
  }
}
