"""Run a trained YOLO detector on a local webcam.

From the phan-loai-rac directory:
    python webcam_detect.py --device 0
"""
import argparse
from pathlib import Path
import time


CLASS_TO_WASTE_CODE = {
    "can": "lon",
    "cap": "nhua",
    "paper": "giay",
    "lon": "lon",
    "nhua": "nhua",
    "giay": "giay",
}


def find_latest_weights(runs_dir=None):
    detect_dir = (
        Path(runs_dir).resolve()
        if runs_dir is not None
        else Path(__file__).resolve().parent / "runs" / "detect"
    )
    candidates = [
        path for path in detect_dir.glob("train*/weights/best.pt") if path.is_file()
    ]
    if candidates:
        return max(candidates, key=lambda path: path.stat().st_mtime_ns)
    return detect_dir / "train" / "weights" / "best.pt"


def open_camera(cv2, camera_index):
    backends = (
        ("DirectShow", getattr(cv2, "CAP_DSHOW", None)),
        ("Media Foundation", getattr(cv2, "CAP_MSMF", None)),
        ("automatic", getattr(cv2, "CAP_ANY", 0)),
    )
    tried = set()
    for name, backend in backends:
        if backend is None or backend in tried:
            continue
        tried.add(backend)
        capture = cv2.VideoCapture(camera_index, backend)
        if not capture.isOpened():
            capture.release()
            continue

        for _ in range(5):
            success, frame = capture.read()
            if success and frame is not None:
                return capture, frame, name
            time.sleep(0.2)
        capture.release()

    raise RuntimeError(
        f"Khong doc duoc frame tu camera {camera_index} voi cac backend DirectShow/MSMF. "
        "Thu --camera 1, dong ung dung dang dung webcam (Zoom/Teams/OBS), "
        "va kiem tra quyen Camera trong Windows Settings."
    )


def detected_waste(result):
    """Return the highest-confidence supported class, or None for mixed waste."""
    boxes = result.boxes
    if boxes is None or len(boxes) == 0:
        return None, None

    confidence_index = int(boxes.conf.argmax().item())
    class_id = int(boxes.cls[confidence_index].item())
    confidence = float(boxes.conf[confidence_index].item())
    names = result.names
    try:
        class_name = names[class_id] if isinstance(names, (list, tuple)) else names[class_id]
    except (IndexError, KeyError, TypeError):
        return None, confidence
    code = CLASS_TO_WASTE_CODE.get(str(class_name).strip().casefold())
    return code, confidence


def mixed_waste_detection(result):
    """Return the strongest generic detection as a box, model label, and confidence."""
    boxes = result.boxes
    if boxes is None or len(boxes) == 0:
        return None

    confidence_index = int(boxes.conf.argmax().item())
    class_id = int(boxes.cls[confidence_index].item())
    confidence = float(boxes.conf[confidence_index].item())
    coordinates = boxes.xyxy[confidence_index]
    if hasattr(coordinates, "tolist"):
        coordinates = coordinates.tolist()
    box = tuple(int(round(float(value))) for value in coordinates)
    names = result.names
    try:
        class_name = names[class_id] if isinstance(names, (list, tuple)) else names[class_id]
    except (IndexError, KeyError, TypeError):
        class_name = "object"
    return box, str(class_name), confidence


