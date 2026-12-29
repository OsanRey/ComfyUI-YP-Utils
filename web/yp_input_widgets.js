import { app } from "../../scripts/app.js";

export function setWidgetChoices(widget, values) {
    widget.options ??= {};
    const current = widget.options.values;
    // Promoted options live in ComfyUI's reactive store. Replacing an equal
    // array invalidates every widget on the host, including active edits.
    if (Array.isArray(current) && current.length === values.length
        && current.every((value, index) => value === values[index])) return;
    widget.options.values = values;
}

export function subgraphHosts(subgraph) {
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
    visit(subgraph?.rootGraph ?? app.rootGraph ?? app.graph);
    return hosts;
}

// Promoting a field leaves the inner widget's value unchanged. Follow its
// link through each Subgraph boundary to the widget actually being edited.
export function inputWidgets(node, name, seen = new Set()) {
    if (!node || seen.has(node)) return [];
    const next = new Set(seen); next.add(node);
    const input = node.inputs?.find(slot => slot.name === name);
    if (input?.link == null) {
        const widget = input?._widget ?? (input ? node.getWidgetFromSlot?.(input) : null)
            ?? node.widgets?.find(item => item.name === name);
        return widget ? [widget] : [];
    }
    const graph = node.graph;
    const link = graph?.getLink?.(input.link) ?? graph?.links?.get?.(input.link) ?? graph?.links?.[input.link];
    if (!link) return [];
    if (graph.inputNode && String(link.origin_id) === String(graph.inputNode.id)) {
        const boundary = graph.inputs?.[link.origin_slot] ?? graph.inputNode.slots?.[link.origin_slot];
        return subgraphHosts(graph).flatMap(host => {
            const slot = host.inputs?.find(slot => slot._subgraphSlot === boundary
                || (boundary?.id != null && slot._subgraphSlot?.id === boundary.id)) ?? host.inputs?.[link.origin_slot];
            return slot ? inputWidgets(host, slot.name, next) : [];
        });
    }
    const source = graph.getNodeById?.(link.origin_id);
    if (source?.__ypFieldSender) {
        const port = source.properties?.yp_signal_ports?.[link.origin_slot];
        return port ? inputWidgets(source.__ypFieldSender, port.input, next) : [];
    }
    if (source?.type === "Reroute") return inputWidgets(source, source.inputs?.[0]?.name, next);
    if (source?.type === "PrimitiveBoolean") return inputWidgets(source, "value", next);
    return source?.type === "PrimitiveNode" && source.widgets?.[0] ? [source.widgets[0]] : [];
}
