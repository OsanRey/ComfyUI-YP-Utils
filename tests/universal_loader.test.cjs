const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("catalog selection clears dependent overrides and restores family labels", () => {
    let extension;
    const context = {app:{registerExtension(e){ extension = e; }}};
    const shared = fs.readFileSync(path.join(__dirname, "../web/yp_input_widgets.js"), "utf8");
    vm.runInNewContext(shared.replace(/^import .*$/gm,"").replaceAll("export ",""),context);
    const source = fs.readFileSync(path.join(__dirname, "../web/universal_loader.js"), "utf8");
    vm.runInNewContext(source.replace(/^import .*$/gm, ""), context);
    class Node {
        size = [300, 240];
        inputs = ["lora","strength","lora_config"].map(name=>({name,widget:{name}}));
        removeInput(i){this.inputs.splice(i,1);}
        addInput(name,type,opts) {
            const slot = {name,type,...opts};
            this.inputs.push(slot);
            return slot;
        }
        widgets = ["model_name","clip","clip_2","clip_type","vae","lora","strength","lora_config","model_catalog","lora_manager"]
            .map((name,i) => ({name,value:i<6?"old":i===6?0.7:""}));
        addWidget(type, name) {
            const button = {type,name};
            this.widgets.push(button);
            return button;
        }
        setSize() {}
        computeSize() { return this.size; }
        setDirtyCanvas() {}
    }
    const required = {model_name:[[],{families:{old:"Anima",next:"Krea 2"},sources:{old:"CKPT | a",next:"UNET | b"}}],lora:[[],{families:{old:"Anima"}}]};
    extension.beforeRegisterNodeDef(Node,{name:"YP_UniversalLoader",input:{required}});
    const node = new Node();
    node.onNodeCreated();
    assert.match(node.widgets[8].label,/Anima/);
    context.select(node,"model_name","next");
    assert.deepEqual(node.widgets.slice(0,6).map(w=>w.value),["next","Auto","Off","Auto","Auto","Off"]);
    assert.match(node.widgets[8].label,/Krea 2/);
    assert.equal(node.widgets[9].label,"Менеджер LoRA · 0/1");
    assert.deepEqual(JSON.parse(node.widgets[7].serializeValue()),[{name:"old",strength:0.7,enabled:false}]);
    assert.deepEqual(node.inputs.map(i=>i.name),["lora_stack","model_catalog","lora_manager"]);
    assert.equal(node.inputs[0].type,"LORA_STACK");
    const projected = [{type:"button"},{type:"button"}];
    const graph = node.graph = {inputNode:{id:99},inputs:[{},{}],getLink:i=>({origin_id:99,origin_slot:i})};
    graph.rootGraph = {nodes:[{subgraph:graph,inputs:projected.map((w,i)=>({name:"outer"+i,_widget:w}))}]};
    node.inputs.slice(1).forEach((s,i)=>s.link=i);
    node._ypLoaderSync();
    projected.forEach((w,i)=>assert.equal(w.callback,node.widgets[i+8].callback));
    assert.notEqual(projected[0].callback,projected[1].callback);
    const saved = {widgets_values:["next"]};
    node.onSerialize(saved);
    assert.equal(saved.widgets_values[0],"UNET | b");
    node.widgets[0].value = "CKPT | a";
    node.inputs[0] = {name:"lora_stack",type:"STRING",widget:{name:"lora_stack"}};
    node.inputs.push({name:"strength",link:42},{name:"lora",link:null});
    node.onConfigure();
    assert.equal(node.inputs.find(i=>i.name==="strength").link,42);
    assert.ok(!node.inputs.some(i=>["lora","lora_config"].includes(i.name)));
    assert.equal(node.inputs.find(i=>i.name==="lora_stack").type,"LORA_STACK");
    assert.equal(node.widgets[0].value,"old");
    assert.match(node.widgets[8].label,/Anima/);
    node._ypUpdateCatalog({...required,model_name:[["renamed","new"],{sources:{renamed:"CKPT | a",new:"UNET | c"},families:{renamed:"Anima"}}]});
    assert.equal(node.widgets[0].value,"renamed");
    assert.deepEqual(node.widgets[0].options.values,["renamed","new"]);
});