def draw_mixed_detection(cv2, image, detection):
    box, _, _ = detection
    x1, y1, x2, y2 = box
    cv2.rectangle(image, (x1, y1), (x2, y2), (0, 0, 255), 2)
    cv2.putText(
        image,
        "RAC TONG HOP",
        (x1, max(y1 - 10, 20)),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.65,
        (0, 0, 255),
        2,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--weights",
        type=Path,
        default=find_latest_weights(),
        help="Duong dan toi best.pt (mac dinh: run YOLO moi nhat)",
    )
    parser.add_argument("--camera", type=int, default=0, help="Chi so webcam (mac dinh 0)")
    parser.add_argument("--conf", type=float, default=0.25, help="Nguong confidence tu 0 den 1")
    parser.add_argument(
        "--fallback-weights",
        default="yolov8n.pt",
        help="Model YOLO tong quat de khoanh vat the khi model rac khong nhan ra",
    )
    parser.add_argument(
        "--fallback-conf",
        type=float,
        default=0.25,
        help="Nguong confidence cho model YOLO tong quat",
    )
    parser.add_argument("--imgsz", type=int, default=640, help="Kich thuoc anh inference")
    parser.add_argument("--device", default="0", help="GPU, vi du 0; hoac cpu")
    args = parser.parse_args()

    weights = args.weights.resolve()
    if not weights.is_file():
        latest_weights = find_latest_weights()
        if latest_weights.is_file() and latest_weights != weights:
            parser.error(
                f"Khong tim thay model: {weights}. Model train moi nhat la "
                f"{latest_weights}; hay bo --weights hoac dung duong dan nay."
            )
        parser.error(
            f"Khong tim thay model: {weights}. "
            "Hay chay train thanh cong truoc hoac truyen --weights duong_dan\\best.pt."
        )
    if not 0 < args.conf <= 1:
        parser.error("--conf phai nam trong khoang (0, 1].")
    if not 0 < args.fallback_conf <= 1:
        parser.error("--fallback-conf phai nam trong khoang (0, 1].")
    if args.imgsz <= 0:
        parser.error("--imgsz phai lon hon 0.")

    try:
        import cv2
        from ultralytics import YOLO
    except ImportError as exc:
        parser.error(f"Thieu thu vien inference: {exc}. Cai bang: pip install ultralytics")

    try:
        model = YOLO(str(weights))
        capture, frame, backend = open_camera(cv2, args.camera)
        fallback_model = None
        mixed_detection = None
        mixed_detection_expires_at = 0
        print(f"Model: {weights}")
        print(
            f"Camera {args.camera} ({backend}) | device={args.device} | "
            "nhan U de khoanh va phan loai vat the, Q de thoat"
        )
        status_message = ""
        while True:
            result = model.predict(
                source=frame,
                conf=args.conf,
                imgsz=args.imgsz,
                device=args.device,
                verbose=False,
            )[0]
            display_frame = result.plot()
            if mixed_detection and time.monotonic() < mixed_detection_expires_at:
                draw_mixed_detection(cv2, display_frame, mixed_detection)
            elif mixed_detection:
                mixed_detection = None
            if status_message:
                cv2.putText(display_frame, status_message, (12, 28),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 0), 2)
            cv2.imshow("YOLOv8 - nhan dien camera", display_frame)
            key = cv2.waitKey(1) & 0xFF
            if key == ord("q"):
                break
            if key in (ord("u"), ord("U")):
                waste_code, confidence = detected_waste(result)
                if waste_code is not None:
                    status_message = f"Nhan dien: {waste_code}"
                    print(f"Nhận diện: {waste_code} ({confidence:.2f})")
                else:
                    if fallback_model is None:
                        print(
                            "Đang tải model YOLO tổng quát để tìm box "
                            f"({args.fallback_weights})..."
                        )
                        fallback_model = YOLO(args.fallback_weights)
                    fallback_result = fallback_model.predict(
                        source=frame,
                        conf=args.fallback_conf,
                        imgsz=args.imgsz,
                        device=args.device,
                        verbose=False,
                    )[0]
                    mixed_detection = mixed_waste_detection(fallback_result)
                    if mixed_detection is None:
                        status_message = "Khong tim thay vat the"
                        print(
                            "Không tìm thấy box cho vật thể. Model tổng quát "
                            "cũng không nhận diện được món này."
                        )
                    else:
                        _, generic_label, generic_confidence = mixed_detection
                        mixed_detection_expires_at = time.monotonic() + 3
                        status_message = "RAC TONG HOP"
                        print(
                            f"Phân loại: Rác tổng hợp | box: {generic_label} "
                            f"({generic_confidence:.2f})"
                        )
            success, next_frame = capture.read()
            if not success or next_frame is None:
                print("Mat frame camera; hay dong va mo lai chuong trinh.")
                break
            frame = next_frame
    except KeyboardInterrupt:
        print("\nDa dung nhan dien.")
    except RuntimeError as exc:
        parser.error(str(exc))
    finally:
        if "capture" in locals():
            capture.release()
            cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
