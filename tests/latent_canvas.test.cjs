const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../web/latent_canvas.js"), "utf8");
const element = (tag) => ({ tagName: tag.toUpperCase(), value: "", style: {}, children: [],
    setAttribute(name, value) { this[name] = value; }, append(...children) { this.children.push(...children); } });
let poll;
const context = { document: { createElement: element }, app: { registerExtension() {} }, queueMicrotask,
    setInterval(callback) { poll = callback; return 1; }, clearInterval() {} };
vm.createContext(context);
vm.runInContext(source.replace(/^import .*;\r?\n/, ""), context);
const resolution = (...args) => JSON.parse(JSON.stringify(context.canvasResolution(...args)));
assert.deepEqual(resolution("1:1 (Square)", 1), { width: 1024, height: 1024 });
assert.deepEqual(resolution("3:4 (Portrait Standard)", 1), { width: 888, height: 1184 });
assert.deepEqual(resolution("Custom", 16, 16, 1000, 1200), { width: 1008, height: 1200 });
const values = ["1:1 (Square)", "3:4 (Portrait Standard)", "4:3 (Standard)", "1:3 (Portrait Strip)", "3:1 (Wide Panorama)", "Custom"];
const node = {
    widgets: [
        { name: "aspect_ratio", value: values[1], type: "combo", options: { values } },
        ...Object.entries({ megapixels: 1, batch_size: 1, multiple: "8", custom_width: 1000, custom_height: 1200 })
            .map(([name, value]) => ({ name, value, type: "number" })),
        { name: "manual_size", value: false, type: "toggle" },
        { name: "resolution_preview", value: "", type: "text" },
    ],
    inputs: [], size: [320, 300], computeSize: () => [320, 300],
    setSize(size) { this.size = size; }, setDirtyCanvas() {},
    removeInput(index) { this.inputs.splice(index, 1); },
    addInput(name, type, options) { const input = { name, type, ...options }; this.inputs.push(input); return input; },
    addWidget(type, name, value, callback, options) { this.widgets.push({ type, name, value, callback, options }); },
    addDOMWidget(name, type, element, options) {
        const widget = { name, type, element, options,
            get value() { return options.getValue(); }, set value(value) { options.setValue(value); } };
        this.widgets.push(widget); return widget;
    },
};
context.setupCanvas(node);
const widgetNames = node.widgets.map(w => w.name);
const get = name => node.widgets.find(w => w.name === name);
assert.equal(widgetNames[widgetNames.indexOf("aspect_ratio") + 1], "all_formats");
assert.equal(widgetNames.at(-1), "resolution_preview");
assert.equal(widgetNames.filter(name => name === "resolution_preview").length, 1);
assert.equal(get("resolution_summary").value, "888 × 1184 · 1.00 MP · 1 шт.");
assert.equal(get("resolution_preview").value.split("\n")[2], "3:4 (Portrait Standard)");
assert.equal(widgetNames[widgetNames.indexOf("swap_sides") - 1], "resolution_summary");
assert.equal(node.inputs.find(input => input.name === "resolution_summary").type, "STRING");
assert.equal(get("resolution_preview").element.tagName, "TEXTAREA");
assert.equal(get("resolution_preview").element.readOnly, true);
assert.ok(get("resolution_preview").element.style.backgroundImage.includes("svg"));
assert.equal(node.inputs.find(input => input.name === "resolution_preview").alwaysVisible, false);
for (const name of ["aspect_ratio", "all_formats", "megapixels", "batch_size", "multiple", "custom_width",
    "custom_height", "manual_size", "resolution_summary", "swap_sides", "resolution_preview"]) {
    const slot = node.inputs.find(input => input.name === name);
    assert.ok(slot, `${name} has an input socket`);
    assert.equal(slot.widget.name, name);
    assert.equal(slot.alwaysVisible, false);
}
assert.equal(get("swap_sides").type, "button");
const vueTextarea = element("textarea");
vueTextarea.value = "888 × 1184\n1.00 MP";
vueTextarea.dataset = {};
const overlayLabel = { style: {} }, socketWrapper = { style: { opacity: "1" } };
const header = { style: {}, contains: child => child === overlayLabel };
const actions = { parentElement: header };
vueTextarea.parentElement = header.parentElement = { querySelector: selector =>
    selector === "label" ? overlayLabel : selector === '[data-part="widget-textarea-actions"]' ? actions : null };
