const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../web/image_feed.js"), "utf8");
const context = {};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf("function parseImageMetadata"), source.indexOf("function addStyles")), context);
context.raw = '{"1":{"class_type":"KSampler","inputs":{"seed":42,"steps":24},"_is_changed":[NaN,Infinity,-Infinity]},"2":{"class_type":"YP_Signal","inputs":{"port_map":"internal","channel":"image"}},"3":{"class_type":"YP_SignalControlPanel","inputs":{"channels":"internal"}},"4":{"class_type":"YP_StringFunctionPlus","inputs":{"prompt_1":"NaN Infinity -Infinity \\"quoted\\" <tag>","disabled_rows":"prompt_2","negative_rows":"prompt_1","__widget_state":"internal","clip":["5",0]}}}';
const parsed = vm.runInContext("parseImageMetadata(raw)", context);
assert.deepEqual(Array.from(parsed["1"]._is_changed), [null, null, null]);
assert.equal(parsed["4"].inputs.prompt_1, 'NaN Infinity -Infinity "quoted" <tag>');
const nodes = vm.runInContext("readablePromptNodes(parseImageMetadata(raw))", context);
assert.equal(nodes.length, 2);
assert.deepEqual(Array.from(nodes[0].fields, ([name]) => name), ["seed", "steps"]);
assert.deepEqual(Array.from(nodes[1].fields, ([name]) => name), ["prompt_1"]);
assert.equal(parsed["2"].inputs.port_map, "internal");
context.prompt = {
    sampler: { class_type: "UnknownSampler", inputs: { seed: 42, positive: ["encoder", 0] } },
    model: { class_type: "Loader", inputs: { model_name: "test.safetensors" } },
    encoder: { class_type: "CustomEncoder", inputs: { content: ["input", 0], clip: ["model", 0] } },
    input: { class_type: "ArbitraryNodeName", inputs: { user_words: "a forest", enabled: "on" } },
    standard: { class_type: "CLIPTextEncode", inputs: { text: "negative text" } },
    utility: { class_type: "YP_StringFunctionPlus", inputs: { prompt_count: 4, prompt_1: "positive text", separator: "comma" } },
};
const ordered = vm.runInContext("orderedInfoNodes(prompt)", context);
assert.deepEqual(Array.from(ordered.filter(node => node.section === "prompts"), node => node.id),
    ["input", "standard", "utility"]);
assert.equal(ordered[0].fields[0][0], "user_words");
assert.ok(ordered.filter(node => node.section === "parameters").some(node => node.id === "sampler"));
assert.ok(ordered.filter(node => node.section === "parameters").some(node => node.fields.some(([name]) => name === "prompt_count")));
assert.ok(!ordered.filter(node => node.section === "prompts").some(node => node.id === "model"));
console.log("PNG Info parsing and display filtering checks passed.");
