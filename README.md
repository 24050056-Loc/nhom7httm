# Phan loai rac - Nhom 7

Repository gom ung dung phan loai rac FastAPI/MySQL, cong cu gan nhan va train YOLOv8 ba lop, giao dien HMI MQTT cho ESP32, cung mot goi mo hinh nghien cuu YOLO11 rieng.

## Ung dung web va API

1. Chay `database/schema.sql` trong MySQL Workbench.
2. Mo PowerShell tai thu muc repository, sau do chay:

```powershell
cd backend
python -m pip install -r requirements.txt
$env:DB_PASS = "mat_khau_MySQL"
 
```

Lenh nay chay FastAPI tren `0.0.0.0:8000` de thiet bi trong mang LAN co the truy cap. Ung dung mo tren may tinh tai `http://localhost:8000`; tai lieu API tai `/docs`. Co the cau hinh `DB_HOST`, `DB_USER`, `DB_PASS` va `DB_NAME` bang bien moi truong.

ESP32 hoac may tinh gui du lieu bang `POST /api/bo-rac`, vi du:

```json
{"diem_id":1,"loai_ma":"nhua","do_tin_cay":0.92}
```

`loai_ma` nhan dien cac ma `nhua`, `lon`, `giay` (chap nhan ten model `cap`, `can`, `paper` va ten vat lieu tuong ung). Neu rong, do tin cay duoi nguong, hoac la ma khong nhan dien duoc, rac se duoc dua vao thung `hon_hop`; truong nhan dien duoc luu NULL va khong cong diem xanh.

Luu y: cac API thay doi du lieu hien chua co xac thuc. Chi chay trong moi truong local/development; khong cong khai may chu len Internet neu chua bo sung xac thuc va cau hinh bao mat.

## Ung dung di dong Expo Go

Thu muc `mobile app/` la ung dung React Native chay bang Expo Go, gom cac chuc nang hien co tren web:

- HMI MQTT: trang thai ESP32, 9 cam bien va opto, che do tu dong/chay tay, thu servo, ket qua nhan dien va su kien. Dieu khien bang chuyen van bi khoa giong tren web do relay dang khai bao o GPIO34.
- Quan ly: xem muc day va thu tu uu tien don thung, ghi nhan da don, xem canh bao chua xu ly, tao/bat/tat diem thu gom va xem thong ke 7 ngay.
- Thu bo rac: gui ban ghi gia lap vao API voi loai rac va do tin cay 0.9.

### Chay bang Expo Go

1. Cai Node.js, Expo Go tren dien thoai, va cac dependency:

   ```powershell
   cd "mobile app"
   npm install
   npx expo start --lan
   ```

2. Quet ma QR bang Expo Go. Dien thoai va may tinh chay Expo/backend can dung cung mang Wi-Fi.
3. `npm start` tu tim IPv4 LAN, dua dia chi do cho Expo Go va app tu thu backend tren cong 8000. Neu khong tu nhan dien, nhap IP LAN trong **Cai dat**; lay IPv4 cua card Wi-Fi bang lenh `ipconfig` (khong dung `localhost` tren dien thoai).
4. Tren dien thoai, mo `http://<IP-LAN-may-tinh>:8000/docs` de kiem tra ket noi. Neu trang `/docs` khong mo duoc, kiem tra Windows Firewall cho phep Python tren mang Private va dam bao router khong bat che do cach ly cac thiet bi Wi-Fi.
5. Neu dung HMI, cau hinh broker MQTT WebSocket va topic goc giong ESP32, sau do bam **Luu & ket noi**.

Khi can chan doan, giu mo terminal dang chay `npm start`/`npx expo start` va loc cac dong co nhan `[EcoSort]`. Log `[EcoSort][API]` hien URL, method, HTTP status va thoi gian; log `[EcoSort][MQTT]` hien trang thai broker/topic va loi ket noi. Mat khau va payload MQTT khong duoc ghi log.

