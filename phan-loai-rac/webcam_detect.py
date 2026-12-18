"""Run a trained YOLO detector on a local webcam.

From the phan-loai-rac directory:
    python webcam_detect.py --device 0
"""
import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import queue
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
DEFAULT_MQTT_ROOT = "phanloairac"
MIN_DETECTION_CONFIDENCE = 0.25
DEFAULT_CONFIDENCE_THRESHOLD = 0.75
MIN_INFERENCE_CONFIDENCE = 0.001
CAMERA_TRIGGER_TIMEOUT = 3.5
MIXED_GRACE_SECONDS = 0.45
DETECTION_CONFIRMATIONS = 5
STREAM_FPS = 30
STREAM_UPDATE_INTERVAL = 1 / STREAM_FPS
DEFAULT_ROI_BOUNDS = (0.24, 0.26, 0.83, 0.98)
ROI_CONFIG_PATH = Path(__file__).resolve().with_name("roi_config.json")


class LatestFrame:
    def __init__(self):
        self.condition = threading.Condition()
        self.jpeg = None
        self.version = 0

    def update(self, jpeg):
        with self.condition:
            self.jpeg = jpeg
            self.version += 1
            self.condition.notify_all()

    def wait_for_update(self, version):
        with self.condition:
            self.condition.wait_for(lambda: self.version > version, timeout=1)
            if self.version <= version:
                return None, version
            return self.jpeg, self.version


def create_stream_server(frame_buffer, host, port):
    class StreamHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.split("?", 1)[0] != "/stream":
                self.send_error(404)
                return

            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            self.end_headers()

            version = 0
            try:
                while True:
                    jpeg, version = frame_buffer.wait_for_update(version)
                    if jpeg is None:
                        continue
                    self.wfile.write(
                        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                        + str(len(jpeg)).encode("ascii")
                        + b"\r\n\r\n"
                        + jpeg
                        + b"\r\n"
                    )
                    self.wfile.flush()
            except OSError:
                pass

        def log_message(self, _format, *_args):
            return

    server = ThreadingHTTPServer((host, port), StreamHandler)
    server.daemon_threads = True
    return server


def parse_camera_selection(message):
    """Return a valid camera index from a CAMERA:n command, otherwise None."""
    command = str(message).strip().upper()
    if not command.startswith("CAMERA:"):
        return None
    try:
        camera = int(command.split(":", 1)[1])
    except ValueError:
        return None
    return camera if camera in (0, 1) else None


def is_detection_trigger(topic, payload):
    return topic.endswith("/trigger") and str(payload).strip().upper() == "DETECT"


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
        if hasattr(capture, "set") and hasattr(cv2, "CAP_PROP_BUFFERSIZE"):
            capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)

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


def detected_waste(result, confidence_threshold=DEFAULT_CONFIDENCE_THRESHOLD):
    """Return a supported class only when confidence exceeds the model threshold."""
    boxes = result.boxes
    if boxes is None or len(boxes) == 0:
        return None, None

    confidence_index = int(boxes.conf.argmax().item())
    class_id = int(boxes.cls[confidence_index].item())
    confidence = float(boxes.conf[confidence_index].item())
    if confidence <= confidence_threshold:
        return None, confidence
    names = result.names
    try:
        class_name = names[class_id] if isinstance(names, (list, tuple)) else names[class_id]
    except (IndexError, KeyError, TypeError):
        return None, confidence
    code = CLASS_TO_WASTE_CODE.get(str(class_name).strip().casefold())
    return code, confidence


def classify_detection(result, confidence_threshold=DEFAULT_CONFIDENCE_THRESHOLD):
    boxes = result.boxes
    if boxes is None or len(boxes) == 0:
        return None, None
    waste_code, confidence = detected_waste(result, confidence_threshold)
    if confidence is None or confidence < MIN_DETECTION_CONFIDENCE:
        return None, confidence
    if confidence <= confidence_threshold:
        return "khac", confidence
    return waste_code or "khac", confidence


def update_detection_streak(previous_label, streak, label):
    """Return the current label and consecutive confirmation count."""
    if label is None:
        return None, 0
    if label == previous_label:
        return label, streak + 1
    return label, 1


def default_roi(frame):
    return roi_from_bounds(DEFAULT_ROI_BOUNDS, frame)


