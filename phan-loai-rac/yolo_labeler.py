"""Cong cu ve bounding box va tao nhan YOLO.

Chay tu thu muc phan-loai-rac:
    python yolo_labeler.py
    python yolo_labeler.py --images duong/dan/images/train --labels duong/dan/labels/train

Nhan duoc luu theo dinh dang YOLO: class_id x_center y_center width height.
"""
import argparse
from datetime import datetime
import math
import os
from dataclasses import dataclass
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from PIL import Image, ImageTk


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
DEFAULT_CLASSES = ("can", "cap", "paper")
CLASS_LABELS = {
    "can": "Lon nuoc",
    "cap": "Nap chai nhua",
    "paper": "Cuc giay",
}


@dataclass
class Box:
    class_id: int
    x_center: float
    y_center: float
    width: float
    height: float


def box_to_yolo(class_id, x1, y1, x2, y2, image_width, image_height):
    """Convert pixel corners to a normalized YOLO box."""
    if image_width <= 0 or image_height <= 0:
        raise ValueError("Kich thuoc anh phai lon hon 0.")

    left = min(max(min(x1, x2), 0.0), float(image_width))
    right = min(max(max(x1, x2), 0.0), float(image_width))
    top = min(max(min(y1, y2), 0.0), float(image_height))
    bottom = min(max(max(y1, y2), 0.0), float(image_height))
    if right <= left or bottom <= top:
        raise ValueError("Bounding box phai co chieu rong va chieu cao lon hon 0.")

    return Box(
        class_id=class_id,
        x_center=(left + right) / (2 * image_width),
        y_center=(top + bottom) / (2 * image_height),
        width=(right - left) / image_width,
        height=(bottom - top) / image_height,
    )


def move_yolo_box(box, delta_x, delta_y, image_width, image_height):
    """Move a normalized box by pixel offsets without letting it leave the image."""
    if image_width <= 0 or image_height <= 0:
        raise ValueError("Kich thuoc anh phai lon hon 0.")
    half_width = box.width / 2
    half_height = box.height / 2
    x_center = (box.x_center * image_width + delta_x) / image_width
    y_center = (box.y_center * image_height + delta_y) / image_height
    return Box(
        box.class_id,
        min(max(x_center, half_width), 1 - half_width),
        min(max(y_center, half_height), 1 - half_height),
        box.width,
        box.height,
    )


def parse_yolo_labels(text, class_count):
    """Parse YOLO rows and reject malformed or out-of-range values."""
    boxes = []
    for line_number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        parts = line.split()
        if len(parts) != 5:
            raise ValueError(f"Dong {line_number}: can 5 gia tri.")
        try:
            class_id = int(parts[0])
            values = [float(value) for value in parts[1:]]
        except ValueError as exc:
            raise ValueError(f"Dong {line_number}: nhan hoac toa do khong hop le.") from exc

        if not 0 <= class_id < class_count:
            raise ValueError(f"Dong {line_number}: class_id nam ngoai danh sach lop.")
        if not all(math.isfinite(value) for value in values):
            raise ValueError(f"Dong {line_number}: toa do phai la so huu han.")
        x_center, y_center, width, height = values
        if not (
            0 <= x_center <= 1
            and 0 <= y_center <= 1
            and 0 < width <= 1
            and 0 < height <= 1
            and x_center - width / 2 >= -1e-6
            and x_center + width / 2 <= 1 + 1e-6
            and y_center - height / 2 >= -1e-6
            and y_center + height / 2 <= 1 + 1e-6
        ):
            raise ValueError(f"Dong {line_number}: toa do YOLO phai nam trong anh.")
        boxes.append(Box(class_id, x_center, y_center, width, height))
    return boxes


def serialize_yolo_labels(boxes):
    """Serialize boxes using the standard YOLO text format."""
    return "".join(
        f"{box.class_id} {box.x_center:.6f} {box.y_center:.6f} "
        f"{box.width:.6f} {box.height:.6f}\n"
        for box in boxes
    )


