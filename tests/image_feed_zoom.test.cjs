const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../web/image_feed.js"), "utf8");
const functions = source.slice(source.indexOf("        function renderZoom()"),
    source.indexOf("        function closeLightbox()"));
const handlers = source.slice(source.indexOf("        lightboxImage.draggable = false;"),
    source.indexOf('        document.addEventListener("keydown"'));
const listeners = new Map();
const image = { style: {}, addEventListener: (name, callback) => listeners.set(name, callback),
    setPointerCapture() {} };
const context = { lightboxImage: image, zoomPercent: {} };
vm.createContext(context);
vm.runInContext(`let zoom = 1, panX = 0, panY = 0, dragStart = null;
    ${functions}\n${handlers}`, context);
const state = () => vm.runInContext("({zoom, panX, panY})", context);
image.getBoundingClientRect = () => {
    const { zoom, panX, panY } = state();
    return { left: 500 + panX - 200 * zoom, top: 400 + panY - 300 * zoom,
        width: 400 * zoom, height: 600 * zoom };
};
const point = { clientX: 620, clientY: 250, preventDefault() {} };
listeners.get("wheel")({ ...point, deltaY: -100 });
let result = state();
assert.ok(Math.abs(500 + result.panX + 120 * result.zoom - 620) < 1e-9);
assert.ok(Math.abs(400 + result.panY - 150 * result.zoom - 250) < 1e-9);
listeners.get("wheel")({ ...point, deltaY: -100 });
result = state();
assert.ok(Math.abs(500 + result.panX + 120 * result.zoom - 620) < 1e-9);
assert.equal(image.draggable, false);
let prevented = false;
listeners.get("dragstart")({ preventDefault() { prevented = true; } });
assert.equal(prevented, true);
listeners.get("pointerdown")({ ...point, button: 0, pointerId: 1 });
listeners.get("pointermove")({ clientX: 690, clientY: 280, pointerId: 1 });
assert.ok(Math.abs(state().panX - result.panX - 70) < 1e-9);
assert.ok(Math.abs(state().panY - result.panY - 30) < 1e-9);
listeners.get("lostpointercapture")();
const stopped = state().panX;
listeners.get("pointermove")({ clientX: 800, clientY: 300, pointerId: 1 });
assert.equal(state().panX, stopped);
vm.runInContext("setZoom(1)", context);
assert.equal(state().panX, 0);
assert.equal(state().panY, 0);
console.log("Image feed cursor zoom and dragging checks passed.");
