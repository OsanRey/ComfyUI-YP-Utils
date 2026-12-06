const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'string_function_plus.js'),
  'utf8',
);
const context = {
  app: { registerExtension() {} },
  console,
  Map,
};
vm.runInNewContext(
  source.replace(/^import .*;\r?\n/, '') +
    '\n globalThis.api = { initPromptPool, ensureClipInput, ensureStateWidget, rowNames, setRowFlag, ensureConditioningOutput, setOrder, getOrder, activePromptOrder, effectivePromptCount, syncInputArray, syncWidgetArray, snapshotPromptValues, restoreNamedPromptValues, exposePrompt, promptExposureMenu };',
  context,
);
const api = context.api;

function makeNode() {
  const links = new Map();
  const inputs = [{ name: 'separator' }, { name: 'clip', type: 'CLIP', link: 40 }];
  links.set(40, { id: 40, target_slot: 1 });
  const widgets = [
    { name: 'prompt_count', value: 4 },
    { name: 'separator', value: 'comma' },
  ];

  for (let n = 1; n <= 24; n++) {
    inputs.push({ name: `prompt_${n}`, link: null });
    widgets.push({ name: `prompt_${n}`, value: n <= 4 ? String.fromCharCode(64 + n) : '' });
  }

  return { inputs, widgets, graph: { links }, properties: {} };
}

test('reorder keeps live links and emits only active prompt fields', () => {
  const node = makeNode();
  const linkedSlot = node.inputs.find((slot) => slot.name === 'prompt_1');
  const link = { id: 41, target_slot: node.inputs.indexOf(linkedSlot) };
  linkedSlot.link = link.id;
  node.graph.links.set(link.id, link);

  api.initPromptPool(node);
  api.setOrder(node, [2, 3, 4, 1]);
  api.syncWidgetArray(node, [2, 3, 4, 1]);
  api.syncInputArray(node, [2, 3, 4, 1]);

  assert.deepEqual(
    Array.from(node.widgets, (widget) => widget.name).filter((name) => name.startsWith('prompt_')),
    ['prompt_count', 'prompt_2', 'prompt_3', 'prompt_4', 'prompt_1'],
  );
  assert.deepEqual(
    Array.from(node.inputs, (slot) => slot.name).filter((name) => name.startsWith('prompt_')),
    ['prompt_2', 'prompt_3', 'prompt_4', 'prompt_1'],
  );
  assert.equal(node.inputs.at(-1), linkedSlot);
  assert.equal(node.inputs[1].name, 'clip');
  assert.equal(node.inputs[1].link, 40);
  assert.equal(node.graph.links.get(40).target_slot, 1);
  assert.equal(node.graph.links.get(41), link);
  assert.equal(link.target_slot, node.inputs.length - 1);
  assert.deepEqual(JSON.parse(JSON.stringify(api.snapshotPromptValues(node))), {
    prompt_1: 'A', prompt_2: 'B', prompt_3: 'C', prompt_4: 'D',
  });
});

test('configure refreshes deserialized slots and restores values by name', () => {
  const node = makeNode();
  api.initPromptPool(node);
  const newSlot = { name: 'prompt_2', link: 19 };
  node.inputs = [newSlot];
  node.graph.links.set(19, { id: 19, target_slot: 0 });
  api.initPromptPool(node);
  assert.equal(node.__ypPromptPool.inputs.get(2), newSlot);

  api.restoreNamedPromptValues(node, {
    properties: { yp_prompt_values: { prompt_1: 'A', prompt_2: 'B' } },
  });
  assert.equal(node.__ypPromptPool.widgets.get(1).value, 'A');
  assert.equal(node.__ypPromptPool.widgets.get(2).value, 'B');
});

test('old workflow gains CLIP socket without losing prompt links', () => {
  const node = makeNode();
  node.outputs = [{ name: 'text', type: 'STRING', links: [52] }];
  node.inputs.splice(1, 1);
  node.graph.links.delete(40);
  const firstPrompt = node.inputs.find((slot) => slot.name === 'prompt_1');
  firstPrompt.link = 51;
  const existingLink = { id: 51, target_slot: node.inputs.indexOf(firstPrompt) };
  node.graph.links.set(51, existingLink);
  node.addInput = function (name, type) {
    this.inputs.push({ name, type, link: null });
  };
  node.addOutput = function (name, type) {
    this.outputs.push({ name, type, links: [] });
  };

  api.ensureClipInput(node);
  api.ensureConditioningOutput(node);
  api.initPromptPool(node);
  api.syncInputArray(node, [1, 2, 3, 4]);

  assert.equal(node.inputs[1].name, 'clip');
  assert.equal(node.inputs[2], firstPrompt);
  assert.equal(firstPrompt.link, 51);
  assert.equal(existingLink.target_slot, 2);
  assert.deepEqual(node.outputs[0].links, [52]);
  assert.equal(node.outputs[1].type, 'CONDITIONING');
  api.ensureClipInput(node);
  api.ensureConditioningOutput(node);
  assert.equal(node.inputs.filter((slot) => slot.name === 'clip').length, 1);
  assert.equal(node.outputs.length, 4);
});

