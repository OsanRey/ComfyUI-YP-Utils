<p align="center"><img src="assets/banner.svg" alt="YP Utils" width="800"></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-79d7ce" alt="MIT"></a>
  <img src="https://img.shields.io/badge/ComfyUI-custom%20nodes-79d7ce" alt="ComfyUI custom nodes">
  <a href="README.ru.md">Русский</a>
</p>

# YP Utils

[MOSS Style Builder](examples/MOSS_Style_Builder.md) adds an offline Russian-language style picker with 66 presets and 212 techniques. Connect `full_prompt` to a positive text encoder or use `style_prompt` with String Function +.

Prompt tools, image browsing, resolution controls and workflow utilities for ComfyUI.

## Highlights

- **[Prompt Refiner 3](examples/Prompt_Refiner_3.json)** supports four references, live Thinking previews and aspect ratio suggestions.

- **Output gallery:** browse folders, select multiple images, drag images between folders and inspect embedded workflow metadata.
- **Prompt editing** combines reorderable inputs with a searchable quality tag builder.
- **Latent Canvas:** choose an aspect ratio and target area, enter dimensions manually, swap orientation and preview the resulting canvas.
- **Signal routing:** share typed values through named channels and control processing branches from one panel.
- **Generation progress:** a compact progress display with the current executing node, including nodes inside Subgraphs.

## Nodes

| Node | Purpose |
| --- | --- |
| **Universal Model Loader (YP)** | Browse models by family, select CLIP and VAE, and manage LoRAs. |
| [Prompt Refiner 3](examples/Prompt_Refiner_3.json) | Refine text with a language model and access the result, original input and reasoning separately. |
| [MOSS Style Builder](examples/MOSS_Style_Builder.md) | Build a style and save the selection in the workflow. |
| **Masterpiece Master** | 11 quality presets, 11 model examples, 54 detail boosters, 312 tags, individual weights and a shared personal library. |
| **[Negative Master](examples/Negative_Master.md)** | Compose negative prompts with 10 bases, 61 filters and 234 tags. Route text to the negative text encoder or String Function +. |
| **String Function +** | Route up to 24 draggable rows to positive and negative prompts. Outputs separate text and optional CLIP conditioning for each. |
| **Prompt Monitor** | Display text flowing through a workflow. |
| **Prompt Translator** | Local Russian-to-English translation using OPUS or NLLB on the CPU. |
| **Latent Canvas** | Resolution selection, manual dimensions, batch size and an empty LATENT output. |
| **Camera Angle** | Build viewing-angle and framing descriptions for a text prompt. |
| **Signal** | Pass values locally or route them through a named channel. To expose settings in another subgraph, give two unused Signals the same channel and wire one to the target fields first. The other Signal displays matching input sockets. |
| **Signal Control Panel** | Enable, disable and bypass supported branches. |
| **Universal Bridge** | A passthrough with sockets that follow the connected data type. |
| **Conditional Clean VRAM** | Optionally unload models and clean memory before passing a value onward. |
| **Camera Stage / Apply Camera Stage** | Experimental mannequin/depth controls and conditioning integration. |

Find the nodes by name in the node search or under **YP Utils**.

## Install

From the `custom_nodes` directory of your ComfyUI installation:

```bash
git clone https://github.com/OsanRey/ComfyUI-YP-Utils.git
python -m pip install -r ComfyUI-YP-Utils/requirements.txt
```

Use the Python environment that runs ComfyUI. Restart ComfyUI, then refresh its page with **Ctrl+F5**.

PyTorch, NumPy, Pillow and the ComfyUI runtime are supplied by your ComfyUI installation. Translation models are separate downloads; the other tools do not require them.

## Quick start

### Named quality presets

1. Add **Masterpiece Master** and connect its `text` output to a prompt input or **String Function +**.
2. Open **Конструктор**, choose a preset and edit tags. Expand **Примеры** under **Качество** for model-specific examples.
3. **Применить** updates the graph. Use **Сохранить как…** to create a personal preset. Overwriting requires confirmation.

Promote `quality_actions` for the toolbar and `quality_preview` for the title and collapsible text. See the [Russian guide](examples/Masterpiece_Master.md).

Fresh installs include five Masterpiece Master sets and one Negative Master set under **Мои**. Each library starts from `presets/` and saves edits separately in the package root. Back up `masterpiece_master_presets.json` and `negative_master_presets.json` before reinstalling if present.

