const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const code=fs.readFileSync(require("node:path").join(__dirname,"../web/quality_builder.js"),"utf8");
const catalog=fs.readFileSync(require("node:path").join(__dirname,"../web/quality_catalog.js"),"utf8").replaceAll("export ","");
const {groups,qualityPresets,weightEdit,warningsFor}=new Function(catalog+code.slice(code.indexOf("function parts"),code.indexOf("export function qualityBuilder"))+"return {groups,qualityPresets,weightEdit,warningsFor};")();
test("Catalog coverage, references and weights",()=>{
    const known=groups.flatMap(g=>Object.keys(g.tags));
    assert.equal(new Set(known).size,312);
    assert.equal(new Set(qualityPresets.map(p=>p.name)).size,76);
    for(const p of qualityPresets){
        const tags=p.text.split(", ").filter(Boolean);
        for(const tag of tags) assert.ok(known.includes(tag),tag);
        assert.equal(new Set(tags).size,tags.length);
    }
    assert.equal(groups.find(g=>g.tags.safe).title,"Рейтинг содержания");
    assert.equal(groups.find(g=>g.tags.source_pony).title,"Источник · Pony V6");
    assert.ok(warningsFor(new Set(["safe","explicit"])).length);
    assert.equal(warningsFor(new Set(["safe"])).length,0);
    assert.equal(warningsFor(new Set(["rating_safe"])).length,0);
    const original="(a, b:1.2), highres, custom highres, ";
    const adjust=(text,start,end,step)=>{
        const edit=weightEdit(text,start,end,step);
        return text.slice(0,edit.start)+edit.value+text.slice(edit.end);
    };
    const next=adjust(original,14,14,0.05);
    assert.equal(next,"(a, b:1.2), (highres:1.05), custom highres, ");
    assert.equal(adjust(next,14,14,-0.05),original);
    assert.equal(adjust("a, a, b",3,3,-0.05),"a, (a:0.95), b");
    assert.equal(adjust("a, b, c",0,4,0.05),"(a, b:1.05), c");
    assert.equal(adjust("(highres:1.2)",1,8,0.05),"(highres:1.25)");
    assert.equal(weightEdit("a, ",3,3,0.05),null);
    assert.equal(toggleTags(next,["highres"],true),"(a, b:1.2), custom highres, ");
    assert.ok(warningsFor(new Set(["score_8_up","score_7"])).length);
});
test("Selecting a built-in in the catalog applies its own profile name",async()=>{
    const buttons=[];
    const el=()=>({value:"",style:{},children:[],insertBefore(){},setAttribute(){},classList:{add(){}},replaceChildren(){},show(){},focus(){},close(){}});
    const button=(_,label,click)=>{
        const b={label,click,...el()};
        buttons.push(b);
        return b;
    };
    const create=new Function("previewRow","actionRow","movable","el","row","button","document",
        catalog+code.slice(code.indexOf("function parts")).replaceAll("export ","")+"return qualityBuilder;")(
        ()=>({ensurePreviewInput(){}}),()=>({}),()=>{},el,el,button,{body:{}});
    const manual={name:"TrueKemono",text:"personal tags,"};
    let result;
    const editor=create({}, {ready:async()=>{},read:()=>manual,library:()=>[manual],apply:(name,text)=>{result={name,text};}});
    await editor.open();
    const click=label=>buttons.findLast(b=>b.label===label).click();
    assert.ok(!buttons.some(b=>b.label==="Модели"||b.label==="Pony V6 XL"));
    click("▸ Примеры · 11");
    click("Pony V6 XL");
    click("Назад");
    click("Усилители");
    click("+ Крылья");
    click("+ Пушистый мех");
    click("Крылья ×");
    click("Применить");
    assert.equal(result.name,manual.name);
    assert.equal(result.text,"personal tags, long fluffy fur, layered fur, fur tufts, backlit fur, ");
    assert.equal(manual.text,"personal tags,");
    buttons.find(b=>b.label==="Конструктор").click();
    const expand=buttons.find(b=>b.label==="Развернуть всё");
    assert.equal(expand.hidden,false);
    const before=buttons.length;
    expand.click();
    assert.equal(expand.textContent,"Свернуть всё");
    const chips=buttons.slice(before).filter(b=>b.title&&b.title!=="Отключить усилитель");
    assert.equal(chips.length,312);
    assert.equal(chips.find(b=>b.label==="masterpiece").title,"Шедевр");
    expand.click();
    assert.equal(expand.textContent,"Развернуть всё");
    buttons.find(b=>b.label==="Качество").click();
    buttons.find(b=>b.label==="Короткий набор").click();
    buttons.find(b=>b.label==="Применить").click();
    assert.deepEqual(result,{name:"Наборы · Короткий набор",text:"masterpiece, best quality, highres, "});
});
const {parts,toggleTags}=new Function(catalog+code.slice(code.indexOf("function parts"),code.indexOf("export function qualityBuilder"))+
    "return {parts,toggleTags}")();
test("Quality builder keeps weighted and quoted phrases intact",()=>{
    assert.equal(groups.find(g=>g.tags.safe).title,"Рейтинг содержания");
    assert.equal(groups.find(g=>g.tags.source_pony).title,"Источник · Pony V6");
    assert.ok(warningsFor(new Set(["safe","explicit"])).length);
    assert.equal(warningsFor(new Set(["safe"])).length,0);
    assert.equal(warningsFor(new Set(["rating_safe"])).length,0);
    const original='(detail, light:1.2), "rain, snow", {a,b}, a\\,b, highres, ';
    assert.equal(parts(original).length,6);
    assert.equal(toggleTags(original,["highres"],true),'(detail, light:1.2), "rain, snow", {a,b}, a\\,b, ');
    assert.equal(toggleTags(original,["highres"],false),original);
});
test("Quality builder changes only exact tags",()=>{
    assert.equal(toggleTags("highres, custom highres, ",["highres"],true),"custom highres, ");
    assert.equal(toggleTags("",["score_9"],false),"score_9, ");
    assert.equal(toggleTags("score_9, ",["score_9"],true),"");
});

