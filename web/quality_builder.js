import {previewRow, actionRow, movable, el, row, button} from "./moss_style.js";

import { groups, qualityPresets } from "./quality_catalog.js";
export { qualityPresets };

// Preserve custom phrases and weighted groups when toggling individual tags.
function parts(text) {
    const list=[];
    let depth=0, start=0, quote=false;
    for(let i=0;i<text.length;i++) {
        const c=text[i];
        if(c==="\\") { i++; continue; }
        if(c==='"') quote=!quote;
        if(quote) continue;
        if("([{<".includes(c)) depth++;
        if(")]}>".includes(c)) depth=Math.max(0,depth-1);
        if(c==="," && !depth) { list.push(text.slice(start,i)); start=i+1; }
    }
    list.push(text.slice(start));
    return list;
}
function toggleTags(text,tags,remove) {
    const fields=parts(text);
    const key=x=>parseTag(x).key;
    if(remove) {
        const kept=fields.filter(x=>!tags.includes(key(x)));
        return kept.length===fields.length?text:kept.join(",").trimStart();
    }
    const add=tags.filter(tag=>!fields.some(x=>key(x)===tag));
    if(!add.length) return text;
    return text+(!text.trim() || /,\s*$/.test(text)?"":", ")+add.join(", ")+", ";
}


