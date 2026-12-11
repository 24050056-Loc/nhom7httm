# HMI và giao thức MQTT

Trang HMI ở `/` kết nối broker qua MQTT over WebSocket. ESP32 kết nối cùng broker bằng MQTT TCP. HMI theo dõi `<topic-gốc>/#`; mặc định topic gốc là `nhom7httm/esp32-01`. Có thể đổi URL broker và topic trong nút ⚙ trên màn hình.

## Topic và payload

### ESP32 → HMI: `<topic-gốc>/status`

Gửi trạng thái định kỳ, nên giữ bản tin cuối (retained) để HMI vừa mở vẫn thấy trạng thái mới nhất:

```json
{
  "device": "esp32-01",
  "online": true,
  "mode": "auto",
  "conveyor": false,
  "sensors": {"1": 0, "2": 0, "3": 1, "4": 0, "5": 0, "6": 0, "7": 0, "8": 0, "9": 0},
  "opto": 0,
  "bins": {
    "plastic": {"count": 4, "capacity": 50, "status": "normal"},
    "can": {"count": 2, "capacity": 50, "status": "normal"},
    "paper": {"count": 3, "capacity": 50, "status": "normal"},
    "mixed": {"count": 1, "capacity": 50, "status": "normal"}
  },
  "lastWaste": {"type": "plastic", "confidence": 0.94, "timestamp": "2026-12-02T10:00:00+07:00"}
}
```

Các giá trị `mode` được hỗ trợ: `auto`/`tu_dong` và `manual`/`chay_tay`. Trạng thái ngăn: `normal`, `warning`/`sap_day`, `full`/`day`, `error`/`loi`. HMI cũng nhận riêng `<topic-gốc>/sensors`, `/bins`, `/event`, `/ack`. Khóa ngăn dùng `plastic`, `can`, `paper`, `mixed` (hoặc `nhua`, `lon`, `giay`, `hon_hop`).

### HMI → ESP32: `<topic-gốc>/command`

Các lệnh có QoS 1, không retained, và kèm `request_id`:

```json
{"command":"set_mode","mode":"manual","request_id":"..."}
{"command":"set_mode","mode":"auto","request_id":"..."}
{"command":"move_servo","servo":1,"target":"sort","request_id":"..."}
```

ESP32 nên phản hồi ở `<topic-gốc>/ack`, ví dụ `{"request_id":"...","ok":true,"message":"Đã chuyển chế độ"}`, rồi gửi trạng thái mới ở `/status`. Nút thử servo chỉ mở khi HMI đã nhận trạng thái `manual`. Nút băng chuyền đang khóa vì GPIO relay được khai báo là GPIO34.

## Chọn camera và nhận diện liên tục

Camera Python và ESP32 dùng chung broker HiveMQ (`broker.hivemq.com:1883` cho ESP32/Python, WebSocket `ws://broker.hivemq.com:8000/mqtt` cho HMI) và topic gốc `nhom7httm/esp32-01`.

| Topic | Hướng | Nội dung |
| --- | --- | --- |
| `/command` | HMI → ESP32/Python | `CAMERA:0` hoặc `CAMERA:1` |
| `/trigger` | ESP32 → Python | Không còn cần cho nhận diện camera liên tục; Python bỏ qua topic này |
| `/result` | Python → ESP32/HMI | `giay`, `lon`, `nhua` hoặc `khac` |
| `/camera` | Python → HMI | JSON trạng thái camera đang mở và chế độ nhận diện |
| `/status`, `/bins` | ESP32 → HMI | Trạng thái tiệm cận/camera và số lượng trong ngăn |

