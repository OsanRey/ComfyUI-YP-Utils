import { app } from "../../scripts/app.js";

const NODE_CLASS = "YP_StringFunctionPlus";
const MAX_PROMPTS = 24;
const TRIGGER_INDEX = MAX_PROMPTS + 1;
const TRIGGER_NAME = "lora_triggers";
const DISABLED_NAME = "disabled_rows";
const DEFAULT_ORDER = [
    ...Array.from({ length: MAX_PROMPTS }, (_, i) => i + 1),
    TRIGGER_INDEX,
];

const MOVE_MS = 165;
const MOVE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const promptNodes = new Set();
let mountObserver = null;
let mountPending = false;

function promptNumber(name) {
    if (name === TRIGGER_NAME) return TRIGGER_INDEX;
    const m = /^prompt_(\d+)$/.exec(String(name ?? ""));
    if (!m) return null;

    const n = Number(m[1]);
    return Number.isInteger(n) && n >= 1 && n <= MAX_PROMPTS ? n : null;
}

function promptName(index) {
    return index === TRIGGER_INDEX ? TRIGGER_NAME : `prompt_${index}`;
}

function getWidget(node, name) {
    return node.widgets?.find((w) => w?.name === name);
}

function disabledNames(node) {
    const raw = getWidget(node, DISABLED_NAME)?.value ??
        node.properties?.yp_disabled_rows ?? "";
    const disabled = new Set();
    for (const part of String(raw).split(",")) {
        const name = part.trim();
        if (promptNumber(name) !== null) disabled.add(name);
    }
    return disabled;
}

function setRowEnabled(node, promptIndex, enabled) {
    const disabled = disabledNames(node);
    const name = promptName(promptIndex);
    if (enabled) disabled.delete(name);
    else disabled.add(name);
    const value = [...disabled].join(",");
    node.properties ??= {};
    node.properties.yp_disabled_rows = value;
    const widget = getWidget(node, DISABLED_NAME);
    if (widget) widget.value = value;
    const record = initPromptPool(node).headers.get(promptIndex);
    if (record) updateToggleVisual(node, record);
    node.setDirtyCanvas?.(true, true);
    node.graph?.setDirtyCanvas?.(true, true);
    node.graph?.change?.();
}

function normalizeOrder(raw) {
    const result = [];
    const seen = new Set();

    for (const part of String(raw ?? "").split(",")) {
        const n = Number(part.trim());

        if (
            !Number.isInteger(n) ||
            n < 1 ||
            n > TRIGGER_INDEX ||
            seen.has(n)
        ) {
            continue;
        }

        seen.add(n);
        result.push(n);
    }

    for (const n of DEFAULT_ORDER) {
        if (!seen.has(n)) result.push(n);
    }

    return result;
}

function getOrder(node) {
    return normalizeOrder(
        node.properties?.yp_prompt_order ??
        DEFAULT_ORDER.join(",")
    );
}

function setOrder(node, order) {
    const normalized = normalizeOrder(order.join(","));

    node.properties ??= {};
    node.properties.yp_prompt_order =
        normalized.join(",");

    return normalized;
}

function getPromptCount(node, explicitCount = null) {
    const widget = getWidget(node, "prompt_count");
    const raw = explicitCount ?? widget?.value;

    return Math.max(
        1,
        Math.min(MAX_PROMPTS, Number(raw) || 1)
    );
}

function activePromptOrder(order, count) {
    let regularCount = 0;
    return order.filter((index) => {
        if (index === TRIGGER_INDEX) return true;
        return ++regularCount <= count;
    });
}

function inputPromptNumber(slot) {
    return promptNumber(slot?.name ?? slot?.widget?.name);
}

function graphLinkById(graph, id) {
    if (!graph || id == null) return null;

    const links = graph.links;

    // Current ComfyUI exposes a Map-like link view, not a native Map.
    if (typeof links?.get === "function") return links.get(id) ?? null;
    if (Array.isArray(links)) return links[id] ?? null;

    return links?.[id] ?? null;
}

function linkForSlotObject(node, slot) {
    if (!slot || slot.link == null) return null;
    return graphLinkById(node.graph, slot.link);
}

function initPromptPool(node) {
    if (node.__ypPromptPool) {
        const pool = node.__ypPromptPool;

        // configure() replaces input slot objects with deserialized ones.
        // Retain inactive capacity, but follow the live slots and their links.
        for (const widget of node.widgets ?? []) {
            const n = promptNumber(widget?.name);
            if (n !== null) pool.widgets.set(n, widget);
        }

        for (const slot of node.inputs ?? []) {
            const n = inputPromptNumber(slot);
            if (n !== null) pool.inputs.set(n, slot);
        }

        return pool;
    }

    const widgets = new Map();
    const inputs = new Map();

    for (const widget of node.widgets ?? []) {
        const n = promptNumber(widget?.name);
        if (n !== null) widgets.set(n, widget);
    }

    for (const slot of node.inputs ?? []) {
        const n = inputPromptNumber(slot);
        if (n !== null) inputs.set(n, slot);
    }

    node.__ypPromptPool = {
        widgets,
        inputs,
        headers: new Map(),
    };

    return node.__ypPromptPool;
}

