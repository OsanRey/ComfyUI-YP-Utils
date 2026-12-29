const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let extension;
class Element {
    constructor(tag) {
        this.tag = tag;
        this.style = {};
        this.children = [];
        this.handlers = {};
        this.textContent = "";
        this.value = "";
    }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    querySelectorAll(tag) { return this.children.flatMap((child) =>
        [child, ...child.children].filter((item) => item.tag === tag)); }
}
const document = { createElement: (tag) => new Element(tag) };
const app = {
    configuringGraph: false,
    canvas: { setDirty() {} },
    registerExtension(value) { extension = value; },
};
const code = fs.readFileSync(path.join(__dirname, "../web/signal_link.js"), "utf8")
    .replace(/^import .*;\s*/m, "");
vm.runInNewContext(code, { app, document, queueMicrotask, console, Map, Set, WeakSet });

class Panel {
    constructor(graph) {
        this.graph = graph;
        this.type = "YP_SignalControlPanel";
        this.widgets = [{ name: "channels", value: "[]" }];
        this.size = [400, 100];
    }
    addDOMWidget(name, type, element, options) {
        const widget = { name, type, element, options,
            get value() { return options.getValue(); },
            set value(value) { options.setValue(value); },
        };
        this.widgets.push(widget);
        return widget;
    }
    setSize(size) { this.size = size; }
    setDirtyCanvas() {}
}

let nextNodeId = 100;
class Signal {
    constructor(graph, channel = "") {
        this.id = nextNodeId++;
        this.graph = graph;
        this.type = "YP_Signal";
        this.title = "Signal";
        this.properties = {};
        this.widgets = [{ name: "channel", value: channel, callback: null }];
        this.inputs = [{ name: "value", type: "*", link: null }];
        this.outputs = [{ name: "value", type: "*", links: [] }];
    }
    onConfigure(info) {
        if (info.inputs) {
            this.inputs = info.inputs.map((input) => ({ ...input }));
        }
    }
    configure(info) {
        // Native ComfyNode.configure mutates the supplied serialized object
        // before calling the extension's onConfigure hook.
        info.inputs = [...info.inputs].sort((a, b) => Number(b.name === "value") - Number(a.name === "value"));
        this.onConfigure(info);
    }
    addWidget(type, name, value, callback, options) {
        const widget = { type, name, value, callback, options };
        this.widgets.push(widget); return widget;
    }
    addOutput(name, type) {
        const slot = { name, type, links: [] };
        this.outputs.push(slot); return slot;
    }
    removeOutput(index) {
        for (const id of this.outputs[index].links ?? []) {
            const link = this.graph.links.get(id);
            const target = this.graph.getNodeById(link?.target_id);
            if (target?.inputs?.[link.target_slot]) target.inputs[link.target_slot].link = null;
            this.graph.links.delete(id);
        }
        this.outputs.splice(index, 1);
        this.outputs.forEach((slot, index) => {
            for (const id of slot.links ?? []) this.graph.links.get(id).origin_slot = index;
        });
    }
    addInput(name, type) {
        const slot = { name, type, link: null };
        this.inputs.push(slot); return slot;
    }
    removeInput(index) {
        assert.equal(this.inputs[index].link, null);
        this.inputs.splice(index, 1);
        this.inputs.forEach((slot, index) => {
            if (slot.link != null) this.graph.links.get(slot.link).target_slot = index;
        });
    }
    setSize(size) { this.size = size; }
    computeSize() { return [240, 60 + Math.max(this.inputs.length, this.outputs.length) * 20]; }
    setDirtyCanvas() {}
}

function graph() {
    const result = {
        nodes: [], links: new Map(), subgraphs: new Map(),
        notifications: [],
        trigger(event, detail) { this.notifications.push({ event, detail }); },
        getNodeById(id) { return this.nodes.find((node) => String(node.id) === String(id)); },
    };
    result.rootGraph = result;
    return result;
}
const field = (node, name) => name === "type" ? node.properties.yp_signal_type :
    name === "role" ? node.__ypSignalRole : node.__ypSignalStatus;
