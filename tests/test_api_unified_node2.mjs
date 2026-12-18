import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { redactSecretWidgetFromWorkflow } from '../web/js/workflow_secret_redaction.js';

const pending = [];
const messages = [];
let extension;
const app = { registerExtension(value) { extension = value; } };
const source = fs.readFileSync(new URL('../web/js/api_unified.js', import.meta.url), 'utf8')
  .replace('import { app } from "../../../scripts/app.js";', '')
  .replace('import { redactSecretWidgetFromWorkflow } from "./workflow_secret_redaction.js";', '');
vm.runInNewContext(source, {
  app,
  redactSecretWidgetFromWorkflow,
  document: { createElement: tag => ({ tag, style: {} }) },
  console: { log: (...args) => messages.push(args.join(' ')) },
  alert: msg => messages.push(msg),
  setTimeout: fn => pending.push(fn),
  queueMicrotask,
  atob,
});

for (const name of ['EagleAPIUnifiedNode', 'EagleAPIImageNode']) {
  const definition = ['STRING', { multiline: false }];
  let callbacks = 0;
  const key = { name: 'api_config_key', type: 'text', value: '', options: definition[1],
    callback() { callbacks += 1; } };
  class ApiNode {
    comfyClass = name;
    widgets = [key, { name: 'api_config_model', value: 'fixture-model' }];
    panels = [];
    addDOMWidget(name, type, container, options) { this.panels.push({ name, type, container, options }); }
    addWidget(type, label, value, callback) { this.diagnose = callback; }
    onConfigure(info) { key.value = info.widgets_values_named?.api_config_key ?? info.widgets_values?.[0]; }
    serialize() {
      return { widgets_values: this.widgets.map(w => w.value),
        widgets_values_named: Object.fromEntries(this.widgets.map(w => [w.name, w.value])) };
    }
  }
  await extension.beforeRegisterNodeDef(ApiNode, { name, input: { required: { api_config_key: definition } } });
  const node = new ApiNode();
  node.onNodeCreated();
  await extension.nodeCreated(node);

  // Loading and saving a graph can both occur before diagnostic widgets mount.
  key.value = 'runtime-secret';
  const assertRedacted = () => {
    const exported = node.serialize();
    assert.deepEqual(exported.widgets_values, ['', 'fixture-model'], name + ' positional secret');
    assert.deepEqual(exported.widgets_values_named, { api_config_model: 'fixture-model' }, name + ' named secret');
  };
  assertRedacted();
  assert.equal(key.value, 'runtime-secret');
  const encoded = 'ENC:' + btoa(encodeURIComponent('legacy-secret'));
  node.onConfigure({ widgets_values: [encoded] });
  assert.equal(key.value, 'legacy-secret');
  assertRedacted();
  const secureSerialize = node.serialize;
  const secureConfigure = node.onConfigure;
  while (pending.length) pending.shift()();
  assert.equal(node.serialize, secureSerialize, 'late setup must not wrap serialization again');
  assert.equal(node.onConfigure, secureConfigure, 'late setup must not wrap configuration again');
  assert.deepEqual(definition, ['STRING', { multiline: false }], 'native key row must remain visible');
  assert.equal(node.widgets[0], key);
  assert.equal(key.type, 'text');
  assert.notEqual(key.hidden, true);
  assert.notEqual(key.options.hidden, true);
  assert.notEqual(key.options.vueNode, 'never');
  assert.notEqual(key.options.hideInPanel, true);
  assert.deepEqual(node.panels.map(p => p.name), name === 'EagleAPIImageNode' ? ['eagle_image_size_status'] : []);
  if (node.panels.length) {
    const status = node.panels[0];
    assert.equal(status.options.hideInPanel, true);
    assert.equal(status.options.serialize, false);
    node.onExecuted({ text: ['test status'] });
    assert.equal(status.container.textContent, 'test status');
  }
  node.onConfigure({ widgets_values_named: { api_config_key: 'restored-secret' } });
  assert.equal(key.value, 'restored-secret');
  node.onConfigure({ widgets_values_named: { api_config_key: encoded } });
  key.value = encoded; // A shared named-value hook can restore this after onConfigure.
  await new Promise(queueMicrotask);
  assert.equal(key.value, 'legacy-secret');
  key.value = 'runtime-secret';
  node.widgets[0].callback();
  assert.equal(callbacks, 1);
  node.diagnose();
  assert.doesNotMatch(messages.join('\n'), /runtime-secret|legacy-secret|restored-secret|ENC:[A-Za-z0-9]/);
  assertRedacted();
  assert.equal(key.value, 'runtime-secret');
}

let styleExtension;
const styleSource = fs.readFileSync(new URL('../web/js/api_prompt_styles.js', import.meta.url), 'utf8')
  .replace('import { app } from "../../../scripts/app.js";', '');
vm.runInNewContext(styleSource, { app: { registerExtension(value) { styleExtension = value; } } });

class PromptNode {
  constructor() {
    this.widgets = [{ name: 'api_config_key', value: 'fixture-key' },
      { name: 'prompt_model_type', value: '自然语言' }];
  }
  onConfigure(info) {
    this.widgets[1].value = info.widgets_values_named?.prompt_model_type ?? info.widgets_values?.[1];
    return 'configured';
  }
}
class LocalPromptNode extends PromptNode {}
styleExtension.beforeRegisterNodeDef(LocalPromptNode, { name: 'EagleLocalLLMNode' });
styleExtension.beforeRegisterNodeDef(PromptNode, { name: 'EagleAPIUnifiedNode' });
const apiPrompt = new PromptNode();
const namedWorkflow = { widgets_values_named: { prompt_model_type: 'SD3', api_config_key: 'saved-fixture-key' } };
assert.equal(apiPrompt.onConfigure(namedWorkflow), 'configured');
assert.equal(namedWorkflow.widgets_values_named.prompt_model_type, 'FLUX');
assert.equal(namedWorkflow.widgets_values_named.api_config_key, 'saved-fixture-key');
const legacyWorkflow = { widgets_values: ['fixture-key', 'SD3'] };
apiPrompt.onConfigure(legacyWorkflow);
assert.deepEqual(legacyWorkflow.widgets_values, ['fixture-key', 'FLUX']);
apiPrompt.onConfigure({ widgets_values_named: { prompt_model_type: 'MOSS 布局 JSON' } });
assert.equal(apiPrompt.widgets[1].value, 'MOSS 布局 JSON');
assert.equal(apiPrompt.widgets[0].value, 'fixture-key');

console.log('Unified and image API native keys, workflow redaction, and Nodes 2.0 layout OK');
