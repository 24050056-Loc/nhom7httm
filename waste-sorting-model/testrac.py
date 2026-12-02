# ============================================================
# TRASH AI - WASTE DETECTION PANEL
# Model: Local YOLO checkpoint weights/best.pt
# Interface: Tkinter floating panel on the left
# ============================================================

import os
import threading
from collections import Counter

import tkinter as tk
from tkinter import filedialog, messagebox
from tkinter.scrolledtext import ScrolledText

import cv2
import mss
from PIL import Image, ImageTk
from ultralytics import YOLO


# ============================================================
# CONFIGURATION
# ============================================================

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

MODEL_PATH = os.path.join(
    BASE_DIR,
    "weights",
    "best.pt"
)

PANEL_WIDTH = 400
PANEL_HEIGHT = 850

CONFIDENCE = 0.25
IMAGE_SIZE = 640

# Vùng chụp màn hình:
# Bỏ khu vực panel bên trái, nhận diện màn hình phía bên phải.
CAPTURE_LEFT_OFFSET = PANEL_WIDTH

# Kích thước ảnh preview
PREVIEW_WIDTH = 360
PREVIEW_HEIGHT = 280


# ============================================================
# TRANSLATE CLASS NAMES TO VIETNAMESE
# ============================================================

VI_LABELS = {
    "paper bag": "Túi giấy",
    "orange": "Cam",
    "leaf": "Lá cây",
    "cigarette": "Thuốc lá",
    "paper cup": "Ly giấy",
    "banana": "Chuối",
    "apple": "Táo",
    "paper": "Giấy",
    "juice box": "Hộp nước ép",
    "egg": "Trứng",
    "plastic packet": "Gói nhựa",
    "bottle": "Chai",
    "plastic food packet": "Túi thực phẩm nhựa",
    "food container": "Hộp đựng thực phẩm",
    "bolt": "Bu lông",
    "nut": "Đai ốc",
    "aluminum can": "Lon nhôm",
    "aluminum foil": "Giấy bạc",
    "battery": "Pin",
}


# ============================================================
# WASTE GROUPS
# ============================================================

CATEGORY_MAP = {
    # Organic
    "orange": "Hữu cơ",
    "leaf": "Hữu cơ",
    "banana": "Hữu cơ",
    "apple": "Hữu cơ",
    "egg": "Hữu cơ",

    # Paper
    "paper bag": "Giấy",
    "paper cup": "Giấy",
    "paper": "Giấy",
    "juice box": "Bao bì hỗn hợp",

    # Plastic
    "plastic packet": "Nhựa",
    "plastic food packet": "Nhựa",
    "food container": "Nhựa",

    # Metal
    "bolt": "Kim loại",
    "nut": "Kim loại",
    "aluminum can": "Kim loại",
    "aluminum foil": "Kim loại",

    # Other
    "cigarette": "Rác còn lại",
    "battery": "Nguy hại",
}

CATEGORY_COLORS = {
    "Hữu cơ": "#22C55E",
    "Giấy": "#F59E0B",
    "Nhựa": "#3B82F6",
    "Kim loại": "#94A3B8",
    "Nguy hại": "#EF4444",
    "Bao bì hỗn hợp": "#A855F7",
    "Rác còn lại": "#64748B",
    "Chưa xác định": "#9CA3AF",
}


# ============================================================
# APPLICATION
# ============================================================

