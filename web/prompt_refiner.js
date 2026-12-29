import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

import { inputWidgets, setWidgetChoices } from "./yp_input_widgets.js";

const file = "yp_prompt_refiner_presets.json";
let library = [];
let bundled = [];
let initialText = {};
const snapshot = node => node.widgets.find(w => w?.name === "profile_snapshot");
const modes = ["Preset Default","Translate","Faithful","Balanced","Creative"];
const formats = ["plain_text:none","plain_text:first_frame","tags_scene:tagforge","h3_i2v:h3_i2v","json:none"];

function newProfileId() {
    return crypto.randomUUID?.() ?? "user-" + crypto.getRandomValues(new Uint32Array(4)).join("-");
}

function metadata(item) {
    const {name, text, ...meta} = item;
    return meta;
}

function storeSnapshot(node, item) {
    const widget = snapshot(node);
    if (widget) widget.value = JSON.stringify(metadata(item));
}

function fromNode(node) {
    const [title, instructions] = fields(node);
    let meta = {};
    try { meta = JSON.parse(snapshot(node)?.value || "{}"); }
    catch { alert("Повреждены метаданные профиля. Проверьте формат перед применением."); }
    return {...meta, name:title.value, text:instructions.value};
}

function migrate(items, seed) {
    const legacy = items.length && items.every(p => !p.id);
    const result = items.map(p => {
        if (p.id) return p;
        const base = seed.find(item => item.name === p.name);
        return {id:"legacy-" + encodeURIComponent(p.name), version:1, ...base, ...p};
    });
    if (legacy) for (const p of seed) {
        if (["adaptive","h3-image"].includes(p.id) && !result.some(i => i.name === p.name)) result.push(p);
    }
    if (new Set(result.map(p => p.id)).size !== result.length ||
        new Set(result.map(p => p.name)).size !== result.length) throw new Error("Повтор имени или ID профиля");
    return result;
}
const refiners = new Set();
const lastSelection = new WeakMap();

// Display state lives only in the DOM. Never assign generated text to a widget value.
const panels = new WeakMap();
const running = new Map();
const panelHeight = 156;

function nodeAtPath(path) {
    let graph = app.rootGraph ?? app.graph, node;
    for (const id of String(path).split(":")) {
        node = graph?.getNodeById?.(id) ?? graph?.getNodeById?.(Number(id));
        graph = node?.subgraph;
    }
    return node;
}

function showThinking(node, visible, resize = true) {
    const panel = panels.get(node);
    if (!panel || panel.visible === visible) return;
    const previous = panel.visible;
    panel.visible = visible;
    panel.widget.hidden = panel.widget.options.hidden = !visible;
    panel.widget.syncLiveVisibilityOptions?.();
    panel.root.style.display = visible ? "flex" : "none";
    if (!visible) panel.text.value = "";
    if (resize && previous !== undefined && node.size && !node.flags?.collapsed) {
        const delta = (visible ? 1 : -1) * (panelHeight + 4);
        node.setSize([node.size[0], Math.max(node.computeSize()[1], node.size[1] + delta)]);
    }
    node.setDirtyCanvas?.(true, true);
}

function syncThinking(node, resize = true) {
    const panel = panels.get(node);
    if (!panel) return;
    const sources = inputWidgets(node, "thinking");
    if (sources.length && sources.every(w => w.value === sources[0].value)) {
        showThinking(node, !!sources[0].value, resize);
    } else if (!connected(node, "thinking")) {
        showThinking(node, !!panel.toggle.value, resize);
    }
}

function displayThinking(node, value) {
    const panel = panels.get(node);
    if (!panel) return;
    const area = panel.text;
    if (area.value === value) return;
    const follow = area.scrollHeight - area.scrollTop - area.clientHeight <= 4;
    const top = area.scrollTop, start = area.selectionStart, end = area.selectionEnd;
    area.value = value;
    if (start !== end) area.setSelectionRange(start, end);
    area.scrollTop = follow ? area.scrollHeight : top;
}

