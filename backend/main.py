"""Backend FastAPI cho hệ thống phân loại rác. Chạy: uvicorn main:app --reload"""
import os
from contextlib import contextmanager
from queue import LifoQueue, Empty
from typing import Optional

import pymysql
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

app = FastAPI(title="Phân loại rác - Nhóm 7")
FRONT = os.path.join(os.path.dirname(__file__), "..", "frontend")
_db_pool = LifoQueue(maxsize=max(1, int(os.getenv("DB_POOL_SIZE", "5"))))


@contextmanager
def db():
    try:
        c = _db_pool.get_nowait()
        c.ping(reconnect=True)
    except Empty:
        c = pymysql.connect(host=os.getenv("DB_HOST", "localhost"), user=os.getenv("DB_USER", "root"),
                            password=os.getenv("DB_PASS", ""), database=os.getenv("DB_NAME", "phanloairac"),
                            charset="utf8mb4", cursorclass=pymysql.cursors.DictCursor,
                            autocommit=True, connect_timeout=3, read_timeout=5, write_timeout=5)
    try:
        yield c.cursor()
    finally:
        try:
            c.rollback()
            _db_pool.put_nowait(c)
        except Exception:
            c.close()


def rows(sql, args=()):
    with db() as c:
        c.execute(sql, args)
        return c.fetchall()


def run(sql, args=()):
    with db() as c:
        c.execute(sql, args)
        return c.lastrowid


class BoRac(BaseModel):          # ESP32 / máy tính gửi mỗi khi có rác rơi vào thùng
    diem_id: int = 1
    loai_ma: Optional[str] = None  # nhua, lon, giay, hon_hop; bỏ trống = không nhận ra
    do_tin_cay: Optional[float] = None
    ma_qr: Optional[str] = None    # sinh viên quét QR để tích điểm


class Diem(BaseModel):
    ten: str
    vi_tri: Optional[str] = None
    hoat_dong: bool = True


WASTE_CODE_ALIASES = {
    "nhua": "nhua",
    "plastic": "nhua",
    "cap": "nhua",
    "nap chai nhua": "nhua",
    "nắp chai nhựa": "nhua",
    "lon": "lon",
    "can": "lon",
    "lon nuoc": "lon",
    "lon nước": "lon",
    "metal": "lon",
    "giay": "giay",
    "paper": "giay",
    "cuc giay": "giay",
    "cục giấy": "giay",
    "hon hop": "hon_hop",
    "rác tổng hợp": "hon_hop",
    "rác hỗn hợp": "hon_hop",
    "mixed": "hon_hop",
    "other": "hon_hop",
}
RECOGNIZED_WASTE_CODES = {"nhua", "lon", "giay"}
CLASSIFICATION_CONFIDENCE_THRESHOLD = 0.60


def resolve_waste_class(value: Optional[str], confidence: Optional[float] = None):
    normalized = " ".join((value or "").strip().casefold().replace("_", " ").split())
    code = WASTE_CODE_ALIASES.get(normalized)
    if code in RECOGNIZED_WASTE_CODES and (
        confidence is None or confidence >= CLASSIFICATION_CONFIDENCE_THRESHOLD
    ):
        return code, True
    return "hon_hop", False


@app.post("/api/bo-rac")
def bo_rac(b: BoRac):
    ma, recognized = resolve_waste_class(b.loai_ma, b.do_tin_cay)
    t = rows("SELECT t.id, l.id AS loai_id FROM thung t JOIN loai_rac l ON l.id=t.loai_id "
             "WHERE t.diem_id=%s AND l.ma=%s", (b.diem_id, ma))
    if not t:
        raise HTTPException(404, "Không có thùng cho loại rác này")
    tid = t[0]["id"]
    sv = rows("SELECT id FROM nguoi_dung WHERE ma_qr=%s", (b.ma_qr,)) if b.ma_qr else []
    uid = sv[0]["id"] if sv else None
    lid = run("INSERT INTO lich_su_bo_rac(thung_id,loai_nhan_biet,do_tin_cay,nguoi_dung_id) "
              "VALUES (%s,%s,%s,%s)", (tid, t[0]["loai_id"] if recognized else None, b.do_tin_cay, uid))
    if uid and recognized:       # chỉ cộng điểm khi nhận diện đúng một trong ba loại
        run("INSERT INTO diem_xanh(nguoi_dung_id,lich_su_id,diem,ly_do) VALUES (%s,%s,10,'Bỏ rác đúng')", (uid, lid))
    st = rows("SELECT trang_thai FROM thung WHERE id=%s", (tid,))[0]["trang_thai"]
    if st in ("sap_day", "day") and not rows(
            "SELECT id FROM canh_bao WHERE thung_id=%s AND loai=%s AND da_xu_ly=FALSE", (tid, st)):
        run("INSERT INTO canh_bao(thung_id,loai,noi_dung) VALUES (%s,%s,%s)",
            (tid, st, "Thùng sắp đầy" if st == "sap_day" else "Thùng đã đầy"))
    return {"ok": True, "thung_id": tid, "trang_thai": st}


