import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const CLASS = "YP_MasterpieceMaster";
const controllers = new Set();
let library = [], libraryRequest = null;

function setMasterpieceChoices(widget, values) {
    widget.options ??= {};
    const current = widget.options.values;
    // Promoted options live in ComfyUI's reactive store. Replacing an equal
    // array invalidates every widget on the host, including active edits.
    if (Array.isArray(current) && current.length === values.length
        && current.every((value, index) => value === values[index])) return;
    widget.options.values = values;
}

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
        const widget = input?._widget ?? (input ? node.getWidgetFromSlot?.(input) : null)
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
    const selector = document.createElement("select"); selector.className = "yp-masterpiece-select";
    selector.setAttribute("aria-label", "Набор Masterpiece Master");
    const actions = document.createElement("div"); actions.className = "yp-masterpiece-actions";
    const status = document.createElement("span"); status.className = "yp-masterpiece-status";
    status.setAttribute("role", "status");
    root.append(selector, status, actions);
    const menu = document.createElement("div"); menu.className = "yp-masterpiece-menu";
    menu.hidden = true; menu.setAttribute("role", "menu");
    menu.addEventListener("keydown", event => {
        event.stopPropagation();
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = [...menu.querySelectorAll("button:not(:disabled)")];
        if (!items.length) return;
        const index = items.indexOf(document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        items[next].focus();
    });
    const drafts = new Map(), buttons = [];
    let selectedName = String(preset.value ?? "Базовый"), busy = false, writingProfile = false;
    let pristine = true, selectorChoices = "";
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
        })().finally(() => {
            saving = null;
            if (status.dataset.state !== "error") statusText(pending.size ? "Ожидание автосохранения…" : "Сохранено");
        });
        return saving;
    }
    function statusText(message, error = false) {
        status.textContent = error ? "!" : pending.size || saving ? "·" : "✓";
        status.title = message; status.setAttribute("aria-label", message);
        status.dataset.state = error ? "error" : pending.size || saving ? "pending" : "saved";
        if (error) root.title = message;
        else root.title = "Теги сохраняются автоматически";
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
        if (autosave) pristine = false;
        drafts.set(key(), text());
        if (autosave) queueSave();
        statusText(selected()?.text === text() && !pending.has(key()) ? "Сохранено" : "Ожидание автосохранения…");
    }
    function refresh() {
        const entry = selected();
        if (entry) {
            const previousName = selectedName;
            selectedId = entry.id; selectedName = entry.name;
            node.properties.yp_masterpiece_preset_id = selectedId;
            preset.value = selectedName;
            if (previousName !== selectedName) writeProfile(selectedName, previousName);
            // A promoted combo may already have the right name while the hidden
            // inner text widget is still empty. Hydrate it once, never over an edit.
            if (pristine && node.inputs?.some(slot => slot.name === "preset_name" && slot.link != null)
                && !pending.size && !text() && !observedText && entry.text) writeText(entry.text);
        }
        setMasterpieceChoices(preset, [...new Set([...library.map(item => item.name), selectedName])]);
        syncSelector();
        node.setDirtyCanvas?.(true, true);
        if (!busy) statusText(entry?.text === text() ? "Сохранено" : "Текст из воркфлоу · автосохранение при редактировании");
    }
    function writeProfile(name, onlyIf = undefined) {
        const sources = masterpieceInputWidgets(node, "preset_name");
        writingProfile = true;
        try {
            for (const widget of new Set(sources)) {
                if (onlyIf !== undefined && String(widget.value) !== onlyIf) continue;
                if (String(widget.value) === name) continue;
                widget.value = name;
                widget.callback?.call(widget, name);
            }
        } finally { writingProfile = false; }
        preset.value = name;
    }
    function syncSelector() {
        const linked = node.inputs?.some(slot => slot.name === "preset_name" && slot.link != null);
        const sources = masterpieceInputWidgets(node, "preset_name");
        const conflicting = sources.some(widget => String(widget.value) !== String(sources[0]?.value));
        const values = [...new Set([...library.map(item => item.name), selectedName])];
        const signature = JSON.stringify(values);
        if (signature !== selectorChoices) {
            selector.replaceChildren(...values.map(name => {
                const option = document.createElement("option"); option.value = name; option.textContent = name;
                return option;
            }));
            selectorChoices = signature;
        }
        if (selector.value !== selectedName) selector.value = selectedName;
        selector.hidden = !linked;
        selector.disabled = busy || (linked && (!sources.length || conflicting));
        selector.title = conflicting ? "Разные наборы в экземплярах субграфа. Выберите набор снаружи."
            : linked && !sources.length ? "Набор задаётся другой нодой"
            : "Выбор синхронизируется с полем субграфа";
        root.dataset.linked = linked ? "true" : "false";
    }
    function choose(name, fromControl = false) {
        if (text() !== observedText) { observedText = text(); changed(); }
        drafts.set(key(), text());
        if (pending.size) flushSaves().catch(() => {});
        const entry = library.find(item => item.name === name);
        selectedName = name; selectedId = entry?.id ?? null;
        preset.value = name;
        if (fromControl) writeProfile(name);
        node.properties.yp_masterpiece_preset_id = selectedId;
        if (entry) writeText(drafts.get(key()) ?? entry.text);
        changed(false);
        syncSelector();
        node.graph?.change?.();
    }
    selector.addEventListener("change", () => {
        if (selector.disabled) return;
        const graph = node.graph?.rootGraph ?? node.graph;
        graph?.beforeChange?.();
        try { choose(selector.value, true); }
        finally { graph?.afterChange?.(); }
    });
    // Let editing keys reach the select, but never ComfyUI's graph shortcuts.
    root.addEventListener("keydown", event => event.stopPropagation());
    root.addEventListener("pointerdown", event => event.stopPropagation());
    async function perform(action) {
        if (busy) return;
        busy = true; closeMenu(); buttons.forEach(button => button.disabled = true); syncSelector();
        try { await flushSaves(); await action(); }
        catch (error) { statusText(error.message, true); }
        finally { busy = false; buttons.forEach(button => button.disabled = false); syncSelector(); }
    }
    function addButton(label, title, action, inMenu = false) {
        const button = document.createElement("button"); button.type = "button";
        button.textContent = label; button.title = title;
        button.setAttribute("aria-label", title);
        button.addEventListener("click", (event) => { event.stopPropagation(); perform(action); });
        (inMenu ? menu : actions).append(button); buttons.push(button);
        if (inMenu) button.setAttribute("role", "menuitem");
    }
    function applyResult(result) {
        const entry = library.find(item => item.id === result.selected_id);
        if (!entry) return;
        selectedId = entry.id; selectedName = entry.name;
        node.properties.yp_masterpiece_preset_id = entry.id;
        preset.value = entry.name; writeProfile(entry.name); drafts.delete(entry.id);
        writeText(entry.text); refresh();
        node.graph?.change?.();
    }
    addButton("Сохранить сейчас", "Повторить сохранение текущих тегов", async () => {
        queueSave(); await flushSaves(); statusText("Сохранено");
    }, true);
    addButton("+", "Новый набор с пустым полем тегов", async () => {
        const name = await askMasterpiece({ title: "Новый набор", name: "", confirm: "Создать" });
        if (name === null) return;
        applyResult(await presetRequest({ action: "create", name, text: "" }));
        statusText("Набор создан");
    });
    addButton("Переименовать…", "Переименовать выбранный набор", async () => {
        const entry = selected();
        if (!entry) throw new Error("Сначала сохраните этот набор в библиотеку.");
        const name = await askMasterpiece({ title: "Переименовать набор", name: selectedName });
        if (name === null) return;
        await presetRequest({ action: "rename", id: entry.id, name });
        refresh(); statusText("Набор переименован"); node.graph?.change?.();
    }, true);
    addButton("Удалить…", "Удалить выбранный набор из библиотеки", async () => {
        const entry = selected();
        if (!entry) throw new Error("Этот набор отсутствует в библиотеке.");
        if (!await askMasterpiece({ title: "Удалить набор?", message: entry.name, confirm: "Удалить" })) return;
        applyResult(await presetRequest({ action: "delete", id: entry.id }));
        statusText("Набор удалён");
    }, true);
    const more = document.createElement("button"); more.type = "button"; more.textContent = "⋯";
    more.title = "Управление наборами"; more.setAttribute("aria-label", more.title);
    more.setAttribute("aria-haspopup", "menu"); more.setAttribute("aria-expanded", "false");
    actions.append(more); buttons.push(more);
    function closeMenu() {
        menu.hidden = true; more.setAttribute("aria-expanded", "false");
        document.removeEventListener("pointerdown", outsideMenu, true);
        document.removeEventListener("keydown", menuKey, true);
    }
    function outsideMenu(event) { if (!menu.contains(event.target) && !more.contains(event.target)) closeMenu(); }
    function menuKey(event) {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(); more.focus(); }
    }
    more.addEventListener("click", event => {
        event.stopPropagation();
        if (!menu.hidden) { closeMenu(); return; }
        document.body.append(menu); menu.hidden = false;
        const rect = more.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(rect.right - 192, window.innerWidth - 200))}px`;
        menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8))}px`;
        more.setAttribute("aria-expanded", "true");
        document.addEventListener("pointerdown", outsideMenu, true);
        document.addEventListener("keydown", menuKey, true);
        menu.querySelector("button")?.focus();
    });
    const oldPreset = preset.callback;
    preset.callback = function (value, ...args) {
        oldPreset?.call(this, value, ...args);
        if (!writingProfile) choose(String(value));
    };
    const oldTags = tags.callback;
    tags.callback = function (...args) { oldTags?.apply(this, args); changed(); };
    // Vue widgets and promoted Subgraph fields can assign .value without
    // invoking the LiteGraph callback. Observe that path as well.
    const syncValues = () => {
        const sources = masterpieceInputWidgets(node, "preset_name");
        for (const widget of sources) {
            setMasterpieceChoices(widget, [...new Set([...library.map(item => item.name), String(widget.value)])]);
        }
        const value = sources.length && sources.every(widget => widget.value === sources[0].value)
            ? sources[0].value : undefined;
        if (value != null && String(value) !== selectedName) choose(String(value));
        if (text() !== observedText) { observedText = text(); changed(); }
        if (pending.size && Date.now() >= saveAt) flushSaves().catch(() => {});
        syncSelector();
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
        clearInterval(timer); closeMenu(); menu.remove(); controllers.delete(controller);
    } };
    controllers.add(controller); node._ypMasterpiece = controller;
    const controls = node.addDOMWidget("yp_masterpiece_controls", "div", root, {
        serialize: false, getMinHeight: () => 32, getMaxHeight: () => 32,
    });
    // Keep the compact toolbar above the editor, including when the native
    // preset combo is hidden by a link. Serialized native widget order stays intact.
    if (controls && node.widgets.includes(controls)) {
        node.widgets.splice(node.widgets.indexOf(controls), 1);
        node.widgets.splice(node.widgets.indexOf(tags), 0, controls);
    }
    refresh();
    libraryRequest ??= presetRequest().catch(error => { libraryRequest = null; throw error; });
    libraryRequest.then(refresh).catch(error => statusText(error.message, true));
}

