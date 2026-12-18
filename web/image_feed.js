import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// YP Image Feed is independent of pysssss Image Feed. Execution IDs, unlike
// node IDs, include every enclosing Subgraph node (for example "12:34:56").
const PREFIX = "YP.Utils.ImageFeed.";
const TYPES = new Set(["SaveImage", "PreviewImage"]);
const DEFAULTS = {
    location: "bottom",
    direction: "newest",
    maxImages: 0,
    deduplication: 0,
    source: "save-preview",
    size: 25,
    sideSizes: {},
    gallerySize: 25,
    visible: true,
    confirmDelete: true,
    galleryButtonPositions: {},
    infoWidth: null,
    infoFontSize: 13,
};

const readOption = (key) => {
    try {
        const saved = localStorage.getItem(PREFIX + key);
        return saved === null ? DEFAULTS[key] : JSON.parse(saved);
    } catch {
        return DEFAULTS[key];
    }
};

const writeOption = (key, value) => {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* Storage can be disabled. */ }
};

const element = (tag, className, textContent) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (textContent != null) el.textContent = textContent;
    return el;
};

function resolveExecutedNode(executionId) {
    if (executionId == null) return null;
    let graph = app.rootGraph ?? app.graph;
    let node = null;
    for (const id of String(executionId).split(":")) {
        node = graph?.getNodeById(id) ?? null;
        if (!node) return null;
        graph = node.subgraph;
    }
    return node;
}

function imageUrl(image) {
    if (!image || typeof image.filename !== "string") return null;
    const url = new URL("view", document.baseURI);
    url.searchParams.set("filename", image.filename);
    url.searchParams.set("type", image.type ?? "output");
    url.searchParams.set("subfolder", (image.subfolder ?? "").replaceAll("\\", "/"));
    url.searchParams.set("t", String(Date.now()));
    return url.href;
}

function parseImageMetadata(raw) {
    // ComfyUI's Python JSON encoder may write NaN/Infinity in cache fields.
    // Replace only bare tokens, preserving these words inside prompt strings.
    return JSON.parse(String(raw).replace(/"(?:\\.|[^"\\])*"|-?\b(?:NaN|Infinity)\b/g,
        (token) => token.startsWith('"') ? token : "null"));
}

function readablePromptNodes(prompt) {
    const serviceNodes = new Set(["YP_Signal", "YP_SignalControlPanel", "YP_UniversalBridge"]);
    return Object.entries(prompt ?? {}).flatMap(([id, node]) => {
        if (!node || serviceNodes.has(node.class_type)) return [];
        const fields = Object.entries(node.inputs ?? {}).filter(([name, value]) =>
            !name.startsWith("_") && name !== "disabled_rows" && name !== "negative_rows" && value !== "" &&
            ["string", "number", "boolean"].includes(typeof value));
        return fields.length ? [{ title: node._meta?.title ?? node.class_type ?? "Node", id, fields }] : [];
    });
}

function orderedInfoNodes(prompt) {
    const textBranch = new Set();
    const isLink = (value) => Array.isArray(value) && value.length === 2 &&
        typeof value[1] === "number" && Object.hasOwn(prompt, String(value[0]));
    const visit = (value) => {
        if (!isLink(value)) return;
        const id = String(value[0]);
        if (textBranch.has(id)) return;
        textBranch.add(id);
        for (const [name, input] of Object.entries(prompt[id]?.inputs ?? {})) {
            if (!/^(model|clip|vae|latent_image|image|images)$/i.test(name)) visit(input);
        }
    };
    for (const node of Object.values(prompt)) {
        for (const [name, input] of Object.entries(node?.inputs ?? {})) {
            if (/^(positive|negative|conditioning|positive_prompt|negative_prompt)$/i.test(name)) visit(input);
        }
    }
    const prompts = [], parameters = [];
    for (const node of readablePromptNodes(prompt)) {
        const text = [], other = [];
        for (const field of node.fields) {
            const [name, value] = field;
            const namedPrompt = /^(prompt(?:_\d+|_text)?|final_prompt|positive(?:_prompt)?|negative(?:_prompt)?|text(?:_[gl])?|lora_triggers|trigger_words|caption|instruction)$/i.test(name);
            const technical = /(?:count|separator|enabled|disabled|mode|style|language|translate|device|name|strength|weight|precision|type|file|path|seed|scheduler)$/i.test(name);
            const branchText = textBranch.has(node.id) && !technical && !/\.(safetensors|ckpt|gguf|pt|pth)$/i.test(value);
            (typeof value === "string" && (namedPrompt || branchText) ? text : other).push(field);
        }
        if (text.length) prompts.push({ ...node, fields: text, section: "prompts" });
        if (other.length) parameters.push({ ...node, fields: other, section: "parameters" });
    }
    return [...prompts, ...parameters];
}

