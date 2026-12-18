const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/execution_progress.js'), 'utf8').replace(/^import .*;\s*/gm, '');
let extension, clock = 0;
const context = { app: { registerExtension(ext) { extension = ext; } }, api: {}, performance: { now: () => clock } };
vm.createContext(context);
vm.runInContext(source + '\nglobalThis.Run = SegmentedExecution;', context);
const output = {
    '1': { class_type: 'Load', inputs: {} },
    '20:2': { class_type: 'Sampler', inputs: { model: ['1', 0] } },
    '20:30:3': { class_type: 'Decode', inputs: { latent: ['20:2', 0] } },
    '4': { class_type: 'Save', inputs: { image: ['20:30:3', 0] } },
    '99': { class_type: 'Unused', inputs: {} },
};
const spec = { output, definitions: { Save: { output_node: true } } };
const timings = { 'Load:1': 1, 'Sampler:20:2': 10, 'Decode:20:30:3': 3, 'Save:4': 1 };
const run = new context.Run(spec, timings);
assert.equal(run.nodes.size, 4, 'unconnected nodes do not inflate execution plan');
run.finish('1', true);
run.start('20:2'); clock = 1000;
run.update('20:2', 5, 10);
assert.equal(run.nodes.get('20:2').progress, .5);
const inner = { nodes: [] }, nested = { nodes: [] };
const root = { nodes: [{ id: 20, subgraph: inner }] };
inner.nodes.push({ id: 30, subgraph: nested });
assert.deepEqual([...context.graphPrefixes(root, nested)], ['20:30:']);
const top = run.groups(['']);
assert.equal(top.find(g => g.key === '20').nodes.length, 2, 'root shows a single aggregate Subgraph segment');
const inside = run.groups(['20:']);
assert.equal(inside.find(g => g.key === '2').nodes.length, 1);
assert.equal(inside.find(g => g.key === '30').nodes.length, 1);
assert.ok(inside.find(g => g.key === '__outside'));
assert.ok(Math.abs(top.reduce((s,g)=>s+g.complete,0) - inside.reduce((s,g)=>s+g.complete,0)) < 1e-9);
run.finish('20:2');
assert.equal(timings['Sampler:20:2'], 10, 'past timings no longer distort node completion');
run.stop('success'); assert.equal(run.progress, 1);
assert.equal(run.nodes.get('1').state, 'cached');
for (const state of ['error', 'interrupted']) {
    const failed = new context.Run(spec, {}); failed.start('20:2'); failed.update('20:2', 2, 10); failed.stop(state);
    assert.ok(failed.progress < 1); assert.equal(failed.state, state);
}
// Total progress is node completion, independent of historical duration guesses.
const countOutput = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(i), { class_type: 'Node', inputs: {} }]));
const counted = new context.Run({ output: countOutput }, { 'Node:6': 100000 });
for (let i = 0; i < 6; i++) counted.finish(String(i), i < 3);
counted.update('6', 73, 100);
assert.ok(Math.abs(counted.progress - (6 + .73) / 13) < 1e-9);
assert.equal(Math.floor(counted.progress * 100), 51, '73% on the active node must not turn into 9% due to old timing weights');
for (let i = 6; i < 13; i++) counted.finish(String(i));
assert.equal(counted.progress, .99, '100% is reserved for execution_success');
counted.stop('success'); assert.equal(counted.progress, 1);
// The accepted server prompt removes disabled Signal branches; late frontend replies cannot add them back.
const submitted = { ...output, off: { class_type: 'Sampler', inputs: {} },
    offSave: { class_type: 'Save', inputs: { image: ['off', 0] } } };
const accepted = new context.Run({ ...spec, output: submitted }, timings);
assert.equal(accepted.nodes.size, 6);
accepted.finish('1', true); accepted.update('20:2', 73, 100);
accepted.addPlan(spec, true);
assert.equal(accepted.nodes.size, 4);
assert.ok(Math.abs(accepted.progress - 1.73 / 4) < 1e-9);
accepted.addPlan({ ...spec, output: submitted });
assert.equal(accepted.nodes.size, 4, 'late submit result must not restore disabled branches');
// The compact UI always names the active leaf, even while viewing the root graph.
const leaf = { title: 'VAE Decode' };
const nestedGraph = { getNodeById: id => id === '3' ? leaf : null };
const innerGraph = { getNodeById: id => id === '30' ? { title: 'Nested Subgraph', subgraph: nestedGraph } : null };
const rootGraph = { getNodeById: id => id === '20' ? { title: 'New Subgraph', subgraph: innerGraph } : null };
const activeRun = new context.Run(spec, {});
activeRun.update('20:30:3', 4, 10);
assert.equal(context.activeExecutionLabel(activeRun, rootGraph), 'VAE Decode · 40%');
activeRun.stop('interrupted');
assert.equal(context.activeExecutionLabel(activeRun, rootGraph), 'Выполнение остановлено');
const compact = context.progressBarBounds({ left: 64, right: 2000, width: 1936, top: 98 },
    { left: 1300, right: 1990, width: 690, height: 48, bottom: 156 });
