const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

test("toolbar and cleaner share one manual /free request", async () => {
    const calls = [], messages = [];
    const app = {
        registerExtension(ext) { this.extension = ext; },
        extensionManager: { toast: { add(message) { messages.push(message); } } },
    };
    const api = {
        async fetchApi(url, options) {
            calls.push([url, options.method, JSON.parse(options.body)]);
            return { ok: calls.length === 1, status: 503 };
        },
    };
    const source = fs.readFileSync(path.join(__dirname, "../web/free_vram.js"), "utf8");
    vm.runInNewContext(source.replace(/^import .*;$/gm, ""), { app, api });

    class Cleaner {
        addWidget(type, label, value, click, options) {
            assert.equal(type, "button");
            assert.equal(options.serialize, false);
            this.click = click;
        }
    }
    app.extension.beforeRegisterNodeDef(Cleaner, { name: "ConditionalCleanVRAM" });
    const node = new Cleaner();
    node.onNodeCreated();
    const toolbar = app.extension.actionBarButtons[0];
    await Promise.all([toolbar.onClick(), node.click()]);
    assert.deepEqual(calls, [["/free", "POST", { unload_models: true, free_memory: true }]]);
    assert.equal(messages[0].severity, "info");
    await node.click();
    assert.equal(messages[1].severity, "error");
    assert.match(messages[1].detail, /503/);
});
