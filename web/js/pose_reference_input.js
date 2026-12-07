import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

export const POSE_REFERENCE_INPUT = "reference_image";
export const POSE_MODEL_INPUT = "model_mesh";
const IMAGE_TYPES = new Set(["input", "output", "temp"]);
const MAX_REFERENCE_BYTES = 24 * 1024 * 1024;
const PREVIEW_TIMEOUT = 5 * 60 * 1000;
const POLL_INTERVAL = 750;

function inputLink(node, index) {
  if (index < 0) return null;
  const id = node.inputs?.[index]?.link;
  return node.getInputLink?.(index) ?? (id == null ? null : (
    node.graph?.getLink?.(id) ?? node.graph?.links?.get?.(id) ?? node.graph?.links?.[id]
  ));
}

function linkedInput(node, inputName) {
  return inputLink(node, node.inputs?.findIndex(input => input.name === inputName) ?? -1);
}

export function hasConnectedPoseImage(node) {
  return Boolean(linkedInput(node, POSE_REFERENCE_INPUT));
}

export function hasConnectedPoseModel(node) {
  return Boolean(linkedInput(node, POSE_MODEL_INPUT));
}

function selectedLoadImage(graph, link) {
  const seen = new Set();
  while (link && !seen.has(link.origin_id)) {
    seen.add(link.origin_id);
    const source = graph?.getNodeById?.(link.origin_id);
    if (!source || link.origin_slot !== 0 || source.mode === 2 || source.mode === 4) return null;
    const type = source.comfyClass || source.type;
    if (type !== "Reroute") {
      if (type !== "LoadImage" || source.inputs?.some((input, index) => input.name === "image" && inputLink(source, index))) {
        return null;
      }
      const selected = source.widgets?.find(widget => widget.name === "image")?.value;
      const annotation = typeof selected === "string" ? selected.match(/ \[(input|output|temp)\]$/) : null;
      const path = typeof selected === "string"
        ? (annotation ? selected.slice(0, annotation.index) : selected).replaceAll("\\", "/").split("/")
        : [];
      const filename = path.pop();
      if (path[0] === "" || !validImagePath(filename, path.join("/"))) {
        throw new Error("请先在加载图像节点中选择一张可用的图像。");
      }
      return { filename, type: annotation?.[1] ?? "input", subfolder: path.join("/") };
    }
    if (source.inputs?.length !== 1 || source.outputs?.length !== 1) return null;
    link = inputLink(source, 0);
  }
  return null;
}

function validImagePath(filename, subfolder) {
  if (typeof filename !== "string" || typeof subfolder !== "string") return false;
  const validPart = part => part && part !== "." && part !== ".." && !/[\\/:\x00-\x1f\x7f]/.test(part);
  if (!subfolder && /^blake3:[a-f0-9]{64}$/i.test(filename)) return true;
  return Boolean(validPart(filename) && !filename.includes("..") &&
    (!subfolder || subfolder.split("/").every(validPart)));
}

function localRequest(route, options) {
  const location = window.location;
  if (new URL(api.apiURL(route), location.href).origin !== location.origin) {
    throw new Error("参考图必须来自同源 ComfyUI。");
  }
  return api.fetchApi(route, { ...options, redirect: "error" });
}

async function downloadImage({ filename, type, subfolder = "" }, signal) {
  if (!IMAGE_TYPES.has(type) || !validImagePath(filename, subfolder)) {
    throw new Error("ComfyUI 返回了无效的参考图路径。");
  }
  const query = new URLSearchParams({ filename, type, subfolder });
  const response = await localRequest("/view?" + query, { signal });
  if (!response.ok) throw new Error(`无法读取上游参考图（HTTP ${response.status}）。`);
  if (Number(response.headers.get("Content-Length")) > MAX_REFERENCE_BYTES) {
    throw new Error("上游参考图超过 24 MiB。");
  }
  const blob = await response.blob();
  signal?.throwIfAborted();
  if (blob.size > MAX_REFERENCE_BYTES) throw new Error("上游参考图超过 24 MiB。");
  if (!blob.size || !blob.type.startsWith("image/")) throw new Error("上游没有返回有效的图像。");
  return { blob, name: filename };
}

function promptNodeId(node, output, label) {
  const root = app.rootGraph ?? app.graph;
  if (!root || node.graph === root || node.graph?.isRootGraph) return String(node.id);
  const ids = Object.keys(output).filter(id => {
    if (!id.endsWith(`:${node.id}`)) return false;
    const path = id.split(":");
    const leaf = path.pop();
    const graph = path.reduce((parent, hostId) => parent?.getNodeById?.(hostId)?.subgraph, root);
    return graph?.getNodeById?.(leaf) === node;
  });
  if (ids.length !== 1) throw new Error(`无法确定当前子图的${label}连接。`);
  return ids[0];
}

function isPromptLink(value) {
  return Array.isArray(value) && value.length === 2 &&
    (typeof value[0] === "string" || Number.isInteger(value[0])) &&
    Number.isInteger(value[1]) && value[1] >= 0;
}

async function upstreamPrompt(node, { input, label, sourceType, previewId, classType, previewInput }, serializeGraph) {
  const { output } = await serializeGraph();
  const poseId = promptNodeId(node, output, label);
  const source = output[poseId]?.inputs?.[input];
  if (!isPromptLink(source)) throw new Error(`${label}连接没有可运行的上游${sourceType}，请检查连接和节点状态。`);

  const dependencies = new Map();
  const pending = [String(source[0])];
  while (pending.length) {
    const id = pending.pop();
    if (dependencies.has(id)) continue;
    if (id === poseId || !Object.hasOwn(output, id)) throw new Error(`${label}依赖缺失或包含姿势工作台本身。`);
    const entry = output[id];
    dependencies.set(id, entry);
    for (const input of Object.values(entry.inputs)) {
      if (isPromptLink(input)) pending.push(String(input[0]));
    }
  }

  while (dependencies.has(previewId)) previewId += "_";
  dependencies.set(previewId, { class_type: classType, inputs: { [previewInput]: source } });
  return { previewId, prompt: Object.fromEntries(dependencies) };
}