function promptWidgetElement(widget) {
    const el = widget?.element ?? widget?.inputEl;
    return el instanceof HTMLElement ? el : null;
}

function ensureRowControlStyles() {
    if (document.getElementById("yp-prompt-row-controls")) return;
    const style = document.createElement("style");
    style.id = "yp-prompt-row-controls";
    style.textContent = `
        .yp-prompt-row textarea { scrollbar-width: thin; }
        @supports selector(::-webkit-scrollbar) {
            .yp-prompt-row textarea { scrollbar-width: auto; scrollbar-color: auto; }
            .yp-prompt-row textarea::-webkit-scrollbar { width: 3px; height: 3px; background: transparent; }
            .yp-prompt-row textarea::-webkit-scrollbar-track { background: transparent; }
            .yp-prompt-row textarea::-webkit-scrollbar-thumb { background: #80868c; border: 0; border-radius: 3px; }
            .yp-prompt-row textarea::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
        }
        .yp-prompt-grip, .yp-prompt-switch {
            box-sizing: border-box;
            transition: background-color 120ms, border-color 120ms, color 120ms;
        }
        .yp-prompt-grip {
            background: transparent;
            color: #9ca5ad;
        }
        .yp-prompt-grip rect { fill: rgba(140,150,160,.08); }
        .yp-prompt-grip:hover rect { fill: rgba(140,150,160,.2); }
        .yp-prompt-grip:hover {
            background: transparent;
            color: #d9e0e5;
        }
        .yp-prompt-switch { appearance: none; padding: 0; border: none; background: transparent; }
        .yp-prompt-switch rect { fill: #34383c; stroke: #60666c; }
        .yp-prompt-switch circle { fill: #929ba3; }
        .yp-prompt-switch[aria-checked="true"] rect { fill: #3f5552; stroke: #637e77; }
        .yp-prompt-switch[aria-checked="true"] circle { fill: #b2cbc2; }
        .yp-prompt-switch:hover rect { stroke: #a4b5b0; }
        .yp-prompt-grip:focus-visible, .yp-prompt-switch:focus-visible {
            outline: 1px solid #a4b5b0;
            outline-offset: 2px;
        }
    `;
    document.head.appendChild(style);
}

function makeHandleElement(promptIndex) {
    ensureRowControlStyles();
    const handle = document.createElement("button");

    handle.type = "button";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("width", "16");
    icon.setAttribute("height", "16");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.8");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.setAttribute("aria-hidden", "true");
    // Background and arrows scale as one drawing, independent of flex/font
    // rounding when ComfyUI resizes or zooms the DOM widget.
    Object.assign(icon.style, {
        position: "absolute", inset: "0", display: "block",
        width: "100%", height: "100%", pointerEvents: "none",
    });
    const frame = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    frame.setAttribute("width", "16");
    frame.setAttribute("height", "16");
    frame.setAttribute("rx", "3");
    frame.setAttribute("stroke", "none");
    icon.appendChild(frame);
    const arrows = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrows.setAttribute("d", "M8 7l4-4 4 4M12 3v6M8 17l4 4 4-4M12 15v6M9 12h6");
    arrows.setAttribute("transform", "translate(2.5 2.5) scale(0.4583333333)");
    icon.appendChild(arrows);
    handle.appendChild(icon);
    handle.className = "yp-prompt-grip";
    const label = promptIndex === TRIGGER_INDEX
        ? "LoRA triggers"
        : `prompt_${promptIndex}`;
    handle.title = `Move ${label}`;
    handle.setAttribute("aria-label", `Move ${label}`);

    Object.assign(handle.style, {
        position: "absolute",
        top: "22px",
        right: "1px",
        zIndex: "5",
        width: "16px",
        height: "16px",
        minWidth: "0",
        minHeight: "0",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "0",
        margin: "0",
        border: "none",
        borderRadius: "3px",
        font: "inherit",
        fontSize: "10px",
        lineHeight: "1",
        letterSpacing: "normal",
        cursor: "grab",
        touchAction: "none",
        userSelect: "none",
    });

    return handle;
}

function makeToggleElement(node, promptIndex) {
    ensureRowControlStyles();
    const checkbox = document.createElement("button");
    checkbox.type = "button";
    // Track and thumb share one coordinate system: no CSS border rounding.
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [key, value] of Object.entries({ viewBox: "0 0 8 14", width: "8", height: "14", "aria-hidden": "true" })) svg.setAttribute(key, value);
    Object.assign(svg.style, { display: "block", width: "8px", height: "14px", pointerEvents: "none", flexShrink: "0" });
    const track = document.createElementNS(ns, "rect");
    for (const [key, value] of Object.entries({ x: ".5", y: ".5", width: "7", height: "13", rx: "3.5", "stroke-width": "1" })) track.setAttribute(key, value);
    const thumb = document.createElementNS(ns, "circle");
    thumb.setAttribute("cx", "4");
    thumb.setAttribute("cy", "4");
    thumb.setAttribute("r", "2");
    svg.append(track, thumb);
    checkbox.appendChild(svg);
    checkbox.className = "yp-prompt-switch";
    checkbox.setAttribute("role", "switch");
    checkbox.setAttribute("aria-label", `Enable ${promptName(promptIndex)}`);
    checkbox.title = `Include ${promptName(promptIndex)} in prompt`;
    Object.assign(checkbox.style, {
        position: "absolute",
        top: "3.5px",
        right: "5px",
        zIndex: "5",
        width: "8px",
        height: "14px",
        minWidth: "0",
        minHeight: "0",
        margin: "0",
        cursor: "pointer",
    });
    for (const name of ["pointerdown", "mousedown", "click", "dblclick"]) {
        checkbox.addEventListener(name, (ev) => ev.stopPropagation());
    }
    checkbox.addEventListener("click", (ev) => {
        setRowEnabled(node, promptIndex, disabledNames(node).has(promptName(promptIndex)));
        ev.stopPropagation();
    });
    return checkbox;
}

