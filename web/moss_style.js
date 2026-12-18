import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const empty = () => ({version:1, items:[], locks:[], extra:"", name:"", preset:""});
const category = x => x.id.split(".")[0];
const snapshot = ({id,tags,caption}) => ({id,tags,caption});
const pick = list => list[Math.floor(Math.random()*list.length)];
const matches = (x,q) => [x.name_ru,x.name_en,x.name,x.description_ru,...(x.aliases||[])]
    .join(" ").toLowerCase().replaceAll("ё","е").replaceAll("-"," ").includes(q);
const label = c => c.name || (c.items.length || c.extra ? "Свой стиль" : "Без стиля");

function randomize(c, catalog, family, variation) {
    const {components, presets} = catalog;
    const locked = x => c.locks.includes(category(x));
    const fixed = c.items.filter(locked);
    const base = components[c.items.find(x=>category(x)==="base")?.id];
    const compatible = (a,b) => !components[a.id]?.conflicts.includes(b.id)
        && !components[b.id]?.conflicts.includes(a.id);
    const candidates = [];
    if (variation) {
        for (const old of c.items.filter(x=>!locked(x))) {
            for (const x of Object.values(components)) {
                if (category(x)!==category(old) || c.items.some(y=>y.id===x.id)) continue;
                if (family && !x.families.includes(family)) continue;
                if (base && category(x)!=="base" && !x.families.some(f=>base.families.includes(f))) continue;
                if (!family && !x.families.some(f=>components[old.id]?.families.includes(f))) continue;
                if (c.items.every(y=>y===old || compatible(x,y)))
                    candidates.push({...c,items:c.items.map(y=>y===old?snapshot(x):y),preset:"",name:""});
            }
        }
    } else {
        for (const p of Object.values(presets)) {
            if (family && family!==p.family) continue;
            const next = p.items.map(id=>components[id]).filter(x=>!locked(x));
            if (!next.length || !next.every(x=>fixed.every(y=>compatible(x,y)))) continue;
            if (fixed.some(y=>category(y)==="base" && !components[y.id]?.families.includes(p.family))) continue;
            const items = [...fixed,...next.map(snapshot)];
            if (items.map(x=>x.id).sort().join()===c.items.map(x=>x.id).sort().join()) continue;
            candidates.push({...c,items,preset:p.id,name:p.name_ru+(c.locks.length?" · изменено":"")});
        }
    }
    if (!candidates.length) throw Error("Нет другой совместимой комбинации. Проверьте фиксации и направление.");
    return pick(candidates);
}

async function request(path,data) {
    const response = await api.fetchApi("/yp-utils/moss-style/"+path,data ? {
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)
    } : {});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "Ошибка сервера");
    return result;
}
function el(tag,text,parent) {
    const x = document.createElement(tag);
    if (text) x.textContent=text;
    parent?.append(x);
    return x;
}
function row(parent) {
    const x=el("div","",parent);
    x.className="bar";
    return x;
}
function button(parent,text,fn,active=false) {
    const b=el("button",text,parent);
    b.type="button";
    b.classList.toggle("chosen",active);
    b.onclick=async e=>{
        e.preventDefault();
        e.stopPropagation();
        try { await fn(); } catch(err) { alert(err.message); }
    };
    return b;
}
function movable(dialog, handle, key="yp.moss.window") {
    let drag;
    const place=(left,top)=>{
        const x=Math.max(0,Math.min(left,innerWidth-dialog.offsetWidth));
        const y=Math.max(0,Math.min(top,innerHeight-dialog.offsetHeight));
        Object.assign(dialog.style,{left:x+"px",top:y+"px"});
    };
    const center=()=>place((innerWidth-dialog.offsetWidth)/2,(innerHeight-dialog.offsetHeight)/2);
    const fit=()=>place(dialog.offsetLeft,dialog.offsetTop);
    handle.title="Перетащите за заголовок. Двойной щелчок вернёт окно в центр.";
    handle.classList.add("handle");
    handle.ondblclick=e=>{if(!e.target.closest("button")) center();};
    handle.onpointerdown=e=>{
        if(e.button!==0 || e.target.closest("button")) return;
        const box=dialog.getBoundingClientRect();
        drag={id:e.pointerId,x:e.clientX-box.left,y:e.clientY-box.top};
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
    };
    handle.onpointermove=e=>{
        if(drag?.id===e.pointerId) place(e.clientX-drag.x,e.clientY-drag.y);
    };
    handle.onlostpointercapture=()=>{drag=null;};
    function save() {
        if(!dialog.open) return;
        const {left,top,width,height}=dialog.getBoundingClientRect();
        try { localStorage.setItem(key,JSON.stringify({left,top,width,height})); } catch {}
    }
    let saved;
    try { saved=JSON.parse(localStorage.getItem(key)); } catch {}
    if(saved && [saved.left,saved.top,saved.width,saved.height].every(Number.isFinite)
        && saved.width>0 && saved.height>0) {
        dialog.style.width=saved.width+"px";
        dialog.style.height=saved.height+"px";
        place(saved.left,saved.top);
    } else center();
    const observer=new ResizeObserver(()=>{
        if(dialog.open) { fit(); save(); }
    });
    observer.observe(dialog);
    handle.addEventListener("lostpointercapture",save);
    handle.addEventListener("dblclick",save);
    window.addEventListener("resize",fit);
    dialog.addEventListener("close",()=>{
        observer.disconnect();
        window.removeEventListener("resize",fit);
    },{once:true});
}