function createThinking(node, instructions) {
    const toggle = node.widgets.find(w => w.name === "thinking");
    if (!node.addDOMWidget || !toggle) return;
    instructions.hidden = true;
    instructions.options ??= {};
    instructions.options.hidden = true;
    instructions.syncLiveVisibilityOptions?.();
    const root = document.createElement("div");
    root.className = "yp-refiner-thinking";
    root.style.cssText = "flex-direction:column;gap:4px;width:100%;height:100%;padding:2px;box-sizing:border-box";
    const title = document.createElement("span");
    title.textContent = "Thinking";
    title.style.cssText = "color:var(--input-text,#ddd);font:12px system-ui";
    const text = document.createElement("textarea");
    text.readOnly = true;
    text.spellcheck = false;
    text.setAttribute("aria-label", "Thinking");
    text.style.cssText = "flex:1;min-height:0;width:100%;resize:none;box-sizing:border-box;overflow:auto;user-select:text;white-space:pre-wrap;overscroll-behavior:contain;padding:7px;border:1px solid var(--border-color,#555);border-radius:5px;background:var(--comfy-input-bg,#191919);color:var(--input-text,#ddd);font:13px/1.4 monospace";
    text.addEventListener("wheel", e => e.stopPropagation());
    root.append(title, text);
    const widget = node.addDOMWidget("yp_thinking_view", "YP_THINKING", root, {
        serialize:false, hideOnZoom:false, hideInPanel:true,
        getMinHeight:() => panelHeight, getMaxHeight:() => panelHeight,
    });
    widget.serialize = false;
    const widgets = node.widgets;
    widgets.splice(widgets.indexOf(widget), 1);
    widgets.splice(widgets.indexOf(instructions) + 1, 0, widget);
    panels.set(node, {root, text, widget, toggle});
    const callback = toggle.callback;
    toggle.callback = function (...args) {
        const result = callback?.apply(this, args);
        syncThinking(node);
        return result;
    };
    syncThinking(node, false);
}

function setupThinking() {
    if (!api.addEventListener) return;
    api.addEventListener("executing", ({detail}) => {
        if (detail == null) return;
        const node = nodeAtPath(detail);
        if (!panels.has(node)) return;
        syncThinking(node);
        displayThinking(node, "");
        running.set(String(detail), node);
    });
    api.addEventListener("progress_text", ({detail}) => {
        const prefix = "yp-thinking/";
        if (!String(detail.nodeId).startsWith(prefix)) return;
        const path = detail.nodeId.slice(prefix.length).replaceAll("/", ":");
        const node = running.get(path);
        if (!node || nodeAtPath(path) !== node) return;
        if (connected(node, "thinking") && !inputWidgets(node, "thinking").length) showThinking(node, true);
        if (!panels.get(node)?.visible) return;
        // Native previews are cumulative. Qwen can open <think> in the template.
        const value = detail.text.split("</think>", 1)[0].replace("<think>", "");
        displayThinking(node, value.replace(/<\/?t?h?i?n?k?$/i, ""));
    });
    for (const name of ["execution_error", "execution_interrupted", "execution_success"]) {
        api.addEventListener(name, () => running.clear());
    }
}

function connected(node, name) {
    return node.inputs?.some(slot => slot.name === name && slot.link != null);
}

