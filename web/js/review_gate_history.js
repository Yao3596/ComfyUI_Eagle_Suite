import { api } from "../../../scripts/api.js";

export function previewImagePath(item) {
  const query = new URLSearchParams({ filename: item.filename, type: "temp" });
  if (item.subfolder) query.set("subfolder", item.subfolder);
  return "/view?" + query;
}

async function existingImages(items, signal) {
  const available = [];
  // Keep batch indices aligned with reference images, with a bounded number
  // of outstanding HEAD requests even for a large image batch.
  for (let i = 0; i < items.length; i += 4) {
    const chunk = await Promise.all(items.slice(i, i + 4).map(async (item) => {
      if (!item?.filename || item.type !== "temp") return null;
      const file = await api.fetchApi(previewImagePath(item), { method: "HEAD", signal });
      if (file.status === 404) return null;
      if (!file.ok) throw new Error("读取历史原图失败（HTTP " + file.status + "）");
      return item;
    }));
    available.push(...chunk);
  }
  return available;
}

function savedSource(workflow, gate, slot) {
  const id = gate.inputs?.[slot]?.link;
  if (id == null) return null;
  const link = workflow.links?.find((item) => String(Array.isArray(item) ? item[0] : item.id) === String(id));
  if (!link) return null;
  const origin = Array.isArray(link) ? link[1] : link.origin_id;
  const output = Array.isArray(link) ? link[2] : link.origin_slot;
  const source = workflow.nodes.find((item) => String(item.id) === String(origin));
  return JSON.stringify([String(origin), output, source?.type]);
}

function currentSource(node, slot) {
  const link = node.getInputLink?.(slot);
  if (!link) return null;
  return JSON.stringify([String(link.origin_id), link.origin_slot, node.graph?.getNodeById(link.origin_id)?.type]);
}

// Search one page at a time. Approval-only and partial executions can appear
// between previews, and the same numeric node ID can exist in other workflows.
export async function findReviewPreview(node, offset, signal) {
  const graphId = node.graph?.id;
  const valueSource = currentSource(node, 0);
  if (!graphId || !valueSource) return {};
  const query = new URLSearchParams({ workflow_id: graphId, limit: "16", offset: String(offset) });
  const options = { signal };
  const listing = await api.fetchApi("/jobs?" + query, options);
  if (!listing.ok) throw new Error("读取运行历史失败（HTTP " + listing.status + "）");
  const { jobs = [], pagination } = await listing.json();
  let missing = false;
  for (const job of jobs) {
    if (!job.id || job.workflow_id !== graphId || job.outputs_count === 0) continue;
    const details = await api.fetchApi("/history/" + encodeURIComponent(job.id), options);
    if (details.status === 404) continue;
    if (!details.ok) throw new Error("读取预览记录失败（HTTP " + details.status + "）");
    const record = (await details.json())[job.id];
    const payload = record?.outputs?.[node.id]?.eagle_review?.[0];
    if (!Array.isArray(payload?.images) || !payload.images.length) continue;
    const workflow = payload.workflow || record.prompt?.[3]?.extra_pnginfo?.workflow;
    const gate = workflow?.nodes?.find((item) => String(item.id) === String(node.id));
    if (workflow?.id !== graphId || gate?.type !== node.type || savedSource(workflow, gate, 0) !== valueSource) continue;
    const available = await existingImages(payload.images, signal);
    const images = available.filter(Boolean);
    if (!images.length) { missing = true; continue; }
    const refSlot = gate.inputs.findIndex((input) => input.name === "对比图像");
    const refSource = refSlot >= 0 ? savedSource(workflow, gate, refSlot) : null;
    const refs = refSource && refSource === currentSource(node, refSlot) && Array.isArray(payload.reference_images)
      ? await existingImages(payload.reference_images, signal) : [];
    let referenceImages = [];
    if (refs.length && refSource === currentSource(node, refSlot)) {
      referenceImages = refs.length === 1 ? refs : available.flatMap((item, index) => item ? [refs[index]] : []);
    }
    return { candidate: { images, imageIndex: 0, referenceImages, summary: payload.summary || "", workflow } };
  }
  return { missing, nextOffset: jobs.length > 0 && pagination?.has_more ? offset + jobs.length : null };
}
