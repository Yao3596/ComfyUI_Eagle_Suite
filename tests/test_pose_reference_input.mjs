import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const sourceFile = new URL("../web/js/pose_reference_input.js", import.meta.url);

test("upgrades the legacy IMAGE port in place and keeps its link and slot index", async () => {
  const source = await readFile(new URL("../web/js/pose_studio.js", import.meta.url), "utf8");
  const ensure = new Function("POSE_REFERENCE_INPUT", "POSE_MODEL_INPUT",
    source.slice(source.indexOf("function ensureInputPorts"), source.indexOf("function installStyle")) + "\nreturn ensureInputPorts;",
  )("reference_image", "model_mesh");
  const image = { name: "reference_image", type: "IMAGE", link: 93 };
  const node = {
    inputs: [{ name: "foreign" }, image],
    addInput(name, type, props) { this.inputs.push({ name, type, ...props }); },
  };
  ensure(node);
  ensure(node);
  assert.equal(node.inputs.length, 3);
  assert.equal(node.inputs[1], image);
  assert.equal(image.type, "IMAGE,VIDEO");
  assert.equal(image.link, 93);
  assert.equal(node.inputs[2].name, "model_mesh");
});

async function fixture({ output, responses = [], apiOrigin = "http://127.0.0.1:8192" } = {}) {
  const calls = [];
  const app = {
    async graphToPrompt() {
      calls.push({ route: "graphToPrompt" });
      return { output };
    },
  };
  const api = {
    apiURL: route => `${apiOrigin}/api${route}`,
    async fetchApi(route, options) {
      calls.push({ route, options });
      assert.ok(responses.length, `Unexpected request ${route}`);
      const next = responses.shift();
      return typeof next === "function" ? next({ route, options }) : next;
    },
  };
  const source = await readFile(sourceFile, "utf8");
  const bound = source.replace(/^import .*from "\.\.\/\.\.\/\.\.\/scripts\/.*";\r?$/gm, "");
  const module = new Function("app", "api", "window",
    bound.replace(/^export /gm, "") + "\nreturn { readConnectedPoseImage, hasConnectedPoseImage, readConnectedPoseModel };",
  )(app, api, { location: new URL("http://127.0.0.1:8192/") });
  function poseNode(origin, downstreamInputLink = 9, input = "reference_image") {
    const nodes = new Map(origin ? [[origin.id, origin]] : []);
    const links = new Map(origin ? [[9, { origin_id: origin.id, origin_slot: 0 }]] : []);
    return {
      id: "pose",
      inputs: [{ name: input, link: downstreamInputLink }],
      graph: { isRootGraph: true, getLink: id => links.get(id), getNodeById: id => nodes.get(id) },
    };
  }
  return { ...module, poseNode, calls, serializeGraph: app.graphToPrompt };
}

const image = () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });

test("reads a subfolder LoadImage selection without queueing and preserves its name", async () => {
  const { readConnectedPoseImage, hasConnectedPoseImage, poseNode, calls } = await fixture({ responses: [image()] });
  const node = poseNode({ id: "load", comfyClass: "LoadImage", widgets: [{ name: "image", value: "参考图\\站姿.png [input]" }] });
  assert.equal(hasConnectedPoseImage(node), true);
  const { blob, name } = await readConnectedPoseImage(node);
  const query = new URL(calls[0].route, "http://127.0.0.1/");
  assert.equal(query.pathname, "/view");
  assert.deepEqual(Object.fromEntries(query.searchParams), { filename: "站姿.png", type: "input", subfolder: "参考图" });
  assert.equal(name, "站姿.png");
  assert.equal(blob.type, "image/png");
  assert.equal(calls.length, 1);
});

