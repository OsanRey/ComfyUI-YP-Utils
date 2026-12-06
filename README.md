<p align="center"><img src="assets/banner.svg" alt="YP Utils" width="800"></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-79d7ce" alt="MIT"></a>
  <img src="https://img.shields.io/badge/ComfyUI-custom%20nodes-79d7ce" alt="ComfyUI custom nodes">
  <a href="README.ru.md">Русский</a>
</p>

# YP Utils

Prompt tools, image browsing, resolution controls and workflow utilities for ComfyUI.

## Highlights

- **Output gallery:** browse folders, select multiple images, drag images between folders and inspect embedded workflow metadata.
- **Prompt editing:** combine text with reorderable inputs and keep named quality-tag presets with autosave.
- **Latent Canvas:** choose an aspect ratio and target area, enter dimensions manually, swap orientation and preview the resulting canvas.
- **Signal routing:** share typed values through named channels and control processing branches from one panel.
- **Generation progress:** a compact progress display with the current executing node, including nodes inside Subgraphs.

## Nodes

| Node | Purpose |
| --- | --- |
| **Masterpiece Master** | Named tag presets, editable multiline text, autosave and a STRING output. |
| **String Function +** | Route up to 24 draggable rows to positive and negative prompts. Outputs separate text and optional CLIP conditioning for each. |
| **Prompt Monitor** | Display text flowing through a workflow. |
| **Prompt Translator** | Local Russian-to-English translation using OPUS or NLLB on the CPU. |
| **Latent Canvas** | Resolution selection, manual dimensions, batch size and an empty LATENT output. |
| **Camera Angle** | Build viewing-angle and framing descriptions for a text prompt. |
| **Signal** | Pass values locally or route them through a named channel. |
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
2. Press **+**, give the preset a name and enter its tags.
3. Edits save automatically after a short pause. Switch presets in the dropdown.

The compact toolbar keeps **+** beside the preset selector. Rename, delete and save retry are in **⋯**. When the selector is promoted to a Subgraph, the inner node keeps a local selector synchronized with the outer field in both directions, including nested Subgraphs. Creating, renaming or deleting a preset also updates the outer field.

Presets are shared by nodes in the same installation. The library is created as `masterpiece_master_presets.json`; it is user data and is not included in this repository. Workflows also retain their tag text.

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
