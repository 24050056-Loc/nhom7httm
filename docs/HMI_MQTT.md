# Hướng dẫn sử dụng ứng dụng điều khiển qua MQTT

Tài liệu này hướng dẫn chạy HMI, webcam nhận diện và ESP32 theo firmware `firmware/ck.ino`. HMI điều khiển băng tải qua MQTT; ESP32 xử lý cảm biến, servo và bộ đếm rác.

## 1. Luồng hoạt động

1. ESP32 kết nối Wi-Fi và MQTT, sau đó chạy băng tải.
2. Tiệm cận GPIO 13 phát hiện vật. ESP32 dừng băng tải, đợi 300 ms rồi gửi `DETECT` lên `/trigger`.
3. Webcam giữ luồng xem trực tiếp nhưng chỉ chạy model sau khi nhận `DETECT` trên `/trigger` từ ESP32. Trong tối đa 5 giây, detection confidence cao nhất từ 25% đến 75% (bao gồm hai ngưỡng) được gửi một lần dưới dạng `khac`; trên 75% dùng nhãn model đã train; dưới 25% bị bỏ qua và tiếp tục tìm vật.
4. Khi ESP32 đang chờ kết quả, nó nhận `/result`: `giay`, `lon`, `nhua` sẽ mở servo tương ứng; `khac` đi thẳng vào rổ 4. Nếu không nhận được kết quả trong 6 giây, ESP32 tự chọn `khac`.
5. Cảm biến rổ đếm vật rơi vào. Rổ bị cảm biến che liên tục 10 giây sẽ phát cảnh báo đầy.
6. HMI nhận trạng thái ESP32 và có thể gửi `START` hoặc `STOP` lên `/cmd`.

> **Lưu ý an toàn:** Firmware hiện bật băng tải khi ESP32 khởi động. Giữ cơ cấu và khu vực băng tải thông thoáng, dùng nguồn/cầu dao có thể ngắt nhanh, và kiểm tra chiều quay trước khi thử. Broker EMQX mẫu là broker công khai; không dùng broker công khai để điều khiển cơ cấu thật.

## 2. Broker và topic

Mặc định firmware dùng MQTT TCP `broker.emqx.io:1883`; HMI web dùng MQTT over WebSocket `wss://broker.emqx.io:8084/mqtt`. Topic gốc mặc định là `phanloairac`. ESP32, webcam và HMI phải dùng cùng broker và topic gốc.

| Topic | Hướng | Payload / ý nghĩa |
| --- | --- | --- |
| `phanloairac/cmd` | HMI hoặc MQTT client → ESP32 | `START`, `STOP`, `RESET`, `SERVO:MODE:AUTO`, `SERVO:MODE:MANUAL`, `SERVO:n:OPEN/CLOSE`, `SERVO:HOME:góc`, `SERVO:OPEN:góc` (0–90° cho cả 3 servo), `SERVO:GET` (đọc cấu hình góc) |
| `phanloairac/ack` | ESP32 → HMI | JSON xác nhận lệnh; góc HOME được lưu trong NVS và giữ sau khi khởi động lại |
| `phanloairac/trigger` | ESP32 → webcam, HMI | `DETECT` sau khi tiệm cận phát hiện vật |
| `phanloairac/result` | Webcam → ESP32, HMI, mobile | Nhãn dạng chuỗi: `giay`, `lon`, `nhua`, `khac` |
| `phanloairac/data` | ESP32 → HMI, mobile | JSON bộ đếm, trạng thái băng tải, trạng thái hệ thống và cảm biến |
| `phanloairac/alert` | ESP32 → HMI, mobile | JSON trạng thái đầy của bốn rổ |
| `phanloairac/command` | HMI → webcam | `CAMERA:0` hoặc `CAMERA:1` để chọn camera |
| `phanloairac/camera` | Webcam → HMI | JSON trạng thái camera, camera ID và thời điểm cập nhật |

Webcam subscribe `/trigger`. Khi nhận `DETECT`, chương trình bắt đầu nhận diện các frame tiếp theo và publish đúng một kết quả phù hợp lên `/result`. Nếu hết 5 giây vẫn không có detection confidence từ 25% trở lên, Python ngừng tìm và ESP32 tự chuyển vật vào rổ 4 khi hết timeout 6 giây. Luồng video/ROI vẫn được phát liên tục trên cửa sổ webcam và HMI.

Ví dụ payload `/data`:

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

`/data` và `/alert` được publish dạng retained, nên HMI có thể hiện trạng thái gần nhất khi vừa kết nối. Cảm biến đang bị kích hoạt được báo là `1`; `0` là không bị kích hoạt.