test("rejects a disconnected input, a path outside the image folder, and cross-origin API configuration", async () => {
  const { readConnectedPoseImage, hasConnectedPoseImage, poseNode, calls } = await fixture();
  const disconnected = poseNode(null, null);
  assert.equal(hasConnectedPoseImage(disconnected), false);
  await assert.rejects(readConnectedPoseImage(disconnected), /连接/);
  await assert.rejects(readConnectedPoseImage(poseNode({ id: "load", type: "LoadImage", widgets: [{ name: "image", value: "../hidden.png" }] })), /加载图像/);
  assert.equal(calls.length, 0);
  const external = await fixture({ apiOrigin: "https://other.invalid" });
  await assert.rejects(external.readConnectedPoseImage(poseNode({ id: "load", type: "LoadImage", widgets: [{ name: "image", value: "safe.png" }] })), /同源/);
  assert.equal(external.calls.length, 0);
});

const video = () => new Response("clip", { headers: { "Content-Type": "video/mp4" } });

test("reads the native LoadVideo file through a reroute without executing a graph", async () => {
  const { readConnectedPoseImage, poseNode, calls } = await fixture({ responses: [video()] });
  const loader = { id: 2, type: "LoadVideo", widgets: [{ name: "file", value: "舞蹈\\动作.mp4 [output]" }] };
  const relay = { id: 3, type: "Reroute", inputs: [{ link: 7 }], outputs: [{}] };
  const node = poseNode(relay);
  relay.graph = node.graph;
  node.graph.getNodeById = id => id === 3 ? relay : loader;
  node.graph.getLink = id => ({ origin_id: id === 7 ? 2 : 3, origin_slot: 0 });
  const { blob, name } = await readConnectedPoseImage(node);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].route, "http://127.0.0.1/");
  assert.equal(url.pathname, "/view");
  assert.deepEqual(Object.fromEntries(url.searchParams), { filename: "动作.mp4", type: "output", subfolder: "舞蹈" });
  assert.equal(name, "动作.mp4");
  assert.equal(blob.type, "video/mp4");
  assert.equal(await blob.text(), "clip");
});

test("rejects mismatched and oversized LoadVideo responses", async () => {
  const loader = { id: 1, type: "LoadVideo", widgets: [{ name: "file", value: "test.mp4" }] };
  const { readConnectedPoseImage, poseNode } = await fixture({ responses: [
    image(), new Response("clip", { headers: { "Content-Length": String(256 * 1024 ** 2 + 1), "Content-Type": "video/mp4" } }),
  ] });
  await assert.rejects(readConnectedPoseImage(poseNode(loader)), /有效的视频/);
  await assert.rejects(readConnectedPoseImage(poseNode(loader)), /256 MiB/);
});

test("executes just the flattened image branch and downloads the single PNG preview", async () => {
  const output = {
    pose: { class_type: "EaglePoseStudio", inputs: { reference_image: ["12:7", 2], pose_state: "{}" } },
    "12:7": { class_type: "ImageScale", inputs: { image: ["3", 0], width: 88 } },
    3: { class_type: "LoadImage", inputs: { image: "x.png" } },
    9: { class_type: "SaveImage", inputs: { images: ["12:7", 2] } },
  };
  let preview;
  const responses = [
    ({ options }) => {
      const body = JSON.parse(options.body);
      [preview] = body.partial_execution_targets;
      assert.deepEqual(Object.keys(body.prompt).sort(), ["3", "12:7", preview].sort());
      assert.deepEqual(body.prompt[preview], { class_type: "EaglePosePreviewMedia", inputs: { media: ["12:7", 2] } });
      assert.deepEqual(body.prompt["12:7"], output["12:7"]);
      return Response.json({ prompt_id: "preview-run" });
    },
    () => Response.json({ "preview-run": { status: { completed: true, status_str: "success" }, outputs: {
      [preview]: { pose_media: [{ filename: "eagle_pose_preview.png", type: "temp" }] },
    } } }),
    image(),
  ];
  const { readConnectedPoseImage, poseNode, calls } = await fixture({ output, responses });
  const result = await readConnectedPoseImage(poseNode({ id: "12", type: "ImageScale" }));
  assert.equal(result.name, "eagle_pose_preview.png");
  assert.equal(result.blob.size, 4);
  assert.deepEqual(calls.map(x => x.route.split("?")[0]), ["graphToPrompt", "/prompt", "/history/preview-run", "/view"]);
  assert.equal(new URLSearchParams(calls.at(-1).route.split("?")[1]).get("type"), "temp");
});

