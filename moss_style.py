"""Offline MOSS styles. Execution only needs the snapshot in the graph."""
import asyncio
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import threading
import uuid

ROOT = Path(__file__).with_name("moss_catalog")
EMPTY = dict(version=1, items=[], locks=[], extra="", name="", preset="")
LIMIT = 512 * 1024
LOCK = threading.Lock()
CATEGORIES = "base medium line hatch shade print surface color light optics frame finish mood".split()


def check(ok, message="Некорректная структура данных стиля"):
    if not ok:
        raise ValueError(message)


def string(value, limit=500, blank=False):
    check(isinstance(value, str) and len(value) <= limit and (blank or value.strip()))
    value.encode("utf8")
    return value


def identifier(value):
    check(re.fullmatch(r"[a-z][a-z0-9_.-]*", string(value, 96)))
    return value


def unique(values, maximum=300):
    check(isinstance(values, list) and len(values) <= maximum)
    check(len({identifier(v) for v in values}) == len(values), "Повтор идентификатора")
    return values


def version(data):
    check(isinstance(data, dict) and type(data.get("version")) is int and data["version"] == 1,
          "Неизвестная версия данных MOSS Style Builder")


def validate(config):
    version(config)
    check(set(config) == set(EMPTY))
    string(config["extra"], 16000, True)
    string(config["name"], 128, True)
    if config["preset"] != "":
        identifier(config["preset"])
    check(set(unique(config["locks"])) <= set(CATEGORIES))
    items = config["items"]
    check(isinstance(items, list) and len(items) <= 128)
    ids = []
    for item in items:
        check(isinstance(item, dict) and set(item) == {"id", "tags", "caption"})
        ids.append(identifier(item["id"]))
        check(item["id"].partition(".")[0] in CATEGORIES)
        string(item["caption"])
        check(isinstance(item["tags"], list) and 1 <= len(item["tags"]) <= 5)
        for tag in item["tags"]:
            string(tag, 200)
    unique(ids)
    check(sum(i.startswith("base.") for i in ids) <= 1, "Выберите одну основу")
    check(len(json.dumps(config, ensure_ascii=False).encode()) < LIMIT // 2, "Слишком большой стиль")
    return config


def parse(raw):
    try:
        return validate(json.loads(string(raw, LIMIT)))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Ошибка JSON стиля на позиции {exc.pos}") from exc


def compose(config, base_prompt="", enabled=True, format="Теги"):
    validate(config)
    check(type(enabled) is bool and format in ("Теги", "Описание") and isinstance(base_prompt, str))
    tags = format == "Теги"
    parts = {}
    for item in config["items"] if enabled else ():
        for text in item["tags"] if tags else [item["caption"]]:
            text = text.strip()
            if not tags and not text.endswith((".", "!", "?")):
                text += "."
            parts.setdefault(" ".join(text.casefold().split()), text)
    chunks = list(parts.values())
    if enabled and config["extra"].strip():
        chunks.append(config["extra"])
    style = (", " if tags else " ").join(chunks)
    if not style or not base_prompt:
        return style, base_prompt or style, []
    if base_prompt.lstrip("\ufeff \r\n\t").startswith(("{", "[")):
        try:
            json.loads(base_prompt.lstrip("\ufeff"))
        except json.JSONDecodeError:
            pass
        else:
            return style, base_prompt, ["JSON Layout сохранён без изменений. Стиль доступен на style_prompt."]
    if tags:
        base_prompt = base_prompt.rstrip(" \t,")
        sep = "" if base_prompt.endswith(("\n", "\r")) or not base_prompt else ", "
    else:
        sep = "\n" * max(0, 2 - len(base_prompt) + len(base_prompt.rstrip("\n")))
    return style, base_prompt + sep + style, []


class MOSSStyleBuilder:
    CATEGORY = "YP Utils"
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("style_prompt", "full_prompt")
    FUNCTION = "build"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "enabled": ("BOOLEAN", {"default": True}),
            "format": (["Теги", "Описание"],),
            "style_config": ("STRING", {"default": json.dumps(EMPTY), "dynamicPrompts": False}),
        }, "optional": {"base_prompt": ("STRING", {"multiline": True, "default": "", "dynamicPrompts": False})}}

    @classmethod
    def VALIDATE_INPUTS(cls, style_config=None):
        try:
            if style_config is not None:
                parse(style_config)
            return True
        except (ValueError, RecursionError) as exc:
            return str(exc)

    def build(self, enabled, format, style_config, base_prompt=""):
        style, full, warnings = compose(parse(style_config), base_prompt, enabled, format)
        for message in warnings:
            logging.warning("[YP Utils] %s", message)
        return {"result": (style, full), "ui": {"style": [style], "full": [full], "warnings": warnings,
                "snapshot": [style_config], "mode": [format], "active": [enabled]}}


def conflicts(items, catalog):
    ids = {x["id"] for x in items}
    return sorted({tuple(sorted((key, other))) for key in ids
                   for other in catalog.get(key, {}).get("conflicts", []) if other in ids})


