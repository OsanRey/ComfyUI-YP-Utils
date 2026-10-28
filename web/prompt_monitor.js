import { app } from "../../scripts/app.js";

const NODE_CLASS = "YP_PromptMonitor";
const DISPLAY_WIDGET = "final_prompt";

function executionText(message) {
    let value = message?.yp_prompt_monitor;
    if (Array.isArray(value)) value = value.join("\n");
    return value == null ? "" : String(value);
}

function setWidgetValue(widget, value) {
    if (!widget) return;
    try { widget.value = value; } catch (_) {}
    if (widget.inputEl) {
        try {
            widget.inputEl.value = value;
            widget.inputEl.readOnly = true;
        } catch (_) {}
    }
    try { widget.callback?.(value); } catch (_) {}
}

function getSourceWidget(node) {
    return node.widgets?.find((w) => w.name === DISPLAY_WIDGET);
}

function rootGraphFor(node) {
    return node?.graph?.rootGraph ?? app.rootGraph ?? app.graph;
}

function containingSubgraphNodes(sourceNode) {
    const sourceGraph = sourceNode?.graph;
    const root = rootGraphFor(sourceNode);
    if (!sourceGraph || !root || sourceGraph === root) return [];

    const result = [];
    const visited = new Set();

    function walk(graph) {
        if (!graph || visited.has(graph)) return;
        visited.add(graph);

        for (const n of graph._nodes ?? graph.nodes ?? []) {
            if (!n?.subgraph) continue;
            if (n.subgraph === sourceGraph) result.push(n);
            walk(n.subgraph);
        }
    }

    walk(root);
    return result;
}

function hostInputForPromotedWidget(host, sourceNode) {
    if (!host?.subgraph) return null;

    for (const hostInput of host.inputs ?? []) {
        const boundaryInput = hostInput?._subgraphSlot;
        if (!boundaryInput) continue;

        for (const linkId of boundaryInput.linkIds ?? []) {
            const link = host.subgraph.getLink?.(linkId);
            if (!link) continue;

            let resolved;
            try { resolved = link.resolve(host.subgraph); } catch (_) { continue; }

            const inputNode = resolved?.inputNode;
            const targetInput = resolved?.input ?? resolved?.targetInput;

            if (inputNode !== sourceNode || !targetInput) continue;

            let targetWidget = null;
            try { targetWidget = inputNode.getWidgetFromSlot?.(targetInput); } catch (_) {}

            if (
                targetWidget?.name === DISPLAY_WIDGET ||
                targetInput?.widget?.name === DISPLAY_WIDGET ||
                targetInput?.name === DISPLAY_WIDGET
            ) {
                return hostInput;
            }
        }
    }

    return null;
}

function updatePromotedHostWidget(sourceNode, value) {
    for (const host of containingSubgraphNodes(sourceNode)) {
        const hostInput = hostInputForPromotedWidget(host, sourceNode);
        if (!hostInput) continue;

        let hostWidget = null;
        try { hostWidget = host.getWidgetFromSlot?.(hostInput); } catch (_) {}

        if (!hostWidget) {
            hostWidget = host.widgets?.find(
                (w) =>
                    w.name === hostInput.name ||
                    w.name === DISPLAY_WIDGET ||
                    w.label === hostInput.label
            );
        }

        setWidgetValue(hostWidget, value);
        host.setDirtyCanvas?.(true, true);
        host.graph?.setDirtyCanvas?.(true, true);
    }
}

app.registerExtension({
    name: "YP.Utils.PromptMonitor",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_CLASS) return;

        const originalCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            originalCreated?.apply(this, arguments);
            const widget = getSourceWidget(this);
            if (widget?.inputEl) {
                try { widget.inputEl.readOnly = true; } catch (_) {}
            }
        };

        const originalExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            originalExecuted?.apply(this, arguments);
            const text = executionText(message);
            setWidgetValue(getSourceWidget(this), text);
            updatePromotedHostWidget(this, text);
            this.setDirtyCanvas?.(true, true);
            this.graph?.setDirtyCanvas?.(true, true);
        };
    },
});
