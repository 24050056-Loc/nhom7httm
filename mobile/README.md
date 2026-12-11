# EcoSort Mobile (Expo Go)

App React Native cho đồ án phân loại rác: tổng quan 4 rổ, cảnh báo, điểm thu gom và hướng dẫn phân loại. Dùng MQTT qua WebSocket, chung broker/topic với sketch ESP32 `firmware/ck.ino` (`phanloairac`).

## Chạy bằng Expo Go

Cần Node.js 22.13 trở lên và điện thoại đã cài Expo Go hỗ trợ SDK 58.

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

Mở biểu tượng bánh răng trong app, nhập WebSocket URL, topic gốc và thông tin tài khoản nếu broker yêu cầu. App lắng nghe `<topic-gốc>/#`, nhận `/data`, `/alert`, `/result`, `/trigger`; giao thức được mô tả ở `../docs/HMI_MQTT.md`.

Broker mặc định là EMQX public demo qua `wss://broker.emqx.io:8084/mqtt`, topic gốc `phanloairac`. Đây là broker dùng chung công khai, chỉ dùng để xem thử, không gửi mật khẩu hoặc thông tin riêng tư. Dữ liệu ban đầu trong giao diện có nhãn **DỮ LIỆU MẪU**; vị trí thu gom cũng là thông tin minh họa, chưa lấy GPS/bản đồ hay MySQL.

Mobile dùng WebSocket tiêu chuẩn của React Native nên không cần cài thư viện native MQTT. Máy tính chạy webcam liên tục để phát hình, nhưng chỉ nhận diện sau khi nhận `/trigger` từ ESP32; kết quả được publish lên `/result` cùng broker/topic. ESP32 dùng cảm biến tiệm cận để khởi động chu trình cơ cấu và sketch `../firmware/ck.ino`.