## 3. Cấu hình và khởi động

### ESP32

1. Mở `firmware/ck.ino` trong Arduino IDE.
2. Điền SSID và mật khẩu Wi-Fi tại phần cấu hình Wi-Fi. ESP32 cần mạng 2.4 GHz. Không đăng tải thông tin Wi-Fi riêng tư lên repository.
3. Kiểm tra broker, port và topic ở phần cấu hình MQTT. Nếu đổi broker/topic, cập nhật webcam và HMI/mobile tương ứng.
4. Cài thư viện Arduino `PubSubClient` và `ESP32Servo`, chọn board ESP32 và đúng cổng COM, rồi nạp firmware.
5. Mở Serial Monitor ở `115200 baud`. Chờ thông báo Wi-Fi và MQTT kết nối thành công.

Nếu không sử dụng backend FastAPI/MySQL, đổi `BACKEND_ENABLED` thành `false`. Nếu có sử dụng, cấu hình `BACKEND_API_URL` thành địa chỉ LAN của máy chạy backend (không dùng `localhost` từ ESP32), kiểm tra `BACKEND_DIEM_ID`, rồi khởi động backend trước khi thử.

**Thứ tự chạy thử:** khởi động backend/HMI và kết nối MQTT; chạy webcam, chờ log `MQTT da ket noi; cho trigger`; sau đó mới bật/cho phép băng tải nhận vật. Firmware không giữ lại bản tin `/trigger` và băng tải chạy ngay khi ESP32 khởi động, nên nếu camera chưa subscribe mà vật đã tới tiệm cận thì lần trigger đó sẽ bị bỏ lỡ.

### Webcam nhận diện

Trong PowerShell:

```powershell
cd phan-loai-rac
python -m pip install ultralytics opencv-python paho-mqtt
python webcam_detect.py --device 0 --conf 0.75
```

Nếu cần chọn model:

```powershell
python webcam_detect.py --weights runs\detect\train-all-classes\weights\best.pt --device 0 --conf 0.75
```

Webcam phát hình/ROI liên tục nhưng chỉ chạy model sau khi nhận `DETECT` từ ESP32. Sau trigger, chương trình tìm detection tối đa 5 giây và chỉ publish một kết quả; ESP32 timeout sau 6 giây nếu không có kết quả. Confidence từ 0.25 đến 0.75 được gán `khac`; confidence trên 0.75 dùng nhãn model; dưới 0.25 bị bỏ qua trong lần tìm hiện tại. `--conf` đặt ngưỡng trên để chấp nhận nhãn từ model (mặc định 0.75). Luồng MJPEG gửi tới HMI được giới hạn tối đa 30 FPS; FPS thực tế còn phụ thuộc tốc độ camera và model inference. Kéo box ROI để di chuyển, bấm **LUU BOX** để lưu. Nhấn `q` để thoát. Mặc định webcam dùng `broker.emqx.io:1883`, topic gốc `phanloairac`.

### HMI web

HMI được phục vụ tại đường dẫn `/` của backend. Trong PowerShell:

```powershell
cd backend
python -m pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Sau đó mở `http://localhost:8000`. Nếu chỉ dùng HMI/MQTT, không cần MySQL; nếu dùng thêm API/backend lưu dữ liệu thì cấu hình MySQL theo README của repository.

1. Bấm biểu tượng ⚙ để mở cấu hình MQTT.
2. Nhập WebSocket URL `wss://broker.emqx.io:8084/mqtt`, topic gốc `phanloairac`, và giữ Client ID duy nhất. Để trống tài khoản/mật khẩu khi dùng broker demo.
3. Bấm **Lưu & kết nối**. Khi nhãn MQTT báo đã kết nối, HMI sẽ nhận dữ liệu và trạng thái từ ESP32.
4. Dùng **Chạy** hoặc **Dừng** (hoặc nút gạt băng tải) để publish `START`/`STOP` tới `phanloairac/cmd`.
5. Trong phần camera, bấm **Camera 0** hoặc **Camera 1**. HMI gửi `CAMERA:0`/`CAMERA:1` lên `phanloairac/command`; trạng thái bên dưới được cập nhật từ `phanloairac/camera`. Webcam phải đang chạy và đã kết nối cùng broker/topic.

