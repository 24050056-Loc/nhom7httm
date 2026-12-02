# Phân loại rác - Nhóm 7

Thư mục: `database/schema.sql` (MySQL), `backend/` (FastAPI), `frontend/` (giao diện web).

## Chạy
1. Chạy `database/schema.sql` trong MySQL Workbench.
2. `cd backend` rồi `pip install -r requirements.txt`
3. Đặt mật khẩu MySQL: `set DB_PASS=matkhau` (Windows) hoặc `export DB_PASS=matkhau`
   (còn có DB_HOST, DB_USER, DB_NAME, mặc định localhost, root, phanloairac).
4. `uvicorn main:app --reload` rồi mở http://localhost:8000 (tài liệu API ở /docs).

## ESP32 / máy tính gửi dữ liệu
`POST /api/bo-rac` với `{"diem_id":1,"loai_ma":"nhua","do_tin_cay":0.92}`.
`loai_ma`: nhua, lon, giay, hon_hop (bỏ trống = không nhận ra, rơi vào thùng hỗn hợp).
Thêm `"ma_qr"` của sinh viên để tích 10 điểm xanh khi bỏ đúng.
chạy:
cd "C:\Users\ASUS VIVOBOOK\Downloads\phan loai rac\backend"
pip install -r requirements.txt
$env:DB_PASS = "mật_khẩu_MySQL_của_bạn"
uvicorn main:app --reload

## HMI MQTT cho ESP32

Trang chủ `http://localhost:8000/` là HMI theo dõi 4 ngăn, 9 cảm biến, opto và chế độ vận hành. Mở nút ⚙ để cấu hình broker MQTT over WebSocket. ESP32 và HMI cần dùng cùng broker và topic gốc; payload/trạng thái được mô tả tại [docs/HMI_MQTT.md](docs/HMI_MQTT.md).

Sketch mẫu ESP32 nằm ở `firmware/esp32_mqtt_hmi.ino` (cần PubSubClient, ArduinoJson 6.x và ESP32Servo). Điền Wi-Fi/broker, kiểm tra mức logic cảm biến và chỉnh góc servo theo cơ cấu trước khi nạp.

> Lưu ý phần cứng: GPIO34 trên ESP32 thường chỉ là ngõ vào, không điều khiển được relay. HMI khóa điều khiển băng chuyền cho đến khi chân relay được đổi sang GPIO xuất phù hợp.
