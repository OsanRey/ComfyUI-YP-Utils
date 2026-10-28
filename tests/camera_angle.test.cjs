const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
class Element {
    constructor() { this.style = {}; this.children = []; this.events = {}; this.attributes = {}; }
    append(...children) { this.children.push(...children); }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, callback) { this.events[name] = callback; }
    querySelector() { return this.sight ??= new Element(); }
    querySelectorAll() { return this.labels ??= [new Element(), new Element(), new Element(), new Element()]; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 220, height: 220, right: 220, bottom: 220 }; }
    setPointerCapture() {}
}
let extension;
const context = {document: {createElement: () => new Element(), createElementNS: () => new Element()},
    app: {registerExtension: value => extension = value},
    queueMicrotask: fn => fn(), requestAnimationFrame: fn => fn(), setTimeout() {}};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../web/camera_angle.js"), "utf8")
    .replace(/^import .*;\r?\n/, ""), context);
const values = { enabled: "on", text_style: "prompt", x_pos: 0, y_pos: 0, strength: 1,
    shot_type: "none", tilt: "none", custom_text: "", camera_mode: "orbit",
    azimuth: 0, elevation: 0, distance: .55 };
const node = {widgets: Object.entries(values).map(([name, value]) => ({name, value})),
    addDOMWidget() { return {}; }};
const widget = name => node.widgets.find(w => w.name === name);
const record = context.createPadWidget(node);
const point = (x, y) => record.pad.events.pointerdown({button: 0, pointerId: 1,
    clientX: x, clientY: y, preventDefault() {}, stopPropagation() {}});
point(198, 110);
assert.equal(widget("azimuth").value, 90);
assert.equal(widget("distance").value, 1);
assert.equal(record.text.value, "profile view from the left, eye level");
widget("shot_type").value = "auto";
record.update();
assert.equal(record.text.value, "profile view from the left, eye level, wide shot");
widget("shot_type").value = "none";
point(110, 22);
assert.equal(Math.abs(widget("azimuth").value), 180);
assert.match(record.text.value, /^back view/);
point(110, 110);
assert.equal(widget("distance").value, .15);
assert.equal(Math.abs(widget("azimuth").value), 180, "Center keeps the last camera direction");
const slider = record.root.children[2].children[0].children[1];
slider.value = "90";
slider.events.input();
assert.equal(widget("elevation").value, 90);
assert.match(record.text.value, /bird's-eye view/);
const previousAngle = widget("azimuth").value;
const previousDistance = widget("distance").value;
record.root.children[2].children[0].children[0].events.click({preventDefault() {}, stopPropagation() {}});
assert.equal(widget("elevation").value, 0);
assert.equal(slider.value, "0");
assert.equal(widget("azimuth").value, previousAngle);
assert.equal(widget("distance").value, previousDistance);
record.pad.events.dblclick();
assert.equal(widget("azimuth").value, 0);
assert.equal(widget("elevation").value, 0);
assert.equal(widget("distance").value, .55);
const diagram = record.pad.children[2];
const radiusBefore = widget("distance").value;
diagram.labels[0].events.click({stopPropagation() {}});
assert.equal(widget("azimuth").value, 180);
assert.equal(widget("distance").value, radiusBefore);
assert.equal(widget("elevation").value, 0);
diagram.labels[1].events.keydown({key: "Enter", preventDefault() {}, stopPropagation() {}});
assert.equal(widget("azimuth").value, 0);
assert.equal(diagram.labels[1].attributes["aria-pressed"], "true");
widget("enabled").value = "off";
record.update();
point(198, 110);
assert.equal(widget("azimuth").value, 0);
assert.equal(record.text.value, "(disabled)");
function Node() {}
extension.beforeRegisterNodeDef(Node, {name: "YP_CameraAngle"});
Node.prototype.onConfigure.call(node, {widgets_values: Object.values(values).slice(0, 8).concat(null)});
assert.equal(widget("camera_mode").value, "orbit");
assert.equal(context.migrateCameraValues(["on", "natural", 1, "none", "none", "", 0, 0, .55, "on"]), null);
assert.equal(widget("tilt").label, "composition");
assert.match(widget("tilt").tooltip, /Не добавлять/);
widget("tilt").value = "dutch angle";
record.update();
assert.match(widget("tilt").tooltip, /Голландский угол/);
assert.match(record.root.children[5].textContent, /Голландский угол/);
assert.equal(record.root.children[2].children.length, 3, "Height, viewpoint, compact presets");
widget("tilt").value = "negative space";
record.update();
assert.match(record.root.children[5].textContent, /небольшую часть кадра/);
widget("tilt").value = "none";
widget("shot_type").value = "none";
record.update();
assert.equal(record.root.children[5].style.display, "none");
Node.prototype.onConfigure.call(node, {widgets_values: Object.values(values)});
// In ComfyUI the original configure sets the widgets before our hook runs.
widget("camera_mode").value = "orbit";
Node.prototype.onConfigure.call(node, {widgets_values: Object.values(values)});
assert.equal(widget("camera_mode").value, "orbit");
console.log("Camera Angle pointer, elevation, reset and migration checks passed");
const oldOrbit = ["on", "prompt", 0, 0, 1.2, "cowboy shot", "dutch angle", "warm light", "orbit", -45, 25, .7, "off"];
const migrated = context.migrateCameraValues(oldOrbit);
assert.equal(migrated.azimuth, -45);
assert.equal(migrated.elevation, 25);
assert.equal(migrated.viewpoint, "off");
assert.equal(migrated.custom_text, "warm light");
assert.equal(context.migrateCameraValues(["on", "natural", .5, -.2, 1, "none", "none", "", "legacy"]).azimuth, 45);
assert.equal(context.migrateCameraValues(["on", .5, -.2, 1, "none", "none", ""]).elevation, -18);
for (const method of ["slight tilt", "strong tilt", "clockwise tilt", "counterclockwise tilt", "upside-down"]) {
    widget("tilt").value = method; record.update();
    assert.notEqual(widget("tilt").tooltip, "Выбранный приём.");
}
widget("enabled").value = "on";
record.pad.events.pointerdown({button: 0, pointerId: 2, clientX: 160, clientY: 180, shiftKey: true, preventDefault() {}, stopPropagation() {}});
assert.equal(widget("azimuth").value, 45);
const preset = record.root.children[2].children[2];
preset.value = "Портрет ¾"; preset.events.change();
assert.equal(widget("shot_type").value, "headshot");
assert.equal(widget("azimuth").value, 45);