async function previewMedia(item, response) {
  const output = {
    pose: { class_type: "EaglePoseStudio", inputs: { reference_image: ["source", 0] } },
    source: { class_type: "TestMedia", inputs: {} },
  };
  const { readConnectedPoseImage, poseNode } = await fixture({ output, responses: [
    Response.json({ prompt_id: "preview" }),
    Response.json({ preview: { status: { completed: true }, outputs: { eagle_pose_reference: { pose_media: [item] } } } }),
    response,
  ] });
  return readConnectedPoseImage(poseNode({ id: "source", type: "TestMedia" }));
}

test("returns a VIDEO preview or all frames of a single IMAGE sequence in order", async () => {
  const clip = await previewMedia({ filename: "eagle_pose_upstream.mp4", type: "temp" }, video());
  assert.equal(clip.blob.type, "video/mp4");
  const item = { filename: "eagle_pose_preview.bin", type: "temp", ends: [2, 5, 6], fps: 24 };
  const result = await previewMedia(item, new Response("aabbbc"));
  assert.equal(result.fps, 24);
  assert.deepEqual(await Promise.all(result.frames.map(frame => frame.text())), ["aa", "bbb", "c"]);
  assert.ok(result.frames.every(frame => frame.type === "image/jpeg"));
  await assert.rejects(previewMedia(item, new Response("aa")), /不完整/);
  await assert.rejects(previewMedia({ ...item, ends: [2, 1] }), /帧数/);
  await assert.rejects(previewMedia({ ...item, type: "input" }), /没有生成有效/);
});

test("a LoadImage animated PNG is decoded as a batch through the connected branch", async () => {
  const source = { id: "load", type: "LoadImage", widgets: [{ name: "image", value: "animation.png" }] };
  const output = {
    pose: { class_type: "EaglePoseStudio", inputs: { reference_image: ["load", 0] } },
    load: { class_type: "LoadImage", inputs: { image: "animation.png" } },
  };
  const { readConnectedPoseImage, poseNode } = await fixture({ output, responses: [
    new Response("IHDR...acTL...IDAT", { headers: { "Content-Type": "image/png" } }),
    Response.json({ prompt_id: "preview" }),
    Response.json({ preview: { status: { completed: true }, outputs: { eagle_pose_reference: {
      pose_media: [{ type: "temp", filename: "eagle_pose_preview.bin", ends: [1, 2], fps: 24 }],
    } } } }),
    new Response("ab"),
  ] });
  const result = await readConnectedPoseImage(poseNode(source));
  assert.equal(result.frames.length, 2);
});

test("stops reading history on cancellation and surfaces a failed branch", async () => {
  const output = {
    pose: { class_type: "EaglePoseStudio", inputs: { reference_image: ["source", 0] } },
    source: { class_type: "TestImage", inputs: {} },
  };
  const controller = new AbortController();
  const halted = await fixture({ output, responses: [Response.json({ prompt_id: "preview" }), ({ options }) => {
    assert.equal(options.signal, controller.signal);
    controller.abort();
    return Response.json({});
  }] });
  await assert.rejects(halted.readConnectedPoseImage(halted.poseNode({ id: "source", type: "TestImage" }), controller.signal), { name: "AbortError" });
  assert.equal(halted.calls.length, 3);
  const failed = await fixture({ output, responses: [Response.json({ prompt_id: "preview" }), Response.json({ preview: {
    status: { status_str: "error", messages: [["execution_error", { exception_message: "Model missing" }]] },
  } })] });
  await assert.rejects(failed.readConnectedPoseImage(failed.poseNode({ id: "source", type: "TestImage" })), /Model missing/);
});