// Comfy skips connected seeds. A Signal sender exposes the editable number
// in a different subgraph, where Comfy cannot resolve the linked control.
function bindSignalSeed(node) {
    const seed = node.widgets.find(w => w.name === "seed");
    const control = seed?.linkedWidgets?.find(w => w.name === "control_after_generate");
    if (!control) return;
    let queued = false;
    for (const phase of ["beforeQueued", "afterQueued"]) {
        const native = control[phase];
        control[phase] = function (...args) {
            native?.apply(this, args);
            const before = app.ui?.settings?.getSettingValue?.("Comfy.WidgetControlMode") === "before";
            if (phase === "beforeQueued") {
                const first = !queued;
                queued = true;
                if (first || !before) return;
            } else if (before) return;

            const id = node.inputs?.find(slot => slot.name === "seed")?.link;
            if (id == null) return;
            const graph = node.graph;
            const link = graph.getLink?.(id) ?? graph.links?.get?.(id) ?? graph.links?.[id];
            if (!link || !graph.getNodeById?.(link.origin_id)?.__ypFieldSender) return;
            const targets = inputWidgets(node, "seed");
            if (targets.length !== 1) return;
            const target = targets[0];
            if (target.node?.type === "PrimitiveNode") return;
            const value = Number(target.value);
            if (!Number.isFinite(value)) return;
            const max = Math.min(seed.options?.max ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
            let next;
            switch (control.value) {
                case "randomize": {
                    // Match Comfy's 50-bit random seed range.
                    const range = Math.min(max + 1, 2 ** 50);
                    next = Math.floor(Math.random() * range);
                    if (next === value) next = (next + 1) % range;
                    break;
                }
                case "increment": next = Math.min(max, value + 1); break;
                case "decrement": next = Math.max(0, value - 1); break;
                default: return;
            }
            target.value = next;
            target.callback?.(next);
            if (seed !== target) seed.value = next;
            node.setDirtyCanvas?.(true, true);
        };
    }
}

function presetSources(node) {
    const sources = inputWidgets(node, "preset");
    return sources.every(w => w.value === sources[0].value) ? sources : [];
}

function syncPreset(node, {select = false, executing = false} = {}) {
    const [preset, instructions] = fields(node);
    const sources = presetSources(node);
    const names = library.map(item => item.name);
    for (const widget of new Set([preset, ...sources])) {
        setWidgetChoices(widget, names.length ? names : [""]);
    }
    if (!sources.length) return;
    const active = sources[0].value;
    const empty = !String(instructions.value ?? "").trim();
    let item = library.find(entry => entry.name === active);
    if (!item && active === "Krea") item = library.find(entry => entry.name === "Krea2");
    // Old workflows can have a removed preset with no saved instruction.
    if (!item && empty && active === "Universal") item = library.find(p => p.id === "adaptive");
    if (!item && empty && ["Krea","Krea2"].includes(active) && bundled.length) return;
    if (!item && empty) item = library[0];
    if (!item) return;
    // A promoted widget may proxy the inner value or store a separate value.
    const changed = preset.value !== active ||
        (lastSelection.has(node) && lastSelection.get(node) !== active);
    lastSelection.set(node, item.name);
    if (item.name !== active) {
        for (const widget of sources) widget.value = item.name;
    }
    if (preset.value !== item.name) preset.value = item.name;
    if (connected(node, "instructions")) return;
    const editing = instructions.inputEl?.matches?.(":focus");
    if (select || changed || (empty && (executing || !editing))) {
        storeSnapshot(node, item);
        instructions.value = item.text;
        node.setDirtyCanvas?.(true, true);
    }
}

function syncRefiners(linkedOnly = false) {
    for (const ref of refiners) {
        const node = ref.deref();
        if (!node) refiners.delete(ref);
        else {
            if (!linkedOnly || connected(node, "preset")) syncPreset(node);
            syncThinking(node);
        }
    }
}

function updateLibrary(items) {
    library = items;
    syncRefiners();
    return items;
}

function enableDragging(dialog) {
    const key = "yp.promptRefiner.dialogPosition";
    const handle = dialog.querySelector("strong");
    const view = dialog.ownerDocument.defaultView;
    let position, drag;
    try {
        const saved = JSON.parse(view.localStorage.getItem(key));
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved;
    } catch { /* Storage may be disabled. */ }

    function place() {
        const {width, height} = dialog.getBoundingClientRect();
        const maxX = Math.max(0, view.innerWidth - width);
        const maxY = Math.max(0, view.innerHeight - height);
        const x = Math.max(0, Math.min(position?.x ?? maxX / 2, maxX));
        const y = Math.max(0, Math.min(position?.y ?? maxY / 2, maxY));
        dialog.style.left = x + "px";
        dialog.style.top = y + "px";
        return {x, y};
    }

    handle.onpointerdown = event => {
        if (event.button !== 0 || drag) return;
        const {left, top} = dialog.getBoundingClientRect();
        handle.setPointerCapture(event.pointerId);
        drag = {id:event.pointerId, dx:event.clientX - left, dy:event.clientY - top};
        event.preventDefault();
    };
    handle.onpointermove = event => {
        if (drag?.id !== event.pointerId) return;
        position = {x:event.clientX - drag.dx, y:event.clientY - drag.dy};
        position = place();
    };
    handle.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        if (position) {
            try { view.localStorage.setItem(key, JSON.stringify(position)); }
            catch { /* Dragging still works without storage. */ }
        }
    };
    place();
    const observer = new view.ResizeObserver(place);
    observer.observe(dialog);
    view.addEventListener("resize", place);
    dialog.onclose = () => {
        observer.disconnect();
        view.removeEventListener("resize", place);
        dialog.remove();
    };
}

