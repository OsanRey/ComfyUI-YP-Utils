import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('translator', Path(__file__).resolve().parents[1] / 'prompt_translator.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class TranslatorTests(unittest.TestCase):
    def test_context(self):
        calls = []
        text = 'Женщина стоит у моря; на ней халат.\nОна смотрит вдаль (через левое плечо).'
        result = module.translate_prompt(text, lambda value: calls.append(value) or 'English.')
        self.assertEqual(calls, [text])
        self.assertEqual(result, 'English.')

    def test_paragraphs(self):
        calls = []
        result = module.translate_prompt('  Первый.\r\n\r\nВторой.  ', lambda value: calls.append(value) or 'Text.')
        self.assertEqual(calls, ['Первый.', 'Второй.'])
        self.assertEqual(result, '  Text.\r\n\r\nText.  ')

    def test_one_text_input(self):
        inputs = module.PromptTranslator.INPUT_TYPES()['required']
        self.assertEqual([key for key, value in inputs.items() if value[0] == 'STRING'], ['prompt_text'])

    def test_off(self):
        text = ' (текст:1.2)\n'
        self.assertEqual(module.PromptTranslator().run('off', 'OPUS RU→EN', text)['result'], (text,))

    def test_old_glossary_ignored(self):
        with patch.object(module, 'load_model', return_value=(None, None)), patch.object(module, 'translate_block', return_value='robe'):
            self.assertEqual(module.PromptTranslator().run('RU → EN', 'OPUS RU→EN', 'халат', glossary='халат => skirt')['result'], ('robe',))

    def test_english(self):
        text = 'A woman in a blue robe.'
        self.assertEqual(module.PromptTranslator().run('RU → EN', 'OPUS RU→EN', text)['result'], (text,))

if __name__ == '__main__':
    unittest.main()
