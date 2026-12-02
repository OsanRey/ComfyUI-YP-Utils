"""Image index and file management for the Image Feed gallery."""
import asyncio
import re
import shutil
from pathlib import Path

from aiohttp import web
import folder_paths
from PIL import Image

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif"}


def output_directory(root, subfolder, *, allow_missing=False):
    if not isinstance(subfolder, str):
        raise ValueError("Invalid output subfolder")
    subfolder = subfolder.replace("\\", "/")
    if subfolder.startswith("/") or ":" in subfolder or any(
        part in (".", "..") for part in subfolder.split("/")
    ):
        raise ValueError("Invalid output subfolder")
    root = Path(root).resolve()
    cursor = root
    for part in Path(subfolder).parts:
        cursor = cursor / part
        if cursor.is_symlink() or getattr(cursor, "is_junction", lambda: False)():
            raise ValueError("Invalid output subfolder")
    current = cursor.resolve()
    if not current.is_relative_to(root) or (
        not current.is_dir() and (not allow_missing or current.exists())
    ):
        raise ValueError("Invalid output subfolder")
    return current


def validate_image_filename(filename):
    if (not isinstance(filename, str) or not filename or filename in (".", "..")
            or any(char in filename for char in '/\\:<>"|?*')
            or any(ord(char) < 32 for char in filename)
            or Path(filename).suffix.lower() not in IMAGE_EXTENSIONS):
        raise ValueError("Invalid image filename")


class ImageNameConflict(FileExistsError):
    def __init__(self, directory, filename):
        super().__init__("An image with this name already exists")
        path = Path(filename)
        stem = re.sub(r"\(\d+\)$", "", path.stem)
        number = 1
        while True:
            candidate = directory / f"{stem}({number}){path.suffix}"
            if not candidate.exists() and not candidate.is_symlink():
                self.suggested_filename = candidate.name
                break
            number += 1


def move_output_image(root, filename, subfolder, destination, target_filename=None):
    validate_image_filename(filename)
    if target_filename is None:
        target_filename = filename
    validate_image_filename(target_filename)
    if Path(target_filename).suffix.lower() != Path(filename).suffix.lower():
        raise ValueError("Image extension must stay unchanged")
    source = output_directory(root, subfolder) / filename
    target = output_directory(root, destination) / target_filename
    if source.is_symlink() or not source.is_file():
        raise FileNotFoundError("Image not found")
    if source == target:
        return target.name
    # Exclusive creation prevents overwriting an existing destination on any OS.
    created = False
    try:
        with source.open("rb") as original:
            try:
                moved = target.open("xb")
            except FileExistsError:
                raise ImageNameConflict(target.parent, target.name) from None
            with moved:
                created = True
                shutil.copyfileobj(original, moved)
        shutil.copystat(source, target)
        source.unlink()
    except BaseException:
        if created:
            target.unlink(missing_ok=True)
        raise
    return target.name


def delete_output_images(root, images):
    if not isinstance(images, list) or not 1 <= len(images) <= 500:
        raise ValueError("Select between 1 and 500 images")
    paths = {}
    # Validate the entire request before touching any files.
    for image in images:
        if not isinstance(image, dict):
            raise ValueError("Invalid image")
        filename = image.get("filename")
        validate_image_filename(filename)
        path = output_directory(root, image.get("subfolder"), allow_missing=True) / filename
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError("Invalid image file")
        paths[path] = {"filename": filename, "subfolder": image["subfolder"]}
    deleted, missing, errors = [], [], []
    for path, image in paths.items():
        try:
            path.unlink()
            deleted.append(image)
        except FileNotFoundError:
            missing.append(image)
        except OSError:
            errors.append(image)
    return {"deleted": deleted, "missing": missing, "errors": errors}