const {boosters,mixTags,freshMix}=new Function(catalog+code.slice(code.indexOf("function parts"),code.indexOf("export function qualityBuilder"))+
    "return {boosters,mixTags,freshMix}")();
test("Quality, models and boosters keep separate scopes",()=>{
    const titles=s=>qualityPresets.filter(p=>p.section===s).map(p=>p.title);
    assert.equal(titles("Качество").length,22);
    assert.equal(titles("Модели").length,0);
    assert.equal(qualityPresets.filter(p=>p.family==="Примеры").length,11);
    assert.equal(boosters.length,54);
    for(const title of ["Крылья","Джинсовая ткань","Архитектура","Пушистый мех"])
        assert.ok(titles("Усилители").includes(title));
});
test("Booster pairs preserve shared tags, weights and exact base text",()=>{
    const base="(wing anatomy:1.3), custom words, (a, b:0.9), best quality";
    for(const a of boosters) for(const b of boosters) {
        if(a===b) continue;
        let s={text:base,mix:freshMix(base)};
        for(const p of [a,b,a]) s=mixTags(s.text,s.mix,p);
        assert.ok(s.text.startsWith(base));
        const keys=parts(s.text).map(x=>x.trim()).filter(Boolean);
        assert.equal(new Set(keys).size,keys.length);
        assert.ok(!keys.includes("wing anatomy"));
        for(const t of parts(b.text).map(x=>x.trim()).filter(Boolean))
            assert.ok(t==="wing anatomy"||keys.includes(t),t);
        assert.equal(mixTags(s.text,s.mix,b).text,base);
    }
});
test("Removing a booster keeps subsequent custom edits",()=>{
    const b=boosters.find(p=>p.title==="Крылья");
    const s=mixTags("base",freshMix("base"),b);
    const out=mixTags(s.text+"custom, ",s.mix,b);
    assert.equal(out.text,"base, custom, ");
    assert.equal(out.mix.ids.length,0);
});

const negativeSource=fs.readFileSync(require("node:path").join(__dirname,"../web/negative_catalog.js"),"utf8");
const negativeCatalog=new Function(negativeSource.replaceAll("export ","")+"return negativeCatalog;")();
test("Negative catalog is self-contained and each filter is reversible",()=>{
    const {presets,groups,warnings}=negativeCatalog;
    const words=groups.flatMap(g=>Object.keys(g.tags));
    assert.equal(words.length,234);
    assert.equal(new Set(words).size,words.length);
    assert.equal(presets.length,71);
    assert.equal(new Set(presets.map(p=>p.name)).size,presets.length);
    assert.equal(new Set(presets.map(p=>p.id)).size,presets.length);
    assert.equal(presets[0].text,"");
    const filters=presets.filter(p=>p.section==="Фильтры");
    assert.equal(filters.length,61);
    for(const p of presets) {
        for(const tag of parts(p.text).map(x=>x.trim()).filter(Boolean)) assert.ok(words.includes(tag),tag);
    }
    const base="(blurry:1.2), extra fingers, custom";
    for(const f of filters) {
        const s=mixTags(base,freshMix(base),f,filters);
        assert.equal(mixTags(s.text,s.mix,f,filters).text,base);
    }
    assert.ok(warnings(new Set(["anime","photograph"])).length);
    assert.equal(warnings(new Set(["bad hands"])).length,0);
});
test("Negative UI applies filters without modifying base, keeps active peers and resets to empty",async()=>{
    const buttons=[],sockets=[];
    let actions,applied;
    const el=()=>({value:"",style:{},children:[],insertBefore(){},setAttribute(){},classList:{add(){}},replaceChildren(){},show(){},focus(){},close(){}});
    const button=(_,label,click)=>{
        const b={label,click,...el()};
        buttons.push(b);
        return b;
    };
    const create=new Function("previewRow","actionRow","movable","el","row","button","document",
        catalog+code.slice(code.indexOf("function parts")).replaceAll("export ","")+"return qualityBuilder;")(
        (_,name)=>{sockets.push(name);return {ensurePreviewInput(){}};},
        (_,a,name)=>{actions=a;sockets.push(name);return {};},()=>{},el,el,button,{body:{}});
    const base={name:"Personal",text:"(extra fingers:1.1), custom"};
    const builder=create({}, {ready:async()=>{},read:()=>base,library:()=>[base],
        apply:(name,text,initial,mix)=>{applied={name,text,mix};}},negativeCatalog);
    await builder.open();
    assert.deepEqual(sockets,["negative_actions","negative_preview"]);
    assert.equal(actions.length,4);
    assert.ok(!buttons.some(b=>b.label==="Качество"||b.label==="Усилители"));
    const click=label=>buttons.findLast(b=>b.label===label).click();
    click("Фильтры");
    click("+ Число пальцев");
    click("+ Расфокус");
    click("Число пальцев ×");
    click("Применить");
    assert.equal(applied.text,base.text+", blurry, out of focus, soft focus, ");
    assert.equal(applied.mix.ids.length,1);
    assert.equal(applied.name,"Personal");
    actions[1][2]();
    assert.ok(negativeCatalog.presets.find(p=>p.name===applied.name&&p.section==="Основы"&&p.text));
    actions[3][2]();
    assert.equal(applied.text,"");
    assert.equal(applied.name,"Без негатива");
});
