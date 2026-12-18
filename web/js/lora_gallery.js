/**
 * Eagle Suite - LoRA Gallery Node (Vue 3)
 * 高性能 LoRA 视觉加载器：文件夹树、搜索、分页、多选、权重、触发词、Civitai 链接
 */
import { app } from "../../../scripts/app.js";
import { createApp, h, ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from "../lib/vue.esm-browser.js";
import { loadGalleryWhenVisible, fetchGalleryReadJson } from "./gallery_visibility.js";
import { createLoraAutoEnrichScheduler } from "./lora_auto_enrich.js";
import { redactSecretWidgetFromWorkflow } from "./workflow_secret_redaction.js";
import { dropAfterMidpoint, moveKey, startRowDrag } from "./reorder_utils.js";
import { bindNodeWidgetScroll } from "./node_scroll.js";
import { createLoraModelManager, LORA_MODEL_MANAGER_CSS } from "./lora_model_manager.js";
import "./eagle_vue_theme.js";

var removedModelIds = new Set();
var modelsDeletedEvent = "eagle-lora-models-deleted";
var modelProfileEvent = "eagle-lora-model-profile";
function availableModels(list) {
  return (list || []).filter(function(item) { return item && !removedModelIds.has(String(item.id)); });
}

// Several LoRA galleries often show the same models. Share automatic cover and
// metadata requests so each model is fetched once and large hashes run serially.
var autoPreviewRequests = new Map();
var autoPreviewTail = Promise.resolve();
function queueAutoPreviewRequest(id, apiKey) {
  var existing = autoPreviewRequests.get(id);
  if (existing) return existing;
  var request = autoPreviewTail.then(function() {
    if (removedModelIds.has(String(id))) return { success: false, error: "模型已移除" };
    return fetch("/lora_gallery/download_preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: id, api_key: apiKey, complete_info: true })
    }).then(function(response) { return response.json(); });
  });
  autoPreviewTail = request.then(function() {}, function() {});
  autoPreviewRequests.set(id, request);
  request.then(function() {
    setTimeout(function() {
      if (autoPreviewRequests.get(id) === request) autoPreviewRequests.delete(id);
    }, 30000);
  }, function() {
    setTimeout(function() {
      if (autoPreviewRequests.get(id) === request) autoPreviewRequests.delete(id);
    }, 30000);
  });
  return request;
}

var autoEnrichment = createLoraAutoEnrichScheduler({
  readCatalog: function() { return fetchGalleryReadJson("/lora_gallery/quick_list"); },
  completeItem: queueAutoPreviewRequest,
});

// ============================================================
// 文件夹树（复用 Eagle Gallery 逻辑）
// ============================================================
var galleryIconPaths = {
  tree: "M5 4v14m0-10h6m-6 7h6m0-9h7v4h-7zm0 7h7v4h-7z",
  duplicates: "M10 4H5a1 1 0 0 0-1 1v11m4-10h9a1 1 0 0 1 1 1v3m-9 0v8h4m2-4a3 3 0 1 0 6 0 3 3 0 1 0-6 0m5.2 2.2L22 18",
  collapse: "M3 5h18v14H3zM3 9h18m-12 7 3-3 3 3",
  expand: "M3 5h18v14H3zM3 9h18m-12 4 3 3 3-3",
  refresh: "M20 8V3m0 5h-5m5-1a8 8 0 1 0 .1 10",
  clearSelection: "M9 5H5v14h14v-4M12 6l6 6m0-6-6 6",
  cover: "M12 4H4v16h16v-9M4 16l5-5 4 4 2-2 5 5m-4-13h6m-3-3v6",
  settings: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4",
  clear: "m6 6 12 12M18 6 6 18",
  ascending: "m5 8 4-4 4 4M9 4v16m6-13h3m-3 5h5m-5 5h7",
  descending: "m5 16 4 4 4-4M9 4v16m6-13h7m-7 5h5m-5 5h3",
  folder: "M3 6h7l2 2h9v10H3z",
  favorite: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z",
  note: "M12 5H5v14h14v-7M10 14l1-4 7-7 3 3-7 7z",
};

function galleryIcon(name) {
  return h("svg", {
    class: "lg-icon", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.65,
    "stroke-linejoin": "round", "stroke-linecap": "round", "aria-hidden": "true", focusable: "false",
  }, [h("path", { d: galleryIconPaths[name] })]);
}

function galleryIconButton(icon, label, attrs) {
  return h("button", {
    ...attrs, class: ["lg-btn", "lg-icon-btn", attrs.class],
    type: "button", title: attrs.title || label, "aria-label": label,
  }, [galleryIcon(icon)]);
}

var FolderTree = {
  name: "FolderTree",
  props: { folders: Array, selectedId: String, onSelect: Function, query: String, revealParents: Array },
  setup: function(props) {
    var expanded = ref({});
    watch(function() { return props.revealParents; }, function(parents) {
      parents.forEach(function(folder) { expanded.value[folder.id] = true; });
    });
    function toggle(f) { expanded.value[f.id] = !expanded.value[f.id]; }
    function matchQuery(name) {
      var q = (props.query || "").trim().toLowerCase();
      if (!q) return true;
      return (name || "").toLowerCase().indexOf(q) >= 0;
    }
    function anyChildMatch(folder) {
      if (!folder.children || folder.children.length === 0) return false;
      for (var i = 0; i < folder.children.length; i++) {
        var c = folder.children[i];
        if (matchQuery(c.name) || anyChildMatch(c)) return true;
      }
      return false;
    }
    function renderNode(folder, level) {
      var q = (props.query || "").trim().toLowerCase();
      if (q && !matchQuery(folder.name) && !anyChildMatch(folder)) return null;
      var hasKids = folder.children && folder.children.length > 0;
      var isOpen = expanded.value[folder.id] || (q && anyChildMatch(folder));
      var isSel = props.selectedId === folder.id;
      var indent = level * 16;
      var arrow = hasKids ? "\u25B6" : "";
      var arrCls = hasKids ? "ft-arr" + (isOpen ? " open" : "") : "ft-arr-place";
      var children = [h("div", {
        class: "ft-r" + (isSel ? " sel" : ""), style: "padding-left:" + (6 + indent) + "px;",
        onClick: function() { props.onSelect(folder); }
      }, [
        h("span", { class: arrCls, onClick: function(e) { e.stopPropagation(); toggle(folder); } }, arrow),
        h("span", { class: "ft-nm" }, folder.name || "")
      ])];
      if (hasKids && isOpen) {
        var cn = [];
        folder.children.forEach(function(c) {
          var node = renderNode(c, level + 1);
          if (node) cn.push(node);
        });
        if (cn.length > 0) children.push(h("div", cn));
      }
      return h("div", { key: folder.id }, children);
    }
    return function() {
      var list = props.folders || [];
      return h("div", { class: "ft-wrap" },
        list.length === 0 ? h("div", { class: "ft-empty" }, "无文件夹") :
          list.map(function(f) { return renderNode(f, 0); })
      );
    };
  }
};