Trạng thái chọn camera đi qua MQTT; hình trực tiếp là luồng HTTP/MJPEG riêng tại `http://127.0.0.1:8766/stream`. Khi HMI và webcam chạy cùng máy, HMI dùng `127.0.0.1` cho luồng này. Nếu xem HMI từ máy khác trong LAN, chạy webcam với `--stream-host 0.0.0.0`, đảm bảo firewall chỉ cho phép mạng tin cậy truy cập cổng `8766`, và HMI phải truy cập được địa chỉ máy chạy webcam.

## 4. Điều khiển và kiểm tra MQTT

| Lệnh gửi tới `/cmd` | Tác dụng |
| --- | --- |
| `START` | Cho phép băng tải chạy lại khi hệ thống ở trạng thái sẵn sàng |
| `STOP` | Dừng băng tải; không tắt ESP32, Wi-Fi, camera hay MQTT |
| `RESET` | Đặt lại bộ đếm và cờ đầy trong RAM của ESP32 |

Payload lệnh không phân biệt chữ hoa/chữ thường. `RESET` không xóa dữ liệu đã lưu trong backend/database và không thay đổi trạng thái vật lý của rác trong rổ. Nên dọn rổ trước khi reset; sau khi reset, trạng thái cảm biến vẫn được cập nhật bình thường.

Có thể kiểm tra bằng MQTT Explorer:

1. Kết nối TCP đến `broker.emqx.io`, port `1883`.
2. Subscribe `phanloairac/#` để xem toàn bộ bản tin.
3. Publish `START`, `STOP` hoặc `RESET` lên `phanloairac/cmd`.
4. Để thử kết quả phân loại, chờ ESP32 vào `WAIT_CAMERA`, rồi publish `giay`, `lon`, `nhua` hoặc `khac` lên `phanloairac/result`. Ngoài trạng thái chờ camera, firmware sẽ bỏ qua kết quả.

HMI chỉ gửi `START` và `STOP`; dùng MQTT Explorer hoặc công cụ MQTT khác để thử `RESET`.

## 5. Chân phần cứng theo firmware

| Tín hiệu | GPIO |
| --- | ---: |
| Tiệm cận camera | 13 |
| Cảm biến rổ giấy / lon / nhựa / khác | 32 / 2 / 33 / 23 |
| Servo giấy / lon / nhựa | 22 / 21 / 4 |
| Relay cầu H 1 / 2 | 25 / 26 |

## 6. Xử lý sự cố

- **HMI không kết nối MQTT:** kiểm tra URL phải là WebSocket (`wss://...:8084/mqtt`), topic gốc, Internet/firewall và trạng thái broker trên Serial Monitor.
- **ESP32 có Wi-Fi nhưng không có MQTT:** kiểm tra host/port `broker.emqx.io:1883`; ESP32 dùng TCP, không dùng URL WebSocket.
- **HMI kết nối nhưng không hiện bộ đếm:** subscribe `phanloairac/data` bằng MQTT Explorer. Xác nhận topic gốc khớp và ESP32 đã publish retained telemetry.
- **Băng tải chạy nhưng không phân loại:** kiểm tra tiệm cận đã gửi `/trigger`, webcam đang chạy và cùng broker/topic, vật nằm trong ROI và confidence ít nhất 25%. Python dừng tìm sau 5 giây; ESP32 chuyển vật vào rổ 4 nếu không nhận được kết quả trong 6 giây.
- **HMI báo Camera đã kết nối nhưng không hiện video:** MQTT trạng thái đã chạy, nhưng luồng HTTP riêng chưa tới được trình duyệt. Trên cùng máy, thử mở `http://127.0.0.1:8766/stream`; nếu xem từ thiết bị khác, dùng `--stream-host 0.0.0.0`, đúng địa chỉ máy chạy webcam và kiểm tra firewall.
- **HMI không kết nối được Camera 1:** bấm Camera 1 trong HMI và chờ trạng thái phản hồi; nếu hết thời gian chờ, kiểm tra webcam đang chạy, có camera thiết bị số 1, và đã kết nối cùng broker/topic. Trên máy tính, `--camera 1` cũng chọn camera thứ hai khi khởi động.
- **Backend không nhận bản ghi:** chỉ áp dụng khi `BACKEND_ENABLED` là `true`; kiểm tra FastAPI đang chạy, URL dùng IP LAN đúng, endpoint `/api/bo-rac` truy cập được và Serial Monitor không báo lỗi HTTP.

> EMQX public demo là broker dùng chung công khai, không có quyền riêng cho nhóm và không đảm bảo tính sẵn sàng. Chỉ dùng để thử nghiệm với dữ liệu không nhạy cảm; không dùng broker này để vận hành motor/servo thật. Khi triển khai thực tế, dùng broker riêng có xác thực, ACL và topic namespace riêng.