vueTextarea.closest = () => ({ querySelector: () => ({ parentElement: { parentElement: socketWrapper } }) });
context.document.querySelectorAll = () => [vueTextarea];
context.styleRenderedCanvasPreviews();
assert.equal(vueTextarea.readOnly, true);
assert.ok(vueTextarea.style.backgroundImage.includes("svg"));
assert.equal(overlayLabel.style.display, "none", "Vue overlay label must not obscure the diagram");
assert.equal(header.style.position, "absolute", "Vue toolbar must not push the diagram below the widget");
assert.equal(header.style.right, "0");
assert.equal(vueTextarea.style.height, "104px");
assert.equal(socketWrapper.style.opacity, "", "promoted preview restores native socket hover visibility");
vueTextarea.getAttribute = name => name === "data-yp-latent-key" ? get("resolution_preview")._ypPreviewToken : null;
vueTextarea.value = "stale Vue render";
context.styleRenderedCanvasPreviews();
assert.ok(vueTextarea.value.startsWith("888 × 1184"), "Vue text follows the live source even when ComfyUI caches the original DOM widget value");
context.document.querySelectorAll = () => [];
assert.equal(get("megapixels").type, "number");
assert.equal(get("megapixels").disabled, false);
assert.equal(get("custom_width").type, "number");
assert.equal(get("custom_width").disabled, true);
assert.equal(get("custom_width").value, 888);
assert.equal(get("custom_height").value, 1184);
assert.equal(get("all_formats").value, false);
const stableRatios = get("aspect_ratio").options.values;
let ratioWrites = 0;
get("aspect_ratio").options = new Proxy(get("aspect_ratio").options, {
    set(target, key, value) { if (key === "values") ratioWrites++; target[key] = value; return true; },
});
for (let i = 0; i < 5; i++) node._ypLatentCanvas.refresh();
assert.equal(ratioWrites, 0, "refreshing the preview must not reset the aspect ratio list");
assert.equal(get("aspect_ratio").options.values, stableRatios);
assert.equal(get("aspect_ratio").options.values.includes("3:1 (Wide Panorama)"), false);
get("all_formats").callback(true);
assert.equal(get("aspect_ratio").options.values.includes("3:1 (Wide Panorama)"), true);
get("aspect_ratio").value = "3:1 (Wide Panorama)";
get("aspect_ratio").callback();
const rareDimensions = [get("custom_width").value, get("custom_height").value];
get("all_formats").callback(false);
assert.equal(get("aspect_ratio").value, "Custom");
assert.equal(get("resolution_preview").value.split("\n")[2], "Custom");
assert.deepEqual([get("custom_width").value, get("custom_height").value], rareDimensions);
assert.equal(get("aspect_ratio").options.values.includes("3:1 (Wide Panorama)"), false);
get("aspect_ratio").value = "3:4 (Portrait Standard)";
get("aspect_ratio").callback();
get("swap_sides").callback();
assert.equal(get("aspect_ratio").value, "4:3 (Standard)");
get("manual_size").value = true;
get("manual_size").callback();
assert.equal(get("aspect_ratio").value, "Custom");
assert.equal(get("custom_width").type, "number");
assert.equal(get("custom_width").disabled, false);
assert.equal(get("megapixels").type, "number");
assert.equal(get("megapixels").disabled, true);
get("custom_width").value = 1200;
get("custom_height").value = 1000;
get("swap_sides").callback();
assert.equal(get("custom_width").value, 1000);
assert.equal(get("custom_height").value, 1200);
get("manual_size").value = false;
get("manual_size").callback();
assert.equal(get("aspect_ratio").value, "4:3 (Standard)");
assert.equal(get("megapixels").disabled, false);
get("aspect_ratio").value = "Custom";
get("aspect_ratio").callback();
assert.equal(get("manual_size").value, true);
get("aspect_ratio").value = "3:4 (Portrait Standard)";
get("aspect_ratio").callback();
assert.equal(get("manual_size").value, false);
// Repair old automatically converted, unconnected sockets; retain wired ones.
node.inputs.find(input => input.name === "megapixels").link = null;
get("megapixels").type = "converted-widget";
node._ypLatentCanvas.refresh();
assert.equal(get("megapixels").type, "number");
assert.ok(node.inputs.some(input => input.name === "megapixels"), "unconnected sockets remain available for promotion");
node.inputs = node.inputs.filter(input => input.name !== "megapixels");
context.setupCanvas(node);
assert.deepEqual(node.widgets.map(w => w.name), widgetNames, "configuration keeps widget order and adds no duplicates");
delete node.properties.yp_canvas_all_ratios;
get("aspect_ratio").value = "3:1 (Wide Panorama)";
context.setupCanvas(node);
assert.equal(get("all_formats").value, true, "older workflows retain their selected rare ratio");
get("all_formats").callback(false);
get("aspect_ratio").value = "3:4 (Portrait Standard)";
get("aspect_ratio").callback();
node.inputs.find(input => input.name === "batch_size").link = 2;
node._ypLatentCanvas.refresh();
assert.equal(get("resolution_preview").value.split("\n")[0], "888 × 1184", "external batch count must not hide local resolution");
assert.equal(get("resolution_preview").value.split("\n")[1], "1.00 MP", "unknown external batch is not reported as local count");
get("megapixels").value = 2;
get("megapixels").callback();
assert.notEqual(get("resolution_preview").value.split("\n")[0], "888 × 1184", "size preview stays live with batch connected");
node._ypLatentCanvas.onExecuted({ yp_latent_resolution: [{ width: 1256, height: 1672, batch: 3 }] });
assert.ok(get("resolution_preview").value.split("\n")[1].endsWith("3 шт."));
node.inputs.find(input => input.name === "aspect_ratio").link = 1;
get("aspect_ratio").callback();
node._ypLatentCanvas.refresh();
assert.equal(get("resolution_preview").value.split("\n")[0], "Размер после запуска");
node._ypLatentCanvas.onExecuted({ yp_latent_resolution: [{ width: 512, height: 768, batch: 2 }] });
assert.equal(get("resolution_preview").value.split("\n")[0], "512 × 768");
// Read current values through a Subgraph input boundary, without execution.
const boundaries = [{ id: "ratio", linkIds: [] }, { id: "batch", linkIds: [] }, { id: "preview", linkIds: [3] }];
const previewSlot = node.inputs.find(input => input.name === "resolution_preview");
previewSlot.link = 3;
const links = new Map([
    [1, { origin_id: -10, origin_slot: 0 }],
    [2, { origin_id: -10, origin_slot: 1 }],
    [3, { origin_id: -10, origin_slot: 2, resolve: () => ({ inputNode: node, input: previewSlot }) }],
]);
const inner = { inputNode: { id: -10 }, inputs: boundaries, nodes: [node], getLink: id => links.get(id) };
const host = {
    subgraph: inner,
    inputs: boundaries.map((boundary, index) => ({
        name: ["ratio", "count", "preview"][index], _subgraphSlot: boundary,
        _widget: { value: ["3:4 (Portrait Standard)", 4, ""][index] },
    })),
    getWidgetFromSlot: slot => slot?._widget,
};
const root = { nodes: [host] };
inner.rootGraph = root;
host.graph = root;
node.graph = inner;
get("megapixels").value = 1;
poll();
assert.equal(get("resolution_preview").value.split("\n")[0], "888 × 1184");
assert.ok(get("resolution_preview").value.split("\n")[1].endsWith("4 шт."));
assert.ok(host.inputs[2]._widget.value.startsWith("888 × 1184"), "promoted preview mirrors current dimensions");
assert.equal(host.inputs[2]._widget.value.split("\n")[2], "3:4 (Portrait Standard)");
get("swap_sides").callback();
assert.equal(host.inputs[0]._widget.value, "4:3 (Standard)", "swap writes through to the outer Subgraph field");
assert.equal(get("resolution_preview").value.split("\n")[0], "1184 × 888");
get("swap_sides").callback();
assert.equal(host.inputs[0]._widget.value, "3:4 (Portrait Standard)");
host.inputs[0]._widget.value = "4:3 (Standard)";
poll();
assert.equal(get("resolution_preview").value.split("\n")[0], "1184 × 888", "outer widget changes update preview without execution");
assert.ok(host.inputs[2]._widget.value.startsWith("1184 × 888"));
host.inputs[0]._widget.value = "Custom";
poll();
host.inputs[0]._widget.value = "3:4 (Portrait Standard)";
poll();
assert.equal(get("resolution_preview").value.split("\n")[0], "888 × 1184", "external Custom does not lock subsequent preset selection");
// The same resolution works through another enclosing Subgraph boundary.
const outerBoundary = { id: "outer-ratio", linkIds: [] };
const parent = { nodes: [host], inputNode: { id: -20 }, inputs: [outerBoundary],
    getLink: () => ({ origin_id: -20, origin_slot: 0 }) };