function updateToggleVisual(node, record) {
    const enabled = !disabledNames(node).has(promptName(record.promptIndex));
    record.toggle.setAttribute("aria-checked", String(enabled));
    record.toggle.querySelector("circle")?.setAttribute("cy", enabled ? "4" : "10");
    record.toggle.title = `${enabled ? "Exclude" : "Include"} ${promptName(record.promptIndex)} ${enabled ? "from" : "in"} prompt`;
    if (record.row) record.row.style.opacity = enabled ? "" : "0.55";
}

const MIN_ROW_HEIGHT = 38;

function applyRowHeight(row, height) {
    if (!Number.isFinite(height) || height <= 0) return;
    const px = Math.max(MIN_ROW_HEIGHT, height) + "px";
    const compact = height < 60;
    Object.assign(row.style, { height: px, minHeight: px, maxHeight: px,
        flex: "0 0 " + px, paddingBottom: "2px", paddingRight: compact ? "58px" : "24px" });
    const controls = row.querySelector(".yp-field-controls");
    if (controls) Object.assign(controls.style, {
        flexDirection: compact ? "row" : "column", width: compact ? "54px" : "20px",
        gap: compact ? "2px" : "4px",
    });
    const editor = row.querySelector("textarea");
    if (!editor) return;
    for (let box = editor.parentElement; box && box !== row; box = box.parentElement) {
        Object.assign(box.style, { minHeight: "0", maxHeight: "100%", boxSizing: "border-box" });
    }
    const label = row.querySelector("label");
    const stacked = compact && label;
    if (label) Object.assign(label.style, {
        top: stacked ? "2px" : "", bottom: stacked ? "auto" : "",
        transform: stacked ? "none" : "", lineHeight: stacked ? "12px" : "",
    });
    Object.assign(editor.style, { minHeight: "0", maxHeight: "100%", flexShrink: "1",
        boxSizing: "border-box", overflowY: "auto", paddingBlock: compact ? "0" : "",
        // A border stays outside the scrolling viewport, even on the last line.
        borderTop: stacked ? "15px solid transparent" : "",
        lineHeight: compact ? "15px" : "",
    });
}

function makeHeightGrip(node, record) {
    const grip = document.createElement("span");
    grip.textContent = "↕";
    grip.title = "Drag to resize this field";
    Object.assign(grip.style, {
        cursor: "ns-resize", touchAction: "none", userSelect: "none",
        width: "18px", textAlign: "center", lineHeight: "16px",
    });
    let drag = null;
    grip.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || drag || !record.row?.offsetHeight) return;
        ev.preventDefault();
        ev.stopPropagation();
        const height = record.row.offsetHeight;
        drag = { id: ev.pointerId, y: ev.clientY, height, nodeHeight: node.size[1],
            scale: record.row.getBoundingClientRect().height / height || 1 };
        grip.setPointerCapture(ev.pointerId);
        node.graph?.beforeChange?.();
        const heights = node.properties.yp_row_heights ??= {};
        const rows = [...initPromptPool(node).headers.values()]
            .filter(item => item.row?.offsetHeight)
            .map(item => [item, item.row.offsetHeight]);
        for (const [item, current] of rows) {
            heights[item.promptIndex] = current;
            applyRowHeight(item.row, current);
        }
    });
    grip.addEventListener("pointermove", (ev) => {
        if (drag?.id !== ev.pointerId || !record.row) return;
        ev.stopPropagation();
        const height = Math.max(MIN_ROW_HEIGHT, Math.round(drag.height + (ev.clientY - drag.y) / drag.scale));
        node.properties.yp_row_heights[record.promptIndex] = height;
        applyRowHeight(record.row, height);
        node.setSize?.([node.size[0], drag.nodeHeight + height - drag.height]);
        node.setDirtyCanvas?.(true, true);
    });
    const finish = (ev) => {
        if (drag?.id !== ev.pointerId) return;
        drag = null;
        ev.stopPropagation();
        node.graph?.afterChange?.();
    };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) grip.addEventListener(event, finish);
    for (const event of ["mousedown", "click", "dblclick"]) grip.addEventListener(event, ev => ev.stopPropagation());
    return grip;
}

