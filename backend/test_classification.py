import unittest
from unittest.mock import patch

import main


class WasteClassResolutionTests(unittest.TestCase):
    def test_supported_model_labels_map_to_existing_bins(self):
        self.assertEqual(main.resolve_waste_class("cap"), ("nhua", True))
        self.assertEqual(main.resolve_waste_class("can"), ("lon", True))
        self.assertEqual(main.resolve_waste_class("paper"), ("giay", True))

    def test_missing_or_unrecognized_class_maps_to_mixed_without_recognition(self):
        self.assertEqual(main.resolve_waste_class(None), ("hon_hop", False))
        self.assertEqual(main.resolve_waste_class("  Không chắc chắn  "), ("hon_hop", False))
        self.assertEqual(main.resolve_waste_class("unknown-class"), ("hon_hop", False))

    def test_low_confidence_result_maps_to_mixed(self):
        self.assertEqual(main.resolve_waste_class("nhua", 0.59), ("hon_hop", False))
        self.assertEqual(main.resolve_waste_class("nhua", 0.60), ("nhua", True))

    def test_unknown_class_uses_mixed_bin_and_does_not_award_points(self):
        query_results = [
            [{"id": 4, "loai_id": 4}],
            [{"id": 23}],
            [{"trang_thai": "binh_thuong"}],
        ]
        with patch("main.rows", side_effect=query_results) as rows, patch("main.run", return_value=21) as run:
            response = main.bo_rac(main.BoRac(loai_ma="Không chắc chắn", ma_qr="student-qr"))

        self.assertEqual(response, {"ok": True, "thung_id": 4, "trang_thai": "binh_thuong"})
        self.assertEqual(rows.call_args_list[0].args[1], (1, "hon_hop"))
        self.assertEqual(run.call_args.args[1], (4, None, None, 23))
        self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
