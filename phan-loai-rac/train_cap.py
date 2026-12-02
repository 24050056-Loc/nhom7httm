"""Combine can, cap, and paper datasets, then train a YOLOv8 detector."""

import argparse
import json
import random
import shutil
from pathlib import Path

from yolo_labeler import IMAGE_EXTENSIONS, Box, parse_yolo_labels, serialize_yolo_labels


ROOT = Path(__file__).resolve().parent
CAN_CLASS_ID = 0
CAP_CLASS_ID = 1
PAPER_CLASS_ID = 2
CLASS_COUNT = 3


def load_examples(images_dir, labels_dir, source_class_id, target_class_id, class_name):
    images = sorted(
        (
            path for path in images_dir.iterdir()
            if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
        ),
        key=lambda path: path.name.casefold(),
    )
    if not images:
        raise ValueError(f"Khong tim thay anh {class_name} trong: {images_dir}")

    image_stems = [image.stem for image in images]
    if len(set(image_stems)) != len(image_stems):
        raise ValueError("Co nhieu anh cung ten file khac duoi; hay doi ten de tranh trung nhan.")

    label_stems = {
        path.stem
        for path in labels_dir.glob("*.txt")
        if path.is_file()
    }
    missing_labels = sorted(set(image_stems) - label_stems)
    orphan_labels = sorted(label_stems - set(image_stems))
    if missing_labels or orphan_labels:
        details = []
        if missing_labels:
            details.append(f"Anh thieu nhan: {', '.join(missing_labels[:5])}")
        if orphan_labels:
            details.append(f"Nhan khong co anh: {', '.join(orphan_labels[:5])}")
        raise ValueError("; ".join(details))

    examples = []
    for image in images:
        label_path = labels_dir / f"{image.stem}.txt"
        boxes = parse_yolo_labels(label_path.read_text(encoding="utf-8"), CLASS_COUNT)
        if any(box.class_id != source_class_id for box in boxes):
            raise ValueError(
                f"Nhan khong phai class {class_name} "
                f"(class_id={source_class_id}): {label_path}"
            )
        converted_boxes = [
            Box(target_class_id, box.x_center, box.y_center, box.width, box.height)
            for box in boxes
        ]
        examples.append(
            (image, serialize_yolo_labels(converted_boxes), bool(converted_boxes))
        )

    return examples


def load_cap_examples(images_dir, labels_dir):
    return load_examples(images_dir, labels_dir, CAP_CLASS_ID, CAP_CLASS_ID, "cap")


def load_can_examples(images_dir, labels_dir):
    return load_examples(images_dir, labels_dir, CAN_CLASS_ID, CAN_CLASS_ID, "can")


def split_examples(examples, val_ratio, seed, class_name):
    if not 0 < val_ratio < 1:
        raise ValueError("--val-ratio phai nam giua 0 va 1.")

    positives = [example for example in examples if example[2]]
    negatives = [example for example in examples if not example[2]]
    if len(positives) < 2:
        raise ValueError(
            f"Can it nhat 2 anh co box {class_name} de chia train va val."
        )

    rng = random.Random(seed)
    rng.shuffle(positives)
    val_positive_count = min(
        len(positives) - 1,
        max(1, round(len(positives) * val_ratio)),
    )
    validation = positives[:val_positive_count]
    training = positives[val_positive_count:]

    rng.shuffle(negatives)
    if len(negatives) > 1:
        val_negative_count = min(
            len(negatives) - 1,
            round(len(negatives) * val_ratio),
        )
        validation.extend(negatives[:val_negative_count])
        training.extend(negatives[val_negative_count:])
    else:
        training.extend(negatives)

    rng.shuffle(training)
    rng.shuffle(validation)
    return training, validation