const outer = { subgraph: parent, inputs: [{ name: "outer_ratio", _subgraphSlot: outerBoundary,
    _widget: { value: "3:4 (Portrait Standard)" } }], getWidgetFromSlot: slot => slot?._widget };
const top = { nodes: [outer] };
inner.rootGraph = parent.rootGraph = top;
host.graph = parent;
outer.graph = top;
host.inputs[0].link = 10;
poll();
assert.equal(get("resolution_preview").value.split("\n")[0], "888 × 1184", "nested subgraph inputs resolve recursively");
get("swap_sides").callback();
assert.equal(outer.inputs[0]._widget.value, "4:3 (Standard)", "swap reaches the outermost nested field");
assert.equal(get("resolution_preview").value.split("\n")[0], "1184 × 888");
// Manual dimensions can also be exposed on the Subgraph.
outer.inputs[0]._widget.value = "Custom";
for (const [offset, name, value] of [[3, "custom_width", 512], [4, "custom_height", 768]]) {
    const boundary = { id: name, linkIds: [] };
    boundaries.push(boundary);
    host.inputs.push({ name, _subgraphSlot: boundary, _widget: { value } });
    node.inputs.find(input => input.name === name).link = offset + 1;
    links.set(offset + 1, { origin_id: -10, origin_slot: offset });
}
poll();
get("swap_sides").callback();
assert.equal(host.inputs[3]._widget.value, 768);
assert.equal(host.inputs[4]._widget.value, 512);
assert.equal(get("resolution_preview").value.split("\n")[0], "768 × 512");
links.set(5, { origin_id: 999, origin_slot: 0 });
get("swap_sides").callback();
assert.equal(host.inputs[3]._widget.value, 768, "uneditable sources must not cause a partial swap");
// Promoted format switch and button keep their behavior on the external host.
const formatBoundary = { id: "all-formats", linkIds: [] }, swapBoundary = { id: "swap", linkIds: [] };
boundaries.push(formatBoundary, swapBoundary);
host.inputs.push({ name: "formats", _subgraphSlot: formatBoundary, _widget: { value: true, options: {} } },
    { name: "swap", _subgraphSlot: swapBoundary, _widget: { value: false, options: {} } });