// Keep the original choose_style port so existing links still promote the row.
const mossActions=new Map();
let actionSerial=0;
const mossPreviews=new Map();
function renderPreviews() {
    for(const anchor of document.querySelectorAll("[data-yp-moss-preview]")) {
        const key=anchor.dataset.ypMossPreview;
        const state=mossPreviews.get(key);
        if(!state) continue;
        let panel=anchor.nextElementSibling;
        if(panel?.dataset.mossPreview!==key) {
            if(panel?.hasAttribute("data-moss-preview")) panel.remove();
            panel=el("div");
            panel.className="yp-moss preview";
            panel.dataset.mossPreview=key;
            const details=el("details","",panel);
            const summary=el("summary","",details);
            const field=el("textarea","",details);
            field.rows=4;
            field.maxLength=state.limit;
            field.placeholder=state.placeholder;
            field.spellcheck=false;
            field.autocomplete="off";
            field.setAttribute("aria-label","Временный текст промпта");
            field.style.cssText="display:block;width:100%;min-height:54px;resize:vertical;user-select:text;box-sizing:border-box;cursor:text";
            for(const type of ["pointerdown","mousedown","click","dblclick","wheel","keydown","keyup","paste","copy","cut"])
                field.addEventListener(type,e=>e.stopPropagation());
            field.onkeydown=e=>{
                if(e.key==="Escape" && state.temp!==undefined) {
                    e.preventDefault();
                    state.reset();
                } else state.onKey?.(e,field);
            };
            field.oninput=e=>{
                e.stopPropagation();
                state.edit(field.value);
            };
            el("small","",details).className="warnings";
            summary.onclick=e=>{
                e.preventDefault();
                e.stopPropagation();
                state.expanded=!state.expanded;
                renderPreviews();
            };
            anchor.after(panel);
        }
        const details=panel.firstElementChild;
        const title=(state.heading.textContent||"Без стиля")+(state.disabled?" · отключён":state.temp===undefined?"":" · временно");
        if(details.firstElementChild.textContent!==title) details.firstElementChild.textContent=title;
        details.firstElementChild.title="Предпросмотр · "+title;
        const [,field,notice]=details.children;
        const text=state.temp??state.short.textContent;
        if(field.value!==text) field.value=text;
        field.readOnly=state.locked;
        field.placeholder=state.disabled?"Включите enabled для генерации со стилем":state.placeholder;
        if(notice.textContent!==state.notice) notice.textContent=state.notice;
        if(details.open!==state.expanded) details.open=state.expanded;
    }
    for(const panel of document.querySelectorAll("[data-moss-preview]")) {
        if(panel.previousElementSibling?.dataset.ypMossPreview!==panel.dataset.mossPreview) panel.remove();
    }
}
function renderToolbars() {
    for(const anchor of document.querySelectorAll("[data-yp-moss-action]")) {
        const key=anchor.dataset.ypMossAction;
        const actions=mossActions.get(key);
        if(!actions || anchor.nextElementSibling?.dataset.mossRow===key) continue;
        if(anchor.nextElementSibling?.hasAttribute("data-moss-row")) anchor.nextElementSibling.remove();
        const bar=el("div");
        bar.dataset.mossRow=key;
        bar.className="yp-moss toolbar";
        bar.setAttribute("role","group");
        bar.setAttribute("aria-label","Управление стилем");
        for(const [label,short,fn] of actions) {
            const b=button(bar,"",fn);
            b.title=label;
            b.setAttribute("aria-label",label);
            el("span",label,b);
            el("span",short,b);
        }
        anchor.after(bar);
    }
    for(const bar of document.querySelectorAll("[data-moss-row]")) {
        if(bar.previousElementSibling?.dataset.ypMossAction!==bar.dataset.mossRow) bar.remove();
    }
}

