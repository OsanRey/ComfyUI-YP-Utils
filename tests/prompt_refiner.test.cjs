const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const defaults = require("../prompt_refiner_presets.json");
const Krea2 = "Previous Krea instruction";
const source = fs.readFileSync(path.join(__dirname, "../web/prompt_refiner.js"), "utf8");

async function setup(storage) {
    let extension, tick;
    const helpers = fs.readFileSync(path.join(__dirname, "../web/yp_input_widgets.js"), "utf8")
        .replace(/^import .*;$/gm, "").replaceAll("export ", "");
    const elements = {};
    const get = key => elements[key] ??= {};
    get("input").focus = () => {};
    Object.assign(get("select"), {
        replaceChildren(...options) { this.options = options; },
        add(option) { this.options.push(option); },
    });
    const view = {
        innerWidth:1200, innerHeight:800,
        localStorage:{
            getItem:()=>storage.position ?? null,
            setItem:(_,value)=>storage.position=value,
        },
        ResizeObserver:class {observe(){} disconnect(){}},
        addEventListener(type,fn){this[type]=fn;},
        removeEventListener(type){delete this[type];},
    };
    get("strong").setPointerCapture = () => {};
    const dialog = {style:{}, ownerDocument:{defaultView:view}, querySelector:get,
        getBoundingClientRect(){
            return {width:720,height:500,left:parseFloat(this.style.left),top:parseFloat(this.style.top)};
        },
        showModal(){}, close(){this.onclose();}, remove(){}};
    const document = {createElement:()=>dialog, body:{append(){}}};
    const api = {
        async getUserData() {
            return storage.items ? {ok:true, json:()=>structuredClone(storage.items)} : {status:404};
        },
        async storeUserData(file, items) {
            assert.equal(file, "yp_prompt_refiner_presets.json");
            storage.items = structuredClone(items);
        },
    };
    new Function("app","api","document","Option","confirm","prompt","setInterval",helpers+source.slice(source.indexOf("const file")))(
        {registerExtension:e=>extension=e}, api, document, class {}, ()=>true, ()=>"Copy", fn=>tick=fn);
    extension.setup();
    class Node {
        widgets = [{name:"preset",options:{}},{name:"instructions"}];
        addWidget(type,name,value,callback,options) {
            assert.equal(options.serialize,false);
            this.open=callback;
        }
    }
    await extension.beforeRegisterNodeDef(Node,{name:"YP_PromptRefiner",input:{required:{instructions:["STRING",{default:Object.values(defaults)[0],yp_presets:defaults}]}}});
    const node=new Node();
    node.onNodeCreated();
    await node.open();
    return {get, node, Node, tick, dialog, view, click:key=>get("#"+key).onclick()};
}

test("Krea subgraph restores blank instructions and follows the outer combo", async () => {
    const {node, tick} = await setup({items:[
        {name:"Krea2",text:"Edited Krea"}, {name:"Anime",text:"Anime instructions"},
    ]});
    const [preset,text] = node.widgets;
    const boundary = {id:"preset-slot"};
    const graph = {inputNode:{id:-10}, inputs:[{}, {}, boundary],
        links:{38:{origin_id:-10,origin_slot:2}}, nodes:[node]};
    const outer = {name:"preset",value:"Krea",options:{}};
    graph.rootGraph = {nodes:[{subgraph:graph,widgets:[outer],
        inputs:[{name:"preset",_subgraphSlot:boundary}]}]};
    node.graph = graph;
    node.inputs = [{name:"preset",link:38}];
    preset.value="Krea";
    text.value="";
    node.onConfigure();
    assert.deepEqual(outer.options.values,["Krea2","Anime"]);
    assert.equal(outer.value,"Krea2");
    assert.equal(text.value,"Edited Krea");
    outer.value="Anime";
    tick();
    assert.equal(text.value,"Anime instructions");
    assert.equal(preset.value,"Anime");
    text.value="Local edit";
    tick();
    assert.equal(text.value,"Local edit");
    text.value="  ";
    assert.equal(text.serializeValue(),"Anime instructions");
    outer.value="Krea2";
    assert.equal(text.serializeValue(),"Edited Krea");
    outer.value=preset.value="Anime";
    tick();
    assert.equal(text.value,"Anime instructions");
});

test("empty local instructions recover while existing workflow edits survive reload", async () => {
    const {node}=await setup({items:[{name:"Krea2",text:Krea2},{name:"Anime",text:"Saved anime"}]});
    const [preset,text]=node.widgets;
    preset.value="Anime";
    text.value="Workflow edit";
    node.onConfigure();
    assert.equal(text.value,"Workflow edit");
    text.value="";
    node.onConfigure();
    assert.equal(text.value,"Saved anime");
    text.value="";
    assert.equal(text.serializeValue(),"Saved anime");
});