function ensureHandle(node, promptIndex) {
    const pool = initPromptPool(node);

    if (pool.headers.has(promptIndex)) {
        return pool.headers.get(promptIndex);
    }

    const record = {
        promptIndex,
        handle: makeHandleElement(promptIndex),
        toggle: makeToggleElement(node, promptIndex),
        row: null,
    };
    const controls = document.createElement("div");
    controls.className = "yp-field-controls";
    Object.assign(controls.style, {
        position: "absolute", top: "4px", right: "0",
        width: "20px", display: "flex", flexDirection: "column",
        alignItems: "center", gap: "4px", zIndex: "5",
    });
    for (const control of [record.toggle, record.handle, makeHeightGrip(node, record)]) {
        Object.assign(control.style, {
            position: "relative", top: "auto", right: "auto", flexShrink: "0",
        });
        controls.appendChild(control);
    }
    record.controls = controls;

    pool.headers.set(promptIndex, record);
    installDragHandlers(node, record);

    return record;
}

function baseWidgets(node) {
    return (node.widgets ?? []).filter(
        (widget) => promptNumber(widget?.name) === null
    );
}

function baseInputs(node) {
    return (node.inputs ?? []).filter(
        (slot) => inputPromptNumber(slot) === null
    );
}

function ensureClipInput(node) {
    if (node.inputs?.some((slot) => slot?.name === "clip")) return;
    node.addInput?.("clip", "CLIP");
}

function ensureDisabledWidget(node, info = null) {
    let widget = getWidget(node, DISABLED_NAME);
    if (!widget) {
        widget = node.addWidget?.("text", DISABLED_NAME, "", null, { hidden: true });
    }
    if (!widget) return;
    const saved = info?.properties?.yp_disabled_rows ?? node.properties?.yp_disabled_rows;
    if (saved !== undefined) widget.value = saved;
    widget.hidden = true;
    widget.options ??= {};
    widget.options.hidden = true;
}

function ensureTriggerInput(node) {
    if (node.inputs?.some((slot) => slot?.name === TRIGGER_NAME)) return;
    node.addInput?.(TRIGGER_NAME, "STRING");
}

function ensureConditioningOutput(node) {
    if (node.outputs?.some((slot) => slot?.name === "conditioning")) return;
    node.addOutput?.("conditioning", "CONDITIONING");
}

function highestConnectedPosition(node, order) {
    const pool = initPromptPool(node);
    let highest = 0;

    for (let pos = 0; pos < order.length; pos++) {
        if (order[pos] === TRIGGER_INDEX) continue;
        const slot = pool.inputs.get(order[pos]);

        if (slot?.link != null) {
            highest = Math.max(
                highest,
                order.slice(0, pos + 1).filter((n) => n !== TRIGGER_INDEX).length
            );
        }
    }

    return highest;
}

function effectivePromptCount(node, requestedCount) {
    const order = getOrder(node);
    const connectedCount = highestConnectedPosition(node, order);

    const effective = Math.max(
        requestedCount,
        connectedCount
    );

    if (effective !== requestedCount) {
        const widget = getWidget(node, "prompt_count");

        if (widget) {
            widget.value = effective;
        }
    }

    return Math.min(MAX_PROMPTS, effective);
}

function syncInputArray(node, activeOrder) {
    const pool = initPromptPool(node);
    const base = baseInputs(node);

    // Preserve live links before changing positional slot indices.
    const linkByInput = new Map();

    for (const slot of node.inputs) {
        const link = linkForSlotObject(node, slot);
        if (link) linkByInput.set(slot, link);
    }

    for (const [n, slot] of pool.inputs) {
        slot.hidden = !activeOrder.includes(n);
    }

    const activeSlots = activeOrder
        .map((n) => pool.inputs.get(n))
        .filter(Boolean);

    // Static controls first, then only the physically active prompt inputs.
    node.inputs.splice(
        0,
        node.inputs.length,
        ...base,
        ...activeSlots
    );

    // Store-backed endpoints reject moves onto occupied inputs. Park all
    // moving links in unused indices first, then assign their final indices.
    // Include static inputs (CLIP, controls), whose indices can also change.
    const moves = [...linkByInput].flatMap(([slot, link]) => {
        const index = node.inputs.indexOf(slot);
        return index >= 0 && index !== link.target_slot ? [{ link, index }] : [];
    });
    const links = node.graph?.links;
    const allLinks = typeof links?.values === "function"
        ? [...links.values()] : Object.values(links ?? {});
    let parking = Math.max(node.inputs.length, ...allLinks.map((link) =>
        Number(link?.target_slot) || 0)) + 1;
    for (const { link } of moves) link.target_slot = parking++;
    for (const { link, index } of moves) link.target_slot = index;
}

function syncWidgetArray(node, activeOrder) {
    const pool = initPromptPool(node);
    const base = baseWidgets(node);

    const blocks = [];

    for (const promptIndex of activeOrder) {
        const widget = pool.widgets.get(promptIndex);

        if (!widget) continue;

        widget.hidden = false;
        widget.options ??= {};
        widget.options.hidden = false;

        blocks.push(widget);
    }

    // Mark inactive pooled widgets hidden even though they are physically
    // removed from node.widgets. This also keeps Vue/legacy state coherent.
    const activeSet = new Set(activeOrder);

    for (const [n, widget] of pool.widgets) {
        if (activeSet.has(n)) continue;

        widget.hidden = true;
        widget.options ??= {};
        widget.options.hidden = true;
    }

    // API prompt key order follows the same active widget order.
    node.widgets.splice(
        0,
        node.widgets.length,
        ...base,
        ...blocks
    );

    // Keep the socket and value for saved workflows, hide only the editor.
    const trigger = pool.widgets.get(TRIGGER_INDEX);
    if (trigger && node.properties?.yp_hide_lora_row) {
        trigger.hidden = true;
        trigger.options.hidden = true;
    }
}