function actionRow(node,actions,name="choose_style",label="Управление стилем") {
    const key=String(++actionSerial);
    mossActions.set(key,actions);
    const action=async(value,canvas,owner,pos)=>{
        const x=pos && owner ? (pos[0]-owner.pos[0])/owner.size[0] : 0;
        const index=Math.max(0,Math.min(actions.length-1,Math.floor(x*actions.length)));
        try { await actions[index][2](); } catch(err) { alert(err.message); }
    };
    const widget=node.addWidget("button",name,false,action,{serialize:false,"data-yp-moss-action":key});
    widget.label=label;
    function drawRow(ctx,{width,showText=true}) {
        ctx.save();
        const step=width/actions.length;
        ctx.textAlign="center";
        ctx.textBaseline="middle";
        actions.forEach(([full,short],i)=>{
            ctx.fillStyle=this.background_color??"#333";
            ctx.fillRect(i*step+3,this.y,step-6,this.height);
            ctx.fillStyle=this.text_color??"#ddd";
            if(showText) ctx.fillText(ctx.measureText(full).width<step-10?full:short,
                (i+.5)*step,this.y+this.height/2,step-8);
        });
        ctx.restore();
    }
    widget.drawWidget=drawRow;
    function ensureInput() {
        const input=node.inputs.find(i=>i.name===name)??node.addInput(name,"BOOLEAN",{widget:{name}});
        input.widget??={name};
        input.alwaysVisible=false;
        return input;
    }
    ensureInput();
    return {key,ensureInput,dispose(){mossActions.delete(key);},bind(host){
        const input=ensureInput();
        if(input.link==null) return;
        const graph=node.graph;
        const link=graph.getLink(input.link);
        if(!link || link.origin_id!==graph.inputNode?.id) return;
        const outer=boundaryInput(graph,link,host);
        if(!outer || outer.link!=null) return;
        const projected=outer._widget??host.getWidgetFromSlot(outer);
        if(!projected || projected.type!=="button") return;
        if(outer.name===name && (!projected.label || projected.label===name))
            projected.label=label;
        projected.callback=action;
        projected.drawWidget=drawRow;
        projected.options??={};
        if(projected.options["data-yp-moss-action"]!==key)
            projected.options["data-yp-moss-action"]=key;
    }};
}

function boundaryInput(graph,link,host) {
    const boundary=graph.inputs[link.origin_slot];
    return host.inputs.find(i=>i._subgraphSlot===boundary ||
        (boundary?.id!=null && i._subgraphSlot?.id===boundary.id))??host.inputs[link.origin_slot];
}

function fieldValue(node,name,host) {
    const slot=node.inputs?.find(i=>i.name===name);
    if(slot?.link==null) return node.widgets.find(w=>w.name===name)?.value;
    const graph=node.graph;
    const link=graph?.getLink?.(slot.link);
    if(!host || host.subgraph!==graph || !link || link.origin_id!==graph.inputNode?.id) return;
    const input=boundaryInput(graph,link,host);
    if(input && input.link==null) return (input._widget??host.getWidgetFromSlot(input))?.value;
}

export function previewRow(node,name,onKey) {
    const heading=el("strong"), short=el("div");
    const previewKey=String(++actionSerial);
    const previewWidget=node.addWidget("button",name,false,togglePreview,{
        serialize:false,"data-yp-moss-preview":previewKey
    });
    const quality=name==="quality_preview"||name==="negative_preview";
    const display={heading,short,onKey,expanded:false,notice:"",locked:true,
        limit:quality?100000:16000,placeholder:quality?"Без тегов":"Без стиля",
        edit(value){
            if(display.locked) return;
            display.temp=value===short.textContent?undefined:value;
            renderPreviews();
        },
        reset(){display.temp=undefined;renderPreviews();}
    };
    mossPreviews.set(previewKey,display);
    function ensurePreviewInput() {

        const input=node.inputs.find(i=>i.name===name)??node.addInput(name,"STRING",{widget:{name}});
        input.widget??={name};
        input.alwaysVisible=false;
    }
    function togglePreview() {
        display.expanded=!display.expanded;
        renderPreviews();
    }
    function bindPreview(owner) {
        const input=node.inputs.find(i=>i.name===name);
        const graph=node.graph;
        const link=input?.link!=null && graph?.getLink(input.link);
        if(!link || link.origin_id!==graph.inputNode?.id) return;
        const slot=boundaryInput(graph,link,owner);
        const widget=slot && (slot._widget??owner.getWidgetFromSlot(slot));
        if(!widget || widget.type!=="button") return;
        widget.callback=togglePreview;
        widget.options??={};
        if(widget.options["data-yp-moss-preview"]!==previewKey)
            widget.options["data-yp-moss-preview"]=previewKey;
    }
    return {heading,short,previewWidget,ensurePreviewInput,bindPreview,
        temporary(){return display.temp;},
        reset:display.reset,
        update(title,text,notice="",locked=false,disabled=false) {
            display.disabled=disabled;
            display.notice=notice;
            display.locked=locked;
            if(quality && (short.textContent!==text||locked)) display.temp=undefined;
            heading.textContent=title;
            short.textContent=text;
            previewWidget.label="▸ "+title;
            renderPreviews();
        },
        dispose(){mossPreviews.delete(previewKey);}
    };
}

