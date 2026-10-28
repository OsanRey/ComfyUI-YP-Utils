const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/image_feed.js'), 'utf8');
let saved, observer, resize;
function element(tag, className) {
    return { tag, className, children: [], handlers: {}, hidden: false,
        style: { removeProperty(name) { delete this[name]; } },
        append(...items) { this.children.push(...items); },
        setAttribute() {}, setPointerCapture() {},
        addEventListener(name, handler) { this.handlers[name] = handler; },
        getBoundingClientRect() { return { left: parseFloat(this.style.left ?? 600), top: parseFloat(this.style.top ?? 500), width: 248, height: 44 }; } };
}
const context = { element, options: { galleryButtonPositions: {} }, innerWidth: 1000, innerHeight: 700,
    writeOption(key, value) { saved = JSON.parse(JSON.stringify(value)); },
    MutationObserver: class { constructor(callback) { observer = callback; } observe() {} },
    requestAnimationFrame(callback) { callback(); }, window: { addEventListener(name, callback) { resize = callback; } } };
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('        function makeFloatingGalleryButton('), source.indexOf('        const galleryDelete =')), context);
const target = { hidden: false };
const floating = context.makeFloatingGalleryButton(target, 'back');
const handle = floating.children[0];
const event = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
handle.handlers.pointerdown(event(610, 510));
handle.handlers.pointermove(event(110, 210));
assert.equal(floating.style.left, '100px');
assert.equal(floating.style.top, '200px');
handle.handlers.pointerup(event(110, 210));
assert.ok(saved.back.x > 0 && saved.back.y > 0);
assert.equal(floating.children[1], target, 'original action and file drop target remain intact');
target.hidden = true; observer(); assert.equal(floating.hidden, true);
target.hidden = false; observer(); assert.equal(floating.hidden, false);
context.innerWidth = 400; context.innerHeight = 300; resize();
assert.ok(parseFloat(floating.style.left) + 248 <= 392);
assert.ok(parseFloat(floating.style.top) + 44 <= 292);
handle.handlers.dblclick(event(0, 0));
assert.equal(saved.back, undefined);
assert.equal(floating.style.position, undefined);
console.log('Floating gallery buttons: drag, persistence, visibility, resize and reset passed.');
