import { app } from "../../scripts/app.js";
import { qualityBuilder, qualityPresets } from "./quality_builder.js";
import { api } from "../../scripts/api.js";

import { negativeCatalog } from "./negative_catalog.js";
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

// Each node family owns its request cache and subscribers.
function createPresetController(catalog=null) {
    const presets=catalog?.presets??qualityPresets;
    const endpoint=catalog?"/yp-utils/negative-presets":"/yp-utils/masterpiece-presets";
    const textKey=catalog?"negative_tags":"quality_tags";
    const mixKey=catalog?"yp_negative_mix":"yp_quality_mix";
    const presetKey=catalog?"yp_negative_preset_id":"yp_masterpiece_preset_id";
    const controllers = new Set();
    let library = [], libraryRequest = null;
    const profiles = () => [...library, ...presets];

    async function presetRequest(data) {
        const response = await api.fetchApi(endpoint, data ? {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
        } : undefined);
        if (response.status === 404) throw new Error("Перезапустите ComfyUI для подключения библиотеки наборов.");
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Не удалось загрузить наборы.");
        library = result.presets;
        for (const controller of controllers) controller.refresh();
        return result;
    }

    return function setupMasterpiece(node) {
        if (node._ypMasterpiece) {
            node._ypMasterpiece.reconfigure();
            return;
        }
        const widget = name => node.widgets?.find(w => w.name === name);
        const preset = widget("preset_name"), tags = widget(textKey);
        if (!preset || !tags) return;
        node.properties ??= {};
        // Keep the two original serialized inputs in their original order.
        preset.label = "Мои наборы";
        tags.type = "converted-widget";
        tags.computeSize = () => [0,-4];

        if (tags.inputEl) tags.inputEl.style.display = "none";
        let disposed = false, writing = false, current, picked, signature;
        const sources = name => masterpieceInputWidgets(node,name);
        function value(name) {
            const widgets = sources(name);
            if (!widgets.length || widgets.some(w => w.value !== widgets[0].value)) return null;
            return String(widgets[0].value ?? "");
        }
        function read() {
            const name = value("preset_name"), text = value(textKey);
            if (name===null || text===null)
                throw Error("Поля заданы внешней нодой или различаются в экземплярах субграфа.");
            const saved=node.properties[mixKey];
            if(saved?.name===name && saved.text===text && typeof saved.base==="string"
                && Array.isArray(saved.ids) && Array.isArray(saved.added)) return {name,text,mix:saved};
            return {name,text};
        }
        function write(name,text,mix) {
            writing = true;
            try {
                builder.reset?.();
                if(mix?.ids.length) node.properties[mixKey]={...mix,name,text};
                else delete node.properties[mixKey];
                current = name;
                picked = profiles().find(p => p.name===name)?.id ?? null;
                node.properties[presetKey] = picked;
                for (const [w,v] of [[preset,name],[tags,text]]) {
                    for (const target of new Set([w,...sources(w.name)])) {
                        if (target.value===v) continue;
                        target.value=v;
                        if (target!==w) target.callback?.call(target,v);
                    }
                }
            } finally { writing=false; }
            node.setDirtyCanvas?.(true,true);
        }
        function sync() {
            if (disposed || writing) return;
            if (node.graph?.inputNode)
                for (const host of masterpieceHosts(node.graph)) builder.bind(host);
            const name=value("preset_name");
            const text=value(textKey);
            if (name===null || text===null) {
                signature=null;
                builder.show("Внешние параметры","Текст задаётся извне или различается между экземплярами.",true);
                return;
            }
            const entries=profiles();
            // Keep a built-in or portable snapshot selectable only while active.
            const choices=[...new Set([...(catalog?[presets[0].name]:[]),...library.map(p=>p.name),name])];
            for (const w of new Set([preset,...sources("preset_name")])) setMasterpieceChoices(w,choices);
            const entry=entries.find(p=>p.name===name);
            // Loading a graph never replaces its snapshot with library text.
            if (name!==current && entry) write(name,entry.text);
            current=name;
            const actual=value(textKey)??text;
            const title=catalog && entry===presets[0] && actual?"Свой негатив":
                (entry?.title??name)+(entry && entry.text!==actual?" · изменено":"");
            const locked=node.inputs?.some(i=>i.name===textKey && i.link!=null)??false;
            if (signature?.title!==title || signature?.text!==actual || signature?.locked!==locked) {
                signature={title,text:actual,locked};
                builder.show(title,actual,locked);
            }
        }
        function fromSnapshot() {
            current=String(preset.value??"");
            picked=node.properties[presetKey]??null;
            signature=null;
        }
        fromSnapshot();
        function checkName(name) {
            if (presets.some(p=>p.name===name)) throw Error("Имя занято готовым набором.");
        }
        const builder=qualityBuilder(node,{
            read, library:()=>library,
            async ready(){
                if (!libraryRequest) libraryRequest=presetRequest().catch(error=>{libraryRequest=null;throw error;});
                await libraryRequest;
            },
            async create(name,text) {
                checkName(name);
                const result=await presetRequest({action:"create",name,text});
                return result.presets.find(p=>p.id===result.selected_id);
            },
            async change(action,p,fields) {
                if (p.builtin || !library.includes(p)) throw Error("Профиль изменился. Откройте библиотеку заново.");
                if (fields.name) checkName(fields.name);
                await presetRequest({action,id:p.id,...fields});
            },
            apply(name,text,initial,mix) {
                const before=read();
                if (before.name!==initial.name || before.text!==initial.text)
                    throw Error("Теги в графе изменились. Откройте конструктор заново.");
                const graph=node.graph?.rootGraph??node.graph;
                graph?.beforeChange?.();
                try { write(name,text,mix); sync(); graph?.change?.(); }
                finally { graph?.afterChange?.(); }
            }
        },catalog);
        tags.serializeValue=()=>builder.temporary?.()??tags.value;
        const originalCallback=preset.callback;
        preset.callback=function(...args) {
            const result=originalCallback?.apply(this,args);
            sync();
            return result;
        };
        const timer=setInterval(sync,250);
        const controller={
            refresh(){
                const entry=library.find(p=>p.id===picked);
                if (entry && entry.name!==current && value("preset_name")===current && value(textKey)!==null)
                    write(entry.name,value(textKey));
                sync();
            },
            reconfigure(){ builder.reset?.(); fromSnapshot(); builder.configure(); },
            dispose(){
                disposed=true;
                preset.callback=originalCallback;
                clearInterval(timer);
                controllers.delete(controller);
                builder.dispose();
            }
        };
        node._ypMasterpiece=controller;
        controllers.add(controller);
        sync();
        libraryRequest ??= presetRequest().catch(error=>{libraryRequest=null;console.warn("[YP Utils]",error);});
        node.setSize?.([Math.max(390,node.size?.[0]??0),Math.max(156,node.size?.[1]??0)]);
    };
}

const setupQuality=createPresetController();
const setupNegative=createPresetController(negativeCatalog);

app.registerExtension({
    name:"YP.Utils.MasterpieceMaster",
    beforeRegisterNodeDef(type,data){
        const setupMasterpiece=data.name==="YP_MasterpieceMaster"?setupQuality:
            data.name==="YP_NegativeMaster"?setupNegative:null;
        if(!setupMasterpiece) return;
        for(const hook of ["onNodeCreated","onConfigure","onRemoved"]) {
            const original=type.prototype[hook];
            type.prototype[hook]=function(...args){
                const result=original?.apply(this,args);
                if(hook==="onRemoved") this._ypMasterpiece?.dispose();
                else setupMasterpiece(this);
                return result;
            };
        }
    }
});
