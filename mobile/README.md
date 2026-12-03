# EcoSort Mobile (Expo Go)

App React Native cho đồ án phân loại rác: tổng quan 4 ngăn, cảnh báo thùng, điểm thu gom và hướng dẫn phân loại. Dùng MQTT qua WebSocket và chung broker/topic với HMI web (`nhom7httm/esp32-01`).

## Chạy bằng Expo Go

Cần Node.js 22.13 trở lên và điện thoại đã cài Expo Go phiên bản mới nhất. Dự án dùng Expo SDK 58.

```powershell
cd mobile
npm.cmd install
npx.cmd expo start
```

Giữ terminal đang chạy, mở Expo Go trên điện thoại rồi quét QR hiện trong terminal/trình duyệt. Máy tính và điện thoại nên ở cùng mạng Wi-Fi. Nếu Metro không tìm thấy điện thoại, thử:

```powershell
npx.cmd expo start --tunnel
```

## MQTT

Mở biểu tượng bánh răng trong app, nhập WebSocket URL, topic gốc và thông tin tài khoản nếu broker yêu cầu. App lắng nghe `<topic-gốc>/#`, nhận `/status`, `/bins`, `/event` và gửi lệnh ở `/command`. Payload dùng cùng định dạng với HMI; xem `../docs/HMI_MQTT.md`.

Broker mặc định là HiveMQ public demo qua `ws://broker.hivemq.com:8000/mqtt`. Đây là broker dùng chung công khai, chỉ dùng để xem thử, không gửi mật khẩu hoặc thông tin riêng tư. Dữ liệu ban đầu trong giao diện có nhãn **DỮ LIỆU MẪU**; vị trí thu gom cũng là thông tin minh họa, chưa lấy GPS/bản đồ hay MySQL.

Mobile dùng WebSocket tiêu chuẩn của React Native để kết nối MQTT nên không cần cài thêm thư viện native. ESP32 vẫn cần firmware publish/subscribe tương thích; sketch mẫu ở `../firmware/esp32_mqtt_hmi.ino`.