class TrashAI:

    def __init__(self, root):

        self.root = root

        self.root.title("TRASH AI - Waste Detection")

        self.root.geometry(
            f"{PANEL_WIDTH}x{PANEL_HEIGHT}+0+30"
        )

        self.root.minsize(
            PANEL_WIDTH,
            650
        )

        self.root.configure(
            bg="#0F172A"
        )

        self.root.resizable(
            False,
            True
        )

        # Always on top
        self.always_on_top = True

        self.root.attributes(
            "-topmost",
            True
        )

        # Model
        self.model = None

        # State
        self.busy = False
        self.preview_photo = None
        self.current_image = None

        self.create_interface()

        # Load model asynchronously
        threading.Thread(
            target=self.load_model,
            daemon=True
        ).start()


    # ========================================================
    # USER INTERFACE
    # ========================================================

    def create_interface(self):

        # Header
        header = tk.Frame(
            self.root,
            bg="#0F172A"
        )

        header.pack(
            fill="x",
            padx=15,
            pady=(15, 5)
        )

        tk.Label(
            header,
            text="♻ TRASH AI",
            font=("Segoe UI", 24, "bold"),
            bg="#0F172A",
            fg="#22C55E"
        ).pack()

        tk.Label(
            header,
            text="AI WASTE DETECTION SYSTEM",
            font=("Segoe UI", 9),
            bg="#0F172A",
            fg="#94A3B8"
        ).pack(pady=3)


        # Status
        self.status_label = tk.Label(
            self.root,
            text="● ĐANG TẢI MODEL...",
            font=("Segoe UI", 10, "bold"),
            bg="#0F172A",
            fg="#F59E0B"
        )

        self.status_label.pack(
            pady=8
        )


        # Screen capture button
        self.capture_button = tk.Button(
            self.root,
            text="📷 NHẬN DIỆN MÀN HÌNH BÊN PHẢI",
            command=self.capture_screen,
            font=("Segoe UI", 10, "bold"),
            bg="#16A34A",
            fg="white",
            activebackground="#15803D",
            activeforeground="white",
            height=2,
            relief="flat",
            cursor="hand2"
        )

        self.capture_button.pack(
            fill="x",
            padx=15,
            pady=5
        )


        # Select image button
        self.select_button = tk.Button(
            self.root,
            text="📁 CHỌN ẢNH TỪ MÁY",
            command=self.select_image,
            font=("Segoe UI", 10, "bold"),
            bg="#2563EB",
            fg="white",
            activebackground="#1D4ED8",
            activeforeground="white",
            height=2,
            relief="flat",
            cursor="hand2"
        )

        self.select_button.pack(
            fill="x",
            padx=15,
            pady=5
        )


        # Always on top button
        self.top_button = tk.Button(
            self.root,
            text="📌 TẮT CHẾ ĐỘ LUÔN NỔI",
            command=self.toggle_topmost,
            font=("Segoe UI", 9),
            bg="#334155",
            fg="white",
            activebackground="#475569",
            activeforeground="white",
            relief="flat"
        )

        self.top_button.pack(
            fill="x",
            padx=15,
            pady=5
        )


        # Preview frame
        preview_frame = tk.Frame(
            self.root,
            bg="#1E293B",
            height=PREVIEW_HEIGHT
        )

        preview_frame.pack(
            fill="x",
            padx=15,
            pady=10
        )

        preview_frame.pack_propagate(
            False
        )


        self.preview_label = tk.Label(
            preview_frame,
            text="ẢNH PHÂN TÍCH\n\n"
                 "Chọn ảnh hoặc chụp màn hình\n"
                 "để AI nhận diện rác",
            font=("Segoe UI", 10),
            bg="#1E293B",
            fg="#94A3B8",
            justify="center"
        )

        self.preview_label.pack(
            fill="both",
            expand=True
        )


        # Statistics title
        tk.Label(
            self.root,
            text="📊 THỐNG KÊ KẾT QUẢ",
            font=("Segoe UI", 13, "bold"),
            bg="#0F172A",
            fg="white"
        ).pack(
            pady=(5, 8)
        )


        # Results
        self.result_box = ScrolledText(
            self.root,
            font=("Consolas", 10),
            bg="#1E293B",
            fg="#E2E8F0",
            insertbackground="white",
            relief="flat",
            padx=10,
            pady=10,
            wrap="word"
        )

        self.result_box.pack(
            fill="both",
            expand=True,
            padx=15,
            pady=5
        )


        # Footer
        tk.Label(
            self.root,
            text="YOLO • LOCAL AI INFERENCE",
            font=("Segoe UI", 8),
            bg="#0F172A",
            fg="#64748B"
        ).pack(
            pady=8
        )


        self.write(
            "════════════════════════════════\n"
            " TRASH AI INITIALIZING...\n"
            "════════════════════════════════\n\n"
        )


    # ========================================================
    # LOAD MODEL
    # ========================================================

    def load_model(self):

        try:

            if not os.path.exists(MODEL_PATH):

                raise FileNotFoundError(
                    "Không tìm thấy model:\n"
                    + MODEL_PATH
                )

            self.write_thread_safe(
                "Đang tải model YOLO...\n"
            )

            self.model = YOLO(
                MODEL_PATH
            )

            self.root.after(
                0,
                self.on_model_loaded
            )

        except Exception as error:

            self.root.after(
                0,
                lambda e=str(error):
                    self.on_model_error(e)
            )


    def on_model_loaded(self):

        self.status_label.config(
            text="● AI ĐÃ SẴN SÀNG",
            fg="#22C55E"
        )

        self.write(
            "Model loaded successfully!\n"
        )

        self.write(
            f"Model path: {MODEL_PATH}\n"
        )

        self.write(
            f"Classes: {self.model.names}\n\n"
        )


    def on_model_error(self, error):

        self.status_label.config(
            text="● LỖI MODEL",
            fg="#EF4444"
        )

        self.write(
            "\nMODEL ERROR:\n"
            + error
            + "\n"
        )

        messagebox.showerror(
            "Model Error",
            error
        )


    # ========================================================
    # CAPTURE SCREEN
    # ========================================================

    def capture_screen(self):

        if self.busy:
            return

        try:

            with mss.mss() as sct:

                monitor = sct.monitors[1]

                left = (
                    monitor["left"]
                    + CAPTURE_LEFT_OFFSET
                )

                top = monitor["top"]

                width = (
                    monitor["width"]
                    - CAPTURE_LEFT_OFFSET
                )

                height = monitor["height"]

                if width <= 0:

                    raise ValueError(
                        "Không có vùng màn hình hợp lệ."
                    )

                region = {
                    "left": left,
                    "top": top,
                    "width": width,
                    "height": height
                }

                screenshot = sct.grab(
                    region
                )

                image = Image.frombytes(
                    "RGB",
                    screenshot.size,
                    screenshot.rgb
                )

                self.current_image = image

                self.run_detection(
                    image
                )

        except Exception as error:

            messagebox.showerror(
                "Capture Error",
                str(error)
            )


    # ========================================================
    # SELECT IMAGE
    # ========================================================

    def select_image(self):

        if self.busy:
            return

        file_path = filedialog.askopenfilename(
            title="Chọn hình ảnh để nhận diện",
            filetypes=[
                (
                    "Image files",
                    "*.jpg *.jpeg *.png *.bmp *.webp"
                )
            ]
        )

        if not file_path:
            return

        try:

            image = Image.open(
                file_path
            ).convert("RGB")

            self.current_image = image

            self.run_detection(
                image
            )

        except Exception as error:

            messagebox.showerror(
                "Image Error",
                str(error)
            )


    # ========================================================
    # START DETECTION
    # ========================================================

    def run_detection(self, image):

        if self.model is None:

            messagebox.showwarning(
                "Model",
                "Model chưa tải xong."
            )

            return

        if self.busy:
            return

        self.busy = True

        self.status_label.config(
            text="● ĐANG PHÂN TÍCH...",
            fg="#F59E0B"
        )

        self.write(
            "\n════════════════════════════════\n"
            " BẮT ĐẦU PHÂN TÍCH\n"
            "════════════════════════════════\n"
        )

        threading.Thread(
            target=self.process_image,
            args=(image.copy(),),
            daemon=True
        ).start()


    # ========================================================
    # YOLO INFERENCE
    # ========================================================

    def process_image(self, image):

        try:

            results = self.model.predict(
                source=image,
                conf=CONFIDENCE,
                imgsz=IMAGE_SIZE,
                verbose=False
            )

            result = results[0]

            # Render bounding boxes
            plotted = result.plot()

            # BGR to RGB
            plotted = cv2.cvtColor(
                plotted,
                cv2.COLOR_BGR2RGB
            )

            annotated_image = Image.fromarray(
                plotted
            )


            # Detection counts
            class_counts = Counter()
            category_counts = Counter()
            detection_details = []


            for box in result.boxes:

                class_id = int(
                    box.cls.item()
                )

                confidence = float(
                    box.conf.item()
                )

                original_name = self.model.names[
                    class_id
                ]

                normalized_name = (
                    str(original_name)
                    .strip()
                    .lower()
                )

                display_name = VI_LABELS.get(
                    normalized_name,
                    str(original_name)
                )

                category = CATEGORY_MAP.get(
                    normalized_name,
                    "Chưa xác định"
                )


                class_counts[
                    display_name
                ] += 1

                category_counts[
                    category
                ] += 1


                detection_details.append({
                    "name": display_name,
                    "category": category,
                    "confidence": confidence
                })


            # Update GUI
            self.root.after(
                0,
                lambda img=annotated_image.copy():
                    self.show_image(img)
            )

            self.root.after(
                0,
                lambda c=class_counts.copy(),
                       g=category_counts.copy(),
                       d=list(detection_details):
                    self.show_statistics(c, g, d)
            )

            total = len(
                detection_details
            )

            self.root.after(
                0,
                lambda t=total:
                    self.status_label.config(
                        text=f"● HOÀN TẤT • {t} VẬT THỂ",
                        fg="#22C55E"
                    )
            )


        except Exception as error:

            self.root.after(
                0,
                lambda e=str(error):
                    self.write(
                        "\nLỖI NHẬN DIỆN:\n"
                        + e
                        + "\n"
                    )
            )

            self.root.after(
                0,
                lambda:
                    self.status_label.config(
                        text="● LỖI NHẬN DIỆN",
                        fg="#EF4444"
                    )
            )

        finally:

            self.busy = False


    # ========================================================
    # DISPLAY IMAGE
    # ========================================================

    def show_image(self, image):

        image = image.copy()

        image.thumbnail(
            (
                PREVIEW_WIDTH,
                PREVIEW_HEIGHT
            )
        )

        self.preview_photo = ImageTk.PhotoImage(
            image
        )

        self.preview_label.config(
            image=self.preview_photo,
            text=""
        )


    # ========================================================
    # STATISTICS
    # ========================================================

    def show_statistics(
        self,
        class_counts,
        category_counts,
        detections
    ):

        self.result_box.delete(
            "1.0",
            tk.END
        )


        total = sum(
            class_counts.values()
        )


        self.result_box.insert(
            tk.END,
            "══════════════════════════════\n"
        )

        self.result_box.insert(
            tk.END,
            "       TỔNG QUAN\n"
        )

        self.result_box.insert(
            tk.END,
            "══════════════════════════════\n\n"
        )

        self.result_box.insert(
            tk.END,
            f"Tổng vật thể: {total}\n"
        )

        self.result_box.insert(
            tk.END,
            f"Số loại vật thể: {len(class_counts)}\n\n"
        )


        # Group statistics
        self.result_box.insert(
            tk.END,
            "──── PHÂN LOẠI NHÓM ────\n\n"
        )

        category_order = [
            "Hữu cơ",
            "Giấy",
            "Nhựa",
            "Kim loại",
            "Bao bì hỗn hợp",
            "Nguy hại",
            "Rác còn lại",
            "Chưa xác định"
        ]

        for category in category_order:

            count = category_counts.get(
                category,
                0
            )

            if count > 0:

                self.result_box.insert(
                    tk.END,
                    f"  {category}: {count}\n"
                )


        # Individual classes
        self.result_box.insert(
            tk.END,
            "\n──── CHI TIẾT VẬT THỂ ────\n\n"
        )

        if not class_counts:

            self.result_box.insert(
                tk.END,
                "Không phát hiện vật thể.\n"
            )

        else:

            for name, count in class_counts.most_common():

                self.result_box.insert(
                    tk.END,
                    f"  • {name}: {count}\n"
                )


        # Confidence details
        self.result_box.insert(
            tk.END,
            "\n──── CHI TIẾT AI ────\n\n"
        )

        if not detections:

            self.result_box.insert(
                tk.END,
                "Không có kết quả nhận diện.\n"
            )

        else:

            for index, item in enumerate(
                detections,
                start=1
            ):

                confidence = (
                    item["confidence"]
                    * 100
                )

                self.result_box.insert(
                    tk.END,
                    f"{index}. {item['name']}\n"
                )

                self.result_box.insert(
                    tk.END,
                    f"   Nhóm: {item['category']}\n"
                )

                self.result_box.insert(
                    tk.END,
                    f"   Confidence: {confidence:.2f}%\n\n"
                )


        self.result_box.see(
            tk.END
        )


    # ========================================================
    # WRITE TEXT
    # ========================================================

    def write(self, text):

        self.result_box.insert(
            tk.END,
            text
        )

        self.result_box.see(
            tk.END
        )


    def write_thread_safe(self, text):

        self.root.after(
            0,
            lambda t=text: self.write(t)
        )


    # ========================================================
    # ALWAYS ON TOP
    # ========================================================

    def toggle_topmost(self):

        self.always_on_top = (
            not self.always_on_top
        )

        self.root.attributes(
            "-topmost",
            self.always_on_top
        )

        if self.always_on_top:

            self.top_button.config(
                text="📌 TẮT CHẾ ĐỘ LUÔN NỔI"
            )

        else:

            self.top_button.config(
                text="📌 BẬT CHẾ ĐỘ LUÔN NỔI"
            )


# ============================================================
# MAIN
# ============================================================

if __name__ == "__main__":

    root = tk.Tk()

    app = TrashAI(
        root
    )

    root.mainloop()