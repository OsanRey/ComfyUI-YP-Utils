import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const CLASS = "YP_MasterpieceMaster";
const controllers = new Set();
let library = [], libraryRequest = null;

function masterpieceHosts(subgraph) {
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
function masterpieceInputWidgets(node, name, seen = new Set()) {
    if (!node || seen.has(node)) return [];
    const next = new Set(seen); next.add(node);
    const input = node.inputs?.find(slot => slot.name === name);
    if (input?.link == null) {
        const widget = (input ? node.getWidgetFromSlot?.(input) : null)
            ?? node.widgets?.find(item => item.name === name);
        return widget ? [widget] : [];
    }
    const graph = node.graph;
    const link = graph?.getLink?.(input.link) ?? graph?.links?.get?.(input.link) ?? graph?.links?.[input.link];
    if (!link) return [];
    if (graph.inputNode && String(link.origin_id) === String(graph.inputNode.id)) {
        const boundary = graph.inputs?.[link.origin_slot] ?? graph.inputNode.slots?.[link.origin_slot];
        return masterpieceHosts(graph).flatMap(host => {
            const slot = host.inputs?.find(slot => slot._subgraphSlot === boundary
                || (boundary?.id != null && slot._subgraphSlot?.id === boundary.id)) ?? host.inputs?.[link.origin_slot];
            return slot ? masterpieceInputWidgets(host, slot.name, next) : [];
        });
    }
    const source = graph.getNodeById?.(link.origin_id);
    if (source?.type === "Reroute") return masterpieceInputWidgets(source, source.inputs?.[0]?.name, next);
    return source?.type === "PrimitiveNode" && source.widgets?.[0] ? [source.widgets[0]] : [];
}

async function presetRequest(data) {
    const response = await api.fetchApi("/yp-utils/masterpiece-presets", data ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    } : undefined);
    if (response.status === 404) throw new Error("Перезапустите ComfyUI для подключения библиотеки наборов.");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось загрузить наборы.");
    library = result.presets;
    for (const controller of controllers) controller.refresh();
    return result;
}

function askMasterpiece({ title, name, confirm = "ОК", message = "" }) {
    return new Promise((resolve) => {
        const dialog = document.createElement("dialog");
        dialog.className = "yp-masterpiece-dialog";
        dialog.setAttribute("aria-label", title);
        const form = document.createElement("form"); form.method = "dialog";
        const heading = document.createElement("strong"); heading.textContent = title;
        form.append(heading);
        let input;
        if (name !== undefined) {
            input = document.createElement("input"); input.value = name;
            input.placeholder = "Имя набора"; input.setAttribute("aria-label", "Имя набора");
            input.maxLength = 80; input.required = true;
            form.append(input);
            form.addEventListener("submit", (event) => {
                if (!input.value.trim()) { event.preventDefault(); input.focus(); }
            });
        }
        if (message) { const text = document.createElement("p"); text.textContent = message; form.append(text); }
        const actions = document.createElement("div"); actions.className = "yp-masterpiece-actions";
        const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Отмена";
        cancel.onclick = () => dialog.close("cancel");
        const ok = document.createElement("button"); ok.type = "submit"; ok.value = "ok"; ok.textContent = confirm;
        actions.append(cancel, ok); form.append(actions); dialog.append(form);
        dialog.addEventListener("keydown", (event) => event.stopPropagation());
        dialog.addEventListener("close", () => {
            const result = dialog.returnValue === "ok" ? (input ? input.value.trim() : true) : null;
            dialog.remove(); resolve(result);
        }, { once: true });
        document.body.append(dialog); dialog.showModal();
        if (input) { input.focus(); input.select(); } else cancel.focus();
    });
}