@app.get("/api/thung")
def thung():
    return rows("SELECT * FROM v_thung_do_day ORDER BY diem_id, thung_id")


@app.get("/api/uu-tien")        # thùng cần dọn trước (cải tiến 2)
def uu_tien():
    return rows("SELECT * FROM v_thung_do_day WHERE so_luong>0 ORDER BY phan_tram_day DESC LIMIT 10")


@app.post("/api/thung/{tid}/don")
def don(tid: int, nguoi_dung_id: Optional[int] = None):
    run("INSERT INTO lich_su_don(thung_id,nguoi_dung_id) VALUES (%s,%s)", (tid, nguoi_dung_id))
    return {"ok": True}


@app.get("/api/canh-bao")
def canh_bao(da_xu_ly: bool = False):
    return rows("SELECT c.*, d.ten AS diem, l.ten AS loai_rac FROM canh_bao c "
                "LEFT JOIN thung t ON t.id=c.thung_id LEFT JOIN diem_thu_gom d ON d.id=t.diem_id "
                "LEFT JOIN loai_rac l ON l.id=t.loai_id WHERE c.da_xu_ly=%s ORDER BY c.tao_luc DESC LIMIT 50",
                (da_xu_ly,))


@app.get("/api/diem-thu-gom")
def ds_diem():
    return rows("SELECT * FROM diem_thu_gom ORDER BY id")


@app.post("/api/diem-thu-gom")
def them_diem(d: Diem):
    i = run("INSERT INTO diem_thu_gom(ten,vi_tri,hoat_dong) VALUES (%s,%s,%s)", (d.ten, d.vi_tri, d.hoat_dong))
    run("INSERT INTO thung(diem_id,loai_id) SELECT %s,id FROM loai_rac ORDER BY id", (i,))
    return {"id": i}


@app.put("/api/diem-thu-gom/{i}")
def sua_diem(i: int, d: Diem):
    run("UPDATE diem_thu_gom SET ten=%s,vi_tri=%s,hoat_dong=%s WHERE id=%s", (d.ten, d.vi_tri, d.hoat_dong, i))
    return {"ok": True}


@app.get("/api/thiet-bi")
def thiet_bi():
    return rows("SELECT * FROM thiet_bi ORDER BY id")


@app.put("/api/thiet-bi/{i}/che-do")
def che_do(i: int, che_do: str):
    if che_do not in ("tu_dong", "chay_tay"):
        raise HTTPException(400, "che_do phải là tu_dong hoặc chay_tay")
    run("UPDATE thiet_bi SET che_do=%s,cap_nhat_luc=NOW() WHERE id=%s", (che_do, i))
    return {"ok": True}


@app.get("/api/thong-ke")
def thong_ke(so_ngay: int = 7):
    return rows("SELECT ngay, loai_rac, SUM(so_luong) AS so_luong, SUM(khong_nhan_ra) AS khong_nhan_ra "
                "FROM v_thong_ke_ngay WHERE ngay >= CURDATE() - INTERVAL %s DAY GROUP BY ngay, loai_rac "
                "ORDER BY ngay", (so_ngay,))


@app.get("/api/diem-xanh/{ma_qr}")
def diem_xanh(ma_qr: str):
    r = rows("SELECT v.* FROM v_diem_xanh_tong v JOIN nguoi_dung n ON n.id=v.nguoi_dung_id WHERE n.ma_qr=%s", (ma_qr,))
    if not r:
        raise HTTPException(404, "Không tìm thấy")
    return r[0]


@app.get("/")
def trang_chu():
    return FileResponse(os.path.join(FRONT, "index.html"))


app.mount("/static", StaticFiles(directory=FRONT), name="static")