function fitHeight(node) {
    try {
        const size = node.computeSize?.();

        if (
            Array.isArray(size) &&
            node.setSize &&
            node.size
        ) {
            node.setSize([
                Math.max(node.size[0], size[0] ?? node.size[0]),
                size[1] ?? node.size[1],
            ]);
        }
    } catch (_) {}

    node.setDirtyCanvas?.(true, true);
    node.graph?.setDirtyCanvas?.(true, true);
}

function snapshotPromptValues(node) {
    const pool = initPromptPool(node);
    const result = {};
    const active = new Set(activePromptOrder(getOrder(node), getPromptCount(node)));

    for (const [n, widget] of pool.widgets) {
        if (active.has(n) || widget?.value) {
            result[promptName(n)] = widget?.value ?? "";
        }
    }

    return result;
}

function restoreNamedPromptValues(node, info) {
    const pool = initPromptPool(node);

    const saved =
        info?.properties?.yp_prompt_values ??
        node.properties?.yp_prompt_values;

    if (!saved || typeof saved !== "object") return;
    const legacyDense = Object.keys(saved).filter(
        (name) => /^prompt_(?:[1-9]|1\d|2[0-4])$/.test(name)
    ).length === MAX_PROMPTS;

    for (let i = 1; i <= MAX_PROMPTS; i++) {
        const name = `prompt_${i}`;

        if (!(name in saved)) continue;
        if (legacyDense && name in (info?.widgets_values_named ?? {})) continue;

        const widget = pool.widgets.get(i);
        if (!widget) continue;

        widget.value = saved[name] ?? "";
    }

    if (TRIGGER_NAME in saved) {
        const widget = pool.widgets.get(TRIGGER_INDEX);
        if (widget) widget.value = saved[TRIGGER_NAME] ?? "";
    }
}

function mountHandles(node) {
    const pool = initPromptPool(node);
    const active = new Set(activePromptOrder(getOrder(node), getPromptCount(node)));
    const visibleGraph = app.canvas?.subgraph ?? app.canvas?.graph;
    const inView =
        node.graph === visibleGraph &&
        node.graph?.getNodeById?.(node.id) === node;
    const root = inView
        ? [...document.querySelectorAll(".lg-node[data-node-id]")]
            .find((el) => el.dataset.nodeId === String(node.id))
        : null;
    const rows = new Map();

    if (root) {
        for (const row of root.querySelectorAll('[data-testid="node-widget"]')) {
            const field = row.querySelector(`[node-type="${NODE_CLASS}"]`);
            const n = promptNumber(field?.querySelector("label")?.textContent?.trim());
            if (n !== null) rows.set(n, row);
        }
    } else if (inView) {
        // Legacy renderer mounts the original DOMWidget textarea directly.
        for (const n of active) {
            const el = promptWidgetElement(pool.widgets.get(n));
            if (el?.isConnected && el.parentElement) rows.set(n, el.parentElement);
        }
    }

    for (const [n, record] of pool.headers) {
        const row = active.has(n) && !(n === TRIGGER_INDEX && node.properties?.yp_hide_lora_row)
            ? rows.get(n) : null;
        if (!row) {
            record.controls.remove();
            record.row = null;
            continue;
        }
        if (record.row !== row || record.controls.parentElement !== row) {
            row.style.position = "relative";
            row.style.overflow = "visible";
            // Reserve a column outside the text editor and its copy button.
            row.style.paddingRight = "24px";
            row.style.boxSizing = "border-box";
            row.appendChild(record.controls);
            row.classList.add("yp-prompt-row");
            record.row = row;
        }
        applyRowHeight(row, node.properties?.yp_row_heights?.[n]);
        updateToggleVisual(node, record);
    }
}

function scheduleMount() {
    if (mountPending) return;
    mountPending = true;
    requestAnimationFrame(() => {
        mountPending = false;
        for (const node of promptNodes) mountHandles(node);
    });
}

function watchNodeMount(node) {
    promptNodes.add(node);
    if (!mountObserver) {
        mountObserver = new MutationObserver(scheduleMount);
        mountObserver.observe(document.body, { childList: true, subtree: true });
    }
    scheduleMount();
}

function blockElement(node, promptIndex) {
    return initPromptPool(node).headers.get(promptIndex)?.row ?? null;
}

function blockRect(node, promptIndex) {
    const el = blockElement(node, promptIndex);
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect();
    return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
    };
}

function setBlockTransform(node, promptIndex, dy, transition = null, scale = 1) {
    const el = blockElement(node, promptIndex);
    if (!el) return;
    if (transition !== null) el.style.transition = transition;
    el.style.translate = `0 ${dy}px`;
    el.style.scale = String(scale);
}

