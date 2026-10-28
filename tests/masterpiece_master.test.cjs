const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/masterpiece_master.js'), 'utf8').replace(/^\uFEFF/, '').replace(/^import .*;\s*/gm, '');
function element(tag) {
    return { tagName: tag.toUpperCase(), children: [], style: {}, handlers: {},
        append(...items) { this.children.push(...items); }, setAttribute() {},
        addEventListener(name, handler) { this.handlers[name] = handler; } };
}
let bank = [{ id: 'base', name: 'Базовый', text: 'base tags,' }, { id: 'second', name: 'Второй', text: 'second tags,' }];
const timers = new Set();
let now = 0, holdSave = null;
const context = { Date: { now: () => now }, setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); }, document: { createElement: element }, app: { registerExtension() {} }, api: {
    async fetchApi(url, options) {
        if (options) {
            const data = JSON.parse(options.body);
            assert.equal(data.action, 'update');
            bank = bank.map(item => item.id === data.id ? { ...item, text: data.text } : item);
            if (holdSave) { const hold = holdSave; holdSave = null; await hold; }
            return { ok: true, json: async () => ({ presets: bank, selected_id: data.id }) };
        }
        return { ok: true, json: async () => ({ presets: bank }) };
    },
} };
vm.createContext(context); vm.runInContext(source, context);
function node(name, text) {
    return { properties: {}, widgets: [
        { name: 'preset_name', value: name, options: { values: [name] } },
        { name: 'quality_tags', value: text, options: {} },
    ], setDirtyCanvas() {}, graph: { change() {} },
    addDOMWidget(name, type, el) { this.controls = el; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    const a = node('Базовый', 'workflow draft,');
    context.setupMasterpiece(a); await flush();
    assert.equal(a.widgets[1].value, 'workflow draft,', 'loading the bank must preserve workflow text');
    a._ypMasterpiece.choose('Второй'); assert.equal(a.widgets[1].value, 'second tags,');
    a.widgets[1].value = 'second draft,'; a.widgets[1].callback();
    a._ypMasterpiece.choose('Базовый'); assert.equal(a.widgets[1].value, 'workflow draft,');
    a._ypMasterpiece.choose('Второй'); assert.equal(a.widgets[1].value, 'second draft,');
    a.widgets[0].value = 'Базовый';
    for (const tick of timers) tick();
    assert.equal(a.widgets[1].value, 'workflow draft,', 'Vue dropdown value assignment must switch tag text without a callback');
    a.widgets[1].value = 'base edited without callback,';
    for (const tick of timers) tick();
    a.widgets[0].value = 'Второй';
    for (const tick of timers) tick();
    assert.equal(a.widgets[1].value, 'second draft,');
    a.widgets[0].value = 'Базовый';
    for (const tick of timers) tick();
    assert.equal(a.widgets[1].value, 'base edited without callback,');
    a._ypMasterpiece.choose('Второй');
    const b = node('Второй', 'independent draft,'); context.setupMasterpiece(b); await flush();
    a.controls.children[0].children[0].handlers.click({ stopPropagation() {} }); await flush();
    assert.equal(bank[1].text, 'second draft,');
    assert.equal(b.widgets[1].value, 'independent draft,', 'shared bank updates must not overwrite another node draft');
    await context.presetRequest();
    assert.equal(a.widgets[1].value, 'second draft,');
    const portable = node('Absent preset', 'portable tags,'); context.setupMasterpiece(portable); await flush();
    assert.equal(portable.widgets[1].value, 'portable tags,');
    assert.ok(portable.widgets[0].options.values.includes('Absent preset'));
    assert.equal(a.controls.children[0].children.length, 4);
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
    assert.equal(inner.widgets[1].value, 'second draft,', 'profile must resolve through two Subgraph boundaries');
    outerWidget.value = 'Базовый';
    for (const tick of timers) tick();
    assert.equal(inner.widgets[1].value, 'nested workflow draft,');
    assert.ok(outerWidget.options.values.includes('Второй'), 'promoted dropdown must receive library choices');
    inner._ypMasterpiece.dispose();
    a._ypMasterpiece.dispose(); b._ypMasterpiece.dispose(); portable._ypMasterpiece.dispose();
    assert.equal(timers.size, 0, 'removed nodes must release value observers');
    await flush();
    const auto = node('Базовый', bank[0].text);
    context.setupMasterpiece(auto); await flush();
    auto.widgets[1].value = 'auto saved base,';
    for (const tick of timers) tick();
    now += 700;
    for (const tick of timers) tick();
    await flush();
    assert.equal(bank[0].text, 'auto saved base,', 'editing without callbacks must autosave after the debounce');
    let release;
    holdSave = new Promise(resolve => { release = resolve; });
    auto.widgets[1].value = 'save in flight,'; auto.widgets[1].callback();
    auto._ypMasterpiece.choose('Второй');
    auto.widgets[1].value = 'other profile edited,'; auto.widgets[1].callback();
    release(); await flush();
    assert.equal(bank[0].text, 'save in flight,', 'switching must flush the outgoing profile');
    assert.equal(bank[1].text, 'other profile edited,', 'edits during an in-flight save must belong to the newly selected profile');
    assert.equal(auto.widgets[1].value, 'other profile edited,', 'save completion must not replace current text');
    auto._ypMasterpiece.dispose();
    assert.equal(timers.size, 0);
    console.log('Masterpiece Master: switching, draft retention, saving, shared library and portable workflows passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