const personalMenus=new Set();
let personalEntries=[], pendingLibrary;
async function styleLibrary(payload={}) {
    if(!payload.action && pendingLibrary) return pendingLibrary;
    const task=request("library",payload);
    pendingLibrary=task;
    try {
        const data=await task;
        if(pendingLibrary===task) {
            personalEntries=data.entries;
            for(const refresh of personalMenus) refresh();
        }
        return data;
    } finally { if(pendingLibrary===task) pendingLibrary=null; }
}

function personalMenu(node,config,select) {
    const name="my_style";
    const widget=node.addWidget("combo",name,"",choose,{values:[],serialize:false});
    widget.label="Мои стили";
    let projected, connectedSlot, current, writing=false;
    function ensure() {
        const input=node.inputs.find(i=>i.name===name)??node.addInput(name,"COMBO",{widget:{name}});
        input.widget??={name};
        input.alwaysVisible=false;
        return input;
    }
    function refresh() {
        let c;
        try { c=JSON.parse(config.value); } catch { c=empty(); }
        const entry=personalEntries.find(p=>p.id===c?.preset);
        const names=personalEntries.map(p=>p.name);
        current=entry && !c.name?.endsWith(" · изменено") ? entry.name : "— "+label(c||empty());
        if(!entry || current!==entry.name) {
            while(names.includes(current)) current="— "+current;
            names.unshift(current);
        }
        writing=true;
        try {
            for(const w of [widget,projected]) {
                if(!w) continue;
                w.options??={};
                const old=w.options.values;
                if(!Array.isArray(old)||old.length!==names.length||names.some((v,i)=>v!==old[i]))
                    w.options.values=names.slice();
                if(w.value!==current) w.value=current;
            }
        } finally {writing=false;}
    }
    function choose(value) {
        if(writing) return;
        const entry=personalEntries.find(p=>p.name===value);
        try {
            if(entry) select(JSON.stringify({...entry.config,name:entry.name,preset:entry.id}));
        } catch(e) { alert(e.message); }
        finally { refresh(); }
    }
    function sync(host) {
        const input=ensure(), graph=node.graph;
        const link=input.link==null?null:graph.getLink(input.link);
        const slot=link && link.origin_id===graph.inputNode?.id && boundaryInput(graph,link,host);
        const outer=slot && slot.link==null ? host.widgets?.find(w=>w.name===slot.name)
            ??slot._widget??host.getWidgetFromSlot(slot) : undefined;
        if(!outer) { projected=connectedSlot=undefined; return; }
        // Vue can replace the proxy on every read. Only initialise a new link once.
        const first=connectedSlot!==input.link;
        connectedSlot=input.link;
        projected=outer;
        if(!outer.label||outer.label===name) outer.label=widget.label;
        if(first) refresh();
        else if(outer.value!==current) choose(outer.value);
        else if(widget.value!==current) choose(widget.value);
    }
    ensure();
    personalMenus.add(refresh);
    refresh();
    styleLibrary().catch(e=>console.warn("[MOSS]",e));
    return {sync,refresh,ensure,dispose(){personalMenus.delete(refresh);}};
}

// Only the picker simulates an enabled style. The graph still uses its own switch.
function previewPayload(config,[enabled,format,base],inPicker) {
    return {config,enabled:inPicker || enabled,format,base_prompt:base??""};
}

