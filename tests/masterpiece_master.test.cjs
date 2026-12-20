const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/masterpiece_master.js'), 'utf8').replace(/^\uFEFF/, '').replace(/^import .*;\s*/gm, '');
let bank = [{ id: 'base', name: 'Базовый', text: 'base tags,' }, { id: 'second', name: 'Второй', text: 'second tags,' }];
const timers = new Set();

const context = { setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); },
    window: { innerWidth: 1000, innerHeight: 800 },
    app: { registerExtension() {} }, api: {
    async fetchApi(url, options) {
        if(url==="/yp-utils/negative-presets"){
            assert.equal(options,undefined);
            return {ok:true,json:async()=>({presets:[{id:"neg1",name:"Второй",text:"blurry"}]})};
        }
        assert.equal(url,"/yp-utils/masterpiece-presets");
        if (options) {
            const data = JSON.parse(options.body);
            let selectedId = data.id;
            if (data.action === 'create') {
                selectedId = `new-${bank.length}`;
                bank.push({ id: selectedId, name: data.name, text: data.text });
            } else if (data.action === 'rename') {
                bank = bank.map(item => item.id === data.id ? { ...item, name: data.name } : item);
            } else if (data.action === 'delete') {
                bank = bank.filter(item => item.id !== data.id); selectedId = bank[0].id;
            } else {
                assert.equal(data.action, 'update');
                bank = bank.map(item => item.id === data.id ? { ...item, text: data.text } : item);
            }
            return { ok: true, json: async () => ({ presets: bank, selected_id: selectedId }) };
        }
        return { ok: true, json: async () => ({ presets: bank }) };
    },
} };
const catalog=fs.readFileSync(require('node:path').join(__dirname,'../web/quality_catalog.js'),'utf8');
context.qualityPresets=new Function(catalog.replaceAll("export ","")+"return qualityPresets;")();
context.qualityBuilder=(node,api)=>{
    node.builder=api;
    return {temporary:()=>node.temp,reset(){delete node.temp;},bind(){},configure(){},dispose(){},show(name,text){node.preview={name,text};}};
};
const negative=fs.readFileSync(require('node:path').join(__dirname,'../web/negative_catalog.js'),'utf8');
context.negativeCatalog=new Function(negative.replaceAll('export ','')+'return negativeCatalog;')();
vm.createContext(context);
const helpers=fs.readFileSync(require('node:path').join(__dirname,'../web/yp_input_widgets.js'),'utf8').replace(/^import .*;$/gm,'').replaceAll("export ","");
vm.runInContext(helpers+source+'\nthis.setupMasterpiece=setupQuality;this.setupNegative=setupNegative;', context);
function node(name, text) {
    return { properties: {}, widgets: [
        { name: 'preset_name', type: 'combo', value: name, options: { values: [name] } },
        { name: 'quality_tags', value: text, options: {} },
    ], setDirtyCanvas() {}, graph: { change() {} },
    addDOMWidget(name, type, el) { this.controls = el; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    const a = node('Базовый', 'workflow draft,');
    context.setupMasterpiece(a); await flush();
    assert.equal(a.widgets[1].value, 'workflow draft,', 'loading the bank must preserve workflow text');

    a.temp="only this run";
    assert.equal(a.widgets[1].serializeValue(),"only this run");
    assert.equal(a.widgets[1].value,"workflow draft,");
    assert.equal(a.builder.read().text,"workflow draft,");
    assert.ok(!JSON.stringify(a.properties).includes("only this run"));
    a.temp="";
    assert.equal(a.widgets[1].serializeValue(),"");
    a._ypMasterpiece.reconfigure();
    assert.equal(a.widgets[1].serializeValue(),"workflow draft,");
    const tick=()=>{ for(const fn of timers) fn(); };
    const manual=a.builder.read(), before=JSON.stringify(bank);
    const builtin=context.qualityPresets.find(p=>p.title==="Короткий набор");
    a.builder.apply(builtin.name,builtin.text,manual);
    tick();
    assert.equal(a.widgets[0].value,builtin.name);
    assert.equal(a.widgets[1].serializeValue(),builtin.text);
    assert.equal(a.preview.name,builtin.title);
    assert.throws(()=>a.builder.apply(manual.name,"stale",manual),/изменились/);
    const selector=a.widgets[0];
    assert.equal(selector.type,"combo");
    assert.deepEqual([...selector.options.values],[...bank.map(p=>p.name),builtin.name]);
    selector.value="Второй";
    selector.callback(selector.value);
    assert.equal(a.preview.text,"second tags,");
    assert.deepEqual([...selector.options.values],bank.map(p=>p.name));
    assert.equal(JSON.stringify(bank),before);
    a.builder.apply(manual.name,"graph only",a.builder.read());
    tick();await flush();
    assert.equal(a.preview.text,"graph only");
    assert.equal(JSON.stringify(bank),before);
    const mix={base:"graph only",ids:["builtin.Крылья"],added:["wing anatomy"]};
    a.builder.apply(manual.name,"graph only, wing anatomy, ",a.builder.read(),mix);
    a._ypMasterpiece.reconfigure();
    assert.equal(a.builder.read().mix.ids[0],"builtin.Крылья");
    a.builder.apply(manual.name,"graph only",a.builder.read());
    assert.equal(a.builder.read().mix,undefined);
    const b=node("Базовый","independent snapshot");
    context.setupMasterpiece(b);
    await a.builder.change("update",bank[0],{text:"saved"});
    assert.equal(bank[0].text,"saved");
    assert.equal(a.widgets[1].value,"graph only");
    assert.equal(b.widgets[1].value,"independent snapshot");
    const portable=node("Missing","portable tags");
    context.setupMasterpiece(portable);
    assert.ok(portable.widgets[0].options.values.includes("Missing"));
    assert.equal(portable.builder.read().text,"portable tags");
    const blocked=node("External","snapshot");
    blocked.inputs=[{name:"quality_tags",link:7}];
    blocked.graph={links:{7:{origin_id:2}}};
    context.setupMasterpiece(blocked);
    assert.throws(()=>blocked.builder.read(),/внешней/);
    const inner = node('Базовый', 'nested workflow draft,');
    const boundary = { id: 'preset-boundary' };
    const nestedGraph = { inputNode: { id: -10 }, inputs: [boundary],
        links: { 1: { origin_id: -10, origin_slot: 0 } }, nodes: [inner], change() {} };
    inner.graph = nestedGraph;
    inner.inputs = [{ name: 'preset_name', link: 1 }];
    const outerBoundary = { id: 'outer-preset' };
    const middle = { subgraph: nestedGraph, inputs: [{ name: 'profile', _subgraphSlot: boundary, link: 2 }] };
    const middleGraph = { inputNode: { id: -20 }, inputs: [outerBoundary], nodes: [middle],
        links: { 2: { origin_id: -20, origin_slot: 0 } } };
    middle.graph = middleGraph;
    const outerWidget = { name: 'outer_profile', value: 'Второй', options: {} };
    const outer = { subgraph: middleGraph, inputs: [{ name: 'outer_profile', _subgraphSlot: outerBoundary }], widgets: [outerWidget] };
    context.app.rootGraph = { nodes: [outer] };
    context.setupMasterpiece(inner); await flush();
    for (const tick of timers) tick();
    assert.equal(inner.widgets[1].value, 'second tags,', 'profile must resolve through two Subgraph boundaries');
    outerWidget.value = 'Базовый';
    for (const tick of timers) tick();
    assert.equal(inner.widgets[1].value, 'saved');

    const choices=outerWidget.options.values;
    for(let i=0;i<20;i++)tick();
    assert.equal(outerWidget.options.values,choices);
    const created=await inner.builder.create("Новый","new tags");
    inner.builder.apply(created.name,created.text,inner.builder.read());
    assert.equal(outerWidget.value,"Новый");
    await inner.builder.change("rename",created,{name:"Переименован"});
    assert.equal(outerWidget.value,"Переименован");
    await inner.builder.change("delete",bank.at(-1),{});
    assert.equal(inner.builder.read().text,"new tags");
    const neg=node("Без негатива","");
    neg.widgets[1].name="negative_tags";
    context.setupNegative(neg);
    await flush();
    assert.deepEqual([...neg.widgets[0].options.values],["Без негатива","Второй"]);
    neg.widgets[0].value="Второй";
    neg.widgets[0].callback("Второй");
    assert.equal(neg.widgets[1].value,"blurry");
    assert.equal(a.builder.library()[1].text,"second tags,");
    assert.equal(neg.preview.text,"blurry");
    neg.temp="temporary";
    assert.equal(neg.widgets[1].serializeValue(),"temporary");
    neg.widgets[0].value="Без негатива";
    tick();
    assert.equal(neg.widgets[1].serializeValue(),"");
    assert.equal(neg.builder.library()[0].text,"blurry");
    for(const n of [a,b,portable,inner,blocked,neg]) n._ypMasterpiece.dispose();
    assert.equal(timers.size,0);
})().catch(error=>{console.error(error);process.exitCode=1;});