function setupMasterpiece(node) {
    if (node._ypMasterpiece) { node._ypMasterpiece.reconfigure(); return; }
    const preset = node.widgets?.find(w => w.name === "preset_name");
    const tags = node.widgets?.find(w => w.name === "quality_tags");
    if (!preset || !tags) return;
    preset.label = "Набор"; tags.label = "Теги";
    node.properties ??= {};
    const root = document.createElement("div"); root.className = "yp-masterpiece-controls";
    const actions = document.createElement("div"); actions.className = "yp-masterpiece-actions";
    const status = document.createElement("span"); status.className = "yp-masterpiece-status";
    root.append(actions, status);
    const drafts = new Map(), buttons = [];
    let selectedName = String(preset.value ?? "Базовый"), busy = false;
    let selectedId = node.properties.yp_masterpiece_preset_id ?? null;
    const text = () => String(tags.value ?? "");
    const key = () => selectedId ?? `local:${selectedName}`;
    const selected = () => library.find(item => item.id === selectedId) ?? library.find(item => item.name === selectedName);
    const pending = new Map();
    let saveAt = Infinity, saving = null, observedText = text();
    function queueSave() {
        pending.set(key(), { id: selectedId, name: selectedName, text: text() });
        saveAt = Date.now() + 600;
    }
    function flushSaves() {
        if (saving) return saving;
        saving = (async () => {
            while (pending.size) {
                const [jobKey, job] = pending.entries().next().value;
                pending.delete(jobKey);
                const entry = library.find(item => item.id === job.id) ?? library.find(item => item.name === job.name);
                try {
                    statusText("Сохранение…");
                    await presetRequest(entry ? { action: "update", id: entry.id, text: job.text }
                        : { action: "create", name: job.name, text: job.text });
                } catch (error) {
                    if (!pending.has(jobKey)) pending.set(jobKey, job);
                    saveAt = Infinity;
                    statusText(`Не сохранено: ${error.message}`, true);
                    throw error;
                }
            }
            saveAt = Infinity;
            refresh();
        })().finally(() => { saving = null; });
        return saving;
    }
    function statusText(message, error = false) {
        status.textContent = message; status.title = message;
        status.style.color = error ? "#e3a5a5" : "";
    }
    function writeText(value) {
        tags.value = value;
        const input = tags.element ?? tags.inputEl;
        if (input) input.value = value;
        tags.options?.setValue?.(value);
        observedText = text();
        node.setDirtyCanvas?.(true, true);
    }
    function changed(autosave = true) {
        drafts.set(key(), text());
        if (autosave) queueSave();
        statusText(selected()?.text === text() && !pending.has(key()) ? "Сохранено" : "Ожидание автосохранения…");
    }
    function refresh() {
        const entry = selected();
        if (entry) {
            selectedId = entry.id; selectedName = entry.name;
            node.properties.yp_masterpiece_preset_id = selectedId;
            preset.value = selectedName;
        }
        preset.options ??= {};
        preset.options.values = [...new Set([...library.map(item => item.name), selectedName])];
        node.setDirtyCanvas?.(true, true);
        if (!busy) statusText(entry?.text === text() ? "Сохранено" : "Текст из воркфлоу · автосохранение при редактировании");
    }
    function choose(name) {
        if (text() !== observedText) { observedText = text(); changed(); }
        drafts.set(key(), text());
        if (pending.size) flushSaves().catch(() => {});
        const entry = library.find(item => item.name === name);
        selectedName = name; selectedId = entry?.id ?? null;
        preset.value = name;
        node.properties.yp_masterpiece_preset_id = selectedId;
        if (entry) writeText(drafts.get(key()) ?? entry.text);
        changed(false);
        node.graph?.change?.();
    }
    async function perform(action) {
        if (busy) return;
        busy = true; buttons.forEach(button => button.disabled = true);
        try { await flushSaves(); await action(); }
        catch (error) { statusText(error.message, true); }
        finally { busy = false; buttons.forEach(button => button.disabled = false); }
    }
    function addButton(label, title, action) {
        const button = document.createElement("button"); button.type = "button";
        button.textContent = label; button.title = title;
        button.addEventListener("click", (event) => { event.stopPropagation(); perform(action); });
        actions.append(button); buttons.push(button);
    }
    function applyResult(result) {
        const entry = library.find(item => item.id === result.selected_id);
        if (!entry) return;
        selectedId = entry.id; selectedName = entry.name;
        node.properties.yp_masterpiece_preset_id = entry.id;
        preset.value = entry.name; drafts.delete(entry.id);
        writeText(entry.text); refresh();
        node.graph?.change?.();
    }
    addButton("Сохранить", "Сохранить текущие теги в выбранный набор", async () => {
        queueSave(); await flushSaves(); statusText("Сохранено");
    });
    addButton("+", "Новый набор с пустым полем тегов", async () => {
        const name = await askMasterpiece({ title: "Новый набор", name: "", confirm: "Создать" });
        if (name === null) return;
        applyResult(await presetRequest({ action: "create", name, text: "" }));
        statusText("Набор создан");
    });
    addButton("Имя", "Переименовать выбранный набор", async () => {
        const entry = selected();
        if (!entry) throw new Error("Сначала сохраните этот набор в библиотеку.");
        const name = await askMasterpiece({ title: "Переименовать набор", name: selectedName });
        if (name === null) return;
        await presetRequest({ action: "rename", id: entry.id, name });
        refresh(); statusText("Набор переименован"); node.graph?.change?.();
    });
    addButton("−", "Удалить выбранный набор из библиотеки", async () => {
        const entry = selected();
        if (!entry) throw new Error("Этот набор отсутствует в библиотеке.");
        if (!await askMasterpiece({ title: "Удалить набор?", message: entry.name, confirm: "Удалить" })) return;
        applyResult(await presetRequest({ action: "delete", id: entry.id }));
        statusText("Набор удалён");
    });
    const oldPreset = preset.callback;
    preset.callback = function (value, ...args) { oldPreset?.call(this, value, ...args); choose(String(value)); };
    const oldTags = tags.callback;
    tags.callback = function (...args) { oldTags?.apply(this, args); changed(); };
    // Vue widgets and promoted Subgraph fields can assign .value without
    // invoking the LiteGraph callback. Observe that path as well.
    const syncValues = () => {
        const sources = masterpieceInputWidgets(node, "preset_name");
        for (const widget of sources) {
            widget.options ??= {};
            widget.options.values = [...new Set([...library.map(item => item.name), String(widget.value)])];
        }
        const value = sources.length && sources.every(widget => widget.value === sources[0].value)
            ? sources[0].value : undefined;
        if (value != null && String(value) !== selectedName) choose(String(value));
        if (text() !== observedText) { observedText = text(); changed(); }
        if (pending.size && Date.now() >= saveAt) flushSaves().catch(() => {});
    };
    const timer = setInterval(syncValues, 100);
    const controller = { refresh, choose, drafts, reconfigure() {
        selectedName = String(preset.value ?? "Базовый");
        selectedId = node.properties.yp_masterpiece_preset_id ?? null;
        drafts.clear(); refresh();
        observedText = text();
    }, dispose() {
        if (text() !== observedText) queueSave();
        if (pending.size) flushSaves().catch(() => {});
        clearInterval(timer); controllers.delete(controller);
    } };
    controllers.add(controller); node._ypMasterpiece = controller;
    node.addDOMWidget("yp_masterpiece_controls", "div", root, {
        serialize: false, getMinHeight: () => 62, getMaxHeight: () => 62,
    });
    refresh();
    libraryRequest ??= presetRequest().catch(error => { libraryRequest = null; throw error; });
    libraryRequest.then(refresh).catch(error => statusText(error.message, true));
}