function addStyles() {
    if (document.getElementById("yp-image-feed-style")) return;
    const style = element("style");
    style.id = "yp-image-feed-style";
    style.textContent = `
        .yp-image-feed, .yp-image-feed * { box-sizing: border-box; }
        .yp-image-feed { position: fixed; z-index: 1500;
            color: var(--fg-color, #ddd); font: 12px sans-serif;
            top: var(--yp-feed-top); left: var(--yp-feed-left); height: var(--yp-feed-area-height);
            width: var(--yp-feed-area-width); max-width: var(--yp-feed-area-width);
            pointer-events: none; }
        .yp-image-feed-controls { position: absolute; bottom: 0; left: 0; width: 100%;
            display: flex; flex-direction: column; }
        .graph-canvas-panel.yp-image-feed-active .yp-feed-canvas-toolbar-host {
            bottom: var(--yp-feed-occupied-height, 0px) !important; }
        body.yp-image-feed-visible [data-testid="queue-notification-banner"] {
            position: fixed; top: var(--yp-feed-notification-top); right: var(--yp-feed-notification-right);
            z-index: 10000; }
        body.yp-image-feed-visible .p-toast.p-component.p-toast-top-right {
            right: var(--yp-feed-notification-right) !important; }
        .yp-image-feed[hidden], .yp-image-feed-toggle[hidden], .yp-image-feed-list[hidden] { display: none !important; }
        .yp-image-feed-toolbar { flex: 0 0 auto; display: flex; align-items: center; gap: 7px;
            width: 100%; min-height: 33px; padding: 4px 7px;
            background: var(--comfy-menu-bg, #242428); pointer-events: auto;
            border: 1px solid var(--border-color, #444); border-radius: 0 0 8px 8px; }
        .yp-image-feed-title { font-weight: 600; white-space: nowrap; }
        .yp-image-feed-count { opacity: .6; margin-right: auto; }
        .yp-image-feed button, .yp-image-feed select, .yp-image-feed input,
        .yp-image-feed-toggle { background: var(--comfy-input-bg, #303036); color: inherit;
            border: 1px solid var(--border-color, #555); border-radius: 5px; font: inherit; }
        .yp-image-feed button { cursor: pointer; padding: 3px 7px; }
        .yp-image-feed button:hover, .yp-image-feed-toggle:hover { filter: brightness(1.2); }
        .yp-image-feed-settings { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center;
            width: 100%; min-width: 0; gap: 7px 12px; padding: 6px 8px;
            background: var(--comfy-menu-bg, #242428); pointer-events: auto;
            border: 1px solid var(--border-color, #444); border-bottom: 0;
            border-radius: 8px 8px 0 0; }
        .yp-image-feed-settings[hidden] { display: none; }
        .yp-image-feed-settings label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
        .yp-image-feed-settings input[type="number"] { width: 54px; }
        .yp-image-feed-settings input[type="range"] { width: 90px; }
        .yp-image-feed-list { position: absolute; left: 0; width: max-content; min-width: 0;
            max-width: 100%; max-height: var(--yp-feed-size); min-height: 0;
            overflow: auto; display: flex; flex-wrap: wrap; align-content: flex-start;
            pointer-events: auto;
            background: var(--comfy-menu-bg, #242428);
            border: 1px solid var(--border-color, #444); border-radius: 8px 8px 0 0;
            box-shadow: 0 8px 28px #0008;
            gap: 5px; padding: 6px; }
        .yp-image-feed[data-location="bottom"] .yp-image-feed-list { bottom: var(--yp-feed-controls-height); }
        .yp-image-feed[data-location="top"] .yp-image-feed-list { top: 0; }
        .yp-image-feed[data-location="left"] .yp-image-feed-list,
        .yp-image-feed[data-location="right"] .yp-image-feed-list {
            top: 0; flex-direction: column; flex-wrap: nowrap; align-items: flex-start;
            max-height: calc(var(--yp-feed-area-height) - var(--yp-feed-controls-height)); }
        .yp-image-feed[data-location="right"] .yp-image-feed-list { left: auto; right: 0; }
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="left"] .yp-image-feed-list,
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="right"] .yp-image-feed-list {
            overflow-x: hidden; overflow-y: auto; }
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="left"] .yp-image-feed-item,
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="right"] .yp-image-feed-item {
            padding: 0; }
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="left"] .yp-image-feed-item img,
        .yp-image-feed:not(.yp-image-feed--fullscreen)[data-location="right"] .yp-image-feed-item img {
            width: var(--yp-feed-side-image-width); max-width: 100%; height: auto; max-height: none; }
        .yp-image-feed.yp-image-feed--fullscreen .yp-image-feed-list {
            top: 0; left: 0; right: auto; bottom: var(--yp-feed-controls-height);
            width: 100%; height: calc(var(--yp-feed-area-height) - var(--yp-feed-controls-height));
            max-height: none; flex-direction: row; flex-wrap: wrap; }
        .yp-image-feed-item { position: relative; display: block; flex: 0 0 auto; width: max-content; height: max-content;
            cursor: zoom-in; border: 0;
            background: var(--comfy-input-bg, #303036); padding: 0; border-radius: 5px; overflow: hidden; }
        .yp-image-feed-item img { display: block; width: auto; height: auto;
            max-width: var(--yp-feed-image-width); max-height: var(--yp-feed-image-height);
            object-fit: contain; }
        .yp-gallery-select { position: absolute; top: 8px; right: 8px; width: 26px; height: 26px;
            display: none; align-items: center; justify-content: center; border: 1px solid #a7b7bc;
            border-radius: 6px; background: #242a30dd; color: #fff; cursor: pointer; font-size: 19px; }
        .yp-image-feed--fullscreen .yp-image-feed-item:hover .yp-gallery-select,
        .yp-image-feed--fullscreen .yp-image-feed-item:focus-within .yp-gallery-select,
        .yp-image-feed--fullscreen .yp-gallery-selected .yp-gallery-select { display: flex; }
        .yp-gallery-selected { outline: 2px solid #8fb7c8; outline-offset: -2px; }
        .yp-gallery-selected .yp-gallery-select { background: #42636d; }
        .yp-image-feed .yp-image-feed-back.yp-image-feed-delete { bottom: calc(var(--yp-feed-controls-height, 33px) + 66px);
            background: #613c40; color: #f5e5e5; }
        .yp-image-feed-folders { flex: 0 0 auto; display: grid; grid-auto-flow: column;
            grid-template-rows: repeat(var(--yp-feed-folder-rows, 1), minmax(0, 1fr)); grid-auto-columns: 150px; gap: 5px;
            height: auto; min-height: 112px; align-self: stretch; width: max-content;
            max-width: 100%; overflow-x: auto; }
        .yp-image-feed-folder { width: 150px; height: auto; min-height: 0; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 7px; cursor: pointer;
            border: 1px solid var(--border-color, #555); }
        .yp-image-feed-folder-icon { font-size: 42px; line-height: 1; }
        .yp-image-feed .yp-gallery-drop-target { outline: 2px solid #8fb7c8; outline-offset: -2px;
            background: #34464d; }
        .yp-image-feed .yp-image-feed-back { position: absolute; right: 12px;
            bottom: calc(var(--yp-feed-controls-height, 33px) + 12px); z-index: 2;
            pointer-events: auto; display: inline-flex; align-items: center; justify-content: center;
            min-height: 44px; width: 220px; max-width: calc(100% - 24px); padding: 10px 18px;
            font-size: 14px; font-weight: 600; border-radius: 8px; box-shadow: 0 3px 12px #0008; }
        .yp-image-feed .yp-image-feed-back[hidden] { display: none; }
        .yp-gallery-confirm-overlay { position: absolute; inset: 0; z-index: 50;
            display: flex; align-items: center; justify-content: center; padding: 16px;
            background: #0008; pointer-events: auto; }
        .yp-gallery-confirm { width: 350px; max-width: 100%; padding: 20px;
            background: var(--comfy-menu-bg, #242428); color: var(--fg-color, #ddd);
            border: 1px solid var(--border-color, #555); border-radius: 10px;
            box-shadow: 0 8px 30px #0008; font: 14px sans-serif; }
        .yp-gallery-confirm p { margin: 10px 0 18px; line-height: 1.5; }
        .yp-gallery-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
        .yp-gallery-confirm button { padding: 8px 14px; border-radius: 6px; cursor: pointer;
            border: 1px solid var(--border-color, #555); background: var(--comfy-input-bg, #303036); color: inherit; }
        .yp-gallery-confirm .yp-gallery-confirm-delete { background: #613c40; color: #f5e5e5; }
        .yp-gallery-confirm button:focus-visible { outline: 2px solid #8fb7c8; outline-offset: 2px; }
        .yp-image-feed-floating { position: absolute; right: 12px;
            bottom: calc(var(--yp-feed-controls-height, 33px) + 12px); z-index: 2;
            display: flex; align-items: stretch; max-width: calc(100vw - 16px); pointer-events: auto;
            border-radius: 8px; box-shadow: 0 3px 12px #0008; }
        .yp-image-feed-floating--delete { bottom: calc(var(--yp-feed-controls-height, 33px) + 66px); }
        .yp-image-feed-floating[hidden] { display: none; }
        .yp-image-feed .yp-image-feed-floating .yp-image-feed-back { position: static;
            max-width: calc(100vw - 46px); box-shadow: none; border-radius: 0 8px 8px 0; }
        .yp-image-feed-move-handle { display: flex; align-items: center; justify-content: center;
            width: 28px; flex: 0 0 28px; cursor: grab; touch-action: none; user-select: none;
            color: #a9b7bb; background: var(--comfy-input-bg, #303036);
            border: 1px solid var(--border-color, #555); border-right: 0; border-radius: 8px 0 0 8px;
            font-size: 21px; }
        .yp-image-feed-move-handle:active { cursor: grabbing; }
        .yp-image-feed-move-handle:hover { color: #e1eaed; }
        .yp-gallery-rename { width: 340px; max-width: calc(100vw - 32px); padding: 18px;
            border: 1px solid var(--border-color, #555); border-radius: 10px;
            background: var(--comfy-menu-bg, #242428); color: var(--fg-color, #ddd);
            font: 13px sans-serif; box-shadow: 0 8px 30px #0008; }
        .yp-gallery-rename::backdrop { background: #0006; }
        .yp-gallery-rename form { display: flex; flex-direction: column; gap: 12px; }
        .yp-gallery-rename label { display: flex; flex-direction: column; gap: 8px; }
        .yp-gallery-rename input { width: 100%; min-width: 0; padding: 8px;
            background: var(--comfy-input-bg, #303036); color: inherit; font: inherit;
            border: 1px solid var(--border-color, #555); border-radius: 5px; }
        .yp-gallery-rename-actions { display: flex; justify-content: flex-end; gap: 8px; }
        .yp-gallery-rename button { min-width: 72px; padding: 6px 12px;
            background: var(--comfy-input-bg, #303036); color: inherit; font: inherit;
            border: 1px solid var(--border-color, #555); border-radius: 5px; cursor: pointer; }
        .yp-gallery-rename button:hover { filter: brightness(1.2); }
        .yp-image-feed--fullscreen .yp-image-feed-item[draggable="true"] { cursor: grab; }
        .yp-image-feed-item.yp-gallery-dragging { opacity: .45; }
        .yp-image-feed-folder-name { max-width: 100%; padding: 0 8px; overflow: hidden;
            text-overflow: ellipsis; white-space: nowrap; }
        .yp-image-feed-toggle { position: fixed; z-index: 1500;
            bottom: calc(var(--yp-feed-bottom, 0px) + 45px); right: calc(var(--yp-feed-right, 0px) + 12px);
            padding: 7px 11px; cursor: pointer; font: 12px sans-serif; box-shadow: 0 4px 14px #0008; }
        .yp-image-feed-lightbox { position: fixed; z-index: 10000; inset: 0; display: flex;
            align-items: center; justify-content: center; gap: 14px; background: #000e;
            color: white; overflow: hidden; }
        .yp-image-feed-lightbox[hidden] { display: none; }
        .yp-image-feed-lightbox-stage { display: flex; align-items: center; justify-content: center;
            width: 100%; height: 100%; min-width: 0; overflow: hidden; }
        .yp-image-feed-lightbox.yp-image-feed--info { --yp-info-width: clamp(260px, 26vw, 420px); }
        .yp-image-feed--info .yp-image-feed-lightbox-stage {
            margin-left: var(--yp-info-width); width: calc(100% - var(--yp-info-width)); }
        .yp-image-feed-info { position: absolute; left: 0; top: 0; bottom: 0;
            width: var(--yp-info-width); display: flex; flex-direction: column; overflow: hidden; z-index: 2;
            background: #202024; border-right: 1px solid #555; font: var(--yp-info-font-size, 13px) sans-serif; }
        .yp-image-feed-info-header { display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
            padding: 10px 12px; border-bottom: 1px solid #444; flex: 0 0 auto; }
        .yp-image-feed-info-header strong { margin-right: auto; }
        .yp-image-feed-info-content { padding: 0 16px 16px; min-height: 0; overflow: auto; flex: 1; }
        .yp-image-feed-info-resize { display: none; position: absolute; z-index: 4;
            left: calc(var(--yp-info-width) - 4px); top: 0; bottom: 0; width: 8px;
            cursor: ew-resize; touch-action: none; }
        .yp-image-feed--info .yp-image-feed-info-resize { display: block; }
        .yp-image-feed-info-resize:hover { background: #70a7ff55; }
        .yp-image-feed-info[hidden] { display: none; }
        .yp-image-feed-info pre { white-space: pre-wrap; overflow-wrap: anywhere; font: .95em monospace; }
        .yp-image-feed-info summary { cursor: pointer; padding: 10px 0; font-weight: bold; }
        .yp-image-feed-info-node { margin: 14px 0; padding-top: 8px; border-top: 1px solid #444; }
        .yp-image-feed-info-node h4 { margin: 0 0 6px; color: #aaa; font-size: .95em; }
        .yp-image-feed-info button { font: inherit; }
        .yp-image-feed-info-field { margin: 3px 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.4; }
        .yp-image-feed-info-key { color: #70a7ff; }
        .yp-image-feed-info-value { color: #8edb98; }
        .yp-image-feed-info-number { color: #e8cd6a; }
        .yp-image-feed-info-file { color: #f5a5a5; }
        .yp-image-feed-info button { margin: 4px 6px 4px 0; }
        .yp-image-feed--info .yp-image-feed-prev { left: calc(var(--yp-info-width) + 12px); }
        .yp-image-feed--info .yp-image-feed-zoom-controls { left: calc(50% + var(--yp-info-width) / 2); }
        .yp-image-feed-lightbox img { max-width: 92%; max-height: 92vh;
            object-fit: contain; cursor: zoom-in; touch-action: none; user-select: none; }
        .yp-image-feed-lightbox button, .yp-image-feed-lightbox a { color: white;
            background: #242428; border: 1px solid #666; border-radius: 6px;
            padding: 7px 10px; cursor: pointer; text-decoration: none; z-index: 1; }
        .yp-image-feed-lightbox .yp-image-feed-prev { position: absolute; left: 12px; top: 50%; }
        .yp-image-feed-lightbox .yp-image-feed-next { position: absolute; right: 12px; top: 50%; }
        .yp-image-feed-lightbox .yp-image-feed-close { position: absolute; top: 12px; right: 12px; }
        .yp-image-feed-lightbox .yp-image-feed-open { position: absolute; bottom: 12px; right: 12px; }
        .yp-image-feed-lightbox .yp-image-feed-zoom-controls { position: absolute; bottom: 12px;
            left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 6px;
            background: #242428; border-radius: 7px; padding: 4px; z-index: 1; }
    `;
    document.head.append(style);
}