def prepare_dataset(
    can_images_dir,
    can_labels_dir,
    images_dir,
    labels_dir,
    paper_dataset,
    dataset_dir,
    val_ratio=0.2,
    seed=42,
):
    can_images_dir = Path(can_images_dir).resolve()
    can_labels_dir = Path(can_labels_dir).resolve()
    images_dir = Path(images_dir).resolve()
    labels_dir = Path(labels_dir).resolve()
    paper_dataset = Path(paper_dataset).resolve()
    dataset_dir = Path(dataset_dir).resolve()
    for path, description in (
        (can_images_dir, "anh can"),
        (can_labels_dir, "nhan can"),
        (images_dir, "anh cap"),
        (labels_dir, "nhan cap"),
    ):
        if not path.is_dir():
            raise ValueError(f"Khong tim thay thu muc {description}: {path}")
    paper_dirs = (
        paper_dataset / "images" / "train",
        paper_dataset / "images" / "val",
        paper_dataset / "labels" / "train",
        paper_dataset / "labels" / "val",
    )
    if not paper_dataset.is_dir() or any(not path.is_dir() for path in paper_dirs):
        raise ValueError(
            f"Paper dataset can co images/train, images/val, labels/train, labels/val: "
            f"{paper_dataset}"
        )
    for source_dir in (can_images_dir, images_dir, paper_dataset):
        if (
            source_dir == dataset_dir
            or source_dir in dataset_dir.parents
            or dataset_dir in source_dir.parents
        ):
            raise ValueError(
                "Thu muc dataset dau ra khong duoc chong lan voi thu muc anh nguon."
            )

    can_training, can_validation = split_examples(
        load_can_examples(can_images_dir, can_labels_dir), val_ratio, seed, "can"
    )
    cap_training, cap_validation = split_examples(
        load_cap_examples(images_dir, labels_dir), val_ratio, seed, "cap"
    )
    paper_training = load_examples(
        paper_dirs[0], paper_dirs[2], PAPER_CLASS_ID, PAPER_CLASS_ID, "paper"
    )
    paper_validation = load_examples(
        paper_dirs[1], paper_dirs[3], PAPER_CLASS_ID, PAPER_CLASS_ID, "paper"
    )
    training = paper_training + can_training + cap_training
    validation = paper_validation + can_validation + cap_validation
    for split_name, examples in (("train", training), ("val", validation)):
        names = [example[0].name.casefold() for example in examples]
        if len(set(names)) != len(names):
            raise ValueError(
                f"Trung ten anh giua cac lop trong tap {split_name}; "
                "hay doi ten anh nguon."
            )

    for split_name, examples in (("train", training), ("val", validation)):
        image_dir = dataset_dir / "images" / split_name
        label_dir = dataset_dir / "labels" / split_name
        image_dir.mkdir(parents=True, exist_ok=True)
        label_dir.mkdir(parents=True, exist_ok=True)
        for image, label_text, _has_box in examples:
            shutil.copy2(image, image_dir / image.name)
            (label_dir / f"{image.stem}.txt").write_text(label_text, encoding="utf-8")

    data_yaml = dataset_dir / "data.yaml"
    yaml_root = json.dumps(dataset_dir.as_posix())
    data_yaml.write_text(
        f"path: {yaml_root}\n"
        "train: images/train\n"
        "val: images/val\n"
        "names:\n"
        "  0: can\n"
        "  1: cap\n"
        "  2: paper\n",
        encoding="utf-8",
    )
    return data_yaml, len(training), len(validation)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--can-images",
        type=Path,
        default=ROOT / "dataset" / "can",
        help="Thu muc anh can",
    )
    parser.add_argument(
        "--can-labels",
        type=Path,
        default=None,
        help="Thu muc nhan can (mac dinh: labels ben trong thu muc anh)",
    )
    parser.add_argument(
        "--images",
        "--cap-images",
        dest="cap_images",
        type=Path,
        default=ROOT / "dataset" / "cap",
        help="Thu muc anh cap",
    )
    parser.add_argument("--labels", "--cap-labels", dest="cap_labels", type=Path)
    parser.add_argument(
        "--paper-dataset",
        type=Path,
        default=ROOT / "yolo_dataset",
        help="Dataset paper da co, gom images/labels train va val",
    )
    parser.add_argument(
        "--dataset-dir", type=Path, default=ROOT / "yolo_all_classes_dataset"
    )
    parser.add_argument(
        "--weights",
        default=None,
        help="Checkpoint khoi tao; mac dinh dung best.pt paper da train neu co",
    )
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=4)
    parser.add_argument("--device", default="0")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--val-ratio", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    images_dir = args.cap_images.resolve()
    labels_dir = args.cap_labels.resolve() if args.cap_labels else images_dir / "labels"
    can_images_dir = args.can_images.resolve()
    can_labels_dir = (
        args.can_labels.resolve() if args.can_labels else can_images_dir / "labels"
    )
    dataset_dir = args.dataset_dir.resolve()
    weights = args.weights
    if weights is None:
        paper_checkpoint = ROOT / "runs" / "detect" / "train-2" / "weights" / "best.pt"
        weights = str(
            paper_checkpoint if paper_checkpoint.is_file() else ROOT / "yolov8n.pt"
        )

    try:
        data_yaml, train_count, val_count = prepare_dataset(
            can_images_dir,
            can_labels_dir,
            images_dir,
            labels_dir,
            args.paper_dataset,
            dataset_dir,
            val_ratio=args.val_ratio,
            seed=args.seed,
        )
    except (OSError, ValueError) as exc:
        parser.error(str(exc))

    try:
        from ultralytics import YOLO
    except ImportError:
        parser.error("Thieu Ultralytics. Cai bang: pip install ultralytics")

    print(f"Dataset can + cap + paper: {train_count} train, {val_count} val")
    print(f"Data config: {data_yaml}")
    print(f"Khoi tao tu weights: {weights}")
    model = YOLO(weights)
    model.train(
        data=str(data_yaml),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        workers=args.workers,
        project=str(ROOT / "runs" / "detect"),
        name="train-all-classes",
        cls_remap=True,
    )


if __name__ == "__main__":
    main()
