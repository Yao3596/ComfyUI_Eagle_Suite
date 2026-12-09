/** Local-only model management. Every scan and recycle operation is explicit. */
import { h, ref, nextTick } from "../lib/vue.esm-browser.js";

const FILE_KIND_LABELS = new Map([
  ["model", "模型"], ["metadata", "元数据"], ["preview", "封面"], ["trigger", "触发词"]
]);

export function createLoraModelManager(options) {
  const scanOpen = ref(false);
  const deleteOpen = ref(false);
  const job = ref(null);
  const scanBusy = ref(false);
  const scanError = ref("");
  const cancelBusy = ref(false);
  const deleteTarget = ref(null);
  const plan = ref(null);
  const previewBusy = ref(false);
  const deleting = ref(false);
  const deleteError = ref("");
  const deleteFailures = ref([]);
  const notice = ref("");
  const removedIds = new Set();
  let disposed = false;
  let pollTimer = null;
  let pollController = null;
  let pollEpoch = 0;
  let previewController = null;
  let previewEpoch = 0;
  let deleteRoot = null;

  function updateJob(value) {
    job.value = { ...value, groups: (value.groups || []).map(group => ({
      ...group, items: (group.items || []).filter(item => !removedIds.has(String(item.id)) && !options.isRemoved?.(item.id))
    })).filter(group => group.items.length > 1) };
  }

  function pauseChanged() {
    options.onManagingChange?.(!disposed && (scanOpen.value || deleteOpen.value || deleting.value));
  }

  async function request(path, body, signal) {
    const response = await fetch("/lora_gallery/manage/" + path, body === undefined ? { signal, cache: "no-store" } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal
    });
    if (response.status === 404) throw new Error("模型管理后端尚未加载，请重启 ComfyUI 后再试");
    let result;
    try { result = await response.json(); }
    catch (_) { throw new Error("模型管理返回了无效响应（HTTP " + response.status + "）"); }
    // Partial deletion replies still carry the ids which actually disappeared.
    if (!response.ok && !result.error) result.error = "HTTP " + response.status;
    return result;
  }

  function stopPolling() {
    if (pollTimer != null) clearTimeout(pollTimer);
    pollTimer = null;
    pollEpoch += 1;
    pollController?.abort();
    pollController = null;
  }

  function schedulePoll() {
    if (disposed || !scanOpen.value || job.value?.status !== "running") return;
    if (pollTimer != null) clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 700);
  }

  async function poll() {
    pollTimer = null;
    if (disposed || !scanOpen.value || !job.value?.id || job.value.status !== "running") return;
    const epoch = ++pollEpoch;
    const controller = new AbortController();
    pollController?.abort();
    pollController = controller;
    try {
      const result = await request("scan?job_id=" + encodeURIComponent(job.value.id), undefined, controller.signal);
      if (disposed || epoch !== pollEpoch || !scanOpen.value) return;
      if (!result.success || !result.job) throw new Error(result.error || "读取查重进度失败");
      updateJob(result.job);
      scanError.value = result.job.error || "";
      schedulePoll();
    } catch (error) {
      if (error.name !== "AbortError" && !disposed && epoch === pollEpoch) scanError.value = error.message;
    } finally {
      if (pollController === controller) pollController = null;
    }
  }

  function openScan() {
    if (disposed) return;
    scanOpen.value = true;
    notice.value = "";
    pauseChanged();
    if (job.value?.status === "running") void poll();
  }

  function closeScan() {
    if (deleting.value) return;
    scanOpen.value = false;
    stopPolling(); // Closing the panel does not cancel the backend job.
    pauseChanged();
  }

  async function startScan() {
    if (disposed || scanBusy.value || cancelBusy.value || job.value?.status === "running") return;
    stopPolling();
    scanBusy.value = true;
    scanError.value = "";
    try {
      const result = await request("scan", {});
      if (disposed) return;
      if (!result.success || !result.job) throw new Error(result.error || "启动查重失败");
      updateJob(result.job);
      scanError.value = result.job.error || "";
      schedulePoll();
    } catch (error) {
      if (!disposed) scanError.value = error.message;
    } finally { scanBusy.value = false; }
  }

  async function cancelScan() {
    if (disposed || cancelBusy.value || job.value?.status !== "running") return;
    const cancelledJobId = job.value.id;
    stopPolling();
    cancelBusy.value = true;
    scanError.value = "";
    try {
      const result = await request("scan/cancel", { job_id: cancelledJobId });
      if (disposed || job.value?.id !== cancelledJobId) return;
      if (!result.success || !result.job) throw new Error(result.error || "取消扫描失败");
      updateJob(result.job);
    } catch (error) {
      if (!disposed && job.value?.id === cancelledJobId) scanError.value = error.message;
    } finally {
      cancelBusy.value = false;
      schedulePoll();
    }
  }

  function validPlan(value) {
    return value?.mode === "recycle" && value.token && Array.isArray(value.models) && value.models.length &&
      value.models.every(model => Array.isArray(model.files) && model.files.length && model.files.every(file => file.path));
  }

  async function previewDelete(item) {
    if (disposed || deleting.value || !item || options.isRemoved?.(item.id)) return;
    previewController?.abort();
    const epoch = ++previewEpoch;
    const controller = new AbortController();
    previewController = controller;
    deleteTarget.value = item;
    deleteOpen.value = true;
    plan.value = null;
    deleteError.value = "";
    deleteFailures.value = [];
    notice.value = "";
    previewBusy.value = true;
    pauseChanged();
    nextTick(() => deleteRoot?.querySelector(".lg-delete-cancel")?.focus());
    try {
      const result = await request("delete/preview", { ids: [item.id] }, controller.signal);
      if (disposed || epoch !== previewEpoch || !deleteOpen.value) return;
      if (!result.success) throw new Error(result.error || "读取删除文件清单失败");
      if (!validPlan(result)) throw new Error("未获得完整的回收站文件清单，请重新预览");
      plan.value = result;
    } catch (error) {
      if (error.name !== "AbortError" && !disposed && epoch === previewEpoch) deleteError.value = error.message;
    } finally {
      if (epoch === previewEpoch) previewBusy.value = false;
      if (previewController === controller) previewController = null;
    }
  }

  function closeDelete() {
    if (deleting.value) return;
    previewEpoch += 1;
    previewController?.abort();
    previewController = null;
    previewBusy.value = false;
    deleteOpen.value = false;
    deleteTarget.value = null;
    plan.value = null;
    deleteError.value = "";
    deleteFailures.value = [];
    pauseChanged();
  }

  async function confirmDelete() {
    if (disposed || deleting.value || previewBusy.value || !validPlan(plan.value)) return;
    const approved = plan.value;
    const expiry = typeof approved.expires_at === "number" ? approved.expires_at * 1000 : Date.parse(approved.expires_at);
    if (Number.isFinite(expiry) && expiry <= Date.now()) {
      plan.value = null;
      deleteError.value = "预览已过期，请重新预览";
      return;
    }
    deleting.value = true;
    deleteError.value = "";
    try {
      // The server owns the exact manifest. Never submit paths or guessed files.
      const result = await request("delete", { token: approved.token });
      const deleted = Array.isArray(result.deleted_ids) ? result.deleted_ids : [];
      if (deleted.length) options.onDeleted?.(deleted);
      if (disposed) return;
      plan.value = null; // Tokens are consumed even for partial failure.
      if (!result.success) {
        deleteFailures.value = (Array.isArray(result.failed) ? result.failed : []).map(file => ({ ...file, preserved: false }))
          .concat((Array.isArray(result.skipped) ? result.skipped : []).map(file => ({ ...file, preserved: true })));
        if (deleteTarget.value && deleted.some(id => String(id) === String(deleteTarget.value.id))) {
          deleteTarget.value = null;
          deleteError.value = "模型已移入回收站，以下关联文件已保留；可解除占用后手动清理";
        } else {
          deleteError.value = (result.error || "部分文件未能移入回收站") + "；请重新预览后再试";
        }
      } else {
        notice.value = "已移入回收站：" + deleted.length + " 个模型，" + (result.recycled_file_count || 0) + " 个文件";
        deleteOpen.value = false;
        deleteTarget.value = null;
      }
    } catch (error) {
      if (!disposed) {
        plan.value = null;
        deleteError.value = error.message + "；请重新预览后再试";
      }
    } finally {
      deleting.value = false;
      if (!disposed) pauseChanged();
    }
  }

  function removeDeleted(ids) {
    ids.forEach(id => removedIds.add(String(id)));
    if (job.value) updateJob(job.value);
    if (!deleting.value && deleteTarget.value && removedIds.has(String(deleteTarget.value.id))) {
      previewEpoch += 1;
      previewController?.abort();
      previewBusy.value = false;
      plan.value = null;
      deleteTarget.value = null;
      deleteError.value = "该模型已在其他画廊移入回收站";
    }
  }

  function stopEvent(event) { event.stopPropagation(); }
  function modalKeys(event, close) {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); close(); }
  }
  function button(label, action, disabled, extra) {
    return h("button", { class: "lg-btn", type: "button", disabled: !!disabled, onClick: action, ...extra }, label);
  }

  function render() {
    const scan = job.value;
    const statusNames = { running: "扫描中", complete: "扫描完成", cancelled: "扫描已取消", error: "扫描失败" };
    const groups = scan?.groups || [];
    const scanModal = scanOpen.value ? h("div", {
      class: "lg-modal lg-manager-modal", role: "dialog", "aria-label": "模型查重", "aria-modal": "true",
      onClick: stopEvent, onPointerdown: stopEvent, onKeydown: event => modalKeys(event, closeScan)
    }, [h("div", { class: "lg-modal-box lg-manager-box" }, [
      h("div", { class: "lg-modal-hd" }, "模型查重"),
      h("div", { class: "lg-manager-body" }, [
        h("p", { class: "lg-manager-tip" }, "扫描全部本地 LoRA；同大小文件按内容哈希确认重复。逐项查看后自行删除。"),
        h("div", { class: "lg-manager-actions" }, [
          button(scanBusy.value ? "启动中…" : "开始查重", startScan, scanBusy.value || cancelBusy.value || scan?.status === "running"),
          scan?.status === "running" ? button(cancelBusy.value ? "取消中…" : "取消扫描", cancelScan, cancelBusy.value) : null,
          scan?.status === "running" && scanError.value ? button("刷新进度", () => { scanError.value = ""; void poll(); }) : null
        ]),
        scan ? h("div", { class: "lg-manager-progress", role: "status", "aria-live": "polite" }, [
          h("div", statusNames[scan.status] || scan.status),
          h("div", "已扫描 " + (scan.scanned || 0) + " / " + (scan.total || 0) + " · 候选 " + (scan.candidates || 0)),
          h("div", "已校验 " + options.formatSize(scan.bytes_hashed) + " / " + options.formatSize(scan.total_bytes)),
          scan.current ? h("div", { class: "lg-manager-path" }, scan.current) : null
        ]) : null,
        scanError.value ? h("div", { class: "lg-manager-error", role: "alert" }, scanError.value) : null,
        scan?.status === "complete" && !groups.length ? h("div", { class: "lg-manager-tip" }, "未发现重复模型") : null,
        ...groups.map(group => h("section", { class: "lg-duplicate-group", key: group.hash }, [
          h("div", { class: "lg-duplicate-heading" }, group.items.length + " 个相同模型 · " + options.formatSize(group.size)),
          h("div", { class: "lg-manager-hash" }, "SHA256 " + group.hash),
          ...(group.items || []).map(item => h("div", { class: "lg-duplicate-item", key: item.id }, [
            h("img", { class: "lg-manager-thumb", src: options.thumbnailUrl(item.id), loading: "lazy", decoding: "async", alt: "" }),
            h("div", { class: "lg-manager-model-info" }, [
              h("div", { class: "lg-manager-model-name" }, item.name || item.fileName),
              h("div", { class: "lg-manager-path" }, item.path || [item.folderPath, item.fileName].filter(Boolean).join("/")),
              h("div", { class: "lg-manager-tip" }, options.formatSize(item.size))
            ]),
            button("删除此模型", () => { void previewDelete(item); }, deleting.value)
          ]))
        ]))
      ]),
      h("div", { class: "lg-modal-ft" }, [button("关闭", closeScan, deleting.value)])
    ])]) : null;

    const approved = plan.value;
    const deleteModal = deleteOpen.value ? h("div", {
      class: "lg-modal lg-delete-modal", ref: element => { deleteRoot = element; },
      role: "dialog", "aria-label": "删除模型与关联文件", "aria-modal": "true",
      onClick: stopEvent, onPointerdown: stopEvent, onKeydown: event => modalKeys(event, closeDelete)
    }, [h("div", { class: "lg-modal-box lg-manager-box" }, [
      h("div", { class: "lg-modal-hd" }, "删除模型与关联文件"),
      h("div", { class: "lg-manager-body" }, [
        previewBusy.value ? h("div", { class: "lg-manager-tip" }, "正在读取文件清单…") : null,
        deleteError.value ? h("div", { class: "lg-manager-error", role: "alert" }, deleteError.value) : null,
        ...deleteFailures.value.map((file, index) => h("div", { class: file.preserved ? "lg-delete-skipped" : "lg-delete-failed", key: file.path + index }, [
          h("strong", file.preserved ? "已保留关联文件" : "未移入回收站"),
          h("div", { class: "lg-manager-path" }, file.path),
          h("div", { class: file.preserved ? "lg-manager-tip" : "lg-manager-error" }, file.error || file.reason)
        ])),
        approved ? h("div", { class: "lg-manager-tip" }, "以下 " + approved.file_count + " 个文件将移入回收站，共 " + options.formatSize(approved.total_bytes)) : null,
        ...(approved?.models || []).map(model => h("section", { class: "lg-delete-model-group", key: model.id }, [
          h("strong", { class: "lg-delete-model-name" }, model.name || model.id),
          h("div", { class: "lg-manager-path" }, model.path),
          ...(model.files || []).map(file => h("div", { class: "lg-delete-file", key: file.path }, [
            h("span", { class: "lg-manager-path" }, file.path),
            h("span", { class: "lg-manager-tip" }, (FILE_KIND_LABELS.get(file.kind) || "文件") + " · " + options.formatSize(file.size))
          ]))
        ])),
        ...(approved?.skipped || []).map((file, index) => h("div", { class: "lg-delete-skipped", key: file.path + index }, [
          h("strong", "保留共享或无关文件"), h("div", { class: "lg-manager-path" }, file.path), h("div", file.reason)
        ]))
      ]),
      h("div", { class: "lg-modal-ft lg-manager-actions" }, [
        !approved && !previewBusy.value && deleteTarget.value ? button("重新预览", () => { void previewDelete(deleteTarget.value); }, deleting.value) : null,
        button(deleting.value ? "移入中…" : "移入回收站", confirmDelete, deleting.value || previewBusy.value || !validPlan(approved), { class: "lg-btn lg-btn-primary lg-delete-confirm" }),
        button("取消", closeDelete, deleting.value, { class: "lg-btn lg-delete-cancel" })
      ])
    ])]) : null;
    return [scanModal, deleteModal, notice.value ? h("div", { class: "lg-manager-notice", role: "status" }, [
      h("span", notice.value), button("关闭提示", () => { notice.value = ""; })
    ]) : null];
  }

  function dispose() {
    disposed = true;
    stopPolling();
    previewEpoch += 1;
    previewController?.abort();
    previewController = null;
  }

  return { openScan, previewDelete, render, removeDeleted, dispose };
}