function install(node) {
    const w=Object.fromEntries(node.widgets.map(x=>[x.name,x]));
    const config=w.style_config;
    if (!config || node._moss) return;
    config.type="converted-widget";
    config.computeSize=()=>[0,-4];

    if(config.inputEl) config.inputEl.style.display="none";
    w.enabled.label="Включено";
    w.format.label="Формат";
    w.base_prompt.label="Сюжет";
    if(w.base_prompt.inputEl) w.base_prompt.inputEl.placeholder="Сюжет";
    const menu=personalMenu(node,config,raw=>{
        if(dialog) throw Error("Сначала закройте окно выбора стиля.");
        applyStyle(raw);
        preview();
    });
    const previewPanel=previewRow(node,"moss_controls");
    const {heading,ensurePreviewInput,bindPreview}=previewPanel;
    // ComfyUI reads widget.value for workflows and serializeValue for execution.
    config.serializeValue=()=>{
        const text=previewPanel.temporary();
        return text===undefined||linked("style_config")?config.value:JSON.stringify({...empty(),extra:text});
    };
    let catalog,dialog,refresh,render,timer,serial=0,dead=false,last,previous,host,observed;
    let draft,appliedResult;
    const fields=()=>["enabled","format","base_prompt"].map(name=>fieldValue(node,name,host));
    function sync(owner) {
        host=owner;
        menu.sync(owner);
        toolbar.bind(owner);
        bindPreview(owner);
        const values=fields();
        if(!observed || values.some((v,i)=>v!==observed[i])) preview();
    }
    const linked=name=>node.inputs?.some(i=>i.name===name && i.link!=null);
    const read=()=>{
        const c=JSON.parse(draft??config.value);
        if(c?.version!==1 || !Array.isArray(c.items)) throw Error("Неизвестная версия или повреждённый стиль");
        return c;
    };
    let family="";
    const prefs="yp.moss.";
    const get=key=>localStorage.getItem(prefs+key)||"";
    const set=(key,v)=>localStorage.setItem(prefs+key,v);
    family=get("family");
    function show(result,pending=false) {
        last=result;
        if(draft===undefined) {
            appliedResult=result;
            previewPanel.update(heading.textContent,result.style,result.warnings.join("\n"),
                pending||linked("style_config")||observed?.[0]===false,observed?.[0]===false);
        }
        refresh?.();
    }
    function preview() {
        if(dead) return;
        clearTimeout(timer);
        const token=++serial;
        try {
            const c=read();
            if(draft===undefined) heading.textContent=label(c);
            const nextFields=fields();
            if(observed && (observed[1]!==nextFields[1]||observed[0]!==nextFields[0])) previewPanel.reset();
            observed=nextFields;
            const [enabled,format,base]=observed;
            if(linked("style_config") || enabled==null || format==null) {
                show({style:"",full:null,warnings:["Параметры поступят при исполнении"]},true);
                return;
            }
            const dynamic=base==null;
            const data=previewPayload(c,observed,draft!==undefined);
            show({style:"",full:null,warnings:["Обновление…"]},true);
            timer=setTimeout(async()=>{
                try {
                    const r=await request("preview",data);
                    if (dynamic) r.full=null;
                    if(!dead && serial===token) show(r);
                } catch(e) {
                    if(!dead && serial===token) show({style:"",full:null,warnings:[e.message]},true);
                }
            },140);
        } catch(e) {
            heading.textContent=e.message;
            show({style:"",full:null,warnings:[e.message]},true);
        }
    }
    function applyStyle(raw) {
        if(linked("style_config")) throw Error("Отключите внешний style_config для редактирования");
        previewPanel.reset();
        if(raw===config.value) return;
        node.graph?.beforeChange?.(node);
        config.value=raw;
        menu.refresh();
        node.graph?.afterChange?.(node);
        node.setDirtyCanvas(true,true);
    }
    function commit(c,remember=true,redraw=true) {
        const order=Object.keys(catalog?.categories||{});
        if(order.length) c.items.sort((a,b)=>order.indexOf(category(a))-order.indexOf(category(b)));
        if(draft!==undefined) {
            if(remember) previous=draft;
            draft=JSON.stringify(c);
        } else applyStyle(JSON.stringify(c));
        preview();
        if(redraw) render?.();
    }
    async function load() {
        catalog ??= await request("catalog");
        if(!catalog.families[family]) family="";
    }
    async function random(variation=false) {
        await load();
        if(!dead) commit(randomize(read(),catalog,family,variation));
    }
    async function copy(key,result=last) {
        if(!result?.[key]) throw Error("Текст пока недоступен");
        await navigator.clipboard.writeText(result[key]);
    }
    async function open() {
        await load();
        if(dead || dialog) return;
        const {categories,components,presets,families,errors}=catalog;
        let library={entries:[]},problem="";
        try { library=await styleLibrary(); } catch(e) {problem=e.message;}
        if(dead || dialog) return;
        read();
        draft=config.value;
        dialog=el("dialog","",document.body);
        dialog.className="yp-moss";
        dialog.onclose=()=>{
            dialog.remove();
            dialog=refresh=render=null;
            draft=previous=undefined;
            preview();
        };
        dialog.onkeydown=e=>{
            e.stopPropagation();
            if(e.key==="Escape") dialog.close();
        };
        const top=row(dialog);
        el("strong","MOSS Style Builder",top).style.flex=1;
        button(top,"Отменить замену",()=>{
            if(previous) commit(JSON.parse(previous));
        });
        button(top,"Без стиля",()=>commit({...empty(),locks:read().locks}));
        button(top,"Отмена",()=>dialog.close());
        button(top,"Применить",()=>{applyStyle(draft);dialog.close();},true);
        button(top,"×",()=>dialog.close()).title="Закрыть без применения";
        const filters=row(dialog);
        const select=el("select","",filters);
        for(const [id,title] of Object.entries({"":"Все направления",...families}))
            el("option",title,select).value=id;
        select.value=family;
        select.onchange=()=>{family=select.value;set("family",family);render();};
        const search=el("input","",filters);
        search.placeholder="Поиск по названию, эффекту или термину";
        search.style.flex=1;
        search.oninput=()=>render();
        button(filters,"Случайный стиль",()=>random());
        button(filters,"Вариация",()=>random(true));
        const layout=el("div","",dialog);
        layout.className="columns";
        const left=el("section","",layout), tabs=row(left),list=el("div","",left);
        list.className="choices";
        const right=el("section","",layout);
        const current=el("strong","",right);
        const tools=row(right);
        button(tools,"Сохранить как…",()=>{
            const name=prompt("Название нового пресета");
            if(name) return change("create",{name,config:read()});
        });
        button(tools,"Обновить из каталога",()=>{
            const c=read();
            c.items=c.items.map(i=>components[i.id]?snapshot(components[i.id]):i);
            commit(c);
        });
        el("label","Дополнения на английском",right);
        const extra=el("textarea","",right);
        extra.maxLength=16000;
        extra.rows=2;
        const outputs={},outputLabels={};
        for(const [key,title] of [["style","Стиль"],["full","Итоговый промпт"]]) {
            const bar=row(right);
            outputLabels[key]=el("b",title,bar);
            outputLabels[key].style.flex=1;
            button(bar,"Копировать",()=>copy(key));
            outputs[key]=el("textarea","",right);
            outputs[key].readOnly=true;
            outputs[key].style.flex=1;
            outputs[key].rows=4;
        }
        const warning=el("div","",right);
        warning.className="warnings";
        refresh=()=>{
            const disabled=observed?.[0]===false;
            current.textContent=label(read());
            outputLabels.style.textContent=disabled?"Стиль · предпросмотр":"Стиль";
            outputLabels.full.textContent=disabled?"Итоговый промпт при включении":"Итоговый промпт";
            outputs.style.value=last?.style||"";
            outputs.full.value=last?.full??"Доступно после исполнения";
            warning.textContent=[disabled?"Стиль отключён. Включите enabled на ноде или субграфе, чтобы использовать его при генерации.":"",problem,...errors,...(last?.warnings||[])].filter(Boolean).join("\n");
        };
        let tab=get("tab")||"Готовые стили",all=get("all")==="1";
        const favorites=new Set(get("favorites").split(",").filter(Boolean));
        const expanded=new Set();
        async function change(action,data) {
            library=await styleLibrary({action,...data,revision:library.revision});
            render?.();
        }
        function edit(c) {
            if(c.name && !c.name.endsWith(" · изменено")) c.name=c.name.slice(0,115)+" · изменено";
            commit(c);
        }
        render=()=>{
            const c=read();
            extra.value=c.extra;
            // Button handlers below share this draft, including edits made
            // without rebuilding the list while the user is typing.
            extra.oninput=()=>{
                c.extra=extra.value;
                commit(c,false,false);
            };
            refresh();
            const q=search.value.trim().toLowerCase().replaceAll("ё","е").replaceAll("-"," ");
            tabs.replaceChildren();
            list.replaceChildren();
            for(const title of ["Готовые стили","Конструктор","Мои","★ Избранное"])
                button(tabs,title,()=>{tab=title;set("tab",tab);render();},title===tab);
            if(tab==="Конструктор") {
                button(list,"Все варианты",()=>{all=!all;set("all",all?"1":"0");render();},all);
                for(const [key,title] of Object.entries(categories)) {
                    const selected=c.items.filter(i=>category(i)===key);
                    const recommended=x=>!family||x.families?.includes(family);
                    const options=Object.values(components).filter(x=>x.category===key);
                    for(const i of selected) if(!components[i.id]) options.push({...i,name_ru:i.id,description_ru:i.caption});
                    const visible=options.filter(x=>(all||q||recommended(x)||selected.some(i=>i.id===x.id))
                        &&matches(x,q)).sort((a,b)=>Number(recommended(b))-Number(recommended(a)));
                    if(!visible.length && q) continue;
                    const bar=row(list);
                    const locked=c.locks.includes(key),opened=expanded.has(key)||!!q;
                    const titleButton=button(bar,(opened?"▾ ":"▸ ")+title+
                        (selected.length?" · "+selected.map(i=>components[i.id]?.name_ru||i.id).join(", "):""),
                        ()=>{expanded.has(key)?expanded.delete(key):expanded.add(key);render();},!!selected.length);
                    titleButton.style.flex=1;
                    button(bar,locked?"Закреплено":"Закрепить",()=>{
                        c.locks=locked?c.locks.filter(k=>k!==key):[...c.locks,key];commit(c);
                    },locked);
                    button(bar,"Очистить",()=>{c.items=c.items.filter(x=>category(x)!==key);edit(c);});
                    if(opened) for(const x of visible) {
                        const on=selected.some(i=>i.id===x.id);
                        const b=button(list,(on?"✓ ":"")+x.name_ru,()=>{
                            c.items=c.items.filter(i=>key==="base"?category(i)!==key:i.id!==x.id);
                            if(!on) c.items.push(snapshot(x));
                            edit(c);
                        },on);
                        b.classList.add("option");
                        el("small",x.description_ru+(x.name_en?" · "+x.name_en:""),b);
                    }
                }
                return;
            }
            if(tab==="Мои") button(list,"Импорт JSON…",()=>{
                const file=el("input");
                file.type="file";file.accept=".json";
                file.onchange=async()=>{
                    try {
                        const f=file.files[0];
                        if(f.size>512*1024) throw Error("Файл больше 512 КБ");
                        const data=JSON.parse(await f.text());
                        if(data.version!==1 || Object.keys(data).sort().join()!=="config,name,version")
                            throw Error("Неверный формат экспорта");
                        const name=prompt("Название копии",data.name);
                        if(name) await change("create",{name,config:data.config});
                    } catch(e) {alert(e.message);}
                };
                file.click();
            });
            let count=0;
            for(const p of [...Object.values(presets),...library.entries]) {
                const user=!!p.config, fav=favorites.has(p.id);
                if(tab==="★ Избранное"?!fav:(tab==="Мои")!==user) continue;
                if(!user && family && family!==p.family && tab!=="★ Избранное") continue;
                const items=user?p.config.items:p.items.map(id=>snapshot(components[id]));
                if(!matches(p,q)&&!items.some(i=>matches(components[i.id]||i,q))) continue;
                count++;
                const bar=row(list);
                button(bar,fav?"★":"☆",()=>{
                    fav?favorites.delete(p.id):favorites.add(p.id);
                    set("favorites",[...favorites].join());render();
                },fav);
                const name=p.name_ru||p.name;
                const b=button(bar,name,()=>{
                    let extra=c.extra;
                    if(user && p.config.extra && extra!==p.config.extra &&
                        (!extra || confirm("Заменить дополнения текстом из сохранённого пресета?")))
                        extra=p.config.extra;
                    commit({...c,items:[...items],name,preset:p.id,extra,locks:user?p.config.locks:c.locks});
                },c.preset===p.id);
                b.classList.add("option");
                el("small",p.description_ru||items.map(i=>components[i.id]?.name_ru||i.id).join(", "),b);
                if(user) {
                    const actions=row(list);
                    button(actions,"Перезаписать",()=>confirm("Заменить «"+name+"» текущим стилем?")&&
                        change("update",{id:p.id,config:read()}));
                    button(actions,"Переименовать",()=>{
                        const name=prompt("Новое имя",p.name);
                        if(name) return change("rename",{id:p.id,name});
                    });
                    button(actions,"Экспорт",()=>{
                        const a=el("a");
                        a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,name,config:p.config},null,2)],{type:"application/json"}));
                        a.download="moss-style.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
                    });
                    button(actions,"Удалить",()=>confirm("Удалить «"+name+"»?")&&change("delete",{id:p.id}));
                }
            }
            if(!count) el("p","Нет подходящих пресетов",list);
        };
        preview();
        render();
        dialog.show();
        movable(dialog,top);
        search.focus();
    }
    const toolbar=actionRow(node,[
        ["Выбрать стиль","Стиль",open],
        ["Случайный стиль","Случайно",()=>random()],
        ["Копировать","Копия",()=>copy("style",{style:previewPanel.temporary()??appliedResult?.style})],
        ["Сброс","Сброс",()=>{
            if(confirm("Сбросить стиль, дополнения и фиксации? Сюжет сохранится.")) commit(empty());
        }],
    ]);
    ensurePreviewInput();
    const editor=w.base_prompt.inputEl;
    editor?.addEventListener("input",preview);
    for(const widget of [w.enabled,w.format,w.base_prompt]){
        const original=widget.callback;
        widget.callback=function(...args){
            const result=original?.apply(this,args);
            preview();
            return result;
        };
    }
    node._moss={preview,sync,configure(){
        previewPanel.reset();
        for(const name of ["reset_style","copy_style","random_style"]) {
            const index=node.inputs.findIndex(i=>i.name===name && i.link==null);
            if(index>=0) node.removeInput(index);
        }
        menu.ensure();
        menu.refresh();
        toolbar.ensureInput();
        ensurePreviewInput();
        preview();
    },dispose(){
        menu.dispose();
        toolbar.dispose();
        dead=true;clearTimeout(timer);editor?.removeEventListener("input",preview);dialog?.close();previewPanel.dispose();
    },executed(msg){
        if(dialog || previewPanel.temporary()!==undefined) return;
        if(!linked("base_prompt") && !["style_config","enabled","format"].some(linked)) return;
        if(!linked("style_config") && msg.snapshot?.[0]!==config.value) return;
        if(!linked("format") && msg.mode?.[0]!==w.format.value) return;
        if(!linked("enabled") && msg.active?.[0]!==w.enabled.value) return;
        ++serial;clearTimeout(timer);
        show({style:msg.style[0],full:msg.full[0],warnings:msg.warnings||[]});
    }};
    node.setSize([Math.max(420,node.size[0]),Math.max(338,node.size[1])]);
    preview();
}

