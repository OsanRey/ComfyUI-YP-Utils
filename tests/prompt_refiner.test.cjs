const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const presets = require("../prompt_refiner_presets.json");
const source = fs.readFileSync(path.join(__dirname, "../web/prompt_refiner.js"), "utf8");

test("preset browser shows exact prompts without changing the workflow", async () => {
    const select = {options: [], add(o) { this.options.push(o); }};
    const text = {}, button = {};
    const dialog = {style:{}, querySelector: key => ({select, textarea:text, button}[key] ?? {}),
        addEventListener(){}, showModal(){}};
    const document = {createElement:()=>dialog, body:{append(){}}};
    let extension, copied;
    new Function("app","document","Option","navigator",source.slice(source.indexOf("const descriptions")))(
        {registerExtension:e=>extension=e}, document, class {constructor(value){this.value=value;}},
        {clipboard:{writeText:s=>copied=s}});
    class Node {
        widgets = [{name:"preset",value:"Anime"},{name:"instructions",value:"Mine"}];
        addWidget(type,name,value,callback,options) {
            assert.equal(options.serialize,false);
            this.open=callback;
        }
    }
    extension.beforeRegisterNodeDef(Node,{name:"YP_PromptRefiner",input:{required:{preset:[[],{yp_presets:presets}]}}});
    const node=new Node();
    node.onNodeCreated();
    node.open();
    assert.equal(text.value,presets.Anime);
    assert.equal(select.options.length,9);
    for(const [name,value] of Object.entries({...presets,Custom:"Mine"})){
        select.value=name;
        select.onchange();
        assert.equal(text.value,value);
        await button.onclick();
        assert.equal(copied,value);
    }
    node.inputs=[{name:"instructions",link:1}];
    select.onchange();
    assert.equal(text.value,"");
    assert.equal(button.disabled,true);
    assert.equal(node.widgets[0].value,"Anime");
    assert.equal(node.widgets[1].value,"Mine");
});
