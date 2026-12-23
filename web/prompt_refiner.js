import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

import { inputWidgets, setWidgetChoices } from "./yp_input_widgets.js";

const file = "yp_prompt_refiner_presets.json";
let library = [];
const refiners = new Set();
const lastSelection = new WeakMap();

function connected(node, name) {
    return node.inputs?.some(slot => slot.name === name && slot.link != null);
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
        instructions.value = item.text;
        node.setDirtyCanvas?.(true, true);
    }
}

function syncRefiners(linkedOnly = false) {
    for (const ref of refiners) {
        const node = ref.deref();
        if (!node) refiners.delete(ref);
        else if (!linkedOnly || connected(node, "preset")) syncPreset(node);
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
    if (response.status === 404) return seed;
    if (!response.ok) throw new Error("HTTP " + response.status);
    const items = await response.json();
    if (!Array.isArray(items) || items.some(item =>
        typeof item?.name !== "string" || !item.name.trim() ||
        typeof item.text !== "string" || !item.text.trim())) {
        throw new Error("Неверный формат " + file);
    }
    return items;
}

function fields(node) {
    return ["preset", "instructions"].map(name => node.widgets.find(w => w.name === name));
}

async function showPresets(node, seed) {
    const [title, instructions] = fields(node);
    const linked = connected(node, "instructions") || !presetSources(node).length;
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
                <button id="add">+ Новый</button>
                <button id="remove" style="color:#ff9797">Удалить</button>
            </div>
            <input aria-label="Название" placeholder="Название пресета">
            <textarea aria-label="Инструкция" placeholder="Введите инструкцию" spellcheck="false"
                style="height:min(38vh,350px);resize:vertical;font:14px/1.55 monospace"></textarea>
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
    let index, original, busy = false;
    function render(selected, draft) {
        index = selected;
        original = draft ?? items[index] ?? {name:"", text:""};
        list.replaceChildren(new Option("Новый пресет", "-1"));
        items.forEach((item, i) => list.add(new Option(item.name, String(i))));
        list.value = String(index);
        name.value = original.name;
        text.value = original.text;
        text.scrollTop = 0;
        get("#remove").disabled = index < 0;
        get("#apply").disabled = linked;
        status.textContent = linked ? "Для применения отключите входы preset и instructions."
            : "Сохранить — для всех воркфлоу. Применить — только в эту ноду.";
    }
    function discard() {
        return (name.value === original.name && text.value === original.text) ||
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
            {name:title.value, text:instructions.value});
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
        const item = {name:value.trim(), text:text.value};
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
        if (!text.value.trim()) return status.textContent = "Введите инструкцию.";
        node.graph?.beforeChange?.();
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
        render(-1, {name:title.value, text:instructions.value});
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
        setInterval(() => syncRefiners(true), 250);
    },
    async beforeRegisterNodeDef(type, data) {
        if (data.name !== "YP_PromptRefiner") return;
        const options = data.input.required.instructions[1];
        const seed = Object.entries(options.yp_presets ?? {Krea2: options.default})
            .map(([name, text]) => ({name, text}));
        try {
            updateLibrary(await readLibrary(seed));
        } catch (error) {
            console.warn("Prompt Refiner", error);
        }
        const previous = type.prototype.onNodeCreated;
        const configured = type.prototype.onConfigure;
        type.prototype.onConfigure = function (...args) {
            const result = configured?.apply(this, args);
            lastSelection.delete(this);
            syncPreset(this);
            return result;
        };
        type.prototype.onNodeCreated = function (...args) {
            const result = previous?.apply(this, args);
            const [title, instructions] = fields(this);
            title.value = library[0]?.name ?? "";
            instructions.value = library[0]?.text ?? "";
            refiners.add(new WeakRef(this));
            syncPreset(this);
            const original = title.callback;
            const node = this;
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