function setBlockVisual(node, promptIndex, props) {
    const el = blockElement(node, promptIndex);
    if (!el) return;
    for (const [key, value] of Object.entries(props)) {
        el.style[key] = value;
    }
}

function movedArray(array, fromIndex, toIndex) {
    const copy = [...array];
    const [item] = copy.splice(fromIndex, 1);
    copy.splice(toIndex, 0, item);
    return copy;
}

function calculateTarget(state, clientY) {
    const rawScreenDy = clientY - state.startY;
    const draggedRect = state.rects[state.fromIndex];

    const desiredTop =
        draggedRect.top +
        rawScreenDy;

    const minTop = state.rects[0].top;
    const maxTop =
        state.rects[state.rects.length - 1].bottom -
        draggedRect.height;

    const clampedTop = Math.max(
        minTop,
        Math.min(maxTop, desiredTop)
    );

    const screenDy =
        clampedTop -
        draggedRect.top;

    // Target zones are the gaps between rows, not the destination row's
    // centre. This makes the very last position reachable from either side.
    const draggedCenter =
        clampedTop +
        draggedRect.height / 2;

    let target = 0;

    for (let i = 0; i < state.rects.length - 1; i++) {
        const boundary =
            (
                state.rects[i].bottom +
                state.rects[i + 1].top
            ) / 2;

        if (draggedCenter >= boundary) {
            target = i + 1;
        }
    }

    return {
        target,
        localDy: screenDy / state.scaleY,
    };
}

function previewDrag(state, clientY) {
    const {
        target,
        localDy,
    } = calculateTarget(state, clientY);

    state.targetIndex = target;

    const preview = movedArray(
        state.active,
        state.fromIndex,
        target
    );

    for (let i = 0; i < state.active.length; i++) {
        const promptIndex = state.active[i];

        if (i === state.fromIndex) {
            setBlockTransform(
                state.node,
                promptIndex,
                localDy,
                "none",
                1.012
            );
            continue;
        }

        const newIndex = preview.indexOf(promptIndex);

        const screenShift =
            state.rects[newIndex].top -
            state.rects[i].top;

        const localShift =
            screenShift / state.scaleY;

        setBlockTransform(
            state.node,
            promptIndex,
            localShift,
            `translate ${MOVE_MS}ms ${MOVE_EASE}`
        );
    }
}

function clearDragVisuals(state) {
    if (!state) return;

    for (const promptIndex of state.active) {
        setBlockVisual(
            state.node,
            promptIndex,
            {
                transition: "none",
                translate: "",
                scale: "",
                opacity: "",
                boxShadow: "",
                zIndex: "",
                willChange: "",
            }
        );
    }

    state.handle.style.cursor = "grab";
    state.handle.style.opacity = "";

    requestAnimationFrame(() => {
        for (const promptIndex of state.active) {
            setBlockVisual(
                state.node,
                promptIndex,
                { transition: "" }
            );
        }
    });
    for (const promptIndex of state.active) {
        const record = initPromptPool(state.node).headers.get(promptIndex);
        if (record) updateToggleVisual(state.node, record);
    }
}

function finishDrag(node, state, cancelled = false) {
    if (
        !state ||
        node.__ypPromptDrag !== state
    ) {
        return;
    }

    node.__ypPromptDrag = null;

    try {
        if (
            state.handle.hasPointerCapture?.(
                state.pointerId
            )
        ) {
            state.handle.releasePointerCapture(
                state.pointerId
            );
        }
    } catch (_) {}

    const toIndex = cancelled
        ? state.fromIndex
        : state.targetIndex;

    const finalActive = movedArray(
        state.active,
        state.fromIndex,
        toIndex
    );

    for (let i = 0; i < state.active.length; i++) {
        const promptIndex = state.active[i];
        const finalIndex = finalActive.indexOf(promptIndex);

        const screenShift =
            state.rects[finalIndex].top -
            state.rects[i].top;

        const localShift =
            screenShift / state.scaleY;

        setBlockTransform(
            node,
            promptIndex,
            localShift,
            `translate ${MOVE_MS}ms ${MOVE_EASE}, scale ${MOVE_MS}ms ${MOVE_EASE}`,
            i === state.fromIndex ? 1.01 : 1
        );
    }

    window.setTimeout(() => {
        if (
            !cancelled &&
            toIndex !== state.fromIndex
        ) {
            const current = getOrder(node);
            const activeSet = new Set(state.active);
            let visibleIndex = 0;
            const nextOrder = current.map((n) => activeSet.has(n)
                ? finalActive[visibleIndex++] : n);

            for (const promptIndex of state.active) {
                setBlockVisual(
                    node,
                    promptIndex,
                    {
                        transition: "none",
                        translate: "",
                        scale: "",
                    }
                );
            }

            setOrder(node, nextOrder);
            applyPromptLayout(node);
        }

        clearDragVisuals(state);
    }, MOVE_MS);
}

