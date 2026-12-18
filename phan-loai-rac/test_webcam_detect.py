import http.client
import os
from pathlib import Path
import threading
import tempfile
import unittest
from webcam_detect import (
    LatestFrame,
    RoiEditor,
    classify_detection,
    create_stream_server,
    default_roi,
    detected_waste,
    find_latest_weights,
    is_detection_trigger,
    mixed_waste_detection,
    open_camera,
    parse_camera_selection,
    load_roi_config,
    save_roi_config,
    update_detection_streak,
)


class FakeCapture:
    def __init__(self, frames):
        self.frames = frames
        self.released = False

    def isOpened(self):
        return True

    def read(self):
        return self.frames.pop(0)

    def release(self):
        self.released = True


class FakeOpenCV:
    CAP_DSHOW = 1
    CAP_MSMF = 2
    CAP_ANY = 0

    def __init__(self, captures):
        self.captures = captures
        self.attempted_backends = []

    def VideoCapture(self, camera_index, backend):
        self.attempted_backends.append((camera_index, backend))
        return self.captures[backend]


class Scalar:
    def __init__(self, value):
        self.value = value

    def item(self):
        return self.value


class TensorValues:
    def __init__(self, values):
        self.values = values

    def __len__(self):
        return len(self.values)

    def __getitem__(self, index):
        return Scalar(self.values[index])

    def argmax(self):
        return Scalar(max(range(len(self.values)), key=self.values.__getitem__))


class FakeBoxes:
    def __init__(self, classes=(), confidences=(), coordinates=None):
        self.cls = TensorValues(classes)
        self.conf = TensorValues(confidences)
        self.xyxy = coordinates or []

    def __len__(self):
        return len(self.cls)


class FakeResult:
    def __init__(self, names, boxes):
        self.names = names
        self.boxes = boxes


