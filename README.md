# Nhom 7 - Phan loai rac bang YOLOv8

Huong dan gan nhan, train va chay webcam cho ba lop:

| Class ID | Ten lop |
|---|---|
| 0 | can |
| 1 | cap |
| 2 | paper |

## Cai dat

Mo PowerShell trong thu muc `phan-loai-rac`:

```powershell
python -m pip install ultralytics opencv-python pillow
```

## Gan nhan anh

Cong cu desktop ho tro ve, di chuyen va xoa bounding box; luu nhan theo dinh dang YOLO. Mo thu muc anh va nhan tuong ung:

```powershell
python yolo_labeler.py --images dataset\can --labels dataset\can\labels
```

Thay `can` bang `cap` hoac duong dan tap anh can gan nhan. Bam **Chup anh camera** de chon thu muc luu; co the chup nhieu anh lien tiep, sau do bam **Xong - mo anh de gan nhan**.

Ung dung web cung ho tro gan nhan thu cong:

```powershell
python web_labeler.py --images dataset\cap --labels dataset\cap\labels
```

De bat tu nhan dien tren trang web, them `--model duong_dan\best.pt`. Model phai la YOLO detect; `waste_model.pth` la model phan loai ca anh va khong dung cho bounding box.

## Cau truc du lieu

- Anh va nhan cap: `dataset\cap` va `dataset\cap\labels`.
- Anh va nhan can: `dataset\can` va `dataset\can\labels`.
- Du lieu paper da chia tap: `yolo_dataset\images\train`, `yolo_dataset\images\val`, `yolo_dataset\labels\train`, `yolo_dataset\labels\val`.
- Moi anh can co file `.txt` cung ten trong thu muc `labels` tuong ung. Moi dong nhan gom `class_id x_center y_center width height`.

## Train ca, cap va paper

Script `train_cap.py` ket hop ba nguon du lieu tren, tao dataset YOLO rieng tai `yolo_all_classes_dataset` va giu class ID `0=can`, `1=cap`, `2=paper`.

```powershell
python train_cap.py --device 0
```

Mac dinh script dung `runs\detect\train-2\weights\best.pt` lam trong so khoi tao neu co; neu khong co thi dung `yolov8n.pt`. Tham so mac dinh la 100 epochs, `imgsz=640`, `batch=4`. Co the doi bang `--epochs`, `--imgsz`, `--batch`, `--weights`, `--dataset-dir` va `--val-ratio`.

Ket qua nam trong `runs\detect\train-all-classes\weights\best.pt`; neu ten run da ton tai, Ultralytics se them so vao ten thu muc. Cac anh augment paper da tao truoc day van duoc giu trong tap train va se duoc su dung; script tao augment va test rieng da duoc go bo.

## Chay nhan dien webcam

Tu thu muc `phan-loai-rac`:

```powershell
python webcam_detect.py --device 0
```

Mac dinh script tu tim model train moi nhat. Co the chi dinh model va nguong confidence:

```powershell
python webcam_detect.py --weights runs\detect\train-all-classes\weights\best.pt --device 0 --conf 0.75
```

Doi webcam bang `--camera 1`, dung CPU bang `--device cpu`; nhan `q` de thoat.

## Kiem tra

Chay cac bai test tu thu muc `phan-loai-rac`:

```powershell
python -m unittest discover -p "test_*.py"
```