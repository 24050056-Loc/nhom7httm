"""Local web app for drawing YOLO boxes and optionally using a YOLO detector.

Example:
    python web_labeler.py --images dataset
    python web_labeler.py --images data/images/train --labels data/labels/train --model best.pt
"""
import argparse
import json
import mimetypes
import os
from pathlib import Path
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import webbrowser

from PIL import Image

from yolo_labeler import (
    DEFAULT_CLASSES,
    IMAGE_EXTENSIONS,
    Box,
    box_to_yolo,
    default_labels_dir,
    parse_yolo_labels,
    serialize_yolo_labels,
)


MAX_REQUEST_BYTES = 2 * 1024 * 1024


def validate_boxes(boxes, class_count):
    if not isinstance(boxes, list):
        raise ValueError("Danh sach boxes khong hop le.")
    parsed = []
    for box in boxes:
        if not isinstance(box, dict):
            raise ValueError("Moi bounding box phai la object.")
        class_id = box.get("class_id")
        if type(class_id) is not int:
            raise ValueError("class_id phai la so nguyen.")
        coordinates = [box.get(key) for key in ("x_center", "y_center", "width", "height")]
        if any(type(value) not in (int, float) for value in coordinates):
            raise ValueError("Toa do bounding box phai la so.")
        parsed.append(Box(class_id, *coordinates))
    serialized = serialize_yolo_labels(parsed)
    parse_yolo_labels(serialized, class_count)
    return serialized


class LabelerHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, images_dir, labels_dir, classes, detector):
        self.images_dir = images_dir.resolve()
        self.labels_dir = labels_dir.resolve()
        self.classes = tuple(classes)
        self.detector = detector
        self.detector_lock = threading.Lock()
        super().__init__(address, LabelerRequestHandler)

    def dataset_yaml_path(self):
        if self.images_dir.name.lower() == "images":
            dataset_root = self.images_dir.parent
            images_root = self.images_dir
            expected_labels = dataset_root / "labels"
        elif self.images_dir.parent.name.lower() == "images" and self.images_dir.name.lower() in {
            "train", "val", "test"
        }:
            dataset_root = self.images_dir.parent.parent
            images_root = self.images_dir.parent
            expected_labels = dataset_root / "labels" / self.images_dir.name
        else:
            return None
        if self.labels_dir != expected_labels:
            return None
        if not (images_root / "train").is_dir() or not (images_root / "val").is_dir():
            return None
        return dataset_root / "data.yaml"


