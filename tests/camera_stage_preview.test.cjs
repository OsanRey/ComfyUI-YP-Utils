const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/camera_stage.js'), 'utf8').replace(/^import .*;\r?\n/gm, '');
const timers = [];
const context = vm.createContext({
    app: { registerExtension() {} },
    setTimeout(fn) { const timer = { fn, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cancelled = true; },
});
vm.runInContext(source, context);
const makePump = vm.runInContext('createPreviewPump', context);
async function tick() {
    const timer = timers.shift();
    assert.ok(timer, 'a frame is scheduled');
    if (!timer.cancelled) timer.fn();
    await Promise.resolve();
}
(async () => {
    let state = 0, finish;
    const frames = [], displayed = [];
    const pump = makePump(async () => {
        const snapshot = state;
        frames.push(snapshot);
        await new Promise(resolve => { finish = resolve; });
        displayed.push(snapshot);
    });
    pump.request(); await tick();
    for (state = 1; state <= 50; state++) pump.request();
    assert.deepEqual(frames, [0], 'only one request in flight');
    finish(); await new Promise(setImmediate);
    assert.deepEqual(displayed, [0], 'completed frame displays while movement continues');
    await tick();
    assert.deepEqual(frames, [0, 51], 'next request takes latest position, not a backlog');
    state = 70; pump.request();
    finish(); await new Promise(setImmediate);
    await tick();
    assert.deepEqual(frames, [0, 51, 70], 'final pointer position is rendered');
    pump.request(); pump.dispose(); finish();
    await new Promise(setImmediate);
    assert.equal(timers.length, 0, 'removal stops queued renders');
    pump.request(); assert.equal(timers.length, 0);
    console.log('Camera Stage preview: live updates, coalescing, final state and disposal OK');
})().catch(error => { console.error(error); process.exitCode = 1; });

