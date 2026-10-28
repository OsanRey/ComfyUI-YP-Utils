const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/image_feed.js'), 'utf8');
const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function element() {
    return { handlers: {}, attrs: {}, classes: new Set(),
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute(name, value) { this.attrs[name] = value; },
        addEventListener(name, handler) { this.handlers[name] = handler; },
        append(child) { this.check = child; },
        querySelector(selector) { return selector === 'img' ? {} : this.check; } };
}
const href = 'http://localhost/view?type=output&subfolder=Save&filename=a.png';
const key = href => { const q = new URL(href).searchParams; return JSON.stringify([q.get('type'), q.get('subfolder'), q.get('filename')]); };
const context = { options: { confirmDelete: true }, URL, document: { baseURI: 'http://localhost/' }, element,
    fullscreen: true, galleryDragEntry: null, panel: { querySelectorAll: () => [] }, galleryDeleting: false, galleryMoving: false, gallerySelection: new Map(),
    draggableEntries: new WeakSet(), fileKey: key, refreshList() {},
    galleryDelete: {}, galleryStatus: {}, askGalleryDelete: async () => false,
    entries: [{ href }], galleryEntries: [{ href }], infoCache: new Map(), seenFiles: new Set([key(href)]),
    closeLightbox() {}, async loadGallery() {}, imageUrl: image => `http://localhost/view?type=${image.type}&subfolder=${image.subfolder}&filename=${image.filename}`,
};
vm.createContext(context);
vm.runInContext(extract('        function enableGalleryDrag(', '        function makeGalleryDropTarget(') +
    extract('        function makeGalleryDropTarget(', '        function askGalleryFilename(') +
    extract('        function updateGallerySelection()', '        function askGalleryDelete(') +
    extract('        async function deleteGalleryImages(', '        const galleryDelete ='), context);
const entry = { href, button: element() };
context.enableGalleryDrag(entry);
let prevented = false, stopped = false;
const click = { preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } };
entry.button.check.handlers.click(click);
assert.ok(prevented && stopped, 'selecting does not open the lightbox');
assert.equal(context.gallerySelection.size, 1);
context.enableGalleryDrag(entry);
assert.equal(entry.button.check.attrs['aria-checked'], 'true');
context.updateGallerySelection();
assert.equal(context.galleryDelete.hidden, false);
assert.equal(context.galleryDelete.textContent, 'Удалить (1)');
(async () => {
    let requests = 0;
    context.api = { async fetchApi() { requests++; return { ok: true, async json() {
        return { deleted: [{ filename: 'a.png', subfolder: 'Save' }], errors: [] };
    } }; } };
    await context.deleteGallerySelection();
    assert.equal(requests, 0, 'cancel never deletes');
    context.askGalleryDelete = async () => true;
    await context.deleteGallerySelection();
    assert.equal(requests, 1);
    assert.equal(context.entries.length, 0);
    assert.equal(context.galleryEntries.length, 0);
    assert.equal(context.gallerySelection.size, 0);
    assert.equal(context.seenFiles.size, 0);
    assert.equal(context.galleryDeleting, false);
    context.updateGallerySelection();
    assert.equal(context.galleryDelete.hidden, true);
    context.options.confirmDelete = false;
    context.askGalleryDelete = async () => { throw new Error('confirmation must be skipped'); };
    await context.deleteGalleryImages([href]);
    assert.equal(requests, 2, 'disabled setting skips confirmation for the shared deletion path');
    const otherHref = href.replace('a.png', 'other.png');
    context.gallerySelection.set(key(otherHref), otherHref);
    const dragEvent = { ...click, dataTransfer: { setData() {} } };
    entry.button.handlers.dragstart(dragEvent);
    assert.equal(context.galleryDelete.hidden, false);
    assert.equal(context.galleryDelete.textContent, 'Удалить (1)');
    entry.button.handlers.dragend();
    assert.equal(context.galleryDragEntry, null);
    context.gallerySelection.clear();
    entry.button.handlers.dragstart(dragEvent);
    assert.equal(context.galleryDelete.hidden, false, 'delete target appears even without selection');
    const target = element();
    context.makeGalleryDeleteTarget(target);
    target.handlers.dragover(dragEvent);
    assert.equal(dragEvent.dataTransfer.dropEffect, 'move');
    let dropped;
    context.deleteGalleryImages = hrefs => { dropped = [...hrefs]; };
    context.gallerySelection.set(key(otherHref), otherHref);
    target.handlers.drop(dragEvent);
    assert.deepEqual(dropped, [href], 'drop deletes only the dragged file');
    assert.equal(context.galleryDragEntry, null);
    assert.equal(context.gallerySelection.size, 1, 'other selections remain intact');
    context.gallerySelection.clear();
    context.updateGallerySelection();
    assert.equal(context.galleryDelete.hidden, true);
    dropped = null;
    target.handlers.drop(dragEvent);
    assert.equal(dropped, null, 'external drops cannot delete files');
    context.gallerySelection.set(key(href), href);
    context.gallerySelection.set(key(otherHref), otherHref);
    entry.button.handlers.dragstart(dragEvent);
    assert.equal(context.galleryDelete.textContent, 'Удалить (2)');
    target.handlers.drop(dragEvent);
    assert.deepEqual(dropped, [href, otherHref], 'dragging a selected image deletes the selected group');
    const folder = element();
    context.makeGalleryDropTarget(folder, () => 'Archive');
    let moved;
    context.moveGalleryImages = (hrefs, destination) => { moved = { hrefs: [...hrefs], destination }; };
    entry.button.handlers.dragstart(dragEvent);
    folder.handlers.drop(dragEvent);
    assert.deepEqual(moved, { hrefs: [href, otherHref], destination: 'Archive' });
    console.log('Gallery selection, group drag move/delete, confirmation and deletion state checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