const flush = () => new Promise((resolve) => setImmediate(resolve));

let nextLink = 1;
function connect(source, outputIndex, target, inputIndex = 0) {
    const id = nextLink++;
    const link = { id, origin_id: source.id, origin_slot: outputIndex,
        target_id: target.id, target_slot: inputIndex, type: source.outputs[outputIndex].type };
    target.graph.links.set(id, link);
    source.outputs[outputIndex].links ??= [];
    source.outputs[outputIndex].links.push(id);
    target.inputs[inputIndex].link = id;
    target.onConnectionsChange?.(1, inputIndex, true);
    source.onConnectionsChange?.(2, outputIndex, true);
    return link;
}
function add(graph, node) { graph.nodes.push(node); node.onNodeCreated?.(); return node; }
const spec = (node) => JSON.parse(node.widgets.find((w) => w.name === "port_map").value);
function upstream(root, ports) {
    return add(root, { id: nextNodeId++, graph: root,
        outputs: ports.map(([name, type]) => ({ name, type, links: [] })) });
}
function sink(root, type = "*") {
    return add(root, { id: nextNodeId++, graph: root, inputs: [{ name: "data", type, link: null }] });
}
async function run() {
    const signalDef = { name: "YP_Signal", output: Array(64).fill("*"),
        output_name: Array(64).fill("value"), output_is_list: Array(64).fill(false),
        input: { optional: { value: ["*"], value_2: ["*"], value_64: ["*"], port_map: ["STRING"] } } };
    await extension.beforeRegisterNodeDef(Signal, signalDef);
    assert.equal(signalDef.output.length, 1);
    assert.deepEqual(Object.keys(signalDef.input.optional), ["value", "port_map"]);
    await extension.beforeRegisterNodeDef(Panel, { name: "YP_SignalControlPanel" });

    const root = graph();
    const lora = upstream(root, [["lora_stack", "LORA_STACK"], ["trigger_words", "STRING"], ["active_loras", "STRING"]]);
    const source = add(root, new Signal(root, "Lora"));
    const receiver = add(root, new Signal(root, "Lora"));
    await flush();
    assert.equal(source.inputs.length, 1);
    assert.equal(source.outputs.length, 1);
    const neutralOutput = source.outputs[0];
    connect(lora, 0, source);
    await flush();
    assert.equal(source.inputs.length, 2);
    assert.equal(receiver.inputs.length, 0);

    assert.deepEqual(receiver.outputs.map((s) => s.label), ["lora_stack"]);
    assert.strictEqual(source.outputs[0], neutralOutput);
    assert.equal(receiver.onBeforeConnectInput(0), false);
    const output = receiver.outputs[0];
    const firstWire = connect(receiver, 0, sink(root, "LORA_STACK"));
    connect(receiver, 0, sink(root, "LORA_STACK"));
    await flush();
    assert.equal(receiver.outputs.length, 1); // ordinary fanout never adds ports
    connect(lora, 1, source, 1);
    await flush();
    assert.equal(source.inputs.length, 3);
    assert.equal(receiver.outputs.length, 2);
    assert.deepEqual(receiver.outputs.map((s) => [s.label, s.type]),
        [["lora_stack", "LORA_STACK"], ["trigger_words", "STRING"]]);
    assert.ok(!receiver.outputs.some((s) => s.label === "active_loras"));
    assert.strictEqual(receiver.outputs[0], output);
    assert.strictEqual(root.links.get(firstWire.id), firstWire);
    const triggers = receiver.outputs[1];
    const triggerWire = connect(receiver, 1, sink(root, "STRING"));
    const oldId = spec(receiver).ports[1].id;
    lora.outputs[1].label = "LoRA triggers";
    source.onConnectionsChange(1, 1, true); await flush();
    assert.equal(receiver.outputs[1].label, "LoRA triggers");
    assert.equal(spec(receiver).ports[1].id, oldId);
    assert.strictEqual(receiver.outputs[1], triggers);

    const model = upstream(root, [["model", "MODEL"]]);
    connect(model, 0, source, 2); await flush();
    const modelOutput = receiver.outputs[2];
    const modelWire = connect(receiver, 2, sink(root, "MODEL"));
    const input = source.inputs.find((s) => s.name === "value_2");
    root.links.delete(input.link); input.link = null;
    source.onConnectionsChange(1, 1, false); await flush();
    assert.deepEqual(receiver.outputs.map((s) => s.label), ["lora_stack", "model"]);
    assert.strictEqual(receiver.outputs[1], modelOutput);
    assert.strictEqual(root.links.get(modelWire.id), modelWire);
    assert.equal(modelWire.origin_slot, 1);
    assert.strictEqual(root.links.get(firstWire.id), firstWire);
    assert.equal(root.links.has(triggerWire.id), false);
    assert.deepEqual(spec(source).ports.map((p) => p.input), ["value", "value_3"]);
    assert.deepEqual(spec(receiver).ports.map((p) => p.input), ["value", "value_2"]);
    assert.equal(source.inputs.at(-1).link, null);

    // Configuring/entering the graph must preserve slot identities and wires.
    const saved = JSON.parse(JSON.stringify(receiver.properties));
    app.configuringGraph = true;
    receiver.onConfigure({ properties: saved });
    assert.strictEqual(receiver.outputs[1], modelOutput);
    app.configuringGraph = false;
    app.rootGraph = root;
    extension.afterConfigureGraph(); await flush();
    const bareCallback = root.onNodeAdded;
    assert.doesNotThrow(() => bareCallback(receiver)); await flush();
    assert.strictEqual(receiver.outputs[1], modelOutput);
    assert.strictEqual(root.links.get(modelWire.id), modelWire);
    assert.equal(receiver.inputs.length, 0);

    // Conversion into a Subgraph configures clones without calling the
    // application's full-workflow afterConfigureGraph hook.
    const converted = new Signal(root, "Lora");
    converted.onConfigure({ properties: saved });
    add(root, converted); await flush();
    assert.equal(field(converted, "status"), "connected");
    assert.deepEqual(converted.outputs.map((slot) => slot.type), ["LORA_STACK", "MODEL"]);
    assert.equal(converted.inputs.length, 0);
    converted.onRemoved(); root.nodes.splice(root.nodes.indexOf(converted), 1); await flush();

    const panel = new Panel(root); root.nodes.push(panel);
    extension.getCustomWidgets().YP_SIGNAL_CHANNELS(panel); panel.onAdded(); await flush();
    panel.widgets[0].value = '[{"channel":"Lora","mode":"BYPASS"}]'; await flush();
    const panelName = panel.__ypPanelBody.children[0].children[0];
    panelName.value = " Lora "; panelName.handlers.input(); await flush();
    assert.equal(JSON.parse(panel.widgets[0].value)[0].channel, "Lora");
    assert.equal(field(receiver, "status"), "bypassed");
    assert.equal(receiver.outputs[1].type, "MODEL");
    assert.equal(panel.size[0], 420);
    assert.equal(panel.__ypPanelViews[0].count.textContent, "1 → 1");
    assert.match(panel.__ypPanelViews[0].type.title, /lora_stack: LORA_STACK/);
    panel.widgets[0].value = '[{"channel":"Lora","mode":"ACTIVE"}]'; await flush();
    assert.equal(field(receiver, "status"), "connected");

    // Duplicated outputs in old workflows merge into one ordinary fanout.
    const legacy = new Signal(root, "Lora");
    legacy.addOutput("value_2", "LORA_STACK");
    legacy.addOutput("value_3", "LORA_STACK");
    root.nodes.push(legacy);
    const legacyFirst = connect(legacy, 0, sink(root));
    const legacySecond = connect(legacy, 2, sink(root));
    legacy.onNodeCreated(); await flush();
    assert.equal(legacy.outputs.length, 2);
    assert.equal(legacy.outputs[0].links.length, 2);
    assert.strictEqual(root.links.get(legacyFirst.id), legacyFirst);
    assert.strictEqual(root.links.get(legacySecond.id), legacySecond);
    assert.equal(legacySecond.origin_slot, 0);

    // No source: remember only the last schema, clear types and never grow it.
    for (const slot of source.inputs) if (slot.link != null) slot.link = null;
    source.onConnectionsChange(1, 0, false); await flush();
    assert.equal(field(receiver, "status"), "no source");
    assert.ok(receiver.outputs.every((s) => s.type === "*"));
    assert.strictEqual(root.links.get(modelWire.id), modelWire);

    // Separate datatypes through a Subgraph boundary and a receiver output.
    const parent = graph();
    const boundary = { id: "in", name: "latent_image", type: "*" };
    const inner = { rootGraph: parent, nodes: [], links: new Map(), inputs: [boundary], inputNode: { id: -10 } };
    parent.subgraphs.set("sub", inner);
    const latent = upstream(parent, [["samples", "LATENT"], ["clip", "CLIP"], ["image", "IMAGE"]]);
    const host = add(parent, { id: nextNodeId++, graph: parent, subgraph: inner,
        inputs: [{ name: "samples", _subgraphSlot: boundary, type: "*", link: null }], outputs: [] });
    connect(latent, 0, host);
    const subSource = add(inner, new Signal(inner, "SUB"));
    inner.links.set(900, { id: 900, origin_id: -10, origin_slot: 0, target_id: subSource.id, target_slot: 0 });
    subSource.inputs[0].link = 900;
    const subReceiver = add(parent, new Signal(parent, "SUB")); await flush();
    assert.equal(subReceiver.outputs[0].type, "LATENT");
    assert.equal(subReceiver.outputs[0].label, "latent_image");
    assert.equal(boundary.type, "LATENT");
    const counts = subReceiver.outputs.length;
    const extraHost = { ...host, id: nextNodeId++ }; parent.nodes.push(extraHost);
    subSource.onConnectionsChange(1, 0, true); await flush();
    assert.equal(field(subReceiver, "status"), "conflict");
    assert.equal(subReceiver.outputs.length, counts);
    assert.equal(subReceiver.outputs[0].type, "*");
    parent.nodes.pop(); subSource.onConnectionsChange(1, 0, true); await flush();
    assert.equal(subReceiver.outputs[0].type, "LATENT");

    // Local bridges have individual, persistent panel targets rather than a
    // shared empty channel. Panel and native switch edit the same state.
    const local = add(root, new Signal(root)); await flush();
    const localID = local.properties.yp_bridge_id;
    assert.match(localID, /^@bridge_\d+$/);
    assert.match(local.title, /Мост/);
    const channelWidget = local.widgets.find((widget) => widget.name === "channel");
    assert.equal(channelWidget.value, "");
    assert.equal(channelWidget.options.placeholder, localID);
    assert.equal(local.widgets.find((widget) => widget.name === "bridge_id").hidden, true);
    const channelInput = { placeholder: localID };
    channelWidget.options.onFocus({ target: channelInput });
    assert.equal(channelInput.placeholder, "");
    channelWidget.options.onBlur({ target: channelInput });
    assert.equal(channelInput.placeholder, localID);
    assert.equal(channelWidget.value, "");
    const mode = local.widgets.find((widget) => widget.name === "bridge_mode");
    assert.equal(mode.hidden, false);
    const earlyWire = connect(local, 0, sink(root, "CLIP")); await flush();
    assert.equal(local.inputs.length, 2, "paired input and a spare");
    assert.equal(local.inputs[0].type, "CLIP");
    assert.equal(local.outputs[1].label, "+ value");
    assert.notEqual(local.onConnectInput(0, "CLIP"), false);
    const localSource = upstream(root, [["clip", "CLIP"], ["image", "IMAGE"]]);
    connect(localSource, 0, local); await flush();
    connect(localSource, 1, local, 1); await flush();
    assert.deepEqual(local.outputs.map((slot) => slot.type), ["CLIP", "IMAGE", "*"]);
    assert.strictEqual(root.links.get(earlyWire.id), earlyWire);
    assert.equal(field(local, "status"), "bridge");
    const localWire = connect(local, 1, sink(root, "IMAGE"));
    panel.widgets[0].value = JSON.stringify([{ channel: localID, mode: "BYPASS" }]); await flush();
    assert.equal(mode.value, "OFF");
    assert.equal(field(local, "status"), "bypassed");
    assert.equal(panel.__ypPanelViews[0].count.textContent, "1 → 2");
    assert.strictEqual(root.links.get(localWire.id), localWire);
    mode.value = "ON"; mode.callback("ON"); await flush();
    assert.equal(panel.__ypPanelRows[0].mode, "ACTIVE");
    assert.equal(field(local, "status"), "bridge");
    assert.equal(local.properties.yp_bridge_id, localID);
    panel.widgets[0].value = JSON.stringify([{ channel: localID, mode: "BYPASS", direction: "before" }]); await flush();
    assert.equal(mode.value, "OFF");
    assert.equal(field(local, "status"), "skipped");
    assert.equal(JSON.parse(panel.widgets[0].value)[0].direction, "before");
    const arrow = panel.__ypPanelBody.children[0].children[2];
    assert.equal(arrow.textContent, "←");
    arrow.handlers.click(); await flush();
    assert.equal(field(local, "status"), "bypassed");
    assert.equal(JSON.parse(panel.widgets[0].value)[0].direction, "after");
    mode.value = "ON"; mode.callback("ON"); await flush();
    const duplicate = new Signal(root);
    duplicate.properties = JSON.parse(JSON.stringify(local.properties));
    add(root, duplicate); await flush();
    assert.notEqual(duplicate.properties.yp_bridge_id, localID);
    // Restore order must not give a copied node ownership of an existing ID.
    const restoreOrder = graph();
    const original = new Signal(restoreOrder);
    original.properties = JSON.parse(JSON.stringify(local.properties));
    restoreOrder.nodes.push(original); // Not registered with the extension yet.
    const copy = new Signal(restoreOrder);
    copy.properties = JSON.parse(JSON.stringify(original.properties));
    add(restoreOrder, copy); await flush();
    assert.notEqual(copy.properties.yp_bridge_id, localID);
    original.onAdded(); await flush();
    assert.equal(original.properties.yp_bridge_id, localID);
    // Deleted bridges and wireless nodes must not consume local bridge numbers.
    const numberingGraph = graph();
    numberingGraph.extra = { yp_signal_bridge_counter: 8 };
    const wireless = new Signal(numberingGraph, "named");
    wireless.properties.yp_bridge_id = "@bridge_1";
    add(numberingGraph, wireless);
    const firstBridge = add(numberingGraph, new Signal(numberingGraph)); await flush();
    assert.equal(firstBridge.properties.yp_bridge_id, "@bridge_1");
    const secondBridge = add(numberingGraph, new Signal(numberingGraph)); await flush();
    assert.equal(secondBridge.properties.yp_bridge_id, "@bridge_2");
    numberingGraph.nodes.splice(numberingGraph.nodes.indexOf(firstBridge), 1);
    const replacement = add(numberingGraph, new Signal(numberingGraph)); await flush();
    assert.equal(replacement.properties.yp_bridge_id, "@bridge_1");
    assert.equal(secondBridge.properties.yp_bridge_id, "@bridge_2");
    local.widgets[0].value = "WIRELESS"; local.widgets[0].callback("WIRELESS"); await flush();
    assert.equal(mode.hidden, true);
    assert.equal(channelWidget.options.placeholder, "");
    assert.equal(local.widgets.find((widget) => widget.name === "bridge_id").hidden, true);
    local.widgets[0].value = ""; local.widgets[0].callback(""); await flush();
    assert.equal(mode.hidden, false);
    assert.equal(channelWidget.options.placeholder, localID);
    assert.equal(local.properties.yp_bridge_id, localID);

    // Output-first wiring reserves each pair, even if sources arrive out of order.
    const reverse = add(root, new Signal(root)); await flush();
    const clipWire = connect(reverse, 0, sink(root, "CLIP")); await flush();
    connect(reverse, 0, sink(root, "CLIP")); await flush();
    assert.equal(reverse.outputs.length, 2);
    const imageWire = connect(reverse, 1, sink(root, "IMAGE")); await flush();
    const thirdWire = connect(reverse, 2, sink(root, "MODEL")); await flush();
    assert.deepEqual(reverse.inputs.map((s) => s.type), ["CLIP", "IMAGE", "MODEL", "*"]);
    const imageInput = connect(localSource, 1, reverse, 1); await flush();
    assert.equal(imageInput.target_slot, 1);
    assert.equal(imageWire.origin_slot, 1);
    assert.deepEqual(spec(reverse).ports.map((p) => p.input), ["value", "value_2", "value_3"]);
    connect(localSource, 0, reverse, 0); await flush();
    assert.strictEqual(root.links.get(clipWire.id), clipWire);
    assert.strictEqual(root.links.get(imageWire.id), imageWire);
    reverse.inputs[1].link = null;
    root.links.delete(imageInput.id);
    reverse.onConnectionsChange(1, 1, false); await flush();
    assert.equal(reverse.inputs[1].type, "IMAGE");
    reverse.outputs[1].links = [];
    root.links.delete(imageWire.id);
    reverse.onConnectionsChange(2, 1, false); await flush();
    assert.equal(thirdWire.origin_slot, 1);
    assert.strictEqual(root.links.get(thirdWire.id), thirdWire);
    assert.deepEqual(spec(reverse).ports.map((p) => p.input), ["value", "value_3"]);
    const capacityGraph = graph();
    const full = add(capacityGraph, new Signal(capacityGraph)); await flush();
    for (let index = 0; index < 64; index++) {
        connect(full, index, sink(capacityGraph, "IMAGE")); await flush();
    }
    assert.equal(full.inputs.length, 64);
    assert.equal(full.outputs.length, 64);
    assert.equal(spec(full).ports.length, 64);

    // Two sibling subgraphs. The processing side defines the field list,
    // while the control side has sockets only, including a prewired boundary.
    const workflow = graph();
    function childGraph() {
        const child = graph();
        child.rootGraph = workflow;
        child.inputNode = { id: -10 };
        child.inputs = [{ id: "in", name: "value", type: "*" }];
        workflow.subgraphs.set(nextNodeId, child);
        child.host = add(workflow, { id: nextNodeId++, graph: workflow, subgraph: child,
            inputs: [{ name: "value", type: "*", link: null }], outputs: [],
            getWidgetFromSlot(s) { return s._widget; },
            _setWidget(boundary, slot, widget) { slot._widget = widget; } });
        return child;
    }
    const controls = childGraph(), processing = childGraph();
    controls.renameInput = function (boundary, label) {
        boundary.label = label;
        this.host.inputs[this.inputs.indexOf(boundary)].label = label;
    };
    const peer = add(controls, new Signal(controls, "test"));
    const outputSide = add(processing, new Signal(processing, "test"));
    const refiner = add(processing, { id: nextNodeId++, graph: processing,
        inputs: ["prompt", "enabled", "preset"].map((name, i) =>
            ({ name, type: ["STRING", "BOOLEAN", "COMBO"][i], link: null })),
        widgets: [{name:"prompt", value:"woman,"}, {name:"enabled", value:true},
            {name:"preset", value:"Anima", options:{values:["Anima","Krea2"]}}] });
    const prewired = connect({id:-10, outputs:[{type:"*"}]}, 0, peer);
    const promptBoundary = controls.inputs[0];
    const nativeWidgets = [];
    promptBoundary.linkIds = [prewired.id];
    promptBoundary.getConnectedWidgets = () => nativeWidgets;
    await flush();
    const promptWire = connect(outputSide, 0, refiner, 0); await flush();
    assert.equal(outputSide.outputs[1].label, "+ value");
    connect(outputSide, 1, refiner, 1); await flush();
    const presetWire = connect(outputSide, 2, refiner, 2); await flush();
    assert.equal(peer.outputs.length, 0);
    assert.deepEqual(Array.from(peer.inputs, (s) => [s.label, s.type]),
        [["prompt","STRING"], ["enabled","BOOLEAN"], ["preset","COMBO"]]);
    assert.equal(peer.widgets.some((w) => w.name === "prompt"), false);
    assert.deepEqual(Array.from(promptBoundary.getConnectedWidgets()), [refiner.widgets[0]]);
    assert.equal(peer.getWidgetFromSlot(peer.inputs[2]), refiner.widgets[2]);
    assert.equal(controls.host.inputs[0]._widget, refiner.widgets[0]);
    assert.equal(controls.host.inputs[0].type, "STRING");
    assert.equal(controls.inputs[0].name, "value");
    assert.equal(controls.inputs[0].label, "prompt");
    assert.equal(controls.host.inputs[0].label, "prompt");
    assert.equal(spec(peer).role, "INPUTS");
    assert.deepEqual(spec(peer).ports, spec(outputSide).ports);
    const presetInput = connect(upstream(controls, [["choice", "COMBO"]]), 0, peer, 2);
    await flush();
    assert.equal(peer.inputs[2].label, "preset");
    assert.equal(peer.inputs[0].link, prewired.id);
    const enabled = refiner.inputs[1];
    processing.links.delete(enabled.link); enabled.link = null;
    outputSide.outputs[1].links = [];
    outputSide.onConnectionsChange(2, 1, false); await flush();
    assert.equal(presetWire.origin_slot, 1);
    assert.equal(presetInput.target_slot, 1);
    assert.equal(promptWire.origin_slot, 0);
    assert.deepEqual(spec(peer).ports.map((p) => p.input), ["value","value_3"]);
    assert.deepEqual(spec(peer).ports, spec(outputSide).ports);

    // Boundary order differs from the Signal input order. Preserve custom labels.
    controls.inputs.unshift({id:"first", name:"value_3", type:"*"});
    controls.host.inputs.unshift({name:"value_3",type:"*",link:null});
    prewired.origin_slot = 1;
    controls.links.delete(presetInput.id);
    connect({id:-10, outputs:[{type:"*"}]}, 0, peer, 1); await flush();
    assert.deepEqual(controls.inputs.map((s) => s.label), ["preset", "prompt"]);
    controls.renameInput(controls.inputs[1], "Мой запрос");
    refiner.inputs[2].label = "Стиль";
    outputSide.onConnectionsChange(2, 1, true); await flush();
    assert.deepEqual(controls.host.inputs.map((s) => s.label), ["Стиль","Мой запрос"]);
    assert.deepEqual(controls.inputs.map((s) => s.name), ["value_3","value"]);
    assert.equal(controls.inputs[1].getConnectedWidgets()[0], refiner.widgets[0]);
    nativeWidgets.push(refiner.widgets[0]);
    assert.equal(promptBoundary.getConnectedWidgets().length, 1);
    nativeWidgets.length = 0;
    promptBoundary.linkIds = [];
    assert.equal(promptBoundary.getConnectedWidgets().length, 0);
    promptBoundary.linkIds = [prewired.id];

    // Native Subgraph unpack reconnects serialized indices after configure,
    // while inputs are still empty. Widget sockets must keep their positions.
    const restoreGraph = graph();
    const restored = new Signal(restoreGraph, "RESTORE");
    const restoredInputs = ["channel", "signal_mode", "port_map", "bridge_mode", "bridge_id", "value", "value_2"]
        .map((name) => ({ name, type: "*", link: null }));
    restored.configure({ inputs: restoredInputs, properties: {} });
    assert.deepEqual(restored.inputs.map((input) => input.name), restoredInputs.map((input) => input.name));
    add(restoreGraph, restored);
    const restoredSource = upstream(restoreGraph, [["lora_stack", "LORA_STACK"], ["trigger_words", "STRING"]]);
    connect(restoredSource, 0, restored, 5);
    connect(restoredSource, 1, restored, 6); await flush();
    assert.deepEqual(restored.outputs.map((slot) => slot.type), ["LORA_STACK", "STRING"]);
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
