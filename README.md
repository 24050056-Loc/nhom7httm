# Phan loai rac - Nhom 7

Repository gom ung dung phan loai rac FastAPI/MySQL, cong cu gan nhan va train YOLOv8 ba lop, cung mot goi mo hinh nghien cuu YOLO11 rieng.

## Ung dung web va API

1. Chay `database/schema.sql` trong MySQL Workbench.
2. Mo PowerShell tai thu muc repository, sau do chay:

```powershell
cd backend
python -m pip install -r requirements.txt
$env:DB_PASS = "mat_khau_MySQL"
uvicorn main:app --reload
```

Ung dung mo tai `http://localhost:8000`; tai lieu API tai `/docs`. Co the cau hinh `DB_HOST`, `DB_USER`, `DB_PASS` va `DB_NAME` bang bien moi truong.

ESP32 hoac may tinh gui du lieu bang `POST /api/bo-rac`, vi du:

```json
{"diem_id":1,"loai_ma":"nhua","do_tin_cay":0.92}
```

`loai_ma` ho tro `nhua`, `lon`, `giay`, `hon_hop`; co the gui them `ma_qr` de cong diem.

Luu y: cac API thay doi du lieu hien chua co xac thuc. Chi chay trong moi truong local/development; khong cong khai may chu len Internet neu chua bo sung xac thuc va cau hinh bao mat.

## Gan nhan, train va webcam YOLOv8

Cong cu trong `phan-loai-rac/` dung ba lop:

| Class ID | Ten lop |
|---|---|
| 0 | can |
| 1 | cap |
| 2 | paper |

Mo PowerShell trong thu muc `phan-loai-rac` va cai dat:

```powershell
python -m pip install ultralytics opencv-python pillow
```

Cong cu desktop ho tro ve, di chuyen va xoa bounding box, chup nhieu anh bang camera va luu label theo dinh dang YOLO:

```powershell
python yolo_labeler.py --images dataset\can --labels dataset\can\labels
```

Thay `can` bang `cap` hoac thu muc anh muon gan nhan. Ung dung web cung ho tro gan nhan thu cong va tu nhan dien neu cung cap model YOLO detect:

```powershell
python web_labeler.py --images dataset\cap --labels dataset\cap\labels
python web_labeler.py --images dataset\cap --labels dataset\cap\labels --model duong_dan\best.pt
```

`waste_model.pth` la model phan loai ca anh, khong phai model YOLO detect de ve bounding box.

### Cau truc du lieu va huan luyen

- Anh/label can: `dataset\can` va `dataset\can\labels`.
- Anh/label cap: `dataset\cap` va `dataset\cap\labels`.
- Du lieu paper da chia tap: `yolo_dataset\images\train`, `yolo_dataset\images\val`, `yolo_dataset\labels\train`, `yolo_dataset\labels\val`.
- Moi anh can file `.txt` cung ten; moi dong co dang `class_id x_center y_center width height`.

Chay script de ket hop ba nguon du lieu va train:

```powershell
python train_cap.py --device 0
```

Script tao dataset tai `yolo_all_classes_dataset`, giu class ID `0=can`, `1=cap`, `2=paper`. Mac dinh dung `runs\detect\train-2\weights\best.pt` lam trong so khoi tao neu ton tai, con khong thi dung `yolov8n.pt`; cac tham so co the tuy chinh gom `--epochs`, `--imgsz`, `--batch`, `--weights`, `--dataset-dir` va `--val-ratio`. Model sau train nam trong `runs\detect\train-all-classes\weights\best.pt` (Ultralytics se them so neu thu muc da ton tai).

### Nhan dien webcam

```powershell
python webcam_detect.py --device 0
python webcam_detect.py --weights runs\detect\train-all-classes\weights\best.pt --device 0 --conf 0.75
```

Dung `--camera 1` de chon camera khac, `--device cpu` de chay CPU; nhan `q` de thoat.

### Kiem tra

```powershell
python -m unittest discover -p "test_*.py"
```

## Goi mo hinh nghien cuu YOLO11

`waste-sorting-model/` la goi rieng voi model YOLO11 19 lop, khong phai model YOLOv8 ba lop o tren. Xem README, NOTICE va thong tin license/citation trong thu muc do truoc khi su dung hoac phan phoi.