def roi_from_bounds(bounds, frame):
    height, width = frame.shape[:2]
    left_ratio, top_ratio, right_ratio, bottom_ratio = bounds
    left = round(width * left_ratio)
    top = round(height * top_ratio)
    right = round(width * right_ratio)
    bottom = round(height * bottom_ratio)
    return left, top, max(1, right - left), max(1, bottom - top)


def load_roi_config(config_path, frame):
    if not config_path.exists():
        return default_roi(frame)
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
        bounds = tuple(float(config[key]) for key in ("left", "top", "right", "bottom"))
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        raise RuntimeError(f"Khong doc duoc cau hinh ROI {config_path}: {exc}") from exc
    if not (
        0 <= bounds[0] < bounds[2] <= 1
        and 0 <= bounds[1] < bounds[3] <= 1
    ):
        raise RuntimeError(f"Cau hinh ROI khong hop le trong {config_path}.")
    return roi_from_bounds(bounds, frame)


def save_roi_config(config_path, roi, frame):
    height, width = frame.shape[:2]
    x, y, roi_width, roi_height = roi
    bounds = {
        "left": x / width,
        "top": y / height,
        "right": (x + roi_width) / width,
        "bottom": (y + roi_height) / height,
    }
    config_path.write_text(json.dumps(bounds, indent=2), encoding="utf-8")


class RoiEditor:
    SAVE_BUTTON = (12, 44, 148, 84)

    def __init__(self, cv2, roi, frame):
        self.cv2 = cv2
        self.frame_height, self.frame_width = frame.shape[:2]
        self.roi = roi
        self.saved_roi = roi
        self.drag_offset = None
        self.save_button_pressed = False
        self.save_requested = False

    def update_frame(self, frame, roi):
        self.frame_height, self.frame_width = frame.shape[:2]
        self.roi = roi
        self.saved_roi = roi
        self.drag_offset = None
        self.save_button_pressed = False
        self.save_requested = False

    def handle_mouse(self, event, x, y, _flags, _param):
        button_left, button_top, button_right, button_bottom = self.SAVE_BUTTON
        if event == self.cv2.EVENT_LBUTTONDOWN:
            if button_left <= x <= button_right and button_top <= y <= button_bottom:
                self.save_button_pressed = True
                return
            roi_x, roi_y, roi_width, roi_height = self.roi
            if roi_x <= x <= roi_x + roi_width and roi_y <= y <= roi_y + roi_height:
                self.drag_offset = (x - roi_x, y - roi_y)
        elif event == self.cv2.EVENT_MOUSEMOVE and self.drag_offset is not None:
            offset_x, offset_y = self.drag_offset
            roi_x, roi_y, roi_width, roi_height = self.roi
            new_x = max(0, min(self.frame_width - roi_width, x - offset_x))
            new_y = max(0, min(self.frame_height - roi_height, y - offset_y))
            self.roi = (new_x, new_y, roi_width, roi_height)
        elif event == self.cv2.EVENT_LBUTTONUP:
            if self.save_button_pressed:
                self.save_requested = (
                    button_left <= x <= button_right
                    and button_top <= y <= button_bottom
                )
            self.save_button_pressed = False
            self.drag_offset = None

    def consume_save_request(self):
        requested = self.save_requested
        self.save_requested = False
        return requested

    def mark_saved(self):
        self.saved_roi = self.roi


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


