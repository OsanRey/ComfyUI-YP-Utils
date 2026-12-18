const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../web/moss_style.js"),"utf8");
const {randomize, empty, snapshot} = new Function(
    source.slice(source.indexOf("const empty"),source.indexOf("async function request"))+
    "return {randomize, empty, snapshot};")();
const load = name => JSON.parse(fs.readFileSync(path.join(__dirname,"../moss_catalog",name+".json")));
const components = Object.fromEntries(Object.keys(load("index").categories)
    .flatMap(key=>load(key).entries).map(x=>[x.id,x]));
const presets = load("presets").entries;
const catalog = {components,presets};
const {movable,fieldValue}=new Function(source.slice(source.indexOf("function movable("),
    source.indexOf("export function previewRow("))+"return {movable,fieldValue};")();

test("MOSS toolbar has one reusable socket and four independent actions",async()=>{
    const makeRow=new Function(source.slice(source.indexOf("const mossActions="),
        source.indexOf("function boundaryInput("))+"return actionRow;")();
    const calls=[];
    const node={inputs:[],pos:[30,0],size:[400,300],
        addWidget(type,name,value,callback,options){
            return this.widget={type,name,value,callback,options};
        },
        addInput(name,type,options){
            const slot={name,type,...options};
            this.inputs.push(slot);
            return slot;
        }};
    const toolbar=makeRow(node,[0,1,2,3].map(i=>["full","short",()=>calls.push(i)]));
    toolbar.ensureInput();
    assert.deepEqual(node.inputs.map(i=>i.name),["choose_style"]);
    assert.equal(node.widget.options.serialize,false);
    for(let i=0;i<4;i++) await node.widget.callback(false,null,node,[80+i*100,10]);
    assert.deepEqual(calls,[0,1,2,3]);
});

test("MOSS follows promoted fields without guessing dynamic values",()=>{
    const boundary={id:"port"};
    const graph={inputs:[boundary],inputNode:{id:-10},getLink:()=>({origin_id:-10,origin_slot:0})};
    const node={graph,inputs:[{name:"enabled",link:12}],widgets:[{name:"enabled",value:true}]};
    const slot={_subgraphSlot:boundary,_widget:{value:false}};
    const host={subgraph:graph,inputs:[slot]};
    assert.equal(fieldValue(node,"enabled",host),false);
    slot.link=7;
    assert.equal(fieldValue(node,"enabled",host),undefined);
    node.inputs[0].link=null;
    assert.equal(fieldValue(node,"enabled",host),true);
});

test("MOSS title drag stays on screen and can be recentered",()=>{
    const handle={classList:{add(){}},setPointerCapture(){},addEventListener(){}};
    const dialog={style:{},offsetWidth:600,offsetHeight:400,addEventListener(){},
        getBoundingClientRect:()=>({left:200,top:100})};
    const move=new Function("window","innerWidth","innerHeight","ResizeObserver","return "+movable.toString())(
        {addEventListener(){}},1000,600,class {observe(){}});
    move(dialog,handle);
    const event={button:0,target:{closest:()=>null},pointerId:1,clientX:240,clientY:120,preventDefault(){}};
    handle.onpointerdown(event);
    handle.onpointermove({...event,clientX:20,clientY:800});
    assert.deepEqual(dialog.style,{left:"0px",top:"200px"});
    handle.ondblclick(event);
    assert.deepEqual(dialog.style,{left:"200px",top:"100px"});
});
test("MOSS restores size and clamps position to the current screen",()=>{
    const handle={classList:{add(){}},addEventListener(){}};
    const dialog={style:{},offsetWidth:620,offsetHeight:450,addEventListener(){}};
    const storage={getItem:()=>JSON.stringify({left:1300,top:-10,width:620,height:450})};
    const move=new Function("window","innerWidth","innerHeight","ResizeObserver","localStorage",
        "return "+movable.toString())({addEventListener(){}},1000,600,class {observe(){}},storage);
    move(dialog,handle);
    assert.deepEqual(dialog.style,{left:"380px",top:"0px",width:"620px",height:"450px"});
});
test("MOSS random preset keeps locked choices and empty sections",()=>{
    const c = {...empty(),items:["base.film","color.mono"].map(id=>snapshot(components[id])),
        locks:["base","color","light"],extra:"preserved"};
    const before = JSON.stringify(c);
    for(let i=0;i<100;i++){
        const next=randomize(c,catalog,"c",false);
        assert.equal(next.extra,"preserved");
        assert.deepEqual(next.items.slice(0,2),c.items);
        assert.ok(!next.items.some(x=>x.id.startsWith("light.")));
        assert.ok(!next.items.some(x=>components[x.id].conflicts.includes("color.mono")));
    }
    assert.equal(JSON.stringify(c),before);
    assert.throws(()=>randomize(c,catalog,"a",false));
});
test("MOSS variation replaces only one active unlocked component",()=>{
    const c={...empty(),items:["base.film","color.muted"].map(id=>snapshot(components[id])),locks:["base"]};
    const next=randomize(c,catalog,"c",true);
    assert.equal(next.items.length,2);
    assert.equal(next.items[0].id,"base.film");
    assert.notEqual(next.items[1].id,"color.muted");
    assert.throws(()=>randomize({...c,locks:["base","color"]},catalog,"c",true));
});

