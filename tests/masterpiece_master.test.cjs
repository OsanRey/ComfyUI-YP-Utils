const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/masterpiece_master.js'), 'utf8').replace(/^\uFEFF/, '').replace(/^import .*;\s*/gm, '');
function element(tag) {
    return { tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, handlers: {}, attributes: {},
        append(...items) { this.children.push(...items); }, setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren(...items) { this.children = items; }, remove() { this.removed = true; },
        focus() {}, contains(item) { return item === this || this.children.includes(item); },
        querySelector() { return this.children[0]; },
        getBoundingClientRect() { return { right: 400, bottom: 100 }; }, offsetHeight: 120,
        addEventListener(name, handler) { this.handlers[name] = handler; } };
}
let bank = [{ id: 'base', name: 'Базовый', text: 'base tags,' }, { id: 'second', name: 'Второй', text: 'second tags,' }];
const timers = new Set();
let now = 0, holdSave = null;
const listeners = new Map();
const context = { Date: { now: () => now }, setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); },
    window: { innerWidth: 1000, innerHeight: 800 },
    document: { createElement: element, body: element('body'),
        addEventListener(name, fn) { listeners.set(name, fn); },
        removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); } },
    app: { registerExtension() {} }, api: {
    async fetchApi(url, options) {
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
            if (holdSave) { const hold = holdSave; holdSave = null; await hold; }
            return { ok: true, json: async () => ({ presets: bank, selected_id: selectedId }) };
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
    now += 700; for (const tick of timers) tick(); await flush();
    assert.equal(bank[1].text, 'second draft,');
    assert.equal(b.widgets[1].value, 'independent draft,', 'shared bank updates must not overwrite another node draft');
    await context.presetRequest();
    assert.equal(a.widgets[1].value, 'second draft,');
    const portable = node('Absent preset', 'portable tags,'); context.setupMasterpiece(portable); await flush();
    assert.equal(portable.widgets[1].value, 'portable tags,');
    assert.ok(portable.widgets[0].options.values.includes('Absent preset'));
    assert.equal(a.controls.children[2].children.length, 2, 'only add and more actions occupy the toolbar');
    assert.equal(a.controls.children[0].hidden, true, 'unlinked nodes retain their native selector without duplication');
    a.controls.children[2].children[1].handlers.click({ stopPropagation() {} });
    const menu = context.document.body.children.at(-1);
    assert.equal(menu.hidden, false);
    assert.equal(menu.children.length, 3, 'save retry, rename and delete stay in the overflow menu');
    assert.equal(listeners.size, 2);
    listeners.get('keydown')({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(menu.hidden, true);
    assert.equal(listeners.size, 0, 'menu dismissal releases global listeners');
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
    const selector = inner.controls.children[0];
    assert.equal(selector.hidden, false, 'linked preset has a selector inside the subgraph');
    assert.equal(selector.disabled, false);
    let outerChanges = 0;
    outerWidget.callback = () => outerChanges++;
    selector.value = 'Второй'; selector.handlers.change();
    assert.equal(outerWidget.value, 'Второй', 'inner selector writes through both subgraph boundaries');
    assert.equal(inner.widgets[1].value, 'second draft,');
    for (const tick of timers) tick();
    assert.equal(inner.widgets[1].value, 'second draft,', 'the outer value must not reset the inner selection');
    assert.equal(outerChanges, 1, 'upstream callback is notified once');
    outer.widgets = []; outer.inputs[0]._widget = outerWidget;
    selector.value = 'Базовый'; selector.handlers.change();
    assert.equal(outerWidget.value, 'Базовый', 'promoted slot widgets work without appearing in host.widgets');
    assert.equal(inner.widgets[1].value, 'nested workflow draft,');
    assert.ok(outerWidget.options.values.includes('Второй'), 'promoted dropdown must receive library choices');
    const stableChoices = outerWidget.options.values;
    let optionWrites = 0;
    outerWidget.options = new Proxy(outerWidget.options, {
        set(target, key, value) { optionWrites++; target[key] = value; return true; },
    });
    for (let i = 0; i < 20; i++) for (const tick of timers) tick();
    assert.equal(optionWrites, 0, 'idle polling must not invalidate sibling seed drafts or open dropdowns');
    assert.equal(outerWidget.options.values, stableChoices);
    bank.push({ id: 'new', name: 'Новый', text: '' });
    await context.presetRequest();
    for (const tick of timers) tick();
    assert.equal(optionWrites, 1, 'a changed library updates the promoted choices once');
    assert.ok(outerWidget.options.values.includes('Новый'));
    // Exercise the same actions as the actual toolbar. No real library is written.
    let answer = 'Черновик'; context.askMasterpiece = async () => answer;
    inner.controls.children[2].children[0].handlers.click({ stopPropagation() {} }); await flush();
    assert.equal(outerWidget.value, 'Черновик', 'creating inside the subgraph updates the promoted combo');
    assert.equal(inner.widgets[1].value, '', 'new profiles always start with empty tags');
    inner.controls.children[2].children[1].handlers.click({ stopPropagation() {} });
    const innerMenu = context.document.body.children.at(-1);
    answer = 'Переименован'; innerMenu.children[1].handlers.click({ stopPropagation() {} }); await flush();
    assert.equal(outerWidget.value, 'Переименован', 'renaming inside updates the promoted combo');
    for (const tick of timers) tick();
    assert.equal(selector.value, 'Переименован', 'polling must not revive the previous name');
    answer = true; innerMenu.children[2].handlers.click({ stopPropagation() {} }); await flush();
    assert.equal(outerWidget.value, bank[0].name, 'deleting selects a valid fallback outside the subgraph too');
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
    const blocked = node('Базовый', 'externally controlled');
    blocked.inputs = [{ name: 'preset_name', link: 1 }];
    blocked.graph = { links: { 1: { origin_id: 123 } }, getNodeById() { return { type: 'OtherNode' }; } };
    context.setupMasterpiece(blocked); await flush();
    assert.equal(blocked.controls.children[0].disabled, true, 'an arbitrary upstream node cannot be silently overridden');
    assert.equal(blocked.widgets[1].value, 'externally controlled');
    blocked._ypMasterpiece.dispose();
    const layout = node('Базовый', bank[0].text);
    layout.addDOMWidget = function(name, type, el, options) {
        const widget = { name, type, serialize: options.serialize, options };
        this.widgets.push(widget); return widget;
    };
    context.setupMasterpiece(layout); await flush();
    assert.deepEqual(layout.widgets.map(w => w.name), ['preset_name', 'yp_masterpiece_controls', 'quality_tags'],
        'compact controls precede the editor');
    assert.deepEqual(layout.widgets.filter(w => w.serialize !== false).map(w => w.name), ['preset_name', 'quality_tags'],
        'saved workflow values keep their original order');
    assert.equal(layout.widgets[1].options.getMinHeight(), 32);
    layout._ypMasterpiece.dispose();
    assert.equal(timers.size, 0);
    console.log('Masterpiece Master: switching, draft retention, saving, shared library and portable workflows passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
