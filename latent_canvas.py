"""Resolution selection and standard empty image latents in a single node."""
import math


RATIOS = {
    "1:1 (Square)": (1, 1),
    "2:3 (Portrait Photo)": (2, 3),
    "3:2 (Photo)": (3, 2),
    "3:4 (Portrait Standard)": (3, 4),
    "4:3 (Standard)": (4, 3),
    "4:5 (Portrait)": (4, 5),
    "5:4 (Landscape)": (5, 4),
    "5:7 (Portrait Print)": (5, 7),
    "7:5 (Landscape Print)": (7, 5),
    "7:10 (Portrait Poster)": (7, 10),
    "10:7 (Landscape Poster)": (10, 7),
    "3:5 (Portrait Tall)": (3, 5),
    "5:3 (Landscape Wide)": (5, 3),
    "10:16 (Portrait Display)": (10, 16),
    "16:10 (Display)": (16, 10),
    "9:16 (Portrait Widescreen)": (9, 16),
    "16:9 (Widescreen)": (16, 9),
    "9:21 (Tall)": (9, 21),
    "21:9 (Ultrawide)": (21, 9),
    "9:32 (Portrait Superwide)": (9, 32),
    "32:9 (Superwide)": (32, 9),
    "1:2 (Portrait Long)": (1, 2),
    "2:1 (Panorama)": (2, 1),
    "1:3 (Portrait Strip)": (1, 3),
    "3:1 (Wide Panorama)": (3, 1),
    "1:4 (Vertical Strip)": (1, 4),
    "4:1 (Banner)": (4, 1),
    "Custom": None,
}
MAX_SIZE = 8192


def canvas_resolution(aspect_ratio, megapixels, multiple=8, custom_width=1024, custom_height=1024):
    if aspect_ratio not in RATIOS:
        raise ValueError("Unknown aspect ratio")
    multiple = int(multiple)
    if multiple not in (8, 16, 32, 64):
        raise ValueError("Resolution multiple must be 8, 16, 32 or 64")
    if aspect_ratio == "Custom":
        width, height = float(custom_width), float(custom_height)
    else:
        megapixels = float(megapixels)
        if not math.isfinite(megapixels) or not 0.0625 <= megapixels <= 16:
            raise ValueError("Megapixels must be between 0.0625 and 16")
        x, y = RATIOS[aspect_ratio]
        area = megapixels * 1024 * 1024
        width, height = math.sqrt(area * x / y), math.sqrt(area * y / x)
    if any(not math.isfinite(value) or not 64 <= value <= MAX_SIZE for value in (width, height)):
        raise ValueError(f"Dimensions must be between 64 and {MAX_SIZE} pixels")
    # Match JavaScript Math.round for positive half-way values.
    snap = lambda value: max(64, min(MAX_SIZE, math.floor(value / multiple + 0.5) * multiple))
    return snap(width), snap(height)


class LatentCanvas:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "aspect_ratio": (list(RATIOS), {"default": "1:1 (Square)",
                    "tooltip": "Пропорции изображения. Custom — размер вручную."}),
                "megapixels": ("FLOAT", {"default": 1.0, "min": 0.0625, "max": 16.0, "step": 0.05,
                    "tooltip": "Размер изображения: 1.0 = площадь 1024 × 1024. В Custom не используется."}),
                "batch_size": ("INT", {"default": 1, "min": 1, "max": 64, "step": 1,
                    "tooltip": "Количество изображений за один запуск."}),
                "multiple": (["8", "16", "32", "64"], {"default": "8",
                    "tooltip": "Округление сторон до кратного числа пикселей. 8 — как у Empty Latent Image."}),
                "custom_width": ("INT", {"default": 1024, "min": 64, "max": MAX_SIZE, "step": 8,
                    "tooltip": "Ширина в режиме Custom. Итог округляется по multiple."}),
                "custom_height": ("INT", {"default": 1024, "min": 64, "max": MAX_SIZE, "step": 8,
                    "tooltip": "Высота в режиме Custom. Итог округляется по multiple."}),
                "manual_size": ("BOOLEAN", {"default": False,
                    "label_on": "Ручной размер", "label_off": "По пропорциям",
                    "tooltip": "Включить ручную ширину и высоту. Пропорции переключатся на Custom."}),
                "resolution_preview": ("STRING", {"default": "1024 × 1024\n1.00 MP", "multiline": True,
                    "tooltip": "Графический предпросмотр размера. Потяните его вход на границу субграфа, чтобы вывести блок наружу."}),
            },
            "optional": {
                "resolution_summary": ("STRING", {"default": "1024 × 1024 · 1.00 MP · 1 шт.", "multiline": False,
                    "tooltip": "Краткая строка разрешения, площади и количества изображений. Можно вывести на субграф."}),
                "all_formats": ("BOOLEAN", {"default": False,
                    "tooltip": "Показать дополнительные пропорции в списке форматов."}),
                "swap_sides": ("BOOLEAN", {"default": False,
                    "tooltip": "Вход для переноса кнопки «Поменять стороны» на субграф."}),
            },
        }

    RETURN_TYPES = ("LATENT", "INT", "INT")
    RETURN_NAMES = ("latent", "width", "height")
    FUNCTION = "generate"
    CATEGORY = "YP Utils"
    DESCRIPTION = "Пропорции, размер и пустой LATENT для генерации изображений. Совместим со стандартным KSampler, в том числе с Anima."
    SEARCH_ALIASES = ["resolution", "empty latent", "size", "разрешение", "размер"]

    def generate(self, aspect_ratio, megapixels, batch_size, multiple="8", custom_width=1024, custom_height=1024,
                 manual_size=False, resolution_preview="", resolution_summary="", all_formats=False, swap_sides=False):
        import torch
        import comfy.model_management as mm

        width, height = canvas_resolution("Custom" if manual_size else aspect_ratio,
                                          megapixels, multiple, custom_width, custom_height)
        batch_size = int(batch_size)
        if not 1 <= batch_size <= 64:
            raise ValueError("Batch size must be between 1 and 64")
        # Use the standard EmptyLatentImage contract. KSampler adjusts empty
        # channels/dimensions for the connected model, including Anima/Wan21.
        samples = torch.zeros([batch_size, 4, height // 8, width // 8],
                              device=mm.intermediate_device(), dtype=mm.intermediate_dtype())
        return {"ui": {"yp_latent_resolution": [{"width": width, "height": height, "batch": batch_size,
                                                 "aspect_ratio": "Custom" if manual_size else aspect_ratio}]},
                "result": ({"samples": samples, "downscale_ratio_spacial": 8}, width, height)}