function startDrag(node, record, ev) {
    if (ev.button !== 0) return;
    if (node.__ypPromptDrag) return;

    const active = activePromptOrder(getOrder(node), getPromptCount(node))
        .filter((n) => !(n === TRIGGER_INDEX && node.properties?.yp_hide_lora_row));

    const fromIndex =
        active.indexOf(record.promptIndex);

    if (fromIndex < 0) return;

    const rects = active.map(
        (n) => blockRect(node, n)
    );

    if (
        rects.some(
            (r) =>
                !r ||
                !Number.isFinite(r.top) ||
                r.height <= 0
        )
    ) {
        return;
    }

    const row = blockElement(node, record.promptIndex);
    const rowRect = row?.getBoundingClientRect();

    const scaleY =
        Math.max(
            0.01,
            (rowRect?.height || 1) /
                (row?.offsetHeight || 1)
        );

    const state = {
        node,
        pointerId: ev.pointerId,
        handle: record.handle,
        active,
        fromIndex,
        targetIndex: fromIndex,
        startY: ev.clientY,
        rects,
        scaleY,
    };

    node.__ypPromptDrag = state;

    for (const n of active) {
        setBlockVisual(
            node,
            n,
            { willChange: "transform" }
        );
    }

    setBlockVisual(
        node,
        record.promptIndex,
        {
            zIndex: "20",
            opacity: "0.97",
            boxShadow: "0 8px 22px rgba(0,0,0,0.30)",
        }
    );

    record.handle.style.cursor = "grabbing";
    record.handle.style.opacity = "0.84";

    try {
        record.handle.setPointerCapture?.(
            ev.pointerId
        );
    } catch (_) {}

    ev.preventDefault();
    ev.stopPropagation();
}

function installDragHandlers(node, record) {
    const { handle } = record;

    handle.addEventListener(
        "pointerdown",
        (ev) => startDrag(node, record, ev)
    );

    handle.addEventListener(
        "pointermove",
        (ev) => {
            const state = node.__ypPromptDrag;

            if (
                !state ||
                state.pointerId !== ev.pointerId
            ) {
                return;
            }

            if ((ev.buttons & 1) === 0) {
                finishDrag(node, state, false);
                return;
            }

            previewDrag(state, ev.clientY);

            ev.preventDefault();
            ev.stopPropagation();
        }
    );

    handle.addEventListener(
        "pointerup",
        (ev) => {
            const state = node.__ypPromptDrag;

            if (
                !state ||
                state.pointerId !== ev.pointerId
            ) {
                return;
            }

            finishDrag(node, state, false);

            ev.preventDefault();
            ev.stopPropagation();
        }
    );

    handle.addEventListener(
        "pointercancel",
        (ev) => {
            const state = node.__ypPromptDrag;

            if (
                !state ||
                state.pointerId !== ev.pointerId
            ) {
                return;
            }

            finishDrag(node, state, true);

            ev.preventDefault();
            ev.stopPropagation();
        }
    );

    handle.addEventListener(
        "lostpointercapture",
        () => {
            const state = node.__ypPromptDrag;
            if (!state) return;

            finishDrag(node, state, false);
        }
    );

    for (const name of ["mousedown", "click", "dblclick"]) {
        handle.addEventListener(
            name,
            (ev) => ev.stopPropagation()
        );
    }
}

function applyPromptLayout(
    node,
    explicitCount = null
) {
    initPromptPool(node);

    const requested = getPromptCount(
        node,
        explicitCount
    );

    const count = effectivePromptCount(
        node,
        requested
    );

    const order = getOrder(node);
    const activeOrder = activePromptOrder(order, count);

    for (const n of activeOrder) ensureHandle(node, n);

    // Physically remove inactive prompt widgets and input slots from the
    // runtime node. Therefore Subgraph Fields and workflow/PNG metadata see
    // only the active prompts, not the 24-slot capacity.
    syncWidgetArray(node, activeOrder);
    syncInputArray(node, activeOrder);
    watchNodeMount(node);

    requestAnimationFrame(() => {
        fitHeight(node);
    });
}

function hookPromptCount(node) {
    const widget = getWidget(node, "prompt_count");

    if (!widget || widget.__ypCountHooked) return;

    widget.__ypCountHooked = true;
    const originalCallback = widget.callback;

    widget.callback = function (...args) {
        const fresh = Number(args?.[0]);
        const result =
            originalCallback?.apply(this, args);

        if (Number.isFinite(fresh)) {
            applyPromptLayout(node, fresh);

            requestAnimationFrame(
                () => applyPromptLayout(node, fresh)
            );
        } else {
            setTimeout(
                () => applyPromptLayout(node),
                0
            );
        }

        return result;
    };
}

function restoreSavedOrder(node, info = null) {
    const candidate =
        info?.properties?.yp_prompt_order ??
        node.properties?.yp_prompt_order ??
        DEFAULT_ORDER.join(",");

    setOrder(
        node,
        normalizeOrder(candidate)
    );
}

function setupNode(node, info = null) {
    ensureClipInput(node);
    ensureDisabledWidget(node, info);
    ensureTriggerInput(node);
    ensureConditioningOutput(node);
    initPromptPool(node);
    hookPromptCount(node);
    restoreSavedOrder(node, info);

    if (info) {
        restoreNamedPromptValues(node, info);
    }

    applyPromptLayout(node);
}

