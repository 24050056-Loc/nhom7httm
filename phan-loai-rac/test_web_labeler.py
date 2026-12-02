import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from types import SimpleNamespace

from PIL import Image

from web_labeler import LabelerHTTPServer, validate_boxes


class FakeDetector:
    names = {0: "cap"}

    def predict(self, **_kwargs):
        prediction = SimpleNamespace(
            cls=SimpleNamespace(item=lambda: 0),
            xyxy=[SimpleNamespace(tolist=lambda: [10, 8, 70, 56])],
        )
        return [SimpleNamespace(boxes=[prediction])]


class WebLabelerTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.images_dir = self.root / "images" / "train"
        self.labels_dir = self.root / "labels" / "train"
        self.images_dir.mkdir(parents=True)
        (self.root / "images" / "val").mkdir(parents=True)
        Image.new("RGB", (100, 80), "white").save(self.images_dir / "sample.png")
        self.server = LabelerHTTPServer(
            ("127.0.0.1", 0), self.images_dir, self.labels_dir, ("can", "cap"), None
        )
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp_dir.cleanup()

    def post_json(self, path, payload):
        request = Request(
            self.base_url + path,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(request) as response:
            return response.status, json.loads(response.read())

    def test_saves_and_reads_yolo_labels(self):
        boxes = [{
            "class_id": 1,
            "x_center": 0.5,
            "y_center": 0.5,
            "width": 0.4,
            "height": 0.6,
        }]

        status, result = self.post_json("/api/save", {"path": "sample.png", "boxes": boxes})
        self.assertEqual(status, 200)
        self.assertTrue(result["saved"])
        self.assertEqual(
            (self.labels_dir / "sample.txt").read_text(encoding="utf-8"),
            "1 0.500000 0.500000 0.400000 0.600000\n",
        )

        with urlopen(self.base_url + "/api/labels?path=sample.png") as response:
            loaded = json.loads(response.read())
        self.assertEqual(loaded["boxes"], boxes)

    def test_rejects_out_of_range_box_without_saving(self):
        boxes = [{
            "class_id": 0,
            "x_center": 0.1,
            "y_center": 0.5,
            "width": 0.4,
            "height": 0.2,
        }]

        with self.assertRaises(HTTPError) as error:
            self.post_json("/api/save", {"path": "sample.png", "boxes": boxes})

        self.assertEqual(error.exception.code, 400)
        self.assertFalse((self.labels_dir / "sample.txt").exists())

    def test_auto_detection_reports_missing_detector(self):
        with self.assertRaises(HTTPError) as error:
            self.post_json("/api/predict", {"path": "sample.png"})

        self.assertEqual(error.exception.code, 409)

    def test_auto_detection_maps_model_class_and_pixels_to_yolo(self):
        self.server.detector = FakeDetector()

        _, result = self.post_json(
            "/api/predict", {"path": "sample.png", "confidence": 0.3}
        )

        self.assertEqual(result["boxes"][0]["class_id"], 1)
        self.assertAlmostEqual(result["boxes"][0]["x_center"], 0.4)
        self.assertAlmostEqual(result["boxes"][0]["y_center"], 0.4)
        self.assertAlmostEqual(result["boxes"][0]["width"], 0.6)
        self.assertAlmostEqual(result["boxes"][0]["height"], 0.6)

    def test_creates_yolo_dataset_yaml_for_train_val_layout(self):
        _, result = self.post_json("/api/create-data-yaml", {})

        self.assertTrue(result["created"])
        yaml_path = self.root / "data.yaml"
        self.assertIn("train: images/train", yaml_path.read_text(encoding="utf-8"))
        self.assertIn("val: images/val", yaml_path.read_text(encoding="utf-8"))
        self.assertIn("  0: \"can\"", yaml_path.read_text(encoding="utf-8"))

    def test_box_validator_rejects_unknown_class(self):
        with self.assertRaisesRegex(ValueError, "class_id"):
            validate_boxes([{
                "class_id": 3,
                "x_center": 0.5,
                "y_center": 0.5,
                "width": 0.2,
                "height": 0.2,
            }], class_count=2)


if __name__ == "__main__":
    unittest.main()
