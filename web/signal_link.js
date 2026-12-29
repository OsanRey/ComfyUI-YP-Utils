import { app } from "../../scripts/app.js";

const SIGNAL = "YP_Signal";
const CONTROL_PANEL = "YP_SignalControlPanel";
const ANY = "*";
const MAX_SIGNAL_OUTPUTS = 64;
const signals = new Set();
const panels = new Set();
const watchedGraphs = new WeakSet();
const watchedHosts = new WeakSet();
const pending = new WeakSet();
const syncing = new WeakSet();

const kind = (node) => {
    const name = node?.comfyClass ?? node?.type;
    return name === SIGNAL ? SIGNAL : null;
};
const concrete = (type) => type != null && type !== "" && type !== ANY;
const nodes = (graph) => graph?.nodes ?? graph?._nodes ?? [];
const rootOf = (node) => node?.graph?.rootGraph ?? node?.graph;
const linkById = (graph, id) => id == null ? null :
    graph?.links instanceof Map ? graph.links.get(id) ?? null :
    graph?.links?.[id] ?? null;

function liveMembers(registry, root) {
    const result = [];
    for (const node of registry) {
        if (rootOf(node) !== root) continue;
        if (!node.graph || ![...nodes(node.graph)].includes(node)) {
            registry.delete(node);
            continue;
        }
        result.push(node);
    }
    return result;
}

function graphs(root) {
    const result = [];
    const seen = new Set();
    function visit(graph) {
        if (!graph || seen.has(graph)) return;
        seen.add(graph);
        result.push(graph);
        for (const child of graph.subgraphs?.values?.() ?? []) visit(child);
    }
    visit(root);
    return result;
}

function hosts(subgraph) {
    const root = subgraph?.rootGraph;
    if (!root || root === subgraph) return [];
    return graphs(root).flatMap((graph) =>
        [...nodes(graph)].filter((node) => node?.subgraph === subgraph)
    );
}

function instanceCount(graph, seen = new Set()) {
    if (!graph) return 0;
    if (graph.rootGraph === graph) return 1;
    if (seen.has(graph)) return 0;
    const next = new Set(seen);
    next.add(graph);
    return hosts(graph).reduce((count, host) =>
        count + instanceCount(host.graph, next), 0);
}

function hostSlot(host, boundary, index, direction) {
    const slots = host[direction];
    return slots?.find((slot) =>
        slot._subgraphSlot === boundary ||
        (boundary?.id && slot._subgraphSlot?.id === boundary.id)
    ) ?? slots?.[index];
}

function sourceTypes(graph, link, seen = new Set()) {
    if (!graph || !link || seen.has(link)) return [];
    seen.add(link);

    if (String(link.origin_id) === String(graph.inputNode?.id)) {
        const index = link.origin_slot;
        const boundary = graph.inputs?.[index];
        if (!boundary) return [];
        return hosts(graph).flatMap((host) => {
            const slot = hostSlot(host, boundary, index, "inputs");
            const parentLink = linkById(host.graph, slot?.link);
            return sourceTypes(host.graph, parentLink, new Set(seen));
        });
    }

    const source = graph.getNodeById?.(link.origin_id) ??
        [...nodes(graph)].find((node) => String(node.id) === String(link.origin_id));
    const type = source?.outputs?.[link.origin_slot]?.type;
    return Array(instanceCount(graph)).fill(
        concrete(type) ? type : concrete(link.type) ? link.type : ANY
    );
}

function channel(node) {
    return String(node.widgets?.find((w) => w.name === "channel")?.value ?? "").trim();
}

function sourcePortName(graph, link) {
    if (!graph || !link) return "";
    const source = graph.getNodeById?.(link.origin_id) ??
        [...nodes(graph)].find((node) => String(node.id) === String(link.origin_id));
    const slot = String(link.origin_id) === String(graph.inputNode?.id)
        ? graph.inputs?.[link.origin_slot]
        : source?.outputs?.[link.origin_slot];
    return String(slot?.label || slot?.name || "").trim();
}

const valueName = (index) => index === 0 ? "value" : `value_${index + 1}`;
const isValue = (slot) => /^value(?:_([2-9]|[1-5]\d|6[0-4]))?$/.test(slot?.name ?? "");
let nextIdentity = 0;
const wiredInputs = (node) => (node.inputs ?? []).filter((slot) => isValue(slot) && slot.link != null);
const hasOutputConnections = (node) => node.outputs?.some((slot) => slot.links?.length) ?? false;
const receiverInputLocked = (node) => !!channel(node) && !wiredInputs(node).length &&
    (hasOutputConnections(node) || (node.__ypSignalRole === "RECEIVER" && !!channel(node)));
const bridgeOff = (node) => !channel(node) &&
    node.widgets?.find((widget) => widget.name === "bridge_mode")?.value === "OFF";
const modeFor = (node, modes) => channel(node) ? modes.get(channel(node)) :
    modes.get(node.properties?.yp_bridge_id) ?? (bridgeOff(node) ? "BYPASS" : "ACTIVE");

function notifySlots(node, direction) {
    node.graph?.trigger?.("node:slot-label:changed", { nodeId: node.id, slotType: direction });
}

function updateChannelHint(node) {
    const widget = node.widgets?.find((widget) => widget.name === "channel");
    if (!widget) return;
    widget.options ??= {};
    widget.label = "Канал";
    widget.options.tooltip = "Пустой канал — локальный мост. Для выноса настроек задайте двум Signal один канал и соедините выходы одного с полями ноды. На втором появятся соответствующие входы.";
    const hint = !channel(node) ? node.properties?.yp_bridge_id ?? "" : "";
    if (widget.options.placeholder !== hint) {
        widget.options.placeholder = hint;
        notifySlots(node, 1);
    }
    if (widget.__ypBridgeHintHooked) return;
    widget.__ypBridgeHintHooked = true;
    // Native Nodes 2.0 forwards these options to its text input. The ID is
    // a placeholder only: neither focus nor blur writes it into the channel.
    const focus = widget.options.onFocus;
    const blur = widget.options.onBlur;
    widget.options.onFocus = function (event) {
        focus?.call(this, event);
        if (event?.target) event.target.placeholder = "";
    };
    widget.options.onBlur = function (event) {
        blur?.call(this, event);
        if (event?.target) event.target.placeholder =
            !channel(node) ? node.properties?.yp_bridge_id ?? "" : "";
    };
    // Current Litegraph's legacy canvas uses drawWidget. Its edit dialog
    // continues to receive the actual empty value, just like Nodes 2.0.
    const draw = widget.drawWidget;
    if (typeof draw === "function") {
        widget.drawWidget = function (ctx, options) {
            const result = draw.call(this, ctx, options);
            if (!channel(node) && options.showText !== false) {
                ctx.save();
                ctx.fillStyle = "#8d929a";
                ctx.textAlign = "right";
                ctx.fillText(node.properties?.yp_bridge_id ?? "",
                    options.width - 30, this.labelBaseline ?? this.y + this.height * 0.7);
                ctx.restore();
            }
            return result;
        };
    }
}

