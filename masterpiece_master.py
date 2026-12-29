"""Named quality-tag presets; execution always uses the text saved in the workflow."""
import asyncio
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import RLock
from uuid import uuid4

from aiohttp import web

DEFAULT_TAGS = "masterpiece, best quality, amazing quality, very awa, absurdres, newest, very aesthetic, depth of field, highres,"
PRESETS_FILE = Path(__file__).with_name("masterpiece_master_presets.json")
NEGATIVE_FILE = Path(__file__).with_name("negative_master_presets.json")
_LOCK = RLock()


def read_presets(path=PRESETS_FILE, *, negative=False):
    path = Path(path)
    # Use packaged presets until the first edit creates a separate local library.
    if not path.exists() and path == Path(__file__).with_name(
        "negative_master_presets.json" if negative else "masterpiece_master_presets.json"
    ):
        path = path.parent / "presets" / ("negative_master.json" if negative else "masterpiece_master.json")
    if not path.exists():
        if negative:
            return []
        return [{"id": "base", "name": "Базовый", "text": DEFAULT_TAGS}]
    data = json.loads(path.read_text(encoding="utf-8"))
    entries = data.get("presets") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not (0 if negative else 1) <= len(entries) <= 200:
        raise ValueError(f"Файл наборов повреждён. Проверьте {path.name}.")
    ids, names = set(), set()
    for item in entries:
        if not isinstance(item, dict) or not all(isinstance(item.get(key), str) for key in ("id", "name", "text")):
            raise ValueError("Неверный формат набора.")
        if not item["id"] or not item["name"].strip() or item["id"] in ids or item["name"].casefold() in names:
            raise ValueError("В файле есть пустые или повторяющиеся имена наборов.")
        ids.add(item["id"]); names.add(item["name"].casefold())
    return entries


def change_preset(data, path=PRESETS_FILE, *, negative=False):
    if not isinstance(data, dict):
        raise ValueError("Неверный запрос.")
    with _LOCK:
        entries = read_presets(path, negative=negative)
        action = data.get("action")
        entry = next((item for item in entries if item["id"] == data.get("id")), None)
        if action not in ("create", "update", "rename", "delete"):
            raise ValueError("Неизвестное действие.")
        if action != "create" and entry is None:
            raise ValueError("Набор уже удалён. Выберите другой набор или сохраните новый.")
        if action in ("create", "rename"):
            name = data.get("name")
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
                raise ValueError("Введите имя набора (до 80 символов).")
            name = name.strip()
            if negative and (name.casefold() == "без негатива" or name.casefold().startswith("негатив · ")):
                raise ValueError("Имя зарезервировано для встроенных наборов.")
            if any(item is not entry and item["name"].casefold() == name.casefold() for item in entries):
                raise ValueError("Набор с таким именем уже существует.")
        if action in ("create", "update"):
            text = data.get("text")
            if not isinstance(text, str) or len(text) > 100000:
                raise ValueError("Текст набора должен быть не длиннее 100000 символов.")
        if action == "create":
            if len(entries) >= 200:
                raise ValueError("Достигнут лимит в 200 наборов.")
            entry = {"id": uuid4().hex, "name": name, "text": text}
            entries.append(entry)
        elif action == "update":
            entry["text"] = text
        elif action == "rename":
            entry["name"] = name
        elif action == "delete":
            if len(entries) == 1 and not negative:
                raise ValueError("Оставьте хотя бы один набор.")
            entries.remove(entry)
        selected_id = entry["id"] if action != "delete" else (entries[0]["id"] if entries else None)
        path = Path(path)
        temporary = None
        try:
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False, suffix=".tmp") as stream:
                temporary = Path(stream.name)
                json.dump({"version": 1, "presets": entries}, stream, ensure_ascii=False, indent=2)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        return {"presets": entries, "selected_id": selected_id}


class MasterpieceMaster:
    @classmethod
    def INPUT_TYPES(cls):
        try:
            presets = read_presets()
        except (OSError, ValueError):
            presets = [{"name": "Базовый", "text": DEFAULT_TAGS}]
        return {"required": {
            "preset_name": ([item["name"] for item in presets],),
            "quality_tags": ("STRING", {"multiline": True, "default": presets[0]["text"]}),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, preset_name):
        # A workflow carries its own tag text, even on a machine without this named preset.
        return True if isinstance(preset_name, str) else "Имя набора должно быть строкой."

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = "YP Utils"

    def run(self, preset_name, quality_tags):
        return (quality_tags,)


class NegativeMaster(MasterpieceMaster):
    """The empty default leaves the user's negative prompt untouched."""

    @classmethod
    def INPUT_TYPES(cls):
        try:
            presets = read_presets(NEGATIVE_FILE, negative=True)
        except (OSError, ValueError):
            presets = []
        return {"required": {
            "preset_name": (["Без негатива", *(item["name"] for item in presets)],),
            "negative_tags": ("STRING", {"multiline": True, "default": "", "dynamicPrompts": False}),
        }}

    def run(self, preset_name, negative_tags):
        return (negative_tags,)


def register_masterpiece_routes(server):
    _register_library(server, "/yp-utils/masterpiece-presets", PRESETS_FILE, negative=False)
    _register_library(server, "/yp-utils/negative-presets", NEGATIVE_FILE, negative=True)


def _register_library(server, endpoint, path, *, negative):
    @server.routes.get(endpoint)
    async def list_presets(request):
        try:
            entries = await asyncio.to_thread(read_presets, path, negative=negative)
            return web.json_response({"presets": entries})
        except (OSError, ValueError) as error:
            return web.json_response({"error": str(error)}, status=500)

    @server.routes.post(endpoint)
    async def edit_preset(request):
        try:
            data = await request.json()
            result = await asyncio.to_thread(change_preset, data, path, negative=negative)
            return web.json_response(result)
        except (ValueError, TypeError) as error:
            return web.json_response({"error": str(error)}, status=400)
        except OSError:
            return web.json_response({"error": "Не удалось сохранить наборы. Проверьте доступ к папке ноды."}, status=500)
