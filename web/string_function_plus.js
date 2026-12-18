import { app } from "../../scripts/app.js";

const NODE_CLASS = "YP_StringFunctionPlus";
const MAX_PROMPTS = 24;
const TRIGGER_INDEX = MAX_PROMPTS + 1;
const TRIGGER_NAME = "lora_triggers";
const NEGATIVE_NAME = "negative_rows";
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

function rowNames(node, stateName = DISABLED_NAME) {
    const raw = getWidget(node, stateName)?.value ??
        node.properties?.[`yp_${stateName}`] ?? "";
    const names = new Set();
    for (const part of String(raw).split(",")) {
        const name = part.trim();
        if (promptNumber(name) !== null) names.add(name);
    }
    return names;
}

function setRowFlag(node, promptIndex, stateName, flagged) {
    const rows = rowNames(node, stateName);
    const name = promptName(promptIndex);
    if (flagged) rows.add(name);
    else rows.delete(name);
    const value = [...rows].join(",");
    node.properties ??= {};
    node.properties[`yp_${stateName}`] = value;
    const widget = getWidget(node, stateName);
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

function activePromptOrder(order, count, legacyTrigger = false) {
    let regularCount = 0;
    return order.filter((index) => {
        if (index === TRIGGER_INDEX) return legacyTrigger;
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

// Each state is one fixed SVG image, including its 16 × 16 button frame.
function rowIcon(drawing, color = "#b4bec5") {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
        <rect width="16" height="16" rx="3" fill="#34383c"/>
        <g fill="${color}">${drawing}</g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const rowIcons = {
    positive: rowIcon('<path d="M7 4h2v3h3v2H9v3H7V9H4V7h3z"/>', "#b2cbc2"),
    negative: rowIcon('<path d="M4 7h8v2H4z"/>', "#d7aaa2"),
    enabled: rowIcon('<path d="m3 8 3 3 7-7" fill="none" stroke="#b2cbc2" stroke-width="2"/>'),
    disabled: rowIcon('<rect x="4" y="4" width="8" height="8" rx="1" fill="none" stroke="#929ba3"/>'),
    move: rowIcon('<path d="M5 3h2v2H5zm4 0h2v2H9zM5 7h2v2H5zm4 0h2v2H9zM5 11h2v2H5zm4 0h2v2H9z"/>'),
    resize: rowIcon('<path d="M8 3v10M5 6l3-3 3 3m-6 4 3 3 3-3" stroke="#b4bec5" stroke-width="1.5" fill="none" stroke-linejoin="round"/>'),
};

function ensureRowControlStyles() {
    if (document.getElementById("yp-prompt-row-controls")) return;
    const style = document.createElement("style");
    style.id = "yp-prompt-row-controls";
    style.textContent = `
        :has(> .yp-field-controls) {
            position: relative; overflow: visible; box-sizing: border-box;
            padding-right: 24px;
        }
        .yp-field-controls {
            position: absolute; right: 0; top: 50%; transform: translateY(-50%); z-index: 5;
            display: flex; flex-direction: column; align-items: center;
            justify-content: center; gap: 1px; width: 20px;
        }
        :has(> .yp-field-controls.yp-short-row) { padding-right: 42px; }
        .yp-field-controls.yp-short-row {
            display: grid; grid-template: repeat(2, 16px) / repeat(2, 18px);
            width: 38px; gap: 2px; place-items: center;
        }
        :has(> .yp-field-controls.yp-socket-row) { padding-right: 58px; }
        .yp-field-controls.yp-socket-row {
            display: flex; flex-direction: row; width: 54px; gap: 1px;
            justify-content: space-evenly;
        }
        .yp-field-controls.yp-socket-row > .yp-prompt-resize { display: none; }
        .yp-field-controls > * {
            appearance: none; box-sizing: border-box; display: block; flex: none;
            width: 16px; height: 16px; min-width: 0; min-height: 0;
            border: 0; padding: 0; margin: 0; border-radius: 3px;
            background: transparent center / 16px 16px no-repeat;
            cursor: pointer; touch-action: none; user-select: none;
        }
        .yp-field-controls > .yp-prompt-sign { background-image: ${rowIcons.positive}; }
        .yp-field-controls > .yp-prompt-sign[aria-pressed="true"] { background-image: ${rowIcons.negative}; }
        .yp-field-controls > .yp-prompt-switch { background-image: ${rowIcons.disabled}; }
        .yp-field-controls > .yp-prompt-switch[aria-checked="true"] { background-image: ${rowIcons.enabled}; }
        .yp-field-controls > .yp-prompt-grip { background-image: ${rowIcons.move}; cursor: grab; }
        .yp-field-controls > .yp-prompt-resize { background-image: ${rowIcons.resize}; cursor: ns-resize; }
        :has(> .yp-field-controls) textarea { scrollbar-width: thin; }
        @supports selector(::-webkit-scrollbar) {
            :has(> .yp-field-controls) textarea { scrollbar-width: auto; scrollbar-color: auto; }
            :has(> .yp-field-controls) textarea::-webkit-scrollbar { width: 3px; height: 3px; background: transparent; }
            :has(> .yp-field-controls) textarea::-webkit-scrollbar-track { background: transparent; }
            :has(> .yp-field-controls) textarea::-webkit-scrollbar-thumb { background: #80868c; border: 0; border-radius: 3px; }
            :has(> .yp-field-controls) textarea::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
        }
        .yp-prompt-grip:focus-visible, .yp-prompt-switch:focus-visible, .yp-prompt-sign:focus-visible {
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
    handle.className = "yp-prompt-grip";
    const label = promptIndex === TRIGGER_INDEX
        ? "LoRA triggers"
        : `prompt_${promptIndex}`;
    handle.title = `Move ${label}`;
    handle.setAttribute("aria-label", `Move ${label}`);

    return handle;
}

function makeToggleElement(node, promptIndex) {
    ensureRowControlStyles();
    const checkbox = document.createElement("button");
    checkbox.type = "button";
    checkbox.className = "yp-prompt-switch";
    checkbox.setAttribute("role", "switch");
    checkbox.setAttribute("aria-label", `Enable ${promptName(promptIndex)}`);
    checkbox.title = `Include ${promptName(promptIndex)} in prompt`;
    for (const name of ["pointerdown", "mousedown", "click", "dblclick"]) {
        checkbox.addEventListener(name, (ev) => ev.stopPropagation());
    }
    checkbox.addEventListener("click", (ev) => {
        setRowFlag(node, promptIndex, DISABLED_NAME, !rowNames(node).has(promptName(promptIndex)));
        ev.stopPropagation();
    });
    return checkbox;
}

function updateToggleVisual(node, record) {
    const negative = rowNames(node, NEGATIVE_NAME).has(promptName(record.promptIndex));
    record.sign.title = `Switch ${promptName(record.promptIndex)} to ${negative ? "positive" : "negative"}`;
    record.sign.setAttribute("aria-label", `Negative prompt: ${promptName(record.promptIndex)}`);
    record.sign.setAttribute("aria-pressed", String(negative));
    const enabled = !rowNames(node).has(promptName(record.promptIndex));
    record.toggle.setAttribute("aria-checked", String(enabled));
    record.toggle.title = `${enabled ? "Exclude" : "Include"} ${promptName(record.promptIndex)} ${enabled ? "from" : "in"} prompt`;
    if (record.row) record.row.style.opacity = enabled ? "" : "0.55";
}

const MIN_ROW_HEIGHT = 38;

function applyRowHeight(row, height) {
    if (!Number.isFinite(height) || height <= 0) return;
    const px = Math.max(MIN_ROW_HEIGHT, height) + "px";
    const compact = height < 60;
    Object.assign(row.style, { height: px, minHeight: px, maxHeight: px,
        flex: "0 0 " + px, paddingBottom: "2px" });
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
    grip.className = "yp-prompt-resize";
    grip.title = "Drag to resize this field";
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
            .filter(item => item.row?.offsetHeight && !item.socketOnly)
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
    const sign = document.createElement("button");
    sign.type = "button";
    sign.className = "yp-prompt-sign";
    for (const event of ["pointerdown", "mousedown", "dblclick"]) {
        sign.addEventListener(event, ev => ev.stopPropagation());
    }
    sign.addEventListener("click", ev => {
        ev.stopPropagation();
        setRowFlag(node, promptIndex, NEGATIVE_NAME, !rowNames(node, NEGATIVE_NAME).has(promptName(promptIndex)));
    });
    record.sign = sign;
    const controls = document.createElement("div");
    controls.className = "yp-field-controls";
    for (const control of [record.toggle, sign, record.handle, makeHeightGrip(node, record)]) {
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

function ensureStateWidget(node, stateName, info = null) {
    let widget = getWidget(node, stateName);
    if (!widget) {
        widget = node.addWidget?.("text", stateName, "", null, { hidden: true });
    }
    if (!widget) return;
    const key = `yp_${stateName}`;
    const saved = info ? (info.properties?.[key] ?? "") : node.properties?.[key];
    if (saved !== undefined) widget.value = saved;
    widget.hidden = true;
    widget.options ??= {};
    widget.options.hidden = true;
}

function ensureConditioningOutput(node) {
    for (const [index, [name, type]] of [
        ["positive_text", "STRING"], ["positive", "CONDITIONING"],
        ["negative_text", "STRING"], ["negative", "CONDITIONING"],
    ].entries()) {
        const slot = node.outputs?.[index];
        if (slot) {
            if (slot.label === slot.name) slot.label = name;
            slot.name = name;
        } else node.addOutput?.(name, type);
    }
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
    if (trigger) {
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
    const active = new Set(activePromptOrder(getOrder(node), getPromptCount(node), node.__ypLegacyTrigger));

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
    const active = new Set(activePromptOrder(getOrder(node), getPromptCount(node), node.__ypLegacyTrigger));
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
        // A connected widget keeps its named row even after Vue removes the editor.
        for (const row of root.querySelectorAll('[data-widget-name], [data-testid="node-widget"]')) {
            if (row.closest(".lg-node") !== root) continue;
            const name = row.dataset.widgetName ??
                row.querySelector(`[node-type="${NODE_CLASS}"] label`)?.textContent?.trim();
            const n = promptNumber(name);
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
        const row = active.has(n) && n !== TRIGGER_INDEX
            ? rows.get(n) : null;
        if (!row) {
            record.observer?.disconnect();
            record.controls.remove();
            record.row = null;
            continue;
        }
        const socketOnly = !!root && !row.querySelector("textarea");
        if (record.row !== row || record.socketOnly !== socketOnly || record.controls.parentElement !== row) {
            record.observer?.disconnect();
            // Vue can replace the row classes when it redraws a connected input.
            record.controls.classList.toggle("yp-socket-row", socketOnly);
            if (socketOnly && record.row === row && !record.socketOnly) {
                for (const prop of ["height", "minHeight", "maxHeight", "flex", "paddingBottom"]) row.style[prop] = "";
            }
            row.appendChild(record.controls);
            record.row = row;
            record.socketOnly = socketOnly;
            const fitControls = () => record.controls.classList.toggle("yp-short-row", !socketOnly && row.offsetHeight < 67);
            fitControls();
            record.observer = new ResizeObserver(fitControls);
            record.observer.observe(row);
        }
        if (!socketOnly) applyRowHeight(row, node.properties?.yp_row_heights?.[n]);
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

    const active = activePromptOrder(getOrder(node), getPromptCount(node));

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
    const activeOrder = activePromptOrder(order, count, node.__ypLegacyTrigger);

    for (const n of activeOrder) if (n !== TRIGGER_INDEX) ensureHandle(node, n);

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
    ensureStateWidget(node, DISABLED_NAME, info);
    ensureStateWidget(node, NEGATIVE_NAME, info);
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
            const negative = rowNames(node, NEGATIVE_NAME);
            const options = activePromptOrder(getOrder(node), getPromptCount(node)).map(index => ({
                content: `${negative.has(promptName(index)) ? "−" : "+"} ${promptName(index)}`,
                callback: () => setRowFlag(node, index, NEGATIVE_NAME, !rowNames(node, NEGATIVE_NAME).has(promptName(index))),
            }));
            return [{ content: "Позитив / негатив", has_submenu: true, submenu: { options } }];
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
                const triggerSlot = info?.inputs?.find(slot => slot.name === TRIGGER_NAME);
                this.__ypLegacyTrigger = triggerSlot?.link != null ||
                    Boolean(info?.properties?.yp_prompt_values?.[TRIGGER_NAME] || info?.widgets_values_named?.[TRIGGER_NAME]);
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

                o.properties.yp_negative_rows = this.properties?.yp_negative_rows ?? "";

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
                    record.observer?.disconnect();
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