// ============================================================
// 主组件
// ============================================================
var LoraGallery = {
  name: "LoraGallery",
  props: { node: { type: Object, required: true } },
  setup: function(props) {
    var rootElRef = null;

    var folders = ref([]);
    var folderId = ref("_all");
    var folderQuery = ref("");
    var revealParents = ref([]);
    var folderTrails = computed(function() {
      var trails = new Map();
      function addFolders(list, parents) {
        for (var folder of list) {
          var trail = parents.concat(folder);
          trails.set(folder.id, trail);
          if (folder.children?.length) addFolders(folder.children, trail);
        }
      }
      addFolders(folders.value, []);
      return trails;
    });

    var query = ref("");
    var searchKeyword = "";
    var searchTimer = null;
    var searchComposing = false;
    var items = ref([]);
    var page = ref(1);
    var pageSize = ref(32);
    var total = ref(0);
    var hasMore = ref(true);
    var loading = ref(false);
    var listRequestGeneration = 0;
    var selectedOnly = ref(false);
    var favoritesOnly = ref(false);
    var profileEditor = ref(null);
    var profileSaving = ref(new Set());
    var profileError = ref("");
    var profileRevision = 0;
    var profileChanges = new Map();
    var browseScrollTop = 0;
    // Keep observed cover geometry when cards are remounted so restoring a
    // deep browse position is not clamped before lazy images load again.
    var previewAspects = Object.create(null);

    var selectedIds = ref([]);
    var selectedDrop = ref(null);
    var draggedSelectedId = null;
    var weights = ref({});
    // “已选择”与“本次应用”是两个独立状态。关闭后仍保留顺序、权重和触发词，
    // 便于临时做 LoRA A/B，而不是只能把模型从列表中删除。
    var enabledMap = ref({});
    var selectedItems = ref({}); // id -> item 全局缓存，已选项跨文件夹保持可见
    var sortBy = ref("name");
    var sortDir = ref("asc");
    var apiKey = ref("");
    var showSettings = ref(false);
    var showTriggerEditor = ref(false);
    var triggerEditorTarget = ref(null); // {id, name, words}
    var civitaiWords = ref({});  // id -> [words...]
    var showDetails = ref(false);
    var detailsLoading = ref(false);
    var detailsError = ref("");
    var detailsData = ref(null);
    var detailsTarget = ref(null);
    var thumbRevision = ref({});
    var manualTriggers = ref("");
    var sideWidth = ref(160);
    var selectedWidth = ref(200);
    var sideRatio = ref(0.17);
    var selectedRatio = ref(0.22);
    var previewScale = ref(100);
    var collapseStorageKey = "eagle_lora_gallery_collapsed_" + String(props.node.id);
    var galleryCollapsed = ref(localStorage.getItem(collapseStorageKey) === "1");
    var showQuickPicker = ref(false);
    var quickLoading = ref(false);
    var quickError = ref("");
    var quickQuery = ref("");
    var quickItems = ref([]);
    var quickPath = ref([]);
    var quickHoverItem = ref(null);
    var quickLoaded = false;
    var documentClickHandler = null;
    var activeDragCleanup = null;
    var layoutResizeObserver = null;
    var restoreTimer = null;
    var stopVisibleLoad = null;
    var autoPreviewEnabled = ref(localStorage.getItem("eagle_lora_auto_preview") !== "0");
    var stopAutoEnrichment = null;
    var galleryVisible = false;
    var autoProgress = ref({ done: 0, total: 0, running: false });
    var destroyed = false;
    var managerPaused = false;
    var modelManager = createLoraModelManager({
      formatSize: formatSize,
      thumbnailUrl: thumbUrl,
      isRemoved: function(id) { return removedModelIds.has(String(id)); },
      onManagingChange: function(value) {
        managerPaused = value;
        updateAutoEnrichmentRegistration();
      },
      onDeleted: function(ids) {
        ids.forEach(function(id) { removedModelIds.add(String(id)); });
        window.dispatchEvent(new CustomEvent(modelsDeletedEvent, { detail: { deleted_ids: ids } }));
      }
    });

    function onModelsDeleted(event) {
      var ids = event.detail?.deleted_ids;
      if (destroyed || !Array.isArray(ids) || !ids.length) return;
      ids.forEach(function(id) { removedModelIds.add(String(id)); });
      var nextSelected = selectedIds.value.filter(function(id) { return !removedModelIds.has(String(id)); });
      var selectionChanged = nextSelected.length !== selectedIds.value.length || ids.some(function(id) {
        return id in weights.value || id in enabledMap.value;
      });
      selectedIds.value = nextSelected;
      items.value = availableModels(items.value);
      quickItems.value = availableModels(quickItems.value);
      ids.forEach(function(id) {
        delete weights.value[id];
        delete enabledMap.value[id];
        delete selectedItems.value[id];
        delete civitaiWords.value[id];
        delete thumbRevision.value[id];
        delete previewAspects[id];
        autoPreviewRequests.delete(id);
        profileChanges.delete(String(id));
      });
      if (quickHoverItem.value && removedModelIds.has(String(quickHoverItem.value.id))) quickHoverItem.value = null;
      if (detailsTarget.value && removedModelIds.has(String(detailsTarget.value.id))) closeDetails();
      if (triggerEditorTarget.value && removedModelIds.has(String(triggerEditorTarget.value.id))) closeTriggerEditor();
      if (profileEditor.value && removedModelIds.has(String(profileEditor.value.item.id))) profileEditor.value = null;
      modelManager.removeDeleted(ids);
      if (selectionChanged) syncSelection();
      // Invalidate earlier reads as well as filtering stale server catalog data.
      invalidateListRequest();
      page.value = 1;
      hasMore.value = true;
      quickLoaded = false;
      loadFolders();
      if (showQuickPicker.value) loadQuickItems(true);
      if (!galleryCollapsed.value) loadItems(1, false);
    }

    function onAutoEnrichmentResult(id, result) {
      if (destroyed || removedModelIds.has(String(id)) || !result?.success) return;
      var item = items.value.find(function(entry) { return entry.id === id; });
      var quickItem = quickItems.value.find(function(entry) { return entry.id === id; });
      var selectedItem = selectedItems.value[id];
      [item, quickItem, selectedItem].forEach(function(entry) {
        if (!entry) return;
        entry.hasPreview = result.hasPreview !== false;
        entry.hasModelInfo = !!result.hasModelInfo;
        if (result.civitaiId) entry.civitaiId = String(result.civitaiId);
        if (result.civitaiUrl) entry.civitaiUrl = result.civitaiUrl;
        if (Array.isArray(result.triggerWords) && result.triggerWords.length) entry.triggerWords = result.triggerWords;
      });
      if (result.hasPreview && (item || quickItem || selectedItem)) {
        thumbRevision.value[id] = String(Date.now());
        thumbRevision.value = Object.assign({}, thumbRevision.value);
      }
    }

    function updateAutoEnrichmentRegistration() {
      var shouldRegister = galleryVisible && !galleryCollapsed.value && autoPreviewEnabled.value && !managerPaused && !destroyed;
      if (shouldRegister && !stopAutoEnrichment) {
        stopAutoEnrichment = autoEnrichment.register({
          getApiKey: function() { return apiKey.value; },
          onResult: onAutoEnrichmentResult,
          onProgress: function(value) { autoProgress.value = value; },
        });
      } else if (!shouldRegister && stopAutoEnrichment) {
        stopAutoEnrichment();
        stopAutoEnrichment = null;
      }
    }

    function thumbUrl(id) {
      var revision = thumbRevision.value[id] || "0";
      return "/lora_gallery/thumbnail?id=" + encodeURIComponent(String(id)) + "&_v=" + encodeURIComponent(revision);
    }

    function fetchJson(url, options) {
      return fetch(url, options).then(function(response) {
        return response.text().then(function(text) {
          if (!text) {
            if (response.status === 404) {
              throw new Error("模型信息后端路由尚未加载，请重启 ComfyUI 后再试");
            }
            throw new Error("服务器返回空响应（HTTP " + response.status + "）");
          }
          try {
            var data = JSON.parse(text);
            if (!response.ok && !data.error) data.error = "HTTP " + response.status;
            return data;
          } catch (error) {
            throw new Error("服务器返回了非 JSON 响应（HTTP " + response.status + "）");
          }
        });
      });
    }

    function loadFolders() {
      fetchGalleryReadJson("/lora_gallery/folders").then(function(d) {
        if (d.success && Array.isArray(d.folders)) {
          var list = d.folders.slice();
          list.unshift({ id: "_all", name: "全部", children: [] });
          folders.value = list;
        }
      }).catch(function(e) { console.error("[LoraGallery] load folders failed", e); });
    }

    function loadQuickItems(force) {
      if (quickLoading.value) return;
      if (quickLoaded && !force) {
        cacheSelectedQuickItems();
        return;
      }
      quickLoading.value = true;
      quickError.value = "";
      var readRevision = profileRevision;
      fetchJson("/lora_gallery/quick_list").then(function(d) {
        quickLoading.value = false;
        if (!d.success) {
          quickError.value = d.error || "模型树加载失败";
          return;
        }
        quickItems.value = applyRecentProfiles(d.items, readRevision);
        if (force) quickPath.value = [];
        quickLoaded = true;
        cacheSelectedQuickItems();
      }).catch(function(e) {
        quickLoading.value = false;
        quickError.value = e && e.message ? e.message : "模型树加载失败";
      });
    }

    function cacheSelectedQuickItems() {
      quickItems.value.forEach(function(item) {
        if (selectedIds.value.indexOf(item.id) >= 0) selectedItems.value[item.id] = item;
      });
    }

    function setSelectedOnly(value) {
      var grid = rootElRef?.querySelector(".lg-grid");
      if (value && !selectedOnly.value) browseScrollTop = grid ? grid.scrollTop : 0;
      selectedOnly.value = !!value;
      // Saved selections may contain only names. Resolve their card metadata
      // across all folders without changing selection, weights or browse state.
      if (selectedOnly.value) loadQuickItems(false);
      nextTick(function() {
        var currentGrid = rootElRef?.querySelector(".lg-grid");
        if (currentGrid) currentGrid.scrollTop = selectedOnly.value ? 0 : browseScrollTop;
      });
    }

    function toggleFavorites() {
      favoritesOnly.value = !favoritesOnly.value;
      quickPath.value = [];
      quickHoverItem.value = null;
      doSearch();
    }

    function applyRecentProfiles(list, readRevision) {
      return availableModels(Array.isArray(list) ? list : []).map(function(item) {
        var update = profileChanges.get(String(item.id));
        return update && update.revision > readRevision ? { ...item, ...update.fields } : item;
      });
    }

    function onModelProfile(event) {
      var profile = event.detail;
      if (destroyed || removedModelIds.has(String(profile.id))) return;
      var fields = { favorite: profile.favorite === true, alias: profile.alias || "", note: profile.note || "" };
      profileChanges.set(String(profile.id), { revision: ++profileRevision, fields: fields });
      [items.value.find(function(item) { return item.id === profile.id; }),
        quickItems.value.find(function(item) { return item.id === profile.id; }),
        selectedItems.value[profile.id]].forEach(function(item) {
        if (item) Object.assign(item, fields);
      });
      if (!galleryCollapsed.value && (favoritesOnly.value || searchKeyword)) doSearch(true);
    }

    async function saveModelProfile(item, changes) {
      if (profileSaving.value.has(item.id)) return false;
      profileSaving.value.add(item.id);
      profileError.value = "";
      try {
        var profile = await fetchJson("/lora_gallery/profile", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: item.id, ...changes }),
        });
        if (!profile.success) throw new Error(profile.error || "模型资料保存失败");
        window.dispatchEvent(new CustomEvent(modelProfileEvent, { detail: profile }));
        return true;
      } catch (error) {
        profileError.value = error.message || "模型资料保存失败";
        return false;
      } finally {
        profileSaving.value.delete(item.id);
      }
    }

    function openProfileEditor(item) {
      profileError.value = "";
      profileEditor.value = { item: item, alias: item.alias || "", note: item.note || "" };
      nextTick(function() { rootElRef?.querySelector(".lg-profile-alias")?.focus(); });
    }

    function closeProfileEditor() {
      if (!profileEditor.value || profileSaving.value.has(profileEditor.value.item.id)) return;
      profileEditor.value = null;
      profileError.value = "";
    }

    async function submitProfileEditor(event) {
      event.preventDefault();
      var editor = profileEditor.value;
      if (editor && await saveModelProfile(editor.item, { alias: editor.alias, note: editor.note })) closeProfileEditor();
    }

    function toggleQuickPicker(e) {
      if (e) e.stopPropagation();
      showQuickPicker.value = !showQuickPicker.value;
      if (!showQuickPicker.value) quickHoverItem.value = null;
      if (showQuickPicker.value) loadQuickItems(false);
    }

    function buildQuickTree(list) {
      var root = { name: "全部模型", path: "", children: {}, items: [] };
      var libraries = {};
      (list || []).forEach(function(item) { if (item.library) libraries[item.library] = true; });
      var showLibraryRoot = Object.keys(libraries).length > 1;
      (list || []).forEach(function(item) {
        var current = root;
        var parts = String(item.folderPath || "").replace(/\\/g, "/").split("/").filter(function(part) { return part; });
        if (showLibraryRoot && item.library) parts.unshift(item.library);
        var pathParts = [];
        parts.forEach(function(part) {
          pathParts.push(part);
          if (!current.children[part]) {
            current.children[part] = { name: part, path: pathParts.join("/"), children: {}, items: [] };
          }
          current = current.children[part];
        });
        current.items.push(item);
      });
      return root;
    }

    function addQuickItem(item) {
      if (!item || removedModelIds.has(String(item.id)) || selectedIds.value.indexOf(item.id) >= 0) return;
      selectedIds.value.push(item.id);
      if (!(item.id in weights.value)) weights.value[item.id] = 1.0;
      enabledMap.value[item.id] = true;
      selectedItems.value[item.id] = item;
      syncSelection();
    }

    function setGalleryCollapsed(value) {
      galleryCollapsed.value = !!value;
      localStorage.setItem(collapseStorageKey, galleryCollapsed.value ? "1" : "0");
      updateAutoEnrichmentRegistration();
      cancelSearchTimer();
      resetBrowse();
      if (!galleryCollapsed.value) loadItems(1, false);
      else if (selectedIds.value.length) loadQuickItems(false);
    }

    function loadItems(targetPage, append, fresh) {
      var p = targetPage || page.value || 1;
      if (galleryCollapsed.value || searchTimer !== null || loading.value || !hasMore.value) return;
      loading.value = true;
      var generation = ++listRequestGeneration;
      var readRevision = profileRevision;
      var readItems = fresh ? fetchJson : fetchGalleryReadJson;
      readItems("/lora_gallery/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: folderId.value,
          keyword: searchKeyword,
          page: p,
          pageSize: pageSize.value,
          sortBy: sortBy.value,
          sortDir: sortDir.value,
          ...(favoritesOnly.value ? { favoritesOnly: true } : {}),
        })
      }).then(function(d) {
        if (destroyed || generation !== listRequestGeneration) return;
        loading.value = false;
        if (galleryCollapsed.value) return;
        if (d.success) {
          var rawItems = d.items || [];
          var newItems = applyRecentProfiles(rawItems, readRevision);
          for (var item of newItems) {
            if (selectedIds.value.includes(item.id)) selectedItems.value[item.id] = item;
          }
          if (append) {
            items.value = items.value.concat(newItems);
          } else {
            items.value = newItems;
          }
          total.value = d.total || 0;
          page.value = d.page || 1;
          hasMore.value = rawItems.length >= pageSize.value;
        }
      }).catch(function(e) {
        if (destroyed || generation !== listRequestGeneration) return;
        loading.value = false;
        console.error("[LoraGallery] load items failed", e);
      });
    }

    function loadMore() {
      if (selectedOnly.value || !hasMore.value || loading.value) return;
      loadItems(page.value + 1, true);
    }

    function cancelSearchTimer() {
      if (searchTimer !== null) clearTimeout(searchTimer);
      searchTimer = null;
    }

    function invalidateListRequest() {
      listRequestGeneration += 1;
      loading.value = false;
    }

    function resetBrowse() {
      invalidateListRequest();
      items.value = [];
      page.value = 1;
      total.value = 0;
      hasMore.value = true;
      browseScrollTop = 0;
      var grid = rootElRef?.querySelector(".lg-grid");
      if (grid && !selectedOnly.value) grid.scrollTop = 0;
    }

    function doSearch(fresh) {
      cancelSearchTimer();
      if (galleryCollapsed.value) {
        quickQuery.value = searchKeyword;
        quickHoverItem.value = null;
        if (searchKeyword && !selectedOnly.value) {
          showQuickPicker.value = true;
          loadQuickItems(false);
        }
        return;
      }
      resetBrowse();
      loadItems(1, false, fresh === true);
    }

    function onSearchInput(event) {
      query.value = event.target.value;
      if (searchComposing || event.isComposing) return;
      var keyword = query.value.trim();
      if (keyword === searchKeyword) return;
      searchKeyword = keyword;
      cancelSearchTimer();
      // A response for an old keyword can arrive before the debounce expires.
      invalidateListRequest();
      searchTimer = setTimeout(doSearch, 220);
    }

    function onSearchCompositionStart() {
      searchComposing = true;
    }

    function onSearchCompositionEnd(event) {
      searchComposing = false;
      onSearchInput(event);
    }

    function onSearchKeydown(event) {
      if (event.key !== "Enter" || searchComposing || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (searchTimer !== null) doSearch();
    }

    function clearSearch() {
      query.value = "";
      searchKeyword = "";
      doSearch();
    }

    function onFolder(f, clearKeyword) {
      if (selectedOnly.value) return;
      folderId.value = f.id;
      if (clearKeyword) {
        folderQuery.value = "";
        clearSearch();
        return;
      }
      doSearch();
    }

    function toggleSelect(item) {
      if (removedModelIds.has(String(item.id))) return;
      var idx = selectedIds.value.indexOf(item.id);
      if (idx >= 0) {
        selectedIds.value.splice(idx, 1);
        delete weights.value[item.id];
        delete enabledMap.value[item.id];
        delete selectedItems.value[item.id];
      } else {
        selectedIds.value.push(item.id);
        if (!(item.id in weights.value)) weights.value[item.id] = 1.0;
        enabledMap.value[item.id] = true;
        // 缓存完整 item，使右侧已选面板跨文件夹可见
        selectedItems.value[item.id] = item;
      }
      syncSelection();
    }

    function setWeight(id, w) {
      weights.value[id] = parseFloat(w) || 0.0;
      syncSelection();
    }

    function civitaiRequestOptions() {
      var key = String(apiKey.value || "").trim();
      return {
        cache: "no-store",
        headers: key ? { "X-Eagle-Civitai-Key": key } : {}
      };
    }

    function toggleEnabled(id) {
      enabledMap.value[id] = enabledMap.value[id] === false;
      syncSelection();
    }

    function removeSelected(id) {
      var idx = selectedIds.value.indexOf(id);
      if (idx >= 0) selectedIds.value.splice(idx, 1);
      delete weights.value[id];
      delete enabledMap.value[id];
      delete selectedItems.value[id];
      syncSelection();
    }

    function selectedGridHasColumns(event) {
      var list = event.currentTarget.parentElement;
      var columns = getComputedStyle(list).gridTemplateColumns;
      return columns !== "none" && columns.trim().split(/\s+/).length > 1;
    }

    function startSelectedDrag(event, id) {
      draggedSelectedId = id;
      startRowDrag(event, id);
    }

    function hoverSelectedDrag(event, id) {
      if (draggedSelectedId == null) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      if (draggedSelectedId === id) { selectedDrop.value = null; return; }
      var horizontal = selectedGridHasColumns(event);
      var after = dropAfterMidpoint(event, horizontal);
      if (!selectedDrop.value || selectedDrop.value.id !== id || selectedDrop.value.after !== after || selectedDrop.value.horizontal !== horizontal) {
        selectedDrop.value = { id: id, after: after, horizontal: horizontal };
      }
    }

    function dropSelectedDrag(event, id) {
      if (draggedSelectedId == null) return;
      event.preventDefault();
      event.stopPropagation();
      var next = moveKey(selectedIds.value, draggedSelectedId, id, dropAfterMidpoint(event, selectedGridHasColumns(event)));
      if (next.some(function(key, index) { return key !== selectedIds.value[index]; })) {
        selectedIds.value = next;
        syncSelection();
      }
      draggedSelectedId = null;
      selectedDrop.value = null;
    }

    function moveSelectedByKey(id, direction) {
      var index = selectedIds.value.indexOf(id);
      var target = selectedIds.value[index + direction];
      if (index < 0 || target == null) return;
      selectedIds.value = moveKey(selectedIds.value, id, target, direction > 0);
      syncSelection();
    }

    function clearSelection() {
      selectedIds.value = [];
      weights.value = {};
      enabledMap.value = {};
      selectedItems.value = {};
      syncSelection();
    }

    function syncSelection() {
      var nodeId = String(props.node.id);
      if (!nodeId) return;

      var sels = selectedIds.value.map(function(id) {
        var item = selectedItems.value[id] || items.value.find(function(it) { return it.id === id; });
        return {
          id: id,
          weight: weights.value[id] !== undefined ? weights.value[id] : 1.0,
          enabled: enabledMap.value[id] !== false,
          name: item ? item.name : "",
        };
      });

      var payload = { selections: sels, weights: weights.value, enabled: enabledMap.value };
      var payloadStr = JSON.stringify(payload);

      fetch("/lora_gallery/cache_selection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, selections: sels, weights: weights.value, enabled: enabledMap.value })
      }).catch(function() {});

      try {
        var widget = (props.node.widgets || []).find(function(w) { return w.name === "selection_data"; });
        if (widget) {
          widget.value = payloadStr;
          // 触发 ComfyUI 的 widget change 回调，使节点标记为 dirty 并重算
          if (typeof widget.callback === "function") {
            widget.callback(payloadStr, widget);
          }
          props.node.graph?.change?.();
          props.node.setDirtyCanvas(true, true);
        }
      } catch (e) {}
    }

    function restoreSelection() {
      var nodeId = String(props.node.id);

      function applySelectionData(data) {
        var sels = data && (data.selections || data);
        if (!Array.isArray(sels)) return false;
        var ids = [];
        weights.value = {};
        enabledMap.value = {};
        selectedItems.value = {};
        sels.forEach(function(s) {
          if (!s || s.id == null || removedModelIds.has(String(s.id))) return;
          ids.push(s.id);
          if (s.weight !== undefined) weights.value[s.id] = s.weight;
          enabledMap.value[s.id] = s.enabled !== false && (!data.enabled || data.enabled[s.id] !== false);
          var catalogItem = items.value.find(function(item) { return item.id === s.id; });
          if (catalogItem || s.name) selectedItems.value[s.id] = catalogItem || s;
        });
        selectedIds.value = ids;
        cacheSelectedQuickItems();
        if (galleryCollapsed.value && ids.length) loadQuickItems(false);
        return true;
      }

      function restoreFromWidget() {
        try {
          var widget = (props.node.widgets || []).find(function(w) { return w.name === "selection_data"; });
          if (!widget || !widget.value) return false;
          var data = JSON.parse(widget.value);
          if (!applySelectionData(data)) return false;
          var sels = data.selections || data;
          if (sels.some(function(selection) { return selection && removedModelIds.has(String(selection.id)); })) {
            syncSelection();
            return true;
          }
          fetch("/lora_gallery/cache_selection", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              node_id: nodeId,
              selections: sels,
              weights: data.weights || weights.value,
              enabled: data.enabled || enabledMap.value,
            }),
          }).catch(function() {});
          return true;
        } catch (e) { return false; }
      }

      // Embedded workflow state wins even when the user intentionally saved an
      // empty selection.  node_id caches are only a legacy fallback and can
      // otherwise leak state between workflows that reuse the same node id.
      if (restoreFromWidget()) return;

      fetch("/lora_gallery/cache_selection?node_id=" + encodeURIComponent(nodeId))
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (d.success && Array.isArray(d.selections)) {
            applySelectionData(d);
            if (d.selections.some(function(selection) { return selection && removedModelIds.has(String(selection.id)); })) syncSelection();
          }
        }).catch(function() {});
    }

    props.node._eagleRestoreUiState = restoreSelection;

    function openCivitai(url) {
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    }

    function mergeResolvedInfo(item, civitai) {
      if (!item || !civitai) return;
      if (civitai.modelId) item.civitaiId = String(civitai.modelId);
      if (civitai.url) item.civitaiUrl = civitai.url;
      if (Array.isArray(civitai.trainedWords) && civitai.trainedWords.length) {
        civitaiWords.value[item.id] = civitai.trainedWords;
        item.triggerWords = civitai.trainedWords.slice();
      }
    }

    function openDetails(item) {
      if (!item) return;
      detailsTarget.value = item;
      detailsData.value = null;
      detailsError.value = "";
      detailsLoading.value = true;
      showDetails.value = true;
      fetchJson("/lora_gallery/model_details?id=" + encodeURIComponent(item.id), civitaiRequestOptions())
        .then(function(d) {
          if (destroyed || removedModelIds.has(String(item.id))) return;
          detailsLoading.value = false;
          if (!d.success) {
            detailsError.value = d.error || "读取模型信息失败";
            return;
          }
          detailsData.value = d;
          mergeResolvedInfo(item, d.civitai);
        })
        .catch(function(e) {
          detailsLoading.value = false;
          detailsError.value = e && e.message ? e.message : "读取模型信息失败";
        });
    }

    function closeDetails() {
      showDetails.value = false;
      detailsData.value = null;
      detailsTarget.value = null;
      detailsError.value = "";
    }

    function setAutoPreviewEnabled(value) {
      autoPreviewEnabled.value = !!value;
      localStorage.setItem("eagle_lora_auto_preview", autoPreviewEnabled.value ? "1" : "0");
      autoEnrichment.setEnabled(autoPreviewEnabled.value);
      updateAutoEnrichmentRegistration();
    }

    var batchFilling = ref(false);
    var batchFillDone = ref(0);
    var batchFillTotal = ref(0);

    function runBatchFillCovers() {
      if (batchFilling.value || managerPaused) return;
      var targets = items.value.filter(function(it) { return it && !it.hasPreview; }).map(function(it) { return it.id; });
      if (!targets.length) return;
      batchFilling.value = true;
      batchFillDone.value = 0;
      batchFillTotal.value = targets.length;

      function step(index) {
        if (index >= targets.length || destroyed || managerPaused) {
          batchFilling.value = false;
          return;
        }
        downloadPreview(targets[index], true).finally(function() {
          batchFillDone.value = index + 1;
          setTimeout(function() { step(index + 1); }, 700);
        });
      }
      step(0);
    }

    function setApiKeyToWidget(val) {
      try {
        var widget = (props.node.widgets || []).find(function(w) { return w.name === "civitai_api_key"; });
        if (widget) widget.value = val || "";
      } catch (e) {}
    }

    function readApiKeyFromWidget() {
      try {
        var widget = (props.node.widgets || []).find(function(w) { return w.name === "civitai_api_key"; });
        if (widget && widget.value) apiKey.value = String(widget.value);
      } catch (e) {}
    }

    function setManualTriggersToWidget(val) {
      try {
        var widget = (props.node.widgets || []).find(function(w) { return w.name === "manual_triggers"; });
        if (widget) widget.value = val || "";
      } catch (e) {}
    }

    function readManualTriggersFromWidget() {
      try {
        var widget = (props.node.widgets || []).find(function(w) { return w.name === "manual_triggers"; });
        if (widget && widget.value) manualTriggers.value = String(widget.value);
      } catch (e) {}
    }

    function refreshCivitaiWords(id) {
      fetch("/lora_gallery/civitai_info?id=" + encodeURIComponent(id), civitaiRequestOptions())
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (destroyed || removedModelIds.has(String(id))) return;
          if (d.success) {
            var words = Array.isArray(d.apiWords) ? d.apiWords : [];
            if (words.length > 0) civitaiWords.value[id] = words;
            var item = selectedItems.value[id] || items.value.find(function(entry) { return entry.id === id; });
            if (item) {
              if (words.length > 0) item.triggerWords = words.slice();
              if (d.civitaiId) item.civitaiId = String(d.civitaiId);
              if (d.civitaiUrl) item.civitaiUrl = d.civitaiUrl;
            }
          }
        }).catch(function(e) { console.error("[LoraGallery] refresh civitai words failed", e); });
    }

    function openTriggerEditor(item) {
      triggerEditorTarget.value = {
        id: item.id,
        name: item.name,
        words: ((civitaiWords.value[item.id] && civitaiWords.value[item.id].length) ? civitaiWords.value[item.id] : (item.triggerWords || [])).slice()
      };
      showTriggerEditor.value = true;
    }

    var settingCover = ref(""); // 正在设置封面的图片 URL，用于按钮显示 loading 态
    var setCoverError = ref("");

    function setPreviewFromImage(imageUrl) {
      if (!detailsTarget.value || settingCover.value) return;
      var id = detailsTarget.value.id;
      settingCover.value = imageUrl;
      setCoverError.value = "";
      fetch("/lora_gallery/set_preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id, image_url: imageUrl, api_key: apiKey.value })
      }).then(function(r) { return r.json(); }).then(function(d) {
        if (destroyed || removedModelIds.has(String(id))) return;
        if (d.success) {
          [selectedItems.value[id], items.value.find(function(x) { return x.id === id; })].forEach(function(it) {
            if (it) it.hasPreview = true;
          });
          thumbRevision.value[id] = String(Date.now());
          thumbRevision.value = Object.assign({}, thumbRevision.value);
        } else {
          setCoverError.value = d.error || "设为封面失败（原因未知）";
          console.warn("[LoraGallery] set preview failed", d.error);
        }
      }).catch(function(e) {
        setCoverError.value = "请求失败: " + (e && e.message ? e.message : e);
        console.error("[LoraGallery] set preview error", e);
      }).finally(function() {
        settingCover.value = "";
      });
    }

    function closeTriggerEditor() {
      showTriggerEditor.value = false;
      triggerEditorTarget.value = null;
    }

    function saveTriggerEditor() {
      var target = triggerEditorTarget.value;
      if (!target) return;
      fetch("/lora_gallery/save_trigger_words", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: target.id, words: target.words })
      }).then(function(r) { return r.json(); }).then(function(d) {
        if (destroyed || removedModelIds.has(String(target.id))) return;
        if (d.success) {
          [selectedItems.value[target.id], items.value.find(function(it) { return it.id === target.id; })].forEach(function(item) {
            if (item) item.triggerWords = d.triggerWords || target.words;
          });
          civitaiWords.value[target.id] = target.words;
          closeTriggerEditor();
        } else {
          console.warn("[LoraGallery] save trigger words failed", d.error);
        }
      }).catch(function(e) { console.error("[LoraGallery] save trigger words error", e); });
    }

    function downloadPreview(id, silent) {
      if (removedModelIds.has(String(id)) || managerPaused) return Promise.resolve({ success: false, error: "模型管理中或模型已移除" });
      var request = silent ? queueAutoPreviewRequest(id, apiKey.value) : fetch("/lora_gallery/download_preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id, api_key: apiKey.value })
      }).then(function(r) { return r.json(); });
      return request.then(function(d) {
        if (destroyed || removedModelIds.has(String(id))) return d;
        if (d.success) {
          [selectedItems.value[id], items.value.find(function(it) { return it.id === id; })].forEach(function(item) {
            if (!item) return;
            item.hasPreview = d.hasPreview !== false;
            item.hasModelInfo = !!d.hasModelInfo;
            if (d.civitaiId) item.civitaiId = String(d.civitaiId);
            if (d.civitaiUrl) item.civitaiUrl = d.civitaiUrl;
          });
          if (Array.isArray(d.triggerWords) && d.triggerWords.length) {
            civitaiWords.value[id] = d.triggerWords;
          }
          thumbRevision.value[id] = String(Date.now());
          thumbRevision.value = Object.assign({}, thumbRevision.value);
        } else if (!silent) {
          console.warn("[LoraGallery] download preview failed", d.error);
        }
        return d;
      }).catch(function(e) {
        if (!silent) console.error("[LoraGallery] download preview error", e);
        return { success: false, error: e && e.message ? e.message : "network error" };
      });
    }

    function clampLayoutValue(value, min, max) {
      return Math.max(min, Math.min(max, Number(value) || min));
    }

    function availableLayoutWidth() {
      var mountedWidth = Number(rootElRef?.clientWidth);
      return Math.max(400, mountedWidth || (Number(props.node.size?.[0]) || 960) - 20);
    }

    function persistSplitLayout(notifyGraph) {
      var total = availableLayoutWidth();
      sideRatio.value = clampLayoutValue(sideWidth.value / total, 0.10, 0.45);
      selectedRatio.value = clampLayoutValue(selectedWidth.value / total, 0.14, 0.50);
      props.node.properties = props.node.properties || {};
      props.node.properties.eagle_lora_split_layout = {
        version: 1,
        side_ratio: Number(sideRatio.value.toFixed(5)),
        selected_ratio: Number(selectedRatio.value.toFixed(5)),
      };
      props.node.setDirtyCanvas?.(true, true);
      if (notifyGraph) props.node.graph?.change?.();
    }

    function applySplitLayout() {
      var total = availableLayoutWidth();
      var mainMin = 180;
      var nextSide = clampLayoutValue(total * sideRatio.value, 90, Math.max(90, total - selectedWidth.value - mainMin));
      var nextSelected = clampLayoutValue(total * selectedRatio.value, 130, Math.max(130, total - nextSide - mainMin));
      sideWidth.value = nextSide;
      selectedWidth.value = nextSelected;
    }

    function restoreSplitLayout() {
      var saved = props.node.properties?.eagle_lora_split_layout;
      if (saved && Number(saved.version) >= 1) {
        if (Number.isFinite(Number(saved.side_ratio))) sideRatio.value = clampLayoutValue(saved.side_ratio, 0.10, 0.45);
        if (Number.isFinite(Number(saved.selected_ratio))) selectedRatio.value = clampLayoutValue(saved.selected_ratio, 0.14, 0.50);
      }
      applySplitLayout();
    }

    props.node._eagleRestoreSplitLayout = restoreSplitLayout;

    function normalizePreviewScale(value) {
      var number = Number(value);
      return Number.isFinite(number) && number > 0 ? Math.max(70, Math.min(180, Math.round(number / 5) * 5)) : 100;
    }

    function restorePreviewScale() {
      previewScale.value = normalizePreviewScale(props.node.properties?.eagle_lora_preview_scale);
    }

    function setPreviewScale(value, notifyGraph) {
      previewScale.value = normalizePreviewScale(value);
      props.node.properties = props.node.properties || {};
      props.node.properties.eagle_lora_preview_scale = previewScale.value;
      props.node.setDirtyCanvas?.(true, true);
      if (notifyGraph) props.node.graph?.change?.();
    }

    props.node._eagleRestorePreviewScale = restorePreviewScale;
    restorePreviewScale();

    function makePointerDragHandler(axis, refVar, getBounds, invert) {
      return function(e) {
        if (e.pointerType !== "touch" && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        activeDragCleanup?.();

        var target = e.currentTarget;
        var pointerId = e.pointerId;
        var start = axis === "x" ? e.clientX : e.clientY;
        var startVal = refVar.value;
        var previousCursor = document.body.style.cursor;
        var previousUserSelect = document.body.style.userSelect;
        document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";
        target.setPointerCapture?.(pointerId);

        function onMove(ev) {
          if (ev.pointerId !== pointerId) return;
          ev.preventDefault();
          ev.stopPropagation();
          var delta = (axis === "x" ? ev.clientX : ev.clientY) - start;
          if (invert) delta = -delta;
          var bounds = getBounds();
          refVar.value = clampLayoutValue(startVal + delta, bounds[0], bounds[1]);
          persistSplitLayout(false);
        }

        function finish(ev) {
          if (ev && ev.pointerId !== pointerId) return;
          target.removeEventListener("pointermove", onMove);
          target.removeEventListener("pointerup", finish);
          target.removeEventListener("pointercancel", finish);
          target.removeEventListener("lostpointercapture", finish);
          if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
          document.body.style.cursor = previousCursor;
          document.body.style.userSelect = previousUserSelect;
          if (activeDragCleanup === finish) activeDragCleanup = null;
          persistSplitLayout(true);
        }

        activeDragCleanup = finish;
        target.addEventListener("pointermove", onMove);
        target.addEventListener("pointerup", finish);
        target.addEventListener("pointercancel", finish);
        target.addEventListener("lostpointercapture", finish);
      };
    }

    function makeKeyboardResizeHandler(axis, refVar, getBounds, invert) {
      return function(e) {
        var delta = 0;
        if (axis === "x" && e.key === "ArrowLeft") delta = -16;
        else if (axis === "x" && e.key === "ArrowRight") delta = 16;
        else if (axis === "y" && e.key === "ArrowUp") delta = -16;
        else if (axis === "y" && e.key === "ArrowDown") delta = 16;
        else return;
        e.preventDefault();
        e.stopPropagation();
        if (invert) delta = -delta;
        var bounds = getBounds();
        refVar.value = clampLayoutValue(refVar.value + delta, bounds[0], bounds[1]);
        persistSplitLayout(true);
      };
    }

    function formatSize(bytes) {
      if (!bytes) return "0 B";
      var units = ["B", "KB", "MB", "GB"];
      var i = 0;
      var size = bytes;
      while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; }
      return size.toFixed(i === 0 ? 0 : 1) + " " + units[i];
    }

    function formatDate(value) {
      if (!value) return "未知";
      var date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
      return isNaN(date.getTime()) ? String(value) : date.toLocaleString();
    }

    onMounted(function() {
      window.addEventListener(modelsDeletedEvent, onModelsDeleted);
      window.addEventListener(modelProfileEvent, onModelProfile);
      readApiKeyFromWidget();
      readManualTriggersFromWidget();
      stopVisibleLoad = loadGalleryWhenVisible(rootElRef, function() {
        galleryVisible = true;
        loadFolders();
        if (!galleryCollapsed.value) loadItems(1, false);
        updateAutoEnrichmentRegistration();
      });
      documentClickHandler = function() { showQuickPicker.value = false; };
      document.addEventListener("click", documentClickHandler);
      restoreSplitLayout();
      if (typeof ResizeObserver === "function" && rootElRef) {
        layoutResizeObserver = new ResizeObserver(function() {
          if (!activeDragCleanup) applySplitLayout();
        });
        layoutResizeObserver.observe(rootElRef);
      }
      restoreTimer = setTimeout(function() { restoreTimer = null; if (!destroyed) restoreSelection(); }, 500);
    });

    onBeforeUnmount(function() {
      destroyed = true;
      cancelSearchTimer();
      modelManager.dispose();
      window.removeEventListener(modelsDeletedEvent, onModelsDeleted);
      window.removeEventListener(modelProfileEvent, onModelProfile);
      stopVisibleLoad?.();
      stopAutoEnrichment?.();
      stopAutoEnrichment = null;
      if (restoreTimer != null) clearTimeout(restoreTimer);
      activeDragCleanup?.();
      layoutResizeObserver?.disconnect();
      layoutResizeObserver = null;
      if (documentClickHandler) document.removeEventListener("click", documentClickHandler);
      if (props.node._eagleRestoreUiState === restoreSelection) delete props.node._eagleRestoreUiState;
      if (props.node._eagleRestoreSplitLayout === restoreSplitLayout) delete props.node._eagleRestoreSplitLayout;
      if (props.node._eagleRestorePreviewScale === restorePreviewScale) delete props.node._eagleRestorePreviewScale;
    });

    function renderCardFolder(item) {
      var trail = item.folderId !== "_all" && folderTrails.value.get(item.folderId);
      var folderPath = String(item.folderPath || "").split(/[\\/]+/).filter(Boolean);
      var label = trail ? trail.map(function(folder) { return folder.name; }).join(" › ") : folderPath.join(" › ") || "根目录";
      var contents = [galleryIcon("folder"), h("span", { class: "lg-card-folder-label" }, label)];
      if (!trail?.length) return h("div", { class: "lg-card-folder", title: label }, contents);

      var actionLabel = "定位到文件夹：" + label;
      return h("button", {
        class: "lg-card-folder", type: "button", title: actionLabel, "aria-label": actionLabel,
        onClick: function(e) {
          e.stopPropagation();
          revealParents.value = trail.slice(0, -1);
          onFolder(trail[trail.length - 1], true);
          nextTick(function() {
            rootElRef?.querySelector(".lg-side .ft-r.sel")?.scrollIntoView({ block: "nearest" });
          });
        },
      }, contents);
    }

    function modelTitle(item) {
      var fileName = item.fileName || item.name;
      return [item.alias, item.folderPath ? item.folderPath + "/" + fileName : fileName, item.note].filter(Boolean).join("\n");
    }

    function renderProfileButton(item, favorite) {
      var label = favorite ? (item.favorite ? "取消收藏" : "收藏 LoRA") : "编辑模型备注";
      return galleryIconButton(favorite ? "favorite" : "note", label, {
        class: ["lg-profile-btn", favorite && "lg-favorite-btn", favorite && item.favorite && "on"],
        "aria-pressed": favorite ? !!item.favorite : undefined,
        disabled: profileSaving.value.has(item.id),
        onClick: function(event) {
          event.stopPropagation();
          if (favorite) void saveModelProfile(item, { favorite: !item.favorite });
          else openProfileEditor(item);
        },
      });
    }

    return function() {
      var visibleItems = selectedOnly.value ? selectedIds.value.map(function(id) {
        return selectedItems.value[id] || items.value.find(function(item) { return item.id === id; }) || { id: id, name: String(id) };
      }) : items.value;
      var gridCards = visibleItems.map(function(item) {
        var sel = selectedIds.value.indexOf(item.id) >= 0;
        var cardWords = (civitaiWords.value[item.id] && civitaiWords.value[item.id].length) ? civitaiWords.value[item.id] : (item.triggerWords || []);
        return h("div", {
          key: item.id,
          class: "lg-card" + (sel ? " sel" : ""),
          onClick: function() { toggleSelect(item); },
          onContextmenu: function(e) { e.preventDefault(); e.stopPropagation(); openDetails(item); }
        }, [
          h("div", { class: "lg-img-box", style: { "--lg-preview-aspect": previewAspects[item.id] || null } }, [
            h("img", { src: thumbUrl(item.id), class: "lg-img", loading: "lazy", decoding: "async", onLoad: function(e) {
              if (removedModelIds.has(String(item.id))) return;
              var image = e.currentTarget;
              if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                // Follow the cover's shape while keeping extreme panoramas or
                // long strips from dominating a resized gallery.
                var aspect = Math.max(2 / 3, Math.min(3 / 2, image.naturalWidth / image.naturalHeight));
                previewAspects[item.id] = aspect;
                image.parentElement.style.setProperty("--lg-preview-aspect", String(aspect));
              }
            }, onError: function(e) {
              if (e.target._err) return;
              e.target._err = true;
              e.target.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='128' height='128'%3E%3Crect width='128' height='128' fill='%231a1a24'/%3E%3Ctext x='64' y='67' text-anchor='middle' fill='%23555' font-size='10'%3E无预览%3C/text%3E%3C/svg%3E";
            }}),
            h("div", { class: "lg-size-badge" }, formatSize(item.size)),
            h("button", { class: "lg-edit-btn", title: "编辑触发词", onClick: function(e) { e.stopPropagation(); openTriggerEditor(item); } }, "T"),
            h("button", {
              class: "lg-delete-model lg-delete-model-btn", type: "button", title: "删除模型与关联文件",
              "aria-label": "删除模型 " + item.name,
              onClick: function(e) { e.stopPropagation(); void modelManager.previewDelete(item); }
            }, "删除"),
            !item.hasPreview ? h("button", { class: "lg-dl-btn", title: "从 civitai.red 识别并获取封面", onClick: function(e) { e.stopPropagation(); downloadPreview(item.id); } }, "⬇") : null
          ]),
          h("div", { class: "lg-card-info" }, [
            h("div", { class: "lg-card-name-row" }, [
              h("div", { class: "lg-name", title: modelTitle(item) }, item.alias || item.name),
              renderProfileButton(item, false),
              renderProfileButton(item, true)
            ]),
            !selectedOnly.value && (query.value.trim() || favoritesOnly.value) ? renderCardFolder(item) : null,
            item.note ? h("div", { class: "lg-card-note", title: item.note }, item.note) : null,
            h("div", { class: "lg-card-meta" }, [
              h("div", { class: "lg-card-trigger", title: cardWords.join(", ") }, cardWords.length ? cardWords.join(", ") : "未设置触发词"),
              h("button", { class: "lg-civ-btn", title: "读取 civitai.red 模型信息", onClick: function(e) { e.stopPropagation(); openDetails(item); } }, "Civitai")
            ])
          ]),
          sel ? h("div", { class: "lg-check" }) : null
        ]);
      });

      if (loading.value && !selectedOnly.value) {
        gridCards.push(h("div", { class: "lg-loading", key: "_loader" }, "加载中..."));
      }

      var selectedList = [];
      selectedIds.value.forEach(function(id) {
        // 优先从全局已选缓存取，其次从当前 items 查找
        var item = selectedItems.value[id] || items.value.find(function(it) { return it.id === id; });
        if (!item) return;
        var enabled = enabledMap.value[id] !== false;
        var drop = selectedDrop.value && selectedDrop.value.id === id ? selectedDrop.value : null;
        selectedList.push(h("div", {
          class: "lg-sel-item" + (enabled ? " enabled" : " disabled") +
            (drop ? (drop.after ? " drop-after" : " drop-before") + (drop.horizontal ? " drop-horizontal" : "") : ""), key: id,
          title: enabled ? "已启用；点击条目临时忽略此 LoRA" : "已忽略；点击条目重新启用此 LoRA",
          onClick: function() { toggleEnabled(id); },
          onDragover: function(event) { hoverSelectedDrag(event, id); },
          onDragleave: function(event) {
            if (selectedDrop.value?.id === id && !event.currentTarget.contains(event.relatedTarget)) selectedDrop.value = null;
          },
          onDrop: function(event) { dropSelectedDrag(event, id); }
        }, [
          h("span", {
            class: "lg-sel-handle", draggable: true, role: "button", tabindex: 0,
            title: "拖动调整 LoRA 应用顺序；方向键也可调整",
            "aria-label": "调整 " + item.name + " 的顺序",
            onClick: function(event) { event.stopPropagation(); },
            onPointerdown: function(event) { if (event.button === 0) event.stopPropagation(); },
            onDragstart: function(event) { startSelectedDrag(event, id); },
            onDragend: function() { draggedSelectedId = null; selectedDrop.value = null; },
            onKeydown: function(event) {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault(); event.stopPropagation();
              moveSelectedByKey(id, event.key === "ArrowUp" ? -1 : 1);
            }
          }, "⋮⋮"),
          h("img", { src: thumbUrl(id), class: "lg-sel-thumb", loading: "lazy", decoding: "async" }),
          h("div", { class: "lg-sel-info" }, [
            h("div", { class: "lg-sel-name", title: modelTitle(item) }, item.alias || item.name),
            item.note ? h("div", { class: "lg-sel-note", title: item.note }, item.note) : null,
            h("div", { class: "lg-sel-trigger" }, (function() {
              var words = (civitaiWords.value[id] && civitaiWords.value[id].length) ? civitaiWords.value[id] : (item.triggerWords || []);
              return words.length > 0 ? "触发词: " + words.join(", ") : "点击 T 读取并保存 Civitai 触发词";
            })())
          ]),
          galleryCollapsed.value ? renderProfileButton(item, false) : null,
          galleryCollapsed.value ? renderProfileButton(item, true) : null,
          h("button", { class: "lg-sel-civ", title: "读取并保存 Civitai 触发词", onClick: function(e) { e.stopPropagation(); refreshCivitaiWords(id); } }, "T"),
          h("input", {
            class: "lg-sel-weight",
            type: "number",
            step: "0.05",
            min: "-10",
            max: "10",
            value: weights.value[id] !== undefined ? weights.value[id] : 1.0,
            onClick: function(e) { e.stopPropagation(); },
            onInput: function(e) { setWeight(id, e.target.value); }
          }),
          h("button", { class: "lg-sel-remove", onClick: function(e) { e.stopPropagation(); removeSelected(id); } }, "\u2715")
        ]));
      });

      function quickNodeCount(node) {
        var count = (node.items || []).length;
        Object.keys(node.children || {}).forEach(function(name) { count += quickNodeCount(node.children[name]); });
        return count;
      }

      function findQuickNode(root, path) {
        if (!path) return root;
        var current = root;
        var parts = String(path).split("/").filter(function(part) { return part; });
        for (var i = 0; i < parts.length; i++) {
          current = current.children && current.children[parts[i]];
          if (!current) return null;
        }
        return current;
      }

      function openQuickFolder(path, columnIndex) {
        quickPath.value = quickPath.value.slice(0, columnIndex).concat([path]);
        quickHoverItem.value = null;
      }

      function jumpQuickBreadcrumb(pathLength) {
        quickPath.value = quickPath.value.slice(0, pathLength);
        quickHoverItem.value = null;
      }

      function renderQuickModel(item, showFolder) {
        var selected = selectedIds.value.indexOf(item.id) >= 0;
        var words = item.triggerWords || [];
        return h("button", {
          key: "model-" + item.id,
          class: "lg-quick-model" + (selected ? " selected" : ""),
          title: modelTitle(item),
          onMouseenter: function() { quickHoverItem.value = item; },
          onClick: function(e) {
            e.stopPropagation();
            if (e.detail < 2) addQuickItem(item);
          },
          onDblclick: function(e) {
            e.preventDefault();
            e.stopPropagation();
            if (selectedIds.value.includes(item.id)) removeSelected(item.id);
          }
        }, [
          h("span", { class: "lg-quick-file-icon", title: item.favorite ? "已收藏" : undefined }, item.favorite ? "★" : "L"),
          h("span", { class: "lg-quick-model-name" }, item.alias || item.name),
          showFolder && item.folderPath ? h("span", { class: "lg-quick-model-path" }, item.folderPath) : null,
          words.length ? h("span", { class: "lg-quick-trigger-mark", title: words.join(", ") }, "T") : null,
          h("span", { class: "lg-quick-model-state" }, selected ? "✓" : "+")
        ]);
      }

      function renderQuickColumn(node, columnIndex, activeFolderPath) {
        var childNames = Object.keys(node.children || {}).sort(function(a, b) { return a.localeCompare(b); });
        var rows = childNames.map(function(name) {
          var child = node.children[name];
          var active = activeFolderPath === child.path;
          return h("button", {
            key: "folder-" + child.path,
            class: "lg-quick-folder" + (active ? " active" : ""),
            title: child.path,
            onMouseenter: function() { quickHoverItem.value = null; },
            onClick: function(e) { e.stopPropagation(); openQuickFolder(child.path, columnIndex); }
          }, [
            h("span", { class: "lg-quick-folder-icon" }, "▰"),
            h("span", { class: "lg-quick-folder-name" }, child.name),
            h("span", { class: "lg-quick-count" }, String(quickNodeCount(child))),
            h("span", { class: "lg-quick-chevron" }, "›")
          ]);
        });
        node.items.slice().sort(function(a, b) { return a.name.localeCompare(b.name); }).forEach(function(item) {
          rows.push(renderQuickModel(item, false));
        });
        if (!rows.length) rows.push(h("div", { class: "lg-quick-state" }, "此目录没有 LoRA"));
        return h("div", { key: "column-" + (node.path || "root"), class: "lg-quick-column" }, [
          h("div", { class: "lg-quick-column-title", title: node.path || "LoRA 根目录" }, node.path ? node.name : "LoRA"),
          h("div", { class: "lg-quick-column-list" }, rows)
        ]);
      }

      var normalizedQuickQuery = quickQuery.value.trim().toLowerCase();
      var quickPickerBody = null;
      var quickBreadcrumb = null;
      var quickCatalog = favoritesOnly.value ? quickItems.value.filter(function(item) { return item.favorite; }) : quickItems.value;
      if (quickLoading.value) {
        quickPickerBody = h("div", { class: "lg-quick-state" }, "正在读取模型目录...");
      } else if (quickError.value) {
        quickPickerBody = h("div", { class: "lg-quick-state lg-quick-error" }, quickError.value);
      } else if (normalizedQuickQuery) {
        var matchedQuickItems = quickCatalog.filter(function(item) {
          return [item.name, item.fileName, item.folderPath, item.alias, item.note].join(" ").toLowerCase().indexOf(normalizedQuickQuery) >= 0;
        });
        var visibleQuickItems = matchedQuickItems.slice(0, 300);
        quickPickerBody = h("div", { class: "lg-quick-column lg-quick-search-column" }, [
          h("div", { class: "lg-quick-column-title" }, "搜索结果 " + matchedQuickItems.length),
          h("div", { class: "lg-quick-column-list" }, visibleQuickItems.length ? visibleQuickItems.map(function(item) { return renderQuickModel(item, true); }) : h("div", { class: "lg-quick-state" }, "未找到匹配的 LoRA")),
          matchedQuickItems.length > visibleQuickItems.length ? h("div", { class: "lg-quick-limit" }, "仅显示前 300 项，请继续输入关键词缩小范围") : null
        ]);
      } else {
        var quickRoot = buildQuickTree(quickCatalog);
        var allQuickColumns = [quickRoot];
        for (var quickIndex = 0; quickIndex < quickPath.value.length; quickIndex++) {
          var quickNode = findQuickNode(quickRoot, quickPath.value[quickIndex]);
          if (!quickNode) break;
          allQuickColumns.push(quickNode);
        }
        var firstVisibleColumn = Math.max(0, allQuickColumns.length - 2);
        quickPickerBody = allQuickColumns.slice(firstVisibleColumn).map(function(node, visibleIndex) {
          var absoluteColumnIndex = firstVisibleColumn + visibleIndex;
          return renderQuickColumn(node, absoluteColumnIndex, quickPath.value[absoluteColumnIndex] || "");
        });
        var breadcrumbButtons = [h("button", {
          class: "lg-quick-crumb" + (!quickPath.value.length ? " current" : ""),
          onClick: function(e) { e.stopPropagation(); jumpQuickBreadcrumb(0); }
        }, "LoRA")];
        quickPath.value.forEach(function(path, index) {
          var node = findQuickNode(quickRoot, path);
          breadcrumbButtons.push(h("span", { class: "lg-quick-crumb-sep", key: "sep-" + path }, "›"));
          breadcrumbButtons.push(h("button", {
            key: "crumb-" + path,
            class: "lg-quick-crumb" + (index === quickPath.value.length - 1 ? " current" : ""),
            title: path,
            onClick: function(e) { e.stopPropagation(); jumpQuickBreadcrumb(index + 1); }
          }, node ? node.name : path.split("/").pop()));
        });
        quickBreadcrumb = h("div", { class: "lg-quick-breadcrumb" }, breadcrumbButtons);
      }

      var quickPreview = quickHoverItem.value ? h("div", { class: "lg-quick-preview" }, [
        h("img", {
          class: "lg-quick-preview-img",
          src: thumbUrl(quickHoverItem.value.id),
          decoding: "async",
          onError: function(e) { e.target.style.display = "none"; }
        }),
        h("div", { class: "lg-quick-preview-name", title: modelTitle(quickHoverItem.value) }, quickHoverItem.value.alias || quickHoverItem.value.name),
        h("div", { class: "lg-quick-preview-path", title: quickHoverItem.value.folderPath || "根目录" }, quickHoverItem.value.folderPath || "根目录"),
        quickHoverItem.value.note ? h("div", { class: "lg-quick-preview-words", title: quickHoverItem.value.note }, quickHoverItem.value.note) : null,
        h("div", { class: "lg-quick-preview-meta" }, formatSize(quickHoverItem.value.size)),
        h("div", { class: "lg-quick-preview-words" }, (quickHoverItem.value.triggerWords || []).length ? "T · " + quickHoverItem.value.triggerWords.join(", ") : "暂无触发词")
      ]) : null;

      var quickPicker = h("div", { class: "lg-quick-wrap", onClick: function(e) { e.stopPropagation(); } }, [
        galleryIconButton("tree", "LoRA 模型树", {
          class: ["lg-quick-toggle", { on: showQuickPicker.value }],
          "aria-expanded": showQuickPicker.value, onClick: toggleQuickPicker,
        }),
        showQuickPicker.value ? h("div", { class: "lg-quick-popup" }, [
          h("div", { class: "lg-quick-head" }, [
            h("input", {
              class: "lg-quick-search",
              type: "text",
              value: quickQuery.value,
              placeholder: "搜索模型、备注或文件夹...",
              onInput: function(e) { quickQuery.value = e.target.value; }
            }),
            galleryIconButton("favorite", "仅看收藏", {
              class: ["lg-quick-favorites", { on: favoritesOnly.value }],
              "aria-pressed": favoritesOnly.value,
              onClick: toggleFavorites,
            }),
            h("button", { class: "lg-btn", title: "重新读取模型目录", onClick: function(e) { e.stopPropagation(); loadQuickItems(true); } }, "刷新")
          ]),
          h("div", { class: "lg-quick-summary" }, "共 " + quickCatalog.length + " 个模型 · 单击添加 · 双击取消"),
          quickBreadcrumb,
          h("div", { class: "lg-quick-browser" }, [
            h("div", { class: "lg-quick-columns" }, Array.isArray(quickPickerBody) ? quickPickerBody : [quickPickerBody]),
            quickPreview
          ])
        ]) : null
      ]);

      function onScroll(e) {
        if (selectedOnly.value || !hasMore.value || loading.value) return;
        var el = e.target;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) loadMore();
      }

      var detailsModal = null;
      if (showDetails.value && detailsTarget.value) {
        var detailContent = null;
        if (detailsLoading.value) {
          detailContent = h("div", { class: "lg-details-state" }, "正在通过文件哈希查询 civitai.red 模型信息...");
        } else if (detailsError.value) {
          detailContent = h("div", { class: "lg-details-state lg-details-error" }, detailsError.value);
        } else if (detailsData.value) {
          var civitai = detailsData.value.civitai || {};
          var images = (civitai.images || []).map(function(image, index) {
            var isSetting = settingCover.value === image.url;
            return h("div", { key: image.url || index, class: "lg-details-image-wrap" }, [
              h("img", {
                class: "lg-details-image",
                src: image.url,
                loading: "lazy",
                decoding: "async",
                title: (image.width || "?") + " × " + (image.height || "?")
              }),
              h("button", {
                class: "lg-details-image-setcover",
                disabled: !!settingCover.value,
                title: "把这张图设为封面（会覆盖当前封面）",
                onClick: function(e) { e.stopPropagation(); setPreviewFromImage(image.url); }
              }, isSetting ? "设置中…" : "★ 设为封面")
            ]);
          });
          var stats = civitai.versionStats || civitai.stats || {};
          var fileInfo = (civitai.files || [])[0] || {};
          var fileMetadata = fileInfo.metadata || {};
          var words = civitai.trainedWords || [];
          if (!civitai.found) {
            detailContent = h("div", { class: "lg-details-state" }, "civitai.red 未找到与该模型文件哈希匹配的版本");
          } else {
            detailContent = h("div", { class: "lg-details-layout" }, [
              images.length ? h("div", { class: "lg-details-images" }, images) : h("div", { class: "lg-details-no-image" }, "civitai.red 暂无示例图"),
              setCoverError.value ? h("div", { class: "lg-details-cover-error" }, "设为封面失败: " + setCoverError.value) : null,
              h("div", { class: "lg-details-sections" }, [
                h("section", { class: "lg-detail-section" }, [
                  h("h4", "civitai.red 模型属性"),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "模型名称"), h("span", { class: "lg-detail-value" }, civitai.name || "未知")]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "版本名称"), h("span", { class: "lg-detail-value" }, civitai.versionName || "未知")]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "模型 / 版本 ID"), h("span", { class: "lg-detail-value" }, String(civitai.modelId || "未知") + " / " + String(civitai.versionId || "未知"))]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "类型 / 基础模型"), h("span", { class: "lg-detail-value" }, (civitai.type || "未知") + " / " + (civitai.baseModel || "未知"))]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "作者"), h("span", { class: "lg-detail-value" }, civitai.creator || "未知")]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "发布日期"), h("span", { class: "lg-detail-value" }, formatDate(civitai.createdAt))]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "下载 / 评分"), h("span", { class: "lg-detail-value" }, String(stats.downloadCount || 0) + " / " + String(stats.rating || "无"))]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "文件参数"), h("span", { class: "lg-detail-value" }, [fileMetadata.fp, fileMetadata.size, fileMetadata.format].filter(Boolean).join(" · ") || "未知")]),
                  h("div", { class: "lg-detail-row" }, [h("span", { class: "lg-detail-label" }, "安全扫描"), h("span", { class: "lg-detail-value" }, [fileInfo.pickleScanResult, fileInfo.virusScanResult].filter(Boolean).join(" / ") || "未知")]),
                  h("div", { class: "lg-detail-tags" }, (civitai.tags || []).slice(0, 24).map(function(tag) { return h("span", { key: tag }, tag); }))
                ]),
                h("section", { class: "lg-detail-section" }, [
                  h("h4", "训练触发词"),
                  h("div", { class: "lg-detail-words" }, words.length ? words.join(", ") : "civitai.red 未提供触发词")
                ]),
                (civitai.description || civitai.versionDescription) ? h("section", { class: "lg-detail-section" }, [
                  h("h4", "模型说明"),
                  h("div", { class: "lg-detail-description" }, civitai.description || civitai.versionDescription)
                ]) : null
              ])
            ]);
          }
        }
        detailsModal = h("div", { class: "lg-modal", onClick: closeDetails }, [
          h("div", { class: "lg-modal-box lg-details-box", onClick: function(e) { e.stopPropagation(); } }, [
            h("div", { class: "lg-modal-hd lg-details-hd" }, [
              h("span", "civitai.red 模型信息 · " + ((detailsData.value && detailsData.value.civitai && detailsData.value.civitai.name) || detailsTarget.value.name)),
              h("button", { class: "lg-modal-close", onClick: closeDetails }, "×")
            ]),
            h("div", { class: "lg-modal-body lg-details-body" }, detailContent),
            h("div", { class: "lg-modal-ft" }, [
              detailsData.value && detailsData.value.civitai && detailsData.value.civitai.url ? h("button", { class: "lg-btn lg-btn-primary", onClick: function() { openCivitai(detailsData.value.civitai.url); } }, "打开 civitai.red") : null,
              h("button", { class: "lg-btn", onClick: function() { openTriggerEditor(detailsTarget.value); closeDetails(); } }, "编辑触发词"),
              h("button", { class: "lg-btn", onClick: function() { void modelManager.previewDelete(detailsTarget.value); } }, "删除模型与关联文件"),
              h("button", { class: "lg-btn", onClick: closeDetails }, "关闭")
            ])
          ])
        ]);
      }

      var settingsModal = showSettings.value ? h("div", { class: "lg-modal" }, [
        h("div", { class: "lg-modal-box" }, [
          h("div", { class: "lg-modal-hd" }, "Civitai API 设置"),
          h("div", { class: "lg-modal-body" }, [
            h("div", { class: "lg-modal-row" }, [
              h("label", { class: "lg-modal-label" }, "API Key"),
              h("input", {
                class: "lg-modal-input",
                type: "password",
                value: apiKey.value,
                placeholder: "可选，用于获取触发词",
                onInput: function(e) { apiKey.value = e.target.value; }
              })
            ]),
            h("label", { class: "lg-auto-preview" }, [
              h("input", { type: "checkbox", checked: autoPreviewEnabled.value, onChange: function(e) { setAutoPreviewEnabled(e.target.checked); } }),
              h("span", "空闲时自动补全全部模型封面和信息（全画廊共用队列，拖动画布时暂停下一项）")
            ]),
            autoProgress.value.total ? h("div", { class: "lg-modal-tip" }, "后台补全 " + autoProgress.value.done + "/" + autoProgress.value.total) : null,
            h("div", { class: "lg-modal-tip" }, "API Key 仅保存在当前节点 widget 中；自动补全优先读取旁车信息，必要时会计算并向 civitai.red 发送模型文件 SHA256 以识别版本。")
          ]),
          h("div", { class: "lg-modal-ft" }, [
            h("button", { class: "lg-btn lg-btn-primary", onClick: function() { setApiKeyToWidget(apiKey.value); showSettings.value = false; } }, "保存"),
            h("button", { class: "lg-btn", onClick: function() { showSettings.value = false; } }, "取消")
          ])
        ])
      ]) : null;

      var triggerEditorModal = showTriggerEditor.value && triggerEditorTarget.value ? h("div", { class: "lg-modal" }, [
        h("div", { class: "lg-modal-box" }, [
          h("div", { class: "lg-modal-hd" }, "修改触发词"),
          h("div", { class: "lg-modal-body" }, [
            h("div", { class: "lg-modal-tip", style: "margin-bottom:10px;color:#aaa;" }, triggerEditorTarget.value.name),
            h("textarea", {
              class: "lg-modal-input",
              rows: 4,
              placeholder: "输入触发词，用逗号或换行分隔",
              value: (triggerEditorTarget.value.words || []).join(", "),
              onInput: function(e) {
                triggerEditorTarget.value.words = e.target.value.split(/[,，\n]/).map(function(s) { return s.trim(); }).filter(function(s) { return s; });
              }
            })
          ]),
          h("div", { class: "lg-modal-ft" }, [
            h("button", { class: "lg-btn lg-btn-primary", onClick: saveTriggerEditor }, "保存"),
            h("button", { class: "lg-btn", onClick: closeTriggerEditor }, "取消")
          ])
        ])
      ]) : null;

      var editor = profileEditor.value;
      var savingProfile = editor && profileSaving.value.has(editor.item.id);
      var profileModal = editor ? h("div", { class: "lg-modal", onClick: closeProfileEditor }, [
        h("form", {
          class: "lg-modal-box lg-profile-editor", role: "dialog", "aria-modal": "true", "aria-label": "编辑模型备注",
          onSubmit: submitProfileEditor,
          onClick: function(event) { event.stopPropagation(); },
          onKeydown: function(event) {
            if (event.key === "Escape") {
              event.stopPropagation();
              closeProfileEditor();
            }
          },
        }, [
          h("div", { class: "lg-modal-hd" }, "编辑模型备注"),
          h("div", { class: "lg-modal-body lg-profile-body" }, [
            h("div", { class: "lg-profile-filename", title: modelTitle(editor.item) }, editor.item.fileName || editor.item.name),
            h("label", { class: "lg-modal-row" }, [
              h("span", { class: "lg-modal-label" }, "备注名称"),
              h("input", {
                class: "lg-modal-input lg-profile-alias", value: editor.alias, maxlength: 120, disabled: savingProfile,
                onInput: function(event) { editor.alias = event.target.value; },
              }),
            ]),
            h("label", { class: "lg-modal-row" }, [
              h("span", { class: "lg-modal-label" }, "用途说明"),
              h("textarea", {
                class: "lg-modal-input lg-profile-note", rows: 4, value: editor.note, maxlength: 4000, disabled: savingProfile,
                onInput: function(event) { editor.note = event.target.value; },
              }),
            ]),
            profileError.value ? h("div", { class: "lg-profile-error", role: "alert" }, profileError.value) : null,
          ]),
          h("div", { class: "lg-modal-ft" }, [
            h("button", { class: "lg-btn", type: "button", disabled: savingProfile, onClick: closeProfileEditor }, "取消"),
            h("button", { class: "lg-btn lg-btn-primary", type: "submit", disabled: savingProfile }, savingProfile ? "保存中…" : "保存"),
          ]),
        ]),
      ]) : null;

      var selectedPanel = h("div", {
        class: "lg-selected" + (galleryCollapsed.value ? " lg-selected-full" : ""),
        style: galleryCollapsed.value ? "" : "width:" + selectedWidth.value + "px"
      }, [
        !galleryCollapsed.value ? h("div", {
          class: "lg-resizer-right",
          role: "separator",
          tabindex: 0,
          "aria-orientation": "vertical",
          onPointerdown: makePointerDragHandler("x", selectedWidth, function() {
            var total = availableLayoutWidth();
            return [130, Math.max(130, total - sideWidth.value - 180)];
          }, true),
          onKeydown: makeKeyboardResizeHandler("x", selectedWidth, function() {
            var total = availableLayoutWidth();
            return [130, Math.max(130, total - sideWidth.value - 180)];
          }, true),
          title: "拖拽调整宽度"
        }) : null,
        h("div", { class: "lg-sel-hd" }, [
          h("span", "已选 LoRA (" + selectedIds.value.length + " / 启用 " + selectedIds.value.filter(function(id) { return enabledMap.value[id] !== false; }).length + ")"),
          galleryCollapsed.value ? h("span", { class: "lg-sel-hd-tip" }, "画廊已折叠，可用顶部模型树继续添加") : null
        ]),
        h("div", { class: "lg-sel-manual" }, [
          h("div", { class: "lg-sel-manual-label" }, "手动触发词"),
          h("textarea", {
            class: "lg-sel-manual-input",
            rows: 2,
            placeholder: "输入额外触发词，用逗号或换行分隔",
            value: manualTriggers.value,
            onInput: function(e) { manualTriggers.value = e.target.value; setManualTriggersToWidget(e.target.value); }
          })
        ]),
        selectedList.length === 0 ? h("div", { class: "lg-sel-empty" }, galleryCollapsed.value ? "通过顶部「LoRA 模型树」添加模型" : "点击左侧缩略图选择 LoRA") :
          h("div", { class: "lg-sel-list" }, selectedList)
      ]);

      var galleryBody = galleryCollapsed.value ? [selectedPanel] : [
        h("div", { class: "lg-side", style: "width:" + sideWidth.value + "px" }, [
          h("div", {
            class: "lg-resizer",
            role: "separator",
            tabindex: 0,
            "aria-orientation": "vertical",
            onPointerdown: makePointerDragHandler("x", sideWidth, function() {
              var total = availableLayoutWidth();
              return [90, Math.max(90, total - selectedWidth.value - 180)];
            }),
            onKeydown: makeKeyboardResizeHandler("x", sideWidth, function() {
              var total = availableLayoutWidth();
              return [90, Math.max(90, total - selectedWidth.value - 180)];
            }),
            title: "拖拽调整宽度"
          }),
          h("div", { class: "lg-folder-hd" }, [
            h("input", { class: "lg-folder-srch", type: "text", value: folderQuery.value, disabled: selectedOnly.value, placeholder: "搜索文件夹...",
              onInput: function(e) { folderQuery.value = e.target.value; }
            })
          ]),
          h(FolderTree, {
            folders: folders.value, selectedId: folderId.value, onSelect: onFolder, query: folderQuery.value,
            revealParents: revealParents.value,
          })
        ]),
        h("div", { class: "lg-main" }, [
          h("div", { class: "lg-grid-tools" }, [
            h("div", { class: "lg-preview-scale", role: "group", "aria-label": "缩略图大小" }, [
              h("span", { class: "lg-preview-scale-label" }, "缩略图"),
              h("input", {
                class: "lg-preview-scale-range", type: "range", min: 70, max: 180, step: 5,
                value: previewScale.value, "aria-label": "缩略图大小", "aria-valuetext": previewScale.value + "%",
                title: "调整预览卡片大小，图片保持原比例",
                onPointerdown: function(e) { e.stopPropagation(); },
                onKeydown: function(e) { e.stopPropagation(); },
                onInput: function(e) { setPreviewScale(e.target.value, false); },
                onChange: function(e) { setPreviewScale(e.target.value, true); }
              }),
              h("output", { class: "lg-preview-scale-value" }, previewScale.value + "%"),
              h("button", {
                class: "lg-preview-scale-reset", type: "button", disabled: previewScale.value === 100,
                title: "恢复默认大小（100%）", "aria-label": "恢复默认缩略图大小",
                onClick: function() { setPreviewScale(100, true); }
              }, "↺"),
            ]),
            h("div", { class: "lg-grid-controls", role: "group", "aria-label": "排序与筛选" }, [
              h("select", {
                class: "lg-sel", value: sortBy.value, disabled: selectedOnly.value, title: "排序方式", "aria-label": "排序方式",
                onChange: function(e) { sortBy.value = e.target.value; doSearch(); },
              }, [
                h("option", { value: "name" }, "按名称"),
                h("option", { value: "modified" }, "按修改时间"),
                h("option", { value: "size" }, "按大小")
              ]),
              galleryIconButton(sortDir.value === "asc" ? "ascending" : "descending", sortDir.value === "asc" ? "升序" : "降序", {
                class: "lg-sort-direction", disabled: selectedOnly.value,
                onClick: function() { sortDir.value = sortDir.value === "asc" ? "desc" : "asc"; doSearch(); },
              }),
              galleryIconButton("favorite", "仅看收藏", {
                class: ["lg-favorites-only", { on: favoritesOnly.value && !selectedOnly.value }],
                "aria-pressed": favoritesOnly.value && !selectedOnly.value,
                title: "仅看收藏，按当前文件夹和关键词筛选",
                disabled: selectedOnly.value, onClick: toggleFavorites,
              }),
              h("button", {
                class: "lg-btn lg-selected-only" + (selectedOnly.value ? " active on" : ""), type: "button",
                "aria-pressed": String(selectedOnly.value),
                title: "查看全部已选 LoRA（含已忽略项），不受文件夹和搜索限制；关闭后恢复浏览",
                onClick: function() { setSelectedOnly(!selectedOnly.value); }
              }, "仅看已选")
            ]),
          ]),
          visibleItems.length === 0 && (selectedOnly.value || !loading.value) ? h("div", { class: "lg-empty" },
            selectedOnly.value ? "暂无已选 LoRA" : favoritesOnly.value ? "当前分类和搜索条件下没有收藏" : "未找到 LoRA") :
            h("div", { class: "lg-grid", style: { "--lg-card-scale": previewScale.value / 100 }, onScroll: onScroll }, gridCards)
        ]),
        selectedPanel
      ];

      return h("div", { class: "lg-root", ref: function(el) { rootElRef = el; } }, [
        h("div", { class: "lg-bar" }, [
          h("div", { class: "lg-search-field" }, [
            h("input", {
              class: "lg-srch", type: "text", value: query.value, disabled: selectedOnly.value,
              placeholder: "搜索 LoRA...", "aria-label": "搜索 LoRA",
              onInput: onSearchInput, onKeydown: onSearchKeydown,
              onCompositionstart: onSearchCompositionStart, onCompositionend: onSearchCompositionEnd,
            }),
            query.value && !selectedOnly.value ? galleryIconButton("clear", "清除搜索", {
              class: "lg-search-clear",
              onClick: function() {
                clearSearch();
                rootElRef?.querySelector(".lg-srch")?.focus();
              },
            }) : null,
          ]),
          h("div", { class: "lg-bar-actions", role: "group", "aria-label": "画廊工具" }, [
            quickPicker,
            galleryIconButton("duplicates", "模型查重", { class: "lg-model-manager", onClick: modelManager.openScan }),
            galleryIconButton(galleryCollapsed.value ? "expand" : "collapse", galleryCollapsed.value ? "展开画廊" : "折叠画廊", {
              class: "lg-collapse-btn" + (galleryCollapsed.value ? " active on" : ""),
              "aria-expanded": !galleryCollapsed.value,
              onClick: function() { setGalleryCollapsed(!galleryCollapsed.value); },
            }),
            galleryIconButton("refresh", "刷新缓存", {
              onClick: function() {
                fetch("/lora_gallery/clear_cache", {method:"POST"}).then(function() {
                  autoEnrichment.refresh();
                  quickLoaded = false;
                  quickItems.value = [];
                  loadFolders();
                  if (showQuickPicker.value) loadQuickItems(true);
                  if (!galleryCollapsed.value) doSearch();
                });
              },
            }),
            galleryIconButton("clearSelection", "清除选择", { onClick: clearSelection }),
            galleryIconButton("cover", "补全无封面", {
              disabled: batchFilling.value, title: "为当前列表中没有封面的模型补全封面",
              onClick: runBatchFillCovers,
            }),
            galleryIconButton("settings", "设置", { onClick: function() { showSettings.value = true; } }),
            batchFilling.value ? h("span", { class: "lg-cover-progress", role: "status" },
              "补全中 " + batchFillDone.value + "/" + batchFillTotal.value) : null,
          ]),
        ]),

        h("div", { class: "lg-body" + (galleryCollapsed.value ? " collapsed" : "") }, galleryBody),
        !editor && profileError.value ? h("div", { class: "lg-profile-error lg-profile-banner", role: "alert" }, profileError.value) : null,
        settingsModal,
        triggerEditorModal,
        profileModal,
        detailsModal,
        modelManager.render()
      ]);
    };
  }
};