def camera_status(client, topic_root, camera, online, recognition):
    if client is None or not client.is_connected():
        return
    payload = {
        "camera": camera,
        "online": online,
        "recognition": recognition,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    return client.publish(f"{topic_root.rstrip('/')}/camera", json.dumps(payload), qos=1, retain=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--weights",
        type=Path,
        default=find_latest_weights(),
        help="Duong dan toi best.pt (mac dinh: run YOLO moi nhat)",
    )
    parser.add_argument("--camera", type=int, choices=(0, 1), default=0, help="Camera ban dau (mac dinh 0; HMI co the chuyen camera)")
    parser.add_argument(
        "--conf",
        type=float,
        default=DEFAULT_CONFIDENCE_THRESHOLD,
        help="Nguong nhan lop model (> nguong); 0.25 den nguong la rac tong hop, duoi 0.25 bo qua (mac dinh 0.75)",
    )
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
    parser.add_argument(
        "--broker",
        "--mqtt-broker",
        dest="broker",
        default="broker.emqx.io",
        help="MQTT broker host",
    )
    parser.add_argument("--port", "--mqtt-port", dest="port", type=int, default=1883, help="Cong MQTT TCP")
    parser.add_argument(
        "--topic-root",
        "--mqtt-root",
        dest="topic_root",
        default=DEFAULT_MQTT_ROOT,
        help="Topic goc dung chung voi HMI va ESP32",
    )
    parser.add_argument("--stream-host", default="127.0.0.1", help="Dia chi phat luong video (mac dinh chi may nay)")
    parser.add_argument("--stream-port", type=int, default=8766, help="Cong phat luong video cho HMI")
    parser.add_argument(
        "--headless",
        action="store_true",
        help="Khong mo cua so OpenCV; van phat video va nhan dien qua luong HMI",
    )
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
    if not MIN_DETECTION_CONFIDENCE <= args.conf <= 1:
        parser.error("--conf phai nam trong khoang [0.25, 1].")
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
        import paho.mqtt.client as mqtt
    except ImportError:
        parser.error("Thieu thu vien MQTT: cai bang pip install paho-mqtt")

    messages = queue.Queue()
    selected_camera = args.camera
    callback_api = getattr(mqtt, "CallbackAPIVersion", None)
    if callback_api is None:
        client = mqtt.Client(client_id=f"ecosort-camera-{int(time.time())}")
    else:
        client = mqtt.Client(
            callback_api_version=callback_api.VERSION2,
            client_id=f"ecosort-camera-{int(time.time())}",
        )

    def on_connect(mqtt_client, _userdata, _flags, result_code, _properties=None):
        if getattr(result_code, "value", result_code) != 0:
            print(f"MQTT ket noi that bai: ma {result_code}")
            return
        root = args.topic_root.rstrip("/")
        mqtt_client.subscribe([(f"{root}/trigger", 1), (f"{root}/command", 1)])
        print(
            f"MQTT da ket noi; cho trigger tai {root}/trigger, "
            f"topic goc {root}"
        )
        camera_status(mqtt_client, args.topic_root, selected_camera, True, "waiting_for_trigger")

    def on_message(_mqtt_client, _userdata, message):
        messages.put((message.topic, message.payload.decode("utf-8", errors="replace")))

    client.on_connect = on_connect
    client.on_message = on_message

    mqtt_started = False
    stream_server = None
    frame_buffer = LatestFrame()
    try:
        capture, frame, backend = open_camera(cv2, selected_camera)
        roi = load_roi_config(ROI_CONFIG_PATH, frame)
        roi_editor = RoiEditor(cv2, roi, frame)
        stream_server = create_stream_server(frame_buffer, args.stream_host, args.stream_port)
        threading.Thread(target=stream_server.serve_forever, daemon=True).start()
        print(f"Luan camera cho HMI: http://{args.stream_host}:{args.stream_port}/stream")
        model = YOLO(str(weights))
        # Warm up YOLO once at startup to eliminate 1-3s lag on the first DETECT trigger.
        try:
            import numpy as np
            model.predict(
                source=np.zeros((256, 256, 3), dtype=np.uint8),
                imgsz=args.imgsz,
                device=args.device,
                max_det=1,
                verbose=False,
            )
        except Exception:
            pass
        client.connect_async(args.broker, args.port, keepalive=30)
        client.loop_start()
        mqtt_started = True
        print(f"Model: {weights}")
        print(
            f"Camera {selected_camera} ({backend}) | device={args.device} | "
            "cho trigger tu cam bien; nhan dien trong toi da "
            f"{CAMERA_TRIGGER_TIMEOUT:g}s sau trigger; nhan Q de thoat"
        )
        camera_status(client, args.topic_root, selected_camera, True, "waiting_for_trigger")
        last_stream_update = 0
        detection_deadline = None
        detection_started_at = None
        pending_mixed_result = None
        detection_label = None
        detection_streak = 0
        window_name = "YOLOv8 - nhan dien camera"
        gui_enabled = not args.headless
        if gui_enabled:
            try:
                cv2.namedWindow(window_name)
                cv2.setMouseCallback(window_name, roi_editor.handle_mouse)
            except cv2.error as exc:
                gui_enabled = False
                print(f"[CAMERA] OpenCV khong co GUI; chuyen sang headless: {exc}")
        while True:
            while True:
                try:
                    topic, payload = messages.get_nowait()
                except queue.Empty:
                    break
                if is_detection_trigger(topic, payload):
                    detection_started_at = time.monotonic()
                    detection_deadline = detection_started_at + CAMERA_TRIGGER_TIMEOUT
                    pending_mixed_result = None
                    # Drop buffered pre-stop frames so inference runs on a fresh frame.
                    if hasattr(capture, "grab"):
                        for _ in range(2):
                            capture.grab()
                    detection_label = None
                    detection_streak = 0
                    print(
                        f"[CAMERA] Nhan DETECT; bat dau nhan dien trong "
                        f"{CAMERA_TRIGGER_TIMEOUT:g}s."
                    )
                    camera_status(client, args.topic_root, selected_camera, True, "detecting")
                    continue
                requested_camera = parse_camera_selection(payload) if topic.endswith("/command") else None
                if requested_camera is None:
                    continue
                if requested_camera != selected_camera:
                    try:
                        new_capture, new_frame, new_backend = open_camera(cv2, requested_camera)
                    except RuntimeError as exc:
                        print(f"Khong mo duoc camera {requested_camera}: {exc}")
                        camera_status(client, args.topic_root, requested_camera, False, "detecting")
                        continue
                    capture.release()
                    capture, frame = new_capture, new_frame
                    selected_camera, backend = requested_camera, new_backend
                    roi = load_roi_config(ROI_CONFIG_PATH, frame)
                    roi_editor.update_frame(frame, roi)
                    print(f"Da chuyen sang camera {selected_camera} ({backend})")
                    camera_status(
                        client,
                        args.topic_root,
                        selected_camera,
                        True,
                        "detecting" if detection_deadline is not None else "waiting_for_trigger",
                    )

            success, next_frame = capture.read()
            if not success or next_frame is None:
                print(f"Mat frame camera {selected_camera}; hay kiem tra ket noi camera.")
                camera_status(client, args.topic_root, selected_camera, False, "waiting")
                break
            frame = next_frame
            roi = roi_editor.roi
            roi_x, roi_y, roi_width, roi_height = roi
            roi_bounds = (roi_x, roi_y, roi_width, roi_height)
            now = time.monotonic()
            result = None
            label = None
            confidence = None
            published = False
            detection_active = detection_deadline is not None
            if detection_active:
                inference_frame = frame[roi_y:roi_y + roi_height, roi_x:roi_x + roi_width]
                result = model.predict(
                    source=inference_frame,
                    conf=min(args.conf, MIN_INFERENCE_CONFIDENCE),
                    imgsz=args.imgsz,
                    device=args.device,
                    max_det=1,
                    verbose=False,
                )[0]
                label, confidence = classify_detection(result, args.conf)
                detection_label, detection_streak = update_detection_streak(
                    detection_label,
                    detection_streak,
                    label,
                )
                now = time.monotonic()
                if label == "khac":
                    pending_mixed_result = (result, confidence)
                    if detection_started_at is not None and (now - detection_started_at) < MIXED_GRACE_SECONDS:
                        label = None
                if now >= detection_deadline:
                    print(
                        "[CAMERA] Het 3.5s khong co 5 lan nhan dien lien tiep; "
                        "gui rac tong hop."
                    )
                    label = "khac"
                    confidence = None
                    if pending_mixed_result is not None:
                        result, confidence = pending_mixed_result
                    detection_deadline = None
                    detection_started_at = None
                    pending_mixed_result = None
                    detection_label = None
                    detection_streak = 0
                elif detection_streak < DETECTION_CONFIRMATIONS:
                    label = None
                elif label is not None:
                    publish_info = client.publish(
                        f"{args.topic_root.rstrip('/')}/result",
                        label,
                        qos=1,
                        retain=False,
                    )
                    if publish_info.rc != mqtt.MQTT_ERR_SUCCESS:
                        print(
                            f"[MQTT] Gui ket qua {label} that bai "
                            f"(ma {publish_info.rc}); se thu lai trong trigger nay."
                        )
                    else:
                        print(
                            f"Nhan dien: {label}"
                            + (f" ({confidence:.2f})" if confidence is not None else "")
                        )
                        detection_deadline = None
                        detection_started_at = None
                        pending_mixed_result = None
                        detection_label = None
                        detection_streak = 0
                        camera_status(
                            client,
                            args.topic_root,
                            selected_camera,
                            True,
                            "waiting_for_trigger",
                        )
                    published = True
                if label == "khac" and detection_deadline is None:
                    if not published:
                        publish_info = client.publish(
                            f"{args.topic_root.rstrip('/')}/result",
                            "khac",
                            qos=1,
                            retain=False,
                        )
                        if publish_info.rc != mqtt.MQTT_ERR_SUCCESS:
                            print(
                                "[MQTT] Gui ket qua rac tong hop that bai "
                                f"(ma {publish_info.rc})."
                            )
                        else:
                            print("Nhan dien: khac (rac tong hop)")
                            camera_status(
                                client,
                                args.topic_root,
                                selected_camera,
                                True,
                                "waiting_for_trigger",
                            )
            display_frame = frame.copy()
            if label is None:
                cv2.putText(
                    display_frame,
                    "DANG TIM VAT TRONG ROI" if detection_deadline is not None else "CHO TIN HIEU TIEM CAN",
                    (12, 28),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.65,
                    (255, 255, 255),
                    2,
                )
            elif label != "khac":
                annotated = result.plot()
                if roi_bounds:
                    roi_x, roi_y, roi_width, roi_height = roi_bounds
                    display_frame[roi_y:roi_y + roi_height, roi_x:roi_x + roi_width] = annotated
                else:
                    display_frame = annotated
            else:
                detection = mixed_waste_detection(result)
                detection_frame = (
                    display_frame[roi_y:roi_y + roi_height, roi_x:roi_x + roi_width]
                    if roi_bounds
                    else display_frame
                )
                if detection:
                    draw_mixed_detection(cv2, detection_frame, detection)
                else:
                    cv2.putText(
                        detection_frame,
                        "RAC TONG HOP",
                        (12, 28),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.65,
                        (0, 0, 255),
                        2,
                    )
            cv2.rectangle(
                display_frame,
                (roi_x, roi_y),
                (roi_x + roi_width, roi_y + roi_height),
                (0, 255, 255),
                2,
            )
            cv2.putText(
                display_frame,
                "KEO BOX DE DI CHUYEN",
                (roi_x, max(roi_y - 10, 20)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                (0, 255, 255),
                2,
            )
            button_left, button_top, button_right, button_bottom = RoiEditor.SAVE_BUTTON
            button_color = (0, 180, 0) if roi_editor.roi == roi_editor.saved_roi else (0, 140, 255)
            cv2.rectangle(
                display_frame,
                (button_left, button_top),
                (button_right, button_bottom),
                button_color,
                -1,
            )
            cv2.putText(
                display_frame,
                "LUU BOX",
                (button_left + 24, button_bottom - 12),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.65,
                (255, 255, 255),
                2,
            )
            if now - last_stream_update >= STREAM_UPDATE_INTERVAL:
                encoded, jpeg = cv2.imencode(".jpg", display_frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
                if encoded:
                    frame_buffer.update(jpeg.tobytes())
                    last_stream_update = now
            key = -1
            if gui_enabled:
                try:
                    cv2.imshow(window_name, display_frame)
                    key = cv2.waitKey(1) & 0xFF
                except cv2.error as exc:
                    gui_enabled = False
                    print(f"[CAMERA] Khong the hien thi OpenCV; chuyen sang headless: {exc}")
            if roi_editor.consume_save_request():
                try:
                    save_roi_config(ROI_CONFIG_PATH, roi_editor.roi, frame)
                except OSError as exc:
                    print(f"Luu ROI that bai: {exc}")
                else:
                    roi_editor.mark_saved()
                    print(f"Da luu ROI vao {ROI_CONFIG_PATH}")
            if key == ord("q"):
                break
    except KeyboardInterrupt:
        print("\nDa dung nhan dien.")
    except RuntimeError as exc:
        parser.error(str(exc))
    finally:
        if stream_server is not None:
            stream_server.shutdown()
            stream_server.server_close()
        if "capture" in locals():
            capture.release()
            try:
                cv2.destroyAllWindows()
            except cv2.error:
                pass
        if client.is_connected():
            status = camera_status(client, args.topic_root, selected_camera, False, "offline")
            if status is not None:
                status.wait_for_publish(timeout=2)
        client.disconnect()
        if mqtt_started:
            client.loop_stop()


if __name__ == "__main__":
    main()