def list_output_images(root, offset=0, limit=100, subfolder=""):
    root = Path(root).resolve()
    current = output_directory(root, subfolder)

    folders = []
    for path in current.iterdir():
        if path.is_symlink() or not path.is_dir():
            continue
        relative = path.relative_to(root).as_posix()
        folders.append({"name": path.name, "subfolder": relative})
    folders.sort(key=lambda item: item["name"].casefold())

    images = []
    for path in current.iterdir():
        if path.is_symlink() or not path.is_file() or path.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        images.append({"filename": path.name, "subfolder": subfolder.strip("/\\"),
                       "type": "output", "modified": stat.st_mtime_ns / 1_000_000})
    images.sort(key=lambda image: (-image["modified"], image["filename"].casefold()))
    end = offset + limit
    return {"folders": folders, "images": images[offset:end], "total": len(images),
            "next_offset": end if end < len(images) else None}


def register_gallery_routes(server):
    @server.routes.post("/yp-utils/delete-output-images")
    async def delete_images(request):
        try:
            data = await request.json()
            if not isinstance(data, dict):
                raise ValueError("Invalid request")
            result = await asyncio.to_thread(
                delete_output_images, folder_paths.get_output_directory(), data.get("images")
            )
        except (ValueError, TypeError):
            return web.Response(status=400, text="Недопустимый файл или папка. Обновите галерею.")
        except OSError:
            return web.Response(status=400, text="Не удалось удалить файлы. Проверьте доступ к папке.")
        return web.json_response(result)

    @server.routes.post("/yp-utils/move-output-image")
    async def move_image(request):
        try:
            data = await request.json()
            if not isinstance(data, dict):
                raise ValueError("Invalid request")
            filename = await asyncio.to_thread(
                move_output_image, folder_paths.get_output_directory(),
                data.get("filename"), data.get("subfolder"), data.get("destination"),
                data.get("target_filename")
            )
        except ImageNameConflict as error:
            return web.json_response({"suggested_filename": error.suggested_filename}, status=409)
        except FileNotFoundError:
            raise web.HTTPNotFound(text="Изображение или папка больше не существует. Обновите галерею.")
        except (ValueError, TypeError):
            raise web.HTTPBadRequest(text="Недопустимый путь изображения или папки.")
        except OSError:
            raise web.HTTPBadRequest(text="Не удалось переместить файл. Проверьте доступ к файлу и папке.")
        return web.json_response({"ok": True, "filename": filename})

    @server.routes.get("/yp-utils/image-info")
    async def image_info(request):
        image_type = request.query.get("type", "output")
        roots = {"output": folder_paths.get_output_directory, "temp": folder_paths.get_temp_directory}
        if image_type not in roots:
            raise web.HTTPBadRequest(text="Unsupported image folder")
        root = Path(roots[image_type]()).resolve()
        path = (root / request.query.get("subfolder", "") / request.query.get("filename", "")).resolve()
        if not path.is_relative_to(root) or path.suffix.lower() not in IMAGE_EXTENSIONS:
            raise web.HTTPBadRequest(text="Invalid image path")
        try:
            result = await asyncio.to_thread(read_image_info, path)
        except FileNotFoundError:
            raise web.HTTPNotFound(text="Image not found")
        except (OSError, ValueError):
            raise web.HTTPBadRequest(text="Cannot read image metadata")
        return web.json_response(result)

    @server.routes.get("/yp-utils/output-images")
    async def output_images(request):
        try:
            offset = max(0, int(request.query.get("offset", "0")))
            limit = max(1, min(200, int(request.query.get("limit", "100"))))
        except ValueError:
            raise web.HTTPBadRequest(text="Invalid gallery pagination")
        subfolder = request.query.get("subfolder", "").replace("\\", "/")
        if subfolder.startswith("/") or any(part in (".", "..") for part in subfolder.split("/")):
            raise web.HTTPBadRequest(text="Invalid gallery subfolder")
        try:
            result = await asyncio.to_thread(
                list_output_images, folder_paths.get_output_directory(), offset, limit, subfolder
            )
        except (OSError, ValueError):
            raise web.HTTPBadRequest(text="Invalid gallery subfolder")
        return web.json_response(result)


def read_image_info(path):
    with Image.open(path) as image:
        metadata = {key: value for key, value in image.info.items() if isinstance(value, str)}
        return {"filename": Path(path).name, "width": image.width, "height": image.height,
                "format": image.format, "metadata": metadata}
