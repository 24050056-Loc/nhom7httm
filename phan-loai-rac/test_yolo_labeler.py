from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

from yolo_labeler import (
    YoloLabeler,
    box_to_yolo,
    move_yolo_box,
    parse_yolo_labels,
    serialize_yolo_labels,
)


class YoloLabelerFormatTests(unittest.TestCase):
    def test_pixel_box_is_normalized_and_clipped(self):
        box = box_to_yolo(2, -10, 20, 60, 120, 100, 100)

        self.assertEqual(box.class_id, 2)
        self.assertAlmostEqual(box.x_center, 0.3)
        self.assertAlmostEqual(box.y_center, 0.6)
        self.assertAlmostEqual(box.width, 0.6)
        self.assertAlmostEqual(box.height, 0.8)

    def test_serialized_labels_round_trip(self):
        box = box_to_yolo(1, 10, 20, 80, 90, 100, 100)

        restored = parse_yolo_labels(serialize_yolo_labels([box]), class_count=3)

        self.assertEqual(len(restored), 1)
        self.assertEqual(restored[0].class_id, 1)
        self.assertAlmostEqual(restored[0].x_center, 0.45)
        self.assertAlmostEqual(restored[0].y_center, 0.55)

    def test_move_box_preserves_size_and_clamps_to_image_edges(self):
        original = box_to_yolo(1, 20, 20, 60, 60, 100, 100)

        moved = move_yolo_box(original, 20, -10, 100, 100)
        clamped = move_yolo_box(moved, 100, 100, 100, 100)

        self.assertAlmostEqual(moved.x_center, 0.6)
        self.assertAlmostEqual(moved.y_center, 0.3)
        self.assertEqual((moved.width, moved.height), (original.width, original.height))
        self.assertAlmostEqual(clamped.x_center, 0.8)
        self.assertAlmostEqual(clamped.y_center, 0.8)

    def test_rejects_coordinates_outside_image(self):
        with self.assertRaisesRegex(ValueError, "nam trong anh"):
            parse_yolo_labels("0 0.1 0.5 0.4 0.2\n", class_count=3)


class YoloLabelerCameraTests(unittest.TestCase):
    def test_saves_multiple_photos_without_closing_camera(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_dir = Path(temp_dir)
            labeler = YoloLabeler.__new__(YoloLabeler)
            labeler.camera_frame = b"frame"
            labeler.camera_output_dir = output_dir
            labeler.camera_saved_paths = []
            labeler.camera_count_label = Mock()
            labeler.close_camera_window = Mock()
            labeler.camera_module = Mock()
            labeler.camera_module.error = RuntimeError

            def write_image(path, _frame):
                Path(path).write_bytes(b"image")
                return True

            labeler.camera_module.imwrite.side_effect = write_image

            labeler.save_camera_photo()
            labeler.save_camera_photo()

            self.assertEqual(len(labeler.camera_saved_paths), 2)
            self.assertNotEqual(*labeler.camera_saved_paths)
            self.assertTrue(all(path.parent == output_dir for path in labeler.camera_saved_paths))
            self.assertTrue(all(path.is_file() for path in labeler.camera_saved_paths))
            labeler.camera_count_label.config.assert_called_with(text="Da chup: 2 anh")
            labeler.close_camera_window.assert_not_called()


if __name__ == "__main__":
    unittest.main()