function ensureState(node) {
    node.properties ??= {};
    const props = node.properties;
    props.yp_signal_uid ??= globalThis.crypto?.randomUUID?.() ??
        `signal-${Date.now()}-${++nextIdentity}`;
    props.yp_signal_input_ids ??= {};
    const root = rootOf(node);
    // Registration order can change during reload/subgraph restoration.
    // Resolve collisions from the saved graph order, including not-yet-registered nodes.
    const members = graphs(root).flatMap((graph) => [...nodes(graph)])
        .filter((member) => kind(member) && !channel(member));
    if (!channel(node) && (!props.yp_bridge_id ||
        members.find((member) => member.properties?.yp_bridge_id === props.yp_bridge_id && member !== node &&
            members.indexOf(member) < members.indexOf(node)))) {
        const used = new Set(members.map((member) => member.properties?.yp_bridge_id));
        let number = 0;
        do { number++; } while (used.has(`@bridge_${number}`));
        props.yp_bridge_id = `@bridge_${number}`;
    }
    // Previous versions duplicated a single value. Fold those wires into the
    // first socket without disconnecting any link before adopting a port map.
    if (props.yp_signal_version !== 2) {
        const first = node.outputs?.[0];
        if (first) {
            first.links = [...new Set((node.outputs ?? []).flatMap((slot) => slot.links ?? []))];
            for (const id of first.links) {
                const link = linkById(node.graph, id);
                if (link) link.origin_slot = 0;
            }
            for (let i = (node.outputs?.length ?? 0) - 1; i > 0; i--) {
                node.outputs[i].links = [];
                node.removeOutput?.(i);
            }
        }
        props.yp_signal_version = 2;
    }
    let widget = node.widgets?.find((w) => w.name === "port_map");
    if (!widget) widget = node.addWidget?.("text", "port_map", "", null, { hidden: true });
    if (widget) {
        widget.hidden = true;
        widget.options ??= {};
        widget.options.hidden = true;
    }
    let mode = node.widgets?.find((widget) => widget.name === "bridge_mode");
    if (!mode) mode = node.addWidget?.("combo", "bridge_mode",
        props.yp_bridge_mode ?? "ON", null, { values: ["ON", "OFF"] });
    if (mode) {
        mode.label = "Ветка";
        mode.hidden = !!channel(node);
        mode.options ??= {};
        mode.options.tooltip = "ON — обычная обработка. OFF — действие, выбранное стрелкой в Signal Control Panel. Без панели отключается зависимая ветка после моста.";
        mode.options.hidden = mode.hidden;
        if (!mode.__ypBridgeHooked) {
            mode.__ypBridgeHooked = true;
            if (props.yp_bridge_mode) mode.value = props.yp_bridge_mode;
            const callback = mode.callback;
            mode.callback = function (value, ...args) {
                const result = callback?.call(this, value, ...args);
                props.yp_bridge_mode = value === "OFF" ? "OFF" : "ON";
                if (!channel(node)) {
                    for (const panel of liveMembers(panels, rootOf(node))) {
                        let updated = false;
                        for (const row of controlRows(panel)) {
                            if (row.channel.trim() !== props.yp_bridge_id) continue;
                            row.mode = props.yp_bridge_mode === "OFF" ? "BYPASS" : "ACTIVE";
                            updated = true;
                        }
                        if (updated) renderPanel(panel);
                    }
                }
                schedule(rootOf(node));
                node.graph?.change?.();
                return result;
            };
        }
        props.yp_bridge_mode = mode.value === "OFF" ? "OFF" : "ON";
    }
    let identity = node.widgets?.find((widget) => widget.name === "bridge_id");
    if (!identity) identity = node.addWidget?.("text", "bridge_id", "", null, { read_only: true });
    if (identity) {
        identity.label = "bridge ID";
        identity.value = props.yp_bridge_id ?? "";
        identity.hidden = true;
        identity.options ??= {};
        identity.options.hidden = identity.hidden;
        identity.options.read_only = true;
    }
    updateChannelHint(node);
    const visible = !channel(node);
    if (node.__ypBridgeVisible !== visible) {
        node.__ypBridgeVisible = visible;
        notifySlots(node, 1);
    }
}

function inputIdentity(node, slot) {
    const ids = node.properties.yp_signal_input_ids;
    return ids[slot.name] ??= `${node.properties.yp_signal_uid}:${slot.name}`;
}

function sourcePorts(node) {
    return wiredInputs(node).map((slot) => {
        const link = linkById(node.graph, slot.link);
        const types = sourceTypes(node.graph, link);
        return { id: inputIdentity(node, slot), input: slot.name,
            name: sourcePortName(node.graph, link) || types[0] || "value",
            type: types[0] ?? ANY, available: types.length > 0 };
    });
}

function bridgePorts(node, wired) {
    const ports = [];
    for (const [index, input] of node.inputs.filter(isValue).entries()) {
        const id = inputIdentity(node, input);
        const source = wired.find((port) => port.id === id);
        if (source) {
            ports.push(source);
            continue;
        }
        // Keep the pair in place even when only its downstream end is wired.
        const output = node.outputs.find((slot) => slot._ypSignalPortId === id) ?? node.outputs[index];
        if (!output?.links?.length) continue;
        if (output._ypSignalPortId && ![id, "neutral", "legacy"].includes(output._ypSignalPortId)) continue;
        output._ypSignalPortId = id;
        const targets = output.links.map((key) => {
            const link = linkById(node.graph, key);
            if (!link) return null;
            return node.graph.getNodeById?.(link.target_id)?.inputs?.[link.target_slot];
        }).filter(Boolean);
        const target = targets.find((slot) => concrete(slot.type)) ?? targets[0];
        ports.push({ id, input: input.name, type: target?.type ?? ANY,
            name: target?.label || target?.name || input.name, pending: true });
    }
    return ports;
}

