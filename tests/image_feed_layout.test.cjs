const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../web/image_feed.js"), "utf8");
const decorations = source.slice(source.indexOf("        function updateCanvasDecorations()"),
    source.indexOf("        function updateImageViewport()"));
const layout = source.slice(source.indexOf("        function refreshLayout()"),
    source.indexOf("        function refreshList()"));
const style = () => ({
    values: new Map(),
    setProperty(key, value) { this.values.set(key, value); },
    removeProperty(key) { this.values.delete(key); },
    getPropertyValue(key) { return this.values.get(key); },
});
const classList = () => ({ contains: () => true, toggle() {}, remove() {} });
let bounds = { left: 63, top: 94, right: 1276, bottom: 716, width: 1213, height: 622 };
const graph = { style: style(), classList: classList(),
    getBoundingClientRect: () => bounds, querySelector: () => null };
const panel = { style: style(), classList: classList(), dataset: {},
    getBoundingClientRect: () => bounds };
const body = { style: style(), classList: classList() };
const options = { size: 25, location: "right", visible: true };
const context = {
    innerWidth: 1280, innerHeight: 720, panel, options,
    document: { body, querySelector: (selector) => selector === ".graph-canvas-container"
        ? { getBoundingClientRect: () => ({ top: 94 }) } : graph },
    app: {}, controls: { getBoundingClientRect: () => ({ height: 33 }) },
    list: { hidden: false, getBoundingClientRect: () => ({ width: 150, height: 550 }) },
    toggle: { style: style() }, requestAnimationFrame: (callback) => callback(),
    updateImageViewport() {},
};
vm.createContext(context);
vm.runInContext(`let fullscreen = false, decoratedGraphPanel = null, adjustedFpsCanvas = null;
    let originalFpsY = null, imageSizeKey = null, imageSizePx = 80, graphTopKey = null, graphTop = 0;
    ${decorations}\n${layout}`, context);
const refresh = () => vm.runInContext("refreshLayout()", context);
refresh();
const imageHeight = panel.style.getPropertyValue("--yp-feed-image-height");
assert.equal(body.style.getPropertyValue("--yp-feed-notification-right"), "186px");

// Queue banners / progress temporarily increase topmenu height.
bounds = { ...bounds, top: 190, height: 526 };
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-top"), "190px");
assert.equal(panel.style.getPropertyValue("--yp-feed-area-height"), "526px");
assert.notEqual(panel.style.getPropertyValue("--yp-feed-image-height"), imageHeight);
options.location = "left";
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-top"), "190px");
assert.equal(body.style.getPropertyValue("--yp-feed-notification-right"), "24px");

// Real sidebar / bottom-panel changes must still resize available space.
options.location = "right";
bounds = { ...bounds, right: 960, width: 897, bottom: 500, height: 310 };
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-area-width"), "897px");
assert.equal(panel.style.getPropertyValue("--yp-feed-area-height"), "310px");
assert.equal(body.style.getPropertyValue("--yp-feed-notification-right"), "502px");
context.list.hidden = true;
refresh();
assert.equal(body.style.getPropertyValue("--yp-feed-notification-right"), "340px");

// Queue splitter enters a temporary lower position, then closes without window resize.
bounds = { ...bounds, top: 420, bottom: 716, height: 296 };
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-top"), "420px");
bounds = { ...bounds, top: 94, bottom: 716, height: 622 };
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-top"), "94px");
assert.equal(panel.style.getPropertyValue("--yp-feed-area-height"), "622px");
assert.equal(panel.style.getPropertyValue("--yp-feed-image-height"), imageHeight);
// Starting the gallery or changing size while Queue is open must not freeze small thumbnails.
vm.runInContext("fullscreen = true", context);
options.gallerySize = 30;
bounds = { ...bounds, top: 420, height: 296 };
refresh();
bounds = { ...bounds, top: 94, height: 622 };
refresh();
assert.equal(parseFloat(panel.style.getPropertyValue("--yp-feed-size")), 622 * .3);
vm.runInContext("fullscreen = false", context);
// A browser resize establishes a new vertical anchor and thumbnail size.
context.innerHeight = 900;
bounds = { ...bounds, top: 100, bottom: 896, height: 796 };
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-top"), "100px");
assert.notEqual(panel.style.getPropertyValue("--yp-feed-image-height"), imageHeight);
// A 330px image row must pack three folders in a single column, not spill the third.
options.gallerySize = 100 * (330 + 24) / 796;
vm.runInContext("fullscreen = true", context);
refresh();
assert.equal(panel.style.getPropertyValue("--yp-feed-folder-rows"), "3");
console.log("Image feed layout and compact folder packing checks passed.");
