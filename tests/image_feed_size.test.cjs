const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname, "../web/image_feed.js"), "utf8");
const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function element() {
    const handlers = {};
    return { append() {}, prepend() {}, addEventListener(name, fn, options) {
        handlers[name] = fn;
        if (name === "wheel") assert.equal(options.passive, false);
    }, dispatchEvent(event) { handlers[event.type]?.(event); } };
}
const saved = {};
const options = { size: 25, gallerySize: 25, sideSizes: { left: 35, right: 45 }, location: "bottom" };
const context = { galleryDeleting: false, galleryMoving: false, gallerySelection: new Map(), galleryFolder: "", galleryUp: {}, options, element, Event: class { constructor(type) { this.type = type; } },
    settings: element(), writeOption(key, value) { saved[key] = JSON.parse(JSON.stringify(value)); },
    refreshLayout() {}, refreshList() {}, trimEntries() {}, closeLightbox() {}, loadGallery() {},
    galleryStatus: {}, galleryRefresh: {}, galleryMore: {}, galleryOffset: null, galleryLoaded: true };
vm.createContext(context);
vm.runInContext(`let fullscreen = false; const initialSize = 25;
    ${extract('        function setOption(', '        function trimEntries(')}
    ${extract('        function numberSetting(', '        selectSetting("Положение"')}
    const sizeControl = numberSetting('', 'size', 10, 100, 'range');
    const sizeLabel = element();
    ${extract('        function updateSizeControl()', '        const hideOld')}
    ${extract('        function setGalleryOpen(', '        toolbar.append')}
    globalThis.slider = sizeControl.input; globalThis.label = sizeLabel;
`, context);
const run = code => vm.runInContext(code, context);
function wheel(deltaY) {
    let prevented = false, stopped = false;
    context.slider.dispatchEvent({ type: "wheel", deltaY,
        preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    assert.ok(prevented && stopped);
}
wheel(-120);
assert.equal(options.size, 26);
assert.equal(saved.sideSizes.bottom, 26);
run('setGalleryOpen(true)');
assert.equal(context.slider.value, '25');
wheel(-1);
assert.equal(options.gallerySize, 26);
assert.equal(saved.gallerySize, 26);
assert.match(context.label.textContent, /Размер галереи: 26%/);
run('setOption("location", "left")');
assert.equal(context.slider.value, '26');
assert.equal(options.sideSizes.left, 35);
run('setGalleryOpen(false)');
assert.equal(context.slider.value, '35');
wheel(120);
assert.equal(options.sideSizes.left, 34);
assert.equal(options.gallerySize, 26);
run('setOption("location", "right")');
assert.equal(context.slider.value, '45');
run('setOption("size", 100)'); wheel(-120);
assert.equal(options.size, 100);
run('setOption("size", 10)'); wheel(120);
assert.equal(options.size, 10);
run('setGalleryOpen(true)');
assert.equal(context.slider.value, '26');
console.log('Feed wheel size, boundaries and independent gallery/side settings passed.');
