import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";

const skillSource = readFileSync(new URL("../web/js/director_skill_node.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?$/gm, "")
  .replace(/^export .*;\r?$/gm, "");
const SKILLS = "/eaglePromptPresets/director_skills";
const SKILL_LIST = `${SKILLS}/list`;
const CONFIG_READ = "/eaglePromptPresets/config/read";
const CHANGED = "eagle_director_skills_changed";
const OFFICIAL_ID = "official-minimax-h3-prompt-writing";
const MARKER = "<!-- eagle-director-skill-ref:official-minimax-h3-prompt-writing -->";
const official = {
  id: OFFICIAL_ID,
  name: "MiniMax H3 官方提示词 Skill",
  read_only: true,
  category: "h3_prompt_writing",
  tasks: ["shots"],
  filmstrip: [],
  source_url: "https://github.com/MiniMax-AI/MiniMax-H3/tree/pinned/skills/h3-prompt-writing",
  license_url: "https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE",
};

function find(node, predicate) {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  return predicate(node) ? node : find(node.children, predicate);
}

function fixture() {
  const api = new EventTarget();
  const custom = { id: "my-skill", name: "我的技能", content: "Draft guidance.", filmstrip: [], tasks: ["shots"] };
  const records = new Map([[custom.id, custom]]);
  const calls = [];
  let installed = false;
  let exported;
  let mount;
  let unmount;

  const component = vm.runInNewContext(`${skillSource}\nDirectorSkillApp;`, {
    app: { registerExtension() {} }, api, Event, Blob,
    h: (tag, props, children) => ({ tag, props, children }),
    ref: (value) => ({ value }), reactive: (value) => value,
    computed: (compute) => ({ get value() { return compute(); } }),
    watch() {}, onMounted: (callback) => { mount = callback; },
    onBeforeUnmount: (callback) => { unmount = callback; },
    FileReader: class {
      async readAsText(file) {
        this.result = await file.text();
        await this.onload();
      }
    },
    URL: { createObjectURL: (blob) => { exported = blob; return "blob:export"; }, revokeObjectURL() {} },
    document: { getElementById: () => ({}), createElement: () => ({ click() {} }) },
    setTimeout: () => 1, clearTimeout() {},
    console,
    fetch: async (url, options) => {
      const payload = options.body && JSON.parse(options.body);
      calls.push({ url, method: options.method, payload });
      let data;
      if (url === SKILL_LIST && options.method === "GET") {
        data = [...records.values(), { ...official, available: installed, content: installed ? "# Original guide" : "" }];
      } else if (url === SKILLS && options.method === "GET") {
        const body = JSON.stringify({ success: false, error: "保存导演技能请求体为空，请刷新浏览器页面后重试" });
        return { ok: false, status: 400, text: async () => body };
      } else if (url === SKILLS && options.method === "POST") {
        data = payload.skill;
        if (data.id === "rejected-skill") {
          return { ok: false, status: 400, text: async () => JSON.stringify({ success: false, error: "Invalid skill" }) };
        }
        records.set(data.id, data);
      } else if (url === `${SKILLS}/install_official_h3` && options.method === "POST") {
        installed = true;
        data = { ...official, available: true, content: "# Original guide" };
      } else if (url !== CONFIG_READ || options.method !== "GET") {
        throw new Error(`Unexpected request ${options.method} ${url}`);
      }
      const body = JSON.stringify({ success: true, data });
      return { ok: true, status: 200, text: async () => body };
    },
  });

  const output = { name: "director_skill", value: "" };
  const uiState = { name: "ui_state", value: "{}" };
  const render = component.setup({ node: { widgets: [output, uiState], setDirtyCanvas() {} } });
  mount();

  function match(predicate) { return find(render(), predicate); }
  function button(text) { return match((node) => node.tag === "button" && node.children === text); }
  function row(name) {
    return match((node) => node.props?.role === "button" && find(node.children, (child) => child.children === name));
  }

  return { api, custom, records, calls, output, uiState, match, button, row, unmount, exported: () => exported };
}

test("official skill can be previewed and installed, and its output and export hold no original text", async () => {
  const view = fixture();
  await setImmediate();

  assert.ok(view.calls.some(({ url, method }) => url === SKILL_LIST && method === "GET"));
  assert.ok(view.calls.some(({ url, method }) => url === CONFIG_READ && method === "GET"));

  view.row(official.name).props.onClick();
  assert.equal(view.button("保存"), undefined);
  assert.equal(view.match((node) => node.tag === "textarea"), undefined);
  assert.equal(view.match((node) => node.tag === "a" && node.props.href === official.source_url).props.rel, "noopener noreferrer");
  assert.ok(view.output.value.includes("Draft guidance."));
  assert.ok(!view.output.value.includes(MARKER));

  let changes = 0;
  view.api.addEventListener(CHANGED, () => { changes++; });
  await view.button("安装官方 Skill").props.onClick();
  assert.equal(changes, 1);
  assert.ok(view.match((node) => node.props?.innerHTML?.includes("Original guide")));
  view.button("源码").props.onClick();
  const officialSource = view.match((node) => node.tag === "textarea");
  assert.equal(officialSource.props.readonly, true);
  assert.equal(officialSource.props.value, "# Original guide");
  assert.equal(view.button("保存").props.disabled, true);

  view.button("加入输出").props.onClick();
  assert.ok(view.output.value.includes(MARKER));
  assert.ok(view.output.value.includes("id: my-skill"));
  assert.ok(view.output.value.includes("Draft guidance."));
  assert.ok(!view.output.value.includes("Original guide"));
  assert.ok(JSON.parse(view.uiState.value).enabledSkillIds.includes(OFFICIAL_ID));

  view.button("⬇ 导出").props.onClick();
  const records = JSON.parse(await view.exported().text());
  assert.deepEqual(records.map((record) => record.id), ["my-skill"]);
  view.unmount();
});

test("external library events refresh idle content and preserve a draft until the node unmounts", async () => {
  const view = fixture();
  await setImmediate();

  view.custom.content = "Changed in H3 Director.";
  view.api.dispatchEvent(new Event(CHANGED));
  await setImmediate();
  const editor = () => view.match((node) => node.tag === "textarea");
  view.button("源码").props.onClick();
  assert.equal(editor().props.value, "Changed in H3 Director.");
  assert.ok(view.output.value.includes("Changed in H3 Director."));

  editor().props.onInput({ target: { value: "An unsaved local edit." } });
  view.custom.content = "Another saved edit in H3 Director.";
  view.api.dispatchEvent(new Event(CHANGED));
  await setImmediate();
  assert.equal(editor().props.value, "An unsaved local edit.");

  const requestsBeforeUnmount = view.calls.length;
  view.unmount();
  view.api.dispatchEvent(new Event(CHANGED));
  await setImmediate();
  assert.equal(view.calls.length, requestsBeforeUnmount);
});

test("a saved edit and the successful portion of an import each refresh the shared library", async () => {
  const view = fixture();
  await setImmediate();
  let events = 0;
  view.api.addEventListener(CHANGED, () => { events++; });

  assert.equal(view.match((node) => node.tag === "textarea"), undefined);
  assert.ok(view.match((node) => node.props?.innerHTML?.includes("Draft guidance.")));
  view.button("源码").props.onClick();
  const editor = view.match((node) => node.tag === "textarea");
  assert.equal(view.match((node) => node.props?.innerHTML?.includes("Draft guidance.")), undefined);
  editor.props.onInput({ target: { value: "A saved edit." } });
  const dirty = () => view.match((node) => node.props?.role === "status" && node.children === "未保存");
  assert.ok(dirty());
  view.button("预览").props.onClick();
  assert.equal(view.match((node) => node.tag === "textarea"), undefined);
  assert.ok(view.match((node) => node.props?.innerHTML?.includes("A saved edit.")));
  assert.ok(dirty(), "switching to preview must retain the existing draft");
  await view.button("保存").props.onClick();
  await setImmediate();
  assert.equal(dirty(), undefined);
  assert.equal(view.records.get("my-skill").content, "A saved edit.");
  assert.equal(events, 1);

  const importInput = view.match((node) => node.tag === "input" && node.props.accept?.includes("application/json"));
  const file = new Blob([JSON.stringify([
    { ...official, content: "An old export of the official entry." },
    { id: "valid-skill", name: "导入的技能", content: "A valid imported skill." },
    { id: "rejected-skill", name: "错误技能", content: "A rejected skill." },
  ])]);
  const target = { files: [file], value: "skills.json" };
  importInput.props.onChange({ target });
  await setImmediate();
  assert.equal(target.value, "", "the same file can be picked again after a partial import");
  assert.equal(events, 2);
  assert.ok(view.row("导入的技能"));
  assert.deepEqual(view.calls.filter(({ url, method }) => url === SKILLS && method === "POST")
    .map(({ payload }) => payload.skill.id), ["my-skill", "valid-skill", "rejected-skill"]);
  view.unmount();
});
