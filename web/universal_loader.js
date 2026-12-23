import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { inputWidgets, setWidgetChoices } from "./yp_input_widgets.js";

const actions = new Map();
const loaders = new Set();
let serial = 0;

function stackRows(node) {
    const raw = widget(node, "lora_config")?.value;
    const rows = raw && typeof raw === "string" ? JSON.parse(raw) : [];
    const legacy = widget(node, "lora").value;
    if (legacy && legacy !== "Off") rows.unshift({name:legacy, strength:widget(node,"strength").value, enabled:true});
    return rows;
}

function saveRows(node, rows) {
    node.graph?.beforeChange?.();
    widget(node,"lora").value = "Off";
    widget(node,"lora_config").value = JSON.stringify(rows);
    node.graph?.afterChange?.();
    node.graph?.change?.();
    node._ypLoaderSync?.();
    node.setDirtyCanvas(true,true);
}

function widget(node, key) {
    return node.widgets.find(w => w.name === key);
}

const internalFields = ["lora","strength","lora_config"];

function configurePorts(node) {
    // Workflows saved before the external stack port had a STRING widget here.
    const old = node.inputs.find(i=>i.name === "lora_stack" && i.type === "STRING");
    if (old) {
        old.name = "lora_config";
        old.widget = {name:old.name};
    }
    for (let i=node.inputs.length-1; i>=0; i--) {
        const slot = node.inputs[i];
        if (internalFields.includes(slot.name) && slot.link == null) {
            delete slot.widget;
            node.removeInput(i);
        }
    }
    if (!node.inputs.some(i=>i.name === "lora_stack")) node.addInput("lora_stack","LORA_STACK");
}

function select(node, key, value) {
    const field = inputWidgets(node,key)[0] ?? widget(node, key);
    if (field.value === value) return;
    field.value = value;
    field.callback?.(value, app.canvas, node);
    if (key === "model_name") {
        for (const [name, reset] of Object.entries({clip:"Auto", clip_2:"Off", clip_type:"Auto", vae:"Auto"})) {
            select(node, name, reset);
        }
        const rows = stackRows(node);
        if (rows.length) saveRows(node, rows.map(row => ({...row,enabled:false})));
        const manager = catalogs.get("lora");
        if (manager?.node === node) manager.dialog.close();
    }
    node.graph?.change?.();
    node.setDirtyCanvas(true, true);
}

const catalogs = new Map();
let pendingCatalog;

