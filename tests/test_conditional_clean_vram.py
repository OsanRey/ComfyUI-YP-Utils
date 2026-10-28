import ast
from pathlib import Path
import unittest
from unittest.mock import Mock

source = Path(__file__).parents[1] / '__init__.py'
node_class = next(item for item in ast.parse(source.read_text(encoding='utf-8')).body
                  if isinstance(item, ast.ClassDef) and item.name == 'ConditionalCleanVRAM')
clean = Mock()
namespace = {'CATEGORY': 'YP Utils', '_clean_memory': clean}
exec(compile(ast.Module(body=[node_class], type_ignores=[]), str(source), 'exec'), namespace)
Node = namespace['ConditionalCleanVRAM']

class ConditionalCleanerTests(unittest.TestCase):
    def test_arbitrary_values_preserve_identity_and_cleanup_switch(self):
        values = [object(), {'samples': object()}, 'text', 42, 1.5, False, None, [object()]]
        for value in values:
            for mode in ['off', 'on']:
                clean.reset_mock()
                self.assertIs(Node().run(image=value, clean_memory=mode)[0], value)
                self.assertEqual(clean.call_count, int(mode == 'on'))

    def test_wildcard_preserves_legacy_input_name(self):
        self.assertEqual(Node.INPUT_TYPES()['required']['image'], ('*', {'forceInput': True}))
        self.assertEqual(Node.RETURN_TYPES, ('*',))

if __name__ == '__main__':
    unittest.main()