### Canvas size

Add **Latent Canvas**, select a ratio and set `megapixels`. Enable the manual-size switch to enter width and height directly. The preview shows the actual rounded dimensions; 1 MP in this node means the area of 1024 × 1024 pixels.

### Image gallery

Open **YP Image Feed** and its gallery. Folders reflect the `output` directory hierarchy. Use the checkboxes to select images; drag a selection onto a folder to move it. Moving to an occupied filename opens a rename dialog. The delete control supports selected images and drop-to-delete, with confirmation enabled by default.

Deleting images removes files from disk. Clearing the feed only clears its displayed session history.

### Subgraphs

Latent Canvas controls and previews can be promoted to Subgraphs. Masterpiece Master follows a promoted preset selector, including through nested Subgraphs. Signal sockets and progress reporting also account for Subgraph boundaries.

## Local translation

Place a complete model snapshot in one of these folders:

```text
ComfyUI/models/kkTranslator/
  opus-mt-ru-en/
  nllb-200-distilled-600M/
```

Model identifiers: `Helsinki-NLP/opus-mt-ru-en` and `facebook/nllb-200-distilled-600M`.
Choose the installed model in **Prompt Translator**. Loading is local-only and inference uses the CPU. Blank lines separate paragraphs; overly long paragraphs produce an error rather than being silently truncated. Add generation tags and weights after translation.

## Prompt Refiner and VRAM cleanup

**[Prompt Refiner 3](examples/Prompt_Refiner_3.json)** accepts text and up to four reference images. Connect a vision-capable model to `llm` for images, describe each reference’s role and select Translate, Faithful, Balanced or Creative. Enable `suggest_ratio` to get an `aspect_ratio` suggestion. Connect Prompt Monitor to `info` for diagnostics. The Thinking panel streams previews on supported models. The first three outputs retain their previous positions.

**Пресеты** opens eight initial profiles covering Anima, Krea 2, Natural English, MiniMax H3 and Universal. **Из поставки** loads the factory instruction for Anima or either Krea 2 variant. **Применить к ноде** changes the workflow. **Сохранить** writes the library to `yp_prompt_refiner_presets.json` in your ComfyUI profile. Updates preserve saved instructions and intentionally empty libraries.

Anima and other `tags_scene` profiles log model responses at INFO level. Review logs before sharing.

Use `[[TAGFORGE]]` in an instruction to look up relevant tags in the adjacent [ComfyUI-YP-TagForge-Plus](https://github.com/OsanRey/ComfyUI-YP-TagForge-Plus) CSV files. The model receives up to 20 candidates (320 characters) matched by name, alias or Russian translation. The node checks generated tags against the full dictionary and retains unmatched details in prose. Comma-separated input tags are retained even when omitted by the model. For names outside the dictionary, use separate fields such as character: Name and @artist. Recognized artists receive an @ prefix. Without the dictionary it requests prose only.

Copy the value of the desired preset’s `text` field from [Anima / Krea 2](examples/Prompt_Refiner_Anima_Krea2.json) or [Krea 2 Anime Hybrid](examples/Krea2_Anime_Hybrid.json) into `instructions`.

Open the [example workflow](examples/Prompt_Refiner_3.json), select an installed Generate Text compatible model in Load CLIP and connect it to `llm`. Generation requires ComfyUI with `TextGenerateV2`. Turn off `enabled` to skip model inference and pass through the input with the optional suffix.

Click **Очистить VRAM** on the toolbar or in Conditional Clean VRAM to request model unloading without running the graph. Cleanup waits for the current generation to finish.

## Notes

- Camera Angle produces prompt text; the model interprets it and exact geometric angles are not guaranteed.
- Camera Stage is experimental. A depth guide can affect body geometry as well as viewpoint. Its optional conditioning integration requires compatible external nodes and model weights.
- Conditional Clean VRAM can force model reloading on a later operation.
- Gallery layout preferences live in the browser. Gallery files live in ComfyUI's output folder.

## Development

The repository includes focused Python and JavaScript tests. CI checks frontend syntax, preset storage, translation text handling and gallery file operations.

Report reproducible issues with your ComfyUI version, frontend version and a small workflow that demonstrates the problem.

## License

[MIT](LICENSE).
