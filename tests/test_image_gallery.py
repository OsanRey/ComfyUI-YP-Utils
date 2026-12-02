import importlib.util
from pathlib import Path
import sys
import tempfile
import types
import unittest

sys.modules.setdefault("folder_paths", types.SimpleNamespace())
spec = importlib.util.spec_from_file_location("image_gallery", Path(__file__).parents[1] / "image_gallery.py")
gallery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gallery)


class OutputGalleryTests(unittest.TestCase):
    def test_nested_images_pagination_and_non_images(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "nested").mkdir()
            (root / "older.png").write_bytes(b"image")
            (root / "oldest.png").write_bytes(b"image")
            (root / "nested" / "newer.WEBP").write_bytes(b"image")
            (root / "workflow.json").write_text("{}")
            import os
            os.utime(root / "older.png", (100, 100))
            os.utime(root / "oldest.png", (50, 50))
            os.utime(root / "nested" / "newer.WEBP", (200, 200))
            first = gallery.list_output_images(root, 0, 1)
            self.assertEqual(first["total"], 2)
            self.assertEqual(first["next_offset"], 1)
            self.assertEqual(first["folders"], [{"name": "nested", "subfolder": "nested"}])
            self.assertEqual(first["images"][0]["filename"], "older.png")
            self.assertEqual(first["images"][0]["subfolder"], "")
            nested = gallery.list_output_images(root, subfolder="nested")
            self.assertEqual(nested["total"], 1)
            self.assertEqual(nested["images"][0]["filename"], "newer.WEBP")
            second = gallery.list_output_images(root, 1, 1)
            self.assertEqual(second["images"][0]["filename"], "oldest.png")
            self.assertEqual(second["images"][0]["type"], "output")
            self.assertIsNone(second["next_offset"])
            self.assertEqual((root / "older.png").read_bytes(), b"image")

    def test_delete_selection_only_and_validate_whole_batch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            (root / "a.png").write_bytes(b"a")
            (root / "Save" / "a.png").write_bytes(b"b")
            (root / "keep.png").write_bytes(b"keep")
            with self.assertRaises(ValueError):
                gallery.delete_output_images(root, [
                    {"filename": "a.png", "subfolder": ""},
                    {"filename": "keep.png", "subfolder": ".."}])
            self.assertTrue((root / "a.png").exists())
            result = gallery.delete_output_images(root, [
                {"filename": "a.png", "subfolder": ""},
                {"filename": "a.png", "subfolder": "Save"}])
            self.assertEqual(len(result["deleted"]), 2)
            self.assertEqual(result["errors"], [])
            self.assertFalse((root / "a.png").exists())
            self.assertFalse((root / "Save" / "a.png").exists())
            self.assertEqual((root / "keep.png").read_bytes(), b"keep")
            for images in [[], [{"filename": "../keep.png", "subfolder": ""}],
                           [{"filename": "workflow.json", "subfolder": ""}]]:
                with self.assertRaises(ValueError):
                    gallery.delete_output_images(root, images)

    def test_empty_output(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(gallery.list_output_images(directory),
                             {"folders": [], "images": [], "total": 0, "next_offset": None})

    def test_delete_handles_missing_images_and_folders_in_a_batch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "present.png").write_bytes(b"image")
            present = {"filename": "present.png", "subfolder": ""}
            missing = [
                {"filename": "gone.png", "subfolder": ""},
                {"filename": "gone.png", "subfolder": "Old/Nested"},
            ]
            result = gallery.delete_output_images(root, [present, *missing])
            self.assertEqual(result, {"deleted": [present], "missing": missing, "errors": []})
            self.assertFalse((root / "present.png").exists())
            self.assertEqual(gallery.delete_output_images(root, [present])["missing"], [present])

    def test_move_image_into_folder_and_back_preserves_bytes_and_metadata(self):
        import os
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            image = root / "image.png"
            image.write_bytes(b"image-with-embedded-workflow")
            os.utime(image, (100, 100))
            gallery.move_output_image(root, "image.png", "", "Save")
            self.assertFalse(image.exists())
            moved = root / "Save" / "image.png"
            self.assertEqual(moved.read_bytes(), b"image-with-embedded-workflow")
            self.assertEqual(moved.stat().st_mtime, 100)
            gallery.move_output_image(root, "image.png", "Save", "")
            self.assertTrue(image.exists())
            self.assertFalse(moved.exists())

    def test_move_never_overwrites_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            source = root / "image.png"
            target = root / "Save" / "image.png"
            source.write_bytes(b"source")
            target.write_bytes(b"destination")
            with self.assertRaises(FileExistsError):
                gallery.move_output_image(root, "image.png", "", "Save")
            self.assertEqual(source.read_bytes(), b"source")
            self.assertEqual(target.read_bytes(), b"destination")

    def test_conflict_suggests_first_free_number_and_moves_with_selected_name(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            destination = root / "Save"
            destination.mkdir()
            filename = "ComfyUI_00171_.png"
            (root / filename).write_bytes(b"original")
            for name in (filename, "ComfyUI_00171_(1).png", "ComfyUI_00171_(2).png"):
                (destination / name).write_bytes(b"existing")
            with self.assertRaises(gallery.ImageNameConflict) as conflict:
                gallery.move_output_image(root, filename, "", "Save")
            suggestion = conflict.exception.suggested_filename
            self.assertEqual(suggestion, "ComfyUI_00171_(3).png")
            moved_name = gallery.move_output_image(root, filename, "", "Save", suggestion)
            self.assertEqual(moved_name, suggestion)
            self.assertFalse((root / filename).exists())
            self.assertEqual((destination / suggestion).read_bytes(), b"original")
            self.assertEqual((destination / filename).read_bytes(), b"existing")

    def test_conflicting_custom_name_suggests_next_number(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            (root / "image.png").write_bytes(b"original")
            (root / "Save" / "custom(1).png").write_bytes(b"existing")
            with self.assertRaises(gallery.ImageNameConflict) as conflict:
                gallery.move_output_image(root, "image.png", "", "Save", "custom(1).png")
            self.assertEqual(conflict.exception.suggested_filename, "custom(2).png")
            self.assertTrue((root / "image.png").exists())

    def test_rename_cannot_change_extension_or_escape_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            (root / "image.png").write_bytes(b"original")
            for name in ("../outside.png", "outside.png:stream.png", "image.jpg", "invalid?.png"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    gallery.move_output_image(root, "image.png", "", "Save", name)
            self.assertEqual((root / "image.png").read_bytes(), b"original")

    def test_move_rejects_paths_outside_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "image.png").write_bytes(b"image")
            for filename, source, target in [
                ("../image.png", "", ""), ("image.png", "", "../elsewhere"),
                ("image.png", "../elsewhere", ""), ("image.png", "", "D:/elsewhere"),
                ("image.png:stream.png", "", ""),
            ]:
                with self.subTest(filename=filename, source=source, target=target):
                    with self.assertRaises(ValueError):
                        gallery.move_output_image(root, filename, source, target)
            self.assertEqual((root / "image.png").read_bytes(), b"image")

    def test_failed_copy_keeps_original_and_removes_partial_destination(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Save").mkdir()
            source = root / "image.png"
            source.write_bytes(b"original")

            def interrupted_copy(original, moved):
                moved.write(b"partial")
                raise OSError("Disk full")

            with patch.object(gallery.shutil, "copyfileobj", interrupted_copy):
                with self.assertRaises(OSError):
                    gallery.move_output_image(root, "image.png", "", "Save")
            self.assertEqual(source.read_bytes(), b"original")
            self.assertFalse((root / "Save" / "image.png").exists())

    def test_png_info_reads_embedded_text_and_dimensions(self):
        from PIL import Image, PngImagePlugin
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.png"
            metadata = PngImagePlugin.PngInfo()
            metadata.add_text("workflow", '{"nodes": []}')
            metadata.add_text("prompt", '{"1":{"inputs":{"seed":42}}}')
            metadata.add_text("parameters", "hello <script> text")
            Image.new("RGB", (32, 48)).save(path, pnginfo=metadata)
            info = gallery.read_image_info(path)
            self.assertEqual((info["width"], info["height"], info["format"]), (32, 48, "PNG"))
            self.assertEqual(info["metadata"]["workflow"], '{"nodes": []}')
            self.assertEqual(info["metadata"]["parameters"], "hello <script> text")

    def test_no_metadata_is_explicitly_empty(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.jpg"
            Image.new("RGB", (20, 20)).save(path)
            self.assertEqual(gallery.read_image_info(path)["metadata"], {})


if __name__ == "__main__":
    unittest.main()