app.registerExtension({
    name: "YP.Utils.MasterpieceMaster",
    setup() {
        const style = document.createElement("style");
        style.textContent = `
            .yp-masterpiece-controls { display:flex; align-items:center; gap:6px; height:32px; padding:2px 0;
                box-sizing:border-box; color:var(--fg-color,#ddd); font:13px sans-serif; }
            .yp-masterpiece-select { flex:1; min-width:0; height:28px; padding:0 8px; border:1px solid transparent;
                border-radius:6px; background:var(--comfy-input-bg,#303234); color:inherit; font:inherit;
                text-overflow:ellipsis; cursor:pointer; }
            .yp-masterpiece-select[hidden] { display:none; }
            .yp-masterpiece-select:disabled { opacity:.6; cursor:default; }
            .yp-masterpiece-select:focus-visible, .yp-masterpiece-controls button:focus-visible,
            .yp-masterpiece-menu button:focus-visible { outline:1px solid var(--p-primary-color,#8eaeb5); outline-offset:1px; }
            .yp-masterpiece-actions { display:flex; gap:4px; }
            .yp-masterpiece-controls .yp-masterpiece-actions button { width:28px; height:28px; padding:0;
                border:0; border-radius:5px; background:transparent; color:inherit; font:18px sans-serif; cursor:pointer; }
            .yp-masterpiece-controls button:hover { background:var(--comfy-input-bg,#353739); }
            .yp-masterpiece-controls button:disabled { opacity:.4; cursor:wait; }
            .yp-masterpiece-status { width:14px; flex:none; text-align:center; color:#9ab1a2; font:12px sans-serif; }
            .yp-masterpiece-controls[data-linked="false"] .yp-masterpiece-status { margin-right:auto; }
            .yp-masterpiece-status[data-state="error"] { color:#e3a5a5; }
            .yp-masterpiece-status[data-state="pending"] { color:var(--descrip-text,#aaa); }
            .yp-masterpiece-menu { position:fixed; width:192px; z-index:10000; padding:4px;
                box-sizing:border-box; border:1px solid var(--border-color,#484a4c); border-radius:8px;
                background:var(--comfy-menu-bg,#282a2c); color:var(--fg-color,#ddd); box-shadow:0 6px 20px #0005; }
            .yp-masterpiece-menu[hidden] { display:none; }
            .yp-masterpiece-menu button { display:block; width:100%; padding:8px 10px; border:0; border-radius:4px;
                background:transparent; color:inherit; text-align:left; font:13px sans-serif; cursor:pointer; }
            .yp-masterpiece-menu button:hover, .yp-masterpiece-menu button:focus-visible { background:var(--comfy-input-bg,#37393b); }
            .yp-masterpiece-menu button:last-child { color:#dfa7a7; }
            .yp-masterpiece-dialog { width:340px; max-width:calc(100vw - 32px); padding:18px; border:1px solid var(--border-color,#555);
                border-radius:10px; background:var(--comfy-menu-bg,#242428); color:var(--fg-color,#ddd); font:13px sans-serif; }
            .yp-masterpiece-dialog::backdrop { background:#0008; }
            .yp-masterpiece-dialog form { display:flex; flex-direction:column; gap:14px; }
            .yp-masterpiece-dialog input { padding:8px; border:1px solid var(--border-color,#555); border-radius:5px;
                background:var(--comfy-input-bg,#303036); color:inherit; }
            .yp-masterpiece-dialog .yp-masterpiece-actions { justify-content:flex-end; }
            .yp-masterpiece-dialog button { cursor:pointer; border:1px solid var(--border-color,#505055); border-radius:5px;
                background:var(--comfy-input-bg,#303036); color:inherit; padding:7px 12px; font:12px sans-serif; }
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