export const LORA_MODEL_MANAGER_CSS = `
.lg-manager-modal{z-index:11000!important}.lg-delete-modal{z-index:12000!important}
.lg-modal-box.lg-manager-box{display:flex;flex-direction:column;width:min(900px,calc(100% - 20px));max-width:calc(100% - 20px);max-height:calc(100% - 20px);min-height:0;box-sizing:border-box;background:var(--eagle-vue-surface,#16161e)}
.lg-manager-body{padding:10px 12px;overflow:auto;min-height:0;flex:1;color:var(--eagle-vue-text,#c8c8cc)}
.lg-manager-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.lg-manager-actions .lg-btn{white-space:nowrap}
.lg-manager-tip{font-size:11px;color:var(--eagle-vue-muted,#999);margin:4px 0 8px}
.lg-manager-progress{font-size:12px;padding:8px;margin:8px 0;border:1px solid var(--eagle-vue-border,#333);border-radius:5px}
.lg-manager-error{padding:8px;border:1px solid #a45050;background:rgba(170,60,60,.12);color:#eea5a5;font-size:12px;overflow-wrap:anywhere;margin:8px 0}
.lg-duplicate-group,.lg-delete-model-group{border:1px solid var(--eagle-vue-border,#333);border-radius:6px;padding:8px;margin:8px 0;min-width:0}
.lg-duplicate-heading,.lg-manager-model-name{font-weight:600;font-size:12px;overflow-wrap:anywhere}
.lg-manager-hash{font-size:10px;color:var(--eagle-vue-muted,#999);overflow-wrap:anywhere;margin:3px 0}
.lg-duplicate-item{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid var(--eagle-vue-border,#333);flex-wrap:wrap;min-width:0}
.lg-manager-thumb{width:52px;height:66px;object-fit:contain;background:#111;border-radius:4px;flex:0 0 auto}
.lg-manager-model-info{flex:1 1 130px;min-width:0}.lg-manager-path{font-size:11px;overflow-wrap:anywhere;white-space:pre-wrap;word-break:break-word;min-width:0}
.lg-delete-file{display:flex;flex-direction:column;gap:2px;padding:5px 0;border-top:1px solid var(--eagle-vue-border,#333)}
.lg-delete-skipped{font-size:11px;margin-top:8px;padding:7px;border-left:2px solid #ad9459;overflow-wrap:anywhere}
.lg-manager-notice{position:absolute;bottom:10px;left:10px;right:10px;z-index:100;padding:8px;border:1px solid var(--eagle-vue-border,#333);border-radius:5px;background:var(--eagle-vue-panel,#1a1a22);display:flex;gap:8px;justify-content:space-between;align-items:center;font-size:12px}
.lg-delete-model-btn{position:absolute;bottom:6px;left:6px;z-index:6;padding:3px 6px;border:1px solid #8d5656;border-radius:4px;background:rgba(65,30,30,.92);color:#f1c0c0;font-size:10px;cursor:pointer;opacity:0}
.lg-card:hover .lg-delete-model-btn,.lg-card:focus-within .lg-delete-model-btn{opacity:1}
`;