// ============================================================
// CSS
// ============================================================
var CSS = [
  LORA_MODEL_MANAGER_CSS,
  ".lg-root{position:relative;display:flex;flex-direction:column;width:100%;min-width:0;height:100%;box-sizing:border-box;background:#121216;color:#bbb;font:13px/1.5 system-ui;overflow:hidden;border-radius:0 0 8px 8px}",
  ".lg-bar{position:relative;display:flex;gap:6px;padding:6px 8px;background:#1a1a22;border-bottom:1px solid #2a2a32;align-items:center;flex-wrap:wrap;z-index:30}",
  ".lg-bar-actions{display:flex;align-items:center;flex-wrap:wrap;gap:5px;max-width:100%}",
  ".lg-cover-progress{white-space:nowrap;font-size:11px;color:#aeb7c8}",
  ".lg-search-field{position:relative;flex:1 1 130px;min-width:0}",
  ".lg-srch{width:100%;box-sizing:border-box;padding:5px 34px 5px 8px;border:1px solid #333;border-radius:4px;background:#0e0e12;color:#c8c8cc;font-size:12px}",
  ".lg-srch:focus{outline:none;border-color:#4a7de0}",
  ".lg-sel{padding:5px 6px;border:1px solid #333;border-radius:4px;background:#0e0e12;color:#c8c8cc;font-size:11px;cursor:pointer}",
  ".lg-btn{padding:5px 12px;border:1px solid #333;border-radius:6px;background:#1c1c26;color:#c8c8cc;font-size:11px;cursor:pointer;transition:all .2s}",
  ".lg-btn:hover{background:#2a2a36;border-color:#4a7de0;color:#fff}",
  ".lg-icon-btn{display:inline-grid;flex:0 0 28px;width:28px;height:28px;padding:0;box-sizing:border-box;place-items:center}",
  ".lg-icon-btn:hover:enabled{filter:brightness(1.18)}",
  ".lg-icon-btn:disabled{opacity:.5;cursor:default}",
  ".lg-icon-btn:focus-visible,.lg-card-folder:focus-visible{outline:1px solid #8eb6ff;outline-offset:-2px}",
  ".lg-icon{width:16px;height:16px;flex-shrink:0;pointer-events:none}",
  ".lg-search-field .lg-search-clear{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:22px;height:22px}",
  ".lg-btn-primary{background:#2a4a8a;border-color:#4a7de0;color:#fff}",
  ".lg-btn-primary:hover{background:#3a5a9a;border-color:#5a8df0}",
  ".lg-collapse-btn.active,.lg-selected-only.active{background:#254d3a;border-color:#49a775;color:#d9ffea}",
  ".lg-quick-wrap{position:static;display:inline-flex;flex-shrink:0}",
  ".lg-quick-toggle{white-space:nowrap;border-color:#405b8c;color:#dbe7ff}",
  ".lg-quick-popup{position:absolute;top:calc(100% + 6px);left:8px;right:8px;width:auto;height:min(520px,70vh);display:flex;flex-direction:column;background:#15151d;border:1px solid #3a4252;border-radius:8px;box-shadow:0 16px 42px rgba(0,0,0,.65);overflow:hidden;z-index:200}",
  ".lg-quick-head{display:flex;gap:6px;padding:8px;border-bottom:1px solid #2c2c37;background:#1b1b24}",
  ".lg-quick-search{flex:1;min-width:0;padding:6px 8px;border:1px solid #343440;border-radius:5px;background:#0e0e13;color:#d2d2d8;font-size:11px}",
  ".lg-quick-search:focus{outline:none;border-color:#4a7de0}",
  ".lg-quick-summary{padding:5px 9px;color:#737b8b;font-size:9px;border-bottom:1px solid #25252e}",
  ".lg-quick-breadcrumb{display:flex;align-items:center;gap:4px;min-height:31px;padding:4px 8px;border-bottom:1px solid #292933;background:#17171f;overflow-x:auto;box-sizing:border-box}",
  ".lg-quick-crumb{max-width:180px;padding:3px 7px;border:0;border-radius:4px;background:transparent;color:#8490a5;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}",
  ".lg-quick-crumb:hover{background:#252b39;color:#d7dbe4}",
  ".lg-quick-crumb.current{color:#dce6fb;background:#29354b}",
  ".lg-quick-crumb-sep{color:#535c6c;font-size:13px}",
  ".lg-quick-browser{position:relative;flex:1;display:flex;min-height:0;overflow:hidden}",
  ".lg-quick-columns{flex:1;display:flex;min-width:0;overflow:hidden;background:#121219}",
  ".lg-quick-column{width:auto;min-width:0;flex:1 1 50%;height:100%;display:flex;flex-direction:column;border-right:1px solid #2c2c36;background:#15151d;box-sizing:border-box}",
  ".lg-quick-search-column{width:100%;min-width:0;flex-basis:100%}",
  ".lg-quick-column-title{height:30px;padding:7px 10px;box-sizing:border-box;border-bottom:1px solid #292933;color:#7f8797;font-size:10px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:#181820}",
  ".lg-quick-column-list{flex:1;min-height:0;overflow-y:auto;padding:5px}",
  ".lg-quick-folder,.lg-quick-model{width:100%;min-height:34px;padding:5px 7px;border:0;border-radius:5px;background:transparent;color:#b9bbc3;display:flex;align-items:center;gap:7px;text-align:left;cursor:pointer;box-sizing:border-box}",
  ".lg-quick-folder:hover,.lg-quick-model:hover,.lg-quick-folder.active{background:#272d3b;color:#fff}",
  ".lg-quick-folder.active{box-shadow:inset 2px 0 #4a7de0}",
  ".lg-quick-folder{font-weight:600;color:#a7adba}",
  ".lg-quick-folder-icon{width:16px;color:#6caee8;font-size:13px;transform:scaleX(1.15)}",
  ".lg-quick-file-icon{width:16px;height:16px;display:flex;align-items:center;justify-content:center;border:1px solid #53627d;border-radius:3px;color:#9eb6e1;font-size:8px;font-weight:700;flex-shrink:0}",
  ".lg-quick-folder-name,.lg-quick-model-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".lg-quick-model-name{flex:1}",
  ".lg-quick-model-path{max-width:105px;color:#667085;font-size:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".lg-quick-count{margin-left:auto;color:#5f6878;font-size:9px}",
  ".lg-quick-chevron{width:10px;color:#697386;font-size:16px;line-height:1;text-align:right}",
  ".lg-quick-model-state{margin-left:auto;color:#7195d8;font-size:12px;white-space:nowrap}",
  ".lg-quick-trigger-mark{width:16px;height:16px;display:flex;align-items:center;justify-content:center;border-radius:3px;background:#4f3d78;color:#decaff;font-size:9px;font-weight:700;flex-shrink:0}",
  ".lg-quick-model.selected{color:#7fa991;background:rgba(47,93,68,.2);cursor:default}",
  ".lg-quick-model.selected .lg-quick-model-state{color:#69b087}",
  ".lg-quick-preview{position:absolute;left:12px;top:10px;width:230px;max-height:calc(100% - 20px);padding:10px;box-sizing:border-box;border:1px solid #3a3d49;border-radius:8px;background:#181820;overflow:auto;box-shadow:0 12px 32px rgba(0,0,0,.62);z-index:20;pointer-events:none}",
  ".lg-quick-preview-img{width:100%;height:250px;display:block;object-fit:contain;border-radius:7px;background:#0c0c11;box-shadow:0 5px 18px rgba(0,0,0,.35)}",
  ".lg-quick-preview-name{margin-top:9px;color:#e0e1e7;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".lg-quick-preview-path{margin-top:3px;color:#737b8b;font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".lg-quick-preview-meta{margin-top:5px;color:#8a93a4;font-size:9px}",
  ".lg-quick-preview-words{margin-top:8px;padding:7px;border-radius:5px;background:#111118;color:#bba9dd;font-size:9px;line-height:1.5;overflow-wrap:anywhere}",
  ".lg-quick-state{padding:24px 12px;text-align:center;color:#737b88;font-size:11px}",
  ".lg-quick-error{color:#e98282}",
  ".lg-quick-limit{padding:8px;text-align:center;color:#9a7b55;font-size:9px}",
  ".lg-body{display:flex;flex:1;overflow:hidden;position:relative}",
  ".lg-side{position:relative;width:160px;min-width:90px;max-width:none;border-right:1px solid #2a2a32;background:#16161e;overflow:auto;padding:8px 0;flex-shrink:0}",
  ".lg-resizer{position:absolute;top:0;right:0;width:6px;height:100%;cursor:col-resize;background:transparent;z-index:10;touch-action:none;user-select:none}",
  ".lg-resizer:hover{background:rgba(74,125,224,0.35)}",
  ".lg-folder-hd{padding:8px 10px;border-bottom:1px solid #2a2a32}",
  ".lg-folder-srch{width:100%;padding:5px 8px;border:1px solid #333;border-radius:4px;background:#0e0e12;color:#c8c8cc;font-size:11px;box-sizing:border-box}",
  ".lg-folder-srch:focus{outline:none;border-color:#4a7de0}",
  ".lg-main{flex:1 1 auto;display:flex;flex-direction:column;overflow:hidden;min-width:180px;background:#0f0f14;min-height:0}",
  ".lg-grid-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;flex:0 0 auto;min-width:0;padding:6px 8px;border-bottom:1px solid #2a2a32}",
  ".lg-preview-scale{display:flex;align-items:center;gap:5px;flex:1 1 166px;min-width:0;color:#aeb7c8;font-size:11px}",
  ".lg-grid-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:5px;margin-left:auto;max-width:100%}",
  ".lg-selected-only{white-space:nowrap;flex:0 0 auto}",
  ".lg-preview-scale-label{flex:0 0 auto;white-space:nowrap}",
  ".lg-preview-scale-range{flex:1 1 110px;min-width:30px;max-width:160px;margin:0;accent-color:#6495ed;cursor:pointer}",
  ".lg-preview-scale-value{flex:0 0 34px;text-align:right;font-variant-numeric:tabular-nums}",
  ".lg-preview-scale-reset{flex:0 0 24px;width:24px;padding:0;border:1px solid #3b4352;border-radius:4px;background:#1c1c26;color:#c8c8cc;font-size:16px;line-height:22px;cursor:pointer}",
  ".lg-preview-scale-reset:disabled{opacity:.4;cursor:default}",
  // At 100%, four previews share the available width after the three 8px gaps.
  // Narrow panes reduce the count; the existing size slider scales this base.
  ".lg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,calc(max(90px,calc((100% - 24px) / 4)) * var(--lg-card-scale,1))),1fr));grid-auto-rows:min-content;gap:8px;padding:10px;overflow-y:auto;flex:1;width:100%;box-sizing:border-box;align-content:start;align-items:start;min-height:0}",
  ".lg-grid::-webkit-scrollbar{width:8px}",
  ".lg-grid::-webkit-scrollbar-track{background:transparent}",
  ".lg-grid::-webkit-scrollbar-thumb{background:#3a3a45;border-radius:4px}",
  ".lg-grid::-webkit-scrollbar-thumb:hover{background:#4a4a55}",
  ".lg-empty{display:flex;align-items:center;justify-content:center;height:100%;color:#555;font-size:14px}",
  ".lg-loading{grid-column:1/-1;padding:30px;color:#777;text-align:center}",
  ".lg-card{position:relative;width:100%;min-width:0;height:auto;box-sizing:border-box;border-radius:8px;overflow:hidden;cursor:pointer;border:2px solid transparent;background:#1a1a24;transition:border-color .16s,box-shadow .16s;display:flex;flex-direction:column;box-shadow:0 3px 10px rgba(0,0,0,0.28)}",
  ".lg-card:hover{border-color:#4a7de0;box-shadow:0 5px 14px rgba(0,0,0,0.42);z-index:10}",
  ".lg-card.sel{border-color:#4a7de0;background:#1e2a40;box-shadow:inset 0 0 0 2px #4a7de0}",
  ".lg-img-box{position:relative;width:100%;height:auto;aspect-ratio:var(--lg-preview-aspect,3/4);display:flex;align-items:center;justify-content:center;overflow:hidden;background:#000;flex-shrink:0}",
  ".lg-img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;background:#111}",
  ".lg-card-info{position:relative;min-width:0;flex:0 0 auto;min-height:48px;background:#16161e;overflow:hidden}",
  ".lg-card-meta{display:flex;align-items:center;gap:5px;min-width:0;padding:0 5px 5px}",
  ".lg-civ-btn{position:static;flex:0 0 auto;height:18px;padding:0 6px;border-radius:4px;border:1px solid rgba(90,145,255,.5);background:rgba(38,76,145,.82);color:#dce8ff;font-size:9px;font-weight:600;cursor:pointer;z-index:7;opacity:.86;transition:opacity .15s,background .15s}",
  ".lg-civ-btn:hover{opacity:1;background:#315ca5}",
  ".lg-dl-btn{position:absolute;top:6px;right:30px;width:22px;height:22px;border-radius:4px;border:none;background:rgba(60,180,100,0.9);color:#fff;font-size:10px;font-weight:bold;cursor:pointer;z-index:5;opacity:0;transition:opacity .2s}",
  ".lg-card:hover .lg-dl-btn{opacity:1}",
  ".lg-edit-btn{position:absolute;top:6px;left:6px;width:22px;height:22px;border-radius:4px;border:none;background:rgba(120,80,200,0.9);color:#fff;font-size:10px;font-weight:bold;cursor:pointer;z-index:5;opacity:0;transition:opacity .2s}",
  ".lg-card:hover .lg-edit-btn{opacity:1}",
  ".lg-name{padding:5px 6px 1px;font-size:11px;color:#ddd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".lg-card-name-row{display:flex;align-items:center;gap:2px;padding-right:4px;min-height:24px}",
  ".lg-card-name-row .lg-name{flex:1;min-width:0;padding-top:2px}",
  ".lg-card-info .lg-profile-btn,.lg-sel-item .lg-profile-btn{flex:0 0 18px;min-width:18px;width:18px;height:18px;padding:1px;border:0;background:transparent;color:#9aa8bf}",
  ".lg-profile-btn .lg-icon{width:13px;height:13px}",
  ".lg-profile-btn:hover{color:#e1e9fb}",
  ".lg-profile-btn.on,.lg-quick-favorites.on,.lg-favorites-only.on{color:#ffd37e}",
  ".lg-profile-btn.on .lg-icon,.lg-quick-favorites.on .lg-icon,.lg-favorites-only.on .lg-icon{fill:currentColor}",
  ".lg-card-note{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;white-space:pre-line;margin:1px 6px 3px;color:#b4c2d8;font-size:10px;line-height:1.35}",
  ".lg-card-folder{display:flex;align-items:center;gap:4px;width:calc(100% - 10px);min-width:0;margin:0 5px 3px;padding:1px 2px;box-sizing:border-box;background:transparent;border:0;color:#a0b3d0;text-align:left;font:10px/1.4 system-ui}",
  ".lg-card-folder .lg-icon{width:12px;height:12px}",
  ".lg-card-folder-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  "button.lg-card-folder{cursor:pointer}",
  "button.lg-card-folder:hover{color:#d5e6ff;text-decoration:underline}",
  ".lg-card-trigger{flex:1 1 auto;min-width:0;color:#7f8796;font-size:9px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;word-break:normal}",
  ".lg-size-badge{position:absolute;top:6px;right:6px;z-index:4;padding:2px 5px;border-radius:4px;background:rgba(0,0,0,0.65);color:#ddd;font-size:9px;font-weight:600;pointer-events:none}",
  ".lg-check{position:absolute;inset:0;background:rgba(74,125,224,0.25);display:flex;align-items:center;justify-content:center;z-index:6;pointer-events:none;animation:checkPop .2s cubic-bezier(0.175, 0.885, 0.32, 1.275)}",
  ".lg-check::after{content:'\u2714';width:32px;height:32px;background:#4a7de0;border-radius:50%;color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:bold;box-shadow:0 4px 10px rgba(0,0,0,0.4);border:2px solid #fff}",
  "@keyframes checkPop{from{transform:scale(0.8);opacity:0}to{transform:scale(1);opacity:1}}",
  ".lg-selected{position:relative;width:200px;min-width:130px;max-width:none;border-left:1px solid #2a2a32;background:#16161e;overflow:hidden;display:flex;flex-direction:column;flex-shrink:0}",
  ".lg-selected-full{width:100%!important;min-width:0;max-width:none;border-left:0;flex:1 1 auto}",
  ".lg-resizer-right{position:absolute;top:0;left:0;width:6px;height:100%;cursor:col-resize;background:transparent;z-index:10;touch-action:none;user-select:none}",
  ".lg-resizer-right:hover{background:rgba(74,125,224,0.35)}",
  ".lg-sel-hd{padding:8px 10px;font-weight:600;border-bottom:1px solid #2a2a32;background:#1a1a22;color:#ddd;display:flex;align-items:center;justify-content:space-between;gap:12px}",
  ".lg-sel-hd-tip{font-size:9px;font-weight:400;color:#71809b}",
  ".lg-sel-manual{padding:10px;border-bottom:1px solid #2a2a32;background:#16161e}",
  ".lg-sel-manual-label{font-size:11px;color:#999;margin-bottom:6px}",
  ".lg-sel-manual-input{width:100%;min-height:46px;padding:6px 8px;border:1px solid #333;border-radius:4px;background:#0e0e12;color:#c8c8cc;font-size:11px;resize:vertical;box-sizing:border-box}",
  ".lg-sel-manual-input:focus{outline:none;border-color:#4a7de0}",
  ".lg-sel-empty{padding:20px 10px;color:#666;text-align:center;font-size:11px}",
  ".lg-sel-list{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px;min-height:0}",
  ".lg-selected-full .lg-sel-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));grid-auto-rows:min-content;align-content:start;padding:12px;gap:10px}",
  ".lg-sel-item{display:flex;align-items:center;gap:8px;padding:6px;background:#1a1a24;border-radius:6px;border:1px solid #2a2a32;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s}",
  ".lg-sel-handle{flex:0 0 22px;align-self:stretch;display:grid;place-items:center;cursor:grab;color:#9bb5dc;font-size:12px;line-height:1;user-select:none;touch-action:none}",
  ".lg-sel-handle:focus-visible{outline:2px solid #78aaff;border-radius:3px}",
  ".lg-sel-handle:active{cursor:grabbing}",
  ".lg-sel-item.enabled{border-color:#3b73d1;background:#223554;box-shadow:inset 3px 0 #4a86eb}",
  ".lg-sel-item.drop-before{box-shadow:inset 0 3px #78aaff}",
  ".lg-sel-item.drop-after{box-shadow:inset 0 -3px #78aaff}",
  ".lg-sel-item.drop-horizontal.drop-before{box-shadow:inset 3px 0 #78aaff}",
  ".lg-sel-item.drop-horizontal.drop-after{box-shadow:inset -3px 0 #78aaff}",
  ".lg-sel-item.enabled:hover{background:#294266;border-color:#5593ef}",
  ".lg-sel-item.disabled{opacity:.58;border-style:dashed;background:#14141a}",
  ".lg-sel-item.disabled:hover{opacity:.78;border-color:#596173}",
  ".lg-sel-item.disabled .lg-sel-thumb{filter:grayscale(1)}",
  ".lg-sel-thumb{width:40px;height:40px;border-radius:4px;object-fit:cover;background:#000;flex-shrink:0}",
  ".lg-sel-info{flex:1;min-width:0}",
  ".lg-sel-name{font-size:11px;color:#ccc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".lg-sel-note{font-size:9px;color:#b4c2d8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}",
  ".lg-sel-trigger{font-size:9px;color:#888;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}",
  ".lg-sel-weight{width:50px;padding:3px;border:1px solid #333;border-radius:3px;background:#0e0e12;color:#c8c8cc;font-size:11px;text-align:center}",
  ".lg-sel-remove{width:20px;height:20px;border-radius:50%;border:none;background:#e55;color:#fff;font-size:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}",
  ".lg-sel-civ{width:22px;height:22px;border-radius:4px;border:none;background:rgba(74,125,224,0.85);color:#fff;font-size:10px;font-weight:bold;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}",
  ".lg-modal{position:absolute;inset:0;background:rgba(0,0,0,0.72);display:flex;align-items:center;justify-content:center;z-index:10000}",
  ".lg-modal-box{width:360px;background:#1a1a22;border:1px solid #333;border-radius:10px;box-shadow:0 20px 50px rgba(0,0,0,0.6);overflow:hidden}",
  ".lg-modal-hd{padding:12px 16px;font-size:14px;font-weight:600;border-bottom:1px solid #2a2a32;background:#121216;color:#ddd}",
  ".lg-modal-body{padding:16px}",
  ".lg-modal-row{display:flex;flex-direction:column;gap:6px}",
  ".lg-modal-label{font-size:12px;color:#999}",
  ".lg-modal-input{width:100%;padding:8px 10px;border:1px solid #333;border-radius:4px;background:#0e0e12;color:#c8c8cc;font-size:12px;box-sizing:border-box}",
  ".lg-modal-input:focus{outline:none;border-color:#4a7de0}",
  ".lg-modal-tip{font-size:11px;color:#666;margin-top:10px}",
  ".lg-profile-editor{width:min(420px, calc(100% - 24px))}",
  ".lg-profile-body{display:flex;flex-direction:column;gap:10px}",
  ".lg-profile-filename{overflow-wrap:anywhere;color:#98a5b9;font-size:11px}",
  ".lg-profile-note{min-height:68px;resize:vertical}",
  ".lg-profile-error{color:#ffb5b5;font-size:11px;white-space:pre-line}",
  ".lg-profile-banner{position:absolute;z-index:20;right:10px;bottom:10px;max-width:calc(100% - 20px);padding:7px 10px;border:1px solid #683745;border-radius:5px;background:#301b25}",
  ".lg-modal-ft{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid #2a2a32;background:#121216}",
  ".lg-auto-preview{display:flex;align-items:center;gap:8px;margin-top:14px;color:#bbb;font-size:11px;cursor:pointer}",
  ".lg-details-box{width:min(780px,calc(100% - 28px));max-height:calc(100% - 28px);display:flex;flex-direction:column}",
  ".lg-details-hd{display:flex;align-items:center;justify-content:space-between;gap:12px}",
  ".lg-modal-close{border:0;background:transparent;color:#aaa;font-size:22px;line-height:1;cursor:pointer}",
  ".lg-details-body{padding:12px;overflow:auto;min-height:120px}",
  ".lg-details-state{padding:36px;text-align:center;color:#8f98a8}",
  ".lg-details-error{color:#e98282}",
  ".lg-details-layout{display:grid;grid-template-columns:210px minmax(0,1fr);gap:12px;align-items:start}",
  ".lg-details-images{display:grid;grid-template-columns:1fr 1fr;gap:6px;max-height:520px;overflow:auto}",
  ".lg-details-image{width:100%;height:150px;object-fit:cover;border-radius:6px;background:#0b0b0f}",
  ".lg-details-image-wrap{position:relative}",
  ".lg-details-image-setcover{position:absolute;left:4px;right:4px;bottom:4px;padding:4px 0;font-size:10px;border:none;border-radius:4px;background:rgba(20,20,26,.85);color:#f0c040;cursor:pointer;opacity:0;transition:opacity .15s}",
  ".lg-details-image-wrap:hover .lg-details-image-setcover{opacity:1}",
  ".lg-details-image-setcover:disabled{cursor:default;opacity:1;color:#888}",
  ".lg-details-cover-error{grid-column:1/-1;color:#e77;font-size:11px;padding:6px 8px;background:rgba(200,60,60,.12);border-radius:4px}",
  ".lg-details-no-image{height:180px;display:flex;align-items:center;justify-content:center;border:1px dashed #34343e;border-radius:6px;color:#666}",
  ".lg-details-sections{display:flex;flex-direction:column;gap:8px;min-width:0}",
  ".lg-detail-section{padding:9px 10px;border:1px solid #2e2e38;border-radius:7px;background:#15151c}",
  ".lg-detail-section h4{margin:0 0 7px;color:#d9d9df;font-size:12px}",
  ".lg-detail-row{display:grid;grid-template-columns:112px minmax(0,1fr);gap:8px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.035);font-size:10px}",
  ".lg-detail-label{color:#777f8d}",
  ".lg-detail-value{color:#c8c8cf;overflow-wrap:anywhere;white-space:pre-wrap}",
  ".lg-hash{font-family:ui-monospace,monospace;font-size:9px}",
  ".lg-detail-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:7px}",
  ".lg-detail-tags span{padding:2px 6px;border-radius:10px;background:#263452;color:#aebfe4;font-size:9px}",
  ".lg-detail-words{padding:7px;border-radius:5px;background:#101016;color:#d3c08d;line-height:1.6;overflow-wrap:anywhere}",
  ".lg-detail-description{max-height:130px;overflow:auto;color:#a9a9b2;font-size:10px;line-height:1.6;white-space:pre-wrap}",
  ".lg-detail-empty{color:#666;font-size:10px;padding:4px 0}",
  "@media(max-width:760px){.lg-details-layout{grid-template-columns:1fr}.lg-details-images{grid-template-columns:repeat(4,1fr);max-height:150px}.lg-details-image{height:120px}}",
  ".lg-root .ft-wrap{user-select:none}",
  ".lg-root .ft-empty{padding:12px;color:#555;font-size:11px;text-align:center}",
  ".lg-root .ft-r{display:flex;align-items:center;padding:6px 12px;cursor:pointer;white-space:nowrap;overflow:hidden;border-radius:0 20px 20px 0;margin:1px 0;transition:all .15s;font-size:11px;color:#999;position:relative}",
  ".lg-root .ft-r:hover{background:rgba(255,255,255,0.05);color:#ccc}",
  ".lg-root .ft-r.sel{background:linear-gradient(90deg, #3a5a8a, #4a7de0);color:#fff;font-weight:600}",
  ".lg-root .ft-arr,.lg-root .ft-arr-place{width:18px;font-size:10px;color:#555;text-align:center;flex-shrink:0;transition:transform .25s}",
  ".lg-root .ft-arr.open{transform:rotate(90deg);color:#999}",
  ".lg-root .ft-nm{overflow:hidden;text-overflow:ellipsis;flex:1}"
].join("\n");

// ============================================================
app.registerExtension({
  name: "EagleSuite.LoraGallery",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "EagleLoraGalleryNode") return;

    var HIDDEN_WIDGETS = ["selection_data", "civitai_api_key", "manual_triggers"];
    // Version 3 is the first layout that uses a stable, bounded DOM viewport.
    // Persist it on new/current nodes so a deliberately tall gallery is not
    // mistaken for an old height-feedback artifact on the next workflow load.
    var LORA_LAYOUT_VERSION = 3;

    var inputDefs = nodeData && (nodeData.input || nodeData.inputs);
    ["required", "optional"].forEach(function(groupName) {
      var group = inputDefs && inputDefs[groupName];
      HIDDEN_WIDGETS.forEach(function(name) {
        var definition = group && group[name];
        if (!Array.isArray(definition)) return;
        definition[1] = Object.assign({}, definition[1] || {}, {
          hidden: true, vueNode: "never", hideInPanel: true
        });
      });
    });

    var hideWidgets = function(node) {
      if (!node.widgets || !node.widgets.length) return false;
      var found = false;
      for (var i = 0; i < node.widgets.length; i++) {
        var w = node.widgets[i];
        if (HIDDEN_WIDGETS.indexOf(w.name) < 0) continue;
        w.type = "hidden";
        w.options = w.options || {};
        Object.assign(w.options, { hidden: true, vueNode: "never", hideInPanel: true });
        w.computeSize = function() { return [0, -4]; };
        w.hidden = true;
        w.draw = function() {};
        node.widgets.splice(i, 1, w);
        found = true;
      }
      if (found) node.setDirtyCanvas(true, true);
      return found;
    };

    var orig = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function() {
      if (orig) orig.apply(this, arguments);
      if (this._lgInit) return;
      this._lgInit = true;

      // CivitAI credentials remain in the runtime widget for prompt execution,
      // but workflow JSON is exportable and must not include the key. Resolve
      // the widget at serialization time because some frontends create their
      // native widgets after onNodeCreated returns.
      var originalSerialize = this.serialize;
      this.serialize = function() {
        this.properties = this.properties || {};
        this.properties.eagle_layout_size_version = LORA_LAYOUT_VERSION;
        var data = originalSerialize ? originalSerialize.apply(this, arguments) : {};
        var keyWidget = (this.widgets || []).find(function(w) { return w.name === "civitai_api_key"; });
        data = redactSecretWidgetFromWorkflow(data, this, keyWidget) || {};
        data.properties = data.properties || {};
        data.properties.eagle_layout_size_version = LORA_LAYOUT_VERSION;
        return data;
      };

      if (!this.size || Number(this.size[0]) < 480 || Number(this.size[1]) < 260) {
        this.setSize([960, 720]);
      }
      hideWidgets(this);
      var hideNodeRef = this;
      setTimeout(function() { hideWidgets(hideNodeRef); }, 0);
      setTimeout(function() { hideWidgets(hideNodeRef); }, 250);
      setTimeout(function() { hideWidgets(hideNodeRef); }, 500);

      if (!document.getElementById("lg-style")) {
        var s = document.createElement("style"); s.id = "lg-style"; s.textContent = CSS; document.head.appendChild(s);
      }

      var el = document.createElement("div");
      // DOM widget 的百分比宽度会受创建时布局缓存影响。节点变宽后改用实时像素宽度，
      // 避免 Vue 画廊仍停留在旧宽度并被挤在节点左侧。
      // Nodes 2.0 mounts this in an auto-sized grid/flex row. Isolate its
      // intrinsic size so all cards cannot enlarge the row past the node.
      // Native flex sizing still fills the available space on either renderer.
      el.style.cssText = "width:940px;max-width:none;min-width:0;min-height:280px;height:100%;contain:size;box-sizing:border-box;overflow:hidden;border-radius:0 0 8px 8px;background:#121216;";

      var INITIAL_VIEWPORT_HEIGHT = 550;
      var MIN_VIEWPORT_HEIGHT = 280;
      var currentViewportHeight = INITIAL_VIEWPORT_HEIGHT;
      var MAX_VIEWPORT_HEIGHT = 4096;
      var widget = this.addDOMWidget("lora_gallery", "div", el, {
        serialize: false, hideInPanel: true,
        getMinHeight: function() { return MIN_VIEWPORT_HEIGHT; },
        getMaxHeight: function() { return MAX_VIEWPORT_HEIGHT; },
        getHeight: function() { return currentViewportHeight; },
      });
      widget.width = undefined;
      this._lgReleaseWheel = bindNodeWidgetScroll(el);
      widget._eagleViewportHeight = INITIAL_VIEWPORT_HEIGHT;
      // Do not install an instance computeSize override here.  Current ComfyUI
      // classifies any such widget as fixed-height; the inherited
      // DOMWidgetImpl.computeLayoutSize is what makes this surface consume the
      // remaining node body while keeping getMinHeight/getMaxHeight bounded.

      var applyFrame = function(size) {
        var nodeWidth = Number(size && size[0]) || 960;
        var w = Math.max(320, nodeWidth - 20);
        var h = Math.min(MAX_VIEWPORT_HEIGHT, Math.max(MIN_VIEWPORT_HEIGHT, (Number(size && size[1]) || 720) - 170));
        currentViewportHeight = h;
        widget._eagleViewportHeight = h;
        el.style.width = w + "px";
        el.style.height = h + "px";
        var host = el.parentElement;
        if (host) {
          host.style.width = w + "px";
          host.style.maxWidth = "none";
          host.style.overflow = "hidden";
        }
        return [w, h];
      };
      var nodeRef = this;
      this._lgApplyFrame = applyFrame;
      applyFrame(this.size);

      // 强制重新计算 ComfyUI 节点尺寸，消除隐藏 widget 留下的空隙
      try { nodeRef.setDirtyCanvas(true, true); } catch (e) {}

      try {
        var appInstance = createApp(LoraGallery, { node: nodeRef });
        appInstance.mount(el);
        this._vueApp = appInstance;
      } catch (e) {
        console.error("[LoraGallery] mount failed:", e);
        el.replaceChildren();
        var errorBox = document.createElement("div");
        errorBox.style.cssText = "padding:30px;color:#e55";
        errorBox.textContent = "Error: " + (e && e.message ? e.message : "mount failed");
        el.appendChild(errorBox);
      }

      var onResize = this.onResize;
      this.onResize = function(size) {
        if (onResize) onResize.apply(this, arguments);
        applyFrame(size);
        try { nodeRef.setDirtyCanvas(true, true); } catch (e) {}
      };

      // 工作流恢复尺寸发生在 onNodeCreated 之后时，补一次异步同步。
      setTimeout(function() { applyFrame(nodeRef.size); }, 0);
      setTimeout(function() { applyFrame(nodeRef.size); }, 250);
    };

    var onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function() {
      var result = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      var nodeRef = this;
      hideWidgets(nodeRef);
      setTimeout(function() {
        hideWidgets(nodeRef);
        if (nodeRef._lgApplyFrame) nodeRef._lgApplyFrame(nodeRef.size);
        nodeRef._eagleRestoreSplitLayout?.();
        nodeRef._eagleRestorePreviewScale?.();
        nodeRef._eagleRestoreUiState?.();
      }, 0);
      setTimeout(function() { hideWidgets(nodeRef); }, 250);
      return result;
    };

    var onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function() {
      this._lgReleaseWheel?.();
      this._lgReleaseWheel = null;
      if (this._vueApp) { this._vueApp.unmount(); this._vueApp = null; }
      this._lgApplyFrame = null;
      this._eagleRestoreUiState = null;
      this._eagleRestoreSplitLayout = null;
      this._eagleRestorePreviewScale = null;
      if (onRemoved) onRemoved.apply(this, arguments);
    };
  }
});