app.registerExtension({
    name: "YP.Utils.ImageFeed",
    setup() {
        addStyles();
        const options = Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, readOption(key)]));
        const initialSize = Math.max(10, Math.min(100, Number(options.size) || 25));
        options.sideSizes = options.sideSizes && typeof options.sideSizes === "object" ? { ...options.sideSizes } : {};
        options.size = options.sideSizes[options.location] ?? initialSize;
        const entries = [];
        const seenFiles = new Set();
        const seenPixels = new Set();
        const panel = element("section", "yp-image-feed");
        const controls = element("div", "yp-image-feed-controls");
        const toolbar = element("div", "yp-image-feed-toolbar");
        const title = element("span", "yp-image-feed-title", "YP Image Feed");
        const count = element("span", "yp-image-feed-count", "0");
        const list = element("div", "yp-image-feed-list");
        const folderGroup = element("div", "yp-image-feed-folders");
        list.hidden = true;
        const settings = element("div", "yp-image-feed-settings");
        const toggle = element("button", "yp-image-feed-toggle", "🖼 YP Feed");
        const lightbox = element("div", "yp-image-feed-lightbox");
        const lightboxImage = element("img");
        let lightboxIndex = -1;
        let feedGeneration = 0;
        let fullscreen = false;
        let zoom = 1;
        let panX = 0;
        let panY = 0;
        let dragStart = null;
        let decoratedGraphPanel = null;
        let adjustedFpsCanvas = null;
        let originalFpsY = null;
        let graphTop = 0;
        let galleryEntries = [];
        let galleryFolders = [];
        let galleryFolder = "";
        let galleryOffset = 0;
        let galleryLoading = false;
        let galleryGeneration = 0;
        let galleryLoaded = false;
        let galleryDragEntry = null;
        let galleryMoving = false;
        const gallerySelection = new Map();
        let galleryDeleting = false;
        const draggableEntries = new WeakSet();
        let infoGeneration = 0;
        const infoCache = new Map();
        const fileKey = (href) => {
            const url = new URL(href, document.baseURI);
            return JSON.stringify([url.searchParams.get("type"), url.searchParams.get("subfolder"), url.searchParams.get("filename")]);
        };
        const orderedEntries = () => {
            let session = options.direction === "oldest" ? entries : [...entries].reverse();
            if (!fullscreen) return session;
            session = session.filter((entry) => {
                const url = new URL(entry.href, document.baseURI);
                return url.searchParams.get("type") !== "output" || !url.searchParams.get("subfolder");
            });
            if (galleryFolder) {
                return options.direction === "oldest" ? [...galleryEntries].reverse() : galleryEntries;
            }
            const keys = new Set(session.map((entry) => fileKey(entry.href)));
            const archive = galleryEntries.filter((entry) => !keys.has(fileKey(entry.href)));
            if (options.direction === "oldest") archive.reverse();
            return options.direction === "oldest" ? [...archive, ...session] : [...session, ...archive];
        };

        async function loadGallery(reset = false) {
            if (reset) {
                galleryGeneration++;
                galleryOffset = 0;
                galleryLoading = false;
            }
            if (galleryLoading || galleryOffset === null) return;
            const generation = galleryGeneration;
            const sessionSnapshot = reset && !galleryFolder
                ? entries.filter((entry) => entry.ready).map((entry) => [entry, entry.href])
                : [];
            galleryLoading = true;
            galleryStatus.textContent = "Загрузка output…";
            galleryMore.disabled = true;
            try {
                const query = new URLSearchParams({ offset: String(galleryOffset), limit: "100", subfolder: galleryFolder });
                const response = await api.fetchApi(`/yp-utils/output-images?${query}`);
                if (!response.ok) throw new Error(response.status === 404
                    ? "Перезапустите ComfyUI для подключения галереи" : `Ошибка output: ${response.status}`);
                const data = await response.json();
                if (generation !== galleryGeneration) return;
                const existing = new Map(galleryEntries.map((entry) => [fileKey(entry.href), entry]));
                const nextEntries = reset ? [] : [...galleryEntries];
                if (reset) galleryFolders = data.folders ?? [];
                const known = new Set(nextEntries.map((entry) => fileKey(entry.href)));
                for (const image of data.images) {
                    const href = imageUrl(image);
                    if (!href || known.has(fileKey(href))) continue;
                    known.add(fileKey(href));
                    const previousEntry = existing.get(fileKey(href));
                    if (previousEntry?.modified === image.modified) {
                        nextEntries.push(previousEntry);
                        continue;
                    }
                    const card = element("button", "yp-image-feed-item");
                    const img = element("img");
                    img.loading = "lazy";
                    img.decoding = "async";
                    img.src = href;
                    img.alt = image.filename;
                    card.title = `${image.subfolder ? image.subfolder + "/" : ""}${image.filename}`;
                    card.append(img);
                    const entry = { href, button: card, ready: true, modified: image.modified };
                    nextEntries.push(entry);
                }
                galleryEntries = nextEntries;
                galleryLoaded = true;
                galleryOffset = data.next_offset;
                // A complete root listing can confirm that a cached session image is gone.
                if (galleryOffset === null) {
                    for (const [entry, href] of sessionSnapshot) {
                        const query = new URL(href).searchParams;
                        if (entry.href === href && query.get("type") === "output"
                            && !query.get("subfolder") && !known.has(fileKey(href))) {
                            forgetSessionEntry(entry);
                        }
                    }
                }
                const folderStatus = data.total === 0 && !galleryFolders.length && !orderedEntries().length
                    ? "Папка пуста" : `${galleryEntries.length} / ${data.total}`;
                galleryStatus.textContent = `${galleryFolder || "output"}: ${folderStatus}`;
                refreshList();
            } catch (error) {
                if (generation === galleryGeneration) galleryStatus.textContent = error.message;
            } finally {
                if (generation === galleryGeneration) {
                    galleryLoading = false;
                    galleryMore.disabled = false;
                    galleryMore.hidden = !fullscreen || galleryOffset === null;
                }
            }
        }

        function updateCanvasDecorations() {
            const controlsHeight = controls.getBoundingClientRect().height;
            panel.style.setProperty("--yp-feed-controls-height", `${Math.ceil(controlsHeight)}px`);
            const graphPanel = document.querySelector(".graph-canvas-panel");
            for (const container of new Set([decoratedGraphPanel, graphPanel])) {
                for (const host of container?.querySelectorAll?.(".yp-feed-canvas-toolbar-host") ?? [])
                    host.classList.remove("yp-feed-canvas-toolbar-host");
            }
            if (decoratedGraphPanel && decoratedGraphPanel !== graphPanel) {
                decoratedGraphPanel.classList.remove("yp-image-feed-active");
                decoratedGraphPanel.style.removeProperty("--yp-feed-occupied-height");
            }
            decoratedGraphPanel = graphPanel;
            const active = !!graphPanel && options.visible && !fullscreen;
            graphPanel?.classList.toggle("yp-image-feed-active", active);
            if (active) {
                const nativeToolbar = graphPanel.querySelector('[aria-label="Canvas Toolbar"]');
                // Current frontend positions the toolbar's wrapper; the toolbar itself is static.
                let host = nativeToolbar;
                while (host && host !== graphPanel && typeof getComputedStyle === "function") {
                    const position = getComputedStyle(host).position;
                    if (position === "absolute" || position === "fixed") {
                        host.classList.add("yp-feed-canvas-toolbar-host");
                        break;
                    }
                    host = host.parentElement;
                }
                const available = graphPanel.getBoundingClientRect().height
                    - (nativeToolbar?.getBoundingClientRect().height || 0) - 4;
                const imagesHeight = options.location === "bottom" && !list.hidden ? list.getBoundingClientRect().height : 0;
                const offset = Math.max(0, Math.min(available, controlsHeight + imagesHeight + 4));
                graphPanel.style.setProperty("--yp-feed-occupied-height", `${Math.ceil(offset)}px`);
            } else {
                graphPanel?.style.removeProperty("--yp-feed-occupied-height");
            }

            // Reserve the image column for notifications instead of letting them
            // cover it. The queue banner must not participate in topmenu layout:
            // its appearance would otherwise move the graph and both side feeds.
            document.body.classList.toggle("yp-image-feed-visible", active);
            const feedRight = panel.getBoundingClientRect().right;
            const columnWidth = active && options.location === "right" && !list.hidden
                ? list.getBoundingClientRect().width + 12 : 0;
            document.body.style.setProperty("--yp-feed-notification-right",
                `${Math.max(20, innerWidth - feedRight + columnWidth + 20)}px`);
            const containerTop = document.querySelector(".graph-canvas-container")?.getBoundingClientRect().top ?? graphTop;
            document.body.style.setProperty("--yp-feed-notification-top", `${containerTop + 100}px`);

            const canvas = app.canvas;
            if (adjustedFpsCanvas && (adjustedFpsCanvas !== canvas || !active)) {
                const currentX = adjustedFpsCanvas.fpsInfoLocation?.[0] ?? null;
                adjustedFpsCanvas.fpsInfoLocation = [currentX, originalFpsY];
                adjustedFpsCanvas.setDirty?.(false, true);
                adjustedFpsCanvas = null;
            }
            if (!active || !canvas?.canvas) return;
            if (adjustedFpsCanvas !== canvas) {
                originalFpsY = canvas.fpsInfoLocation?.[1] ?? null;
                adjustedFpsCanvas = canvas;
            }
            const canvasRect = canvas.canvas.getBoundingClientRect();
            const controlTop = (settings.hidden ? toolbar : settings).getBoundingClientRect().top;
            const lines = (canvas.graph ? 5 : 1) + Number(!!canvas.info_text);
            const y = Math.max(10, Math.floor(controlTop - canvasRect.top - lines * 13 - 8));
            const x = canvas.fpsInfoLocation?.[0] ?? null;
            if (canvas.fpsInfoLocation?.[0] !== x || canvas.fpsInfoLocation?.[1] !== y) {
                canvas.fpsInfoLocation = [x, y];
                canvas.setDirty?.(false, true);
            }
        }

        function updateImageViewport() {
            if (fullscreen || options.location === "left" || options.location === "right" || !entries.length) {
                list.style.maxHeight = "";
                return;
            }
            const items = [...list.children];
            const firstTop = items[0]?.offsetTop;
            const firstRow = items.filter((item) => Math.abs(item.offsetTop - firstTop) < 2);
            const rowHeight = Math.max(40, ...firstRow.map((item) => item.getBoundingClientRect().height));
            const sizeLimit = parseFloat(panel.style.getPropertyValue("--yp-feed-size"));
            list.style.maxHeight = `${Math.min(sizeLimit, Math.ceil(rowHeight + 18))}px`;
        }

        function refreshLayout() {
            const graphPanel = document.querySelector(".graph-canvas-panel")
                ?? document.querySelector(".graph-canvas-container");
            const bounds = graphPanel?.getBoundingClientRect()
                ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight,
                    width: innerWidth, height: innerHeight };
            // Queue/history panels can temporarily move or replace the graph panel.
            // Always use its current geometry; never cache a transitional top/height.
            if (bounds.width <= 100 || bounds.height <= 100) return;
            graphTop = bounds.top;
            const areaHeight = Math.max(0, bounds.bottom - graphTop);
            const size = Math.max(10, Math.min(100, Number(fullscreen ? options.gallerySize : options.size) || 25));
            const sizePx = Math.max(80, areaHeight * size / 100);
            const folderArea = Math.max(112, sizePx - 24);
            // Choose the row count here; CSS stretches the folder block to the actual
            // image card height, including its border and padding.
            const folderRows = Math.max(1, Math.round((folderArea + 5) / 117));
            panel.style.setProperty("--yp-feed-folder-rows", String(folderRows));
            panel.style.setProperty("--yp-feed-left", `${bounds.left}px`);
            panel.style.setProperty("--yp-feed-top", `${graphTop}px`);
            panel.style.setProperty("--yp-feed-right", `${Math.max(0, innerWidth - bounds.right)}px`);
            panel.style.setProperty("--yp-feed-bottom", `${Math.max(0, innerHeight - bounds.bottom)}px`);
            panel.style.setProperty("--yp-feed-area-width", `${bounds.width}px`);
            panel.style.setProperty("--yp-feed-area-height", `${areaHeight}px`);
            panel.style.setProperty("--yp-feed-size", `${sizePx}px`);
            panel.style.setProperty("--yp-feed-image-width", `${Math.max(60, Math.min(bounds.width - 30, sizePx * 2))}px`);
            panel.style.setProperty("--yp-feed-image-height", `${Math.max(40, sizePx - 24)}px`);
            // Horizontal strips share image height; vertical strips share width.
            // A landscape image must not widen the whole side column and leave
            // empty space beside every portrait thumbnail.
            panel.style.setProperty("--yp-feed-side-image-width", `${Math.max(40, Math.min(bounds.width - 30, sizePx - 24))}px`);
            panel.dataset.location = options.location;
            panel.classList.toggle("yp-image-feed--fullscreen", fullscreen);
            panel.hidden = !options.visible;
            toggle.hidden = !!options.visible;
            toggle.style.setProperty("--yp-feed-bottom", `${Math.max(0, innerHeight - bounds.bottom)}px`);
            toggle.style.setProperty("--yp-feed-right", `${Math.max(0, innerWidth - bounds.right)}px`);
            requestAnimationFrame(() => { updateCanvasDecorations(); updateImageViewport(); updateCanvasDecorations(); });
        }

        function refreshList() {
            updateGallerySelection();
            const folderButtons = fullscreen ? galleryFolders.map((folder) => {
                if (!folder.button) {
                    const card = element("button", "yp-image-feed-item yp-image-feed-folder");
                    card.type = "button";
                    card.title = `Открыть папку ${folder.name} · перетащите сюда изображение для переноса`;
                    card.append(element("span", "yp-image-feed-folder-icon", "📁"),
                        element("span", "yp-image-feed-folder-name", folder.name));
                    card.addEventListener("click", () => {
                        navigateGallery(folder.subfolder);
                    });
                    makeGalleryDropTarget(card, () => folder.subfolder);
                    folder.button = card;
                }
                return folder.button;
            }) : [];
            const visibleEntries = orderedEntries().filter((entry) => entry.ready);
            for (const entry of visibleEntries) enableGalleryDrag(entry);
            // Pack folders independently of the much taller image cards.
            for (let i = 0; i < folderButtons.length; i++) {
                if (folderGroup.children[i] !== folderButtons[i])
                    folderGroup.insertBefore(folderButtons[i], folderGroup.children[i] ?? null);
            }
            while (folderGroup.children.length > folderButtons.length) folderGroup.lastChild.remove();
            const buttons = [...(folderButtons.length ? [folderGroup] : []), ...visibleEntries.map((entry) => entry.button)];
            for (let i = 0; i < buttons.length; i++) {
                if (list.children[i] !== buttons[i]) list.insertBefore(buttons[i], list.children[i] ?? null);
            }
            while (list.children.length > buttons.length) list.lastChild.remove();
            list.hidden = !fullscreen && buttons.length === 0;
            count.textContent = String(orderedEntries().length);
            if (lightboxIndex >= orderedEntries().length) closeLightbox();
            refreshLayout();
        }

        function setOption(key, value) {
            if (key === "size" && fullscreen) key = "gallerySize";
            options[key] = value;
            if (key === "size") {
                options.sideSizes[options.location] = value;
                writeOption("sideSizes", options.sideSizes);
            } else {
                writeOption(key, value);
            }
            if (key === "location") {
                options.size = options.sideSizes[value] ?? initialSize;
            }
            if (["size", "gallerySize", "location"].includes(key)) updateSizeControl();
            refreshLayout();
            if (key === "direction") refreshList();
            if (key === "maxImages") trimEntries();
        }

        function trimEntries() {
            const max = Math.max(0, Math.floor(Number(options.maxImages) || 0));
            if (max > 0 && entries.length > max) {
                entries.splice(0, entries.length - max);
                refreshList();
            }
        }

        function showLightbox(index) {
            const entry = orderedEntries()[index];
            if (!entry) return;
            if (lightboxImage.src !== entry.href) {
                zoom = 1;
                panX = 0;
                panY = 0;
                renderZoom();
            }
            lightboxIndex = index;
            lightboxImage.src = entry.href;
            openOriginal.href = entry.href;
            lightbox.hidden = false;
            lightbox.classList.toggle("yp-image-feed--info", fullscreen);
            infoPanel.hidden = !fullscreen;
            if (fullscreen) showImageInfo(entry);
        }

        async function showImageInfo(entry) {
            const generation = ++infoGeneration;
            infoContent.replaceChildren(element("p", "", "Чтение метаданных…"));
            try {
                let data = infoCache.get(entry.href);
                if (!data) {
                    const url = new URL(entry.href, document.baseURI);
                    const query = new URLSearchParams();
                    for (const key of ["filename", "subfolder", "type"]) query.set(key, url.searchParams.get(key) ?? "");
                    const response = await api.fetchApi(`/yp-utils/image-info?${query}`);
                    if (!response.ok) throw new Error(response.status === 404
                        ? "Метаданные недоступны. Если файл существует, перезапустите ComfyUI."
                        : "Не удалось прочитать метаданные изображения");
                    data = await response.json();
                    infoCache.set(entry.href, data);
                }
                if (generation !== infoGeneration || lightbox.hidden) return;
                infoContent.replaceChildren(
                    element("p", "", data.filename), element("p", "", `${data.width} × ${data.height} · ${data.format}`));
                const metadata = data.metadata ?? {};
                let workflow;
                try { workflow = parseImageMetadata(metadata.workflow); } catch { /* No ComfyUI workflow. */ }
                if (workflow?.nodes && Array.isArray(workflow.nodes)) {
                    infoContent.append(button("Загрузить workflow", async () => {
                        await app.loadGraphData(structuredClone(workflow));
                        setGalleryOpen(false);
                    }, "Заменить текущую схему workflow из изображения"));
                }
                let prompt;
                try { prompt = parseImageMetadata(metadata.prompt); } catch { /* Other image format. */ }
                if (prompt && typeof prompt === "object") {
                    const nodes = orderedInfoNodes(prompt);
                    const copyText = nodes.map((node) => `${node.title}\n` +
                        node.fields.map(([name, value]) => `${name}: ${value}`).join("\n")).join("\n\n");
                    if (nodes.length) infoContent.append(button("Копировать параметры", async () => {
                        try { await navigator.clipboard.writeText(copyText); } catch { /* Browser denies clipboard. */ }
                    }));
                    let section;
                    for (const node of nodes) {
                        if (node.section !== section) {
                            section = node.section;
                            infoContent.append(element("h3", "", section === "prompts" ? "Промпты" : "Параметры генерации"));
                        }
                        const group = element("section", "yp-image-feed-info-node");
                        group.append(element("h4", "", node.title));
                        for (const [name, value] of node.fields) {
                            const row = element("div", "yp-image-feed-info-field");
                            const color = typeof value === "number" ? "number"
                                : /\.(safetensors|ckpt|pt|pth|gguf)\b/i.test(String(value)) ? "file" : "value";
                            row.append(element("span", "yp-image-feed-info-key", `${name}: `),
                                element("span", `yp-image-feed-info-${color}`, String(value)));
                            group.append(row);
                        }
                        infoContent.append(group);
                    }
                }
                if (!Object.keys(metadata).length) infoContent.append(element("p", "", "В файле нет текстовых метаданных."));
                const rawSection = element("details", "");
                rawSection.append(element("summary", "", "Исходные метаданные"));
                for (const [key, raw] of Object.entries(metadata)) {
                    let text = raw;
                    try { text = JSON.stringify(parseImageMetadata(raw), null, 2); } catch { /* Plain text. */ }
                    appendInfoSection(key, text, key === "parameters", key === "parameters" ? infoContent : rawSection);
                }
                if (rawSection.children.length > 1) infoContent.append(rawSection);
            } catch (error) {
                if (generation === infoGeneration && !lightbox.hidden)
                    infoContent.replaceChildren(element("p", "", error.message));
            }
        }

        function appendInfoSection(label, text, open = false, parent = infoContent) {
            const section = element("details", "");
            section.open = open;
            section.append(element("summary", "", label), button("Копировать", async () => {
                try { await navigator.clipboard.writeText(text); } catch { /* Browser denies clipboard. */ }
            }), element("pre", "", text));
            parent.append(section);
        }

        function renderZoom() {
            lightboxImage.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
            lightboxImage.style.cursor = zoom > 1 ? "grab" : "zoom-in";
            zoomPercent.textContent = `${Math.round(zoom * 100)}%`;
        }

        function setZoom(value, point = null) {
            const nextZoom = Math.max(1, Math.min(8, value));
            if (point && nextZoom !== zoom) {
                const rect = lightboxImage.getBoundingClientRect();
                const ratio = nextZoom / zoom;
                // Keep the image point under the cursor fixed in screen space.
                panX += (point.clientX - (rect.left + rect.width / 2)) * (1 - ratio);
                panY += (point.clientY - (rect.top + rect.height / 2)) * (1 - ratio);
            }
            zoom = nextZoom;
            if (zoom === 1) { panX = 0; panY = 0; }
            renderZoom();
        }

        function closeLightbox() {
            infoGeneration++;
            dragStart = null;
            lightbox.hidden = true;
            lightboxIndex = -1;
            lightboxImage.removeAttribute("src");
        }

        function forgetSessionEntry(entry) {
            const index = entries.indexOf(entry);
            if (index < 0) return;
            entries.splice(index, 1);
            const key = fileKey(entry.href);
            if (entries.some((other) => fileKey(other.href) === key)) return;
            seenFiles.delete(key);
            gallerySelection.delete(key);
        }

        function addImage(href, source) {
            const openHref = lightbox.hidden ? null : lightboxImage.src;
            const button = element("button", "yp-image-feed-item");
            const img = element("img");
            button.title = `Нажмите для увеличения · ${source?.title || source?.type || "Image"}`;
            button.append(img);
            const entry = { href, button, ready: false };
            entries.push(entry);
            trimEntries();
            refreshList();
            const generation = feedGeneration;
            const finishLoading = () => {
                if (generation !== feedGeneration || !entries.includes(entry)) return;
                if (img.naturalWidth && img.naturalHeight) {
                    // Reserve its final aspect ratio before inserting the card into flex layout.
                    img.width = img.naturalWidth;
                    img.height = img.naturalHeight;
                }
                entry.ready = true;
                refreshList();
            };
            img.addEventListener("load", finishLoading, { once: true });
            img.addEventListener("error", () => {
                if (generation !== feedGeneration || !entries.includes(entry)) return;
                forgetSessionEntry(entry);
                refreshList();
            }, { once: true });
            img.src = href;
            if (openHref) {
                const index = orderedEntries().findIndex((item) => item.href === openHref);
                if (index >= 0) showLightbox(index);
                else closeLightbox();
            }
        }

        function addMaybeDeduplicated(href, image, node) {
            const mode = Number(options.deduplication) || 0;
            if (!mode) { addImage(href, node); return; }
            const key = fileKey(href);
            if (seenFiles.has(key)) return;
            seenFiles.add(key);
            const preview = new Image();
            const generation = feedGeneration;
            preview.onload = () => {
                if (generation !== feedGeneration) return;
                try {
                    const scale = Math.min(1, mode);
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.max(1, Math.round(preview.naturalWidth * scale));
                    canvas.height = Math.max(1, Math.round(preview.naturalHeight * scale));
                    const ctx = canvas.getContext("2d", { willReadFrequently: true });
                    ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
                    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                    let hash = 2166136261;
                    for (let i = 0; i < pixels.length; i += 4) {
                        hash = Math.imul(hash ^ pixels[i], 16777619);
                        hash = Math.imul(hash ^ pixels[i + 1], 16777619);
                        hash = Math.imul(hash ^ pixels[i + 2], 16777619);
                    }
                    const pixelKey = `${canvas.width}:${canvas.height}:${hash >>> 0}`;
                    if (seenPixels.has(pixelKey)) return;
                    seenPixels.add(pixelKey);
                } catch { /* If canvas cannot be read, retain the image. */ }
                if (generation !== feedGeneration) return;
                addImage(href, node);
            };
            preview.onerror = () => { if (generation === feedGeneration) seenFiles.delete(key); };
            preview.src = href;
        }

        const button = (label, action, titleText = label) => {
            const el = element("button", "", label);
            el.title = titleText;
            el.addEventListener("click", action);
            return el;
        };
        const galleryStatus = element("span", "");
        list.addEventListener("pointerdown", (start) => {
            if (!fullscreen || galleryDeleting || galleryMoving || start.button !== 0 ||
                start.pointerType !== "mouse" || start.target !== list) return;
            const bounds = list.getBoundingClientRect();
            if (start.clientX >= bounds.left + list.clientLeft + list.clientWidth ||
                start.clientY >= bounds.top + list.clientTop + list.clientHeight) return;
            start.preventDefault();
            const initial = new Map(gallerySelection);
            const additive = start.ctrlKey || start.metaKey || start.shiftKey;
            const originY = start.clientY + list.scrollTop;
            const originX = start.clientX + list.scrollLeft;
            let frame;
            let x = start.clientX, y = start.clientY;
            function paint() {
                const anchorX = originX - list.scrollLeft, anchorY = originY - list.scrollTop;
                const left = Math.min(x, anchorX), top = Math.min(y, anchorY);
                const right = Math.max(x, anchorX), bottom = Math.max(y, anchorY);
                Object.assign(frame.style, { left: left + "px", top: top + "px",
                    width: (right - left) + "px", height: (bottom - top) + "px" });
                gallerySelection.clear();
                if (additive) for (const [key, href] of initial) gallerySelection.set(key, href);
                for (const entry of orderedEntries()) {
                    if (entry.button.parentNode !== list) continue;
                    const check = entry.button.querySelector(".yp-gallery-select");
                    if (!check) continue;
                    const rect = entry.button.getBoundingClientRect();
                    const key = fileKey(entry.href);
                    if (rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top)
                        gallerySelection.set(key, entry.href);
                    const selected = gallerySelection.has(key);
                    entry.button.classList.toggle("yp-gallery-selected", selected);
                    check.textContent = selected ? "✓" : "";
                    check.setAttribute("aria-checked", String(selected));
                }
                updateGallerySelection();
            }
            function move(event) {
                if (event.pointerId !== start.pointerId) return;
                x = event.clientX;
                y = event.clientY;
                if (!frame) {
                    if (Math.hypot(x - start.clientX, y - start.clientY) < 4) return;
                    frame = element("div", "yp-gallery-marquee");
                    frame.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border:1px dashed #52aaff;background:#409aff28";
                    document.body.append(frame);
                    list.addEventListener("scroll", paint);
                }
                paint();
            }
            function finish(event) {
                if (event.pointerId !== start.pointerId) return;
                if (event.type === "pointerup" && frame) move(event);
                frame?.remove();
                list.removeEventListener("scroll", paint);
                list.removeEventListener("pointermove", move);
                for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
                    list.removeEventListener(type, finish);
            }
            list.setPointerCapture(start.pointerId);
            list.addEventListener("pointermove", move);
            for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
                list.addEventListener(type, finish);
        });
        function toggleGallerySelection(entry, event) {
            event.preventDefault();
            event.stopPropagation();
            if (galleryDeleting || galleryMoving) return;
            const key = fileKey(entry.href);
            if (gallerySelection.has(key)) gallerySelection.delete(key);
            else gallerySelection.set(key, entry.href);
            refreshList();
        }
        function enableGalleryDrag(entry) {
            const url = new URL(entry.href, document.baseURI);
            const isOutput = url.searchParams.get("type") === "output";
            entry.button.draggable = fullscreen && isOutput;
            const image = entry.button.querySelector("img");
            if (image) image.draggable = false;
            if (isOutput) {
                let check = entry.button.querySelector(".yp-gallery-select");
                if (!check) {
                    check = element("span", "yp-gallery-select");
                    check.setAttribute("role", "checkbox");
                    check.setAttribute("aria-label", "Выбрать изображение");
                    check.tabIndex = 0;
                    check.addEventListener("click", (event) => toggleGallerySelection(entry, event));
                    check.addEventListener("keydown", (event) => {
                        if (event.key === " " || event.key === "Enter") toggleGallerySelection(entry, event);
                    });
                    check.addEventListener("pointerdown", (event) => event.stopPropagation());
                    entry.button.append(check);
                }
                const selected = gallerySelection.has(fileKey(entry.href));
                entry.button.classList.toggle("yp-gallery-selected", selected);
                check.textContent = selected ? "✓" : "";
                check.setAttribute("aria-checked", String(selected));
            }
            if (draggableEntries.has(entry)) return;
            draggableEntries.add(entry);
            entry.button.addEventListener("click", (event) => {
                if (event.shiftKey && fullscreen && isOutput) {
                    toggleGallerySelection(entry, event);
                    return;
                }
                showLightbox(orderedEntries().indexOf(entry));
            });
            entry.button.addEventListener("dragstart", (event) => {
                if (!entry.button.draggable || galleryMoving || galleryDeleting || !fullscreen) {
                    event.preventDefault();
                    return;
                }
                galleryDragEntry = entry;
                updateGallerySelection();
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-yp-gallery-image", "image");
                entry.button.classList.add("yp-gallery-dragging");
                event.stopPropagation();
            });
            entry.button.addEventListener("dragend", () => {
                galleryDragEntry = null;
                updateGallerySelection();
                entry.button.classList.remove("yp-gallery-dragging");
                panel.querySelectorAll(".yp-gallery-drop-target").forEach((el) => el.classList.remove("yp-gallery-drop-target"));
            });
        }
        function galleryDragHrefs() {
            if (!galleryDragEntry) return [];
            return gallerySelection.has(fileKey(galleryDragEntry.href))
                ? [...gallerySelection.values()] : [galleryDragEntry.href];
        }
        function makeGalleryDropTarget(target, destination) {
            target.addEventListener("dragover", (event) => {
                if (!fullscreen || !galleryDragEntry || galleryMoving || galleryDeleting) return;
                const source = new URL(galleryDragEntry.href, document.baseURI);
                if ((source.searchParams.get("subfolder") || "") === destination()) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                target.classList.add("yp-gallery-drop-target");
            });
            target.addEventListener("dragleave", (event) => {
                if (!target.contains(event.relatedTarget)) target.classList.remove("yp-gallery-drop-target");
            });
            target.addEventListener("drop", (event) => {
                if (!fullscreen || !galleryDragEntry || galleryMoving || galleryDeleting) return;
                event.preventDefault();
                event.stopPropagation();
                target.classList.remove("yp-gallery-drop-target");
                const hrefs = galleryDragHrefs();
                const entry = galleryDragEntry;
                galleryDragEntry = null;
                updateGallerySelection();
                entry.button.classList.remove("yp-gallery-dragging");
                moveGalleryImages(hrefs, destination());
            });
        }
        function askGalleryFilename(suggestedFilename) {
            return new Promise((resolve) => {
                const dialog = element("dialog", "yp-gallery-rename");
                dialog.setAttribute("aria-label", "Переименовать файл при переносе");
                const form = element("form");
                form.method = "dialog";
                const label = element("label", "", "Такое имя уже есть. Переименовать?");
                const input = element("input");
                input.type = "text";
                input.value = suggestedFilename;
                input.required = true;
                input.autocomplete = "off";
                input.spellcheck = false;
                const extension = suggestedFilename.slice(suggestedFilename.lastIndexOf("."));
                input.addEventListener("input", () => input.setCustomValidity(""));
                form.addEventListener("submit", (event) => {
                    const name = input.value.trim();
                    if (!name.toLowerCase().endsWith(extension.toLowerCase()) || /[<>:"/\\|?*\x00-\x1f]/.test(name)) {
                        event.preventDefault();
                        input.setCustomValidity(`Укажите имя файла с расширением ${extension}, без специальных символов.`);
                        input.reportValidity();
                    }
                });
                label.append(input);
                const actions = element("div", "yp-gallery-rename-actions");
                const ok = element("button", "", "ОК");
                ok.type = "submit";
                ok.value = "ok";
                const cancel = element("button", "", "Отмена");
                cancel.type = "button";
                cancel.addEventListener("click", () => dialog.close("cancel"));
                actions.append(ok, cancel);
                form.append(label, actions);
                dialog.append(form);
                dialog.addEventListener("keydown", (event) => event.stopPropagation());
                dialog.addEventListener("close", () => {
                    const result = dialog.returnValue === "ok" ? input.value.trim() : null;
                    dialog.remove();
                    resolve(result);
                }, { once: true });
                document.body.append(dialog);
                dialog.showModal();
                input.focus();
                input.setSelectionRange(0, suggestedFilename.length - extension.length);
            });
        }
        async function moveGalleryImages(hrefs, destination) {
            if (galleryMoving || galleryDeleting) return;
            galleryMoving = true;
            updateGallerySelection();
            let moved = 0, message = "";
            try {
                for (const href of hrefs) {
                    if (new URL(href, document.baseURI).searchParams.get("subfolder") === destination) continue;
                    galleryStatus.textContent = `Перенос ${moved + 1} / ${hrefs.length}…`;
                    if (!await moveGalleryImage(href, destination)) {
                        message = `Перенос отменён. Перемещено: ${moved} / ${hrefs.length}`;
                        break;
                    }
                    moved++;
                }
            } catch (error) {
                message = `${error.message} · Перемещено: ${moved} / ${hrefs.length}`;
            } finally {
                infoCache.clear();
                closeLightbox();
                await loadGallery(true);
                galleryMoving = false;
                refreshList();
                if (message) galleryStatus.textContent = message;
            }
        }
        async function moveGalleryImage(originalHref, destination) {
            const source = new URL(originalHref, document.baseURI);
            const subfolder = source.searchParams.get("subfolder") || "";
            const filename = source.searchParams.get("filename");
            const originalKey = fileKey(originalHref);
            let targetFilename = filename;
            while (true) {
                const response = await api.fetchApi("/yp-utils/move-output-image", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ filename, subfolder, destination, target_filename: targetFilename }),
                });
                if (response.status === 409) {
                    const conflict = await response.json();
                    targetFilename = await askGalleryFilename(conflict.suggested_filename);
                    if (targetFilename === null) return false;
                    continue;
                }
                if (!response.ok) throw new Error(await response.text() || `Ошибка переноса: ${response.status}`);
                const result = await response.json();
                targetFilename = result.filename;
                break;
            }
            const href = imageUrl({ filename: targetFilename, subfolder: destination, type: "output" });
            for (const item of [...entries, ...galleryEntries]) {
                if (fileKey(item.href) !== originalKey) continue;
                item.href = href;
                const image = item.button.querySelector("img");
                image.src = href;
                image.alt = targetFilename;
                item.button.title = `${destination ? destination + "/" : ""}${targetFilename}`;
            }
            gallerySelection.delete(originalKey);
            seenFiles.delete(originalKey);
            return true;
        }
        function navigateGallery(subfolder) {
            if (galleryDeleting || galleryMoving) return;
            gallerySelection.clear();
            galleryFolder = subfolder;
            galleryEntries = [];
            galleryFolders = [];
            galleryOffset = 0;
            galleryUp.hidden = !fullscreen || !galleryFolder;
            refreshList();
            loadGallery(true);
        }
        function updateGallerySelection() {
            galleryDelete.hidden = !fullscreen || (!gallerySelection.size && !galleryDragEntry);
            galleryDelete.disabled = galleryDeleting || galleryMoving;
            galleryDelete.textContent = galleryDeleting ? "Удаление…"
                : galleryDragEntry ? `Удалить (${galleryDragHrefs().length})` : `Удалить (${gallerySelection.size})`;
        }
        async function deleteGallerySelection() {
            return deleteGalleryImages([...gallerySelection.values()]);
        }
        function askGalleryDelete(count) {
            return new Promise((resolve) => {
                const previousFocus = document.activeElement;
                const overlay = element("div", "yp-gallery-confirm-overlay");
                const dialog = element("div", "yp-gallery-confirm");
                dialog.setAttribute("role", "dialog");
                dialog.setAttribute("aria-modal", "true");
                dialog.setAttribute("aria-label", `Удалить изображения (${count})?`);
                const title = element("strong", "", `Удалить изображения (${count})?`);
                const description = element("p", "", "Файлы будут удалены с диска. Это действие нельзя отменить.");
                const actions = element("div", "yp-gallery-confirm-actions");
                let settled = false;
                const finish = (confirmed) => {
                    if (settled) return;
                    settled = true;
                    overlay.remove();
                    previousFocus?.focus?.();
                    resolve(confirmed);
                };
                const cancel = button("Отмена", () => finish(false));
                const remove = button("Удалить", () => finish(true));
                cancel.type = remove.type = "button";
                remove.className = "yp-gallery-confirm-delete";
                actions.append(cancel, remove);
                dialog.append(title, description, actions);
                overlay.append(dialog);
                overlay.addEventListener("click", (event) => {
                    event.stopPropagation();
                    if (event.target === overlay) finish(false);
                });
                overlay.addEventListener("keydown", (event) => {
                    event.stopPropagation();
                    if (event.key === "Escape") { event.preventDefault(); finish(false); }
                    if (event.key === "Tab") {
                        event.preventDefault();
                        (document.activeElement === cancel ? remove : cancel).focus();
                    }
                });
                panel.append(overlay);
                cancel.focus();
            });
        }
        async function deleteGalleryImages(hrefs) {
            if (galleryDeleting || galleryMoving || !hrefs.length) return;
            galleryDeleting = true;
            updateGallerySelection();
            try {
                if (options.confirmDelete !== false && !await askGalleryDelete(hrefs.length)) return;
                const images = hrefs.map((href) => {
                    const url = new URL(href, document.baseURI);
                    return { filename: url.searchParams.get("filename"), subfolder: url.searchParams.get("subfolder") || "" };
                });
                const response = await api.fetchApi("/yp-utils/delete-output-images", {
                    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ images }),
                });
                if (!response.ok) throw new Error(await response.text() || `Ошибка удаления: ${response.status}`);
                const result = await response.json();
                const missing = result.missing ?? [];
                const removed = new Set([...result.deleted, ...missing].map((image) =>
                    fileKey(imageUrl({ ...image, type: "output" }))));
                for (let i = entries.length - 1; i >= 0; i--) {
                    if (removed.has(fileKey(entries[i].href))) entries.splice(i, 1);
                }
                galleryEntries = galleryEntries.filter((entry) => !removed.has(fileKey(entry.href)));
                for (const key of removed) { gallerySelection.delete(key); seenFiles.delete(key); }
                infoCache.clear();
                closeLightbox();
                await loadGallery(true);
                const messages = [];
                if (result.errors.length) messages.push(`Не удалось удалить: ${result.errors.length}. Проверьте доступ к файлам.`);
                if (missing.length) messages.push(`Уже отсутствовали: ${missing.length}.`);
                if (messages.length) galleryStatus.textContent = messages.join(" ");
            } catch (error) {
                galleryStatus.textContent = error.message;
            } finally {
                galleryDeleting = false;
                refreshList();
            }
        }
        function makeGalleryDeleteTarget(target) {
            const canDrop = () => fullscreen && galleryDragEntry && !galleryMoving && !galleryDeleting;
            target.addEventListener("dragover", (event) => {
                if (!canDrop()) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                target.classList.add("yp-gallery-drop-target");
            });
            target.addEventListener("dragleave", (event) => {
                if (!target.contains(event.relatedTarget)) target.classList.remove("yp-gallery-drop-target");
            });
            target.addEventListener("drop", (event) => {
                if (!canDrop()) return;
                event.preventDefault();
                event.stopPropagation();
                const hrefs = galleryDragHrefs();
                const entry = galleryDragEntry;
                galleryDragEntry = null;
                entry.button.classList.remove("yp-gallery-dragging");
                target.classList.remove("yp-gallery-drop-target");
                updateGallerySelection();
                deleteGalleryImages(hrefs);
            });
        }
        function makeFloatingGalleryButton(target, key) {
            const floating = element("div", `yp-image-feed-floating yp-image-feed-floating--${key}`);
            const handle = element("span", "yp-image-feed-move-handle", "⠿");
            handle.title = "Перетащить кнопку · двойной щелчок — вернуть на место";
            handle.setAttribute("aria-label", "Переместить кнопку");
            floating.append(handle, target);
            let drag = null;
            const positions = () => {
                const saved = options.galleryButtonPositions;
                if (!saved || typeof saved !== "object" || Array.isArray(saved)) options.galleryButtonPositions = {};
                return options.galleryButtonPositions;
            };
            const place = (x, y) => {
                const rect = floating.getBoundingClientRect();
                x = Math.max(8, Math.min(Math.max(8, innerWidth - rect.width - 8), x));
                y = Math.max(8, Math.min(Math.max(8, innerHeight - rect.height - 8), y));
                Object.assign(floating.style, { position: "fixed", left: `${x}px`, top: `${y}px`, right: "auto", bottom: "auto" });
                return { x, y, width: rect.width, height: rect.height };
            };
            const restore = () => {
                floating.hidden = target.hidden;
                const saved = positions()[key];
                if (floating.hidden || !saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) return;
                const rect = floating.getBoundingClientRect();
                place(saved.x * Math.max(1, innerWidth - rect.width), saved.y * Math.max(1, innerHeight - rect.height));
            };
            handle.addEventListener("pointerdown", (event) => {
                if (event.button !== 0) return;
                event.preventDefault(); event.stopPropagation();
                const rect = floating.getBoundingClientRect();
                drag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top };
                handle.setPointerCapture(event.pointerId);
            });
            handle.addEventListener("pointermove", (event) => {
                if (!drag || event.pointerId !== drag.id) return;
                event.preventDefault(); event.stopPropagation();
                place(event.clientX - drag.dx, event.clientY - drag.dy);
            });
            const finish = (event) => {
                if (!drag || event.pointerId !== drag.id) return;
                drag = null;
                const rect = floating.getBoundingClientRect();
                positions()[key] = { x: rect.left / Math.max(1, innerWidth - rect.width),
                    y: rect.top / Math.max(1, innerHeight - rect.height) };
                writeOption("galleryButtonPositions", positions());
            };
            handle.addEventListener("pointerup", finish);
            handle.addEventListener("pointercancel", finish);
            handle.addEventListener("lostpointercapture", finish);
            handle.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); });
            handle.addEventListener("dblclick", (event) => {
                event.preventDefault(); event.stopPropagation();
                delete positions()[key];
                writeOption("galleryButtonPositions", positions());
                for (const name of ["position", "left", "top", "right", "bottom"]) floating.style.removeProperty(name);
            });
            new MutationObserver(restore).observe(target, { attributes: true, attributeFilter: ["hidden"] });
            window.addEventListener("resize", restore);
            restore();
            requestAnimationFrame(restore);
            return floating;
        }
        const galleryDelete = button("Удалить", deleteGallerySelection, "Удалить выбранные изображения с диска");
        galleryDelete.className = "yp-image-feed-back yp-image-feed-delete";
        galleryDelete.hidden = true;
        makeGalleryDeleteTarget(galleryDelete);
        const galleryUp = button("↑ Назад", () => {
            if (!galleryFolder) return;
            navigateGallery(galleryFolder.split("/").slice(0, -1).join("/"));
        }, "Открыть родительскую папку · перетащите сюда изображение для переноса");
        galleryUp.className = "yp-image-feed-back";
        makeGalleryDropTarget(galleryUp, () => galleryFolder.split("/").slice(0, -1).join("/"));
        galleryUp.hidden = true;
        const floatingDelete = makeFloatingGalleryButton(galleryDelete, "delete");
        const floatingUp = makeFloatingGalleryButton(galleryUp, "back");
        const galleryMore = button("Ещё", () => loadGallery(), "Загрузить следующие изображения из output");
        const galleryRefresh = button("↻", () => loadGallery(true), "Обновить галерею output");
        galleryStatus.hidden = galleryMore.hidden = galleryRefresh.hidden = true;
        function setGalleryOpen(open) {
            if (galleryDeleting || galleryMoving) return;
            gallerySelection.clear();
            fullscreen = open;
            if (fullscreen && galleryFolder) {
                galleryFolder = "";
                galleryLoaded = false;
                galleryOffset = 0;
                galleryEntries = [];
                galleryFolders = [];
            }
            updateSizeControl();
            galleryStatus.hidden = galleryRefresh.hidden = !fullscreen;
            galleryUp.hidden = !fullscreen || !galleryFolder;
            galleryMore.hidden = !fullscreen || galleryOffset === null;
            closeLightbox();
            refreshList();
            if (fullscreen && !galleryLoaded) loadGallery(true);
        }
        toolbar.append(title, count,
            galleryStatus, galleryMore, galleryRefresh,
            button("⛶", () => setGalleryOpen(!fullscreen), "Галерея: текущая сессия + output / вернуть к ленте"),
            button("⚙", () => { settings.hidden = !settings.hidden; }, "Настройки ленты"),
            button("Очистить", () => {
                feedGeneration++;
                entries.length = 0;
                seenFiles.clear();
                seenPixels.clear();
                closeLightbox();
                refreshList();
            }, "Очистить ленту текущей сессии; файлы output сохраняются"),
            button("×", () => setOption("visible", false), "Скрыть ленту"));

        function selectSetting(label, key, choices) {
            const wrap = element("label", "", label);
            const select = element("select");
            for (const [value, text] of choices) {
                const option = element("option", "", text);
                option.value = value;
                select.append(option);
            }
            select.value = String(options[key]);
            select.addEventListener("change", () => setOption(key, select.value));
            wrap.append(select);
            settings.append(wrap);
        }
        function numberSetting(label, key, min, max, type = "number") {
            const wrap = element("label", "", label);
            const input = element("input");
            input.type = type;
            input.min = String(min);
            input.max = String(max);
            input.step = "1";
            input.value = String(options[key]);
            input.addEventListener("input", () => setOption(key, Math.max(min, Math.min(max, Number(input.value) || min))));
            if (type === "range") {
                input.title = "Колесо мыши: шаг 1%";
                input.addEventListener("wheel", (event) => {
                    if (!event.deltaY) return;
                    event.preventDefault();
                    event.stopPropagation();
                    input.value = String(Math.max(min, Math.min(max,
                        Number(input.value) + (event.deltaY < 0 ? 1 : -1))));
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                }, { passive: false });
            }
            wrap.append(input);
            settings.append(wrap);
            return { wrap, input };
        }

        const confirmDeleteLabel = element("label", "", "Подтверждать удаление");
        const confirmDeleteInput = element("input");
        confirmDeleteInput.type = "checkbox";
        confirmDeleteInput.checked = options.confirmDelete !== false;
        confirmDeleteInput.addEventListener("change", () => setOption("confirmDelete", confirmDeleteInput.checked));
        confirmDeleteLabel.append(confirmDeleteInput);
        settings.append(confirmDeleteLabel);
        selectSetting("Положение", "location", [["top", "сверху"], ["left", "слева"], ["right", "справа"], ["bottom", "снизу"]]);
        selectSetting("Порядок", "direction", [["newest", "новые первыми"], ["oldest", "старые первыми"]]);
        selectSetting("Источники", "source", [["save-preview", "Save + Preview"], ["save", "только Save"], ["all", "все изображения"]]);
        selectSetting("Повторы", "deduplication", [["0", "показывать"], ["1", "убирать · точно"], ["0.5", "убирать · быстро"], ["0.25", "убирать · максимум"]]);
        numberSetting("Лимит (0 = все)", "maxImages", 0, 9999);
        const sizeControl = numberSetting("", "size", 10, 100, "range");
        const sizeLabel = element("span", "", `Размер: ${options.size}%`);
        sizeControl.wrap.prepend(sizeLabel);
        function updateSizeControl() {
            const size = fullscreen ? options.gallerySize : options.size;
            sizeControl.input.value = String(size);
            sizeLabel.textContent = `${fullscreen ? "Размер галереи" : "Размер"}: ${size}%`;
        }
        const hideOld = button("Скрыть старую ленту 🐍", () => {
            document.querySelector(".pysssss-image-feed-btn.hide-btn")?.click();
        });
        hideOld.title = "Скрывает pysssss Image Feed, если он установлен и открыт";
        hideOld.hidden = true;
        settings.append(hideOld);
        settings.hidden = true;

        const previous = button("‹", () => showLightbox(Math.max(0, lightboxIndex - 1)), "Назад");
        const next = button("›", () => showLightbox(Math.min(orderedEntries().length - 1, lightboxIndex + 1)), "Вперёд");
        previous.className = "yp-image-feed-prev";
        next.className = "yp-image-feed-next";
        const close = button("×", closeLightbox, "Закрыть");
        close.className = "yp-image-feed-close";
        const openOriginal = element("a", "yp-image-feed-open", "Открыть изображение");
        openOriginal.target = "_blank";
        openOriginal.rel = "noopener noreferrer";
        const zoomControls = element("div", "yp-image-feed-zoom-controls");
        const zoomPercent = element("span", "", "100%");
        zoomControls.append(
            button("−", () => setZoom(zoom / 1.25), "Уменьшить"),
            zoomPercent,
            button("+", () => setZoom(zoom * 1.25), "Увеличить"),
            button("По размеру", () => setZoom(1), "Вписать в экран"),
        );
        const infoPanel = element("aside", "yp-image-feed-info");
        infoPanel.hidden = true;
        const infoContent = element("div", "yp-image-feed-info-content");
        const infoHeader = element("div", "yp-image-feed-info-header");
        const fontSizeLabel = element("span", "");
        function updateInfoAppearance() {
            const maxWidth = Math.max(180, innerWidth - 180);
            const width = Math.min(maxWidth, Math.max(180, Number(options.infoWidth) || Math.min(420, Math.max(260, innerWidth * .26))));
            const fontSize = Math.max(10, Math.min(26, Number(options.infoFontSize) || 13));
            lightbox.style.setProperty("--yp-info-width", `${width}px`);
            lightbox.style.setProperty("--yp-info-font-size", `${fontSize}px`);
            fontSizeLabel.textContent = `${fontSize} px`;
        }
        function changeInfoFont(delta) {
            options.infoFontSize = Math.max(10, Math.min(26, (Number(options.infoFontSize) || 13) + delta));
            writeOption("infoFontSize", options.infoFontSize);
            updateInfoAppearance();
        }
        infoHeader.append(element("strong", "", "PNG Info"),
            button("A−", () => changeInfoFont(-1), "Уменьшить текст"), fontSizeLabel,
            button("A+", () => changeInfoFont(1), "Увеличить текст"));
        infoPanel.append(infoHeader, infoContent);
        const infoResize = element("div", "yp-image-feed-info-resize");
        infoResize.setAttribute("role", "separator");
        infoResize.setAttribute("aria-label", "Ширина PNG Info");
        infoResize.setAttribute("aria-orientation", "vertical");
        let infoResizePointer = null;
        infoResize.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            infoResizePointer = event.pointerId;
            infoResize.setPointerCapture(event.pointerId);
        });
        infoResize.addEventListener("pointermove", (event) => {
            if (event.pointerId !== infoResizePointer) return;
            options.infoWidth = Math.min(Math.max(180, innerWidth - 180), Math.max(180, event.clientX));
            updateInfoAppearance();
        });
        const stopInfoResize = () => {
            if (infoResizePointer === null) return;
            infoResizePointer = null;
            writeOption("infoWidth", options.infoWidth);
        };
        infoResize.addEventListener("pointerup", stopInfoResize);
        infoResize.addEventListener("pointercancel", stopInfoResize);
        infoResize.addEventListener("lostpointercapture", stopInfoResize);
        window.addEventListener("resize", updateInfoAppearance);
        updateInfoAppearance();
        const imageStage = element("div", "yp-image-feed-lightbox-stage");
        imageStage.append(lightboxImage);
        lightbox.append(infoPanel, infoResize, previous, imageStage, next, close, zoomControls, openOriginal);
        imageStage.addEventListener("click", (event) => { if (event.target === imageStage) closeLightbox(); });
        lightbox.hidden = true;
        lightbox.addEventListener("click", (event) => { if (event.target === lightbox) closeLightbox(); });
        lightboxImage.draggable = false;
        lightboxImage.addEventListener("dragstart", (event) => event.preventDefault());
        lightboxImage.addEventListener("dblclick", (event) => setZoom(zoom === 1 ? 2 : 1, event));
        lightboxImage.addEventListener("wheel", (event) => {
            if (!Math.sign(event.deltaY)) return;
            event.preventDefault();
            setZoom(zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event);
        }, { passive: false });
        lightboxImage.addEventListener("pointerdown", (event) => {
            if (zoom <= 1 || event.button !== 0) return;
            event.preventDefault();
            dragStart = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX, panY };
            lightboxImage.setPointerCapture(event.pointerId);
            lightboxImage.style.cursor = "grabbing";
        });
        lightboxImage.addEventListener("pointermove", (event) => {
            if (!dragStart || event.pointerId !== dragStart.pointerId) return;
            panX = dragStart.panX + event.clientX - dragStart.x;
            panY = dragStart.panY + event.clientY - dragStart.y;
            renderZoom();
            lightboxImage.style.cursor = "grabbing";
        });
        const stopDragging = () => { dragStart = null; renderZoom(); };
        lightboxImage.addEventListener("pointerup", stopDragging);
        lightboxImage.addEventListener("pointercancel", stopDragging);
        lightboxImage.addEventListener("lostpointercapture", stopDragging);
        document.addEventListener("keydown", (event) => {
            if (lightbox.hidden) return;
            if (event.key === "Escape") closeLightbox();
            if (event.key === "ArrowLeft") showLightbox(Math.max(0, lightboxIndex - 1));
            if (event.key === "ArrowRight") showLightbox(Math.min(orderedEntries().length - 1, lightboxIndex + 1));
        });

        function closeGalleryOnOutsidePointer(event) {
            if (event.button !== 0 || !fullscreen || !options.visible
                || galleryMoving || galleryDeleting || galleryDragEntry || !lightbox.hidden) return;
            const target = event.target;
            if (!target || panel.contains(target) || toggle.contains(target)
                || target.closest?.(".yp-gallery-rename")) return;
            setGalleryOpen(false);
        }
        document.addEventListener("pointerdown", closeGalleryOnOutsidePointer, true);

        controls.append(settings, toolbar);
        panel.append(list, controls, floatingUp, floatingDelete);
        toggle.addEventListener("click", () => setOption("visible", true));
        document.body.append(panel, toggle, lightbox);
        let layoutPending = false;
        function scheduleFeedLayout() {
            if (layoutPending) return;
            layoutPending = true;
            requestAnimationFrame(() => {
                layoutPending = false;
                refreshLayout();
            });
        }
        const graphObserver = typeof ResizeObserver !== "undefined"
            ? new ResizeObserver(scheduleFeedLayout) : null;
        if (typeof ResizeObserver !== "undefined") {
            const decorationObserver = new ResizeObserver(updateCanvasDecorations);
            decorationObserver.observe(controls);
            decorationObserver.observe(list);
        }
        let observedGraphPanel = null;
        let observedCanvasToolbar = null;
        function observeGraphPanel() {
            const oldFeedAvailable = !!document.querySelector(".pysssss-image-feed-btn.hide-btn");
            if (hideOld.hidden === oldFeedAvailable) hideOld.hidden = !oldFeedAvailable;
            const graphPanel = document.querySelector(".graph-canvas-panel");
            const canvasToolbar = graphPanel?.querySelector('[aria-label="Canvas Toolbar"]');
            // Moving an existing panel need not trigger its ResizeObserver.
            // DOM changes from Queue/History still require fresh screen coordinates.
            scheduleFeedLayout();
            if (graphPanel === observedGraphPanel && canvasToolbar === observedCanvasToolbar) return;
            if (observedGraphPanel) graphObserver?.unobserve(observedGraphPanel);
            observedGraphPanel = graphPanel;
            observedCanvasToolbar = canvasToolbar;
            if (!graphPanel) return;
            graphObserver?.observe(graphPanel);
            refreshLayout();
        }
        const mountObserver = new MutationObserver(observeGraphPanel);
        mountObserver.observe(document.body, { childList: true, subtree: true });
        observeGraphPanel();
        window.addEventListener("resize", refreshLayout);
        refreshLayout();

        api.addEventListener("executed", ({ detail }) => {
            if (!options.visible || !Array.isArray(detail?.output?.images)) return;
            const executedNode = resolveExecutedNode(detail.node);
            const displayNode = resolveExecutedNode(detail.display_node);
            const executedType = executedNode?.comfyClass ?? executedNode?.type;
            const node = TYPES.has(executedType) ? executedNode : displayNode ?? executedNode;
            const nodeType = node?.comfyClass ?? node?.type;
            if (options.source === "save" && nodeType !== "SaveImage") return;
            if (options.source === "save-preview" && !TYPES.has(nodeType)) return;
            for (const image of detail.output.images) {
                const href = imageUrl(image);
                if (href) addMaybeDeduplicated(href, node);
            }
        });
    },
});