function syncInputs(node, receiving, ports) {
    const before = [...(node.inputs ?? [])];
    if (receiving) {
        for (let i = before.length - 1; i >= 0; i--) {
            if (isValue(before[i]) && before[i].link == null) node.removeInput?.(i);
        }
    } else {
        const reserved = new Set(ports.filter((port) => port.pending).map((port) => port.input));
        const occupied = (slot) => slot.link != null || reserved.has(slot.name);
        const connected = before.filter((slot) => isValue(slot) && occupied(slot));
        const free = before.filter((slot) => isValue(slot) && !occupied(slot));
        const spare = connected.length < MAX_SIGNAL_OUTPUTS ? free[0] : null;
        for (let i = (node.inputs?.length ?? 0) - 1; i >= 0; i--) {
            const slot = node.inputs[i];
            if (isValue(slot) && !occupied(slot) && slot !== spare) node.removeInput?.(i);
        }
        if (!spare && connected.length < MAX_SIGNAL_OUTPUTS) {
            const used = new Set((node.inputs ?? []).map((slot) => slot.name));
            const name = Array.from({ length: MAX_SIGNAL_OUTPUTS }, (_, i) => valueName(i))
                .find((name) => !used.has(name));
            node.addInput?.(name, ANY);
        }
        const slots = node.inputs ?? [];
        const ordered = [...slots.filter((slot) => !isValue(slot)), ...connected,
            ...slots.filter((slot) => isValue(slot) && !occupied(slot))];
        if (ordered.some((slot, i) => slot !== slots[i])) node.inputs = ordered;
        for (const [index, slot] of (node.inputs ?? []).entries()) {
            const link = linkById(node.graph, slot.link);
            if (link) link.target_slot = index;
            if (isValue(slot) && !occupied(slot)) {
                slot.type = ANY;
                slot.label = connected.length ? "+ value" : "value";
            }
        }
    }
    const changed = before.length !== node.inputs?.length ||
        before.some((slot, index) => slot !== node.inputs[index]);
    if (changed) notifySlots(node, 1);
    return changed;
}

function syncOutputs(node, ports) {
    const before = [...(node.outputs ?? [])];
    const wanted = new Set(ports.map((port) => port.id));
    // The original neutral socket becomes the first real port, keeping wires.
    if (ports.length && before[0] && (!before[0]._ypSignalPortId ||
        ["neutral", "legacy"].includes(before[0]._ypSignalPortId))) {
        before[0]._ypSignalPortId = ports[0].id;
    }
    for (let i = (node.outputs?.length ?? 0) - 1; i >= 0; i--) {
        if (!wanted.has(node.outputs[i]._ypSignalPortId)) node.removeOutput?.(i);
    }
    const ordered = ports.map((port) => {
        let slot = node.outputs?.find((slot) => slot._ypSignalPortId === port.id);
        if (!slot) slot = node.addOutput?.("value", port.type);
        slot._ypSignalPortId = port.id;
        return slot;
    });
    if (ordered.some((slot, i) => slot !== node.outputs[i])) node.outputs = ordered;
    let changed = before.length !== ordered.length || before.some((slot, i) => slot !== ordered[i]);
    for (const [index, port] of ports.entries()) {
        const output = node.outputs[index];
        changed ||= output.label !== port.name || output.type !== port.type;
        output.name = valueName(index);
        output.label = port.name;
        output.type = port.type;
        for (const id of [...(output.links ?? [])]) {
            const link = linkById(node.graph, id);
            if (!link) continue;
            link.origin_slot = index;
            const target = node.graph?.getNodeById?.(link.target_id);
            const input = target?.inputs?.[link.target_slot];
            if (input && concrete(port.type)) {
                const valid = globalThis.LiteGraph?.isValidConnection?.(port.type, input.type)
                    ?? (input.type === ANY || input.type === port.type);
                if (!valid) { target.disconnectInput?.(link.target_slot); continue; }
            }
            link.type = port.type;
        }
        syncOutputBoundary(node, port.type, index);
    }
    if (changed) notifySlots(node, 2);
    return changed;
}

function applyPorts(node, ports, role, status, reverse = false) {
    let changed = role === "INPUTS" ? syncFieldInputs(node, ports) : syncInputs(node, role === "RECEIVER", ports);
    let inputsChanged = false;
    for (const port of ports) {
        const input = node.inputs?.find((slot) => slot.name === port.input);
        if (!input || (input.link == null && !port.pending)) continue;
        inputsChanged ||= input.label !== port.name || input.type !== port.type;
        input.label = port.name;
        input.type = port.type;
        const link = linkById(node.graph, input.link);
        if (link) { link.type = port.type; syncInputBoundary(node, port.type, link); }
    }
    if (inputsChanged) notifySlots(node, 1);
    let visible = ports;
    if (role === "INPUTS") visible = [];
    else if (reverse && ports.length < MAX_SIGNAL_OUTPUTS) {
        visible = [...ports, { id: "field-spare", name: "+ value", type: ANY }];
    } else if (!channel(node) && role === "SOURCE" && ports.length < MAX_SIGNAL_OUTPUTS) {
        const spare = node.inputs.filter(isValue)[ports.length];
        if (spare) visible = [...ports, { id: inputIdentity(node, spare), name: "+ value", type: ANY }];
    }
    changed = syncOutputs(node, visible) || changed;
    const saved = ports.map(({ id, input, name, type }) => ({ id, input, name, type }));
    const spec = JSON.stringify({ version: 2, role,
        ports: role === "WAITING" ? [] : saved.map(({ id, input }) => ({ id, input })) });
    const widget = node.widgets?.find((w) => w.name === "port_map");
    changed ||= widget?.value !== spec;
    if (widget) widget.value = spec;
    node.properties.yp_signal_ports = saved;
    node.properties.yp_signal_role = role;
    const types = [...new Set(ports.map((port) => port.type))];
    const type = types.length === 1 ? types[0] : `${ports.length} ports`;
    display(node, type || ANY, role, status);
    if (changed) {
        const size = node.computeSize?.();
        if (size) node.setSize?.([Math.max(node.size?.[0] ?? 0, size[0]), size[1]]);
    }
    return changed;
}