Kiem tra TypeScript bang `npm run typecheck` trong thu muc `mobile app/`. Backend FastAPI va MySQL van can chay rieng nhu phan huong dan ben tren.

## HMI MQTT cho ESP32

Trang chu `http://localhost:8000/` la HMI theo doi 4 ro, 5 dau vao, bang tai va ket qua camera. HMI su dung broker EMQX va topic goc `phanloairac`, nhan `/data`, `/alert`, `/trigger`, `/result`, gui lenh `START`/`STOP` qua `/cmd`. HMI cung hien luong camera truc tiep co box ROI. Cau hinh va payload xem trong [docs/HMI_MQTT.md](docs/HMI_MQTT.md).

Sketch ESP32 hien tai nam tai `firmware/ck.ino` (can PubSubClient va ESP32Servo). Sketch nhan START/STOP/RESET, dem 4 ro va gui canh bao day. Tren may tinh chay camera, cai `paho-mqtt` roi chay `python webcam_detect.py --device 0 --conf 0.75` tu `phan-loai-rac/`. Luong hinh camera chay lien tuc; model chi nhan dien sau khi nhan `/trigger` tu ESP32. Hay ket noi HMI va khoi dong webcam truoc khi cho vat toi tiem can, vi firmware khong luu trigger khi webcam chua subscribe. Box ROI co san, co the keo di chuyen roi bam **LUU BOX** de luu lai. Model chi dung detection co confidence cao nhat trong ROI: confidence tu 0.25 den 0.75 la rac tong hop, tren 0.75 la nhan tu model, duoi 0.25 bo qua. HMI/webcam/ESP32 phai dung broker `broker.emqx.io` va topic goc `phanloairac`. HMI co nut chon Camera 0/1 qua MQTT. Xem [huong dan su dung MQTT](docs/HMI_MQTT.md) de cai dat, ket noi va thu lenh.

Broker MQTT demo la cong khai, khong co phan quyen rieng cho nhom. Chi dung de thu voi du lieu khong nhay cam; khong ket noi co cau that vao broker cong khai. Truoc khi dieu khien phan cung, dung broker rieng co xac thuc va gioi han quyen publish/subscribe.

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
python webcam_detect.py --device 0 --conf 0.75
python webcam_detect.py --weights runs\detect\train-all-classes\weights\best.pt --device 0 --conf 0.75
or
python webcam_detect.py --camera 1 --device cpu --conf 0.5 --headless
```

Cai `paho-mqtt` de nhan trigger va gui ket qua len `phanloairac/result`. Camera phat luong hinh lien tuc, nhung model chi chay sau `/trigger` tu ESP32 va gui mot ket qua cho moi trigger. Confidence tu 0.25 den 0.75 thi gui `khac`, tren 0.75 thi gui nhan model, duoi 0.25 thi tiep tuc tim vat trong toi da 5 giay. Box ROI mac dinh duoc ve san; keo box trong cua so camera de di chuyen, bam **LUU BOX** de luu vao `phan-loai-rac\roi_config.json`. Luong MJPEG hien ROI tren HMI duoc gioi han toi da 30 FPS tai `http://127.0.0.1:8766/stream` (FPS thuc te tuy thuoc vao toc do camera). Dung `--camera 1` de chon camera khac, `--device cpu` de chay CPU, `--mqtt-broker`, `--mqtt-port`, `--mqtt-root` de tuy chinh MQTT. Nhan `q` de thoat.

### Kiem tra

```powershell
python -m unittest discover -p "test_*.py"
```

## Goi mo hinh nghien cuu YOLO11

`waste-sorting-model/` la goi rieng voi model YOLO11 19 lop, khong phai model YOLOv8 ba lop o tren. Xem README, NOTICE va thong tin license/citation trong thu muc do truoc khi su dung hoac phan phoi.

## Ung dung mobile Expo Go

App di dong nam trong `mobile/`. Huong dan cai dat, quet QR bang Expo Go va cau hinh MQTT xem trong [mobile/README.md](mobile/README.md).