class LabelerRequestHandler(BaseHTTPRequestHandler):
    server: LabelerHTTPServer

    def log_message(self, format_string, *args):
        print(f"{self.address_string()} - {format_string % args}")

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("Content-Length khong hop le.") from exc
        if length <= 0 or length > MAX_REQUEST_BYTES:
            raise ValueError("Kich thuoc yeu cau khong hop le.")
        try:
            payload = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ValueError("Du lieu JSON khong hop le.") from exc
        if not isinstance(payload, dict):
            raise ValueError("Du lieu JSON phai la object.")
        return payload

    def _image_path(self, relative_path):
        if not isinstance(relative_path, str) or not relative_path:
            raise ValueError("Thieu duong dan anh.")
        candidate = (self.server.images_dir / Path(relative_path)).resolve()
        try:
            candidate.relative_to(self.server.images_dir)
        except ValueError as exc:
            raise ValueError("Duong dan anh khong hop le.") from exc
        if candidate.suffix.lower() not in IMAGE_EXTENSIONS:
            raise ValueError("Dinh dang anh khong duoc ho tro.")
        if not candidate.is_file():
            raise FileNotFoundError("Khong tim thay anh.")
        return candidate

    def _label_path(self, relative_path):
        return (self.server.labels_dir / Path(relative_path)).with_suffix(".txt")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path in {"/", "/index.html"}:
            self._serve_html()
            return
        if parsed.path == "/api/config":
            yaml_path = self.server.dataset_yaml_path()
            self._send_json({
                "classes": self.server.classes,
                "model_available": self.server.detector is not None,
                "images_dir": str(self.server.images_dir),
                "labels_dir": str(self.server.labels_dir),
                "yaml_available": yaml_path is not None,
                "yaml_exists": yaml_path.exists() if yaml_path else False,
            })
            return
        if parsed.path == "/api/images":
            images = sorted(
                (
                    path for path in self.server.images_dir.rglob("*")
                    if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
                ),
                key=lambda path: str(path).casefold(),
            )
            self._send_json([
                {
                    "path": path.relative_to(self.server.images_dir).as_posix(),
                    "name": path.name,
                }
                for path in images
            ])
            return
        query = parse_qs(parsed.query)
        relative_path = query.get("path", [None])[0]
        if parsed.path == "/api/image":
            self._send_image(relative_path)
        elif parsed.path == "/api/labels":
            self._send_labels(relative_path)
        else:
            self._send_json({"error": "Khong tim thay endpoint."}, 404)

    def _serve_html(self):
        html_path = Path(__file__).with_name("yolo_labeler.html")
        try:
            body = html_path.read_bytes()
        except OSError as exc:
            self._send_json({"error": f"Khong doc duoc trang HTML: {exc}"}, 500)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_image(self, relative_path):
        try:
            image_path = self._image_path(relative_path)
            body = image_path.read_bytes()
        except ValueError as exc:
            self._send_json({"error": str(exc)}, 400)
        except FileNotFoundError as exc:
            self._send_json({"error": str(exc)}, 404)
        except OSError as exc:
            self._send_json({"error": f"Khong the truy cap file: {exc}"}, 500)
        except (RuntimeError, TypeError, AttributeError, IndexError) as exc:
            self._send_json({"error": f"Loi xu ly model/du lieu: {exc}"}, 500)
            return
        except OSError as exc:
            self._send_json({"error": str(exc)}, 404)
            return
        content_type = mimetypes.guess_type(image_path.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_labels(self, relative_path):
        try:
            self._image_path(relative_path)
            label_path = self._label_path(relative_path)
            if label_path.exists():
                boxes = parse_yolo_labels(
                    label_path.read_text(encoding="utf-8"), len(self.server.classes)
                )
            else:
                boxes = []
        except (OSError, ValueError) as exc:
            self._send_json({"error": f"Khong doc duoc nhan: {exc}"}, 400)
            return
        self._send_json({"boxes": [box.__dict__ for box in boxes], "saved": label_path.exists()})

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            payload = self._read_json()
            if parsed.path == "/api/save":
                self._save_labels(payload)
            elif parsed.path == "/api/predict":
                self._predict(payload)
            elif parsed.path == "/api/create-data-yaml":
                self._create_data_yaml()
            else:
                self._send_json({"error": "Khong tim thay endpoint."}, 404)
        except ValueError as exc:
            self._send_json({"error": str(exc)}, 400)

    def _save_labels(self, payload):
        relative_path = payload.get("path")
        self._image_path(relative_path)
        text = validate_boxes(payload.get("boxes"), len(self.server.classes))
        label_path = self._label_path(relative_path)
        label_path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = label_path.with_name(label_path.name + ".tmp")
        try:
            temp_path.write_text(text, encoding="utf-8")
            os.replace(temp_path, label_path)
        except OSError:
            if temp_path.exists():
                temp_path.unlink()
            raise
        self._send_json({"saved": True, "label": str(label_path)})

    def _create_data_yaml(self):
        yaml_path = self.server.dataset_yaml_path()
        if yaml_path is None:
            raise ValueError(
                "Tao data.yaml can dung cau truc images/train, images/val va "
                "labels/train, labels/val."
            )
        if yaml_path.exists():
            self._send_json(
                {"error": f"{yaml_path} da ton tai; khong ghi de file cu."}, 409
            )
            return
        dataset_root = yaml_path.parent
        lines = [
            f"path: {json.dumps(str(dataset_root))}",
            "train: images/train",
            "val: images/val",
            "names:",
        ]
        lines.extend(
            f"  {class_id}: {json.dumps(name, ensure_ascii=False)}"
            for class_id, name in enumerate(self.server.classes)
        )
        temp_path = yaml_path.with_name(yaml_path.name + ".tmp")
        try:
            temp_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            os.replace(temp_path, yaml_path)
        except OSError:
            if temp_path.exists():
                temp_path.unlink()
            raise
        self._send_json({"created": True, "path": str(yaml_path)})

    def _predict(self, payload):
        detector = self.server.detector
        if detector is None:
            self._send_json(
                {"error": "Tu nhan dien can mo server voi --model duong_dan\\best.pt."},
                409,
            )
            return

        image_path = self._image_path(payload.get("path"))
        confidence = payload.get("confidence", 0.25)
        if type(confidence) not in (int, float) or not 0.05 <= confidence <= 0.95:
            raise ValueError("confidence phai nam trong khoang 0.05 den 0.95.")

        with self.server.detector_lock:
            results = detector.predict(
                source=str(image_path), conf=float(confidence), verbose=False
            )
        if not results:
            raise ValueError("Model khong tra ve ket qua.")
        result = results[0]
        names = detector.names
        with Image.open(image_path) as image:
            image_width, image_height = image.size
        class_ids = {name.casefold(): index for index, name in enumerate(self.server.classes)}
        boxes = []
        for prediction in result.boxes:
            model_class_id = int(prediction.cls.item())
            model_name = names[model_class_id]
            class_id = class_ids.get(str(model_name).casefold())
            if class_id is None:
                raise ValueError(
                    f"Model co lop '{model_name}' khong co trong --classes "
                    f"{', '.join(self.server.classes)}."
                )
            x1, y1, x2, y2 = prediction.xyxy[0].tolist()
            box = box_to_yolo(
                class_id, x1, y1, x2, y2, image_width, image_height
            )
            boxes.append(box.__dict__)
        self._send_json({"boxes": boxes})


def create_detector(model_path):
    if model_path is None:
        return None
    if not model_path.is_file():
        raise ValueError(f"Khong tim thay file model: {model_path}")
    try:
        from ultralytics import YOLO
    except ImportError as exc:
        raise ValueError(
            "Tu nhan dien can cai Ultralytics: pip install ultralytics"
        ) from exc
    return YOLO(str(model_path))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", required=True, type=Path, help="Thu muc chua anh")
    parser.add_argument("--labels", type=Path, help="Thu muc luu nhan YOLO")
    parser.add_argument("--model", type=Path, help="Model phat hien YOLOv8, vi du best.pt")
    parser.add_argument("--classes", nargs="+", default=list(DEFAULT_CLASSES))
    parser.add_argument("--host", default="127.0.0.1", help="Mac dinh chi truy cap tren may nay")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true", help="Khong tu mo trinh duyet")
    args = parser.parse_args()

    images_dir = args.images.resolve()
    if not images_dir.is_dir():
        parser.error(f"Thu muc anh khong ton tai: {images_dir}")
    if not args.classes or len(set(args.classes)) != len(args.classes):
        parser.error("Danh sach --classes phai co it nhat mot lop duy nhat.")
    if any(not name.strip() or any(char.isspace() for char in name) for name in args.classes):
        parser.error("Ten lop khong duoc rong hoac chua khoang trang.")
    if not 1 <= args.port <= 65535:
        parser.error("--port phai nam trong khoang 1 den 65535.")

    labels_dir = (args.labels or default_labels_dir(images_dir)).resolve()
    try:
        detector = create_detector(args.model.resolve() if args.model else None)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))

    try:
        server = LabelerHTTPServer(
            (args.host, args.port), images_dir, labels_dir, args.classes, detector
        )
    except OSError as exc:
        parser.error(f"Khong mo duoc server: {exc}")

    url = f"http://{args.host}:{args.port}/"
    print(f"Trang gan nhan YOLO: {url}")
    print(f"Anh: {images_dir}")
    print(f"Nhan: {labels_dir}")
    print(f"Tu nhan dien: {'bat' if detector else 'tat (can --model best.pt)'}")
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDa dung server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
