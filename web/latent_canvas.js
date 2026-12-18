import { app } from "../../scripts/app.js";

function canvasResolution(aspectRatio, megapixels, multiple = 8, customWidth = 1024, customHeight = 1024) {
    let width = Number(customWidth), height = Number(customHeight);
    if (aspectRatio !== "Custom") {
        const match = String(aspectRatio).match(/^(\d+):(\d+)/);
        if (!match) return null;
        const area = Number(megapixels) * 1024 * 1024;
        width = Math.sqrt(area * Number(match[1]) / Number(match[2]));
        height = Math.sqrt(area * Number(match[2]) / Number(match[1]));
    }
    const step = Number(multiple);
    if (![8, 16, 32, 64].includes(step) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
    const snap = (value) => Math.max(64, Math.min(8192, Math.round(value / step) * step));
    return { width: snap(width), height: snap(height) };
}

function flippedRatio(value, values) {
    const match = String(value).match(/^(\d+):(\d+)/);
    if (!match) return value;
    return values.find((candidate) => candidate.startsWith(`${match[2]}:${match[1]} `)) ?? value;
}

const COMMON_RATIOS = new Set(["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9"]);
const isCommonRatio = (value) => value === "Custom" || COMMON_RATIOS.has(String(value).split(" ")[0]);
let canvasPreviewSerial = 0;
const canvasPreviewValues = new Map();
const canvasButtonActions = new Map();
let canvasButtonEventsInstalled = false;

function wireCanvasButton(node, action, key) {
    for (const widget of canvasInputWidgets(node, "swap_sides")) {
        widget.options ??= {};
        widget.options["data-yp-latent-swap"] = key;
        if (widget._ypCanvasSwapKey === key) continue;
        widget._ypCanvasSwapKey = key;
        widget.callback = action;
    }
    if (canvasButtonEventsInstalled || !document.addEventListener) return;
    canvasButtonEventsInstalled = true;
    document.addEventListener("click", (event) => {
        const target = event.target?.closest?.("[data-yp-latent-swap]");
        const action = canvasButtonActions.get(target?.getAttribute("data-yp-latent-swap"));
        if (!action) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        action();
    }, true);
}

function ensureCanvasInputs(node) {
    const types = { aspect_ratio: "COMBO", megapixels: "FLOAT", batch_size: "INT", multiple: "COMBO",
        custom_width: "INT", custom_height: "INT", manual_size: "BOOLEAN", all_formats: "BOOLEAN",
        swap_sides: "BOOLEAN", resolution_summary: "STRING", resolution_preview: "STRING" };
    for (const [name, type] of Object.entries(types)) {
        const widget = node.widgets?.find((widget) => widget.name === name);
        if (!widget) continue;
        let slot = node.inputs?.find((slot) => slot.name === name);
        if (!slot) slot = node.addInput(name, type, { widget: { name } });
        slot.widget ??= { name };
        slot.alwaysVisible = false;
        widget.options ??= {};
        widget.options["data-yp-latent-input"] = name;
    }
}

function canvasHosts(subgraph) {
    const root = subgraph?.rootGraph ?? app.rootGraph ?? app.graph;
    const hosts = [], seen = new Set();
    function visit(graph) {
        if (!graph || seen.has(graph)) return;
        seen.add(graph);
        for (const node of graph.nodes ?? graph._nodes ?? []) {
            if (node.subgraph === subgraph) hosts.push(node);
            if (node.subgraph) visit(node.subgraph);
        }
        for (const child of graph.subgraphs?.values?.() ?? []) visit(child);
    }
    visit(root);
    return hosts;
}

function canvasInputWidgets(node, name, seen = new Set()) {
    if (!node) return [];
    const input = node.inputs?.find((slot) => slot.name === name);
    // Keep the native hover visibility, including previously promoted sockets.
    if (input) input.alwaysVisible = false;
    if (input && seen.has(input)) return [];
    const next = new Set(seen);
    if (input) next.add(input);
    if (input?.link == null) {
        const widget = (input ? node.getWidgetFromSlot?.(input) : null) ?? node.widgets?.find((item) => item.name === name);
        return widget ? [widget] : [];
    }
    const graph = node.graph;
    const link = graph?.getLink?.(input.link) ?? graph?.links?.get?.(input.link) ?? graph?.links?.[input.link];
    if (!link) return [];
    if (graph.inputNode && String(link.origin_id) === String(graph.inputNode.id)) {
        const boundary = graph.inputs?.[link.origin_slot] ?? graph.inputNode.slots?.[link.origin_slot];
        const groups = canvasHosts(graph).map((host) => {
            const slot = host.inputs?.find((slot) => slot._subgraphSlot === boundary
                || (boundary?.id != null && slot._subgraphSlot?.id === boundary.id)) ?? host.inputs?.[link.origin_slot];
            return slot ? canvasInputWidgets(host, slot.name, next) : [];
        });
        return groups.length && groups.every((group) => group.length) ? groups.flat() : [];
    }
    const source = graph.getNodeById?.(link.origin_id);
    if (source?.type === "Reroute") return canvasInputWidgets(source, source.inputs?.[0]?.name, next);
    if (source?.type === "PrimitiveNode") return source.widgets?.[0] ? [source.widgets[0]] : [];
    return [];
}

function canvasInputValue(node, name) {
    const widgets = canvasInputWidgets(node, name);
    return widgets.length && widgets.every((widget) => widget.value === widgets[0].value) ? widgets[0].value : undefined;
}

function writeCanvasInputs(node, values) {
    const writes = new Map();
    for (const [name, value] of Object.entries(values)) {
        const widgets = canvasInputWidgets(node, name);
        if (!widgets.length) return false;
        for (const widget of widgets) {
            if (writes.has(widget) && writes.get(widget) !== value) return false;
            writes.set(widget, value);
        }
    }
    const graph = node.graph?.rootGraph ?? node.graph;
    graph?.beforeChange?.();
    try {
        // Set both dimensions before callbacks so an intermediate refresh
        // cannot copy one old side back over the new side.
        for (const [widget, value] of writes) widget.value = value;
        for (const [widget, value] of writes) widget.callback?.call(widget, value);
    } finally {
        graph?.afterChange?.();
    }
    return true;
}

function styleCanvasPreview(widget, size) {
    const element = widget?.element ?? widget?.inputEl;
    if (element?.tagName !== "TEXTAREA") return;
    element.readOnly = true;
    element.wrap = "off";
    element.setAttribute("aria-label", "Визуализация размера");
    Object.assign(element.style, {
        boxSizing: "border-box", width: "100%", height: "104px", minHeight: "104px",
        resize: "none", border: "0", borderRadius: "8px", outline: "none",
        padding: "15px 12px 12px clamp(76px, 30%, 112px)", overflow: "hidden",
        font: "13px/24px sans-serif", color: "var(--fg-color,#ddd)",
        backgroundColor: "var(--comfy-input-bg,#242428)",
        backgroundRepeat: "no-repeat", backgroundPosition: "16px center", backgroundSize: "clamp(42px, 22%, 76px) 76px",
    });
    const scale = size ? 72 / Math.max(size.width, size.height) : 1;
    const width = size ? size.width * scale : 54, height = size ? size.height * scale : 54;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76 76"><rect x="${(76-width)/2}" y="${(76-height)/2}" width="${width}" height="${height}" rx="3" fill="#8fa7b51a" stroke="#8fa7b5"/></svg>`;
    element.style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    widget.options ??= {};
    widget.options.getMinHeight = () => 104;
    widget.options.getMaxHeight = () => 104;
    widget.options.minNodeSize = [320, 104];
    // Vue nodes create their own textarea from widget options; the classic
    // renderer uses element directly. Keep both views styled and read-only.
    widget.options.style = { ...widget.options.style,
        boxSizing: "border-box", width: "100%", height: "104px", minHeight: "104px",
        resize: "none", border: "0", borderRadius: "8px", padding: "15px 12px 12px clamp(76px, 30%, 112px)",
        overflow: "hidden", font: "13px/24px sans-serif", color: "var(--fg-color,#ddd)",
        backgroundColor: "var(--comfy-input-bg,#242428)", backgroundRepeat: "no-repeat",
        backgroundPosition: "16px center", backgroundSize: "clamp(42px, 22%, 76px) 76px",
        backgroundImage: element.style.backgroundImage,
    };
    widget.options.readonly = true;
    widget.options["data-yp-latent-preview"] = "true";
}

function setCanvasPreviewText(widget, text) {
    widget.options ??= {};
    if (!widget._ypPreviewToken) {
        widget._ypPreviewToken = String(++canvasPreviewSerial);
        const removed = widget.onRemove;
        widget.onRemove = function () {
            canvasPreviewValues.delete(this._ypPreviewToken);
            return removed?.apply(this, arguments);
        };
    }
    widget.options["data-yp-latent-key"] = widget._ypPreviewToken;
    canvasPreviewValues.set(widget._ypPreviewToken, text);
    widget.value = text;
    const element = widget.element ?? widget.inputEl;
    if (element) element.value = text;
    widget.options?.setValue?.(text);
}

function styleCanvasSummary(widget) {
    widget.options ??= {};
    widget.options["data-yp-latent-summary"] = "true";
    widget.options.style = { ...widget.options.style,
        backgroundColor: "var(--color-component-node-widget-background, var(--comfy-input-bg, #303033))",
        color: "var(--color-component-node-foreground, var(--fg-color, #ddd))",
    };
    if (!document.head || document.getElementById("yp-latent-summary-style")) return;
    const style = document.createElement("style");
    style.id = "yp-latent-summary-style";
    style.textContent = `[data-yp-latent-summary="true"] {
        background-color: var(--color-component-node-widget-background, var(--comfy-input-bg, #303033)) !important;
        color: var(--color-component-node-foreground, var(--fg-color, #ddd)) !important;
    }`;
    document.head.append(style);
}

function ensureCanvasPreview(node) {
    let preview = node.widgets?.find((widget) => widget.name === "resolution_preview");
    if (!preview) return;
    if ((preview.element ?? preview.inputEl)?.tagName !== "TEXTAREA") {
        const index = node.widgets.indexOf(preview);
        const original = preview;
        const element = document.createElement("textarea");
        element.value = String(original.value ?? "");
        preview = node.addDOMWidget("resolution_preview", "customtext", element, {
            serialize: true, getValue: () => element.value,
            setValue: (value) => { element.value = String(value ?? ""); },
            getMinHeight: () => 104, getMaxHeight: () => 104,
        });
        preview.inputSpec = original.inputSpec;
        // Replace in place so saved widget order and existing slot references stay stable.
        const appended = node.widgets.indexOf(preview);
        if (appended >= 0) node.widgets.splice(appended, 1);
        node.widgets.splice(index, 1, preview);
    }
    preview.label = "Визуализация размера";
    let input = node.inputs?.find((slot) => slot.name === "resolution_preview");
    if (!input) input = node.addInput("resolution_preview", "STRING", { widget: { name: "resolution_preview" } });
    input.alwaysVisible = false;
    styleCanvasPreview(preview, null);
    return preview;
}

function styleRenderedCanvasPreviews() {
    for (const element of document.querySelectorAll?.("[data-yp-latent-input]") ?? []) {
        const row = element.closest?.('[data-testid="node-widget"]');
        const socket = row?.querySelector?.('[data-testid="slot-connection-dot"]')?.parentElement?.parentElement;
        if (socket) socket.style.opacity = "";
    }
    // Vue recreates the visible textarea and filters style/readonly options.
    // Scope the update to our marker, including promoted copies on Subgraphs.
    for (const element of document.querySelectorAll?.('textarea[data-yp-latent-preview="true"]') ?? []) {
        const current = canvasPreviewValues.get(element.getAttribute?.("data-yp-latent-key"));
        if (current != null && element.value !== current) element.value = current;
        const row = element.closest?.('[data-testid="node-widget"]');
        const container = element.parentElement;
        const label = container?.querySelector?.("label");
        if (label) label.style.display = "none";
        // Vue reserves a header row even with the label hidden. Float its
        // hover controls so the diagram gets the full widget height.
        const actions = container?.querySelector?.('[data-part="widget-textarea-actions"]');
        const header = actions?.parentElement;
        if (header && header.parentElement === container && !header.contains(element)) {
            Object.assign(header.style, { position: "absolute", top: "0", right: "0", zIndex: "1" });
        }
        const socket = row?.querySelector?.('[data-testid="slot-connection-dot"]')?.parentElement?.parentElement;
        if (socket) socket.style.opacity = "";
        if (element.dataset.ypPreviewValue === element.value && element.style.backgroundImage) continue;
        const match = element.value.match(/^(\d+)\s*×\s*(\d+)/);
        const size = match ? { width: Number(match[1]), height: Number(match[2]) } : null;
        styleCanvasPreview({ element }, size);
        element.dataset.ypPreviewValue = element.value;
    }
}

function updateCanvasPreviewHosts(node, text, size, name = "resolution_preview", seen = new Set()) {
    if (!node?.graph || seen.has(node)) return;
    seen.add(node);
    for (const host of canvasHosts(node.graph)) {
        for (const input of host.inputs ?? []) {
            const boundary = input._subgraphSlot;
            let matches = false;
            for (const id of boundary?.linkIds ?? []) {
                const link = host.subgraph?.getLink?.(id);
                const resolved = link?.resolve?.(host.subgraph);
                if (resolved?.inputNode === node && (resolved.input ?? resolved.targetInput)?.name === name) matches = true;
            }
            if (!matches) continue;
            input.alwaysVisible = false;
            const widget = host.getWidgetFromSlot?.(input) ?? host.widgets?.find((item) => item.name === input.name);
            if (widget) {
                setCanvasPreviewText(widget, text);
                if (name === "resolution_summary" || node.widgets?.some((item) => item.name === name && item.options?.["data-yp-latent-summary"]))
                    styleCanvasSummary(widget);
                else styleCanvasPreview(widget, size);
                host.setDirtyCanvas?.(true, true);
            }
            updateCanvasPreviewHosts(host, text, size, input.name, seen);
        }
    }
}

function setupCanvas(node) {
    if (node._ypLatentCanvas) { node._ypLatentCanvas.refresh(); return; }
    const widget = (name) => node.widgets?.find((item) => item.name === name);
    const value = (name) => widget(name)?.value;
    const names = ["aspect_ratio", "megapixels", "batch_size", "multiple", "custom_width", "custom_height", "manual_size", "all_formats"];
    ensureCanvasPreview(node);
    if (!widget("resolution_summary")) {
        node.addWidget("text", "resolution_summary", "", () => {}, { serialize: false, read_only: true });
    }
    const summary = widget("resolution_summary");
    summary.label = "Предпросмотр размера";
    summary.options ??= {};
    summary.options.serialize = false;
    styleCanvasSummary(summary);
    let summaryInput = node.inputs?.find((input) => input.name === "resolution_summary");
    if (!summaryInput) summaryInput = node.addInput("resolution_summary", "STRING", { widget: { name: "resolution_summary" } });
    summaryInput.alwaysVisible = false;
    let dimensions = "", area = "", hint = "";
    let executed = null;
    let inputSignature = "";
    node.properties ??= {};
    const allRatios = [...widget("aspect_ratio").options.values];
    const commonRatios = allRatios.filter(isCommonRatio);
    node.properties.yp_canvas_all_ratios ??= !isCommonRatio(value("aspect_ratio"));
    const swapKey = `swap-${++canvasPreviewSerial}`;
    function restoreLocalFields() {
        // Restore legacy hidden controls without removing their promotable sockets.
        for (let index = (node.inputs?.length ?? 0) - 1; index >= 0; index--) {
            const input = node.inputs[index];
            if (!["megapixels", "custom_width", "custom_height"].includes(input.name) || input.link != null) continue;
            const item = widget(input.name);
            if (!item || !String(item.type).startsWith("converted-widget")) continue;
            item.type = "number";
            if (item.origComputeSize) item.computeSize = item.origComputeSize;
            else delete item.computeSize;
            if (item.origSerializeValue) item.serializeValue = item.origSerializeValue;
            else delete item.serializeValue;
            item.hidden = false;
            input.alwaysVisible = false;
        }
        for (const [name, fallback] of [["megapixels", 1], ["custom_width", 1024], ["custom_height", 1024]]) {
            const item = widget(name);
            if (item.value == null || !Number.isFinite(Number(item.value))) item.value = fallback;
        }
        widget("custom_width").label = "width";
        widget("custom_height").label = "height";
        widget("manual_size").label = "Ручной размер";
    }
    function refresh() {
        restoreLocalFields();
        ensureCanvasInputs(node);
        if (node.properties.yp_canvas_all_ratios == null) {
            node.properties.yp_canvas_all_ratios = !isCommonRatio(value("aspect_ratio"));
            if (widget("all_formats")) widget("all_formats").value = node.properties.yp_canvas_all_ratios;
        }
        const showAll = canvasInputValue(node, "all_formats");
        if (showAll != null && showAll !== node.properties.yp_canvas_all_ratios) {
            node.properties.yp_canvas_all_ratios = !!showAll;
            const ratio = canvasInputValue(node, "aspect_ratio");
            if (!showAll && ratio != null && !isCommonRatio(ratio)) writeCanvasInputs(node, { aspect_ratio: "Custom" });
        }
        const ratios = node.properties.yp_canvas_all_ratios ? allRatios : commonRatios;
        const currentRatios = widget("aspect_ratio").options.values;
        if (!Array.isArray(currentRatios) || currentRatios.length !== ratios.length
            || currentRatios.some((ratio, index) => ratio !== ratios[index]))
            widget("aspect_ratio").options.values = ratios;
        const toggle = widget("all_formats");
        if (toggle && !node.inputs?.some((input) => input.name === "all_formats" && input.link != null))
            toggle.value = !!node.properties.yp_canvas_all_ratios;
        const resolved = Object.fromEntries(names.map((name) => [name, canvasInputValue(node, name)]));
        inputSignature = JSON.stringify(resolved);
        const custom = resolved.aspect_ratio === "Custom" || resolved.manual_size === true;
        if (!node.inputs?.some((input) => ["manual_size", "aspect_ratio"].includes(input.name) && input.link != null))
            widget("manual_size").value = custom;
        widget("megapixels").disabled = custom;
        widget("custom_width").disabled = !custom;
        widget("custom_height").disabled = !custom;
        const inputLinked = (name) => node.inputs?.some((input) => input.name === name && input.link != null);
        const sizeInputs = ["aspect_ratio", "manual_size", "multiple",
            ...(custom ? ["custom_width", "custom_height"] : ["megapixels"])];
        const linked = sizeInputs.some((name) => resolved[name] == null);
        const batchLinked = inputLinked("batch_size");
        const size = linked ? executed : canvasResolution(custom ? "Custom" : resolved.aspect_ratio, resolved.megapixels,
            resolved.multiple, resolved.custom_width, resolved.custom_height);
        if (size) {
            if (!custom) {
                widget("custom_width").value = size.width;
                widget("custom_height").value = size.height;
            }
            dimensions = `${size.width} × ${size.height}`;
            const batch = resolved.batch_size ?? executed?.batch;
            area = `${(size.width * size.height / 1048576).toFixed(2)} MP`
                + (batch == null ? "" : ` · ${batch} шт.`);
        } else {
            dimensions = "Размер после запуска";
            area = "";
        }
        hint = linked ? (executed ? "По последнему запуску" : "Размер задан подключёнными входами")
            : (custom ? "Ручной размер · с округлением" : "1 MP = 1024 × 1024")
                + (batchLinked && resolved.batch_size == null && !executed ? " · количество по входу" : "");
        const preview = widget("resolution_preview");
        const summaryText = [dimensions, area].filter(Boolean).join(" · ");
        summary.value = summaryText;
        updateCanvasPreviewHosts(node, summaryText, null, "resolution_summary");
        if (preview) {
            const formatName = linked ? executed?.aspect_ratio : custom ? "Custom" : resolved.aspect_ratio;
            const text = [dimensions, area, formatName, size ? "" : hint].filter(Boolean).join("\n");
            preview.label = "Визуализация размера";
            setCanvasPreviewText(preview, text);
            styleCanvasPreview(preview, size);
            updateCanvasPreviewHosts(node, text, size);
        }
        node.setDirtyCanvas(true, true);
        wireCanvasButton(node, swapSides, swapKey);
    }
    for (const name of names) {
        const item = widget(name);
        if (!item) continue;
        const callback = item.callback;
        item.callback = function (...args) {
            const result = callback?.apply(this, args);
            const ratio = widget("aspect_ratio");
            if (name === "manual_size") {
                if (item.value) {
                    if (ratio.value !== "Custom") node.properties.yp_canvas_ratio = ratio.value;
                    ratio.value = "Custom";
                } else {
                    ratio.value = node.properties.yp_canvas_ratio || "1:1 (Square)";
                }
            } else if (name === "aspect_ratio") {
                widget("manual_size").value = ratio.value === "Custom";
                if (ratio.value !== "Custom") node.properties.yp_canvas_ratio = ratio.value;
            }
            if (!isCommonRatio(ratio.value)) {
                node.properties.yp_canvas_all_ratios = true;
                const formats = widget("all_formats");
                if (formats && !node.inputs?.some((input) => input.name === "all_formats" && input.link != null)) formats.value = true;
            }
            executed = null;
            refresh();
            return result;
        };
    }
    if (!widget("all_formats")) node.addWidget("toggle", "all_formats", false, () => {}, { serialize: false });
    const formatsWidget = widget("all_formats");
    formatsWidget.label = "Все форматы";
    formatsWidget.value = !!node.properties.yp_canvas_all_ratios;
    formatsWidget.options ??= {};
    Object.assign(formatsWidget.options, { serialize: false, on: "Все", off: "Основные" });
    formatsWidget.callback = (enabled) => {
        node.graph?.beforeChange?.();
        formatsWidget.value = !!enabled;
        node.properties.yp_canvas_all_ratios = !!enabled;
        const ratio = canvasInputValue(node, "aspect_ratio");
        if (!enabled && ratio != null && !isCommonRatio(ratio)) {
            // Keep the current dimensions when hiding the selected rare ratio.
            writeCanvasInputs(node, { aspect_ratio: "Custom" });
            executed = null;
        }
        refresh();
        node.graph?.afterChange?.();
    };
    function swapSides() {
        const ratio = canvasInputValue(node, "aspect_ratio");
        if (ratio == null) return;
        if (ratio === "Custom" || canvasInputValue(node, "manual_size") === true) {
            const width = canvasInputValue(node, "custom_width"), height = canvasInputValue(node, "custom_height");
            if (width == null || height == null || !writeCanvasInputs(node, { custom_width: height, custom_height: width })) return;
        } else {
            const flipped = flippedRatio(ratio, allRatios);
            if (!writeCanvasInputs(node, { aspect_ratio: flipped })) return;
            node.properties.yp_canvas_ratio = flipped;
        }
        executed = null;
        refresh();
    }
    const oldSwap = widget("swap_sides");
    if (oldSwap) node.widgets.splice(node.widgets.indexOf(oldSwap), 1);
    node.addWidget("button", "swap_sides", false, swapSides, { serialize: false, "data-yp-latent-swap": swapKey });
    widget("swap_sides").label = "Поменять стороны ↔";
    canvasButtonActions.set(swapKey, swapSides);
    // UI-only controls do not participate in backend input serialization.
    const formats = widget("all_formats");
    node.widgets.splice(node.widgets.indexOf(formats), 1);
    node.widgets.splice(node.widgets.indexOf(widget("aspect_ratio")) + 1, 0, formats);
    const preview = widget("resolution_preview");
    node.widgets.splice(node.widgets.indexOf(preview), 1);
    node.widgets.push(preview);
    node.widgets.splice(node.widgets.indexOf(summary), 1);
    node.widgets.splice(node.widgets.indexOf(widget("swap_sides")), 0, summary);
    const timer = setInterval(() => {
        if (!node.graph) return;
        const signature = JSON.stringify(Object.fromEntries(names.map((name) => [name, canvasInputValue(node, name)])));
        if (signature !== inputSignature) refresh();
        styleRenderedCanvasPreviews();
    }, 150);
    node._ypLatentCanvas = { refresh, dispose() { clearInterval(timer); canvasButtonActions.delete(swapKey); }, onExecuted(result) {
        executed = result?.yp_latent_resolution?.[0] ?? null;
        refresh();
    } };
    refresh();
    const minimum = node.computeSize();
    node.setSize([Math.max(320, node.size[0]), Math.max(minimum[1], node.size[1])]);
}

app.registerExtension({
    name: "YP.Utils.LatentCanvas",
    beforeRegisterNodeDef(nodeType, data) {
        if (data.name !== "YP_LatentCanvas") return;
        const created = nodeType.prototype.onNodeCreated;
        const configured = nodeType.prototype.onConfigure;
        const executed = nodeType.prototype.onExecuted;
        const connected = nodeType.prototype.onConnectionsChange;
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._ypLatentCanvas?.dispose();
            return removed?.apply(this, arguments);
        };
        nodeType.prototype.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            setupCanvas(this);
            return result;
        };
        nodeType.prototype.onConfigure = function () {
            const result = configured?.apply(this, arguments);
            queueMicrotask(() => setupCanvas(this));
            return result;
        };
        nodeType.prototype.onExecuted = function (message) {
            const result = executed?.apply(this, arguments);
            this._ypLatentCanvas?.onExecuted(message);
            return result;
        };
        nodeType.prototype.onConnectionsChange = function () {
            const result = connected?.apply(this, arguments);
            queueMicrotask(() => this._ypLatentCanvas?.refresh());
            return result;
        };
    },
});