function display(node, type, role, status) {
    node.properties ??= {};
    const changed = node.properties.yp_signal_type !== type ||
        node.__ypSignalRole !== role || node.__ypSignalStatus !== status;
    node.properties.yp_signal_type = type;
    node.__ypSignalRole = role;
    node.__ypSignalStatus = status;
    const base = node.__ypSignalBaseTitle ?? "Signal";
    const state = { bridge: "", connected: "", waiting: "ожидание", bypassed: "OFF",
        skipped: "← пропуск", conflict: "конфликт", "no source": "нет источника" }[status] ?? status;
    const roleLabel = !channel(node) ? "Мост" : role === "INPUTS" ? "Входы" : role === "SOURCE" ? "Передатчик" : role === "RECEIVER" ? "Приёмник" : "Signal";
    const title = `${base} · ${roleLabel} · ${type}${state ? ` · ${state}` : ""}`;
    if (node.title !== title) node.title = title;
    if (changed) node.setDirtyCanvas?.(true, true);
}

function controlRows(node) {
    return node.__ypPanelRows ?? [];
}

function controlModes(root) {
    const modes = new Map();
    for (const panel of liveMembers(panels, root)) {
        for (const row of controlRows(panel)) {
            const name = String(row.channel ?? "").trim();
            if (!name) continue;
            const mode = row.mode === "BYPASS" ? (row.direction === "before" ? "SKIP" : "BYPASS") : "ACTIVE";
            if (modes.has(name) && modes.get(name) !== mode) modes.set(name, "CONFLICT");
            else if (!modes.has(name)) modes.set(name, mode);
        }
    }
    return modes;
}

function syncInputBoundary(node, type, link) {
    const graph = node.graph;
    if (String(link?.origin_id) !== String(graph?.inputNode?.id)) return;
    const index = link.origin_slot;
    const boundary = graph.inputs?.[index];
    if (!boundary) return;
    boundary.type = type;
    link.type = type;
    for (const host of hosts(graph)) {
        watchHost(host);
        const slot = hostSlot(host, boundary, index, "inputs");
        if (slot) slot.type = type;
        const external = linkById(host.graph, slot?.link);
        if (external) external.type = type;
        host.setDirtyCanvas?.(true, true);
    }
}

function syncOutputBoundary(node, type, outputIndex = 0) {
    const graph = node.graph;
    for (const id of node.outputs?.[outputIndex]?.links ?? []) {
        const link = linkById(graph, id);
        if (String(link?.target_id) !== String(graph?.outputNode?.id)) continue;
        const index = link.target_slot;
        const boundary = graph.outputs?.[index];
        if (!boundary) continue;
        boundary.type = type;
        link.type = type;
        for (const host of hosts(graph)) {
            watchHost(host);
            const slot = hostSlot(host, boundary, index, "outputs");
            if (slot) {
                slot.type = type;
                for (const externalId of [...(slot.links ?? [])]) {
                    const external = linkById(host.graph, externalId);
                    if (!external) continue;
                    const target = host.graph?.getNodeById?.(external.target_id);
                    const input = target?.inputs?.[external.target_slot];
                    if (input && concrete(type)) {
                        const valid = globalThis.LiteGraph?.isValidConnection?.(type, input.type)
                            ?? (input.type === ANY || input.type === type);
                        if (!valid) {
                            target.disconnectInput?.(external.target_slot);
                            continue;
                        }
                    }
                    external.type = type;
                }
            }
            host.setDirtyCanvas?.(true, true);
        }
    }
}


function parseRows(value) {
    let raw;
    try {
        raw = typeof value === "string" ? JSON.parse(value) : value;
    } catch {
        raw = [];
    }
    if (!Array.isArray(raw)) return [];
    return raw.filter((row) => row && typeof row === "object")
        .map((row) => ({
            channel: String(row.channel ?? "").trim(),
            mode: row.mode === "BYPASS" ? "BYPASS" : "ACTIVE",
            direction: row.direction === "before" ? "before" : "after",
        }));
}

function panelElement(tag, style = {}, text = "") {
    const element = document.createElement(tag);
    Object.assign(element.style, style);
    if (text) element.textContent = text;
    return element;
}

function panelChanged(node) {
    node.setDirtyCanvas?.(true, true);
    node.graph?.change?.();
    schedule(rootOf(node));
}

function renderPanel(node) {
    const body = node.__ypPanelBody;
    if (!body) return;
    body.replaceChildren();
    node.__ypPanelViews = [];
    const rows = controlRows(node);
    for (const row of rows) {
        const line = panelElement("div", {
            display: "grid", gridTemplateColumns: "minmax(80px, 1fr) 38px 28px 58px 65px 40px 18px",
            alignItems: "center", gap: "4px", minHeight: "28px",
        });
        const name = panelElement("input", {
            width: "100%", minWidth: "0", boxSizing: "border-box",
            background: "#292b30", color: "#eee", border: "1px solid #45474d",
            borderRadius: "4px", padding: "4px",
        });
        name.value = row.channel;
        name.placeholder = "channel / @bridge_1";
        name.title = "Wireless channel or a local bridge ID";
        name.addEventListener("input", () => {
            row.channel = name.value.trim();
            panelChanged(node);
        });
        name.addEventListener("change", () => {
            row.channel = name.value.trim();
            name.value = row.channel;
            panelChanged(node);
        });
        const toggle = panelElement("button", {
            border: "0", borderRadius: "4px", cursor: "pointer", padding: "5px 0",
            color: "white", background: row.mode === "BYPASS" ? "#6b4d36" : "#28764a",
        }, row.mode === "BYPASS" ? "OFF" : "ON");
        toggle.title = "ON — обычная обработка. OFF — применить действие выбранной стрелки.";
        toggle.addEventListener("click", () => {
            row.mode = row.mode === "BYPASS" ? "ACTIVE" : "BYPASS";
            toggle.textContent = row.mode === "BYPASS" ? "OFF" : "ON";
            toggle.style.background = row.mode === "BYPASS" ? "#6b4d36" : "#28764a";
            panelChanged(node);
        });
        const direction = panelElement("button", {
            border: "1px solid #50545a", borderRadius: "4px", cursor: "pointer",
            background: "#30353b", color: "#ddd", padding: "4px 0",
        }, row.direction === "before" ? "←" : "→");
        direction.title = "← Пропустить обработку до Signal по совместимым типам. → Отключить зависимую ветку после Signal. Действует при OFF.";
        direction.addEventListener("click", () => {
            row.direction = row.direction === "before" ? "after" : "before";
            direction.textContent = row.direction === "before" ? "←" : "→";
            panelChanged(node);
        });
        const type = panelElement("span", { color: "#b3c7dd", overflow: "hidden", textOverflow: "ellipsis" }, ANY);
        const status = panelElement("span", { color: "#c9cbd0", overflow: "hidden", textOverflow: "ellipsis" }, "waiting");
        const count = panelElement("span", { color: "#9298a1", fontSize: "10px" }, "0 → 0");
        const remove = panelElement("button", {
            border: "0", background: "transparent", color: "#bcbec3", cursor: "pointer",
        }, "×");
        remove.title = "Remove channel";
        remove.addEventListener("click", () => {
            rows.splice(rows.indexOf(row), 1);
            renderPanel(node);
            panelChanged(node);
        });
        line.append(name, toggle, direction, type, status, count, remove);
        body.append(line);
        node.__ypPanelViews.push({ row, type, status, count });
    }
    const add = panelElement("button", {
        alignSelf: "flex-start", background: "#30353b", color: "#ddd",
        border: "1px solid #50545a", borderRadius: "4px", padding: "5px 9px",
        cursor: "pointer", marginTop: "5px",
    }, "+ Add signal");
    add.addEventListener("click", () => {
        rows.push({ channel: "", mode: "ACTIVE" });
        renderPanel(node);
        panelChanged(node);
        body.querySelectorAll("input")[rows.length - 1]?.focus();
    });
    body.append(add);
    node.setSize?.([420, Math.max(96, 68 + rows.length * 30)]);
    node.setDirtyCanvas?.(true, true);
}

