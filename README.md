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