async function readLibrary(seed) {
    const response = await api.getUserData(file, {cache:"no-store"});
    if (response.status === 404) return seed.map(p => ({
        ...p, text: initialText[p.id] ?? p.text
    }));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const items = await response.json();
    if (!Array.isArray(items) || items.some(item =>
        typeof item?.name !== "string" || !item.name.trim() ||
        typeof item.text !== "string" || !item.text.trim())) {
        throw new Error("Неверный формат " + file);
    }
    const migrated = migrate(items, seed);
    for (const p of migrated) {
        if (typeof p.id !== "string" || typeof (p.system_prompt ?? "") !== "string" ||
            !modes.includes(p.default_refinement_mode ?? modes[0]) ||
            !formats.includes((p.output_format ?? "plain_text") + ":" + (p.postprocessor ?? "none")))
            throw new Error("Проверьте поля профиля " + p.name);
    }
    return migrated;
}

function fields(node) {
    return ["preset", "instructions"].map(name => node.widgets.find(w => w.name === name));
}

async function showPresets(node, seed) {
    const [title, instructions] = fields(node);
    const linked = connected(node, "instructions") || connected(node, "profile_snapshot") || !presetSources(node).length;
    let items;
    try {
        items = updateLibrary(await readLibrary(seed));
    } catch (error) {
        alert("Не удалось открыть пресеты. " + error.message);
        return;
    }
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "width:min(720px,88vw);padding:20px;border:1px solid #666;border-radius:12px;background:var(--comfy-menu-bg,#222);color:var(--input-text,#eee);font:14px/1.5 system-ui";
    Object.assign(dialog.style, {
        position:"fixed", margin:"0", inset:"auto", boxSizing:"border-box",
        maxHeight:"100vh", overflow:"auto", transform:"none",
    });
    dialog.innerHTML = `
        <style>
            .yp-refiner {display:grid;gap:12px}
            .yp-refiner strong {cursor:grab;touch-action:none;user-select:none;padding:10px;margin:-10px}
            .yp-refiner strong:active {cursor:grabbing}
            .yp-refiner :is(select,input,textarea,button) {padding:9px;border:1px solid #666;border-radius:6px;background:var(--comfy-input-bg,#171717);color:inherit;font:inherit;min-width:0}
            .yp-refiner button:enabled {cursor:pointer}
            .yp-refiner button:enabled:hover {border-color:#9bd5ff}
            .yp-refiner button:disabled {opacity:.45}
            .yp-refiner div {display:flex;gap:8px;flex-wrap:wrap}
        </style>
        <section class="yp-refiner">
            <strong title="Перетащите окно за заголовок">⠿　Prompt Refiner · Пресеты</strong>
            <div>
                <select aria-label="Общие пресеты" style="flex:1"></select>
                <button id="load">Из ноды</button>
                <button id="stock">Из поставки</button>
                <button id="add">+ Новый</button>
                <button id="remove" style="color:#ff9797">Удалить</button>
            </div>
            <input aria-label="Название" placeholder="Название пресета">
            <textarea aria-label="Инструкция" placeholder="Введите инструкцию" spellcheck="false"
                style="height:min(38vh,350px);resize:vertical;font:14px/1.55 monospace"></textarea>
            <details><summary>Профиль и рекомендуемые настройки</summary>
                <div><label>Формат <select id="format"></select></label>
                <label>Режим <select id="mode"></select></label></div>
                <textarea id="system" placeholder="Системная инструкция" style="width:96%"></textarea>
                <label>Рекомендации JSON <input id="settings" style="width:90%"></label>
                <button id="recommend">Применить параметры к ноде</button>
                <button id="faithful">Перенести старый режим Anima в Faithful</button>
            </details>
            <span role="status"></span>
            <div>
                <button id="save" style="background:#275776">Сохранить</button>
                <button id="duplicate">Сохранить как…</button>
                <button id="apply">Применить к ноде</button>
                <button id="close" style="margin-left:auto">Закрыть</button>
            </div>
        </section>`;
    const get = selector => dialog.querySelector(selector);
    const list = get("select"), name = get("input"), text = get("textarea"), status = get("[role=status]");
    const format = get("#format"), mode = get("#mode"), system = get("#system"), settings = get("#settings");
    for (const value of formats) format.add?.(new Option(value, value));
    for (const value of modes) mode.add?.(new Option(value, value));
    const state = () => JSON.stringify([name.value,text.value,format.value,mode.value,system.value,settings.value]);
    let index, original, clean, busy = false;
    function draft() {
        try {
            const [output_format, postprocessor] = format.value.split(":");
            const recommended_settings = JSON.parse(settings.value);
            if (!recommended_settings || typeof recommended_settings !== "object" || Array.isArray(recommended_settings))
                throw new Error("Ожидается объект JSON");
            return {...original, id:original.id || newProfileId(), version:original.version || 1,
                name:name.value.trim(), text:text.value, system_prompt:system.value, output_format, postprocessor,
                default_refinement_mode:mode.value, recommended_settings};
        } catch (error) { status.textContent = error.message; }
    }
    function applySettings(values) {
        const allowed = ["temperature","max_length","thinking","sampling","top_k","top_p","min_p",
            "repetition_penalty","presence_penalty","mtp","refinement_mode"];
        const applied = [];
        node.graph?.beforeChange?.();
        for (const [key, value] of Object.entries(values)) {
            const widget = node.widgets.find(w => w?.name === key);
            if (!allowed.includes(key) || !widget || connected(node, key) || typeof widget.value !== typeof value) continue;
            const opts = widget.options ?? {};
            if (typeof value === "number" && (!Number.isFinite(value) || value < opts.min || value > opts.max ||
                (["max_length","top_k"].includes(key) && !Number.isInteger(value)))) continue;
            if (typeof value === "string" && !opts.values?.includes(value)) continue;
            widget.value = value;
            widget.callback?.(value);
            applied.push(key);
        }
        node.graph?.afterChange?.();
        node.setDirtyCanvas?.(true,true);
        status.textContent = "Применено: " + (applied.join(", ") || "нет доступных параметров");
    }
    get("#recommend").onclick = () => {
        const item = draft();
        if (item) applySettings(item.recommended_settings);
    };
    get("#faithful").onclick = () => applySettings({refinement_mode:"Faithful"});
    function render(selected, draft) {
        index = selected;
        original = draft ?? items[index] ?? {name:"", text:""};
        list.replaceChildren(new Option("Новый пресет", "-1"));
        items.forEach((item, i) => list.add(new Option(item.name, String(i))));
        list.value = String(index);
        name.value = original.name;
        text.value = original.text;
        format.value = (original.output_format || "plain_text") + ":" + (original.postprocessor || "none");
        mode.value = original.default_refinement_mode || modes[0];
        system.value = original.system_prompt || "";
        settings.value = JSON.stringify(original.recommended_settings || {});
        get("#faithful").hidden = original.id !== "anima";
        clean = state();
        text.scrollTop = 0;
        get("#stock").disabled = !seed.some(p => p.id && p.id === original.id);
        get("#remove").disabled = index < 0;
        get("#apply").disabled = linked;
        status.textContent = linked ? "Для применения отключите входы preset и instructions."
            : "Сохранить — для всех воркфлоу. Применить — только в эту ноду.";
    }
    function discard() {
        return state() === clean ||
            confirm("Отменить несохранённые изменения?");
    }
    async function persist(next, selected) {
        busy = true;
        dialog.querySelector("section").inert = true;
        try {
            if (JSON.stringify(await readLibrary(seed)) !== JSON.stringify(items)) {
                throw new Error("Список изменился в другом окне. Скопируйте правки и откройте пресеты заново.");
            }
            await api.storeUserData(file, next, {overwrite:true, stringify:true, throwOnError:true});
            items = updateLibrary(next);
            render(selected);
            status.textContent = "Список сохранён для всех воркфлоу.";
        } catch (error) {
            status.textContent = "Не удалось сохранить. " + error.message;
        } finally {
            busy = false;
            get("section").inert = false;
        }
    }
    list.onchange = () => {
        if (discard()) render(Number(list.value));
        else list.value = String(index);
    };
    get("#load").disabled = linked || !instructions.value;
    get("#load").onclick = () => {
        if (discard()) render(items.findIndex(item => item.name === title.value),
            fromNode(node));
    };
    get("#stock").onclick = () => {
        const stock = seed.find(p => p.id && p.id === original.id);
        if (!stock || !discard()) return;
        render(index, {...stock, name:original.name});
        clean = null;
        status.textContent = "Версия из поставки. Примените к ноде или сохраните отдельно.";
    };
    get("#add").onclick = () => {
        if (discard()) { render(-1); name.focus(); }
    };
    get("#remove").onclick = () => {
        if (index >= 0 && confirm("Удалить «" + items[index].name + "» из общего списка?")) {
            return persist(items.filter((_, i) => i !== index), Math.min(index, items.length - 2));
        }
    };
    function save(target, value) {
        if (value == null) return;
        const item = draft();
        if (!item) return;
        item.name = value.trim();
        if (target === items.length && original.id) item.id = newProfileId();
        if (!item.name || !item.text.trim()) return status.textContent = "Заполните название и инструкцию.";
        if (items.some((entry, i) => i !== target && entry.name.toLowerCase() === item.name.toLowerCase())) {
            return status.textContent = "Такое название уже есть.";
        }
        const next = items.slice();
        next[target] = item;
        return persist(next, target);
    }
    get("#save").onclick = () => save(index < 0 ? items.length : index, name.value);
    get("#duplicate").onclick = () => save(items.length, prompt("Название нового пресета", name.value));
    get("#apply").onclick = () => {
        if (!name.value.trim() || !text.value.trim()) return status.textContent = "Заполните название и инструкцию.";
        const item = draft();
        if (!item) return;
        node.graph?.beforeChange?.();
        storeSnapshot(node, item);
        for (const source of presetSources(node)) source.value = name.value.trim();
        title.value = name.value.trim();
        instructions.value = text.value;
        lastSelection.delete(node);
        syncPreset(node);
        node.graph?.afterChange?.();
        node.setDirtyCanvas?.(true, true);
        dialog.close();
    };
    get("#close").onclick = () => { if (discard()) dialog.close(); };
    dialog.oncancel = event => { if (busy || !discard()) event.preventDefault(); };
    const current = items.findIndex(item => item.name === title.value);
    if (current < 0 && !linked && instructions.value) {
        render(-1, fromNode(node));
    } else {
        render(current < 0 && items.length ? 0 : current);
    }
    document.body.append(dialog);
    dialog.showModal();
    enableDragging(dialog);
}