node.inputs.find(input => input.name === "all_formats").link = 6;
node.inputs.find(input => input.name === "swap_sides").link = 7;
links.set(6, { origin_id: -10, origin_slot: 5 });
links.set(7, { origin_id: -10, origin_slot: 6 });
outer.inputs[0]._widget.value = "3:4 (Portrait Standard)";
poll();
assert.ok(get("aspect_ratio").options.values.includes("3:1 (Wide Panorama)"));
host.inputs[5]._widget.value = false;
poll();
assert.equal(get("aspect_ratio").options.values.includes("3:1 (Wide Panorama)"), false);
host.inputs[6]._widget.callback();
assert.equal(outer.inputs[0]._widget.value, "4:3 (Standard)", "promoted button invokes the source action");
let delegated;
context.document.addEventListener = (type, listener) => { if (type === "click") delegated = listener; };
let presses = 0;
context.wireCanvasButton({ widgets: [{ name: "swap_sides", options: {} }] }, () => presses++, "test-action");
// Register the action using a real node's key, as the Vue button does.
const realKey = get("swap_sides").options["data-yp-latent-swap"];
const before = outer.inputs[0]._widget.value;
delegated({ target: { closest: () => ({ getAttribute: () => realKey }) }, preventDefault() {}, stopImmediatePropagation() {} });
assert.notEqual(outer.inputs[0]._widget.value, before, "Vue delegated button preserves the action after promotion");
console.log("Latent Canvas resolution, orientation and widget lifecycle checks passed.");
