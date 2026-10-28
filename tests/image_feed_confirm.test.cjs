const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/image_feed.js'), 'utf8');
const document = { activeElement: null };
function element(tag, className, textContent) {
    return { tag, className, textContent, children: [], handlers: {}, attrs: {},
        append(...children) { this.children.push(...children); },
        addEventListener(type, handler) { this.handlers[type] = handler; },
        setAttribute(name, value) { this.attrs[name] = value; },
        remove() { this.removed = true; }, focus() { document.activeElement = this; } };
}
const panel = element('div');
const context = { document, panel, element, button(label, action) {
    const button = element('button', '', label); button.addEventListener('click', action); return button;
} };
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('        function askGalleryDelete('), source.indexOf('        async function deleteGalleryImages(')), context);
const key = value => ({ key: value, preventDefault() {}, stopPropagation() {} });
(async () => {
    const prior = element('button'); prior.focus();
    let promise = context.askGalleryDelete(3);
    let overlay = panel.children.at(-1), dialog = overlay.children[0];
    assert.equal(dialog.attrs.role, 'dialog');
    assert.match(dialog.attrs['aria-label'], /3/);
    const [cancel, remove] = dialog.children[2].children;
    assert.equal(document.activeElement, cancel);
    overlay.handlers.keydown(key('Tab'));
    assert.equal(document.activeElement, remove);
    overlay.handlers.keydown(key('Escape'));
    assert.equal(await promise, false);
    assert.equal(overlay.removed, true);
    assert.equal(document.activeElement, prior);
    promise = context.askGalleryDelete(2);
    overlay = panel.children.at(-1);
    overlay.children[0].children[2].children[1].handlers.click();
    assert.equal(await promise, true);
    promise = context.askGalleryDelete(1);
    overlay = panel.children.at(-1);
    overlay.handlers.click({ target: overlay, stopPropagation() {} });
    assert.equal(await promise, false);
    console.log('Gallery UI confirmation, focus and cancel checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