def load_catalog(root=ROOT):
    errors, components, presets = [], {}, {}

    def read(name):
        data = json.loads((root / (name + ".json")).read_text("utf8"))
        version(data)
        return data

    try:
        meta = read("index")
        families = meta["families"]
        check(isinstance(families, dict) and list(meta["categories"]) == CATEGORIES)
        for key, name in (families | meta["categories"]).items():
            identifier(key)
            string(name)
    except Exception as exc:
        return dict(errors=[f"index: {exc}"], components={}, presets={}, categories={}, families={})

    for group in [*CATEGORIES, "presets"]:
        try:
            rows = read(group)["entries"]
            check(isinstance(rows, list) and rows)
        except Exception as exc:
            errors.append(f"{group}: {exc}")
            continue
        for n, row in enumerate(rows):
            try:
                key = identifier(row["id"])
                check(key not in components and key not in presets)
                for field in ("name_ru", "name_en", "description_ru", "validation"):
                    string(row[field])
                if group == "presets":
                    check(row["family"] in families)
                    ids = unique(row["items"])
                    check(ids and set(ids) <= components.keys())
                    items = [components[i] for i in ids]
                    check(not conflicts(items, components))
                    check(sum(i.startswith("base.") for i in ids) == 1)
                    presets[key] = row
                else:
                    check(key.startswith(group + ".") and row["category"] == group)
                    check(row["families"] and set(unique(row["families"])) <= families.keys())
                    check(key not in unique(row["conflicts"]))
                    check(isinstance(row["aliases"], list))
                    for alias in row["aliases"]:
                        string(alias)
                    validate(dict(EMPTY, items=[snapshot(row)]))
                    components[key] = row
            except Exception as exc:
                errors.append(f"{group} #{n+1}: {exc}")
    for key, item in components.items():
        for other in item["conflicts"]:
            if other not in components:
                errors.append(f"{key}: нет {other}")
    return dict(errors=errors, components=components, presets=presets,
                categories=meta["categories"], families=families)


def snapshot(row):
    return {k: row[k] for k in ("id", "tags", "caption")}


def library(path, payload=None):
    with LOCK:
        check(not path.exists() or path.stat().st_size <= 16 * 1024**2, "Слишком большой файл библиотеки")
        raw = path.read_bytes() if path.exists() else b'{"version":1,"entries":[]}'
        revision = hashlib.sha256(raw).hexdigest()
        data = json.loads(raw)
        version(data)
        check(set(data) == {"version", "entries"} and isinstance(data["entries"], list))
        entries = data["entries"]
        unique([row["id"] for row in entries], 500)
        for row in entries:
            check(set(row) == {"id", "name", "config"} and row["id"].startswith("user."))
            string(row["name"], 100)
            validate(row["config"])
        if payload is None:
            return dict(data, revision=revision)
        check(payload["revision"] == revision, "Библиотека изменилась. Откройте каталог заново.")
        action = payload["action"]
        fields = {"create": {"name", "config"}, "update": {"id", "config"},
                  "rename": {"id", "name"}, "delete": {"id"}}
        check(action in fields and set(payload) == fields[action] | {"revision", "action"})
        if action == "create":
            check(len(entries) < 500)
            entry = {"id": "user." + uuid.uuid4().hex}
            entries.append(entry)
        else:
            entry = next((e for e in entries if e["id"] == payload["id"]), None)
            check(entry, "Пресет не найден")
        if "name" in payload:
            name = string(payload["name"], 100).strip()
            check(all(e is entry or e["name"].casefold() != name.casefold() for e in entries),
                  "Такое имя уже есть")
            entry["name"] = name
        if "config" in payload:
            entry["config"] = validate(payload["config"])
        if action == "delete":
            entries.remove(entry)
        raw = json.dumps(data, ensure_ascii=False, indent=2).encode()
        check(len(raw) <= 16 * 1024**2, "Библиотека переполнена")
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            temp = Path(tmp.name)
            try:
                tmp.write(raw)
                tmp.flush()
                os.fsync(tmp.fileno())
                tmp.close()
                os.replace(temp, path)
            finally:
                tmp.close()
                temp.unlink(missing_ok=True)
        return dict(data, revision=hashlib.sha256(raw).hexdigest())


def register_moss_routes(server):
    from aiohttp import web
    if getattr(server, "_yp_moss_registered", False):
        return
    prefix = "/yp-utils/moss-style"
    catalog = load_catalog()
    for error in catalog["errors"]:
        logging.warning("[YP Utils] MOSS: %s", error)

    @server.routes.get(prefix + "/catalog")
    async def get_catalog(request):
        return web.json_response(catalog)

    @server.routes.post(prefix + "/{operation:preview|library}")
    async def dispatch(request):
        try:
            check(request.content_type == "application/json" and
                  0 < (request.content_length or 0) <= LIMIT, "Ожидается JSON до 512 КБ")
            data = await request.json()
            check(isinstance(data, dict))
            if request.match_info["operation"] == "library":
                path = server.user_manager.get_request_user_filepath(request, "yp-moss-styles.json")
                check(path and not Path(path).is_symlink())
                return web.json_response(await asyncio.to_thread(library, Path(path), data or None))
            style, full, warnings = compose(**data)
            components = catalog["components"]
            items = data["config"]["items"]
            for a, b in conflicts(items, components):
                warnings.append(f"Могут противоречить друг другу: {components[a]['name_ru']} и {components[b]['name_ru']}")
            for item in items:
                if item["id"] not in components:
                    warnings.append("Использован сохранённый фрагмент: " + item["id"])
            return web.json_response(dict(style=style, full=full, warnings=warnings))
        except (ValueError, TypeError, KeyError, RecursionError, OSError) as exc:
            msg = str(exc) if isinstance(exc, ValueError) else "Ошибка данных или доступа к файлу пресетов"
            return web.json_response({"error": msg}, status=400)

    server._yp_moss_registered = True