function setupPanel(node) {
    if (node.__ypPanelBody || typeof document === "undefined") return;
    panels.add(node);
    const old = node.widgets?.findIndex((widget) => widget.name === "channels") ?? -1;
    node.__ypPanelRows = parseRows(old >= 0 ? node.widgets[old].value : "[]");
    if (old >= 0) node.widgets.splice(old, 1);
    const body = panelElement("div", {
        display: "flex", flexDirection: "column", gap: "3px", width: "100%",
        boxSizing: "border-box", padding: "3px 5px", fontSize: "11px",
    });
    node.__ypPanelBody = body;
    node.__ypPanelWidget = node.addDOMWidget("channels", "YP_SIGNAL_CHANNELS", body, {
        hideOnZoom: false,
        getMinHeight: () => 34 + controlRows(node).length * 30,
        getValue: () => JSON.stringify(controlRows(node)),
        setValue: (value) => {
            node.__ypPanelRows = parseRows(value);
            renderPanel(node);
            schedule(rootOf(node));
        },
    });
    renderPanel(node);
    schedule(rootOf(node));
}

function updatePanels(root, sources, receivers, byChannel, modes) {
    for (const panel of liveMembers(panels, root)) {
        for (const view of panel.__ypPanelViews ?? []) {
            const name = view.row.channel.trim();
            if (name.startsWith("@bridge_")) {
                const bridges = liveMembers(signals, root).filter((node) =>
                    !channel(node) && node.properties?.yp_bridge_id === name);
                const bridgeCount = bridges.reduce((sum, node) => sum + instanceCount(node.graph), 0);
                const consumers = bridges.reduce((sum, node) => sum +
                    new Set((node.outputs ?? []).flatMap((slot) => slot.links ?? [])
                        .map((id) => linkById(node.graph, id)?.target_id).filter((id) => id != null)).size
                        * instanceCount(node.graph), 0);
                const ports = bridges[0]?.properties?.yp_signal_ports ?? [];
                view.type.textContent = bridges[0]?.properties?.yp_signal_type ?? ANY;
                view.type.title = ports.map((port) => `${port.name}: ${port.type}`).join("\n");
                view.status.textContent = bridges[0]?.__ypSignalStatus ?? "not found";
                view.count.textContent = `${bridgeCount} → ${consumers}`;
                view.count.title = `${bridgeCount} bridge / ${consumers} consumers`;
                continue;
            }
            const matches = byChannel.get(name) ?? [];
            const sourceCount = matches.length;
            const receiverCount = receivers.filter((node) => channel(node) === name)
                .reduce((sum, node) => sum + instanceCount(node.graph), 0);
            const mode = modes.get(name) ?? "ACTIVE";
            const type = sourceCount === 1 ? matches[0].type : ANY;
            const status = sourceCount > 1 || mode === "CONFLICT" ? "conflict" :
                mode === "SKIP" ? "skip upstream" : mode === "BYPASS" ? "bypassed" :
                sourceCount === 1 && receiverCount > 0 ? "connected" :
                receiverCount > 0 ? "no source" : "waiting";
            view.type.textContent = type;
            view.type.title = sourceCount === 1 ? matches[0].ports.map((port) => `${port.name}: ${port.type}`).join("\n") : type;
            view.count.title = `${sourceCount} source / ${receiverCount} receivers`;
            view.status.textContent = status;
            view.count.textContent = `${sourceCount} → ${receiverCount}`;
        }
    }
}

// A receiver can define its channel from the destination fields. The peer
// exposes ordinary sockets, without copying widgets or their values.
function fieldPorts(receiver, sender) {
    const ports = [];
    const previous = receiver.properties.yp_signal_ports ?? [];
    const used = new Set(previous.map((p) => p.input));
    if (sender?.properties.yp_signal_role === "INPUTS") {
        for (const slot of wiredInputs(sender)) used.add(slot.name);
    }
    for (const output of receiver.outputs) {
        if (!output.links?.length) continue;
        const link = linkById(receiver.graph, output.links[0]);
        if (!link) return null;
        const target = receiver.graph.getNodeById?.(link.target_id);
        const slot = target?.inputs?.[link.target_slot];
        if (!slot || !concrete(slot.type)) return null;
        if (!receiver.properties.yp_field_receiver &&
            !["STRING", "BOOLEAN", "INT", "FLOAT", "COMBO"].includes(slot.type)) return null;
        const old = previous.find((p) => p.id === output._ypSignalPortId);
        const input = old?.input ?? Array.from({ length: MAX_SIGNAL_OUTPUTS }, (_, i) => valueName(i))
            .find((name) => !used.has(name));
        if (!input) return null;
        used.add(input);
        const id = receiver.properties.yp_signal_uid + ":field:" + input;
        const widget = slot._widget ?? target.getWidgetFromSlot?.(slot) ?? target.widgets?.find((w) =>
            w.name === (slot.widget?.name ?? slot.name));
        ports.push({ id, input, name: slot.label || slot.name, type: slot.type, widget, output });
    }
    for (const port of ports) port.output._ypSignalPortId = port.id;
    return ports.length ? ports : null;
}

