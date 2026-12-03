import unittest
from unittest.mock import patch

import torch

import waste_classifier


class LowConfidenceClassificationTests(unittest.TestCase):
    def test_low_confidence_result_is_routed_to_general_waste(self):
        class UncertainModel:
            def __call__(self, _image):
                return torch.tensor([[0.0, 0.0, 0.0]])

        with patch.object(waste_classifier, "load_image", return_value=object()), patch.object(
            waste_classifier, "eval_tf", return_value=torch.zeros(3, 224, 224)
        ):
            label, confidence = waste_classifier.classify(
                UncertainModel(), ["can", "paper", "cap"], "unused.jpg"
            )

        self.assertEqual(label, "Rác tổng hợp")
        self.assertLess(confidence, waste_classifier.CONF_THRESHOLD)


if __name__ == "__main__":
    unittest.main()
