const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../web/image_feed.js'), 'utf8');
const functions = source.slice(source.indexOf('        async function moveGalleryImages('), source.indexOf('        function navigateGallery('));
const href = filename => `http://localhost/view?type=output&subfolder=&filename=${filename}`;
const key = value => { const q = new URL(value).searchParams; return JSON.stringify([q.get('type'), q.get('subfolder'), q.get('filename')]); };
const entries = ['a.png', 'b.png'].map(name => ({ href: href(name), button: { querySelector: () => ({}) } }));
let requests = [], refreshes = 0;
const context = { URL, document: { baseURI: 'http://localhost/' }, galleryMoving: false, galleryDeleting: false,
    entries, galleryEntries: [], gallerySelection: new Map(entries.map(e => [key(e.href), e.href])), seenFiles: new Set(),
    fileKey: key, galleryStatus: {}, updateGallerySelection() {}, refreshList() {},
    infoCache: new Map(), closeLightbox() {}, async loadGallery() { refreshes++; },
    imageUrl: image => `http://localhost/view?type=output&subfolder=${image.subfolder}&filename=${image.filename}`,
    askGalleryFilename: async () => 'b(1).png',
    api: { async fetchApi(url, options) {
        const data = JSON.parse(options.body); requests.push(data);
        if (data.filename === 'b.png' && data.target_filename === 'b.png')
            return { status: 409, json: async () => ({ suggested_filename: 'b(1).png' }) };
        return { ok: true, json: async () => ({ filename: data.target_filename }) };
    } },
};
vm.createContext(context);
vm.runInContext(functions, context);
(async () => {
    await context.moveGalleryImages(entries.map(e => e.href), 'Save');
    assert.equal(requests.length, 3, 'conflicting name is retried without overwriting');
    assert.equal(requests[2].target_filename, 'b(1).png');
    assert.equal(context.gallerySelection.size, 0);
    assert.equal(refreshes, 1, 'refresh once for the entire batch');
    assert.equal(context.galleryMoving, false);
    // Stop on cancellation, keeping all remaining files selected.
    requests = [];
    const remaining = [href('b.png'), href('c.png')];
    context.gallerySelection = new Map(remaining.map(value => [key(value), value]));
    context.askGalleryFilename = async () => null;
    await context.moveGalleryImages(remaining, 'Save');
    assert.equal(requests.length, 1);
    assert.equal(context.gallerySelection.size, 2);
    assert.match(context.galleryStatus.textContent, /отменён/);
    assert.equal(context.galleryMoving, false);
    console.log('Gallery batch move, rename conflict and cancellation checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