async function fetchCatalog() {
    const response = await api.fetchApi("/object_info/YP_UniversalLoader", {
        cache:"no-store", signal:AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const inputs = (await response.json()).YP_UniversalLoader?.input?.required;
    if (!Array.isArray(inputs?.model_name?.[0]) || !Array.isArray(inputs?.lora?.[0])) {
        throw new Error("Нет данных каталога");
    }
    return inputs;
}

function positionCatalog(dialog, header, key) {
    const storageKey = "YP.UniversalLoader.position." + key;
    let position, drag;
    try { position = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    if (![position?.left, position?.top].every(Number.isFinite)) position = null;
    function fit() {
        const x = Math.max(0, window.innerWidth - dialog.offsetWidth);
        const y = Math.max(0, window.innerHeight - dialog.offsetHeight);
        dialog.style.left = Math.max(0, Math.min(position?.left ?? x / 2, x)) + "px";
        dialog.style.top = Math.max(0, Math.min(position?.top ?? y / 2, y)) + "px";
    }
    function save() {
        const {left, top} = dialog.getBoundingClientRect();
        position = {left, top};
        try { localStorage.setItem(storageKey, JSON.stringify(position)); } catch {}
    }
    header.title = "Перетащите окно за заголовок. Двойной щелчок вернёт его в центр.";
    header.onpointerdown = event => {
        if (event.button !== 0 || drag || event.target.closest("button")) return;
        const box = dialog.getBoundingClientRect();
        drag = {id:event.pointerId, x:event.clientX - box.left, y:event.clientY - box.top};
        header.setPointerCapture(event.pointerId);
        event.preventDefault();
    };
    header.onpointermove = event => {
        if (drag?.id !== event.pointerId) return;
        position = {left:event.clientX - drag.x, top:event.clientY - drag.y};
        fit();
    };
    header.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        if (dialog.open) save();
    };
    header.ondblclick = event => {
        if (event.target.closest("button")) return;
        position = null;
        fit();
        save();
    };
    fit();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    observer?.observe(dialog);
    window.addEventListener("resize", fit);
    dialog.addEventListener("close", () => {
        observer?.disconnect();
        window.removeEventListener("resize", fit);
    }, {once:true});
}

function browse(node, inputs, key) {
    catalogs.get(key)?.dialog.close();
    const isModel = key === "model_name";
    const field = inputWidgets(node,key)[0] ?? widget(node, key);
    let options, models, active, available, entries;
    const saved = new Map(isModel ? [] : stackRows(node).map(item => [item.name,item]));
    const groups = new Map();
    function indexCatalog(data, values) {
        options = data[key][1] ?? {};
        models = data.model_name[1] ?? {};
        active = models.families?.[inputWidgets(node,"model_name")[0]?.value ?? widget(node,"model_name").value];
        available = new Set(values.filter(v => v !== "Off"));
        entries = [...new Set([...saved.keys(), ...available])].map(name => ({
            name, family: options.families?.[name] ?? "Не определено"
        }));
        groups.clear();
        for (const {family} of entries) groups.set(family, (groups.get(family) ?? 0) + 1);
    }
    indexCatalog(inputs,field.options?.values ?? inputs[key][0]);
    const outside = entries.some(e => saved.get(e.name)?.enabled && e.family !== active);
    let filter = !isModel && !outside && groups.has(active) ? active : null;

    const dialog = document.createElement("dialog");
    dialog.style.cssText = "position:fixed;inset:auto;margin:0;z-index:10001;width:min(800px,90vw);max-height:96vh;overflow:auto;border:1px solid #53606b;border-radius:16px;padding:0;background:#191d23;color:#eef3f8;box-shadow:0 12px 40px #0006";
    const root = document.createElement("div").attachShadow({mode:"open"});
    dialog.append(root.host);
    root.innerHTML = `
      <style>
        section{padding:20px;display:grid;gap:14px;font:14px/1.45 system-ui}
        header,nav{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
        header{cursor:grab;touch-action:none;user-select:none}header:active{cursor:grabbing}
        main div{display:flex;align-items:center;gap:5px;padding:5px;background:#222933;border-radius:8px}
        main span{flex:1;overflow-wrap:anywhere}main div button{padding:5px 9px}
        main div button:first-child{min-width:56px;text-align:center}
        main input{width:82px;padding:5px}
        main input[type=range]{width:clamp(72px,14vw,132px);accent-color:#76cfc2;cursor:pointer}
        main div:has(button:first-child[aria-pressed=false]) span{opacity:.65}
        @media(max-width:670px){main div{flex-wrap:wrap}main span{min-width:65%}}
        button:disabled{opacity:.4;cursor:default}
        main.loras{height:auto;max-height:min(56vh,590px)}
        strong{font-size:18px;margin-right:auto}
        button,input{font:inherit;color:inherit;background:#292f39;border:1px solid transparent;padding:7px 12px;border-radius:9px}
        button{cursor:pointer}button:hover,button:focus-visible,input:focus{border-color:#76cfc2}
        [aria-pressed=true]{background:#184940;color:#adf9e6}
        main{height:min(49vh,490px);overflow:auto;display:flex;flex-direction:column;gap:5px}
        main button{text-align:left;overflow-wrap:anywhere;padding:10px 12px}
        small{display:block;color:#aab8ca;margin-top:3px;overflow-wrap:anywhere}
        b{color:#86dfca;margin-right:10px}input{min-width:0}footer{color:#b4bfcc}
      </style>
      <section><header><strong></strong><small role="status"></small><button class="refresh">↻ Обновить</button><button class="close" aria-label="Закрыть">✕</button></header>
      <input type="search" placeholder="Поиск по названию или семейству" aria-label="Поиск">
      <nav></nav><main></main><footer></footer></section>`;
    const get = selector => root.querySelector(selector);
    get("strong").textContent = isModel ? "Каталог моделей" : "Менеджер LoRA · " + (active ?? "Все");
    get(".close").onclick = () => dialog.close();
    get("footer").textContent = isModel
        ? "При смене модели через каталог включится Auto, LoRA отключится. Встроенные компоненты имеют приоритет."
        : "Включённые LoRA применяются сверху вниз. При выключении сила сохраняется.";
    const search = get("input");
    const list = get("main");
    function button(parent, title, action, selected) {
        const el = document.createElement("button");
        el.textContent = title;
        el.onclick = action;
        el.setAttribute("aria-pressed", String(selected));
        parent.append(el);
        return el;
    }
    if (!isModel) list.className = "loras";
    let rows = isModel ? [] : entries.map(({name}) => saved.get(name) ?? {name,strength:1,enabled:false});
    let families = new Map(entries.map(e=>[e.name,e.family]));
    function persist() {
        saveRows(node, rows.filter(item => saved.has(item.name) || item.enabled || item.strength !== 1));
    }
    function commit() {
        const scroll = list.scrollTop;
        persist();
        render();
        list.scrollTop = scroll;
    }
    function renderStack(matches) {
        const visible = rows.map((item,index)=>index).filter(i=>matches(rows[i].name,families.get(rows[i].name)));
        visible.forEach((index, pos) => {
            const item = rows[index];
            const line = document.createElement("div");
            list.append(line);
            function control(icon, label, action) {
                const el = button(line,icon,action,false);
                el.title = label;
                el.setAttribute("aria-label",label);
                return el;
            }
            const toggle = control(item.enabled ? "Вкл" : "Выкл","Включить или отключить",()=>{
                item.enabled = !item.enabled;
                saved.set(item.name,item);
                toggle.textContent = item.enabled ? "Вкл" : "Выкл";
                toggle.setAttribute("aria-pressed",String(item.enabled));
                toggle.disabled = !available.has(item.name) && !item.enabled;
                persist();
            });
            toggle.disabled = !available.has(item.name) && !item.enabled;
            toggle.setAttribute("aria-pressed",String(item.enabled));
            const name = document.createElement("span");
            name.textContent = item.name;
            if (!available.has(item.name)) name.textContent = "Нет файла · " + item.name;
            else if (!filter)
                name.textContent = (options.families?.[item.name] ?? "Не определено") + " · " + item.name;
            line.append(name);
            const weight = document.createElement("input");
            Object.assign(weight,{type:"number",min:"-10",max:"10",step:"0.05",value:item.strength,title:"Сила LoRA"});
            weight.setAttribute("aria-label","Сила LoRA");
            const slider = document.createElement("input");
            slider.type = "range";
            slider.step = "0.05";
            slider.setAttribute("aria-label","Сила " + item.name);
            function syncWeight() {
                slider.min = Math.min(-1,Math.floor(item.strength));
                slider.max = Math.max(2,Math.ceil(item.strength));
                slider.value = weight.value = item.strength;
            }
            syncWeight();
            slider.oninput = () => { weight.value = slider.value; };
            slider.onchange = () => {
                item.strength = slider.valueAsNumber;
                persist();
            };
            weight.onchange = () => {
                if (Number.isFinite(weight.valueAsNumber)) {
                    item.strength = Math.min(10,Math.max(-10,weight.valueAsNumber));
                    persist();
                }
                syncWeight();
            };
            weight.onkeydown = event => {
                if (event.key === "Enter") weight.blur();
            };
            line.append(slider,weight);
            function move(to) {
                [rows[to],rows[index]] = [rows[index],rows[to]];
                saved.set(item.name,item);
                saved.set(rows[index].name,rows[index]);
                commit();
            }
            control("↑","Выше",()=>move(visible[pos-1])).disabled = pos === 0;
            control("↓","Ниже",()=>move(visible[pos+1])).disabled = pos === visible.length-1;
        });
    }
    function render() {
        list.replaceChildren();
        const words = search.value.toLowerCase().trim().split(/\s+/);
        function matches(name,family) {
            if (filter && filter !== family) return false;
            const target = (name + " " + family).toLowerCase();
            return words.every(word => target.includes(word));
        }
        if (!isModel) renderStack(matches);
        else for (const {name, family} of entries) {
            if (!matches(name,family)) continue;
            const title = name.startsWith(family + " · ") ? name.slice(family.length + 3) : name;
            const row = button(list, title, () => {
                select(node, key, name);
                dialog.close();
            }, name === field.value);
            const tag = document.createElement("b");
            tag.textContent = family;
            row.prepend(tag);
            const hint = models.hints?.[family];
            if (hint) {
                const note = document.createElement("small");
                const clip = [hint.clip, hint.clip_2].filter(Boolean).join(" + ");
                note.textContent = (models.sources?.[name]?.startsWith("CKPT | ") ? "Если нет встроенных · " : "") +
                    "CLIP — " + (clip || (family === "SeedVR2" ? "Off" : "вручную")) + " · VAE — " + (hint.vae || "вручную");
                row.append(note);
            }
        }
        if (!list.childElementCount) list.textContent = "Нет совпадений";
        list.scrollTop = 0;
    }
    function tabs() {
        const nav = get("nav");
        nav.replaceChildren();
        for (const [label, count] of [[null, entries.length], ...groups]) {
            button(nav, (label ?? "Все") + " · " + count, () => { filter = label; tabs(); render(); }, label === filter);
        }
        if (!isModel) button(nav, "Отключить все", () => {
            for (const item of rows) item.enabled = false;
            commit();
        }, false);
    }
    tabs();
    render();
    const refresh = get(".refresh");
    const status = get("header small");
    async function reload(manual) {
        refresh.disabled = true;
        status.textContent = "Проверка…";
        try {
            pendingCatalog ??= fetchCatalog().finally(()=>{ pendingCatalog = null; });
            const fresh = await pendingCatalog;
            if (catalogs.get(key)?.dialog !== dialog || !dialog.open) return;
            const previous = available;
            const scroll = list.scrollTop;
            const unchanged = JSON.stringify(inputs[key]) === JSON.stringify(fresh[key])
                && JSON.stringify(inputs.model_name) === JSON.stringify(fresh.model_name);
            node._ypUpdateCatalog?.(fresh);
            if (!manual && unchanged) {
                status.textContent = "";
                return;
            }
            indexCatalog(fresh,fresh[key][0]);
            const added = entries.filter(e=>available.has(e.name) && !previous.has(e.name));
            const hidden = filter && added.some(e=>e.family !== filter);
            if (!isModel) {
                const byName = new Map(rows.map(item=>[item.name,item]));
                families = new Map(entries.map(e=>[e.name,e.family]));
                rows = rows.filter(item=>families.has(item.name));
                for (const {name} of entries) {
                    if (!byName.has(name)) rows.push({name,strength:1,enabled:false});
                }
                get("strong").textContent = "Менеджер LoRA · " + (active ?? "Все");
            }
            if (!groups.has(filter)) filter = null;
            tabs();
            render();
            list.scrollTop = scroll;
            status.textContent = added.length
                ? "+" + added.length + (hidden ? " · см. «Все»" : "")
                : manual ? "Обновлено" : "";
        } catch (error) {
            status.textContent = "Не удалось обновить";
            console.warn("[YP Utils] Catalog refresh",error);
        } finally {
            refresh.disabled = false;
        }
    }
    refresh.onclick = () => reload(true);
    search.oninput = render;
    dialog.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Escape") dialog.close();
    });
    dialog.onpointerdown = () => {
        for (const entry of catalogs.values()) entry.dialog.style.zIndex = entry.dialog === dialog ? "10002" : "10001";
    };
    catalogs.set(key, {node, dialog});
    dialog.onclose = () => {
        if (catalogs.get(key)?.dialog === dialog) catalogs.delete(key);
        dialog.remove();
    };
    document.body.append(dialog);
    dialog.show();
    dialog.onpointerdown();
    positionCatalog(dialog, get("header"), key);
    search.focus();
    reload(false);
}