class LatestWeightsTests(unittest.TestCase):
    def test_selects_most_recent_successful_training_run(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            run_dir = Path(temp_dir)
            older = run_dir / "train" / "weights" / "best.pt"
            newer = run_dir / "train-2" / "weights" / "best.pt"
            older.parent.mkdir(parents=True)
            newer.parent.mkdir(parents=True)
            older.write_bytes(b"old")
            newer.write_bytes(b"new")
            os.utime(older, (1_600_000_000, 1_600_000_000))
            os.utime(newer, (1_700_000_000, 1_700_000_000))

            self.assertEqual(find_latest_weights(run_dir), newer)

    def test_falls_back_to_first_run_path_when_no_model_exists(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            expected = Path(temp_dir) / "train" / "weights" / "best.pt"

            self.assertEqual(find_latest_weights(temp_dir), expected)


class CameraBackendTests(unittest.TestCase):
    def test_falls_back_when_directshow_opens_but_cannot_read_frame(self):
        directshow = FakeCapture([(False, None)] * 5)
        media_foundation = FakeCapture([(True, "frame")])
        cv2 = FakeOpenCV({1: directshow, 2: media_foundation, 0: FakeCapture([])})

        capture, frame, backend = open_camera(cv2, 0)

        self.assertIs(capture, media_foundation)
        self.assertEqual(frame, "frame")
        self.assertEqual(backend, "Media Foundation")
        self.assertTrue(directshow.released)
        self.assertEqual(cv2.attempted_backends, [(0, 1), (0, 2)])

    def test_reports_when_no_backend_can_read_a_frame(self):
        captures = {
            backend: FakeCapture([(False, None)] * 5)
            for backend in (1, 2, 0)
        }

        with self.assertRaisesRegex(RuntimeError, "Khong doc duoc frame"):
            open_camera(FakeOpenCV(captures), 0)


class CameraStreamTests(unittest.TestCase):
    def test_mjpeg_endpoint_streams_latest_jpeg(self):
        frame_buffer = LatestFrame()
        server = create_stream_server(frame_buffer, "127.0.0.1", 0)
        server_thread = threading.Thread(target=server.serve_forever)
        server_thread.start()
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        try:
            connection.request("GET", "/stream")
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertIn("multipart/x-mixed-replace", response.getheader("Content-Type"))
            frame_buffer.update(b"test-jpeg")
            self.assertEqual(response.read(1), b"-")
        finally:
            connection.close()
            server.shutdown()
            server.server_close()
            server_thread.join()


class WebcamDetectionTests(unittest.TestCase):
    def test_accepts_only_camera_zero_or_one_selection_commands(self):
        self.assertEqual(parse_camera_selection("CAMERA:0"), 0)
        self.assertEqual(parse_camera_selection("camera:1"), 1)
        self.assertIsNone(parse_camera_selection("CAMERA:2"))
        self.assertIsNone(parse_camera_selection("START"))

    def test_no_detection_does_not_create_waste_classification(self):
        result = FakeResult({0: "can"}, FakeBoxes())

        self.assertEqual(detected_waste(result), (None, None))
        self.assertEqual(classify_detection(result), (None, None))

    def test_only_detect_payload_on_trigger_topic_starts_inference(self):
        self.assertTrue(is_detection_trigger("phanloairac/trigger", "DETECT"))
        self.assertTrue(is_detection_trigger("phanloairac/trigger", " detect "))
        self.assertFalse(is_detection_trigger("phanloairac/cmd", "DETECT"))
        self.assertFalse(is_detection_trigger("phanloairac/trigger", "START"))

    def test_detection_streak_requires_same_label_five_times(self):
        label, streak = update_detection_streak(None, 0, "lon")
        self.assertEqual((label, streak), ("lon", 1))
        for expected_streak in range(2, 6):
            label, streak = update_detection_streak(label, streak, "lon")
            self.assertEqual((label, streak), ("lon", expected_streak))

        label, streak = update_detection_streak(label, streak, "giay")
        self.assertEqual((label, streak), ("giay", 1))
        label, streak = update_detection_streak(label, streak, None)
        self.assertEqual((label, streak), (None, 0))

    def test_highest_confidence_supported_detection_is_selected(self):
        result = FakeResult(
            {0: "can", 1: "cap"},
            FakeBoxes(classes=[0, 1], confidences=[0.7, 0.9]),
        )

        self.assertEqual(detected_waste(result), ("nhua", 0.9))

    def test_confidence_bands_ignore_weak_detections_and_split_mixed_from_model(self):
        def result_with_confidence(confidence):
            return FakeResult(
                {0: "can"},
                FakeBoxes(classes=[0], confidences=[confidence]),
            )

        below_minimum = result_with_confidence(0.249)
        at_minimum = result_with_confidence(0.25)
        at_model_threshold = result_with_confidence(0.75)
        above_model_threshold = result_with_confidence(0.751)

        self.assertEqual(classify_detection(below_minimum), (None, 0.249))
        self.assertEqual(classify_detection(at_minimum), ("khac", 0.25))
        self.assertEqual(classify_detection(at_model_threshold), ("khac", 0.75))
        self.assertEqual(detected_waste(at_model_threshold), (None, 0.75))
        self.assertEqual(classify_detection(above_model_threshold), ("lon", 0.751))

    def test_default_roi_scales_with_camera_frame(self):
        class FakeFrame:
            shape = (480, 640, 3)

        self.assertEqual(default_roi(FakeFrame()), (154, 125, 377, 345))

    def test_roi_editor_moves_box_and_saves_it_to_config(self):
        class FakeCV2:
            EVENT_LBUTTONDOWN = 1
            EVENT_MOUSEMOVE = 2
            EVENT_LBUTTONUP = 3

        class FakeFrame:
            shape = (480, 640, 3)

        frame = FakeFrame()
        roi = default_roi(frame)
        editor = RoiEditor(FakeCV2(), roi, frame)
        editor.handle_mouse(FakeCV2.EVENT_LBUTTONDOWN, 200, 200, 0, None)
        editor.handle_mouse(FakeCV2.EVENT_MOUSEMOVE, 220, 230, 0, None)
        editor.handle_mouse(FakeCV2.EVENT_LBUTTONUP, 220, 230, 0, None)
        self.assertEqual(editor.roi, (174, 135, 377, 345))
        self.assertNotEqual(editor.roi, editor.saved_roi)

        editor.handle_mouse(FakeCV2.EVENT_LBUTTONDOWN, 40, 60, 0, None)
        editor.handle_mouse(FakeCV2.EVENT_LBUTTONUP, 40, 60, 0, None)
        self.assertTrue(editor.consume_save_request())
        with tempfile.TemporaryDirectory() as temp_dir:
            config_path = Path(temp_dir) / "roi_config.json"
            save_roi_config(config_path, editor.roi, frame)
            editor.mark_saved()
            self.assertEqual(load_roi_config(config_path, frame), editor.roi)
            self.assertEqual(editor.saved_roi, editor.roi)

    def test_unknown_model_class_is_mixed_waste(self):
        result = FakeResult({0: "unknown"}, FakeBoxes(classes=[0], confidences=[0.8]))

        self.assertEqual(detected_waste(result), (None, 0.8))

    def test_generic_detection_returns_box_and_model_label(self):
        result = FakeResult(
            {0: "bottle", 1: "cup"},
            FakeBoxes(
                classes=[0, 1],
                confidences=[0.7, 0.9],
                coordinates=[[10, 20, 50, 80], [30, 40, 90, 100]],
            ),
        )

        self.assertEqual(
            mixed_waste_detection(result),
            ((30, 40, 90, 100), "cup", 0.9),
        )

    def test_generic_model_without_boxes_returns_none(self):
        result = FakeResult({0: "bottle"}, FakeBoxes())

        self.assertIsNone(mixed_waste_detection(result))


if __name__ == "__main__":
    unittest.main()
