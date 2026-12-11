# MQTT cho ESP32, HMI web và mobile

Firmware hiện tại ở `firmware/ck.ino`. ESP32 dùng MQTT TCP, HMI web và Expo Go dùng MQTT over secure WebSocket. Cả ba phải vào **cùng broker** và các topic gốc trong firmware: `phanloairac`.

## Broker mẫu

Firmware đang đặt `broker.emqx.io:1883`. HMI/mobile dùng `wss://broker.emqx.io:8084/mqtt`. Đây là broker công khai; chỉ dùng dữ liệu thử và không đặt mật khẩu Wi-Fi/MQTT thật lên topic công khai. Broker riêng thì đổi host/port tương ứng ở cả firmware và màn hình.

## Topic firmware

| Topic | Hướng | Nội dung |
| --- | --- | --- |
| `phanloairac/trigger` | ESP32 → máy tính | Firmware vẫn gửi `DETECT`; camera liên tục hiện tại không cần lệnh này và bỏ qua |
| `phanloairac/result` | Máy tính → ESP32, HMI, mobile | Chuỗi `giay`, `lon`, `nhua` hoặc `khac` |
| `phanloairac/data` | ESP32 → HMI/mobile | JSON bộ đếm, băng chuyền, trạng thái xử lý và 5 đầu vào GPIO |
| `phanloairac/alert` | ESP32 → HMI/mobile | JSON cờ đầy của từng rổ |
| `phanloairac/cmd` | HMI/mobile → ESP32 | Chuỗi `START`, `STOP` hoặc `RESET` |

`/data` có dạng:

```json
{
  "device": "esp32-rac-camera",
  "ro1_giay": 4,
  "ro2_lon": 2,
  "ro3_nhua": 3,
  "ro4_khac": 1,
  "conveyor": "ON",
  "system_state": "RUNNING",
  "last_item": "nhua",
  "prox_1": 0,
  "ro1_sensor": 0,
  "ro2_sensor": 0,
  "ro3_sensor": 0,
  "ro4_sensor": 0
}
```

`/alert` báo đầy bằng `{"ro1_full":false,"ro2_full":false,"ro3_full":false,"ro4_full":false}`. HMI quy đổi bốn bộ đếm lần lượt thành Giấy, Lon, Nhựa, Hỗn hợp; cảnh báo đầy dựa trên các cờ này. Cảm biến mức thấp được firmware đánh dấu `1` khi đang bị kích hoạt.

## Chân theo `ck.ino`

| Tín hiệu | GPIO |
| --- | ---: |
| Tiệm cận tại camera | 13 |
| Cảm biến rổ giấy/lon/nhựa/khác | 32 / 2 / 33 / 23 |
| Servo 1/2/3 | 22 / 21 / 4 |
| Relay cầu H 1/2 | 25 / 26 |

Sketch nhận lệnh MQTT `START`, `STOP`, `RESET` trên `/cmd`, đồng thời gửi `DETECT` trên `/trigger`. Python không cần chờ lệnh này để nhận diện; nó liên tục publish lớp có confidence cao nhất lên `/result`. Sketch vẫn cần cảm biến tiệm cận để đưa cơ cấu ESP32 vào trạng thái chờ kết quả và bắt đầu chu trình servo. Kết quả `khac` cho rác hỗn hợp đi thẳng vào rổ 4.

## Chạy và kết nối

1. Cài **PubSubClient** và **ESP32Servo** trong Arduino IDE; điền SSID/mật khẩu Wi-Fi trong `firmware/ck.ino`, rồi nạp lên board.
2. Mở HMI tại `/`, bấm ⚙ và dùng broker `wss://broker.emqx.io:8084/mqtt`, topic gốc `phanloairac`.
3. Chạy app trong `mobile/`, mở cấu hình MQTT và dùng cùng broker/topic.
4. Trên máy tính chạy nhận diện, cài `paho-mqtt` rồi chạy `python webcam_detect.py --device 0 --conf 0.5` từ thư mục `phan-loai-rac/`. Chương trình nhận diện liên tục trong ROI, giữ detection confidence cao nhất, rồi publish kết quả lên `/result` tối đa 2 lần/giây. Kéo box ROI trong cửa sổ webcam để di chuyển, bấm **LUU BOX** để lưu cấu hình vào `phan-loai-rac/roi_config.json`. Có thể dùng `--camera 1`, `--mqtt-broker`, `--mqtt-port`, `--mqtt-root` để đổi thiết lập.

Webcam phát khung hình đã vẽ ROI tại `http://127.0.0.1:8766/stream`; HMI hiển thị luồng này. Nếu mở HMI từ thiết bị khác, chạy webcam với `--stream-host 0.0.0.0` và chỉ mở cổng stream trong mạng tin cậy.

HMI và app cập nhật số lượng từ `/data`, trạng thái đầy từ `/alert`, kết quả phân loại từ `/result`. Relay điều khiển băng chuyền theo firmware qua lệnh `/cmd`; thử trên mô hình an toàn và xác nhận vùng chuyển động thông thoáng trước khi gửi `START`.

Địa chỉ secure WebSocket mẫu theo thông số broker công khai EMQX: [tài liệu broker EMQX](https://www.emqx.com/en/mqtt/public-mqtt5-broker).