test('LoRA trigger row moves with its socket and wire without changing prompt_count', () => {
  const node = makeNode();
  node.widgets.push({ name: 'lora_triggers', value: 'character trigger' });
  node.inputs.push({ name: 'lora_triggers', link: 60 });
  node.__ypLegacyTrigger = true;
  const triggerSlot = node.inputs.at(-1);
  const triggerLink = { id: 60, target_slot: node.inputs.length - 1 };
  node.graph.links.set(60, triggerLink);

  api.initPromptPool(node);
  assert.equal(api.effectivePromptCount(node, 4), 4);
  assert.deepEqual(Array.from(api.activePromptOrder(api.getOrder(node), 4, true)), [1, 2, 3, 4, 25]);

  api.setOrder(node, [1, 25, 2, 3, 4]);
  const active = api.activePromptOrder(api.getOrder(node), 4, true);
  api.syncWidgetArray(node, active);
  api.syncInputArray(node, active);

  assert.deepEqual(Array.from(node.widgets, (w) => w.name).slice(2), [
    'prompt_1', 'lora_triggers', 'prompt_2', 'prompt_3', 'prompt_4',
  ]);
  assert.deepEqual(Array.from(node.inputs, (s) => s.name).slice(2), [
    'prompt_1', 'lora_triggers', 'prompt_2', 'prompt_3', 'prompt_4',
  ]);
  assert.equal(node.widgets.find(w => w.name === 'lora_triggers').hidden, true);
  assert.equal(node.inputs[3], triggerSlot);
  assert.equal(node.graph.links.get(60), triggerLink);
  assert.equal(triggerLink.target_slot, 3);
  assert.equal(node.widgets[0].value, 4);
  assert.equal(api.snapshotPromptValues(node).lora_triggers, 'character trigger');
});

test('new nodes omit the dedicated LoRA row and keep polarity by prompt name', () => {
  const node = makeNode();
  node.widgets.push({ name: 'lora_triggers', value: '' }, { name: 'negative_rows', value: '' });
  node.inputs.push({ name: 'lora_triggers', link: null });
  api.setRowFlag(node, 2, 'negative_rows', true);
  api.setOrder(node, [3, 25, 2, 1]);
  const active = api.activePromptOrder(api.getOrder(node), 3);
  assert.deepEqual(Array.from(active), [3, 2, 1]);
  api.syncInputArray(node, active);
  api.syncWidgetArray(node, active);
  assert.ok(![...node.inputs, ...node.widgets].some(entry => entry.name === 'lora_triggers'));
  assert.equal(node.properties.yp_negative_rows, 'prompt_2');
  const copy = makeNode();
  copy.widgets.push({ name: 'negative_rows', value: '' });
  api.ensureStateWidget(copy, 'negative_rows', { properties: node.properties });
  assert.equal(api.rowNames(copy, 'negative_rows').has('prompt_2'), true);
});

test('row toggles persist without changing text, wire, or prompt count', () => {
  const node = makeNode();
  let changes = 0;
  node.graph.change = () => { changes++; };
  node.addWidget = function (type, name, value) {
    const widget = { type, name, value, options: {} };
    this.widgets.push(widget);
    return widget;
  };
  api.ensureStateWidget(node, "disabled_rows");
  const widget = node.widgets.find((w) => w.name === 'disabled_rows');
  assert.equal(widget.hidden, true);
  const prompt = node.inputs.find((s) => s.name === 'prompt_2');
  prompt.link = 61;
  const link = { id: 61, target_slot: node.inputs.indexOf(prompt) };
  node.graph.links.set(61, link);

  api.setRowFlag(node, 2, "disabled_rows", true);
  assert.equal(widget.value, 'prompt_2');
  assert.equal(node.properties.yp_disabled_rows, 'prompt_2');
  assert.equal(api.rowNames(node).has('prompt_2'), true);
  assert.equal(node.widgets.find((w) => w.name === 'prompt_2').value, 'B');
  assert.equal(prompt.link, 61);
  assert.equal(node.graph.links.get(61), link);
  assert.equal(node.widgets.find((w) => w.name === 'prompt_count').value, 4);

  api.setRowFlag(node, 2, "disabled_rows", false);
  assert.equal(widget.value, '');
  assert.equal(api.rowNames(node).has('prompt_2'), false);
  assert.equal(changes, 2);
});