export {actionRow, movable, el, row, button};

app.registerExtension({
    name:"YP.MOSSStyleBuilder",
    setup(){
        // Handle clicks before Vue's widget wrapper delegates them to the host.
        document.addEventListener("click",event=>{
            const target=event.target?.closest?.("[data-moss-row] button");
            if(!target) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            target.onclick?.(event);
        },true);
        // Vue may change promoted fields without firing the inner callback.
        setInterval(()=>{
            renderToolbars();
            renderPreviews();
            const graph=app.canvas?.graph??app.graph;
            for(const host of graph?.nodes??[]) {
                for(const node of host.subgraph?.nodes??[]) node._moss?.sync(host);
            }
        },300);
        el("style",'.yp-moss{box-sizing:border-box;font:13px/1.4 system-ui;color:var(--fg-color,#ddd);padding:5px;overflow:auto}'+
        '[data-yp-moss-preview]:has(+ [data-moss-preview]){display:none!important}.yp-moss.preview{width:100%;padding:2px;min-width:0}.yp-moss.preview summary{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.yp-moss.preview .short{padding:5px;user-select:text;background:var(--comfy-input-bg,#303030);border-radius:5px}'+
        '[data-yp-moss-action]:has(+ [data-moss-row]){display:none!important}'+
        '.yp-moss.toolbar{display:flex;flex-flow:row nowrap;gap:3px;container-type:inline-size;width:100%;padding:0;min-width:0;overflow:hidden}'+
        '.yp-moss.toolbar button{flex:1 1 auto;padding:3px 2px;white-space:nowrap;font-size:12px;line-height:16px;overflow:hidden}'+
        '.yp-moss.toolbar button span:last-child{display:none}@container(max-width:390px){.yp-moss.toolbar button span:first-child{display:none}.yp-moss.toolbar button span:last-child{display:inline}}'+
        'dialog.yp-moss{width:min(1120px,94vw);height:min(760px,92vh);padding:18px;border:1px solid var(--border-color,#555);border-radius:12px;background:var(--comfy-menu-bg,#252629)}'+
        'dialog.yp-moss{position:fixed;resize:both;min-width:min(480px,95vw);min-height:min(350px,95vh);max-width:98vw;max-height:98vh;container-type:inline-size;inset:auto;margin:0;z-index:10000;box-shadow:0 12px 50px #0007}'+
        '.yp-moss .handle{cursor:move;touch-action:none;user-select:none}.yp-moss .handle strong:before{content:"⠿  ";opacity:.65}'+
        'dialog.yp-moss[open],.yp-moss section{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}'+
        '.yp-moss .bar{display:flex;gap:5px;align-items:center;flex-wrap:wrap;margin:3px 0}.yp-moss .columns{display:grid;grid-template-columns:1.15fr 1fr;gap:20px;flex:1;min-height:0}'+
        '.yp-moss :is(button,input,select,textarea){background:var(--comfy-input-bg,#36383c);color:inherit;font:inherit;border:1px solid var(--border-color,#505258);border-radius:6px;padding:6px;min-width:0}'+
        '.yp-moss button,.yp-moss summary{cursor:pointer}.yp-moss button:hover,.yp-moss .chosen{border-color:#64b7ad;background:color-mix(in srgb,#419e92 24%,var(--comfy-input-bg,#343638))}'+
        '.yp-moss .choices,.yp-moss .short,.yp-moss .warnings{overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}.yp-moss .warnings{color:var(--error-text,#e6b570);max-height:90px}.yp-moss .short{max-height:78px}'+
        '.yp-moss .option{flex:1;text-align:left;padding:8px 10px}.yp-moss .choices>.option{width:96%;margin:2px 2%}.yp-moss small{display:block;opacity:.78;font-size:12px}.yp-moss strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'+
        '.yp-moss textarea{resize:vertical}.yp-moss section+section{overflow:auto}@container(max-width:750px){.yp-moss .columns{grid-template-columns:1fr;overflow:auto}.yp-moss section{min-height:420px}}',document.head);
    },
    beforeRegisterNodeDef(type,data){
        if(data.name!=="YP_MOSSStyleBuilder") return;
        for(const hook of ["onNodeCreated","onConfigure","onConnectionsChange","onRemoved","onExecuted"]){
            const previous=type.prototype[hook];
            type.prototype[hook]=function(...args){
                const result=previous?.apply(this,args);
                if(hook==="onNodeCreated") install(this);
                else if(hook==="onConfigure") this._moss?.configure();
                else if(hook==="onRemoved") this._moss?.dispose();
                else if(hook==="onExecuted") this._moss?.executed(args[0]);
                else queueMicrotask(()=>this._moss?.preview());
                return result;
            };
        }
    }
});