// LiteGraph separates plain sockets from widget rows during drag and drop.
// Its native lookup only sees local widgets, while Signal borrows a remote one.
const fieldBoundaries = new WeakSet();
function exposeFieldWidgets(boundary, graph) {
    const original = boundary.getConnectedWidgets;
    if (typeof original !== "function" || fieldBoundaries.has(boundary)) return;
    Object.defineProperty(boundary, "getConnectedWidgets", {
        configurable: true, writable: true,
        value(...args) {
            const widgets = [...original.apply(this, args)];
            for (const id of this.linkIds ?? []) {
                const link = linkById(graph, id);
                if (!link) continue;
                const target = graph.getNodeById(link.target_id);
                const slot = target?.inputs?.[link.target_slot];
                const widget = target?.__ypFieldWidgets?.get(slot?.name);
                if (widget && !widgets.includes(widget)) widgets.push(widget);
            }
            return widgets;
        },
    });
    fieldBoundaries.add(boundary);
}

function syncFieldInputs(node, ports) {
    const before = [...node.inputs];
    const names = new Set(ports.map((port) => port.input));
    for (let i = before.length - 1; i >= 0; i--) {
        const slot = before[i];
        if (isValue(slot) && !names.has(slot.name) && slot.link == null) node.removeInput(i);
    }
    let updated = false;
    const fields = ports.map((port) => {
        const slot = node.inputs.find((slot) => slot.name === port.input) ?? node.addInput(port.input, port.type);
        updated ||= slot.type !== port.type || slot.label !== port.name;
        slot.type = port.type;
        slot.label = port.name;
        return slot;
    });
    const ordered = [...node.inputs.filter((s) => !isValue(s)), ...fields,
        ...node.inputs.filter((s) => isValue(s) && !names.has(s.name))];
    const changed = before.length !== ordered.length || ordered.some((s, i) => s !== before[i]);
    if (changed) node.inputs = ordered;
    for (const [index, slot] of node.inputs.entries()) {
        const link = linkById(node.graph, slot.link);
        if (link) link.target_slot = index;
    }
    node.__ypFieldWidgets = new Map(ports.map((p) => [p.input, p.widget]));
    // An existing subgraph input may have been connected before the remote
    // field was chosen, or restored before both subgraphs were available.
    const labels = {};
    for (const slot of fields) {
        const widget = node.__ypFieldWidgets.get(slot.name);
        const link = linkById(node.graph, slot.link);
        if (!link || String(link.origin_id) !== String(node.graph.inputNode?.id)) continue;
        const boundary = node.graph.inputs?.[link.origin_slot];
        if (!boundary) continue;
        exposeFieldWidgets(boundary, node.graph);
        // ComfyUI derives the boundary name from the execution key (value_N).
        // Rename only the display label, preserving widget IDs and user edits.
        const key = boundary.id ?? boundary.name;
        const current = boundary.displayName ?? boundary.label ?? boundary.name;
        const previous = node.properties.yp_field_labels?.[key];
        if ((current === boundary.name && /^value(?:_\d+)*$/.test(current)) ||
            (previous != null && current === previous)) {
            labels[key] = slot.label;
            if (current !== slot.label) {
                if (node.graph.renameInput) node.graph.renameInput(boundary, slot.label);
                else boundary.label = slot.label;
                updated = true;
            }
        }
        if (!widget) continue;
        for (const host of hosts(node.graph)) {
            const input = hostSlot(host, boundary, link.origin_slot, "inputs");
            if (input && input.link == null && !host.getWidgetFromSlot?.(input)) {
                host._setWidget?.(boundary, input, widget, undefined);
            }
        }
    }
    node.properties.yp_field_labels = labels;
    if (changed || updated) notifySlots(node, 1);
    return changed || updated;
}

function fieldChannels(active) {
    const groups = new Map(), result = new Map();
    for (const node of active) {
        const name = channel(node);
        if (!name) continue;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(node);
    }
    for (const group of groups.values()) {
        if (group.length > 2) continue;
        const receiver = group.find(hasOutputConnections);
        if (!receiver || wiredInputs(receiver).length) continue;
        const sender = group.find((node) => node !== receiver);
        if (sender && (hasOutputConnections(sender) || (wiredInputs(sender).length &&
            sender.properties.yp_signal_role !== "INPUTS" && sourcePorts(sender).some((p) => p.available)))) continue;
        if (receiver.properties.yp_signal_role === "RECEIVER" && !receiver.properties.yp_field_receiver &&
            receiver.properties.yp_signal_ports?.some((p) => !["legacy", "neutral"].includes(p.id))) continue;
        const ports = fieldPorts(receiver, sender);
        if (!ports) continue;
        result.set(receiver, { ports, sender });
        if (sender) result.set(sender, { ports, receiver });
    }
    return result;
}