function exposePrompt(host, source, widget) {
    const graph = host.subgraph;
    if (!graph || source.graph !== graph) return false;
    const slot = source.getSlotFromWidget?.(widget) ?? source.inputs?.find((input) =>
        input.widget?.name === widget.name || input.name === widget.name);
    // Never replace an existing wire or a field already exposed at the boundary.
    if (!slot || slot.link != null) return false;
    const used = new Set((graph.inputs ?? []).map((input) => input.name));
    let name = widget.name;
    for (let suffix = 2; used.has(name); suffix++) name = `${widget.name}_${suffix}`;
    graph.beforeChange?.();
    try {
        const boundary = graph.addInput(name, String(slot.type ?? "STRING"));
        boundary.label = widget.label ?? slot.label ?? widget.name;
        if (!boundary.connect(slot, source)) {
            graph.removeInput(boundary);
            return false;
        }
        const outer = host.inputs?.find((input) => input._subgraphSlot === boundary);
        if (outer) outer.label = boundary.label;
        host.expandToFitContent?.();
        host.setDirtyCanvas?.(true, true);
        graph.change?.();
        return true;
    } finally {
        graph.afterChange?.();
    }
}

function promptExposureMenu(host) {
    if (!host?.subgraph?.addInput) return [];
    const sources = [...(host.subgraph.nodes ?? host.subgraph._nodes ?? [])]
        .filter((node) => (node.comfyClass ?? node.type) === NODE_CLASS);
    const options = [];
    for (const source of sources) {
        for (const widget of source.widgets ?? []) {
            if (promptNumber(widget.name) === null || widget.hidden || widget.options?.hidden) continue;
            const slot = source.getSlotFromWidget?.(widget) ?? source.inputs?.find((input) =>
                input.widget?.name === widget.name || input.name === widget.name);
            options.push({
                content: `${sources.length > 1 ? `${source.title ?? "String Function +"} #${source.id} · ` : ""}${widget.label ?? widget.name}${slot?.link != null ? " — подключено" : ""}`,
                disabled: !slot || slot.link != null,
                callback: () => exposePrompt(host, source, widget),
            });
        }
    }
    // The Vue menu converter requires has_submenu; LiteGraph alone also
    // accepts submenu.options, which otherwise becomes an inert Vue item.
    return options.length ? [{ content: "Поля String Function + → на субграф", has_submenu: true, submenu: { options } }] : [];
}

app.registerExtension({
    name: "YP.Utils.StringFunctionPlus.ActiveOnly",

    getNodeMenuItems(node) {
        if ((node?.comfyClass ?? node?.type) === NODE_CLASS) {
            return [{
                content: node.properties?.yp_hide_lora_row ? "Показать поле LoRA" : "Скрыть поле LoRA",
                callback: () => {
                    node.graph?.beforeChange?.();
                    node.properties ??= {};
                    node.properties.yp_hide_lora_row = !node.properties.yp_hide_lora_row;
                    applyPromptLayout(node);
                    node.graph?.afterChange?.();
                },
            }];
        }
        return promptExposureMenu(node);
    },

    async beforeRegisterNodeDef(
        nodeType,
        nodeData
    ) {
        if (nodeData.name !== NODE_CLASS) return;

        const originalCreated =
            nodeType.prototype.onNodeCreated;

        nodeType.prototype.onNodeCreated =
            function () {
                originalCreated?.apply(
                    this,
                    arguments
                );

                queueMicrotask(
                    () => setupNode(this)
                );
            };

        const originalConfigure =
            nodeType.prototype.onConfigure;

        nodeType.prototype.onConfigure =
            function (info) {
                originalConfigure?.apply(
                    this,
                    arguments
                );

                // Subgraph multiClone serializes the node again before the
                // next microtask, so named values must be restored now.
                restoreNamedPromptValues(this, info);
                queueMicrotask(
                    () => setupNode(this, info)
                );
            };

        const originalSerialize =
            nodeType.prototype.onSerialize;

        nodeType.prototype.onSerialize =
            function (o) {
                originalSerialize?.apply(
                    this,
                    arguments
                );

                o.properties ??= {};
                o.properties.yp_prompt_order =
                    getOrder(this).join(",");
                o.properties.yp_disabled_rows =
                    getWidget(this, DISABLED_NAME)?.value ??
                    this.properties?.yp_disabled_rows ?? "";

                const inactiveValues = snapshotPromptValues(this);
                if (Object.keys(inactiveValues).length) {
                    o.properties.yp_prompt_values = inactiveValues;
                } else {
                    delete o.properties.yp_prompt_values;
                }
            };

        const originalRemoved =
            nodeType.prototype.onRemoved;

        nodeType.prototype.onRemoved =
            function () {
                const state =
                    this.__ypPromptDrag;

                if (state) {
                    clearDragVisuals(state);
                    this.__ypPromptDrag = null;
                }

                promptNodes.delete(this);
                for (const record of this.__ypPromptPool?.headers.values() ?? []) {
                    record.controls.remove();
                    record.row = null;
                }
                if (!promptNodes.size) {
                    mountObserver?.disconnect();
                    mountObserver = null;
                }

                originalRemoved?.apply(
                    this,
                    arguments
                );
            };
    },

    loadedGraphNode(node) {
        if (
            node?.comfyClass === NODE_CLASS ||
            node?.type === NODE_CLASS
        ) {
            queueMicrotask(
                () => setupNode(node)
            );
        }
    },
});