assert.ok(compact.width <= 520 && compact.width < 690);
assert.equal(compact.left + compact.width, 1990);
assert.equal(compact.height, 24);
// Coalescing flushes once when either the frame or fallback timer wins.
for (const winner of ['frame', 'timer']) {
    let frame, timer, applied = 0;
    const scheduler = context.createProgressScheduler(() => applied++, {
        requestAnimationFrame(fn) { frame = fn; return 1; }, cancelAnimationFrame() {},
        setTimeout(fn, delay) { assert.equal(delay, 250); timer = fn; return 2; }, clearTimeout() {},
    });
    scheduler.push(); scheduler.push();
    assert.equal(applied, 0);
    (winner === 'frame' ? frame : timer)();
    (winner === 'frame' ? timer : frame)();
    assert.equal(applied, 1);
    scheduler.push(); scheduler.cancel(); timer(); frame(); assert.equal(applied, 1);
}
// Setup/event integration: native ComfyUI dispatches executing as string or null.
const events = {}, stored = new Map();
function element() { return { children: [], style: { setProperty() {} }, dataset: {}, attrs: {}, hidden: false,
    classList: { add() {}, remove() {} }, setAttribute(k,v) { this.attrs[k]=v; },
    append(...els) { this.children.push(...els); }, replaceChildren(...els) { this.children=els; } }; }
const panel = { getBoundingClientRect: () => ({ left: 64, top: 98, bottom: 712, width: 1208, height: 614 }) };
context.document = { title: 'Test workflow - ComfyUI', createElement: element, head: element(), body: element(), querySelector: () => panel, querySelectorAll: () => [] };
// HTMLDocument.title collapses ASCII whitespace even when the setter kept it.
let tabTitle = context.document.title, writes = 0, onTitleChange;
Object.defineProperty(context.document, 'title', {
    get: () => tabTitle.replace(/[\t\n\f\r ]+/g, ' ').trim(),
    set(value) { tabTitle = value; writes++; },
});
context.MutationObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) { if (target === panel) onTitleChange = this.callback; }
};
context.localStorage = { getItem: () => null, setItem(k,v) { stored.set(k,v); } };
context.requestAnimationFrame = fn => fn(); context.cancelAnimationFrame = () => {};
context.setTimeout = setTimeout; context.clearTimeout = clearTimeout; context.setInterval = () => 1; context.window = { addEventListener() {} };
context.app.ui = { settings: { addSetting() {}, getSettingValue: () => true } };
context.api.getNodeDefs = async () => spec.definitions;
context.api.queuePrompt = async () => ({ prompt_id: 'job' });
context.api.addEventListener = (name, fn) => { events[name]=fn; };
(async () => {
    await extension.setup();
    await context.api.queuePrompt(0, { output });
    const send = (name, detail) => events[name]({ detail });
    send('execution_start', { prompt_id: 'job' });
    send('execution_cached', { prompt_id: 'job', nodes: ['1'] });
    context.app.rootGraph = { getNodeById: () => ({ subgraph: {
        getNodeById: () => ({ title: '01  Введите промпт • Krea' }),
    } }) };
    send('executing', '20:2');
    assert.match(context.document.title, /01 Введите промпт • Krea/);
    const before = writes;
    onTitleChange?.();
    assert.equal(writes, before, 'title observer must not trigger another title mutation');
    delete context.app.rootGraph;
    send('executing', '20:2');
    send('progress', { prompt_id: 'job', node: '20:2', value: 3, max: 10 });
    assert.match(context.document.body.children[0].attrs['aria-valuetext'], /Sampler · 30%/);
    assert.match(context.document.title, /\[30%\] Sampler/);
    const activeFill = context.document.body.children[0].children[0].children[0];
    assert.equal(activeFill.style.width, '30%', 'fill follows the active node, not the overall percentage');
    send('progress', { prompt_id: 'job', node: '20:2', value: 8, max: 10 });
    assert.equal(activeFill.style.width, '80%');
    assert.equal(context.document.body.children[0].attrs['aria-valuenow'], '80');
    send('progress_state', { prompt_id: 'job', nodes: { '20:2': { state: 'finished', value: 10, max: 10 } } });
    send('executing', null);
    send('execution_success', { prompt_id: 'job' });
    const bar = context.document.body.children[0];
    assert.equal(bar.attrs['aria-valuenow'], '100');
    assert.equal(bar.dataset.state, 'success');
    assert.equal(bar.children[0].children[0].style.width, '100%');
    assert.equal(context.document.title, 'Test workflow - ComfyUI');
    assert.equal(stored.size, 0);
    // A hidden tab with suspended animation frames must still update its title immediately.
    let hiddenTimer;
    context.requestAnimationFrame = () => 10;
    context.setTimeout = fn => { hiddenTimer = fn; return 20; };
    context.clearTimeout = () => {};
    await context.api.queuePrompt(0, { output });
    send('execution_start', { prompt_id: 'job' });
    send('executing', '20:2');
    send('progress', { prompt_id: 'job', node: '20:2', value: 7, max: 10 });
    assert.match(context.document.title, /\[70%\] Sampler/);
    assert.equal(bar.dataset.state, 'success', 'no animation frame has rendered the new run yet');
    hiddenTimer();
    assert.equal(bar.dataset.state, 'running');
    assert.match(bar.attrs['aria-valuetext'], /Sampler · 70%/);
    assert.equal(bar.children[0].children[0].style.width, '70%');
    send('execution_interrupted', { prompt_id: 'job' });
    assert.equal(context.document.title, 'Test workflow - ComfyUI');
    console.log('Compact progress: node count, server-pruned branches, cache, nested labels and ComfyUI events passed.');
})().catch(error => { console.error(error); process.exitCode=1; });