const meshOutput = {
  pose: { class_type: "EaglePoseStudio", inputs: { model_mesh: ["39", 0] } },
  39: { class_type: "VoxelToMeshBasic", inputs: { voxel: ["38", 0], threshold: 0.6 } },
  38: { class_type: "VAEDecodeHunyuan3D", inputs: {} },
  40: { class_type: "SaveGLB", inputs: { mesh: ["39", 0] } },
};

function readMesh({ readConnectedPoseModel, poseNode, serializeGraph }) {
  return readConnectedPoseModel(poseNode({ id: "39", type: "VoxelToMeshBasic" }, 9, "model_mesh"), undefined, serializeGraph);
}

test("reports a queue interruption at the affected node without running SaveGLB", async () => {
  const responses = [
    ({ options }) => {
      const { prompt, partial_execution_targets: targets } = JSON.parse(options.body);
      assert.deepEqual(Object.keys(prompt).sort(), ["38", "39", "eagle_pose_model"]);
      assert.deepEqual(targets, ["eagle_pose_model"]);
      assert.deepEqual(prompt.eagle_pose_model, { class_type: "EaglePosePreviewMesh", inputs: { mesh: ["39", 0] } });
      return Response.json({ prompt_id: "preview" });
    },
    Response.json({ preview: { status: { status_str: "error", messages: [
      ["execution_start", { prompt_id: "preview" }],
      ["execution_interrupted", { node_id: "39", node_type: "VoxelToMeshBasic" }],
    ] } } }),
  ];
  const upstream = await fixture({ output: meshOutput, responses });
  await assert.rejects(readMesh(upstream), { message: "上游角色网格运行已中断（VoxelToMeshBasic #39）。" });
  assert.deepEqual(upstream.calls.map(({ route }) => route), ["graphToPrompt", "/prompt", "/history/preview"]);
});

test("reports the latest execution error using node context and summary only", async () => {
  const upstream = await fixture({ output: meshOutput, responses: [
    Response.json({ prompt_id: "preview" }),
    Response.json({ preview: { status: { status_str: "error", messages: [
      ["execution_error", { exception_message: "Prior error" }],
      { type: "execution_error", data: { node_id: 39, node_type: "VoxelToMeshBasic",
        exception_message: "网格超过预览限制。\n内部错误细节", current_inputs: { image: "C:/private/workflow.png" } } },
    ] } } }),
  ] });
  await assert.rejects(readMesh(upstream), { message: "上游角色网格运行失败（VoxelToMeshBasic #39）：网格超过预览限制。" });
});

test("reports the failing validation node and its actionable details", async () => {
  const upstream = await fixture({ output: meshOutput, responses: [Response.json({
    error: { message: "Prompt outputs failed validation", details: "" },
    node_errors: { 39: { class_type: "VoxelToMeshBasic", dependent_outputs: ["eagle_pose_model"], errors: [
      { message: "Required input is missing", details: "voxel" },
    ] } },
  }, { status: 400 })] });
  await assert.rejects(readMesh(upstream), { message: "无法运行上游角色网格（VoxelToMeshBasic #39）：Required input is missing：voxel" });
  assert.deepEqual(upstream.calls.map(({ route }) => route), ["graphToPrompt", "/prompt"]);
});

test("keeps connected reference errors useful without showing image paths", async () => {
  const output = {
    pose: { class_type: "EaglePoseStudio", inputs: { reference_image: ["12", 0] } },
    12: { class_type: "ImageScale", inputs: {} },
  };
  const upstream = await fixture({ output, responses: [Response.json({
    error: { details: "C:/private/reference image.png" },
    node_errors: { 12: { class_type: "ImageScale", errors: [
      { message: "Invalid input image", details: "Could not open C:/private/reference image.png", extra_info: { input_name: "image" } },
    ] } },
  }, { status: 400 })] });
  const node = upstream.poseNode({ id: "12", type: "ImageScale" });
  await assert.rejects(upstream.readConnectedPoseImage(node), { message: "无法运行上游参考素材（ImageScale #12）：Invalid input image：image" });
});