const descriptions=Object.assign({},...groups.map(g=>g.tags));
function parseTag(part) {
    const raw=part.trim();
    const m=raw.match(/^\(([^():]+):(\d+(?:\.\d+)?)\)$/);
    const tag=m?m[1]:raw;
    return {tag,key:tag.toLowerCase(),weight:m?Number(m[2]):1};
}
// With no selection, use the whole comma-delimited phrase under the caret.
function weightEdit(text,start,end,step) {
    if(start===end) {
        let offset=0;
        for(const field of parts(text)) {
            if(start<=offset+field.length) {
                start=offset;
                end=offset+field.length;
                break;
            }
            offset+=field.length+1;
        }
    }
    const field=text.slice(start,end);
    const raw=field.trim();
    if(!raw) return null;
    start+=field.length-field.trimStart().length;
    end=start+raw.length;
    if(text[start-1]==="(") {
        const suffix=text.slice(end).match(/^:-?\d+(?:\.\d+)?\)/);
        if(suffix) return weightEdit(text,start-1,end+suffix[0].length,step);
    }
    const match=parts(raw).length===1 && raw.match(/^\(([\s\S]+):(-?\d+(?:\.\d+)?)\)$/);
    const weight=Math.round(((match?Number(match[2]):1)+step)*10000)/10000;
    if(!Number.isFinite(weight)) return null;
    const tag=match?match[1]:raw;
    const value=weight===1?tag:"("+tag+":"+weight+")";
    return {start,end,value};
}
function adjustWeight(e,editor,before,fallback) {
    if(editor.readOnly || !e.ctrlKey || e.altKey || !["ArrowUp","ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const edit=weightEdit(editor.value,editor.selectionStart,editor.selectionEnd,e.key==="ArrowUp"?0.05:-0.05);
    if(!edit) return;
    const {start,end,value}=edit;
    before();
    editor.setSelectionRange(start,end);
    // Keep the browser's undo stack where insertText is available.
    if(!document.execCommand?.("insertText",false,value)) {
        editor.setRangeText(value,start,end,"select");
        fallback();
    }
    editor.setSelectionRange(start,start+value.length);
}
function warningsFor(active) {
    const result=[];
    const has=(...keys)=>keys.some(t=>active.has(t));
    for(const [a,b] of [
        ["simple background","detailed scenery"],["simple background","ultra-detailed background"],
        ["deep focus","bokeh"],["deep focus","blurred background"],["deep focus","shallow depth of field"],
        ["high contrast","low contrast"],["sharp focus","soft focus"],["matte finish","glossy finish"],
        ["short sleek fur","long fluffy fur"],["smooth scales","rough scales"],
        ["soft lighting","hard light"],["relaxed pose","dynamic pose"],["newest","old"]
    ]) if(has(a)&&has(b)) result.push("Могут спорить друг с другом: "+descriptions[a]+" и "+descriptions[b].toLowerCase()+".");
    const keys=[...active];
    const ratings=keys.filter(k=>["safe","sensitive","questionable","nsfw","explicit","rating_safe","rating_questionable","rating_explicit"].includes(k));
    if(ratings.length>1) result.push("Указано несколько рейтингов содержания. Оставьте одну метку.");
    const scores=keys.filter(t=>/^score_/.test(t));
    if(scores.some(t=>t.endsWith("_up")) && scores.some(t=>/^score_[4-8]$/.test(t)))
        result.push("Смешаны отдельные оценки Anima и пороги Pony V6.");
    if(keys.filter(k=>k.startsWith("year ")).length>1) result.push("Выбрано несколько годов.");
    if(has("anthro","furry","kemono","source_furry")) result.push("Эти теги могут изменить тип персонажа.");
    return result;
}

const boosters=qualityPresets.filter(p=>p.section==="Усилители");
const boostTags=p=>parts(p.text).map(x=>x.trim()).filter(Boolean);
const freshMix=base=>({base,ids:[],added:[]});
function mixTags(text,mix,p,options=boosters) {
    const off=mix.ids.includes(p.id);
    const ids=off?mix.ids.filter(id=>id!==p.id):[...mix.ids,p.id];
    const needed=new Set(options.filter(x=>ids.includes(x.id)).flatMap(boostTags));
    // Only remove fields contributed by the mixer, never an existing weighted tag.
    const remove=mix.added.filter(key=>!needed.has(key));
    let value=toggleTags(text,remove,true);
    const present=new Set(parts(value).map(x=>parseTag(x).key));
    const add=off?[]:boostTags(p).filter(key=>!present.has(key));
    const added=[...mix.added.filter(key=>needed.has(key)&&present.has(key)),...add];
    value=toggleTags(value,add,false);
    if(!ids.length) {
        const original=toggleTags(mix.base,mix.added,false);
        if(text===original || value.trim().replace(/,$/,"")===mix.base.trim().replace(/,$/,"")) value=mix.base;
        return {text:value,mix:freshMix(value)};
    }
    return {text:value,mix:{base:mix.base,ids,added}};
}

export function qualityBuilder(node,api,catalog=null) {
    const presets=catalog?.presets??qualityPresets;
    const categories=catalog?.groups??groups;
    const check=catalog?.warnings??warningsFor;
    const baseTab=catalog?"Основы":"Качество";
    const addTab=catalog?"Фильтры":"Усилители";
    const addons=presets.filter(p=>p.section===addTab);
    const prefix=catalog?"yp.negative":"yp.masterpiece";
    let dialog;
    function randomEntry(text) {
        const choices=presets.filter(p=>p.section===baseTab && !p.model && p.text && p.text!==text);
        if(!choices.length) throw Error("Нет другого профиля в этом направлении.");
        return choices[Math.floor(Math.random()*choices.length)];
    }
    const favKey=prefix+".favorites";
    let favorites=new Set();
    try { favorites=new Set(JSON.parse(localStorage.getItem(favKey)||"[]")); } catch {}
    async function open() {
        if(dialog) return;
        await api.ready();
        if(dialog) return;
        const initial=api.read();
        let name=initial.name, previous=null, tab=baseTab;
        let mix=initial.mix??freshMix(initial.text);
        const snapshot=()=>({name,text:editor.value,mix});
        function boost(p) {
            const next=mixTags(editor.value,mix.ids.length?mix:freshMix(editor.value),p,addons);
            replace(name,next.text,next.mix);
        }
        dialog=el("dialog","",document.body);
        dialog.className="yp-moss yp-quality";
        dialog.onclose=()=>{dialog.remove();dialog=null;};
        dialog.onkeydown=e=>{e.stopPropagation();if(e.key==="Escape") dialog.close();};
        const header=row(dialog);
        el("strong",catalog?"Negative Master":"Masterpiece Master",header).style.flex=1;
        button(header,"Отмена",()=>dialog.close());
        button(header,"Применить",()=>{
            api.apply(name,editor.value,initial,mix);
            dialog.close();
        },true);
        button(header,"×",()=>dialog.close()).title="Закрыть без применения";
        const layout=el("div","",dialog);
        layout.className="columns";
        const left=el("section","",layout), right=el("section","",layout);
        const tabs=row(left);
        const search=el("input","",left);
        search.placeholder="Поиск по профилям, категориям и тегам";
        const list=el("div","",left);
        list.className="choices";
        const title=el("strong","",right);
        const commands=row(right);
        button(commands,"Случайный",()=>{const p=randomEntry(editor.value); replace(p.name,p.text);});
        button(commands,"Назад",()=>{if(previous) replace(previous.name,previous.text,previous.mix);});
        button(commands,"Очистить",()=>replace(name,""));
        button(commands,"Копировать",()=>navigator.clipboard.writeText(editor.value));
        const selected=row(right);
        selected.style.cssText="max-height:110px;overflow:auto";
        const editor=el("textarea","",right);
        editor.style.flex=1;
        editor.rows=5;
        editor.style.minHeight="96px";
        editor.maxLength=100000;
        editor.placeholder="Теги через запятую. Можно вводить собственные фразы и веса.";
        editor.value=initial.text;
        const notices=el("div","",right);
        notices.className="warnings";
        const save=row(right);
        const input=el("input","",save);
        input.placeholder="Название нового набора";
        input.maxLength=80;
        input.style.flex=1;
        button(save,"Сохранить как…",async()=>{
            if(!input.value.trim()) return input.focus();
            const saved=await api.create(input.value.trim(),editor.value);
            name=saved.name;
            input.value="";
            tab="Мои";
            search.value="";
            render();
        });
        el("small","«Применить» меняет текст в графе. «Сохранить как…» создаёт отдельный набор в библиотеке.",right);
        function replace(nextName,value,nextMix=freshMix(value)) {
            previous=snapshot();
            mix=nextMix;
            name=nextName;
            editor.value=value;
            render();
        }
        const family=el("select","",left);
        const families=[...new Set(addons.map(p=>p.family))];
        for(const f of ["Все направления",...families]) el("option",f,family).value=f;
        left.insertBefore(family,list);
        family.onchange=()=>{list.scrollTop=0;render();};
        family.value="Все направления";
        editor.onkeydown=e=>adjustWeight(e,editor,()=>{previous=snapshot();},render);
        let examplesOpen=false;
        const expanded=new Set();
        const expandKey=prefix+".expandAll";
        try {
            if(localStorage.getItem(expandKey)==="true") categories.forEach(g=>expanded.add(g.title));
        } catch {}
        const expand=button(left,"Развернуть всё",()=>{
            const all=expanded.size!==categories.length;
            expanded.clear();
            if(all) categories.forEach(g=>expanded.add(g.title));
            try {localStorage.setItem(expandKey,String(all));} catch {}
            list.scrollTop=0;
            render();
        });
        left.insertBefore(expand,list);
        function render() {
            const q=search.value.toLowerCase().trim();
            const active=new Map(parts(editor.value).map(parseTag).filter(x=>x.key).map(x=>[x.key,x]));
            const profile=[...api.library(),...presets].find(x=>x.name===name);
            title.textContent=catalog && profile===presets[0] && editor.value?"Свой негатив":
                name+(profile?.text===editor.value?"":" · изменено");
            const warnings=check(new Set(active.keys()));
            notices.textContent=warnings.join("\n");
            expand.hidden=tab!=="Конструктор" || !!q;
            expand.textContent=expanded.size===categories.length?"Свернуть всё":"Развернуть всё";
            family.hidden=tab!==addTab;
            selected.replaceChildren();
            selected.style.display=mix.ids.length?"flex":"none";
            for(const p of addons.filter(p=>mix.ids.includes(p.id)))
                button(selected,p.title+" ×",()=>boost(p),true).title=catalog?"Отключить фильтр":"Отключить усилитель";
            tabs.replaceChildren();
            list.replaceChildren();
            for(const t of [baseTab,addTab,"Конструктор","Мои","★ Избранное"])
                button(tabs,t,()=>{tab=t;search.value="";list.scrollTop=0;render();},t===tab);
            if(tab===addTab&&!q) el("small",catalog?"Выберите, что исключить из изображения. Повторный выбор отключает фильтр.":"Добавляйте детали к текущему набору. Повторный выбор отключает усилитель.",list);
            if(tab==="Конструктор") {
                for(const g of categories) {
                    const tags=Object.keys(g.tags);
                    const visible=tags.filter(t=>(g.title+" "+g.hint+" "+t+" "+g.tags[t]).toLowerCase().includes(q));
                    if(!visible.length) continue;
                    const count=tags.filter(t=>active.has(t)).length;
                    const opened=q||expanded.has(g.title);
                    const line=row(list);
                    const groupButton=button(line,(opened?"▾ ":"▸ ")+g.title+(count?" · "+count:""),()=>{
                        if(expanded.has(g.title)) expanded.delete(g.title); else expanded.add(g.title);
                        render();
                    },count>0);
                    groupButton.style.cssText="flex:1;text-align:left";
                    if(count) button(line,"Очистить",()=>replace(name,toggleTags(editor.value,tags,true),mix));
                    if(!opened) continue;
                    el("small",g.hint,list);
                    const chips=row(list);
                    for(const t of visible) {
                        const b=button(chips,t,()=>replace(name,toggleTags(editor.value,[t],active.has(t)),mix),active.has(t));
                        b.title=g.tags[t];
                        b.setAttribute("aria-pressed",String(active.has(t)));
                    }
                }
            }
            if(tab!=="Конструктор") {
                const sets=tab==="Мои"?api.library():tab==="★ Избранное"?
                    [...api.library(),...presets].filter(x=>favorites.has(x.id)):
                    presets.filter(p=>p.section===tab && (tab!==addTab||family.value==="Все направления"||p.family===family.value));
                function matches(p) {
                    return [p.name,p.text,p.description,p.family,p.model].join(" ").toLowerCase().includes(q);
                }
                const visible=sets.filter(matches);
                if(tab===baseTab) {
                    for(const p of visible.filter(p=>!p.model)) card(p);
                    const examples=visible.filter(p=>p.model);
                    if(examples.length) {
                        if(!q) {
                            const toggle=button(list,(examplesOpen?"▾ ":"▸ ")+"Примеры · "+examples.length,()=>{
                                examplesOpen=!examplesOpen;
                                render();
                            });
                            toggle.classList.add("option");
                            toggle.setAttribute("aria-expanded",String(examplesOpen));
                        }
                        if(examplesOpen||q) {
                            el("small","Примеры для отдельных версий моделей. Сверяйте теги с карточкой своего чекпойнта.",list);
                            for(const p of examples) card(p);
                        }
                    }
                } else for(const p of visible) card(p);
                function card(p) {
                    const line=row(list);
                    const fav=favorites.has(p.id);
                    button(line,fav?"★":"☆",()=>{
                        if(fav) favorites.delete(p.id); else favorites.add(p.id);
                        localStorage.setItem(favKey,JSON.stringify([...favorites]));
                        render();
                    },fav);
                    const additive=p.section===addTab;
                    const on=additive?mix.ids.includes(p.id):p.name===name;
                    const b=button(line,(additive?(on?"✓ ":"+ "):"")+(p.title??p.name),()=>{
                        if(additive) boost(p);
                        else replace(p.name,p.text);
                    },on);
                    b.classList.add("option");
                    if(p.description) el("small",p.family+" · "+p.description,b);
                    el("small",p.text||"Пустая строка",b);
                    if(!p.builtin) {
                        const manage=row(list);
                        button(manage,"Перезаписать",async()=>{
                            if(!confirm("Заменить теги «"+p.name+"» текстом из редактора?")) return;
                            await api.change("update",p,{text:editor.value});
                            render();
                        });
                        button(manage,"Переименовать",async()=>{
                            const next=prompt("Новое имя",p.name)?.trim();
                            if(!next||next===p.name) return;
                            await api.change("rename",p,{name:next});
                            if(name===p.name) name=next;
                            if(initial.name===p.name) initial.name=next;
                            render();
                        });
                        button(manage,"Удалить",async()=>{
                            if(!confirm("Удалить «"+p.name+"» из библиотеки? Текст графа сохранится.")) return;
                            await api.change("delete",p,{});
                            render();
                        });
                    }
                }
            }
            if(!list.children.length) el("p",tab==="Мои"&&!q?"Введите имя и нажмите «Сохранить как…», чтобы добавить первый набор.":"Подходящих вариантов нет",list);
        }
        search.oninput=editor.oninput=render;
        render();
        dialog.show();
        movable(dialog,header,prefix+".window");
    }
    const toolbar=actionRow(node,[
        ["Конструктор","Собрать",open],
        ["Случайный набор","Случайно",()=>{
            const initial=api.read();
            const p=randomEntry(initial.text);
            api.apply(p.name,p.text,initial);
        }],
        ["Копировать","Копия",()=>navigator.clipboard.writeText(preview.temporary()??api.read().text)],
        ["Сброс","Сброс",()=>{ const p=presets[0]; api.apply(p.name,p.text,api.read()); }]
    ],catalog?"negative_actions":"quality_actions",catalog?"Негативный промпт":"Теги качества");
    const preview=previewRow(node,catalog?"negative_preview":"quality_preview",(e,field)=>
        adjustWeight(e,field,()=>{},()=>field.dispatchEvent(new Event("input"))));
    preview.ensurePreviewInput();
    return {open,bind(host){toolbar.bind(host);preview.bindPreview(host);},
        configure(){toolbar.ensureInput();preview.ensurePreviewInput();},
        temporary:preview.temporary,reset:preview.reset,
        show(name,text,locked=false){preview.update(name,text,"",locked);},
        dispose(){toolbar.dispose();preview.dispose();dialog?.close();}};
}