app.registerExtension({
    name: "YP.PromptRefiner.Presets",
    setup() {
        // Promoted controls may change without invoking the inner widget callback.
        setupThinking();
        setInterval(() => syncRefiners(true), 250);
    },
    async beforeRegisterNodeDef(type, data) {
        if (data.name !== "YP_PromptRefiner") return;
        const options = data.input.required.instructions[1];
        bundled = options.yp_profiles ?? [];
        initialText = options.yp_initial_text ?? {};
        const seed = bundled.length ? bundled : Object.entries(options.yp_presets ?? {Krea2: options.default})
            .map(([name, text]) => ({name, text}));
        try {
            updateLibrary(await readLibrary(seed));
        } catch (error) {
            console.warn("Prompt Refiner", error);
            updateLibrary(seed);
        }
        const previous = type.prototype.onNodeCreated;
        const configure = type.prototype.configure;
        type.prototype.configure = function (info, ...args) {
            // Older workflows stored suffix immediately after seed. Temperature
            // at index 8 distinguishes them even if suffix is a mode name.
            const values = info?.widgets_values;
            if (Array.isArray(values) && values.length >= 6
                && (values.length <= 8 || typeof values[8] === "number")
                && this.widgets[6]?.name === "control_after_generate") {
                const migrated = values.slice();
                migrated.splice(6, 0, "fixed");
                info = {...info, widgets_values: migrated};
            }
            const widget = snapshot(this);
            if (widget) widget.value = "";
            const mode = this.widgets.find(w => w?.name === "refinement_mode");
            if (mode && Array.isArray(values) && values.length <= 19) mode.value = modes[0];
            return configure.call(this, info, ...args);
        };
        const executed = type.prototype.onExecuted;
        type.prototype.onExecuted = function (message, ...args) {
            const result = executed?.call(this, message, ...args);
            const value = message?.yp_thinking?.[0] ?? "";
            syncThinking(this);
            if (connected(this, "thinking") && !inputWidgets(this, "thinking").length) showThinking(this, !!value);
            displayThinking(this, panels.get(this)?.visible ? value : "");
            for (const [path, node] of running) if (node === this) running.delete(path);
            return result;
        };
        const configured = type.prototype.onConfigure;
        type.prototype.onConfigure = function (...args) {
            const result = configured?.apply(this, args);
            if (snapshot(this) && !snapshot(this).value) {
                const [title] = fields(this);
                storeSnapshot(this, bundled.find(p => p.name === title.value) ?? {});
            }
            syncThinking(this, false);
            displayThinking(this, "");
            lastSelection.delete(this);
            syncPreset(this);
            return result;
        };
        type.prototype.onNodeCreated = function (...args) {
            const result = previous?.apply(this, args);
            bindSignalSeed(this);
            const node = this;
            const [title, instructions] = fields(this);
            createThinking(this, instructions);
            title.value = library[0]?.name ?? "";
            instructions.value = library[0]?.text ?? "";
            if (library[0]) storeSnapshot(this, library[0]);
            const meta = snapshot(this);
            if (meta) {
                const serializeMeta = meta.serializeValue;
                meta.serializeValue = function (...args) {
                    syncPreset(node, {executing:true});
                    return serializeMeta ? serializeMeta.apply(this, args) : this.value;
                };
            }
            refiners.add(new WeakRef(this));
            syncPreset(this);
            const original = title.callback;
            title.callback = function (value, ...args) {
                const result = original?.call(this, value, ...args);
                syncPreset(node, {select:true});
                return result;
            };
            const serialize = instructions.serializeValue;
            instructions.serializeValue = function (...args) {
                syncPreset(node, {executing:true});
                return serialize ? serialize.apply(this, args) : this.value;
            };
            instructions.inputEl?.addEventListener?.("blur", () => syncPreset(node));
            this.addWidget("button", "Пресеты", false, () => showPresets(this, seed), {serialize:false});
            return result;
        };
    },
});