app.registerExtension({
    name: "YP.Utils.MasterpieceMaster",
    setup() {
        const style = document.createElement("style");
        style.textContent = `
            .yp-masterpiece-controls { display:flex; flex-direction:column; gap:6px; padding:4px 8px; box-sizing:border-box; }
            .yp-masterpiece-actions { display:flex; gap:5px; }
            .yp-masterpiece-actions button { flex:1; min-width:0; cursor:pointer; border:1px solid var(--border-color,#505055);
                border-radius:5px; background:var(--comfy-input-bg,#303036); color:var(--fg-color,#ddd); padding:5px 7px; font:12px sans-serif; }
            .yp-masterpiece-actions button:hover { filter:brightness(1.15); }
            .yp-masterpiece-actions button:disabled { opacity:.5; cursor:wait; }
            .yp-masterpiece-status { font:11px sans-serif; opacity:.75; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
            .yp-masterpiece-dialog { width:340px; max-width:calc(100vw - 32px); padding:18px; border:1px solid var(--border-color,#555);
                border-radius:10px; background:var(--comfy-menu-bg,#242428); color:var(--fg-color,#ddd); font:13px sans-serif; }
            .yp-masterpiece-dialog::backdrop { background:#0008; }
            .yp-masterpiece-dialog form { display:flex; flex-direction:column; gap:14px; }
            .yp-masterpiece-dialog input { padding:8px; border:1px solid var(--border-color,#555); border-radius:5px;
                background:var(--comfy-input-bg,#303036); color:inherit; }
        `;
        document.head.append(style);
    },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== CLASS) return;
        for (const hook of ["onNodeCreated", "onConfigure"]) {
            const original = nodeType.prototype[hook];
            nodeType.prototype[hook] = function (...args) {
                const result = original?.apply(this, args);
                queueMicrotask(() => setupMasterpiece(this));
                return result;
            };
        }
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function (...args) {
            this._ypMasterpiece?.dispose();
            return removed?.apply(this, args);
        };
    },
});
