-- Cơ sở dữ liệu: Hệ thống phân loại rác và bảo vệ môi trường (Nhóm 7 - CK-E02)
-- MySQL 8.0.16 trở lên (MySQL Workbench). Bấm biểu tượng tia sét để chạy cả file.

CREATE DATABASE IF NOT EXISTS phanloairac
    CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE phanloairac;

-- =====================================================================
-- 1. Danh mục: 4 loại rác
-- =====================================================================
CREATE TABLE loai_rac (
    id   SMALLINT PRIMARY KEY,
    ma   VARCHAR(20) NOT NULL UNIQUE,      -- dùng trong code và MQTT
    ten  VARCHAR(50) NOT NULL
);

-- =====================================================================
-- 2. Người dùng: quản lý, nhân viên vệ sinh, sinh viên
-- =====================================================================
CREATE TABLE nguoi_dung (
    id        INT AUTO_INCREMENT PRIMARY KEY,
    ho_ten    VARCHAR(100) NOT NULL,
    email     VARCHAR(150) NOT NULL UNIQUE,
    mat_khau  VARCHAR(255) NOT NULL,       -- lưu bản đã mã hóa, không lưu chữ thường
    vai_tro   VARCHAR(20) NOT NULL
              CHECK (vai_tro IN ('quan_ly', 've_sinh', 'sinh_vien')),
    ma_qr     VARCHAR(50) UNIQUE,          -- mã QR để tích điểm xanh (sinh viên)
    tao_luc   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================================
-- 3. Điểm thu gom (nơi đặt bộ thùng) và thiết bị
-- =====================================================================
CREATE TABLE diem_thu_gom (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    ten        VARCHAR(100) NOT NULL,
    vi_tri     VARCHAR(200),               -- ví dụ: Sảnh tòa A, tầng 1
    vi_do      DECIMAL(9,6),
    kinh_do    DECIMAL(9,6),
    hoat_dong  BOOLEAN NOT NULL DEFAULT TRUE,
    tao_luc    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE thiet_bi (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    diem_id          INT NOT NULL,
    ma_thiet_bi      VARCHAR(50) NOT NULL UNIQUE,  -- trùng với client id của ESP32 trên MQTT
    trang_thai       VARCHAR(15) NOT NULL DEFAULT 'offline'
                     CHECK (trang_thai IN ('online', 'offline', 'loi')),
    che_do           VARCHAR(10) NOT NULL DEFAULT 'tu_dong'
                     CHECK (che_do IN ('tu_dong', 'chay_tay')),
    bang_chuyen_chay BOOLEAN NOT NULL DEFAULT FALSE,
    cap_nhat_luc     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (diem_id) REFERENCES diem_thu_gom(id) ON DELETE CASCADE
);

-- =====================================================================
-- 4. Thùng (mỗi điểm có 4 thùng, mỗi loại rác một thùng)
-- =====================================================================
CREATE TABLE thung (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    diem_id         INT NOT NULL,
    loai_id         SMALLINT NOT NULL,
    suc_chua        INT NOT NULL DEFAULT 50 CHECK (suc_chua > 0),   -- số món rác tối đa
    so_luong        INT NOT NULL DEFAULT 0 CHECK (so_luong >= 0),   -- số món hiện có
    nguong_sap_day  SMALLINT NOT NULL DEFAULT 80
                    CHECK (nguong_sap_day BETWEEN 1 AND 100),       -- % để báo sắp đầy
    trang_thai      VARCHAR(15) NOT NULL DEFAULT 'binh_thuong'
                    CHECK (trang_thai IN ('binh_thuong', 'sap_day', 'day', 'loi')),
    cap_nhat_luc    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (diem_id, loai_id),
    FOREIGN KEY (diem_id) REFERENCES diem_thu_gom(id) ON DELETE CASCADE,
    FOREIGN KEY (loai_id) REFERENCES loai_rac(id)
);

-- =====================================================================
-- 5. Lịch sử bỏ rác (mỗi lần băng chuyền đưa một món rác)
-- =====================================================================
CREATE TABLE lich_su_bo_rac (
    id              BIGINT AUTO_INCREMENT PRIMARY KEY,
    thung_id        INT NOT NULL,                 -- thùng rác thực sự rơi vào
    loai_nhan_biet  SMALLINT NULL,                -- NULL = không nhận ra
    do_tin_cay      DECIMAL(4,3) CHECK (do_tin_cay BETWEEN 0 AND 1),
    nguoi_dung_id   INT NULL,                     -- có khi quét QR để tích điểm
    thoi_gian       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (thung_id) REFERENCES thung(id),
    FOREIGN KEY (loai_nhan_biet) REFERENCES loai_rac(id),
    FOREIGN KEY (nguoi_dung_id) REFERENCES nguoi_dung(id)
);

-- =====================================================================
-- 6. Cảnh báo (thùng sắp đầy, thùng đầy, thiết bị lỗi)
-- =====================================================================
CREATE TABLE canh_bao (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    thung_id     INT NULL,
    thiet_bi_id  INT NULL,
    loai         VARCHAR(20) NOT NULL
                 CHECK (loai IN ('sap_day', 'day', 'loi_thiet_bi', 'mat_ket_noi')),
    noi_dung     VARCHAR(255) NOT NULL,
    tao_luc      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    da_xu_ly     BOOLEAN NOT NULL DEFAULT FALSE,
    xu_ly_boi    INT NULL,
    xu_ly_luc    DATETIME NULL,
    CHECK (thung_id IS NOT NULL OR thiet_bi_id IS NOT NULL),
    FOREIGN KEY (thung_id) REFERENCES thung(id),
    FOREIGN KEY (thiet_bi_id) REFERENCES thiet_bi(id),
    FOREIGN KEY (xu_ly_boi) REFERENCES nguoi_dung(id)
);

-- =====================================================================
-- 7. Lịch sử dọn thùng (nhân viên vệ sinh đổ rác)
-- =====================================================================
CREATE TABLE lich_su_don (
    id              BIGINT AUTO_INCREMENT PRIMARY KEY,
    thung_id        INT NOT NULL,
    nguoi_dung_id   INT NULL,
    so_luong_truoc  INT NOT NULL DEFAULT 0,       -- số rác lúc dọn (tự điền)
    thoi_gian       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (thung_id) REFERENCES thung(id),
    FOREIGN KEY (nguoi_dung_id) REFERENCES nguoi_dung(id)
);

-- =====================================================================
-- 8. Điểm xanh (cải tiến 1: tích điểm khi bỏ rác đúng)
-- =====================================================================
CREATE TABLE diem_xanh (
    id             BIGINT AUTO_INCREMENT PRIMARY KEY,
    nguoi_dung_id  INT NOT NULL,
    lich_su_id     BIGINT NULL,
    diem           INT NOT NULL,
    ly_do          VARCHAR(100),
    tao_luc        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (nguoi_dung_id) REFERENCES nguoi_dung(id) ON DELETE CASCADE,
    FOREIGN KEY (lich_su_id) REFERENCES lich_su_bo_rac(id)
);

-- =====================================================================
-- Chỉ mục (giúp web và app tải nhanh)
-- =====================================================================
CREATE INDEX idx_bo_rac_thoi_gian ON lich_su_bo_rac (thoi_gian);
CREATE INDEX idx_bo_rac_thung     ON lich_su_bo_rac (thung_id, thoi_gian);
CREATE INDEX idx_canh_bao_chua_xl ON canh_bao (da_xu_ly, tao_luc);
CREATE INDEX idx_don_thung        ON lich_su_don (thung_id, thoi_gian);
CREATE INDEX idx_diem_xanh_nd     ON diem_xanh (nguoi_dung_id);

-- =====================================================================
-- Tự động cập nhật số rác và trạng thái thùng
-- (MySQL Workbench cần dòng DELIMITER khi tạo trigger)
-- =====================================================================
DELIMITER $$

-- Khi có rác mới: tăng số rác, đổi trạng thái sắp đầy / đầy
CREATE TRIGGER trg_bo_rac AFTER INSERT ON lich_su_bo_rac
FOR EACH ROW
BEGIN
    UPDATE thung
    SET so_luong     = so_luong + 1,
        trang_thai   = CASE
                         WHEN trang_thai = 'loi' THEN 'loi'
                         WHEN so_luong >= suc_chua THEN 'day'
                         WHEN so_luong * 100 >= suc_chua * nguong_sap_day THEN 'sap_day'
                         ELSE 'binh_thuong'
                       END,
        cap_nhat_luc = NOW()
    WHERE id = NEW.thung_id;
END$$

-- Khi dọn thùng: ghi số rác trước khi dọn, đưa thùng về 0, đóng cảnh báo
CREATE TRIGGER trg_don_thung BEFORE INSERT ON lich_su_don
FOR EACH ROW
BEGIN
    SET NEW.so_luong_truoc = (SELECT so_luong FROM thung WHERE id = NEW.thung_id);
    UPDATE thung
    SET so_luong = 0,
        trang_thai = CASE WHEN trang_thai = 'loi' THEN 'loi' ELSE 'binh_thuong' END,
        cap_nhat_luc = NOW()
    WHERE id = NEW.thung_id;
    UPDATE canh_bao
    SET da_xu_ly = TRUE, xu_ly_boi = NEW.nguoi_dung_id, xu_ly_luc = NOW()
    WHERE thung_id = NEW.thung_id AND da_xu_ly = FALSE AND loai IN ('sap_day', 'day');
END$$

DELIMITER ;

-- =====================================================================
-- View cho web và app
-- =====================================================================
-- Độ đầy từng thùng (cải tiến 2: thùng cần dọn trước, sắp xếp khi truy vấn)
CREATE VIEW v_thung_do_day AS
SELECT t.id AS thung_id, d.id AS diem_id, d.ten AS diem_thu_gom,
       l.ma AS loai_ma, l.ten AS loai_rac,
       t.so_luong, t.suc_chua,
       ROUND(t.so_luong * 100.0 / t.suc_chua, 1) AS phan_tram_day,
       t.trang_thai, t.cap_nhat_luc
FROM thung t
JOIN diem_thu_gom d ON d.id = t.diem_id
JOIN loai_rac l ON l.id = t.loai_id;

-- Thống kê số rác theo ngày và theo loại
CREATE VIEW v_thong_ke_ngay AS
SELECT DATE(b.thoi_gian) AS ngay, t.diem_id, l.ten AS loai_rac,
       COUNT(*) AS so_luong,
       SUM(b.loai_nhan_biet IS NULL) AS khong_nhan_ra
FROM lich_su_bo_rac b
JOIN thung t ON t.id = b.thung_id
JOIN loai_rac l ON l.id = t.loai_id
GROUP BY DATE(b.thoi_gian), t.diem_id, l.ten;

-- Tổng điểm xanh của mỗi sinh viên
CREATE VIEW v_diem_xanh_tong AS
SELECT n.id AS nguoi_dung_id, n.ho_ten, COALESCE(SUM(x.diem), 0) AS tong_diem
FROM nguoi_dung n
LEFT JOIN diem_xanh x ON x.nguoi_dung_id = n.id
WHERE n.vai_tro = 'sinh_vien'
GROUP BY n.id, n.ho_ten;

-- =====================================================================
-- Dữ liệu mẫu ban đầu
-- =====================================================================
INSERT INTO loai_rac (id, ma, ten) VALUES
    (1, 'nhua',    'Nhựa'),
    (2, 'lon',     'Lon'),
    (3, 'giay',    'Giấy'),
    (4, 'hon_hop', 'Rác hỗn hợp');

INSERT INTO diem_thu_gom (ten, vi_tri) VALUES ('Điểm thu gom mô hình', 'Phòng thực hành');
INSERT INTO thiet_bi (diem_id, ma_thiet_bi) VALUES (1, 'esp32-01');
INSERT INTO thung (diem_id, loai_id) SELECT 1, id FROM loai_rac ORDER BY id;