test("catalog drag persists independently, fits the viewport and resets on double click", () => {
    const saved = new Map();
    const localStorage = {getItem:k=>saved.get(k), setItem:(k,v)=>saved.set(k,v)};
    const window = new EventTarget();
    Object.assign(window, {innerWidth:1200, innerHeight:800});
    const context = {window, localStorage, app:{registerExtension(){}}};
    const source = fs.readFileSync(path.join(__dirname, "../web/universal_loader.js"), "utf8");
    vm.runInNewContext(source.replace(/^import .*$/gm, ""), context);
    function open(key) {
        const dialog = Object.assign(new EventTarget(), {
            style:{}, open:true, offsetWidth:600, offsetHeight:400,
            getBoundingClientRect(){return {left:parseFloat(this.style.left),top:parseFloat(this.style.top)};}
        });
        const header = {setPointerCapture(id){this.id=id;}};
        context.positionCatalog(dialog,header,key);
        return {dialog,header};
    }
    const {dialog,header} = open("model_name");
    const e = {button:0,pointerId:1,clientX:310,clientY:210,target:{closest:()=>false},preventDefault(){}};
    header.onpointerdown({...e,target:{closest:()=>true}});
    assert.equal(header.id,undefined);
    header.onpointerdown(e);
    header.onpointermove({...e,clientX:490,clientY:150});
    header.onlostpointercapture(e);
    assert.deepEqual(dialog.getBoundingClientRect(),{left:480,top:140});
    dialog.dispatchEvent(new Event("close"));
    const next = open("model_name");
    assert.deepEqual(next.dialog.getBoundingClientRect(),{left:480,top:140});
    assert.deepEqual(open("lora").dialog.getBoundingClientRect(),{left:300,top:200});
    window.innerWidth=700;
    window.dispatchEvent(new Event("resize"));
    assert.equal(next.dialog.style.left,"100px");
    assert.equal(dialog.style.left,"480px");
    next.header.ondblclick(e);
    assert.deepEqual(open("model_name").dialog.getBoundingClientRect(),{left:50,top:200});
});


test("manager edits, reorders and refreshes individual weights without resetting them",async ()=>{
    const fields = {};
    class Element extends EventTarget {
        value = "";
        style = {};
        children = [];
        append(...items){this.children.push(...items);}
        prepend(item){this.children.unshift(item);}
        replaceChildren(){this.children=[];}
        get childElementCount(){return this.children.length;}
        get valueAsNumber(){return Number(this.value);}
        attachShadow(){return this;}
        querySelector(key){return fields[key] ??= new Element();}
        setAttribute(){}
        show(){this.open=true;}
        focus(){}
    }
    const context = {
        AbortSignal,
        window:Object.assign(new EventTarget(),{innerWidth:1000,innerHeight:800}),
        document:{body:new Element(),createElement:()=>new Element()},
        app:{registerExtension(){}},
        inputWidgets:(node,key)=>node.widgets.filter(w=>w.name===key),
    };
    const source = fs.readFileSync(path.join(__dirname, "../web/universal_loader.js"), "utf8");
    vm.runInNewContext(source.replace(/^import .*$/gm,""),context);
    const node = {widgets:[{name:"model_name",value:"test"},{name:"lora",value:"Off"},{name:"lora_config",value:""}],setDirtyCanvas(){}};
    const inputs = {model_name:[[],{families:{test:"Anima"}}],lora:[["Off","a"],{families:{a:"Anima"}}]};
    const fresh = {...inputs,lora:[["Off","a","b","a","other"],{families:{a:"Anima",b:"Anima",other:"Krea"}}]};
    context.api = {fetchApi:async (url,opts)=>{
        assert.equal(url,"/object_info/YP_UniversalLoader");
        assert.equal(opts.cache,"no-store");
        return {ok:true,json:async()=>({YP_UniversalLoader:{input:{required:fresh}}})};
    }};
    context.browse(node,inputs,"lora");
    assert.equal(fields.main.children.length,1);
    await new Promise(resolve=>setImmediate(resolve));
    const row = i => fields.main.children[i].children;
    assert.equal(fields.main.children.length,2);
    assert.equal(row(0)[0].textContent,"Выкл");
    row(0)[0].onclick();
    row(1)[0].onclick();
    assert.equal(fields.main.children.length,2);
    assert.equal(row(0)[0].textContent,"Вкл");
    const slider = row(0).find(el=>el.type==="range");
    slider.value = "0.65";
    slider.oninput();
    slider.onchange();
    row(0)[0].onclick();
    row(1).find(el=>el.title==="Выше").onclick();
    const weight = row(0).find(el=>el.type==="number");
    weight.value="-0.4";
    weight.onchange();
    const read=()=>JSON.parse(node.widgets[2].value);
    assert.deepEqual(read(),[{name:"b",strength:-0.4,enabled:true},{name:"a",strength:0.65,enabled:false}]);
    row(1)[0].onclick();
    assert.deepEqual(read()[1],{name:"a",strength:0.65,enabled:true});
    const before = read();
    fresh.lora[0].push("new");
    fresh.lora[1].families.new = "Anima";
    await fields[".refresh"].onclick();
    assert.equal(fields.main.children.length,3);
    assert.equal(row(2)[0].textContent,"Выкл");
    assert.equal(row(2)[1].textContent,"new");
    assert.deepEqual(read(),before);
    fields.input.value = "b";
    fields.input.oninput();
    assert.equal(fields.main.children.length,1);
    assert.equal(row(0)[1].textContent,"b");
    fields.input.value = "";
    fields.input.oninput();
    fields.nav.children[0].onclick();
    assert.equal(fields.main.children.length,4);
    fields.nav.children.at(-1).onclick();
    assert.ok(read().every(item=>!item.enabled));
    assert.equal(read()[1].strength,0.65);
});