app.registerExtension({
    name: "YP.Utils.UniversalLoader",
    setup() {
        document.addEventListener("click", event => {
            const target = event.target?.closest?.("[data-yp-loader]");
            const open = actions.get(target?.getAttribute("data-yp-loader"));
            if (!open) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            open();
        },true);
        setInterval(() => {
            for (const node of loaders) {
                if (node.graph?.inputNode) node._ypLoaderSync();
            }
        },350);
    },
    beforeRegisterNodeDef(type, data) {
        if (data.name !== "YP_UniversalLoader") return;
        const removed = type.prototype.onRemoved;
        type.prototype.onRemoved = function(...args) {
            loaders.delete(this);
            for (const id of this._ypActionIds ?? []) actions.delete(id);
            for (const entry of catalogs.values()) {
                if (entry.node === this) entry.dialog.close();
            }
            return removed?.apply(this, args);
        };
        const created = type.prototype.onNodeCreated;
        type.prototype.onNodeCreated = function(...args) {
            const result = created?.apply(this, args);
            let inputs = data.input.required;
            let sources = inputs.model_name[1]?.sources ?? {};
            let titles = new Map(Object.entries(sources).map(([title, id]) => [id, title]));
            this._ypUpdateCatalog = fresh => {
                const previous = sources;
                inputs = fresh;
                sources = inputs.model_name[1]?.sources ?? {};
                titles = new Map(Object.entries(sources).map(([title,id])=>[id,title]));
                for (const name of ["model_name","lora","clip","clip_2","vae"]) {
                    const choices = fresh[name]?.[0];
                    if (!Array.isArray(choices)) continue;
                    for (const target of new Set([widget(this,name),...inputWidgets(this,name)])) {
                        if (!target) continue;
                        const value = target.value;
                        setWidgetChoices(target,choices);
                        const next = name === "model_name" ? titles.get(previous[value] ?? value) ?? value : value;
                        if (target.value !== next) target.value = next;
                    }
                }
                this._ypLoaderSync();
                this.setDirtyCanvas(true,true);
            };
            const model = widget(this, "model_name");
            model.label = "Модель";
            widget(this, "clip_2").label = "CLIP 2";
            // Keep the source and relative path stable when metadata changes.
            const serialize = this.onSerialize;
            this.onSerialize = function(data) {
                const result = serialize?.call(this, data);
                if (data.widgets_values && sources[model.value]) {
                    data.widgets_values[0] = sources[model.value];
                }
                return result;
            };
            for (const name of internalFields) {
                const field = widget(this,name);
                field.type = "converted-widget";
                field.computeSize = () => [0,-4];
                if (field.inputEl) field.inputEl.style.display = "none";
                field.serializeValue = () => field.value;
            }
            const controls = [];
            for (const [key,name,title] of [["model_name","model_catalog","Каталог моделей"],["lora","lora_manager","Менеджер LoRA"]]) {
                const old = widget(this,name);
                if (old) this.widgets.splice(this.widgets.indexOf(old),1);
                const id = String(++serial);
                const open = () => browse(this,inputs,key);
                actions.set(id,open);
                const button = this.addWidget("button",name,false,open,{serialize:false,"data-yp-loader":id});
                controls.push({name,title,id,open,button});
            }
            this._ypActionIds = controls.map(c=>c.id);
            this._ypLoaderSync = () => {
                if (titles.has(model.value)) model.value = titles.get(model.value);
                const current = inputWidgets(this,"model_name")[0]?.value ?? model.value;
                const family = inputs.model_name[1]?.families?.[current];
                const rows = stackRows(this);
                const count = rows.filter(row=>row.enabled).length;
                for (const {name,title,id,open,button} of controls) {
                    const slot = this.inputs.find(i=>i.name===name) ?? this.addInput(name,"BOOLEAN",{widget:{name}});
                    slot.widget ??= {name};
                    slot.alwaysVisible = false;
                    const suffix = name === "model_catalog" ? family : rows.length ? count + "/" + rows.length : "";
                    for (const target of new Set([button,...inputWidgets(this,name)])) {
                        if (target.type !== "button") continue;
                        target.options ??= {};
                        target.options["data-yp-loader"] = id;
                        target.callback = open;
                        target.label = suffix ? title + " · " + suffix : title;
                    }
                }
            };
            const configure = this.onConfigure;
            this.onConfigure = function(...args) {
                const result = configure?.apply(this,args);
                configurePorts(this);
                this._ypLoaderSync();
                return result;
            };
            const changed = model.callback;
            model.callback = (...args) => {
                changed?.apply(model,args);
                this._ypLoaderSync();
            };
            loaders.add(this);
            configurePorts(this);
            this._ypLoaderSync();
            this.setSize([Math.max(420, this.size[0]), this.computeSize()[1]]);
            return result;
        };
    }
});
