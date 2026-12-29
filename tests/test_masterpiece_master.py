import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('masterpiece_master', Path(__file__).parents[1] / 'masterpiece_master.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class MasterpieceTests(unittest.TestCase):
    def test_packaged_libraries_and_first_edit(self):
        import shutil
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as folder, patch.object(m, "__file__", str(Path(folder) / "masterpiece_master.py")):
            shutil.copytree(Path(__file__).parents[1] / "presets", Path(folder) / "presets")
            for filename, negative, count in [("masterpiece_master_presets.json", False, 5),
                                              ("negative_master_presets.json", True, 1)]:
                path = Path(folder) / filename
                entries = m.read_presets(path, negative=negative)
                self.assertEqual(len(entries), count)
                self.assertFalse(path.exists())
                m.change_preset(dict(action="delete", id=entries[0]["id"]), path, negative=negative)
                self.assertEqual(m.read_presets(path, negative=negative), entries[1:])

    def test_library_crud_and_exact_text(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'library.json'
            self.assertEqual(m.read_presets(path)[0]['text'], m.DEFAULT_TAGS)
            text = '(best quality:1.2),\nartist:test, '
            result = m.change_preset({'action': 'create', 'name': 'Аниме', 'text': text}, path)
            entry = result['selected_id']
            self.assertEqual(len(m.read_presets(path)), 2)
            self.assertEqual(m.read_presets(path)[1]['text'], text)
            m.change_preset({'action': 'rename', 'id': entry, 'name': 'Anime'}, path)
            self.assertEqual(m.read_presets(path)[1]['id'], entry)
            m.change_preset({'action': 'update', 'id': entry, 'text': 'new tags,'}, path)
            self.assertEqual(m.read_presets(path)[1]['text'], 'new tags,')
            m.change_preset({'action': 'delete', 'id': entry}, path)
            self.assertEqual(len(m.read_presets(path)), 1)
            with self.assertRaises(ValueError):
                m.change_preset({'action': 'delete', 'id': 'base'}, path)
            self.assertEqual(list(Path(folder).glob('*.tmp')), [])

    def test_invalid_changes_never_destroy_library(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'library.json'
            m.change_preset({'action': 'create', 'name': 'Test', 'text': 'tags'}, path)
            before = path.read_bytes()
            for data in [{'action': 'create', 'name': 'test', 'text': 'oops'},
                         {'action': 'update', 'id': 'missing', 'text': 'oops'},
                         {'action': 'rename', 'id': 'base', 'name': ' '},
                         {'action': 'update', 'id': 'base', 'text': ['invalid']}]:
                with self.assertRaises(ValueError):
                    m.change_preset(data, path)
                self.assertEqual(path.read_bytes(), before)
            path.write_text('{broken', encoding='utf-8')
            with self.assertRaises(ValueError):
                m.change_preset({'action': 'create', 'name': 'x', 'text': 'y'}, path)
            self.assertEqual(path.read_text(), '{broken')

    def test_workflow_runs_without_the_original_library(self):
        text = 'masterpiece, (quality:1.3),\ncustom tags, '
        self.assertIs(m.MasterpieceMaster.run(None, 'Only on another PC', text)[0], text)
        self.assertIs(m.MasterpieceMaster.VALIDATE_INPUTS('Only on another PC'), True)
        self.assertEqual(m.MasterpieceMaster.RETURN_TYPES, ('STRING',))

class NegativeTests(unittest.TestCase):
    def test_blank_default_and_portable_text(self):
        inputs = m.NegativeMaster.INPUT_TYPES()["required"]
        self.assertEqual(inputs["preset_name"][0][0], "Без негатива")
        self.assertEqual(inputs["negative_tags"][1]["default"], "")
        self.assertIs(m.NegativeMaster.VALIDATE_INPUTS("Imported"), True)
        text = "(blurry:1.15),\nextra fingers, "
        self.assertEqual(m.NegativeMaster().run("Imported", text), (text,))
        self.assertEqual(m.NegativeMaster().run("Без негатива", ""), ("",))

    def test_isolated_negative_routes(self):
        import asyncio
        from types import SimpleNamespace
        from unittest.mock import patch

        async def exercise(folder):
            positive, negative = Path(folder)/"pos.json", Path(folder)/"neg.json"
            routes = m.web.RouteTableDef()
            with patch.object(m, "PRESETS_FILE", positive), patch.object(m, "NEGATIVE_FILE", negative):
                m.register_masterpiece_routes(SimpleNamespace(routes=routes))
                handlers = {(r.method,r.path):r.handler for r in routes}
                get = handlers["GET","/yp-utils/negative-presets"]
                edit = handlers["POST","/yp-utils/negative-presets"]
                async def post(**data):
                    async def payload():
                        return data
                    return await edit(SimpleNamespace(json=payload))
                self.assertEqual(m.json.loads((await get(None)).text)["presets"], [])
                self.assertFalse(negative.exists())
                response = await post(action="create",name="Базовый",text="extra fingers")
                key = m.json.loads(response.text)["selected_id"]
                self.assertEqual(m.NegativeMaster.INPUT_TYPES()["required"]["preset_name"][0], ["Без негатива","Базовый"])
                await post(action="rename",id=key,name="Hands")
                await post(action="update",id=key,text="bad hands")
                self.assertEqual(m.json.loads((await get(None)).text)["presets"],[dict(id=key,name="Hands",text="bad hands")])
                self.assertEqual((await post(action="create",name="Без негатива",text="")).status,400)
                self.assertEqual((await post(action="delete",id=key)).status,200)
                self.assertEqual(m.read_presets(negative,negative=True),[])
                self.assertFalse(positive.exists())
                response = await handlers["GET","/yp-utils/masterpiece-presets"](None)
                self.assertEqual(m.json.loads(response.text)["presets"][0]["text"],m.DEFAULT_TAGS)
        with tempfile.TemporaryDirectory() as folder:
            asyncio.run(exercise(folder))


if __name__ == '__main__':
    unittest.main()
