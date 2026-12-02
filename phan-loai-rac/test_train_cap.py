import tempfile
import unittest
from pathlib import Path

from train_cap import load_cap_examples, prepare_dataset


class AllClassDatasetPreparationTests(unittest.TestCase):
    def test_combines_can_cap_and_paper_with_matching_class_ids(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            can_images = root / "can"
            can_labels = can_images / "labels"
            can_images.mkdir()
            can_labels.mkdir()
            for index in range(5):
                (can_images / f"can_{index}.jpg").write_bytes(b"image")
                label = "0 0.5 0.5 0.4 0.4\n" if index < 4 else ""
                (can_labels / f"can_{index}.txt").write_text(label, encoding="utf-8")

            cap_images = root / "cap"
            cap_labels = cap_images / "labels"
            cap_images.mkdir()
            cap_labels.mkdir()
            for index in range(5):
                (cap_images / f"cap_{index}.jpg").write_bytes(b"image")
                label = "1 0.5 0.5 0.4 0.4\n" if index < 4 else ""
                (cap_labels / f"cap_{index}.txt").write_text(label, encoding="utf-8")

            paper_dataset = root / "paper_dataset"
            for split, count in (("train", 2), ("val", 1)):
                images_dir = paper_dataset / "images" / split
                labels_dir = paper_dataset / "labels" / split
                images_dir.mkdir(parents=True)
                labels_dir.mkdir(parents=True)
                for index in range(count):
                    name = f"paper_{split}_{index}"
                    (images_dir / f"{name}.jpg").write_bytes(b"image")
                    (labels_dir / f"{name}.txt").write_text(
                        "2 0.5 0.5 0.4 0.4\n", encoding="utf-8"
                    )

            cap_examples = load_cap_examples(cap_images, cap_labels)
            self.assertTrue(
                all(not text or text.startswith("1 ") for _, text, _ in cap_examples)
            )

            output_dir = root / "combined"
            data_yaml, train_count, val_count = prepare_dataset(
                can_images,
                can_labels,
                cap_images,
                cap_labels,
                paper_dataset,
                output_dir,
                val_ratio=0.5,
                seed=7,
            )

            self.assertEqual((train_count, val_count), (8, 5))
            self.assertIn("0: can", data_yaml.read_text(encoding="utf-8"))
            self.assertIn("1: cap", data_yaml.read_text(encoding="utf-8"))
            self.assertIn("2: paper", data_yaml.read_text(encoding="utf-8"))
            for split in ("train", "val"):
                label_ids = {
                    line.split()[0]
                    for label_file in (output_dir / "labels" / split).glob("*.txt")
                    for line in label_file.read_text(encoding="utf-8").splitlines()
                    if line.strip()
                }
                self.assertEqual(label_ids, {"0", "1", "2"})

    def test_rejects_non_cap_class_annotations(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            images_dir = Path(temp_dir) / "cap"
            labels_dir = images_dir / "labels"
            labels_dir.mkdir(parents=True)
            (images_dir / "wrong.jpg").write_bytes(b"image")
            (labels_dir / "wrong.txt").write_text(
                "2 0.5 0.5 0.4 0.4\n", encoding="utf-8"
            )

            with self.assertRaisesRegex(ValueError, "class cap"):
                load_cap_examples(images_dir, labels_dir)


if __name__ == "__main__":
    unittest.main()
