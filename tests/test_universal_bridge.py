import ast
import pathlib
import unittest


SOURCE = pathlib.Path(__file__).resolve().parents[1] / "__init__.py"
module = ast.parse(SOURCE.read_text(encoding="utf-8"))
node_class = next(
    item for item in module.body
    if isinstance(item, ast.ClassDef) and item.name == "UniversalBridge"
)
namespace = {"CATEGORY": "YP Utils"}
exec(compile(ast.Module(body=[node_class], type_ignores=[]), str(SOURCE), "exec"), namespace)
UniversalBridge = namespace["UniversalBridge"]


class UniversalBridgeTests(unittest.TestCase):
    def test_passthrough_preserves_identity_for_comfy_values(self):
        values = {
            "STRING": "camera angle",
            "IMAGE": object(),
            "MODEL": object(),
            "CLIP": object(),
            "LATENT": {"samples": object(), "noise_mask": object()},
        }
        node = UniversalBridge()
        for datatype, value in values.items():
            with self.subTest(datatype=datatype):
                self.assertIs(node.forward(value)[0], value)

    def test_backend_accepts_any_input_without_a_widget(self):
        self.assertEqual(
            UniversalBridge.INPUT_TYPES(),
            {"required": {"value": ("*", {"forceInput": True})}},
        )
        self.assertEqual(UniversalBridge.RETURN_TYPES, ("*",))


if __name__ == "__main__":
    unittest.main()