function syncRoot(root, finalize = false) {
    if (!root || app.configuringGraph || syncing.has(root)) return;
    syncing.add(root);
    try {
        const active = liveMembers(signals, root).filter((node) => !node.__ypSignalLoading);
        const sources = [], receivers = [], byChannel = new Map();
        const modes = controlModes(root);
        const specs = new Map();
        for (const node of active) ensureState(node);
        const fields = fieldChannels(active);
        let changed = false;
        for (const node of active) {
            const pair = fields.get(node);
            node.__ypFieldSender = pair?.sender;
            node.__ypFieldWidgets = null;
            if (pair) {
                const { ports, sender, receiver } = pair;
                const mode = modeFor(node, modes);
                const status = mode === "BYPASS" ? "bypassed" : mode === "SKIP" ? "skipped" : mode === "CONFLICT" ||
                    instanceCount((sender ?? node).graph) > 1 ? "conflict" :
                    !receiver && !sender ? "no source" :
                    wiredInputs(sender ?? node).length < ports.length ? "waiting" : "connected";
                if (receiver) {
                    sources.push(node);
                    byChannel.set(channel(node), Array.from({ length: instanceCount(node.graph) },
                        () => ({ node, ports, type: ports.map((p) => p.type).join(", ") })));
                    changed = applyPorts(node, ports, "INPUTS", status) || changed;
                } else {
                    node.properties.yp_field_receiver = true;
                    receivers.push(node);
                    changed = applyPorts(node, ports, "RECEIVER", status, true) || changed;
                }
                continue;
            }
            if (node.properties.yp_field_receiver && !hasOutputConnections(node)) {
                delete node.properties.yp_field_receiver;
                node.properties.yp_signal_ports = [];
            }
            const control = !channel(node) ? modes.get(node.properties.yp_bridge_id) : null;
            if (control === "ACTIVE" || control === "BYPASS" || control === "SKIP") {
                const mode = node.widgets?.find((widget) => widget.name === "bridge_mode");
                if (mode) mode.value = control === "ACTIVE" ? "ON" : "OFF";
                node.properties.yp_bridge_mode = control === "ACTIVE" ? "ON" : "OFF";
            }
            const wired = sourcePorts(node);
            const ports = channel(node) ? wired : bridgePorts(node, wired);
            specs.set(node, ports);
            if (!ports.length) continue;
            sources.push(node);
            const available = ports.filter((port) => port.available);
            if (!channel(node) || !available.length) continue;
            const types = [...new Set(available.map((port) => port.type))];
            const type = types.length === 1 ? types[0] : `${available.length} ports`;
            const matches = byChannel.get(channel(node)) ?? [];
            for (let i = 0; i < instanceCount(node.graph); i++) matches.push({ node, ports: available, type });
            byChannel.set(channel(node), matches);
        }
        for (const node of active) {
            if (fields.has(node)) continue;
            const own = specs.get(node);
            const matches = byChannel.get(channel(node)) ?? [];
            const mode = modeFor(node, modes);
            if (own.length) continue;
            const receiving = matches.length > 0 || receiverInputLocked(node) ||
                (node.properties.yp_signal_role === "RECEIVER" && !!channel(node));
            if (receiving) {
                receivers.push(node);
                const status = matches.length > 1 || mode === "CONFLICT" ? "conflict" :
                    mode === "SKIP" ? "skipped" : mode === "BYPASS" ? "bypassed" : matches.length === 1 ? "connected" : "no source";
                const known = node.properties.yp_signal_ports ?? [];
                const ports = matches.length === 1 ? matches[0].ports :
                    known.length ? known.map((port) => ({ ...port, type: ANY })) :
                    [{ id: "legacy", name: "value", type: ANY }];
                // A bridge wired from the output side can become a receiver.
                // Adopt the channel IDs by position only on this first binding.
                for (const [index, port] of ports.entries()) {
                    const output = node.outputs?.[index];
                    const localId = node.properties.yp_signal_input_ids[known[index]?.input];
                    if (localId && output?._ypSignalPortId === localId) {
                        output._ypSignalPortId = port.id;
                    }
                }
                changed = applyPorts(node, ports.map((port, i) => ({ ...port, input: valueName(i) })),
                    "RECEIVER", status) || changed;
            } else {
                // An unused neutral node has a single socket to choose its role.
                const output = node.outputs?.[0];
                const id = channel(node) ? output?._ypSignalPortId ?? "neutral" : "neutral";
                changed = applyPorts(node, [{ id, input: "value", name: "value", type: ANY }],
                    "WAITING", mode === "BYPASS" ? "bypassed" : mode === "CONFLICT" ? "conflict" : "waiting") || changed;
            }
        }
        for (const node of sources) {
            if (fields.has(node)) continue;
            const name = channel(node), matches = byChannel.get(name) ?? [];
            const mode = modeFor(node, modes);
            const status = matches.length > 1 || mode === "CONFLICT" ? "conflict" :
                mode === "SKIP" ? "skipped" : mode === "BYPASS" ? "bypassed" :
                !name ? "bridge" :
                receivers.some((receiver) => channel(receiver) === name) ? "connected" : "waiting";
            changed = applyPorts(node, specs.get(node), "SOURCE", status) || changed;
        }
        updatePanels(root, sources, receivers, byChannel, modes);
        if (changed && !finalize) root.change?.();
        app.canvas?.setDirty?.(true, true);
    } finally { syncing.delete(root); }
}

function schedule(root) {
    if (!root || pending.has(root)) return;
    pending.add(root);
    queueMicrotask(() => {
        pending.delete(root);
        syncRoot(root);
    });
}

function watchHost(host) {
    if (!host?.subgraph || watchedHosts.has(host)) return;
    watchedHosts.add(host);
    const original = host.onConnectionsChange;
    host.onConnectionsChange = function (...args) {
        const result = original?.apply(this, args);
        if (args[0] === 1) schedule(rootOf(this));
        return result;
    };
    watchGraph(host.subgraph);
}

function watchGraph(graph) {
    if (!graph || watchedGraphs.has(graph)) return;
    watchedGraphs.add(graph);
    const original = graph.onNodeAdded;
    graph.onNodeAdded = function (node) {
        original?.call(graph, node);
        if (node?.subgraph) watchHost(node);
        if (kind(node)) setup(node);
        // Nodes 2.0 also invokes this callback without binding `this` while
        // rebuilding the Vue node manager after entering a Subgraph.
        schedule(graph.rootGraph ?? graph);
    };
    for (const node of nodes(graph)) if (node?.subgraph) watchHost(node);
}

function setup(node) {
    if (!kind(node)) return;
    signals.add(node);
    const root = rootOf(node);
    watchGraph(root);
    watchGraph(node.graph);
    for (const host of hosts(node.graph)) watchHost(host);

    node.__ypSignalBaseTitle ??= node.title || "Signal";
    const widget = node.widgets?.find((w) => w.name === "channel");
    if (widget && !widget.__ypSignalHooked) {
        widget.__ypSignalHooked = true;
        const callback = widget.callback;
        widget.callback = function (value, ...args) {
            const result = callback?.call(this, value, ...args);
            schedule(rootOf(node));
            return result;
        };
    }
    schedule(root);
}

function deferSetup(node) {
    queueMicrotask(() => {
        // Subgraph conversion/clone calls onConfigure without the global
        // afterConfigureGraph hook. Wait until synchronous graph restoration
        // has finished; full workflow loads are finalized by that hook.
        if (!node.graph || app.configuringGraph) return;
        node.__ypSignalLoading = false;
        setup(node);
    });
}

