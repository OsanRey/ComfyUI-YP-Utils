import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('masterpiece_master', Path(__file__).parents[1] / 'masterpiece_master.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class MasterpieceTests(unittest.TestCase):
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

if __name__ == '__main__':
    unittest.main()
