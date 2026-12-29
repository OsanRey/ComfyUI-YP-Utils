const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const profiles = require("../prompt_refiner_presets.json");
const defaults = Object.fromEntries(profiles.map(p=>[p.name,p.text]));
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
        {registerExtension:e=>extension=e,ui:{settings:{getSettingValue:()=>storage.timing}}}, api, document, class {}, ()=>true, ()=>"Copy", fn=>tick=fn);
    extension.setup();
    class Node {
        configure(info) { return info.widgets_values; }
        widgets = [{name:"preset",options:{}},{name:"instructions"}];
        addWidget(type,name,value,callback,options) {
            assert.equal(options.serialize,false);
            this.open=callback;
        }
    }
    await extension.beforeRegisterNodeDef(Node,{name:"YP_PromptRefiner",input:{required:{instructions:["STRING",{default:Object.values(defaults)[0],yp_presets:defaults,yp_profiles:profiles,yp_initial_text:storage.initialText}]}}});
    const node=new Node();
    node.onNodeCreated();
    await node.open();
    return {get, node, Node, tick, dialog, view, click:key=>get("#"+key).onclick()};
}

test("seed control preserves legacy fields and saved modes", async () => {
    const {node} = await setup({});
    node.widgets[6] = {name:"control_after_generate"};
    const legacy = ["prompt", true, "Anime", 512, false, 42, "increment", "instructions", 0.7, "on"];
    for (const values of [legacy, legacy.slice(0, 8)]) {
        const migrated = node.configure({widgets_values:values});
        assert.deepEqual(migrated, [...values.slice(0, 6), "fixed", ...values.slice(6)]);
        migrated[6] = "randomize";
        assert.equal(node.configure({widgets_values:migrated}), migrated);
    }
});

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
    assert.deepEqual(outer.options.values,["Krea2","Anime","Universal · Adaptive","MiniMax H3 · Image"]);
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
    assert.deepEqual(preset.options.values,["Krea2","Universal · Adaptive","MiniMax H3 · Image"]);
    click("add");
    get("input").value="My preset";
    get("textarea").value="My instructions";
    await click("save");
    assert.deepEqual(preset.options.values,["Krea2","Universal · Adaptive","MiniMax H3 · Image","My preset"]);
    assert.equal(text.value,Krea2);
    preset.value="Custom";
    text.value="Saved in workflow";
    other.onConfigure();
    assert.equal(text.value,"Saved in workflow");
    preset.value="My preset";
    preset.callback(preset.value);
    assert.equal(text.value,"My instructions");
    assert.deepEqual(preset.options.values,["Krea2","Universal · Adaptive","MiniMax H3 · Image","My preset"]);
    other.inputs=[{name:"instructions",link:0}];
    preset.value="Krea2";
    preset.callback(preset.value);
    assert.equal(text.value,"My instructions");
    await click("remove");
    assert.deepEqual(preset.options.values,["Krea2","Universal · Adaptive","MiniMax H3 · Image"]);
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
    assert.deepEqual(storage.items.slice(0,1).map(({name,text})=>({name,text})),[{name:"Mine",text:"Edited"}]);
    assert.equal(node.widgets[1].value,Krea2);
    await click("duplicate");
    click("add");
    get("input").value="Third";
    get("textarea").value="Hello";
    await click("save");
    assert.deepEqual(storage.items.map(i=>i.name),["Mine","Universal · Adaptive","MiniMax H3 · Image","Copy","Third"]);
    click("apply");
    assert.deepEqual(node.widgets.map(w=>w.value),["Third","Hello"]);
    const other=await setup(storage);
    assert.equal(other.get("textarea").value,"Edited");
    for(let i=0;i<5;i++) await other.click("remove");
    assert.deepEqual(storage.items,[]);
    const fresh=await setup(storage);
    assert.deepEqual(fresh.node.widgets.map(w=>w.value),["",""]);
    assert.equal(node.widgets[1].value,"Hello");
});