app.registerExtension({
    name: "YP.Utils.SignalLink",

    addCustomNodeDefs(defs) {
        const channels = defs?.[CONTROL_PANEL]?.input?.required?.channels;
        if (channels) channels[0] = "YP_SIGNAL_CHANNELS";
    },

    getCustomWidgets() {
        return {
            YP_SIGNAL_CHANNELS(node) {
                setupPanel(node);
                return { widget: node.__ypPanelWidget, minWidth: 420, minHeight: 64 };
            },
        };
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === CONTROL_PANEL) {
            // Keep the backend input STRING, but ask the frontend to construct
            // our DOM widget as the schema widget during node construction.
            if (nodeData.input?.required?.channels) {
                nodeData.input.required.channels[0] = "YP_SIGNAL_CHANNELS";
            }
            const added = nodeType.prototype.onAdded;
            nodeType.prototype.onAdded = function (...args) {
                const result = added?.apply(this, args);
                queueMicrotask(() => {
                    if (!app.configuringGraph) setupPanel(this);
                });
                return result;
            };
            const removed = nodeType.prototype.onRemoved;
            nodeType.prototype.onRemoved = function (...args) {
                const root = rootOf(this);
                panels.delete(this);
                const result = removed?.apply(this, args);
                schedule(root);
                return result;
            };
            return;
        }
        if (nodeData.name !== SIGNAL) return;

        // The backend declares execution capacity. Construct one visible
        // output and expose one slot per physically connected source input.
        nodeData.output?.splice(1);
        nodeData.output_name?.splice(1);
        nodeData.output_is_list?.splice(1);
        for (const name of Object.keys(nodeData.input?.optional ?? {})) {
            if (isValue({ name }) && name !== "value") delete nodeData.input.optional[name];
        }

        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function (...args) {
            const result = created?.apply(this, args);
            deferSetup(this);
            return result;
        };
        const added = nodeType.prototype.onAdded;
        nodeType.prototype.onAdded = function (...args) {
            const result = added?.apply(this, args);
            deferSetup(this);
            return result;
        };
        const configured = nodeType.prototype.onConfigure;
        const configureNode = nodeType.prototype.configure;
        if (configureNode) {
            nodeType.prototype.configure = function (info, ...args) {
                // Capture before ComfyNode.configure mutates info.inputs to
                // put schema-defined sockets ahead of dynamic ones.
                const savedOrder = info?.inputs?.map((input) => input.name);
                const result = configureNode.call(this, info, ...args);
                if (savedOrder) {
                    const order = new Map(savedOrder.map((name, index) => [name, index]));
                    this.inputs?.sort((left, right) =>
                        (order.get(left.name) ?? Infinity) - (order.get(right.name) ?? Infinity));
                    notifySlots(this, 1);
                }
                return result;
            };
        }
        nodeType.prototype.onConfigure = function (info) {
            const result = configured?.apply(this, arguments);
            this.__ypSignalLoading = true;
            this.__ypSignalRestoring = true;
            this.properties ??= {};
            Object.assign(this.properties, info?.properties ?? {});
            const saved = this.properties.yp_signal_ports ?? [];
            for (const [index, output] of (this.outputs ?? []).entries()) {
                const port = saved[index];
                if (port) {
                    output._ypSignalPortId = port.id;
                    output.label = port.name;
                    output.type = port.type;
                }
            }
            for (const input of this.inputs ?? []) {
                const port = saved.find((port) => port.input === input.name);
                if (port) { input.type = port.type; input.label = port.name; }
            }
            deferSetup(this);
            return result;
        };
        const changed = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (...args) {
            const result = changed?.apply(this, args);
            if (args[0] === 1 || args[0] === 2) schedule(rootOf(this));
            return result;
        };
        const getWidget = nodeType.prototype.getWidgetFromSlot;
        nodeType.prototype.getWidgetFromSlot = function (slot) {
            return this.__ypFieldWidgets?.get(slot?.name) ?? getWidget?.call(this, slot);
        };
        const beforeConnect = nodeType.prototype.onBeforeConnectInput;
        nodeType.prototype.onBeforeConnectInput = function (slot, ...args) {
            if (!app.configuringGraph && !this.__ypSignalLoading && receiverInputLocked(this)) return false;
            const requested = beforeConnect ? beforeConnect.call(this, slot, ...args) : slot;
            if (typeof requested === "number" && isValue(this.inputs?.[requested])) {
                // LiteGraph validates types before onConnectInput. Temporarily
                // accept any new source so an existing STRING link can be
                // replaced directly by IMAGE, LATENT, etc.
                const input = this.inputs[requested];
                if (!this.__ypFieldWidgets && (channel(this) || input.link != null)) input.type = ANY;
                queueMicrotask(() => schedule(rootOf(this)));
            }
            return requested;
        };
        const connectInput = nodeType.prototype.onConnectInput;
        nodeType.prototype.onConnectInput = function (...args) {
            if (!app.configuringGraph && !this.__ypSignalLoading && receiverInputLocked(this)) return false;
            return connectInput?.apply(this, args) ?? true;
        };
        const serialized = nodeType.prototype.onSerialize;
        nodeType.prototype.onSerialize = function (data) {
            const channelWidget = this.widgets?.find((w) => w.name === "channel");
            if (channelWidget) channelWidget.value = channel(this);
            serialized?.apply(this, arguments);
            data.properties ??= {};
            data.properties.yp_signal_type = this.properties?.yp_signal_type ?? ANY;
            if (this.__ypSignalBaseTitle) data.title = this.__ypSignalBaseTitle;
        };
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function (...args) {
            const root = rootOf(this);
            signals.delete(this);
            const result = removed?.apply(this, args);
            schedule(root);
            return result;
        };
    },

    afterConfigureGraph() {
        const root = app.rootGraph ?? app.graph;
        const roots = new Set();
        for (const graph of graphs(root)) {
            for (const node of nodes(graph)) {
                if ((node?.comfyClass ?? node?.type) === CONTROL_PANEL) {
                    setupPanel(node);
                    roots.add(rootOf(node));
                    continue;
                }
                if (!kind(node)) continue;
                node.__ypSignalLoading = false;
                node.__ypSignalRestoring = false;
                setup(node);
                roots.add(rootOf(node));
            }
        }
        for (const node of signals) {
            if (node.__ypSignalLoading) continue;
            node.__ypSignalRestoring = false;
            roots.add(rootOf(node));
        }
        for (const root of roots) syncRoot(root, true);
    },
});