def default_labels_dir(images_dir):
    """Choose a conventional labels sibling for common YOLO image folders."""
    images_dir = images_dir.resolve()
    if images_dir.name.lower() in {"train", "val", "test"} and images_dir.parent.name.lower() == "images":
        return images_dir.parent.parent / "labels" / images_dir.name
    if images_dir.name.lower() == "images":
        return images_dir.parent / "labels"
    return images_dir / "labels"


class YoloLabeler:
    def __init__(self, images_dir, labels_dir, classes, camera_index=0):
        self.images_dir = Path(images_dir).resolve()
        self.labels_dir = Path(labels_dir).resolve()
        self.classes = tuple(classes)
        self.camera_index = camera_index
        if not self.classes or len(set(self.classes)) != len(self.classes):
            raise ValueError("Danh sach lop phai co it nhat mot ten duy nhat.")
        if any(not name.strip() or any(char.isspace() for char in name) for name in self.classes):
            raise ValueError("Ten lop khong duoc rong hoac chua khoang trang.")

        self.files = sorted(
            (
                path for path in self.images_dir.rglob("*")
                if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
            ),
            key=lambda path: str(path).casefold(),
        )
        if not self.files:
            raise ValueError(f"Khong tim thay anh trong: {self.images_dir}")

        self.index = 0
        self.boxes = []
        self.image = None
        self.photo = None
        self.current_size = (0, 0)
        self.scale = 1.0
        self.offset = (0, 0)
        self.drag_start = None
        self.drag_rect = None
        self.drag_mode = None
        self.drag_box = None
        self.drag_moved = False
        self.selected_box = None
        self.dirty = False
        self.camera_window = None
        self.camera_capture = None
        self.camera_frame = None
        self.camera_preview = None
        self.camera_after_id = None
        self.camera_module = None
        self.camera_output_dir = None
        self.camera_saved_paths = []
        self.camera_count_label = None

        self.root = tk.Tk()
        self.root.title("YOLO Bounding Box Labeler")
        self.root.geometry("1100x760")
        self._build_ui()
        self.root.bind("<Left>", lambda _event: self.previous_image())
        self.root.bind("<Right>", lambda _event: self.next_image())
        self.root.bind("<Control-s>", lambda _event: self.save_current())
        self.root.bind("<Control-z>", lambda _event: self.undo_box())
        self.root.bind("<Delete>", lambda _event: self.delete_selected())
        for class_id in range(min(9, len(self.classes))):
            self.root.bind(
                str(class_id + 1),
                lambda _event, selected=class_id: self.select_class(selected),
            )
        self.root.protocol("WM_DELETE_WINDOW", self.close)
        self.root.after(100, self.load_current)

    def _build_ui(self):
        toolbar = ttk.Frame(self.root, padding=8)
        toolbar.pack(fill="x")
        ttk.Button(toolbar, text="Chon thu muc anh", command=self.choose_images).pack(side="left")
        ttk.Button(toolbar, text="Chon thu muc nhan", command=self.choose_labels).pack(
            side="left", padx=(6, 12)
        )
        ttk.Button(toolbar, text="Chup anh camera", command=self.open_camera_capture).pack(
            side="left", padx=(0, 12)
        )
        self.path_label = ttk.Label(toolbar, text=self._path_summary())
        self.path_label.pack(side="left", fill="x", expand=True)

        class_frame = ttk.Frame(self.root, padding=(8, 0, 8, 6))
        class_frame.pack(fill="x")
        ttk.Label(class_frame, text="Lop (phim 1-9):").pack(side="left", padx=(0, 8))
        self.active_class = tk.IntVar(value=0)
        for class_id, name in enumerate(self.classes):
            display_name = CLASS_LABELS.get(name, name)
            ttk.Radiobutton(
                class_frame,
                text=f"{class_id}: {name} ({display_name})",
                variable=self.active_class,
                value=class_id,
            ).pack(side="left", padx=5)

        self.canvas = tk.Canvas(self.root, background="#202124", highlightthickness=0)
        self.canvas.pack(fill="both", expand=True, padx=8)
        self.canvas.bind("<Configure>", lambda _event: self.render())
        self.canvas.bind("<ButtonPress-1>", self.start_box)
        self.canvas.bind("<B1-Motion>", self.draw_box)
        self.canvas.bind("<ButtonRelease-1>", self.finish_box)

        controls = ttk.Frame(self.root, padding=8)
        controls.pack(fill="x")
        ttk.Button(controls, text="< Anh truoc", command=self.previous_image).pack(side="left")
        ttk.Button(controls, text="Anh tiep >", command=self.next_image).pack(side="left", padx=6)
        ttk.Button(controls, text="Xoa box dang chon", command=self.delete_selected).pack(side="left")
        ttk.Button(controls, text="Hoan tac box moi (Ctrl+Z)", command=self.undo_box).pack(
            side="left", padx=6
        )
        ttk.Button(controls, text="Luu (Ctrl+S)", command=self.save_current).pack(side="right")
        self.status = ttk.Label(self.root, padding=(8, 0, 8, 8))
        self.status.pack(fill="x")

    def _path_summary(self):
        return f"Anh: {self.images_dir}    |    Nhan: {self.labels_dir}"

    def _label_path(self, image_path):
        relative = image_path.relative_to(self.images_dir)
        return (self.labels_dir / relative).with_suffix(".txt")

    def choose_images(self):
        selected = filedialog.askdirectory(
            title="Chon thu muc anh", initialdir=str(self.images_dir)
        )
        if not selected:
            return
        candidate = Path(selected).resolve()
        files = sorted(
            (
                path for path in candidate.rglob("*")
                if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
            ),
            key=lambda path: str(path).casefold(),
        )
        if not files:
            messagebox.showerror("Khong co anh", f"Khong tim thay anh trong:\n{candidate}")
            return
        if not self.save_current():
            return
        self.images_dir = candidate
        self.labels_dir = default_labels_dir(candidate)
        self.files = files
        self.index = 0
        self.path_label.config(text=self._path_summary())
        self.load_current()

    def choose_labels(self):
        selected = filedialog.askdirectory(
            title="Chon thu muc luu nhan", initialdir=str(self.labels_dir)
        )
        if not selected:
            return
        if not self.save_current():
            return
        self.labels_dir = Path(selected).resolve()
        self.path_label.config(text=self._path_summary())
        self.load_current()

    def open_camera_capture(self):
        if self.camera_window is not None and self.camera_window.winfo_exists():
            self.camera_window.lift()
            return
        if not self.save_current():
            return

        selected = filedialog.askdirectory(
            title="Chon thu muc luu anh chup", initialdir=str(self.images_dir)
        )
        if not selected:
            return
        self.camera_output_dir = Path(selected).resolve()
        self.camera_saved_paths = []

        try:
            import cv2
            from webcam_detect import open_camera
        except ImportError as exc:
            self.camera_output_dir = None
            messagebox.showerror(
                "Thieu thu vien camera",
                f"Khong import duoc OpenCV: {exc}\nHay cai bang: pip install ultralytics",
            )
            return
        try:
            capture, frame, backend = open_camera(cv2, self.camera_index)
        except (RuntimeError, cv2.error) as exc:
            self.camera_output_dir = None
            messagebox.showerror("Khong mo duoc camera", str(exc))
            return

        self.camera_module = cv2
        self.camera_capture = capture
        self.camera_frame = frame
        self.camera_window = tk.Toplevel(self.root)
        self.camera_window.title(f"Chup anh - camera {self.camera_index} ({backend})")
        self.camera_window.geometry("1000x720")
        self.camera_window.protocol("WM_DELETE_WINDOW", self.close_camera_window)

        self.camera_preview = ttk.Label(self.camera_window, anchor="center")
        self.camera_preview.pack(fill="both", expand=True, padx=10, pady=10)
        controls = ttk.Frame(self.camera_window, padding=8)
        controls.pack(fill="x")
        ttk.Button(
            controls, text="Chup anh", command=self.save_camera_photo
        ).pack(side="left")
        self.camera_count_label = ttk.Label(controls, text="Da chup: 0 anh")
        self.camera_count_label.pack(side="left", padx=12)
        ttk.Button(
            controls, text="Xong - mo anh de gan nhan", command=self.close_camera_window
        ).pack(side="right")
        self.update_camera_preview()

    def update_camera_preview(self):
        if self.camera_window is None or not self.camera_window.winfo_exists():
            self.close_camera_window()
            return
        rgb = self.camera_module.cvtColor(
            self.camera_frame, self.camera_module.COLOR_BGR2RGB
        )
        preview = Image.fromarray(rgb)
        preview.thumbnail((960, 620), Image.Resampling.LANCZOS)
        photo = ImageTk.PhotoImage(preview)
        self.camera_preview.configure(image=photo)
        self.camera_preview.image = photo

        success, frame = self.camera_capture.read()
        if not success or frame is None:
            messagebox.showerror(
                "Mat ket noi camera",
                "Khong doc duoc frame. Hay dong ung dung khac dang dung webcam.",
                parent=self.camera_window,
            )
            self.close_camera_window()
            return
        self.camera_frame = frame
        self.camera_after_id = self.camera_window.after(30, self.update_camera_preview)

    def save_camera_photo(self):
        if self.camera_frame is None or self.camera_output_dir is None:
            messagebox.showerror("Chua co anh", "Camera chua cung cap frame de chup.")
            return
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        image_path = self.camera_output_dir / f"camera_{timestamp}.jpg"
        suffix = 1
        while image_path.exists():
            image_path = self.camera_output_dir / f"camera_{timestamp}_{suffix}.jpg"
            suffix += 1
        try:
            if not self.camera_module.imwrite(str(image_path), self.camera_frame):
                raise OSError("OpenCV khong ghi duoc anh camera.")
        except (OSError, self.camera_module.error) as exc:
            messagebox.showerror("Luu anh that bai", f"{image_path}\n\n{exc}")
            return

        self.camera_saved_paths.append(image_path)
        self.camera_count_label.config(text=f"Da chup: {len(self.camera_saved_paths)} anh")

    def close_camera_window(self):
        if self.camera_after_id is not None:
            try:
                self.root.after_cancel(self.camera_after_id)
            except tk.TclError:
                pass
        self.camera_after_id = None
        capture = self.camera_capture
        self.camera_capture = None
        if capture is not None:
            capture.release()
        window = self.camera_window
        self.camera_window = None
        self.camera_frame = None
        self.camera_preview = None
        self.camera_module = None
        output_dir = self.camera_output_dir
        saved_paths = self.camera_saved_paths
        self.camera_output_dir = None
        self.camera_saved_paths = []
        self.camera_count_label = None
        if window is not None and window.winfo_exists():
            window.destroy()
        if saved_paths and output_dir is not None:
            if output_dir != self.images_dir:
                self.images_dir = output_dir
                self.labels_dir = default_labels_dir(output_dir)
            self.files = sorted(
                (
                    path for path in self.images_dir.rglob("*")
                    if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
                ),
                key=lambda path: str(path).casefold(),
            )
            latest_path = saved_paths[-1]
            self.index = self.files.index(latest_path)
            self.path_label.config(text=self._path_summary())
            self.load_current()

    def load_current(self):
        path = self.files[self.index]
        self.dirty = False
        try:
            with Image.open(path) as source:
                self.image = source.convert("RGB")
            self.current_size = self.image.size
            label_path = self._label_path(path)
            if label_path.exists():
                self.boxes = parse_yolo_labels(
                    label_path.read_text(encoding="utf-8"), len(self.classes)
                )
            else:
                self.boxes = []
        except (OSError, ValueError) as exc:
            self.image = None
            self.boxes = []
            messagebox.showerror("Khong the mo anh/nhan", f"{path}\n\n{exc}")
        self.selected_box = None
        self.drag_start = None
        self.drag_mode = None
        self.drag_box = None
        self.drag_moved = False
        self.render()
        self.update_status()

    def render(self):
        if not hasattr(self, "canvas"):
            return
        self.canvas.delete("all")
        if self.image is None:
            return
        canvas_width = max(self.canvas.winfo_width(), 1)
        canvas_height = max(self.canvas.winfo_height(), 1)
        image_width, image_height = self.current_size
        self.scale = min(
            (canvas_width - 20) / image_width,
            (canvas_height - 20) / image_height,
        )
        self.scale = max(self.scale, 0.01)
        shown_width = max(1, round(image_width * self.scale))
        shown_height = max(1, round(image_height * self.scale))
        self.offset = ((canvas_width - shown_width) // 2, (canvas_height - shown_height) // 2)
        resized = self.image.resize((shown_width, shown_height), Image.Resampling.LANCZOS)
        self.photo = ImageTk.PhotoImage(resized)
        self.canvas.create_image(*self.offset, image=self.photo, anchor="nw")

        ox, oy = self.offset
        for index, box in enumerate(self.boxes):
            x1 = ox + (box.x_center - box.width / 2) * image_width * self.scale
            y1 = oy + (box.y_center - box.height / 2) * image_height * self.scale
            x2 = ox + (box.x_center + box.width / 2) * image_width * self.scale
            y2 = oy + (box.y_center + box.height / 2) * image_height * self.scale
            color = "#ffca28" if index == self.selected_box else "#00e676"
            self.canvas.create_rectangle(x1, y1, x2, y2, outline=color, width=2)
            self.canvas.create_text(
                x1 + 4, y1 + 3, text=self.classes[box.class_id], fill=color, anchor="nw"
            )
        if self.drag_rect is not None:
            self.canvas.create_rectangle(*self.drag_rect, outline="#ff5252", width=2)

    def _canvas_to_image(self, x, y):
        ox, oy = self.offset
        image_width, image_height = self.current_size
        image_x = (x - ox) / self.scale
        image_y = (y - oy) / self.scale
        if not (0 <= image_x <= image_width and 0 <= image_y <= image_height):
            return None
        return image_x, image_y

    def start_box(self, event):
        if self.image is None:
            return
        point = self._canvas_to_image(event.x, event.y)
        if point is None:
            return
        ox, oy = self.offset
        for index in reversed(range(len(self.boxes))):
            box = self.boxes[index]
            left = ox + (box.x_center - box.width / 2) * self.current_size[0] * self.scale
            right = ox + (box.x_center + box.width / 2) * self.current_size[0] * self.scale
            top = oy + (box.y_center - box.height / 2) * self.current_size[1] * self.scale
            bottom = oy + (box.y_center + box.height / 2) * self.current_size[1] * self.scale
            if left <= event.x <= right and top <= event.y <= bottom:
                self.selected_box = index
                self.drag_mode = "move"
                self.drag_start = point
                self.drag_box = box
                self.drag_moved = False
                self.render()
                return
        self.selected_box = None
        self.drag_mode = "draw"
        self.drag_start = point
        self.drag_box = None
        self.drag_moved = False
        self.drag_rect = (event.x, event.y, event.x, event.y)

    def draw_box(self, event):
        if self.drag_start is None:
            return
        if self.drag_mode == "move":
            image_point = self._canvas_to_image(event.x, event.y)
            if image_point is None:
                ox, oy = self.offset
                image_point = (
                    min(max((event.x - ox) / self.scale, 0), self.current_size[0]),
                    min(max((event.y - oy) / self.scale, 0), self.current_size[1]),
                )
            delta_x = image_point[0] - self.drag_start[0]
            delta_y = image_point[1] - self.drag_start[1]
            if delta_x or delta_y:
                self.drag_moved = True
                self.boxes[self.selected_box] = move_yolo_box(
                    self.drag_box,
                    delta_x,
                    delta_y,
                    *self.current_size,
                )
                self.render()
            return
        if self.drag_mode != "draw":
            return
        ox, oy = self.offset
        image_width, image_height = self.current_size
        end_x = min(max(event.x, ox), ox + image_width * self.scale)
        end_y = min(max(event.y, oy), oy + image_height * self.scale)
        start_x = ox + self.drag_start[0] * self.scale
        start_y = oy + self.drag_start[1] * self.scale
        self.drag_rect = (start_x, start_y, end_x, end_y)
        self.render()

    def finish_box(self, event):
        if self.drag_start is None:
            return
        if self.drag_mode == "move":
            if self.drag_moved:
                self.dirty = True
            self.drag_start = None
            self.drag_mode = None
            self.drag_box = None
            self.drag_moved = False
            self.render()
            self.update_status()
            return
        if self.drag_mode != "draw":
            return
        end = self._canvas_to_image(event.x, event.y)
        if end is None:
            ox, oy = self.offset
            end = (
                min(max((event.x - ox) / self.scale, 0), self.current_size[0]),
                min(max((event.y - oy) / self.scale, 0), self.current_size[1]),
            )
        try:
            box = box_to_yolo(
                self.active_class.get(),
                self.drag_start[0],
                self.drag_start[1],
                end[0],
                end[1],
                *self.current_size,
            )
        except ValueError:
            self.drag_start = None
            self.drag_rect = None
            self.drag_mode = None
            self.render()
            return
        self.boxes.append(box)
        self.selected_box = len(self.boxes) - 1
        self.dirty = True
        self.drag_start = None
        self.drag_rect = None
        self.drag_mode = None
        self.render()
        self.update_status()

    def select_class(self, class_id):
        self.active_class.set(class_id)

    def delete_selected(self):
        if self.selected_box is not None and 0 <= self.selected_box < len(self.boxes):
            self.boxes.pop(self.selected_box)
            self.selected_box = None
            self.dirty = True
            self.render()
            self.update_status()

    def undo_box(self):
        if self.boxes:
            self.boxes.pop()
            self.selected_box = None
            self.dirty = True
            self.render()
            self.update_status()

    def save_current(self):
        if self.image is None:
            return True
        label_path = self._label_path(self.files[self.index])
        try:
            label_path.parent.mkdir(parents=True, exist_ok=True)
            temp_path = label_path.with_name(label_path.name + ".tmp")
            temp_path.write_text(serialize_yolo_labels(self.boxes), encoding="utf-8")
            os.replace(temp_path, label_path)
        except OSError as exc:
            messagebox.showerror("Luu nhan that bai", f"{label_path}\n\n{exc}")
            return False
        self.dirty = False
        self.update_status(saved=True)
        return True

    def update_status(self, saved=False):
        path = self.files[self.index]
        label_path = self._label_path(path)
        if saved or not self.dirty and label_path.exists():
            state = "Da luu"
        elif self.dirty:
            state = "Chua luu"
        else:
            state = "Chua co nhan"
        self.status.config(
            text=f"{self.index + 1}/{len(self.files)}  |  {path.name}  |  "
            f"{len(self.boxes)} box  |  {state}  |  "
            "Keo chuot de ve; keo box de di chuyen; Delete de xoa"
        )

    def change_image(self, new_index):
        if not self.save_current():
            return
        self.index = new_index
        self.load_current()

    def previous_image(self):
        if self.index > 0:
            self.change_image(self.index - 1)

    def next_image(self):
        if self.index + 1 < len(self.files):
            self.change_image(self.index + 1)

    def close(self):
        self.close_camera_window()
        if self.save_current():
            self.root.destroy()

    def run(self):
        self.root.mainloop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, help="Thu muc chua anh (duyet ca thu muc con)")
    parser.add_argument("--labels", type=Path, help="Thu muc luu file nhan YOLO")
    parser.add_argument("--camera", type=int, default=0, help="Chi so webcam khi chup anh")
    parser.add_argument(
        "--classes",
        nargs="+",
        default=list(DEFAULT_CLASSES),
        help="Danh sach lop theo thu tu class_id; mac dinh: can cap paper",
    )
    args = parser.parse_args()

    images_dir = args.images
    if images_dir is None:
        selected = filedialog.askdirectory(title="Chon thu muc anh")
        if not selected:
            return
        images_dir = Path(selected)
    if not images_dir.is_dir():
        parser.error(f"Thu muc anh khong ton tai: {images_dir}")

    labels_dir = args.labels or default_labels_dir(images_dir)
    try:
        YoloLabeler(images_dir, labels_dir, args.classes, args.camera).run()
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