Khởi chạy `python webcam_detect.py --device 0 --conf 0.5` (cài thêm `paho-mqtt`). Box ROI mặc định được vẽ sẵn; có thể kéo box để di chuyển, sau đó bấm nút **LUU BOX** trong cửa sổ camera để lưu vào `phan-loai-rac\roi_config.json`. Cấu hình đã lưu sẽ được nạp lại lần chạy sau và tự co giãn theo kích thước frame. Model chỉ phân loại phần bên trong box và chỉ giữ detection có confidence cao nhất. Detection thấp hơn ngưỡng sẽ gửi `khac`; frame không có vật thể sẽ không gửi kết quả. MQTT gửi kết quả tối đa 2 lần/giây. Chương trình phát video MJPEG tại `http://127.0.0.1:8766/stream` để HMI hiển thị ROI và kết quả; chọn camera trên HMI vẫn chuyển được camera đang mở. Python không cần cảm biến tiệm cận để chạy model. Riêng `firmware/ck.ino` hiện vẫn cần tiệm cận để dừng băng tải và bắt đầu chu trình điều khiển servo; việc camera nhận diện liên tục không tự thay đổi logic cơ cấu này.

Mặc định luồng video chỉ nghe trên máy chạy webcam. Nếu HMI mở từ máy khác, dùng `--stream-host 0.0.0.0` và truy cập HMI qua IP máy chạy webcam. Luồng MJPEG không có xác thực; chỉ mở trên mạng LAN tin cậy, không chuyển tiếp cổng này ra Internet.

## Sơ đồ chân đã nhập

| Tín hiệu | GPIO ESP32 |
| --- | ---: |
| Cảm biến 1–9 | 25, 16, 27, 14, 12, 23, 22, 21, 13 |
| Opto | 15 |
| Relay | 34 |
| Servo 1–3 | 19, 18, 17 |

**Cần sửa relay trước khi chạy băng chuyền.** Trên ESP32 thường (ESP32/WROOM), GPIO34–39 chỉ là ngõ vào và không có pull-up/pull-down nội. Vì vậy GPIO34 không thể điều khiển relay. Chọn một GPIO xuất phù hợp còn trống trên đúng board, đổi dây và cấu hình firmware cùng lúc. Xem [tài liệu GPIO của Espressif](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-reference/peripherals/gpio.html).

GPIO12 và GPIO15 là các chân cần kiểm tra trạng thái khi khởi động; mạch cảm biến/opto không được ép mức làm ESP32 khởi động sai. Trên một số board ESP32-WROVER, GPIO16/17 có thể dùng cho PSRAM; hãy kiểm tra đúng phiên bản module. Cảm biến phải xuất mức logic an toàn 3.3 V. Servo nên có nguồn phù hợp riêng và nối chung GND với ESP32.

## Chạy thử

1. Chạy backend FastAPI như hướng dẫn trong README; mở trang HMI tại `/`.
2. Trong ⚙, nhập địa chỉ WebSocket broker. Broker demo công khai có thể dùng `ws://broker.hivemq.com:8000/mqtt`; không gửi dữ liệu riêng tư lên broker này. Nếu trang HMI chạy HTTPS, hãy dùng broker riêng có WSS.
3. Cấu hình ESP32 vào cùng broker bằng MQTT TCP và cùng topic gốc. Gửi `/status` định kỳ; khi nhận được, trạng thái thiết bị và cảm biến sẽ hiện trên HMI.
4. Chuyển ESP32 sang `manual` bằng nút trên HMI để bật các nút thử servo. Cần firmware ESP32 lắng nghe `/command` theo payload ở trên.

Sketch mẫu ở `firmware/esp32_mqtt_hmi.ino`. Trong Arduino IDE, cài thư viện **PubSubClient**, **ArduinoJson 6.x**, **ESP32Servo**; điền Wi-Fi và broker trước khi nạp. Mẫu đọc cảm biến mức thấp (`INPUT_ACTIVE_LOW = true`), publish `/status` mỗi 2 giây và chỉ cho thử servo ở chế độ tay. Góc servo 0/90 độ là giá trị mẫu; cần chỉnh theo cơ cấu thật. Sketch không bật relay GPIO34.

HMI nạp MQTT.js từ CDN, vì vậy trình duyệt cần truy cập Internet để tải thư viện. MQTT qua trình duyệt không thay thế firmware: ESP32 phải thực hiện publish/subscribe theo giao thức này. HiveMQ công bố WebSocket công khai tại `ws://broker.hivemq.com:8000/mqtt`; broker demo này không có phân quyền riêng cho nhóm, vì vậy chỉ dùng dữ liệu thử ([tài liệu HiveMQ](https://docs.hivemq.com/hivemq/latest/user-guide/listeners.html)).
