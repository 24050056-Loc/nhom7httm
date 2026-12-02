import os
from pathlib import Path
import tempfile
import unittest

from webcam_detect import find_latest_weights, open_camera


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


if __name__ == "__main__":
    unittest.main()
