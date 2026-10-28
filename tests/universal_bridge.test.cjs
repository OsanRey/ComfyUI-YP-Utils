const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const TEST_CLASS = process.argv[2] || "YP_UniversalBridge";
const app = { configuringGraph: false, registerExtension(ext) { this.extension = ext; } };
const source = fs.readFileSync(
    path.join(__dirname, "../web/universal_bridge.js"), "utf8"
).replace(/^import .*;\s*/m, "");
vm.runInNewContext(source, { app, queueMicrotask, console, Map, Set, WeakSet });

class Bridge {
    constructor(graph) {
        this.type = TEST_CLASS;
        this.graph = graph;
        this.inputs = [{ name: "value", type: "*", link: null }];
        this.outputs = [{ name: "out", type: "*", links: [] }];
        this.properties = {};
    }
    setDirtyCanvas() {}
}

function direct(type) {
    const upstream = { id: 1, outputs: [{ type }] };
    const links = new Map();
    const graph = {
        links,
        nodes: [upstream],
        getNodeById(id) { return this.nodes.find((node) => node.id === id); },
    };
    graph.rootGraph = graph;
    graph.subgraphs = new Map();
    const bridge = new Bridge(graph);
    graph.nodes.push(bridge);
    return { bridge, graph, upstream, links };
}

async function flush() {
    await new Promise((resolve) => setImmediate(resolve));
}

async function run() {
    await app.extension.beforeRegisterNodeDef(Bridge, { name: TEST_CLASS });

    for (const type of ["STRING", "IMAGE", "MODEL", "CLIP", "LATENT"]) {
        const { bridge, links } = direct(type);
        bridge.onAdded();
        await flush();
        assert.equal(bridge.inputs[0].type, "*");
        assert.equal(bridge.outputs[0].type, "*");

        const link = { origin_id: 1, origin_slot: 0, type: "*" };
        links.set(10, link);
        bridge.inputs[0].link = 10;
        bridge.onConnectionsChange(1, 0, true, link);
        assert.equal(bridge.inputs[0].type, type);
        assert.equal(bridge.outputs[0].type, type);
        assert.equal(bridge.inputs[0].name, TEST_CLASS === "ConditionalCleanVRAM" ? "image" : "value");
        assert.equal(bridge.properties.yp_bridge_type, type);

        const saved = { properties: {} };
        bridge.onSerialize(saved);
        assert.equal(saved.properties.yp_bridge_type, type);

        bridge.inputs[0].link = null;
        bridge.onConnectionsChange(1, 0, false, link);
        assert.equal(bridge.inputs[0].type, "*");
        assert.equal(bridge.outputs[0].type, "*");
    }

    const { bridge, graph, upstream, links } = direct("STRING");
    const link = { origin_id: 1, origin_slot: 0, type: "*" };
    links.set(10, link);
    bridge.inputs[0].link = 10;
    bridge.onConnectionsChange(1, 0, true, link);
    bridge.inputs[0].link = null;
    bridge.onConnectionsChange(1, 0, false, link);
    upstream.outputs[0].type = "IMAGE";
    bridge.inputs[0].link = 10;
    bridge.onConnectionsChange(1, 0, true, link);
    assert.equal(bridge.outputs[0].type, "IMAGE");

    const target = {
        id: 2,
        inputs: [{ type: "IMAGE", link: 11 }],
        disconnectInput(index) {
            this.inputs[index].link = null;
            graph.links.delete(11);
            bridge.outputs[0].links = [];
        },
    };
    graph.nodes.push(target);
    graph.links.set(11, { target_id: 2, target_slot: 0, type: "IMAGE" });
    bridge.outputs[0].links = [11];
    bridge.onConnectionsChange(1, 0, true, link);
    assert.equal(target.inputs[0].link, 11);
    bridge.inputs[0].link = null;
    bridge.onConnectionsChange(1, 0, false, link);
    upstream.outputs[0].type = "STRING";
    bridge.inputs[0].link = 10;
    bridge.onConnectionsChange(1, 0, true, link);
    assert.equal(bridge.outputs[0].type, "STRING");
    assert.equal(target.inputs[0].link, null);

    // The internal link is born untyped; an external connection must carry
    // its concrete type through the Subgraph input into the bridge.
    const root = { nodes: [], links: new Map(), subgraphs: new Map() };
    root.rootGraph = root;
    const boundary = { id: "boundary", name: "value", type: "*" };
    const subgraph = {
        rootGraph: root,
        inputNode: { id: -10 },
        inputs: [boundary],
        links: new Map(),
        nodes: [],
    };
    root.subgraphs.set("sg", subgraph);
    const host = {
        subgraph,
        graph: root,
        inputs: [{ _subgraphSlot: boundary, type: "*", link: null }],
        setDirtyCanvas() {},
    };
    const camera = { id: 7, outputs: [{ type: "STRING" }] };
    root.nodes.push(camera, host);
    const inner = new Bridge(subgraph);
    const innerLink = { origin_id: -10, origin_slot: 0, type: "*" };
    subgraph.links.set(20, innerLink);
    inner.inputs[0].link = 20;
    subgraph.nodes.push(inner);
    inner.onAdded();
    await flush();
    assert.equal(inner.outputs[0].type, "*");

    const external = { origin_id: 7, origin_slot: 0, type: "*" };
    root.links.set(30, external);
    host.inputs[0].link = 30;
    host.onConnectionsChange(1, 0, true, external);
    assert.equal(inner.inputs[0].type, "STRING");
    assert.equal(inner.outputs[0].type, "STRING");
    assert.equal(boundary.type, "STRING");
    assert.equal(host.inputs[0].type, "STRING");

    host.inputs[0].link = null;
    host.onConnectionsChange(1, 0, false, external);
    assert.equal(inner.outputs[0].type, "*");
    assert.equal(boundary.type, "*");
    assert.equal(host.inputs[0].type, "*");

    camera.outputs[0].type = "LATENT";
    host.inputs[0].link = 30;
    host.onConnectionsChange(1, 0, true, external);
    assert.equal(inner.outputs[0].type, "LATENT");

    // Saved types must exist before the graph finishes restoring its links.
    const restored = new Bridge(graph);
    app.configuringGraph = true;
    restored.onConfigure({ properties: { yp_bridge_type: "CLIP" } });
    app.configuringGraph = false;
    await flush();
    assert.equal(restored.inputs[0].type, "CLIP");
    assert.equal(restored.outputs[0].type, "CLIP");
    app.extension.afterConfigureGraph();
    assert.equal(restored.outputs[0].type, "*");
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