test("native dropdown updates across nodes and only applies on selection", async () => {
    const {Node,get,click} = await setup({items:[{name:"Krea2",text:Krea2}]});
    const other = new Node();
    other.onNodeCreated();
    const [preset,text] = other.widgets;
    assert.deepEqual(preset.options.values,["Krea2"]);
    click("add");
    get("input").value="My preset";
    get("textarea").value="My instructions";
    await click("save");
    assert.deepEqual(preset.options.values,["Krea2","My preset"]);
    assert.equal(text.value,Krea2);
    preset.value="Custom";
    text.value="Saved in workflow";
    other.onConfigure();
    assert.equal(text.value,"Saved in workflow");
    preset.value="My preset";
    preset.callback(preset.value);
    assert.equal(text.value,"My instructions");
    assert.deepEqual(preset.options.values,["Krea2","My preset"]);
    other.inputs=[{name:"instructions",link:0}];
    preset.value="Krea2";
    preset.callback(preset.value);
    assert.equal(text.value,"My instructions");
    await click("remove");
    assert.deepEqual(preset.options.values,["Krea2"]);
});

test("center, drag by title, restore in another workflow and fit smaller viewport", async () => {
    const storage = {};
    const {get,dialog,view,click} = await setup(storage);
    assert.equal(dialog.style.left,"240px");
    assert.equal(dialog.style.top,"150px");
    const handle = get("strong");
    handle.onpointerdown({button:0,pointerId:1,clientX:260,clientY:160,preventDefault(){}});
    handle.onpointermove({pointerId:1,clientX:420,clientY:220});
    handle.onlostpointercapture({pointerId:1});
    click("close");
    assert.equal(view.resize,undefined);
    const reopened = await setup(storage);
    assert.equal(reopened.dialog.style.left,"400px");
    assert.equal(reopened.dialog.style.top,"210px");
    reopened.view.innerWidth=900;
    reopened.view.innerHeight=600;
    reopened.view.resize();
    assert.equal(reopened.dialog.style.left,"180px");
    assert.equal(reopened.dialog.style.top,"100px");
});

test("edit, rename, copy, create, apply and delete across workflows", async () => {
    const storage = {items:[{name:"Krea2",text:Krea2}]};
    const {get,node,click} = await setup(storage);
    assert.equal(get("textarea").value,Krea2);
    get("input").value="Mine";
    get("textarea").value="Edited";
    await click("save");
    assert.deepEqual(storage.items,[{name:"Mine",text:"Edited"}]);
    assert.equal(node.widgets[1].value,Krea2);
    await click("duplicate");
    click("add");
    get("input").value="Third";
    get("textarea").value="Hello";
    await click("save");
    assert.deepEqual(storage.items.map(i=>i.name),["Mine","Copy","Third"]);
    click("apply");
    assert.deepEqual(node.widgets.map(w=>w.value),["Third","Hello"]);
    const other=await setup(storage);
    assert.equal(other.get("textarea").value,"Edited");
    for(let i=0;i<3;i++) await other.click("remove");
    assert.deepEqual(storage.items,[]);
    const fresh=await setup(storage);
    assert.deepEqual(fresh.node.widgets.map(w=>w.value),["",""]);
    assert.equal(node.widgets[1].value,"Hello");
});

test("preset follows a Signal field promoted in a separate subgraph", async () => {
    const {node, tick} = await setup({items:[
        {name:"Krea2",text:"First"}, {name:"Anime",text:"Second"},
    ]});
    const combo = {name:"choice", value:"Anime", options:{}};
    const controls = {inputNode:{id:-10}, inputs:[{id:"boundary"}],
        links:{1:{origin_id:-10,origin_slot:0}}};
    controls.rootGraph = {nodes:[{subgraph:controls, inputs:[{name:"choice"}], widgets:[combo]}]};
    const sender = {graph:controls, inputs:[{name:"value_3",link:1}]};
    const receiver = {__ypFieldSender:sender, properties:{yp_signal_ports:[{input:"value_3"}]}};
    node.graph = {links:{2:{origin_id:42,origin_slot:0}},getNodeById:()=>receiver};
    node.inputs = [{name:"preset",link:2}];
    tick();
    assert.equal(node.widgets[1].value,"Second");
    combo.value = "Krea2";
    tick();
    assert.equal(node.widgets[1].value,"First");
});

test("fresh profiles can edit and delete defaults without restoring them on reload", async () => {
    const storage = {};
    const {node,get,click} = await setup(storage);
    const names = ["Anima · Base + Fine-tunes","Krea 2 · Anime","Krea 2 · Photo","Natural English · Faithful"];
    assert.deepEqual(node.widgets[0].options.values,names);
    assert.equal(node.widgets[1].value,defaults[names[0]]);
    get("textarea").value="Edited Anima";
    await click("save");
    const reopened = await setup(storage);
    assert.equal(reopened.node.widgets[1].value,"Edited Anima");
    await reopened.click("remove");
    assert.deepEqual((await setup(storage)).node.widgets[0].options.values,names.slice(1));
});

test("reject empty instructions, duplicate names and stale writes", async () => {
    const storage={};
    const {get,click}=await setup(storage);
    click("add");
    get("input").value="Test";
    await click("save");
    assert.equal(storage.items,undefined);
    get("textarea").value="text";
    get("input").value=" anima · base + fine-tunes ";
    await click("save");
    assert.equal(storage.items,undefined);
    storage.items=[];
    get("input").value="Test";
    await click("save");
    assert.deepEqual(storage.items,[]);
    assert.match(get("[role=status]").textContent,/изменился/);
});