test("Refiner updates the Signal seed in a separate subgraph on each queue", async () => {
    const storage = {};
    const {Node} = await setup(storage);
    const node = new Node();
    let calls = 0;
    const mode = {name:"control_after_generate",value:"randomize",afterQueued(){calls++;}};
    const seed = {name:"seed",value:0,linkedWidgets:[mode]};
    node.widgets.push(seed, mode);
    node.onNodeCreated();
    const outer = {name:"value_4",value:0};
    const controls = {inputNode:{id:-10},inputs:[{id:"boundary"}],
        links:{455:{origin_id:-10,origin_slot:0}}};
    controls.rootGraph = {nodes:[{subgraph:controls,inputs:[{name:"value_4"}],widgets:[outer]}]};
    const sender = {graph:controls,inputs:[{name:"value_4",link:455}]};
    const receiver = {__ypFieldSender:sender,properties:{yp_signal_ports:[{input:"value_4"}]}};
    node.graph = {links:{451:{origin_id:198,origin_slot:0}},getNodeById:()=>receiver};
    node.inputs = [{name:"seed",link:451}];
    const queue = () => { mode.beforeQueued(); mode.afterQueued(); };
    queue();
    const first = outer.value;
    queue();
    assert.notEqual(outer.value, first);
    assert.equal(seed.value, outer.value);
    outer.value = 9;
    mode.value = "increment";
    queue();
    assert.equal(outer.value, 10);
    mode.value = "fixed";
    queue();
    assert.equal(outer.value, 10);
    storage.timing = "before";
    mode.value = "decrement";
    mode.beforeQueued();
    assert.equal(outer.value, 9);
    mode.afterQueued();
    assert.equal(outer.value, 9);
    node.inputs[0].link = null;
    queue();
    assert.equal(outer.value, 9);
    assert.equal(calls,6);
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
    const names = ["Anima · Base + Fine-tunes","Krea 2 · Anime","Krea 2 · Photo","Natural English · Faithful","MiniMax H3 · I2V","MiniMax H3 · I2V · Frizzy","Universal · Adaptive","MiniMax H3 · Image"];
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

test("legacy profile gets a stable handler and independent workflow copy", async () => {
    const storage = {items:[{name:"MiniMax H3 · I2V · Frizzy",text:"Custom instructions"}]};
    const {node,get,click} = await setup(storage);
    const meta = {name:"profile_snapshot",value:""};
    const temperature = {name:"temperature",value:1.1,options:{min:0.01,max:2}};
    node.widgets.push(meta,temperature);
    get("input").value = "Renamed";
    get("#system").value = "Keep audio.";
    get("#settings").value = '{"temperature":0.35}';
    await click("save");
    assert.equal(storage.items[0].id,"h3-frizzy");
    assert.equal(temperature.value,1.1);
    click("recommend");
    assert.equal(temperature.value,0.35);
    click("apply");
    const saved = JSON.parse(meta.value);
    assert.equal(saved.system_prompt,"Keep audio.");
    assert.equal(saved.postprocessor,"h3_i2v");
    assert.equal(node.widgets[1].value,"Custom instructions");
    storage.items[0].system_prompt = "Library edit";
    node.onConfigure();
    assert.deepEqual(JSON.parse(meta.value),saved);
});

test("legacy Universal with no text migrates, nonempty text stays local", async () => {
    const {node} = await setup({});
    const [preset,text] = node.widgets;
    const meta = {name:"profile_snapshot",value:""};
    node.widgets.push(meta);
    preset.value = "Universal";
    text.value = "My saved instruction";
    node.onConfigure();
    assert.equal(text.value,"My saved instruction");
    text.value = "";
    node.onConfigure();
    assert.equal(preset.value,"Universal · Adaptive");
    assert.equal(JSON.parse(meta.value).id,"adaptive");
});

test("nested subgraphs propagate both format and text", async () => {
    const {node,tick} = await setup({});
    const meta = {name:"profile_snapshot",value:""};
    node.widgets.push(meta);
    const outer = {name:"p",value:"MiniMax H3 · I2V · Frizzy",options:{}};
    const boundary = () => ({inputNode:{id:-10},inputs:[{}],links:{1:{origin_id:-10,origin_slot:0}}});
    const inner = boundary(), middle = boundary();
    const host = {subgraph:inner,graph:middle,inputs:[{name:"p",link:1}]};
    middle.nodes = [host];
    inner.rootGraph = middle.rootGraph = {nodes:[{subgraph:middle,widgets:[outer],inputs:[{name:"p"}]}]};
    node.graph = inner;
    node.inputs = [{name:"preset",link:1}];
    tick();
    assert.equal(JSON.parse(meta.value).postprocessor,"h3_i2v");
    outer.value = "Universal · Adaptive";
    tick();
    assert.equal(JSON.parse(meta.value).id,"adaptive");
    assert.equal(node.widgets[1].value,defaults[outer.value]);
});

test("fresh install uses saved texts and keeps factory instructions accessible", async () => {
    const initialText = require("../presets/refiner_instructions.json");
    const storage = {initialText};
    const {node,click,get} = await setup(storage);
    assert.equal(node.widgets[1].value, initialText.anima);
    assert.notEqual(initialText.anima, profiles[0].text);
    click("stock");
    assert.equal(get("textarea").value, profiles[0].text);
    assert.equal(storage.items, undefined);
    assert.deepEqual((await setup({initialText, items:[]})).node.widgets[0].options.values, [""]);
});

test("legacy user library opens without overwriting old instructions", async () => {
    const items = [{name:profiles[0].name, text:"My saved instruction"}];
    const storage = {items:structuredClone(items)};
    const {node,click,get} = await setup(storage);
    assert.deepEqual(storage.items,items);
    assert.equal(node.widgets[1].value,items[0].text);
    click("stock");
    assert.equal(get("textarea").value,profiles[0].text);
    assert.equal(node.widgets[1].value,items[0].text);
    assert.deepEqual(storage.items,items);
    assert.ok(node.widgets[0].options.values.includes("Universal · Adaptive"));
});

test("Thinking routes cumulative previews by full path and never writes them to workflow widgets", () => {
    const handlers = {};
    const api = {addEventListener:(key,handler)=>handlers[key]=handler};
    const emit = (key,detail) => handlers[key]({detail});
    const document = {createElement:()=>({
        style:{},value:"",append(){},setAttribute(){},addEventListener(){},
        scrollHeight:300,clientHeight:100,scrollTop:0,selectionStart:0,selectionEnd:0
    })};
    const app = {};
    const init = new Function("app","api","document","inputWidgets",
        source.slice(source.indexOf("const file"),source.indexOf("app.registerExtension")) +
        "setupThinking();return {createThinking,panels}");
    const {createThinking,panels} = init(app,api,document,(node,name)=>node.widgets.filter(w=>w.name===name));
    function makeNode() {
        const instructions = {name:"instructions",value:"Saved"};
        const toggle = {name:"thinking",value:true};
        const node = {widgets:[toggle,instructions],size:[500,940],computeSize:()=>[200,300],
            setSize(s){this.size=s;},
            addDOMWidget(name,type,root,options){
                const widget = {name,type,options};
                this.widgets.push(widget);
                return widget;
            }};
        createThinking(node,instructions);
        assert.equal(instructions.hidden,true);
        assert.equal(panels.get(node).widget.serialize,false);
        return node;
    }
    const a=makeNode(), b=makeNode();
    const host = child=>({subgraph:{getNodeById:()=>child}});
    app.rootGraph={getNodeById:id=>host(host(id==="5"?a:b))};
    const preview=(id,text)=>emit("progress_text",{nodeId:"yp-thinking/"+id+"/2/1",text});
    emit("executing","5:2:1");
    emit("executing","6:2:1");
    preview(5,"<think>first");
    preview(6,"second");
    preview(5,"<think>first stream</think>answer");
    assert.equal(panels.get(a).text.value,"first stream");
    assert.equal(panels.get(b).text.value,"second");
    assert.equal(a.widgets[1].value,"Saved");
    assert.equal(panels.get(a).text.scrollTop,0);
    emit("execution_interrupted",{});
    preview(5,"late event");
    assert.equal(panels.get(a).text.value,"first stream");
    emit("executing","5:2:1");
    assert.equal(panels.get(a).text.value,"");
    b.widgets[0].value=false;
    b.widgets[0].callback();
    assert.equal(panels.get(b).text.value,"");
    assert.equal(panels.get(b).widget.hidden,true);
    b.widgets[0].value=true;
    b.widgets[0].callback();
    assert.deepEqual(b.size,[500,940]);
});