test('subgraph menu exposes active prompts with native boundary connections', () => {
  const node = makeNode();
  node.type = 'YP_StringFunctionPlus';
  api.initPromptPool(node);
  api.syncWidgetArray(node, [1, 2]);
  api.syncInputArray(node, [1, 2]);
  const host = { inputs: [] };
  const graph = node.graph;
  graph.nodes = [node];
  graph.inputs = [{ name: 'prompt_1' }];
  host.subgraph = graph;
  let before = 0, after = 0;
  graph.beforeChange = () => before++;
  graph.afterChange = () => after++;
  graph.addInput = (name, type) => {
    const boundary = { name, type, connect(slot, source) {
      assert.equal(source, node);
      slot.link = 99;
      host.inputs.push({ _subgraphSlot: boundary });
      return true;
    }};
    graph.inputs.push(boundary);
    return boundary;
  };
  const parent = api.promptExposureMenu(host)[0];
  assert.equal(parent.has_submenu, true, 'Vue requires an explicit submenu flag');
  const menu = parent.submenu.options;
  assert.equal(menu.length, 2);
  assert.equal(menu[0].disabled, false);
  menu[0].callback();
  assert.equal(graph.inputs.at(-1).name, 'prompt_1_2');
  assert.equal(host.inputs[0].label, 'prompt_1');
  assert.equal(node.widgets.find(w => w.name === 'prompt_1').value, 'A');
  assert.equal(api.promptExposureMenu(host)[0].submenu.options[0].disabled, true);
  assert.equal(menu[0].callback(), false);
  assert.equal(graph.inputs.length, 2);
  assert.equal(before, after);
});

test('failed promotion removes only the newly created boundary', () => {
  const widget = { name: 'prompt_1' };
  const slot = { name: 'prompt_1', type: 'STRING', link: null };
  const boundary = { connect: () => false };
  let removed, completed = false;
  const graph = { inputs: [], addInput: () => boundary,
    removeInput: value => { removed = value; }, afterChange: () => { completed = true; } };
  assert.equal(api.exposePrompt({ subgraph: graph }, { graph, inputs: [slot] }, widget), false);
  assert.equal(removed, boundary);
  assert.equal(slot.link, null);
  assert.equal(completed, true);
});

// Match the current frontend: graph.links is a facade; input.link is a
// getter indexed by the slot position; endpoint setters reject collisions.
function storeBackedNode(saved) {
  const records = new Map();
  const node = { inputs: [], widgets: [], properties: {},
    graph: { links: { get: id => records.get(id), values: () => records.values() } } };
  for (const data of saved.inputs) {
    const slot = { name: data.name };
    Object.defineProperty(slot, 'link', { get() {
      return [...records.values()].find(link => link.target_slot === node.inputs.indexOf(slot))?.id ?? null;
    }});
    node.inputs.push(slot);
  }
  for (const data of saved.links) {
    let position = data.target_slot;
    const link = { id: data.id, origin_id: data.origin_id,
      get target_slot() { return position; },
      set target_slot(value) {
        assert.ok(![...records.values()].some(other => other !== link && other.target_slot === value),
          `occupied target ${value}`);
        position = value;
      } };
    records.set(link.id, link);
  }
  return node;
}

test('Map-like store keeps CLIP, boundary and translator links through reorder/save/reload', () => {
  let node = storeBackedNode({
    inputs: ['prompt_1', 'clip', 'prompt_2', 'prompt_3', 'separator'].map(name => ({ name })),
    links: [
      { id: 1, origin_id: -10, target_slot: 0 }, // Master
      { id: 2, origin_id: 11, target_slot: 1 }, // CLIP
      { id: 3, origin_id: 12, target_slot: 2 }, // translator
      { id: 4, origin_id: -10, target_slot: 3 }, // third prompt
    ],
  });
  for (const order of [[3, 1, 2], [2, 3, 1], [1, 2, 3], [3, 2, 1]]) {
    api.syncInputArray(node, order);
    api.syncInputArray(node, order); // queued setup must be idempotent
    for (const [name, id] of [['prompt_1', 1], ['clip', 2], ['prompt_2', 3], ['prompt_3', 4]]) {
      assert.equal(node.inputs.find(slot => slot.name === name).link, id, name);
    }
    const saved = JSON.parse(JSON.stringify({
      inputs: node.inputs.map(slot => ({ name: slot.name, link: slot.link })),
      links: [...node.graph.links.values()],
    }));
    assert.equal(saved.links.length, 4);
    assert.ok(saved.links.every(link => saved.inputs[link.target_slot].link === link.id));
    node = storeBackedNode(saved);
  }
});
