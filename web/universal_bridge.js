import { app } from "../../scripts/app.js";

const NODE_CLASS = "YP_UniversalBridge";
const PASSTHROUGH_CLASSES = new Set([NODE_CLASS, "ConditionalCleanVRAM"]);
const NEUTRAL = "*";
const bridges = new Set();
const watchedGraphs = new WeakSet();
const watchedHosts = new WeakSet();

function isBridge(node) {
    return PASSTHROUGH_CLASSES.has(node?.comfyClass) || PASSTHROUGH_CLASSES.has(node?.type);
}

function concrete(type) {
    return type != null && type !== "" && type !== NEUTRAL;
}

function linkById(graph, id) {
    if (id == null) return null;
    const links = graph?.links;
    if (links instanceof Map) return links.get(id) ?? null;
    return links?.[id] ?? null;
}

function graphNodes(graph) {
    return graph?.nodes ?? graph?._nodes ?? [];
}

function hostNodes(subgraph) {
    const root = subgraph?.rootGraph;
    if (!root) return [];
    const graphs = [root, ...(root.subgraphs?.values?.() ?? [])];
    return graphs.flatMap((graph) =>
        [...graphNodes(graph)].filter((node) => node?.subgraph === subgraph)
    );
}

function hostInput(host, boundary, index) {
    return host.inputs?.find((slot) =>
        slot._subgraphSlot === boundary ||
        (slot._subgraphSlot?.id && slot._subgraphSlot.id === boundary.id)
    ) ?? host.inputs?.[index];
}

function sourceType(graph, link, seen = new Set()) {
    if (!graph || !link || seen.has(link)) return null;
    seen.add(link);

    if (String(link.origin_id) === String(graph.inputNode?.id)) {
        const index = link.origin_slot;
        const boundary = graph.inputs?.[index];
        if (!boundary) return null;

        // A Subgraph input is a virtual source. Its saved type can be stale;
        // follow the actual link on a host instance instead.
        for (const host of hostNodes(graph)) {
            const slot = hostInput(host, boundary, index);
            const parentLink = linkById(host.graph, slot?.link);
            const type = sourceType(host.graph, parentLink, seen);
            if (concrete(type)) return type;
        }
        return null;
    }

    const source = graph.getNodeById?.(link.origin_id) ??
        [...graphNodes(graph)].find((node) => String(node.id) === String(link.origin_id));
    const type = source?.outputs?.[link.origin_slot]?.type;
    if (concrete(type)) return type;
    return concrete(link.type) ? link.type : null;
}

function updateBoundary(node, type, link) {
    const graph = node.graph;
    if (String(link?.origin_id) !== String(graph?.inputNode?.id)) return;

    const index = link.origin_slot;
    const boundary = graph.inputs?.[index];
    if (!boundary) return;

    boundary.type = type;
    link.type = type;

    for (const host of hostNodes(graph)) {
        watchHost(host);
        const slot = hostInput(host, boundary, index);
        if (slot) slot.type = type;
        const externalLink = linkById(host.graph, slot?.link);
        if (externalLink) externalLink.type = type;
        host.setDirtyCanvas?.(true, true);
    }
}

function keepCompatibleOutputs(node, type) {
    if (!concrete(type)) return;
    for (const id of [...(node.outputs?.[0]?.links ?? [])]) {
        const link = linkById(node.graph, id);
        const target = node.graph?.getNodeById?.(link?.target_id);
        const slot = target?.inputs?.[link?.target_slot];
        if (!slot) continue;

        const valid = globalThis.LiteGraph?.isValidConnection?.(type, slot.type)
            ?? (slot.type === NEUTRAL || slot.type === type);
        if (!valid) target.disconnectInput?.(link.target_slot);
    }
}