function waitForPoll(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function previewMessage(value) {
  if (typeof value !== "string") return "";
  const line = value.trim().split(/[\r\n]/, 1)[0];
  // The queue retains the full diagnostic. Keep paths and image filenames out of the editor.
  if (/\b[a-z]:[\\/]|\\\\|(?:^|[\s"'(])\/[^/\s]+\/|\.(?:avif|bmp|exr|gif|heic|heif|jpe?g|jxl|png|svg|tiff?|webp)\b/i.test(line)) {
    return "";
  }
  return line.length > 240 ? line.slice(0, 239) + "…" : line;
}

function previewNode(nodeId, nodeType) {
  const id = previewMessage(typeof nodeId === "number" ? String(nodeId) : nodeId);
  const context = [previewMessage(nodeType), id && `#${id}`].filter(Boolean).join(" ");
  return context ? `（${context}）` : "";
}

function rejectedPreview(result, httpStatus, label) {
  for (const [id, node] of Object.entries(result?.node_errors ?? {})) {
    if (!Array.isArray(node?.errors)) continue;
    for (const error of node.errors) {
      const detail = previewMessage(error?.details) || previewMessage(error?.extra_info?.input_name);
      const reason = [...new Set([previewMessage(error?.message), detail].filter(Boolean))].join("：");
      if (reason) return `无法运行上游${label}${previewNode(id, node.class_type)}：${reason}`;
    }
  }
  const reason = previewMessage(result?.error?.details) || previewMessage(result?.error?.message) || `HTTP ${httpStatus}`;
  return `无法运行上游${label}：${reason}`;
}

function failedPreview(status, label) {
  const events = Array.isArray(status.messages) ? status.messages : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    const [type, data] = Array.isArray(event) ? event : [event?.type, event?.data];
    if (type !== "execution_interrupted" && type !== "execution_error") continue;
    const context = previewNode(data?.node_id, data?.node_type);
    if (type === "execution_interrupted") return `上游${label}运行已中断${context}。`;
    const reason = previewMessage(data?.exception_message);
    return reason ? `上游${label}运行失败${context}：${reason}` : `上游${label}运行失败${context}，请查看 ComfyUI 队列。`;
  }
  return `上游${label}运行失败，请查看 ComfyUI 队列。`;
}

async function executePreview({ previewId, prompt }, label, signal) {
  signal?.throwIfAborted();
  const queued = await localRequest("/prompt", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", "Comfy-Usage-Source": "comfyui-frontend" },
    body: JSON.stringify({ prompt, partial_execution_targets: [previewId] }),
  });
  const result = await queued.json().catch(() => null);
  signal?.throwIfAborted();
  if (!queued.ok || typeof result?.prompt_id !== "string" || !result.prompt_id) {
    throw new Error(rejectedPreview(result, queued.status, label));
  }

  const { prompt_id: id } = result;
  const deadline = performance.now() + PREVIEW_TIMEOUT;
  while (performance.now() < deadline) {
    const history = await localRequest(`/history/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
    if (!history.ok) throw new Error(`无法读取上游运行结果（HTTP ${history.status}）。`);
    const record = (await history.json())[id];
    signal?.throwIfAborted();
    if (record?.status?.status_str === "error") {
      throw new Error(failedPreview(record.status, label));
    }
    if (record?.status?.completed || record?.status?.status_str === "success") {
      return record.outputs?.[previewId];
    }
    await waitForPoll(POLL_INTERVAL, signal);
  }
  throw new Error(`等待上游${label}超时，请查看 ComfyUI 队列。`);
}

export async function readConnectedPoseImage(node, signal, serializeGraph = () => app.graphToPrompt()) {
  signal?.throwIfAborted();
  const link = linkedInput(node, POSE_REFERENCE_INPUT);
  if (!link) throw new Error("请先将图像节点连接到参考图输入。");
  const selected = selectedLoadImage(node.graph, link);
  if (selected) return downloadImage(selected, signal);

  const preview = await upstreamPrompt(node, { input: POSE_REFERENCE_INPUT, label: "参考图", sourceType: "图像",
    previewId: "eagle_pose_reference", classType: "PreviewImage", previewInput: "images" }, serializeGraph);
  const image = (await executePreview(preview, "参考图", signal))?.images?.[0];
  if (image?.type !== "temp") throw new Error("上游运行结束，但没有生成参考图。");
  return downloadImage(image, signal);
}

export async function readConnectedPoseModel(node, signal, serializeGraph) {
  signal?.throwIfAborted();
  if (!hasConnectedPoseModel(node)) throw new Error("请先将网格节点连接到角色网格输入。");
  const preview = await upstreamPrompt(node, { input: POSE_MODEL_INPUT, label: "角色网格", sourceType: "网格",
    previewId: "eagle_pose_model", classType: "EaglePosePreviewMesh", previewInput: "mesh" }, serializeGraph);
  const digest = (await executePreview(preview, "角色网格", signal))?.model_asset?.[0];
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error("上游运行结束，但没有生成有效的角色网格。");
  }
  return digest;
}
