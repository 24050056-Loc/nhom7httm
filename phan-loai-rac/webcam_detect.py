"""Run a trained YOLO detector on a local webcam.

From the phan-loai-rac directory:
    python webcam_detect.py --device 0
"""
import argparse
from pathlib import Path
import threading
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
    parser.add_argument("--device", default=None, help="Thiết bị inference: cpu hoặc chỉ số GPU (mặc định tự chọn)")
    parser.add_argument("--mqtt", action="store_true", help="Nghe MQTT /trigger va gui ket qua len /result")
    parser.add_argument("--mqtt-broker", default="broker.emqx.io", help="MQTT broker host")
    parser.add_argument("--mqtt-port", type=int, default=1883, help="MQTT TCP port")
    parser.add_argument("--mqtt-root", default="phanloairac", help="Topic goc giong ESP32")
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
        import torch
        from ultralytics import YOLO
    except ImportError as exc:
        parser.error(f"Thieu thu vien inference: {exc}. Cai bang: pip install ultralytics torch")

    device = args.device or "0"
    if device != "cpu" and not torch.cuda.is_available():
        print(f"CUDA khong kha dung; chuyen tu device={device} sang CPU.")
        device = "cpu"

    try:
        import tkinter  # noqa: F401
        from PIL import Image, ImageTk
    except ImportError as exc:
        parser.error(
            f"Thieu thu vien hien thi webcam: {exc}. Cai Pillow bang: "
            "python -m pip install Pillow"
        )

    try:
        model = YOLO(str(weights))
        capture, frame, backend = open_camera(cv2, args.camera)
        fallback_model = None
        mixed_detection = None
        mixed_detection_expires_at = 0
        mqtt_client = None
        trigger_event = threading.Event()
        stop_event = threading.Event()
        display_frame_lock = threading.Lock()
        display_frame = None
        result = None
        key_pressed = None
        mqtt_result_topic = f"{args.mqtt_root.strip().strip('/')}/result"
        print(f"Model: {weights}")
        print(f"Camera {args.camera} ({backend}) | device={device} | dung cua so webcam de xem va nhan U de phan loai, Q de thoat")
        status_message = ""

        import tkinter as tk

        root = tk.Tk()
        root.title("YOLOv8 - nhan dien camera")
        image_label = tk.Label(root)
        image_label.pack()

        def on_key_press(event):
            nonlocal key_pressed
            key_pressed = event.keysym.lower()

        root.bind("<KeyPress>", on_key_press)

        def close_window():
            stop_event.set()
            root.destroy()

        root.protocol("WM_DELETE_WINDOW", close_window)

        def refresh_window():
            nonlocal display_frame
            if stop_event.is_set():
                return
            with display_frame_lock:
                current_frame = None if display_frame is None else display_frame.copy()
            if current_frame is not None:
                rgb_frame = cv2.cvtColor(current_frame, cv2.COLOR_BGR2RGB)
                photo = ImageTk.PhotoImage(Image.fromarray(rgb_frame))
                image_label.configure(image=photo)
                image_label.image = photo
            root.after(30, refresh_window)

        root.after(0, refresh_window)

        if args.mqtt:
            try:
                import paho.mqtt.client as mqtt
            except ImportError as exc:
                parser.error(f"Thieu paho-mqtt de ket noi MQTT: {exc}. Cai bang: python -m pip install paho-mqtt")

            mqtt_root = args.mqtt_root.strip().strip("/")
            trigger_topic = f"{mqtt_root}/trigger"
            mqtt_result_topic = f"{mqtt_root}/result"

            if hasattr(mqtt, "CallbackAPIVersion"):
                mqtt_client = mqtt.Client(
                    mqtt.CallbackAPIVersion.VERSION2,
                    client_id=f"ecosort-camera-{int(time.time())}",
                )
            else:
                mqtt_client = mqtt.Client(client_id=f"ecosort-camera-{int(time.time())}")

            def on_mqtt_connect(client, userdata, flags, reason_code, properties=None):
                if str(reason_code) == "Success" or str(reason_code) == "0":
                    client.subscribe(trigger_topic, qos=1)
                    print(f"[MQTT] Da ket noi {args.mqtt_broker}:{args.mqtt_port}, subscribe {trigger_topic}")
                else:
                    print(f"[MQTT] Broker tu choi ket noi: {reason_code}")

            def on_mqtt_message(client, userdata, message):
                command = message.payload.decode("utf-8", errors="replace").strip().upper()
                if message.topic == trigger_topic and command == "DETECT":
                    trigger_event.set()

            mqtt_client.on_connect = on_mqtt_connect
            mqtt_client.on_message = on_mqtt_message
            try:
                mqtt_client.connect(args.mqtt_broker, args.mqtt_port, keepalive=30)
                mqtt_client.loop_start()
            except Exception as exc:
                parser.error(f"Khong ket noi duoc MQTT broker: {exc}")

        def classify_and_publish(source_name):
            nonlocal fallback_model, mixed_detection, mixed_detection_expires_at, status_message
            waste_code, confidence = detected_waste(result)
            if waste_code is not None:
                status_message = f"Nhan dien: {waste_code}"
                print(f"[{source_name}] Nhan dien: {waste_code} ({confidence:.2f})")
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
                    device=device,
                    verbose=False,
                )[0]
                mixed_detection = mixed_waste_detection(fallback_result)
                if mixed_detection is None:
                    status_message = "RAC TONG HOP"
                    print("Không tìm thấy box; chuyển vật vào rổ Khác theo mặc định an toàn.")
                else:
                    _, generic_label, generic_confidence = mixed_detection
                    mixed_detection_expires_at = time.monotonic() + 3
                    status_message = "RAC TONG HOP"
                    print(
                        f"[{source_name}] Phan loai: khac | box: {generic_label} "
                        f"({generic_confidence:.2f})"
                    )
                waste_code = "khac"

            if mqtt_client is not None:
                info = mqtt_client.publish(mqtt_result_topic, waste_code, qos=1, retain=False)
                if info.rc == 0:
                    print(f"[MQTT TX] {mqtt_result_topic} <- {waste_code}")
                else:
                    print(f"[MQTT] Chua gui duoc ket qua (rc={info.rc})")

        def process_camera():
            nonlocal frame, display_frame, mixed_detection
            nonlocal mixed_detection_expires_at, status_message
            while not stop_event.is_set():
                success, next_frame = capture.read()
                if not success or next_frame is None:
                    print("Mat frame camera; hay dong va mo lai chuong trinh.")
                    stop_event.set()
                    root.after(0, close_window)
                    return
                frame = next_frame
                result = model.predict(
                    source=frame,
                    conf=args.conf,
                    imgsz=args.imgsz,
                    device=device,
                    verbose=False,
                )[0]
                rendered = result.plot()
                if mixed_detection and time.monotonic() < mixed_detection_expires_at:
                    draw_mixed_detection(cv2, rendered, mixed_detection)
                elif mixed_detection:
                    mixed_detection = None
                if status_message:
                    cv2.putText(rendered, status_message, (12, 28),
                                cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 0), 2)
                with display_frame_lock:
                    display_frame = rendered

        camera_thread = threading.Thread(target=process_camera, daemon=True)
        camera_thread.start()
        try:
            while not stop_event.is_set():
                if trigger_event.is_set():
                    trigger_event.clear()
                    classify_and_publish("MQTT DETECT")
                if key_pressed == "q":
                    break
                if key_pressed == "u":
                    key_pressed = None
                    classify_and_publish("BAN PHIM U")
                root.update()
                time.sleep(0.01)
        except tk.TclError:
            stop_event.set()
        finally:
            stop_event.set()
            camera_thread.join(timeout=2)
    except KeyboardInterrupt:
        print("\nDa dung nhan dien.")
    except RuntimeError as exc:
        parser.error(str(exc))
    finally:
        if "capture" in locals():
            capture.release()
        if "root" in locals():
            try:
                root.destroy()
            except Exception:
                pass
        if "mqtt_client" in locals() and mqtt_client is not None:
            mqtt_client.loop_stop()
            mqtt_client.disconnect()


if __name__ == "__main__":
    main()
