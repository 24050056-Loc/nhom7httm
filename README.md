# Phan loai rac - Nhom 7

Repository gom ung dung phan loai rac FastAPI/MySQL, cong cu gan nhan va train YOLOv8 ba lop, giao dien HMI MQTT cho ESP32, cung mot goi mo hinh nghien cuu YOLO11 rieng.

## Ung dung web va API

1. Chay `database/schema.sql` trong MySQL Workbench.
2. Mo PowerShell tai thu muc repository, sau do chay:

```powershell
cd backend
python -m pip install -r requirements.txt
$env:DB_PASS = "mat_khau_MySQL"
uvicorn main:app --reload --host 0.0.0.0 --port 8000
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

Trang chu `http://localhost:8000/` la HMI theo doi 4 ngan, 9 cam bien, opto va che do van hanh; co nut chon camera 0/1. Mo nut cai dat de cau hinh broker MQTT over WebSocket. ESP32, HMI va chuong trinh webcam can dung cung broker va topic goc; xem payload trong [docs/HMI_MQTT.md](docs/HMI_MQTT.md).

Sketch mau nam tai `firmware/esp32_mqtt_hmi.ino` (can PubSubClient, ArduinoJson 6.x va ESP32Servo). Dien Wi-Fi/broker, kiem tra muc logic cam bien va chinh goc servo theo co cau truoc khi nap. GPIO34 tren ESP32 thuong chi la ngo vao; dieu khien bang chuyen dang bi khoa cho den khi relay duoc doi sang GPIO xuat phu hop.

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
python webcam_detect.py --device 0
python webcam_detect.py --weights runs\detect\train-all-classes\weights\best.pt --device 0 --conf 0.5
```

Cai them MQTT cho Python bang `pip install paho-mqtt`. Chay `python webcam_detect.py --device 0 --conf 0.5`; model phan loai lien tuc tren tung frame, khong can ESP32 gui trigger tu cam bien tiem can. Box ROI co san tren khung hinh; keo box de di chuyen, sau do bam nut **LUU BOX** tren cua so camera. Box duoc luu tai `phan-loai-rac\roi_config.json` va nap lai khi khoi dong; model chi phan loai vat nam trong box va chi lay detection co confidence cao nhat. Dieu chinh huong/goc camera de vung can quet nam trong box; box hien tren preview camera va HMI, va tu can theo kich thuoc khung hinh/camera. Vat co confidence duoi 0.5 duoc hien va gui la `khac`, tuong ung loai rac tong hop; frame khong co vat the se khong gui ket qua. Ket qua MQTT duoc gioi han toi da 2 ban tin/giay de tranh gui lap qua nhieu. Hinh truc tiep duoc phat tai `http://127.0.0.1:8766/stream` va hien trong HMI tren cung may. Nhan `q` de thoat; HMI co the chuyen camera 0/1 trong luc chuong trinh dang chay. Dung `--camera 1` de chon camera luc khoi dong, `--device cpu` de chay CPU, hoac `--broker`, `--port`, `--topic-root` neu broker/topic khac mac dinh. ESP32, HMI va script phai dung cung broker va topic goc neu can gui ket qua den ESP32/HMI. Neu mo HMI tu may khac, chay them `--stream-host 0.0.0.0`; luong video khong co xac thuc, chi mo cong nay tren mang LAN tin cay va truy cap bang IP may chay script.

### Kiem tra

```powershell
python -m unittest discover -p "test_*.py"
```

## Goi mo hinh nghien cuu YOLO11

`waste-sorting-model/` la goi rieng voi model YOLO11 19 lop, khong phai model YOLOv8 ba lop o tren. Xem README, NOTICE va thong tin license/citation trong thu muc do truoc khi su dung hoac phan phoi.

## Ung dung mobile Expo Go

App di dong nam trong `mobile/`. Huong dan cai dat, quet QR bang Expo Go va cau hinh MQTT xem trong [mobile/README.md](mobile/README.md).
