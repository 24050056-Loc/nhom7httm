"""Run a trained YOLO detector on a local webcam.

From the phan-loai-rac directory:
    python webcam_detect.py --device 0
"""
import argparse
from pathlib import Path
import time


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
        print(f"Model: {weights}")
        print(
            f"Camera {args.camera} ({backend}) | device={args.device} | "
            "nhan Q de thoat"
        )
        while True:
            result = model.predict(
                source=frame,
                conf=args.conf,
                imgsz=args.imgsz,
                device=args.device,
                verbose=False,
            )[0]
            cv2.imshow("YOLOv8 - nhan dien camera", result.plot())
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break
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