function setType(node, type, link, pruneOutputs = true) {
    const next = concrete(type) ? type : NEUTRAL;
    const input = node.inputs?.[0];
    const output = node.outputs?.[0];
    if (!input || !output) return;

    // Keep the cleaner's original backend names so existing workflows still execute.
    const cleaner = node.comfyClass === "ConditionalCleanVRAM" || node.type === "ConditionalCleanVRAM";
    input.name = cleaner ? "image" : "value";
    input.label = "in";
    output.name = cleaner ? "image" : "out";
    output.label = "out";
    input.type = next;
    output.type = next;
    node.properties ??= {};
    node.properties.yp_bridge_type = next;

    if (link) {
        link.type = next;
        updateBoundary(node, next, link);
    }
    if (pruneOutputs) keepCompatibleOutputs(node, next);
    for (const id of output.links ?? []) {
        const downstream = linkById(node.graph, id);
        if (downstream) downstream.type = next;
    }
    node.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function syncBridge(node) {
    if (app.configuringGraph || !node?.graph) return;
    const link = linkById(node.graph, node.inputs?.[0]?.link);
    const type = sourceType(node.graph, link);
    if (node.__ypBridgeRestoring && !concrete(type)) return;
    setType(node, type, link);
}

function syncBridgesFor(subgraph) {
    for (const bridge of bridges) {
        if (bridge.graph === subgraph) syncBridge(bridge);
    }
}

function watchHost(host) {
    if (!host?.subgraph || watchedHosts.has(host)) return;
    watchedHosts.add(host);

    const original = host.onConnectionsChange;
    host.onConnectionsChange = function (...args) {
        const result = original?.apply(this, args);
        if (args[0] === 1) syncBridgesFor(this.subgraph);
        return result;
    };
    watchGraph(host.subgraph);
}

function watchGraph(graph) {
    if (!graph || watchedGraphs.has(graph)) return;
    watchedGraphs.add(graph);

    const original = graph.onNodeAdded;
    graph.onNodeAdded = function (node) {
        original?.call(this, node);
        if (node?.subgraph) {
            watchHost(node);
            syncBridgesFor(node.subgraph);
        }
        if (isBridge(node)) setupBridge(node);
    };

    for (const node of graphNodes(graph)) {
        if (node?.subgraph) watchHost(node);
    }
}

function setupBridge(node) {
    bridges.add(node);
    watchGraph(node.graph?.rootGraph ?? node.graph);
    watchGraph(node.graph);
    for (const host of hostNodes(node.graph)) watchHost(host);
    syncBridge(node);
}

app.registerExtension({
    name: "YP.Utils.UniversalBridge.TypePropagation",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (!PASSTHROUGH_CLASSES.has(nodeData.name)) return;

        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function (...args) {
            const result = created?.apply(this, args);
            queueMicrotask(() => setupBridge(this));
            return result;
        };

        const added = nodeType.prototype.onAdded;
        nodeType.prototype.onAdded = function (...args) {
            const result = added?.apply(this, args);
            queueMicrotask(() => setupBridge(this));
            return result;
        };

        const changed = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (...args) {
            const result = changed?.apply(this, args);
            if (args[0] === 1 && args[1] === 0) syncBridge(this);
            return result;
        };

        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function (info) {
            const result = configured?.apply(this, arguments);
            // Restore typed sockets immediately, before links are rehydrated.
            this.__ypBridgeRestoring = app.configuringGraph;
            setType(this, info?.properties?.yp_bridge_type, null, false);
            queueMicrotask(() => setupBridge(this));
            return result;
        };

        const serialized = nodeType.prototype.onSerialize;
        nodeType.prototype.onSerialize = function (data) {
            serialized?.apply(this, arguments);
            data.properties ??= {};
            data.properties.yp_bridge_type =
                this.properties?.yp_bridge_type ?? NEUTRAL;
        };

        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function (...args) {
            bridges.delete(this);
            return removed?.apply(this, args);
        };
    },

    loadedGraphNode(node) {
        if (isBridge(node)) queueMicrotask(() => setupBridge(node));
    },

    afterConfigureGraph() {
        for (const bridge of bridges) {
            bridge.__ypBridgeRestoring = false;
            setupBridge(bridge);
        }
    },
});