test("Personal MOSS combo preserves snapshots and follows manual promotion",async()=>{
    const entries=["Alpha","Beta"].map(name=>({name,id:"user."+name.toLowerCase(),config:{...empty(),extra:name}}));
    const create=new Function("request","empty","label",
        source.slice(source.indexOf("function boundaryInput"),source.indexOf("function fieldValue"))+
        source.slice(source.indexOf("const personalMenus"),source.indexOf("function install(node)"))+
        "return personalMenu;")(async()=>({entries}),empty,c=>c.name||"Без стиля");
    let combo;
    const node={inputs:[],addWidget(type,name,value,callback,options){
        return combo={type,name,value,callback,options};
    },addInput(name,type,opts){
        const i={name,type,...opts};this.inputs.push(i);return i;
    }};
    const config={value:JSON.stringify({...empty(),preset:"user.alpha",name:"Alpha",extra:"snapshot"})};
    const menu=create(node,config,v=>config.value=v);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(JSON.parse(config.value).extra,"snapshot");
    assert.deepEqual(combo.options.values,["Alpha","Beta"]);
    assert.equal(combo.options.serialize,false);
    menu.ensure();
    assert.equal(node.inputs.length,1);
    node.inputs[0].link=3;
    node.graph={inputs:[{}],inputNode:{id:-1},getLink:()=>({origin_id:-1,origin_slot:0})};
    const outer={name:"my_style",options:{}},host={inputs:[{name:"my_style",_widget:{options:{}}}],
        get widgets(){return [new Proxy(outer,{})];}};
    menu.sync(host);
    assert.equal(outer.value,"Alpha");
    outer.value="Beta";
    menu.sync(host);
    assert.equal(JSON.parse(config.value).extra,"Beta");
    assert.equal(combo.value,"Beta");
    combo.callback("Alpha");
    assert.equal(outer.value,"Alpha");
    assert.equal(JSON.parse(config.value).extra,"Alpha");
    menu.dispose();
});

test("Temporary preview mirrors edits without mixing warnings into prompts",async()=>{
    function element(tag){
        return {tag,children:[],textContent:"",style:{},dataset:{},classList:{toggle(){}},
            setAttribute(){},addEventListener(){},append(child){this.children.push(child);},
            get firstElementChild(){return this.children[0];}};
    }
    const anchors=[0,1].map(()=>({dataset:{ypMossPreview:"1"},after(p){this.nextElementSibling=p;}}));
    const document={createElement:element,querySelectorAll:s=>s.includes("yp-moss-preview")?anchors:[]};
    const create=new Function("document",source.slice(source.indexOf("function el("),source.indexOf("function movable("))+
        source.slice(source.indexOf("const mossActions="),source.indexOf("function renderToolbars("))+
        source.slice(source.indexOf("export function previewRow("),source.indexOf("const personalMenus")).replace("export ","")+
        "return previewRow;")(document);
    const preview=create({addWidget(){return {};}},"moss_controls");
    preview.update("Test","original","warning");
    const [,field,notice]=anchors[0].nextElementSibling.firstElementChild.children;
    const second=anchors[1].nextElementSibling.firstElementChild.children[1];
    const event={preventDefault(){},stopPropagation(){}};
    assert.equal(field.value,"original");
    assert.equal(notice.textContent,"warning");
    field.value="temporary";field.oninput(event);
    assert.equal(second.value,"temporary");
    const config={value:JSON.stringify({...empty(),extra:"original"})};
    new Function("config","previewPanel","empty","linked",
        source.slice(source.indexOf("config.serializeValue="),source.indexOf("    let catalog,dialog")))(config,preview,empty,()=>false);
    assert.equal(JSON.parse(config.serializeValue()).extra,"temporary");
    assert.equal(JSON.parse(config.value).extra,"original");
    preview.update("Test","original");
    assert.equal(field.value,"temporary");
    second.value="";second.oninput(event);
    assert.equal(JSON.parse(config.serializeValue()).extra,"");
    field.onkeydown({...event,key:"Escape"});
    assert.equal(config.serializeValue(),config.value);
    assert.equal(field.value,"original");
    assert.equal(anchors[0].nextElementSibling.firstElementChild.children.length,3);
    preview.update("Рисованное аниме","","",true,true);
    assert.ok(field.readOnly);
    assert.match(field.placeholder,/enabled/);
    assert.match(anchors[0].nextElementSibling.firstElementChild.firstElementChild.textContent,/отключён/);
    preview.update("Рисованное аниме","anime");
    assert.equal(field.readOnly,false);
    assert.equal(field.value,"anime");
});

test("Disabled style is previewed only in the picker without changing the graph",()=>{
    const payload=new Function(source.slice(source.indexOf("function previewPayload("),source.indexOf("function install(node)"))+"return previewPayload;")();
    const config=empty();
    const fields=[false,"Описание","scene"];
    assert.deepEqual(payload(config,fields,true),{config,enabled:true,format:"Описание",base_prompt:"scene"});
    assert.equal(payload(config,fields,false).enabled,false);
    assert.equal(fields[0],false);
});
