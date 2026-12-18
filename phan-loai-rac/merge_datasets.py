"""Merge all available waste datasets into one YOLO dataset."""

import hashlib
import json
import random
import shutil
from pathlib import Path


ROOT = Path(__file__).resolve().parent
OUTPUT_DIR = ROOT / "dataset"
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
TARGET_CLASSES = {"can": 0, "cap": 1, "paper": 2}


def normalized_labels(label_text, class_map):
    labels = []
    for line in label_text.splitlines():
        fields = line.split()
        if not fields:
            continue
        if len(fields) != 5:
            raise ValueError(f"Nhan YOLO khong hop le: {line}")
        source_class = int(fields[0])
        if source_class not in class_map:
            raise ValueError(f"Class_id {source_class} khong co trong mapping")
        values = [float(value) for value in fields[1:]]
        if not all(0 <= value <= 1 for value in values):
            raise ValueError(f"Gia tri nhan ngoai khoang [0, 1]: {line}")
        labels.append((class_map[source_class], *values))
    return tuple(sorted(labels))


def label_text(labels):
    return "".join(
        f"{class_id} {x_center:.10g} {y_center:.10g} "
        f"{width:.10g} {height:.10g}\n"
        for class_id, x_center, y_center, width, height in labels
    )


def image_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def add_example(examples, source, image, labels):
    digest = image_hash(image)
    existing = examples.get(digest)
    if existing:
        if existing["labels"] != labels:
            raise ValueError(
                f"Anh trung noi dung nhung nhan khac nhau: "
                f"{existing['image']} va {image}"
            )
        return
    examples[digest] = {
        "image": image,
        "labels": labels,
        "source": source,
    }


def add_raw_class(examples, class_name, source_dir):
    image_dir = source_dir / class_name
    label_dir = image_dir / "labels"
    if not image_dir.is_dir() or not label_dir.is_dir():
        raise ValueError(f"Khong tim thay raw dataset: {image_dir}")
    target_class = TARGET_CLASSES[class_name]
    for image in sorted(image_dir.iterdir()):
        if not image.is_file() or image.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        label_path = label_dir / f"{image.stem}.txt"
        if not label_path.is_file():
            raise ValueError(f"Anh thieu nhan: {image}")
        labels = normalized_labels(
            label_path.read_text(encoding="utf-8"),
            {target_class: target_class},
        )
        if any(label[0] != target_class for label in labels):
            raise ValueError(f"Nhan sai class trong: {label_path}")
        add_example(examples, f"raw-{class_name}", image, labels)


def add_yolo_dataset(examples, dataset_dir, class_map):
    for split in ("train", "val"):
        image_dir = dataset_dir / "images" / split
        label_dir = dataset_dir / "labels" / split
        if not image_dir.is_dir() or not label_dir.is_dir():
            raise ValueError(f"Dataset YOLO thieu split {split}: {dataset_dir}")
        for image in sorted(image_dir.iterdir()):
            if not image.is_file() or image.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            label_path = label_dir / f"{image.stem}.txt"
            if not label_path.is_file():
                raise ValueError(f"Anh thieu nhan: {image}")
            labels = normalized_labels(
                label_path.read_text(encoding="utf-8"),
                class_map,
            )
            add_example(examples, dataset_dir.name, image, labels)


def add_paper_classification(examples, dataset_dir):
    for split in ("train", "val", "test"):
        paper_dir = dataset_dir / split / "paper"
        if not paper_dir.is_dir():
            continue
        for image in sorted(paper_dir.iterdir()):
            if not image.is_file() or image.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            labels = (
                (TARGET_CLASSES["paper"], 0.5, 0.5, 1.0, 1.0),
            )
            add_example(examples, "paper-classification", image, labels)


def split_examples(examples, val_ratio, seed):
    rng = random.Random(seed)
    grouped = {class_id: [] for class_id in TARGET_CLASSES.values()}
    for digest, example in examples.items():
        class_ids = {label[0] for label in example["labels"]}
        primary = min(class_ids) if class_ids else -1
        grouped.setdefault(primary, []).append(digest)

    training = []
    validation = []
    for digests in grouped.values():
        rng.shuffle(digests)
        val_count = max(1, round(len(digests) * val_ratio)) if len(digests) > 1 else 0
        validation.extend(digests[:val_count])
        training.extend(digests[val_count:])
    rng.shuffle(training)
    rng.shuffle(validation)
    return training, validation


def prepare_dataset():
    examples = {}

    raw_dir = OUTPUT_DIR
    for class_name in ("can", "cap", "paper"):
        add_raw_class(examples, class_name, raw_dir)

    add_yolo_dataset(examples, ROOT / "yolo_dataset", {2: 2})
    add_yolo_dataset(examples, ROOT / "yolo_cap_dataset", {0: 1})
    add_yolo_dataset(examples, ROOT / "yolo_cap_paper_dataset", {0: 1, 1: 2})
    add_yolo_dataset(examples, ROOT / "yolo_all_classes_dataset", {0: 0, 1: 1, 2: 2})
    add_paper_classification(
        examples,
        ROOT / "Waste classification Paper.v2i.folder",
    )

    training, validation = split_examples(examples, val_ratio=0.2, seed=42)
    image_output = OUTPUT_DIR / "images"
    label_output = OUTPUT_DIR / "labels"
    for output_dir in (image_output, label_output):
        if output_dir.exists():
            shutil.rmtree(output_dir)

    for split_name, digests in (("train", training), ("val", validation)):
        image_dir = image_output / split_name
        label_dir = label_output / split_name
        image_dir.mkdir(parents=True, exist_ok=True)
        label_dir.mkdir(parents=True, exist_ok=True)
        for digest in digests:
            example = examples[digest]
            source = example["image"]
            target_name = f"{digest[:12]}{source.suffix.lower()}"
            shutil.copy2(source, image_dir / target_name)
            (label_dir / f"{Path(target_name).stem}.txt").write_text(
                label_text(example["labels"]),
                encoding="utf-8",
            )

    data_yaml = OUTPUT_DIR / "data.yaml"
    data_yaml.write_text(
        f"path: {json.dumps(OUTPUT_DIR.as_posix())}\n"
        "train: images/train\n"
        "val: images/val\n"
        "names:\n"
        "  0: can\n"
        "  1: cap\n"
        "  2: paper\n",
        encoding="utf-8",
    )
    return len(training), len(validation), len(examples)


def main():
    train_count, val_count, total_count = prepare_dataset()
    print(
        f"Da gop {total_count} anh duy nhat: "
        f"{train_count} train, {val_count} val"
    )
    print(f"Data config: {OUTPUT_DIR / 'data.yaml'}")


if __name__ == "__main__":
    main()
