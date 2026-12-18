/**
 * Danbooru 标签语义搜索 + 图库浏览节点（Vue 3 增强版）
 *
 * 功能整合：
 *   1. 左侧：语义标签搜索面板
 *   2. 右侧：Danbooru 图库浏览（无限滚动）
 *   3. 图片卡片：悬浮编辑按钮 + 已编辑徽章
 *   4. 编辑面板：分类标签展示 + 右键菜单（搜索/删除）+ 添加 + 复制 + 重置
 *   5. 底部：已选图片预览条
 *   6. 输出：IMAGE + STRING
 */
import { app } from "../../../scripts/app.js";
import { pauseReviewAutoQueue, queueNodeTask } from "./review_gate_flow.js";
import { loadGalleryWhenVisible } from "./gallery_visibility.js";
import { createLatestRequest, createSharedJsonReader, galleryImageSources, layoutGalleryPosts, uniqueGalleryPosts, visibleGalleryPosts } from "./danbooru_runtime.js";
import { displayDanbooruTag } from "./danbooru_tag_format.js";
import { normalizeGachaConfig, gachaRequest, createGachaControls, keepGachaTags, upgradeGachaWorkflow } from "./danbooru_gacha.js";
import { createExclusionInput } from "./danbooru_exclusions.js";
import { observeAnnotationProgress, annotationProgressView, annotationProgressBadge, createAnnotationProgressClock } from "./danbooru_progress.js";
import { createApp, h, ref, reactive, computed, nextTick, onMounted, onBeforeUnmount, watch } from "../lib/vue.esm-browser.js";
import "./eagle_vue_theme.js";

// ════════════════════════════════════════════════════════════════════════════
// 常量定义
// ════════════════════════════════════════════════════════════════════════════

const MODE_OPTIONS = [
  { value: "full_scene",       label: "完整画面" },
  { value: "concept_explore",  label: "概念发散" },
  { value: "subject_describe", label: "描述查词" },
  { value: "precise_lookup",   label: "精确查询" },
];

const CATEGORY_OPTIONS = [
  { value: "all",       label: "全部类别" },
  { value: "general",   label: "General" },
  { value: "artist",    label: "Artist" },
  { value: "character", label: "Character" },
  { value: "copyright", label: "Copyright" },
  { value: "meta",      label: "Meta" },
];

const GALLERY_SORT_OPTIONS = [
  { value: "id_desc", label: "最新" },
  { value: "score", label: "评分热门" },
  { value: "favcount", label: "收藏热门" },
  { value: "random", label: "随机" },
];

const RATING_OPTIONS = [
  { value: "all",          label: "全部评级" },
  { value: "general",      label: "General (SFW)" },
  { value: "sensitive",    label: "Sensitive" },
  { value: "questionable", label: "Questionable" },
  { value: "explicit",     label: "Explicit (NSFW)" },
];

// 标签分类顺序与中文标题
const TAG_CATEGORIES = [
  { key: "artist",    label: "艺术家" },
  { key: "copyright", label: "版权" },
  { key: "character", label: "角色" },
  { key: "general",   label: "通用" },
  { key: "meta",      label: "元数据" },
];

const PAGE_LIMIT = 40;
const libraryFacetLabels = reactive({});
const TAG_SOURCE_LABELS = { character: "角色输入", reverse: "反推", image: "选图", detail: "图片编辑", semantic: "语义搜索", manual: "手动", gacha: "抽卡" };
const ANNOTATION_FIELDS = ["annotation_source", "annotation_model", "annotation_status", "annotation_updated_at", "annotation_confidence"];
const librarySummary = reactive({ pending: null, approved: 0, updatedAt: "" });
function applyLibraryInfo(data) {
  if (!data?.success) return;
  Object.assign(libraryFacetLabels, data.facets || {});
  if (data.status) {
    librarySummary.pending = Number(data.status.annotations?.pending || 0);
    librarySummary.approved = Number(data.status.annotations?.approved || 0);
    librarySummary.updatedAt = data.status.last_annotation_update || "";
  }
}
function annotationDate(value) { return String(value || "未记录").replace("T", " ").replace(/Z$/, " UTC"); }
function annotationDescription(item) {
  const source = item.annotation_source;
  const label = item.translation_manual && source !== "manual" ? "人工编辑 · 尚未保存词库"
    : source === "manual" ? "人工修订 · 已采用"
    : source === "model" ? "模型采用"
    : source === "catalog" ? "随附词表" : item.translation ? "现有注释 · 来源未记录" : "暂无中文注释";
  const confidence = !item.translation_manual && source === "model" && Number.isFinite(item.annotation_confidence)
    ? ` · 模型置信度 ${Math.round(item.annotation_confidence * 100)}%` : "";
  return `${label}${item.annotation_model ? ` · ${item.annotation_model}` : ""}${confidence} · 更新：${annotationDate(item.annotation_updated_at)}`;
}

const TAG_KIND_LABELS = {
  semantic: "语义", detail: "图片", manual: "手动", gacha: "抽卡",
  outfit: "服装", action: "动作", expression: "表情", scene: "场景", environment: "环境", composition: "构图",
  lighting: "光照", quality: "质量", identity: "身份/角色", appearance: "外观", body: "身体", face: "面部", general: "通用",
};
const REVERSE_SCOPES = [
  { key: "identity", label: "角色身份" },
  { key: "appearance", label: "外观特征" },
  { key: "outfit", label: "服装配饰" },
  { key: "expression", label: "表情" },
  { key: "action", label: "动作姿势" },
  { key: "composition", label: "视角构图" },
  { key: "scene", label: "场景环境" },
  { key: "lighting", label: "光照" },
  { key: "style", label: "风格" },
];
const DEFAULT_REVERSE_SCOPES = REVERSE_SCOPES
  .filter(item => item.key !== "identity" && item.key !== "style")
  .map(item => item.key);
const PROMPT_KIND_LABELS = {
  outfit: "服装", action: "动作", expression: "表情", scene: "场景",
  environment: "环境", composition: "构图", lighting: "光照",
};

const GachaControls = createGachaControls({ h });
const ExclusionInput = createExclusionInput({ h, ref, watch, onBeforeUnmount });

const TAG_MAJOR_GROUPS = [
  { key: "character", label: "人物" },
  { key: "styling", label: "服装装饰" },
  { key: "action", label: "动作表情" },
  { key: "world", label: "场景环境" },
  { key: "visual", label: "构图画面" },
  { key: "other", label: "其他" },
];

const TAG_SUBGROUP_LABELS = {
  artist: "艺术家", copyright: "版权", character: "角色", identity: "身份", appearance: "外观特征", body: "身体特征", face: "面部特征",
  clothing: "服装", footwear: "鞋袜", accessory: "配饰",
  expression: "表情", gaze: "视线", pose: "姿势", interaction: "动作/交互",
  place: "地点", weather: "天气/时间", object: "物件/背景",
  composition: "镜头构图", lighting: "光照色彩", quality: "质量/元数据",
  manual: "手动", general: "未分类",
};

// 运行期显示设置由设置弹窗即时更新。界面本身固定中文，避免保留无效语言选项。
const danbooruUiSettings = reactive({
  tagDisplayLanguage: "bilingual",
  groupOutputTags: false,
});

function applyDanbooruUiSettings(settings = {}) {
  danbooruUiSettings.tagDisplayLanguage = settings.tag_display_language || "bilingual";
  danbooruUiSettings.groupOutputTags = false;
}

async function readJsonResponse(response, label = "服务") {
  const raw = await response.text();
  if (!raw.trim()) {
    throw new Error(`${label}返回空响应；前后端版本可能不一致，请重启 ComfyUI 后刷新浏览器`);
  }
  try {
    return JSON.parse(raw);
  } catch (_) {
    throw new Error(`${label}返回非 JSON（HTTP ${response.status}）：${raw.slice(0, 160)}`);
  }
}

const readSharedDanbooruJson=createSharedJsonReader(async url=>{
  const response=await fetch(url);
  const data=await readJsonResponse(response);
  if(!response.ok)throw new Error(data.error||`HTTP ${response.status}`);
  return data;
});

function outputDraftChanged(node, snapshot) {
  let current = "";
  try {
    const widget = (node.widgets || []).find(item => item.name === "selection_data");
    current = JSON.parse(widget?.value || "{}").draft_revision || "";
  } catch (_) {}
  return current !== (snapshot?.draft_revision || "");
}

function inferTagTaxonomy(value) {
  const item = typeof value === "string" ? { tag: value } : (value || {});
  // Explicit user-assigned purpose wins over imported facet suggestions. The
  // previous facet-first branch made a saved "kind" appear to reset on reload.
  const explicitKind = String(item.kind || "").toLowerCase();
  const purposes = {
    identity: { major: "character", sub: "identity" },
    appearance: { major: "character", sub: "appearance" },
    body: { major: "character", sub: "body" },
    face: { major: "character", sub: "face" },
    outfit: { major: "styling", sub: "clothing" },
    expression: { major: "action", sub: "expression" },
    action: { major: "action", sub: "pose" },
    scene: { major: "world", sub: "place" },
    environment: { major: "world", sub: "object" },
    composition: { major: "visual", sub: "composition" },
    lighting: { major: "visual", sub: "lighting" },
    quality: { major: "visual", sub: "quality" },
  };
  if (purposes[explicitKind]) return purposes[explicitKind];
  if (Array.isArray(item.facets) && item.facets.length) {
    const facet = item.facets[0];
    Object.assign(TAG_SUBGROUP_LABELS, item.facet_labels || libraryFacetLabels);
    const major = { identity: "character", body: "character", hair: "character", face: "character",
      clothing: "styling", pose: "action", action: "action", expression: "action", scene: "world",
      environment: "world", camera: "visual", lighting: "visual", style: "visual" }[facet.split(".")[0]];
    if (major) return { major, sub: facet };
  }
  const tag = String(item.tag || "").toLowerCase().replace(/\s+/g, "_");
  const cn = String(item.translation || item.cn_name || translationCache[tag] || "").toLowerCase();
  const text = tag + "_" + cn;
  const category = String(item.category || "general").toLowerCase();
  let kind = String(item.kind || "general").toLowerCase();

  if (["artist", "copyright", "character"].includes(category)) {
    return { major: "character", sub: category };
  }
  if (category === "meta") kind = "quality";
  if (["semantic", "detail", "manual", "gacha", "general"].includes(kind)) {
    const rules = [
      ["quality", /masterpiece|best_quality|highres|absurdres|lowres|watermark|signature|commentary|request|censored|monochrome|greyscale/],
      ["lighting", /light|lighting|shadow|sunlight|backlight|glow|ray|reflection|bloom|neon|lens_flare/],
      ["composition", /view|shot|angle|focus|depth_of_field|perspective|portrait|close[-_]?up|full_body|upper_body|cowboy_shot|from_/],
      ["expression", /smile|grin|blush|frown|angry|cry|tear|expression|closed_eyes|one_eye_closed|open_mouth|closed_mouth|tongue|pout|surprised/],
      ["action", /holding|sitting|standing|walking|running|kneeling|lying|looking|facing|leaning|reaching|raised_|spread_|crossed_|hug|kiss|fighting|dancing|reading|eating|drinking|sleeping|gesture|pose/],
      ["outfit", /dress|shirt|skirt|coat|jacket|uniform|clothes|pants|shorts|socks|stockings|thighhighs|pantyhose|legwear|boots|shoes|gloves|hat|cap|ribbon|tie|collar|scarf|swimsuit|bikini|lingerie|armor|apron|hoodie|sweater|bra|panties|accessor|jewel/],
      ["environment", /rain|snow|weather|sky|cloud|sunset|sunrise|night|day|morning|evening|season|wind|fog|mist|water|fire|flower|tree|grass/],
      ["scene", /indoors|outdoors|room|bedroom|classroom|school|street|city|forest|garden|beach|ocean|mountain|library|station|platform|park|cafe|restaurant|office|background|scenery/],
      ["appearance", /hair|eyes|skin|breast|chest|ass|hips|waist|body|face|ears|horns|tail|wings|age|girl|boy|female|male|solo|multiple_/],
    ];
    kind = rules.find(([, pattern]) => pattern.test(text))?.[0] || kind;
  }

  if (kind === "appearance") return { major: "character", sub: "appearance" };
  if (kind === "outfit") {
    if (/boots|shoes|socks|stockings|thighhighs|pantyhose|legwear|sandals|heels|footwear/.test(text)) return { major: "styling", sub: "footwear" };
    if (/hat|cap|ribbon|tie|collar|scarf|gloves|jewel|accessor|bag|belt|necklace|earring/.test(text)) return { major: "styling", sub: "accessory" };
    return { major: "styling", sub: "clothing" };
  }
  if (kind === "expression") return { major: "action", sub: "expression" };
  if (kind === "action") {
    if (/looking|facing|eye_contact|gaze/.test(text)) return { major: "action", sub: "gaze" };
    if (/holding|hug|kiss|touch|fighting|reading|eating|drinking|interaction/.test(text)) return { major: "action", sub: "interaction" };
    return { major: "action", sub: "pose" };
  }
  if (kind === "scene") return { major: "world", sub: "place" };
  if (kind === "environment") return { major: "world", sub: /rain|snow|weather|sunset|sunrise|night|day|morning|evening|wind|fog|mist/.test(text) ? "weather" : "object" };
  if (kind === "composition") return { major: "visual", sub: "composition" };
  if (kind === "lighting") return { major: "visual", sub: "lighting" };
  if (kind === "quality") return { major: "visual", sub: "quality" };
  return { major: "other", sub: kind === "manual" ? "manual" : "general" };
}

function buildTagTaxonomy(tags) {
  const entries = (tags || []).map((item, index) => ({ item, index, ...inferTagTaxonomy(item) }));
  return TAG_MAJOR_GROUPS.map(group => {
    const groupEntries = entries.filter(entry => entry.major === group.key);
    const subKeys = [...new Set(groupEntries.map(entry => entry.sub))];
    return { ...group, entries: groupEntries, subKeys };
  }).filter(group => group.entries.length);
}

function splitPromptTags(text) {
  const result = [];
  let current = "", depth = 0, quote = "";
  for (const char of String(text || "")) {
    if (quote) {
      current += char;
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if ("([{<".includes(char)) { depth++; current += char; continue; }
    if (")]}>".includes(char)) { depth = Math.max(0, depth - 1); current += char; continue; }
    if (depth === 0 && (char === "," || char === ";" || char === "，" || char === "；" || char === "、" || char === "\n" || char === "\r")) {
      if (current.trim()) result.push(current.trim());
      current = "";
    } else current += char;
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

function validTranslation(value) {
  const text = String(value || "").trim();
  return text && !text.includes("\uFFFD");
}

function resolveTranslation(tag, value = "") {
  return validTranslation(value) ? value : (translationCache[tag] || "");
}

function normalizeNsfwTriState(value) {
  if (value === 0 || value === 1) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return null; // Missing, unknown and explicit null remain unknown.
}

function normalizeTagItem(value, defaults = {}) {
  const raw = typeof value === "string" ? { tag: value } : (value || {});
  let sourceTag = String(raw.tag || "").trim();
  const inlineWeight = sourceTag.match(/^\(([^(),]+):\s*(-?\d+(?:\.\d+)?)\)$/);
  if (inlineWeight) sourceTag = inlineWeight[1].trim();
  const tag = sourceTag.replace(/\s+/g, "_");
  if (!tag) return null;
  const cached = approvedMetadataCache[tag] || {};
  if (!validTranslation(raw.translation)) requestTranslations([tag]);
  const weightValue = Number(raw.weight == null ? (inlineWeight ? inlineWeight[2] : 1) : raw.weight);
  return {
    tag,
    translation: resolveTranslation(tag, raw.translation),
    category: raw.category || defaults.category || "general",
    kind: raw.kind || defaults.kind || "general",
    kind_manual: raw.kind_manual === true,
    translation_manual: raw.translation_manual === true || (cached.translation_manual === true && (!raw.translation || raw.translation === cached.cn_name)),
    ...Object.fromEntries(ANNOTATION_FIELDS.map(key => [key, raw[key] ?? cached[key] ?? (key === "annotation_confidence" ? null : "")])),
    // Safety is independent from purpose. Missing/unknown rating must not be
    // displayed as SFW; preserve backend review data across workflow saves.
    rating: raw.rating || defaults.rating || "unknown",
    nsfw: normalizeNsfwTriState(Object.prototype.hasOwnProperty.call(raw, "nsfw") ? raw.nsfw : defaults.nsfw),
    facets: Array.isArray(raw.facets) ? raw.facets.slice() : [],
    facet_labels: raw.facet_labels || {},
    pinned: raw.pinned === true,
    trait_slot: typeof raw.trait_slot === "string" ? raw.trait_slot : "",
    trait_slots: Array.isArray(raw.trait_slots) ? raw.trait_slots.filter(value => typeof value === "string") : [],
    source: raw.source || defaults.source || "manual",
    // Weight is intentionally not clamped. Advanced prompt syntaxes may use
    // values outside the usual -2..2 range; only reject non-finite values.
    weight: Number.isFinite(weightValue) ? weightValue : 1,
    enabled: raw.enabled !== false,
  };
}

function isGachaItem(item) {
  return String(item?.source || "").startsWith("gacha");
}

function mergeTagItems(current, incoming, defaults = {}) {
  const result = (current || []).map(item => normalizeTagItem(item)).filter(Boolean);
  const keys = new Set(result.map(item => item.tag.toLowerCase()));
  (incoming || []).forEach(value => {
    const item = normalizeTagItem(value, defaults);
    if (item && !keys.has(item.tag.toLowerCase())) {
      keys.add(item.tag.toLowerCase());
      result.push(item);
    }
  });
  requestTranslations(result.map(item => item.tag));
  return result;
}

// ════════════════════════════════════════════════════════════════════════════
// 工具函数
// ════════════════════════════════════════════════════════════════════════════

function proxiedImageUrl(url) {
  if (!url) return "";
  return "/danbooru_search/image_proxy?url=" + encodeURIComponent(url);
}

function getRatingColor(rating) {
  const map = {
    "g": "#2a5a2a",
    "s": "#5a4a2a",
    "q": "#5a3a2a",
    "e": "#5a2a2a",
  };
  return map[rating] || "#3a3a3a";
}

function getRatingLabel(rating) {
  const map = { "g": "G", "s": "S", "q": "Q", "e": "E" };
  return map[rating] || "?";
}

function splitTags(str) {
  return (str || "").split(" ").map(t => t.trim()).filter(Boolean);
}

// 从 post 解析原始分类标签
function parseOriginalTags(post) {
  return {
    artist:    splitTags(post.tag_string_artist),
    copyright: splitTags(post.tag_string_copyright),
    character: splitTags(post.tag_string_character),
    general:   splitTags(post.tag_string_general),
    meta:      splitTags(post.tag_string_meta),
  };
}

// ── 全局翻译缓存 ──────────────────────────────────────────────────────────
const translationCache = reactive({});   // { tag: cn_name }
const approvedMetadataCache = reactive({}); // Only approved taxonomy.
let _pendingTranslate = new Set();
let _translateTimer = null;
const translationVersions = new Map();

function requestTranslations(tags, force = false) {
  let need = false;
  tags.forEach(t => {
    if (t && (force || !(t in translationCache)) && !_pendingTranslate.has(t)) {
      _pendingTranslate.add(t);
      translationVersions.set(t, (translationVersions.get(t) || 0) + 1);
      need = true;
    }
  });
  if (!need) return;

  clearTimeout(_translateTimer);
  _translateTimer = setTimeout(async () => {
    const batch = Array.from(_pendingTranslate);
    _pendingTranslate = new Set();
    if (batch.length === 0) return;
    const versions = new Map(batch.map(tag => [tag, translationVersions.get(tag)]));
    // The backend accepts at most 200 tags; keep larger visible batches intact
    // by sending bounded chunks, and never let an older read undo a correction.
    for (let start = 0; start < batch.length; start += 200) {
     const chunk = batch.slice(start, start + 200);
     try {
      const res = await fetch("/danbooru_search/translate_tags_batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: chunk }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) continue;
      chunk.forEach(tag => {
        if (versions.get(tag) !== translationVersions.get(tag)) return;
        translationCache[tag] = typeof data.translations?.[tag] === "string" ? data.translations[tag] : "";
        if (data.metadata?.[tag] && typeof data.metadata[tag] === "object") approvedMetadataCache[tag] = data.metadata[tag];
        else delete approvedMetadataCache[tag];
      });
     } catch (_) { /* A failed chunk can be retried by an explicit refresh. */ }
    }
  }, 200);
}

// ════════════════════════════════════════════════════════════════════════════
// 编辑状态存储（跨组件共享）
// ════════════════════════════════════════════════════════════════════════════

const editedStore = reactive({});          // { postId: {artist:[],...} }
const editedFlags = reactive(new Set());   // 已编辑的 postId 集合

function ensureEditStore(post) {
  const id = String(post.id);
  if (!editedStore[id]) {
    editedStore[id] = JSON.parse(JSON.stringify(parseOriginalTags(post)));
  }
  return editedStore[id];
}

function getEffectiveTags(post) {
  const id = String(post.id);
  return editedStore[id] || parseOriginalTags(post);
}

function isPostEdited(post) {
  return editedFlags.has(String(post.id));
}

function recomputeEditedFlag(post) {
  const id = String(post.id);
  const orig = parseOriginalTags(post);
  const cur = editedStore[id];
  if (!cur) { editedFlags.delete(id); return; }
  const changed = TAG_CATEGORIES.some(c => {
    const a = [...(orig[c.key] || [])].sort().join(" ");
    const b = [...(cur[c.key] || [])].sort().join(" ");
    return a !== b;
  });
  if (changed) editedFlags.add(id);
  else editedFlags.delete(id);
}

function resetEdits(post) {
  const id = String(post.id);
  editedStore[id] = JSON.parse(JSON.stringify(parseOriginalTags(post)));
  editedFlags.delete(id);
}

// 把某个 post 的有效标签展平成数组（用于选中输出）
function flattenEffectiveTags(post) {
  const t = getEffectiveTags(post);
  const out = [];
  ["artist", "copyright", "character", "general", "meta"].forEach(k => {
    (t[k] || []).forEach(tag => out.push(tag));
  });
  return out;
}

// ════════════════════════════════════════════════════════════════════════════
// 子组件：语义标签搜索面板
// ════════════════════════════════════════════════════════════════════════════

const TagSearchPanel = {
  name: "TagSearchPanel",
  props: {
    onAddOutput: Function,
    onSearchGallery: Function,
  },
  setup(props) {
    const query = ref("");
    const mode = ref("full_scene");
    const category = ref("all");
    const showNsfw = ref(false);
    const loading = ref(false);
    const errorMsg = ref("");
    const results = ref([]);
    const keywords = ref([]);
    const searchSummary = ref("");
    const searchElapsed = ref(null);
    const selected = ref([]);
    const related = ref([]);
    const relatedLoading = ref(false);
    const searchRequests=createLatestRequest();
    const relatedRequests=createLatestRequest();

    const selectedTags = computed(() => {
      const s = {};
      selected.value.forEach(it => { s[it.tag] = true; });
      return s;
    });

    async function doSearch() {
      if (!query.value.trim()) return;
      const request=searchRequests.begin();
      const startedAt = performance.now();
      loading.value = true;
      errorMsg.value = "";
      searchElapsed.value = null;

      try {
        const res = await fetch("/danbooru_search/search", {
          signal: request.signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: query.value,
            search_mode: mode.value,
            category: category.value,
            show_nsfw: showNsfw.value,
          }),
        });

        const data = await readJsonResponse(res, "本地标签搜索接口");
        if(!request.isCurrent())return;

        if (data.success) {
          results.value = data.results || [];
          keywords.value = data.keywords || [];
          const source = data.data_source || {};
          const semanticText = source.semantic
            ? `；向量 ${source.semantic}${source.semantic_rows ? ` ${Number(source.semantic_rows).toLocaleString()} 条` : ""}`
            : "";
          searchSummary.value = `检索来源：精确 ${source.direct || "未知"}${semanticText}`;
          searchElapsed.value = Math.round(performance.now() - startedAt);
        } else {
          errorMsg.value = data.error || "搜索失败";
          results.value = [];
          searchSummary.value = "";
        }
      } catch (e) {
        if(!request.isCurrent()||e.name==='AbortError')return;
        errorMsg.value = "请求失败: " + e.message;
        results.value = [];
        searchSummary.value = "";
      } finally {
        if(request.isCurrent())loading.value = false;
      }
    }

    function toggleSelect(item) {
      if (selectedTags.value[item.tag]) {
        selected.value = selected.value.filter(s => s.tag !== item.tag);
      } else {
        selected.value.push({
          ...Object.fromEntries(ANNOTATION_FIELDS.map(key => [key, item[key]])),
          translation_manual: item.translation_manual,
          tag: item.tag,
          cn_name: item.cn_name,
          category: item.category,
          kind: item.kind,
          rating: item.rating,
          nsfw: item.nsfw,
          facets: item.facets, facet_labels: item.facet_labels,
          score: item.score,
        });
      }
      loadRelated();
    }

    function removeSelected(item) {
      selected.value = selected.value.filter(s => s.tag !== item.tag);
      loadRelated();
    }

    function clearSelected() {
      relatedRequests.cancel();
      clearTimeout(_relatedTimer);
      _relatedTimer = null;
      selected.value = [];
      related.value = [];
      relatedLoading.value = false;
    }

    let _relatedTimer = null;
    function loadRelated() {
      clearTimeout(_relatedTimer);
      relatedRequests.cancel();
      relatedLoading.value=false;
      if (selected.value.length === 0) {
        related.value = [];
        return;
      }

      _relatedTimer = setTimeout(async () => {
        const request=relatedRequests.begin();
        _relatedTimer = null;
        relatedLoading.value = true;
        const tags = selected.value.map(s => s.tag);

        try {
          const res = await fetch("/danbooru_search/related", {
            signal: request.signal,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tags, limit: 50, show_nsfw: showNsfw.value }),
          });

          const data = await readJsonResponse(res, "关联标签接口");
          if(!request.isCurrent())return;
          if (data.success) {
            related.value = data.results || [];
          }
        } catch (e) {
          // 忽略
        } finally {
          if(request.isCurrent())relatedLoading.value = false;
        }
      }, 350);
    }

    function addFromRelated(item) {
      if (selectedTags.value[item.tag]) return;
      selected.value.push({
        tag: item.tag,
        cn_name: item.cn_name,
        category: item.category,
        kind: item.kind,
        rating: item.rating,
        nsfw: item.nsfw,
        facets: item.facets, facet_labels: item.facet_labels,
        score: item.cooc_score,
      });
      loadRelated();
    }

    function selectedItems() {
      return selected.value.map(s => ({
          ...Object.fromEntries(ANNOTATION_FIELDS.map(key => [key, s[key]])),
          translation_manual: s.translation_manual,
          tag: s.tag,
          translation: s.cn_name || "",
          category: String(s.category || "general").toLowerCase(),
          kind: s.kind || "semantic",
          rating: s.rating || "unknown",
          nsfw: normalizeNsfwTriState(s.nsfw),
          facets: s.facets, facet_labels: s.facet_labels,
          source: "semantic",
          weight: 1,
          enabled: true,
      }));
    }

    function addToOutput() {
      if (props.onAddOutput && selected.value.length > 0) {
        props.onAddOutput(selectedItems());
      }
    }

    function searchGalleryOnly() {
      if (props.onSearchGallery && selected.value.length > 0) {
        props.onSearchGallery(selectedItems());
      }
    }

    onBeforeUnmount(() => {
      searchRequests.cancel();
      relatedRequests.cancel();
      clearTimeout(_relatedTimer);
      _relatedTimer = null;
    });

    return () => {
      return h("div", { class: "dbs-panel" }, [
        h("div", { class: "dbs-search-box" }, [
          h("textarea", {
            class: "dbs-input",
            "aria-label": "标签搜索词",
            placeholder: "本地标签库查词（中/英文），例如：一个在雨中奔跑的少女",
            value: query.value,
            onInput: e => { query.value = e.target.value; },
            onKeydown: e => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                doSearch();
              }
            },
          }),

          h("div", { class: "dbs-toolbar" }, [
            h("select", {
              class: "dbs-select",
              "aria-label": "标签搜索方式",
              value: mode.value,
              onChange: e => { mode.value = e.target.value; },
            }, MODE_OPTIONS.map(o => h("option", { value: o.value }, o.label))),

            h("select", {
              class: "dbs-select",
              "aria-label": "标签搜索类别",
              value: category.value,
              onChange: e => { category.value = e.target.value; },
            }, CATEGORY_OPTIONS.map(o => h("option", { value: o.value }, o.label))),

            h("label", { class: "dbs-check" }, [
              h("input", {
                type: "checkbox",
                checked: showNsfw.value,
                onChange: e => { showNsfw.value = e.target.checked; },
              }),
              " NSFW",
            ]),

            h("button", {
              class: "dbs-btn primary",
              disabled: !query.value.trim(),
              onClick: doSearch,
            }, loading.value ? "搜索中…" : "🔍 搜索"),
          ]),

          searchElapsed.value !== null ? h("div", {
            class: "dbs-search-meta", role: "status",
            title: [searchSummary.value, ...keywords.value].filter(Boolean).join("\n"),
          }, [
            h("span", { class: "dbs-search-terms" }, keywords.value.join(" / ")),
            h("span", {}, `${results.value.length} 条 · ${searchElapsed.value < 1000 ? searchElapsed.value + " 毫秒" : (searchElapsed.value / 1000).toFixed(1) + " 秒"}`),
          ]) : null,
        ]),

        h("div", { class: "dbs-results", "aria-busy": loading.value }, [
          errorMsg.value
            ? h("div", { class: "dbs-error" }, errorMsg.value)
            : loading.value
            ? h("div", { class: "dbs-empty" }, "🔄 搜索中…")
            : results.value.length === 0
            ? h("div", { class: "dbs-empty" }, searchElapsed.value === null ? "输入描述并回车搜索" : "未找到匹配标签")
            : h("div", { class: "dbs-table" }, results.value.map(r => {
                return h("div", {
                  class: ["dbs-row", selectedTags.value[r.tag] ? "selected" : ""],
                  title: [r.tag, r.cn_name, r.wiki].filter(Boolean).join("\n"),
                  onClick: () => toggleSelect(r),
                }, [
                  h("input", {
                    type: "checkbox",
                    checked: !!selectedTags.value[r.tag],
                    onClick: e => {
                      e.stopPropagation();
                      toggleSelect(r);
                    },
                  }),
                  h("span", { class: "dbs-tag", title: r.tag }, displayDanbooruTag(r.tag)),
                  h("span", { class: "dbs-cn" }, r.cn_name || ""),
                  h("span", { class: "dbs-cat dbs-cat-" + (r.category || "").toLowerCase() }, r.category || ""),
                  h("span", { class: "dbs-count", title: "Danbooru 作品数" }, r.count ? Number(r.count).toLocaleString() : ""),
                  h("span", { class: "dbs-score" }, r.score != null ? r.score.toFixed(2) : ""),
                ]);
              })),
        ]),

        h("div", { class: "dbs-selected compact" }, [
          h("div", { class: "dbs-selected-header" }, [
            h("span", {}, "候选标签 " + selected.value.length + " 个"),
            selected.value.length > 0
              ? h("button", { class: "dbs-btn small primary", onClick: addToOutput }, "加入输出")
              : null,
            selected.value.length > 0
              ? h("button", { class: "dbs-btn small", onClick: searchGalleryOnly }, "仅搜索图库")
              : null,
            selected.value.length > 0
              ? h("button", { class: "dbs-btn small", onClick: clearSelected }, "清除")
              : null,
          ]),
        ]),

        h("div", { class: "dbs-related" }, [
          h("div", { class: "dbs-related-header" }, "关联推荐" + (relatedLoading.value ? " …" : "")),
          h("div", { class: "dbs-related-list" }, related.value.length === 0
            ? [h("div", { class: "dbs-empty-small" }, "勾选标签后自动推荐")]
            : related.value.map(r => {
                return h("div", { class: "dbs-related-row", onClick: () => addFromRelated(r) }, [
                  h("span", { class: "dbs-tag", title: r.tag }, displayDanbooruTag(r.tag)),
                  h("span", { class: "dbs-cn" }, r.cn_name || ""),
                  h("span", { class: "dbs-score" }, r.cooc_score != null ? r.cooc_score.toFixed(2) : ""),
                ]);
              }),
          ),
        ]),
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 子组件：标签右键菜单
// ════════════════════════════════════════════════════════════════════════════

const TagContextMenu = {
  name: "TagContextMenu",
  props: {
    state: Object,       // { visible, x, y, tag, category }
    onSearch: Function,
    onDelete: Function,
  },
  setup(props) {
    return () => {
      if (!props.state.visible) return h("div");
      return h("div", {
        class: "dbs-tag-context-menu",
        style: { left: props.state.x + "px", top: props.state.y + "px" },
        onClick: e => e.stopPropagation(),
      }, [
        h("div", {
          class: "dbs-tag-context-menu-item",
          onClick: () => props.onSearch && props.onSearch(props.state.tag),
        }, "🔍 搜索此标签"),
        h("div", {
          class: "dbs-tag-context-menu-item",
          onClick: () => props.onDelete && props.onDelete(props.state.tag, props.state.category),
        }, "🗑️ 删除"),
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 子组件：图片详情 / 编辑面板
// ════════════════════════════════════════════════════════════════════════════

const PostEditDialog = {
  name: "PostEditDialog",
  props: {
    post: Object,
    onClose: Function,
    onSearchTag: Function,     // 把标签送到图库搜索框
    onEdited: Function,        // 编辑发生后回调（同步选中项标签）
    onAddTags: Function,       // 把高亮标签加入节点顶部标签编辑器
  },
  setup(props) {
    // 保证编辑副本存在
    ensureEditStore(props.post);

    const store = computed(() => editedStore[String(props.post.id)]);

    const addCategory = ref("general");
    const addValue = ref("");
    const highlighted = reactive(new Set());

    const ctxMenu = reactive({
      visible: false, x: 0, y: 0, tag: "", category: "",
    });

    // 请求当前所有标签的翻译
    function requestAllTranslations() {
      const all = [];
      TAG_CATEGORIES.forEach(c => {
        (store.value[c.key] || []).forEach(t => all.push(t));
      });
      requestTranslations(all);
    }
    requestAllTranslations();

    function showCtxMenu(e, tag, category) {
      e.preventDefault();
      e.stopPropagation();
      ctxMenu.visible = true;
      ctxMenu.x = e.clientX;
      ctxMenu.y = e.clientY;
      ctxMenu.tag = tag;
      ctxMenu.category = category;
    }

    function hideCtxMenu() {
      ctxMenu.visible = false;
    }

    function deleteTag(tag, category) {
      const arr = store.value[category];
      const idx = arr.indexOf(tag);
      if (idx > -1) arr.splice(idx, 1);
      recomputeEditedFlag(props.post);
      hideCtxMenu();
      props.onEdited && props.onEdited(props.post);
    }

    function searchTag(tag) {
      hideCtxMenu();
      props.onSearchTag && props.onSearchTag(tag);
    }

    function addTag() {
      const val = addValue.value.trim().replace(/\s+/g, "_");
      if (!val) return;
      const cat = addCategory.value;
      if (!store.value[cat].includes(val)) {
        store.value[cat].push(val);
        requestTranslations([val]);
        recomputeEditedFlag(props.post);
        props.onEdited && props.onEdited(props.post);
      }
      addValue.value = "";
    }

    function toggleHighlighted(tag) {
      if (highlighted.has(tag)) highlighted.delete(tag);
      else highlighted.add(tag);
    }

    function selectableTags() {
      const parts = [];
      TAG_CATEGORIES.forEach(cat => (store.value[cat.key] || []).forEach(tag => {
        parts.push({ tag, category: cat.key, translation: translationCache[tag] || "" });
      }));
      return parts;
    }

    function detailSections() {
      const sections = [];
      TAG_CATEGORIES.forEach(cat => {
        const tags = store.value[cat.key] || [];
        if (!tags.length) return;
        if (cat.key !== "general") {
          sections.push({ key: cat.key, label: cat.label, category: cat.key, tags });
          return;
        }
        const buckets = new Map();
        tags.forEach(tag => {
          const taxonomy = inferTagTaxonomy({ tag, translation: translationCache[tag], category: cat.key, kind: "detail" });
          const key = taxonomy.major + "/" + taxonomy.sub;
          if (!buckets.has(key)) buckets.set(key, { taxonomy, tags: [] });
          buckets.get(key).tags.push(tag);
        });
        for (const [key, bucket] of buckets) {
          const majorLabel = TAG_MAJOR_GROUPS.find(item => item.key === bucket.taxonomy.major)?.label || "其他";
          const subLabel = TAG_SUBGROUP_LABELS[bucket.taxonomy.sub] || bucket.taxonomy.sub;
          sections.push({ key: "general-" + key, label: majorLabel + " / " + subLabel, category: cat.key, tags: bucket.tags });
        }
      });
      return sections;
    }

    function copyTags() {
      const text = selectableTags()
        .filter(item => highlighted.has(item.tag))
        .map(item => displayDanbooruTag(item.tag)).join(", ");
      if (!text) return;
      navigator.clipboard.writeText(text).catch(() => {});
    }

    function addHighlighted() {
      const items = selectableTags().filter(item => highlighted.has(item.tag)).map(item => ({
        ...item, kind: item.category === "general" ? "detail" : item.category,
        source: "detail", weight: 1, enabled: true,
      }));
      if (items.length && props.onAddTags) props.onAddTags(items);
    }

    function selectAllTags() {
      selectableTags().forEach(item => highlighted.add(item.tag));
    }

    function doReset() {
      resetEdits(props.post);
      requestAllTranslations();
      props.onEdited && props.onEdited(props.post);
    }

    onMounted(() => {
      document.addEventListener("click", hideCtxMenu);
    });
    onBeforeUnmount(() => {
      document.removeEventListener("click", hideCtxMenu);
    });

    return () => {
      const post = props.post;
      const edited = isPostEdited(post);

      return h("div", { class: "dbs-modal-backdrop", onClick: props.onClose }, [
        h("div", {
          class: "dbs-modal dbs-detail-modal",
          onClick: e => e.stopPropagation(),
        }, [
          h("div", { class: "dbs-detail-header" }, [
            h("h3", {}, "🖼 图片详情 #" + post.id + (edited ? "  (已编辑)" : "")),
            h("button", { class: "dbs-btn small", onClick: props.onClose }, "✕"),
          ]),

          h("div", { class: "dbs-detail-body" }, [
            h("div", { class: "dbs-detail-preview" }, [
              h("img", {
                src: proxiedImageUrl(post.large_file_url || post.file_url || post.preview_file_url),
                alt: "Danbooru #" + post.id,
              }),
            ]),
            h("div", { class: "dbs-detail-side" }, [
              h("div", { class: "dbs-detail-tags" }, detailSections().map(section => h("div", { class: "dbs-tag-section", key: section.key }, [
                h("div", { class: "dbs-tag-section-title" }, section.label + " (" + section.tags.length + ")"),
                h("div", { class: "dbs-tag-group" }, section.tags.map(tag => {
                  const cn = translationCache[tag];
                  const mode = danbooruUiSettings.tagDisplayLanguage;
                  const label = mode === "zh" && cn ? cn : (mode === "bilingual" && cn ? (tag + " (" + cn + ")") : tag);
                  return h("div", {
                    class: ["dbs-tag-chip", "dbs-tag-category-" + section.category, highlighted.has(tag) ? "highlighted" : ""],
                    key: tag,
                    title: cn ? (tag + " · " + cn) : tag,
                    onClick: () => toggleHighlighted(tag),
                    onContextmenu: e => showCtxMenu(e, tag, section.category),
                  }, label);
                })),
              ]))),
              h("div", { class: "dbs-detail-footer" }, [
                h("div", { class: "dbs-add-tag-row" }, [
                  h("select", {
                    class: "dbs-select",
                    value: addCategory.value,
                    onChange: e => { addCategory.value = e.target.value; },
                  }, TAG_CATEGORIES.map(c => h("option", { value: c.key }, c.label))),
                  h("input", {
                    class: "dbs-input-line",
                    style: { flex: "1", margin: "0" },
                    placeholder: "输入新标签，回车添加",
                    value: addValue.value,
                    onInput: e => { addValue.value = e.target.value; },
                    onKeydown: e => { if (e.key === "Enter") { e.preventDefault(); addTag(); } },
                  }),
                  h("button", { class: "dbs-btn small", onClick: addTag }, "➕ 添加"),
                ]),
                h("div", { class: "dbs-detail-actions" }, [
                  h("button", { class: "dbs-detail-btn", onClick: selectAllTags }, "全选"),
                  h("button", { class: "dbs-detail-btn", onClick: () => highlighted.clear() }, "清除高亮"),
                  h("button", { class: "dbs-detail-btn primary", onClick: addHighlighted }, "➕ 加入节点标签"),
                  h("button", { class: "dbs-detail-btn primary", onClick: copyTags }, "📋 复制高亮标签"),
                  h("button", { class: "dbs-detail-btn", disabled: !edited, onClick: doReset }, "🔄 重置标签"),
                ]),
              ]),
            ]),
          ]),

          h(TagContextMenu, {
            state: ctxMenu,
            onSearch: searchTag,
            onDelete: deleteTag,
          }),
        ]),
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 子组件：图库浏览面板（无限滚动）
// ════════════════════════════════════════════════════════════════════════════

const GalleryPanel = {
  name: "GalleryPanel",
  props: {
    initialTags: String,
    initialSelections: Array,
    onSelectionChange: Function,
    onAddTags: Function,
  },
  setup(props) {
    const tags = ref(props.initialTags || "");
    const page = ref(1);
    const posts = ref([]);
    const loading = ref(false);
    const loadingMore = ref(false);
    const hasMore = ref(false);
    const errorMsg = ref("");
    const selected = reactive(new Set());
    const selectedPosts = ref([]);
    const ratingFilter = ref("general");
    const sortOrder = ref("id_desc");
    const minScore = ref(0);
    const minFavorites = ref(0);
    const poolQuery = ref("");
    const poolResults = ref([]);
    const poolLoading = ref(false);
    const pageLimit = ref(PAGE_LIMIT);
    const lazyLoadImages = ref(true);

    const gridRef = ref(null);
    const detailPost = ref(null);
    const galleryRequests=createLatestRequest();
    const poolRequests=createLatestRequest();
    const gridMetrics=reactive({width:0,height:400,scrollTop:0});
    const galleryLayout = computed(() => layoutGalleryPosts(posts.value, gridMetrics.width));
    const seenPosts = new Set();
    let activeQuery;
    let skippedPages = 0;
    let gridObserver=null,stopVisibleGalleryLoad=null,galleryAlive=true;
    function measureGrid() {
      const element=gridRef.value;
      if(!element?.clientWidth || !element.clientHeight)return;
      gridMetrics.width=Math.max(0,element.clientWidth-24);
      gridMetrics.height=Math.max(0,element.clientHeight-24);
      gridMetrics.scrollTop=element.scrollTop;
    }

    watch(() => props.initialSelections, (items) => {
      const incoming = Array.isArray(items) ? items : [];
      selected.clear();
      incoming.forEach(item => selected.add(String(item.id)));
      selectedPosts.value = incoming.slice();
    }, { immediate: true });

    // 监听外部传入的标签变化
    watch(() => props.initialTags, (newTags) => {
      if (newTags && newTags !== tags.value) {
        tags.value = newTags;
        doSearch();
      }
    });

    async function fetchPage(pageNum, replace) {
      const request=galleryRequests.begin();
      if (replace) {
        loadingMore.value=false;
        if(gridRef.value)gridRef.value.scrollTop=0;
        gridMetrics.scrollTop=0;
        loading.value = true;
      } else {
        loadingMore.value = true;
      }
      errorMsg.value = "";
      let skipEmptyPage = false;

      try {
        const res = await fetch("/danbooru_search/api/posts", {
          signal: request.signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...activeQuery,
            page: pageNum,
            limit: pageLimit.value,
          }),
        });

        const data = await res.json();
        if(!request.isCurrent())return;

        if (data.success) {
          const incoming = Array.isArray(data.posts) ? data.posts : [];
          if (replace) seenPosts.clear();
          const uniquePosts = uniqueGalleryPosts(incoming, seenPosts);
          posts.value = replace ? uniquePosts : posts.value.concat(uniquePosts);
          hasMore.value = typeof data.has_more === "boolean"
            ? data.has_more
            : incoming.length >= pageLimit.value;
          // A remote page may contain only hidden or previously seen results.
          // Try a few more pages without creating an endless request chain.
          if (uniquePosts.length) skippedPages = 0;
          skipEmptyPage = hasMore.value && !uniquePosts.length && skippedPages < 2;
          if (skipEmptyPage) skippedPages++;
        } else {
          errorMsg.value = data.error || "搜索失败";
          if (replace) posts.value = [];
          hasMore.value = false;
        }
      } catch (e) {
        if(!request.isCurrent()||e.name==='AbortError')return;
        errorMsg.value = "请求失败: " + e.message;
        if (replace) posts.value = [];
        hasMore.value = false;
      } finally {
        if(request.isCurrent()) {
          loading.value = false;
          loadingMore.value = false;
          if (skipEmptyPage) nextTick(() => { if (request.isCurrent()) loadMore(); });
        }
      }
    }

    function doSearch() {
      activeQuery = {
        tags: tags.value,
        rating_filter: ratingFilter.value,
        sort_order: sortOrder.value,
        min_score: Math.max(0, Number(minScore.value) || 0),
        min_favorites: Math.max(0, Number(minFavorites.value) || 0),
      };
      page.value = 1;
      skippedPages = 0;
      hasMore.value = true;
      fetchPage(1, true);
    }

    function loadMore() {
      if (loading.value || loadingMore.value || !hasMore.value) return;
      page.value++;
      fetchPage(page.value, false);
    }

    async function searchPools() {
      if (!poolQuery.value.trim() || poolLoading.value) return;
      const request=poolRequests.begin();
      poolLoading.value = true;
      errorMsg.value = "";
      try {
        const response = await fetch("/danbooru_search/api/pools", {
          signal: request.signal,
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: poolQuery.value, category: "series", limit: 20 }),
        });
        const data = await response.json();
        if(!request.isCurrent())return;
        if (!response.ok || !data.success) throw new Error(data.error || "Pool 搜索失败");
        poolResults.value = data.pools || [];
      } catch (error) {
        if(!request.isCurrent()||error.name==='AbortError')return;
        errorMsg.value = "Pool 搜索失败: " + error.message;
        poolResults.value = [];
      } finally { if(request.isCurrent())poolLoading.value = false; }
    }

    function usePool(pool) {
      tags.value = `pool:${pool.id}`;
      poolQuery.value = String(pool.name || "").replaceAll("_", " ");
      poolResults.value = [];
      doSearch();
    }

    function onScroll(e) {
      const el = e.target;
      if (!el.clientHeight) return;
      gridMetrics.scrollTop=el.scrollTop;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) {
        loadMore();
      }
    }

    function toggleSelect(post) {
      const id = String(post.id);
      if (selected.has(id)) {
        selected.delete(id);
        selectedPosts.value = selectedPosts.value.filter(p => String(p.id) !== id);
      } else {
        selected.add(id);
        selectedPosts.value.push({
          id: post.id,
          file_url: post.file_url,
          large_file_url: post.large_file_url,
          preview_file_url: post.preview_file_url,
          gallery_preview_url: post.gallery_preview_url,
          tags: flattenEffectiveTags(post),
          tag_groups: getEffectiveTags(post),
          rating: post.rating,
          width: post.image_width,
          height: post.image_height,
        });
      }
      syncSelection();
    }

    function removeSelection(id) {
      selected.delete(String(id));
      selectedPosts.value = selectedPosts.value.filter(p => String(p.id) !== String(id));
      syncSelection();
    }

    function clearSelection() {
      selected.clear();
      selectedPosts.value = [];
      syncSelection();
    }

    function syncSelection() {
      if (props.onSelectionChange) {
        props.onSelectionChange(selectedPosts.value);
      }
    }

    // 编辑面板改动后，如果该图已选中，更新其标签
    function onPostEdited(post) {
      const id = String(post.id);
      const sel = selectedPosts.value.find(p => String(p.id) === id);
      if (sel) {
        sel.tags = flattenEffectiveTags(post);
        sel.tag_groups = getEffectiveTags(post);
        syncSelection();
      }
    }

    function openDetail(post, e) {
      if (e) e.stopPropagation();
      detailPost.value = post;
    }

    function closeDetail() {
      detailPost.value = null;
    }

    function searchTagFromDetail(tag) {
      tags.value = tags.value ? (tags.value + " " + tag) : tag;
      closeDetail();
      doSearch();
    }

    onMounted(() => {
      measureGrid();
      if(typeof ResizeObserver==='function') {
        gridObserver=new ResizeObserver(measureGrid);
        if(gridRef.value)gridObserver.observe(gridRef.value);
      }
      stopVisibleGalleryLoad=loadGalleryWhenVisible(gridRef.value,async ()=>{
       try {
        const data = await readSharedDanbooruJson("/danbooru_search/settings");
        if(!galleryAlive)return;
        if (data.success && data.settings) {
          if (data.settings.rating_filter) {
            ratingFilter.value = data.settings.rating_filter;
          }
          lazyLoadImages.value = data.settings.lazy_load_images !== false;
          // 缩略图并发设置只负责资源请求策略，不能改变远端分页大小或总量。
          // 保持固定页大小；滚动到末端后继续异步请求下一页。
          pageLimit.value = PAGE_LIMIT;
        }
       } catch (_) {
        // 设置接口不可用时沿用 general，不阻断图库。
       }
       if (galleryAlive&&tags.value) doSearch();
      });
    });
    onBeforeUnmount(()=>{
      galleryAlive=false;
      galleryRequests.cancel();poolRequests.cancel();
      gridObserver?.disconnect();stopVisibleGalleryLoad?.();
    });

    return () => {
      const layout = galleryLayout.value;
      const visiblePosts = visibleGalleryPosts(layout, gridMetrics.scrollTop, gridMetrics.height);
      return h("div", { class: "dbg-panel" }, [
        h("div", { class: "dbg-search-bar" }, [
          h("input", {
            class: "dbg-input",
            type: "text",
            placeholder: "输入 Danbooru 标签搜索，例如：1girl solo",
            value: tags.value,
            onInput: e => { tags.value = e.target.value; },
            onKeydown: e => {
              if (e.key === "Enter") { e.preventDefault(); doSearch(); }
            },
          }),

          h("select", {
            class: "dbg-select",
            value: ratingFilter.value,
            onChange: e => { ratingFilter.value = e.target.value; },
          }, RATING_OPTIONS.map(o => h("option", { value: o.value }, o.label))),

          h("select", {
            class: "dbg-select",
            value: sortOrder.value,
            title: "Danbooru 官方 order 排序",
            onChange: e => { sortOrder.value = e.target.value; doSearch(); },
          }, GALLERY_SORT_OPTIONS.map(o => h("option", { value: o.value }, o.label))),

          h("button", { class: "dbg-btn primary", onClick: doSearch }, loading.value ? "搜索中…" : "🔍 搜索"),

          h("div", { class: "dbg-page-info" }, posts.value.length > 0 ? ("已加载 " + posts.value.length + " 张") : ""),
        ]),

        h("div", { class: "dbg-filter-bar" }, [
          h("label", {}, ["最低评分 ", h("input", {
            class: "dbg-number", type: "number", min: 0, value: minScore.value,
            onInput: e => { minScore.value = Math.max(0, Number(e.target.value) || 0); },
            onKeydown: e => { if (e.key === "Enter") doSearch(); },
          })]),
          h("label", {}, ["最低收藏 ", h("input", {
            class: "dbg-number", type: "number", min: 0, value: minFavorites.value,
            onInput: e => { minFavorites.value = Math.max(0, Number(e.target.value) || 0); },
            onKeydown: e => { if (e.key === "Enter") doSearch(); },
          })]),
          h("div", { class: "dbg-pool-search" }, [
            h("input", {
              class: "dbg-pool-input", value: poolQuery.value,
              placeholder: "系列 Pool 名称",
              onInput: e => { poolRequests.cancel();poolLoading.value=false;poolQuery.value = e.target.value; poolResults.value = []; },
              onKeydown: e => { if (e.key === "Enter") { e.preventDefault(); searchPools(); } },
            }),
            h("button", { class: "dbg-btn", disabled: poolLoading.value, onClick: searchPools }, poolLoading.value ? "查找中…" : "查系列"),
            poolResults.value.length ? h("div", { class: "dbg-pool-results" }, poolResults.value.map(pool => h("button", {
              title: `${pool.category || "pool"} · ${pool.post_count || 0} 张`,
              onClick: () => usePool(pool),
            }, [h("span", {}, String(pool.name || "").replaceAll("_", " ")), h("small", {}, pool.post_count || 0)]))) : null,
          ]),
          h("span", {}, "热门/收藏由服务端筛选；Pool 仅点击查找时请求。"),
        ]),

        h("div", {
          class: "dbg-grid",
          ref: gridRef,
          onScroll: onScroll,
        }, [
          errorMsg.value
            ? h("div", { class: "dbg-error" }, errorMsg.value)
            : loading.value && posts.value.length === 0
            ? h("div", { class: "dbg-loading" }, "🔄 加载中…")
            : posts.value.length === 0
            ? h("div", { class: "dbg-empty" }, hasMore.value ? "本页没有新增图片" : "输入标签搜索 Danbooru 图库")
            : h("div", { class: "dbg-window", style: { height: layout.height + "px" } },
              visiblePosts.map(({ post, top, left, height, index }) => {
                const id = String(post.id);
                const isSelected = selected.has(id);
                const edited = isPostEdited(post);
                const sources = galleryImageSources(post).map(proxiedImageUrl);

                return h("div", {
                  class: ["dbg-card", isSelected ? "selected" : ""],
                  "data-post-id":id,
                  key: post.id == null ? "index-" + index : "post-" + id,
                  style: { top: top + "px", left: left + "px", height: height + "px", width: layout.cardWidth + "px" },
                  onClick: () => toggleSelect(post),
                  onContextmenu: e => { e.preventDefault(); e.stopPropagation(); openDetail(post, e); },
                }, [
                  edited ? h("div", { class: "dbs-edited-badge" }, "已编辑") : null,

                  h("div", { class: "dbg-img-box" }, [
                    h("img", {
                      class: "dbg-img",
                      src: sources[0],
                      alt: "Danbooru #" + id,
                      decoding: "async",
                      loading: lazyLoadImages.value ? "lazy" : "eager",
                      onError: e => {
                        const image = e.currentTarget;
                        const previous = sources.indexOf(image.getAttribute("src"));
                        if (previous < 0) return;
                        image.src = sources[previous + 1] || "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='150' height='150'%3E%3Crect fill='%23333'/%3E%3Ctext x='75' y='80' text-anchor='middle' fill='%23666' font-size='12'%3E加载失败%3C/text%3E%3C/svg%3E";
                      },
                    }),
                    // 悬浮编辑按钮
                    h("button", {
                      class: "dbg-edit-btn",
                      title: "编辑标签",
                      onClick: e => openDetail(post, e),
                    }, "✎"),
                  ]),

                  h("div", { class: "dbg-info" }, [
                    h("span", { class: "dbg-size" }, (post.image_width || "?") + " × " + (post.image_height || "?")),
                    h("span", {
                      class: "dbg-rating",
                      style: { background: getRatingColor(post.rating) },
                    }, getRatingLabel(post.rating)),
                  ]),

                  h("div", { class: "dbg-stats" }, [
                    h("span", {}, "♥ " + (post.fav_count || 0)),
                    h("span", {}, "★ " + (post.score || 0)),
                  ]),

                  isSelected ? h("div", { class: "dbg-check" }) : null,
                ]);
              })),
          // 底部加载提示
          !loading.value && (posts.value.length > 0 || hasMore.value)
            ? h("div", { class: "dbg-load-more" },
                loadingMore.value ? "🔄 加载更多…" : (hasMore.value
                  ? h("button", { class: "dbs-btn small", onClick: loadMore }, "加载更多")
                  : "— 没有更多了 —"))
            : null,
        ]),

        // 详情 / 编辑面板
        detailPost.value
          ? h(PostEditDialog, {
              post: detailPost.value,
              onClose: closeDetail,
              onSearchTag: searchTagFromDetail,
              onEdited: onPostEdited,
              onAddTags: props.onAddTags,
            })
          : null,
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 子组件：已选预览条
// ════════════════════════════════════════════════════════════════════════════

// ComfyUI registers a graph-wide Delete shortcut. A tag strip's bubbling
// keydown arrives too late in Nodes 2.0, so only the most recently selected
// tag strip may claim the shortcut during the window capture phase.
let activeTagDeleteOwner = null;
let tagInspectorSequence = 0;

function shouldConsumeTagDelete(event, selectionCount, owner, region) {
  if (!region?.isConnected || owner !== region || !selectionCount) return false;
  if (event.key !== "Delete" && event.key !== "Backspace") return false;
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
  const target = event.target;
  if (target?.isContentEditable || target?.closest?.("input, textarea, select, [contenteditable]")) return false;
  return true;
}

function shouldProtectDanbooruEditing(event, root) {
  if (!root?.isConnected || (event.key !== "Delete" && event.key !== "Backspace")) return false;
  const target = event.target;
  if (!target || !root.contains(target)) return false;
  return !!(target.isContentEditable || target.closest?.("input, textarea, select, [contenteditable]"));
}

const TagEditor = {
  name: "TagEditor",
  props: {
    tags: Array, collapsed: Boolean, onChange: Function, onAdd: Function,
    onToggleCollapse: Function, onGacha: Function, onClearGacha: Function,
    onOpenSettings: Function, gachaName: String, gachaLoading: Boolean,
    gachaBackendReady: Boolean, gachaCompatibilityMessage: String,
    autoGacha: Boolean, onAutoGacha: Function, onClearAll: Function,
    reverseEnabled: Boolean, onReverseToggle: Function,
    onEnrichSelected: Function, enrichmentBusy: Boolean, enrichmentStatus: String,
    onRefreshApproved: Function, onSaveTranslation: Function,
  },
  setup(props) {
    const input = ref("");
    const inspectorOpen = ref(false);
    const inspectedKey = ref("");
    const inspectorToggle = ref(null);
    const inspectorClose = ref(null);
    const inspectorId = "dbte-inspector-" + ++tagInspectorSequence;
    const dragIndex = ref(-1);
    const dropIndex = ref(-1);
    const selectedKeys = ref(new Set());
    const selectionAnchor = ref(-1);
    const listElement = ref(null);
    const editorElement = ref(null);
    const marquee = ref(null);
    const activeMajor = ref("");
    const activeSub = ref("");
    function itemKey(item) { return String(item?.tag || "") + "\u0000" + String(item?.source || ""); }
    function setSelected(keys) { selectedKeys.value = new Set(keys); }
    function showInspector(item) {
      if (item) inspectedKey.value = itemKey(item);
      inspectorOpen.value = true;
      nextTick(() => inspectorClose.value?.focus({ preventScroll: true }));
    }
    function hideInspector() {
      inspectorOpen.value = false;
      nextTick(() => (inspectorToggle.value || listElement.value)?.focus({ preventScroll: true }));
    }
    watch(() => props.tags?.length || 0, count => {
      if (!count) {
        inspectorOpen.value = false;
        inspectedKey.value = "";
      }
    });
    function selectChip(index, event) {
      const items = props.tags || [];
      const key = itemKey(items[index]);
      inspectedKey.value = key;
      const next = new Set(selectedKeys.value);
      if (event.shiftKey && selectionAnchor.value >= 0) {
        if (!event.ctrlKey && !event.metaKey) next.clear();
        const [start, end] = [selectionAnchor.value, index].sort((a, b) => a - b);
        for (let i = start; i <= end; i++) next.add(itemKey(items[i]));
      } else if (event.ctrlKey || event.metaKey) {
        next.has(key) ? next.delete(key) : next.add(key);
        selectionAnchor.value = index;
      } else if (!next.has(key)) {
        next.clear(); next.add(key); selectionAnchor.value = index;
      }
      setSelected(next);
      activeTagDeleteOwner = next.size ? listElement.value : null;
    }
    function startMarquee(event) {
      if (event.button !== 0 || event.target.closest?.(".dbte-chip")) return;
      const el = listElement.value;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!event.ctrlKey && !event.metaKey) {
        setSelected([]);
        if (activeTagDeleteOwner === listElement.value) activeTagDeleteOwner = null;
      }
      marquee.value = { startX: event.clientX - rect.left, startY: event.clientY - rect.top, x: event.clientX - rect.left, y: event.clientY - rect.top, w: 0, h: 0, additive: event.ctrlKey || event.metaKey, base: new Set(selectedKeys.value) };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    }
    function moveMarquee(event) {
      if (!marquee.value || !listElement.value) return;
      const rect = listElement.value.getBoundingClientRect();
      const currentX = event.clientX - rect.left;
      const currentY = event.clientY - rect.top;
      const box = {
        ...marquee.value,
        x: Math.min(marquee.value.startX, currentX),
        y: Math.min(marquee.value.startY, currentY),
        w: Math.abs(currentX - marquee.value.startX),
        h: Math.abs(currentY - marquee.value.startY),
      };
      marquee.value = box;
      const next = box.additive ? new Set(box.base) : new Set();
      listElement.value.querySelectorAll(".dbte-chip[data-tag-key]").forEach(chip => {
        const chipRect = chip.getBoundingClientRect();
        const relative = { left: chipRect.left - rect.left, right: chipRect.right - rect.left, top: chipRect.top - rect.top, bottom: chipRect.bottom - rect.top };
        if (relative.right >= box.x && relative.left <= box.x + box.w && relative.bottom >= box.y && relative.top <= box.y + box.h) next.add(chip.dataset.tagKey);
      });
      setSelected(next);
      activeTagDeleteOwner = next.size ? listElement.value : null;
    }
    function finishMarquee(event) {
      if (!marquee.value) return;
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      marquee.value = null;
    }
    function emit(items) { props.onChange && props.onChange(items); }
    function addManual() {
      const values = splitPromptTags(input.value);
      if (values.length && props.onAdd) props.onAdd(values.map(tag => ({ tag, source: "manual", kind: "manual" })));
      input.value = "";
    }
    function updateAt(index, patch) {
      emit((props.tags || []).map((item, i) => i === index ? { ...item, ...patch } : item));
    }
    function removeAt(index) { emit((props.tags || []).filter((_, i) => i !== index)); }
    function deleteSelectedTags(event) {
      if (!shouldConsumeTagDelete(event, selectedKeys.value.size, activeTagDeleteOwner, listElement.value)) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation(); // ComfyUI must not delete the node itself.
      emit((props.tags || []).filter(item => !selectedKeys.value.has(itemKey(item))));
      setSelected([]);
      activeTagDeleteOwner = null;
      inspectorOpen.value = false;
      inspectedKey.value = "";
    }
    function releaseDeleteOwner(event) {
      if (activeTagDeleteOwner === listElement.value && !editorElement.value?.contains(event.target)) activeTagDeleteOwner = null;
    }
    onMounted(() => {
      window.addEventListener("keydown", deleteSelectedTags, true);
      window.addEventListener("pointerdown", releaseDeleteOwner, true);
      window.addEventListener("focusin", releaseDeleteOwner, true);
    });
    onBeforeUnmount(() => {
      window.removeEventListener("keydown", deleteSelectedTags, true);
      window.removeEventListener("pointerdown", releaseDeleteOwner, true);
      window.removeEventListener("focusin", releaseDeleteOwner, true);
      if (activeTagDeleteOwner === listElement.value) activeTagDeleteOwner = null;
    });
    function reorder(from, target) {
      if (from < 0 || target < 0 || from === target || from >= (props.tags || []).length || target >= (props.tags || []).length) return;
      const items = (props.tags || []).slice();
      const draggedKey = itemKey(items[from]);
      if (!selectedKeys.value.has(draggedKey)) setSelected([draggedKey]);
      const movingKeys = new Set(selectedKeys.value.has(draggedKey) ? selectedKeys.value : [draggedKey]);
      const targetKey = itemKey(items[target]);
      if (movingKeys.has(targetKey)) return;
      const moving = items.filter(item => movingKeys.has(itemKey(item)));
      const remaining = items.filter(item => !movingKeys.has(itemKey(item)));
      const insertAt = Math.max(0, remaining.findIndex(item => itemKey(item) === targetKey));
      remaining.splice(insertAt, 0, ...moving);
      emit(remaining);
    }
    function finishDrag() {
      dragIndex.value = -1;
      dropIndex.value = -1;
    }
    return () => {
      const taxonomyGroups = buildTagTaxonomy(props.tags || []);
      // The output strip always shows the complete ordered tag list. Category
      // management lives in the dedicated manager under the gacha constraints.
      const grouped = false;
      const currentMajor = taxonomyGroups.some(group => group.key === activeMajor.value) ? activeMajor.value : (taxonomyGroups[0]?.key || "");
      const majorGroup = taxonomyGroups.find(group => group.key === currentMajor);
      const currentSub = majorGroup?.subKeys.includes(activeSub.value) ? activeSub.value : (majorGroup?.subKeys[0] || "");
      const visibleEntries = grouped
        ? (majorGroup?.entries || []).filter(entry => !currentSub || entry.sub === currentSub)
        : (props.tags || []).map((item, index) => ({ item, index }));
      const items = props.tags || [];
      const inspectedIndex = items.findIndex(item => itemKey(item) === inspectedKey.value);
      const selectedIndex = items.findIndex(item => selectedKeys.value.has(itemKey(item)));
      const inspectorIndex = inspectedIndex >= 0 ? inspectedIndex : Math.max(0, selectedIndex);
      const inspectorItem = inspectorOpen.value ? items[inspectorIndex] : null;
      const inspectorCn = inspectorItem ? resolveTranslation(inspectorItem.tag, inspectorItem.translation) : "";
      const inspectorWeight = inspectorItem ? Number(inspectorItem.weight == null ? 1 : inspectorItem.weight) : 1;
      const inspectorWeightText = Number.isInteger(inspectorWeight) ? inspectorWeight.toFixed(1) : String(Math.round(inspectorWeight * 100) / 100);
      return h("div", { class: ["dbte", props.collapsed ? "expanded" : ""], ref: editorElement }, [
      h("div", { class: "dbte-head" }, [
        h("strong", {}, "🏷️ 输出标签 " + (props.tags || []).filter(item => item.enabled !== false).length + " / " + (props.tags || []).length),
        h("span", { class: "dbte-spacer" }),
        h("button", { class: ["dbs-btn", props.collapsed ? "primary" : ""], onClick: props.onToggleCollapse }, props.collapsed ? "展开画廊" : "折叠画廊"),
        h("button", {
          class: "dbs-btn gacha", disabled: props.gachaLoading || props.autoGacha || !props.gachaBackendReady, onClick: props.onGacha,
          title: !props.gachaBackendReady ? props.gachaCompatibilityMessage : props.autoGacha ? "自动换卡由工作流执行时生成；关闭自动换卡后可手动抽取并编辑" : "手动抽取一组可编辑标签",
        }, props.gachaLoading ? "匹配中…" : props.autoGacha ? "自动换卡已开启" : "🎴 抽取搭配"),
        h("label", { class: "dbte-auto", title: "开启后 ComfyUI 每次执行都会根据前置 character_tags 更换组合" }, [
          h("input", { type: "checkbox", checked: !!props.autoGacha, disabled: !props.gachaBackendReady && !props.autoGacha,
            onChange: e => props.onAutoGacha && props.onAutoGacha(e.target.checked) }),
          "每次执行换卡",
        ]),
        h("label", { class: "dbte-auto", title: "开启后每次执行使用已连接模型识别参考图并把中文描述映射为英文标签；可能调用外部 API" }, [
          h("input", { type: "checkbox", checked: !!props.reverseEnabled,
            onChange: e => props.onReverseToggle?.(e.target.checked) }),
          "启用反推",
        ]),
        props.gachaName ? h("span", { class: "dbs-gacha-name" }, props.gachaName) : null,
        props.gachaName ? h("button", { class: "dbs-btn small", onClick: props.onClearGacha }, "清除抽卡") : null,
        selectedKeys.value.size ? h("span", { class: "dbte-selection-count" }, "已框选 " + selectedKeys.value.size) : null,
        selectedKeys.value.size ? h("button", { class: "dbs-btn small primary", disabled: props.enrichmentBusy,
          title: "用已连接的 local_model、生成型 CLIP（Qwen3-VL等）或 api_config 为框选标签补充中文注释；不覆盖已有人工注释或安全分类",
          onClick: () => props.onEnrichSelected?.((props.tags || []).filter(item => selectedKeys.value.has(itemKey(item)) && item.enabled !== false)) },
          props.enrichmentBusy ? "中文注释提交中…" : "一键添加中文注释") : null,
        (props.tags || []).length ? h("button", { class: "dbs-btn small",
          title: "从本地词库回读已采用的中文注释和用途；不会覆盖手动设置",
          onClick: props.onRefreshApproved }, "回读词库注释") : null,
        props.enrichmentStatus ? h("span", { class: "dbte-selection-count", title: props.enrichmentStatus }, props.enrichmentStatus) : null,
        selectedKeys.value.size ? h("button", { class: "dbs-btn small", onClick: () => navigator.clipboard?.writeText((props.tags || []).filter(item => selectedKeys.value.has(itemKey(item)) && item.enabled !== false).map(item => displayDanbooruTag(item.tag)).join(", ")).catch(() => {}) }, "复制框选") : null,
        (props.tags || []).length ? h("button", { class: "dbs-btn small", onClick: () => navigator.clipboard?.writeText((props.tags || []).filter(item => item.enabled !== false).map(item => {
          const tag = displayDanbooruTag(item.tag);
          const weight = Number(item.weight == null ? 1 : item.weight);
          return Math.abs(weight - 1) < 0.0001 ? tag : "(" + tag + ":" + (Math.round(weight * 100) / 100) + ")";
        }).join(", ")).catch(() => {}) }, "复制全部") : null,
        items.length ? h("button", { class: "dbs-btn small danger", onClick: props.onClearAll }, "清空") : null,
        items.length ? h("button", {
          type: "button", class: ["dbs-btn small dbte-inspector-toggle", inspectorItem ? "primary" : ""],
          ref: inspectorToggle, "aria-expanded": !!inspectorItem,
          "aria-controls": inspectorItem ? inspectorId : undefined,
          title: inspectorItem ? "向右收起标签详情" : "展开标签详情，也可右键标签直接打开",
          onClick: () => inspectorItem ? hideInspector() : showInspector(),
        }, ["标签详情 ", h("span", { "aria-hidden": "true" }, inspectorItem ? "›" : "‹")]) : null,
        h("button", { class: "dbs-btn", title: "Danbooru / 模型连接设置", onClick: props.onOpenSettings }, "⚙"),
      ]),
      h("div", { class: ["dbte-body", inspectorItem ? "has-inspector" : ""] }, [
      h("div", { class: "dbte-tags-pane" }, [
      h("div", { class: "dbte-add" }, [
        h("span", { class: "dbte-tip" }, "角色默认固定；可在随机搭配页启用外貌变化"),
        h("input", { class: "dbs-input-line", placeholder: "手动添加标签，逗号分隔", value: input.value,
          onInput: e => { input.value = e.target.value; }, onKeydown: e => { if (e.key === "Enter") addManual(); } }),
        h("button", { class: "dbs-btn", onClick: addManual }, "+ 添加"),
      ]),
      grouped ? h("div", { class: "dbte-taxonomy" }, [
        h("div", { class: "dbte-major-tabs" }, taxonomyGroups.map(group => h("button", {
          class: currentMajor === group.key ? "active" : "",
          onClick: () => { activeMajor.value = group.key; activeSub.value = group.subKeys[0] || ""; },
        }, [group.label, h("span", {}, String(group.entries.length))]))),
        majorGroup?.subKeys.length > 1 ? h("div", { class: "dbte-sub-tabs" }, majorGroup.subKeys.map(key => h("button", {
          class: currentSub === key ? "active" : "",
          onClick: () => { activeSub.value = key; },
        }, [TAG_SUBGROUP_LABELS[key] || key, h("span", {}, String(majorGroup.entries.filter(entry => entry.sub === key).length))]))) : null,
      ]) : null,
      h("div", {
        class: "dbte-list",
        ref: listElement,
        tabindex: 0,
        title: "选中标签后按 Delete 删除；这里可独立滚动",
        onKeydown: deleteSelectedTags,
        onPointerdown: startMarquee,
        onPointermove: moveMarquee,
        onPointerup: finishMarquee,
        onPointercancel: finishMarquee,
      }, visibleEntries.length ? visibleEntries.map(({ item, index }) => {
        const cn = resolveTranslation(item.tag, item.translation);
        const key = itemKey(item);
        const weight = Number(item.weight == null ? 1 : item.weight);
        const weightText = Number.isInteger(weight) ? weight.toFixed(1) : String(Math.round(weight * 100) / 100);
        return h("div", {
          class: ["dbte-chip", "kind-" + (item.kind || item.category || "general"), item.enabled === false ? "disabled" : "", selectedKeys.value.has(key) ? "group-selected" : "", dragIndex.value === index ? "dragging" : "", dropIndex.value === index ? "drop-target" : ""],
          key: (item.tag || "tag") + "-" + index,
          "data-tag-key": key,
          draggable: true,
          title: "右键打开标签详情。空白处拖框多选，Ctrl/Shift 追加，拖动可整组移动。",
          onPointerdown: e => { listElement.value?.focus?.({ preventScroll: true }); selectChip(index, e); },
          onContextmenu: e => { e.preventDefault(); e.stopPropagation(); showInspector(item); },
          onDblclick: () => updateAt(index, { enabled: item.enabled === false }),
          onDragstart: e => {
            e.stopPropagation();
            dragIndex.value = index;
            dropIndex.value = index;
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(index));
            }
          },
          onDragover: e => { e.preventDefault(); e.stopPropagation(); dropIndex.value = index; if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; },
          onDrop: e => { e.preventDefault(); e.stopPropagation(); reorder(dragIndex.value, index); finishDrag(); },
          onDragend: finishDrag,
        }, [
          h("span", { class: "dbte-drag-handle", title: "拖拽排序" }, "⠿"),
          h("span", { class: "dbte-text" }, [
            danbooruUiSettings.tagDisplayLanguage !== "zh" || !cn ? h("span", { class: "dbte-name" }, displayDanbooruTag(item.tag)) : h("span", { class: "dbte-name" }, cn),
            danbooruUiSettings.tagDisplayLanguage === "bilingual" ? h("span", { class: "dbte-cn" }, cn || "未翻译") : null,
          ]),
          Math.abs(weight - 1) > 0.0001 ? h("span", { class: "dbte-weight-badge" }, weightText) : null,
          item.pinned ? h("span", { class: "dbte-trait-badge", title: "抽卡时锁定此特征" }, "🔒") : null,
        ]);
      }).concat(marquee.value ? [h("div", { class: "dbte-marquee", style: { left: marquee.value.x + "px", top: marquee.value.y + "px", width: marquee.value.w + "px", height: marquee.value.h + "px" } })] : []) : [h("div", { class: "dbte-empty" }, (props.tags || []).length ? "当前分类暂无标签" : "从语义搜索、图片详情高亮或角色抽卡加入标签")]),
      ]),
      inspectorItem ? h("section", { class: "dbte-inspector", id: inspectorId, "aria-label": "标签详情" }, [
        h("div", { class: "dbte-pop-head" }, [
          h("strong", { title: inspectorItem.tag }, displayDanbooruTag(inspectorItem.tag)),
          h("span", { class: "dbte-source" }, "来源: " + (inspectorItem.source || "manual")),
          h("button", { class: "dbte-toggle dbte-trait-lock", "aria-pressed": !!inspectorItem.pinned,
            title: "抽卡时保留此标签，角色变化也不替换同槽特征",
            onClick: () => updateAt(inspectorIndex, { pinned: !inspectorItem.pinned }) }, inspectorItem.pinned ? "解除锁定" : "锁定特征"),
          h("button", {
            type: "button", class: "dbte-toggle dbte-inspector-close", ref: inspectorClose,
            "aria-label": "收起标签详情", title: "向右收起",
            onClick: hideInspector,
          }, "›"),
        ]),
        h("div", { class: "dbte-pop-row" }, [
          h("label", {}, ["用途 ", h("select", { class: "dbte-kind-select", value: inspectorItem.kind || "general", onChange: e => updateAt(inspectorIndex, { kind: e.target.value, kind_manual: true }) },
            ["general", "identity", "appearance", "body", "face", "outfit", "action", "expression", "scene", "environment", "composition", "lighting", "quality", "manual", "semantic", "detail"].map(kind => h("option", { value: kind }, TAG_KIND_LABELS[kind] || kind))
          )]),
          h("label", {}, ["Danbooru 类型 ", h("select", { class: "dbte-kind-select", value: inspectorItem.category || "general", onChange: e => updateAt(inspectorIndex, { category: e.target.value }) },
            ["general", "character", "copyright", "artist", "meta"].map(kind => h("option", { value: kind }, kind))
          )]),
          h("label", {}, ["权重 ", h("input", { class: "dbte-weight", type: "number", step: 0.1, value: inspectorWeightText,
            title: "支持任意有限数值；常用范围通常为 0–2",
            style: { width: Math.max(3.5, inspectorWeightText.length + 1) + "ch" }, onChange: e => {
              const value = Number(e.target.value);
              updateAt(inspectorIndex, { weight: Number.isFinite(value) ? value : 1 });
            } })]),
        ]),
        h("label", { class: "dbte-translation" }, ["译名 ", h("input", { value: inspectorCn, placeholder: "可选中文说明", onChange: e => updateAt(inspectorIndex, { translation: e.target.value.trim(), translation_manual: true }) }),
          h("button", { class: "dbte-toggle", title: "把修改后的中文译名写入本地词库，后续工作流可复用", onClick: event => {
            event.preventDefault();
            event.stopPropagation();
            props.onSaveTranslation?.({ tag: inspectorItem.tag, translation: event.currentTarget.previousElementSibling?.value || "" });
          } }, "保存到词库")]),
        h("div", { class: "dbte-annotation-meta" }, annotationDescription(inspectorItem)),
        h("div", { class: "dbte-pop-row actions" }, [
          h("button", { class: "dbte-toggle", onClick: () => updateAt(inspectorIndex, { enabled: inspectorItem.enabled === false }) }, inspectorItem.enabled === false ? "恢复输出" : "屏蔽输出"),
          h("button", { class: "dbte-toggle", onClick: () => navigator.clipboard?.writeText(displayDanbooruTag(inspectorItem.tag)).catch(() => {}) }, "复制"),
          h("button", { class: "dbte-toggle", onClick: () => updateAt(inspectorIndex, { weight: 1 }) }, "重置权重"),
          h("span", { class: "dbte-drag-note" }, "⠿ 直接拖动上方标签排序"),
          h("button", { class: "dbte-remove", onClick: () => { removeAt(inspectorIndex); hideInspector(); } }, "删除"),
        ]),
      ]) : null,
      ]),
    ]);
    };
  },
};

const TagCategoryManager = {
  name: "TagCategoryManager",
  props: { tags: Array, onChange: Function },
  setup(props) {
    const activeMajor = ref("all");
    const selected = reactive(new Set());
    const targetKind = ref("general");
    const managerElement = ref(null);
    const listElement = ref(null);
    const keyOf = (item, index) => String(item?.tag || "") + "\u0000" + String(item?.source || "") + "\u0000" + index;
    const entries = computed(() => (props.tags || []).map((item, index) => ({ item, index, key: keyOf(item, index), ...inferTagTaxonomy(item) })));
    const groups = computed(() => [
      { key: "all", label: "全部", count: entries.value.length },
      ...TAG_MAJOR_GROUPS.map(group => ({ ...group, count: entries.value.filter(entry => entry.major === group.key).length }))
    ]);
    const visible = computed(() => activeMajor.value === "all" ? entries.value : entries.value.filter(entry => entry.major === activeMajor.value));

    function toggle(entry) {
      if (selected.has(entry.key)) selected.delete(entry.key); else selected.add(entry.key);
      activeTagDeleteOwner = selected.size ? listElement.value : null;
    }
    function selectVisible() {
      visible.value.forEach(entry => selected.add(entry.key));
      activeTagDeleteOwner = selected.size ? listElement.value : null;
    }
    function applyCategory() {
      if (!selected.size) return;
      const next = (props.tags || []).map((item, index) => selected.has(keyOf(item, index)) ? { ...item, kind: targetKind.value, kind_manual: true } : item);
      props.onChange && props.onChange(next);
      selected.clear();
      if (activeTagDeleteOwner === listElement.value) activeTagDeleteOwner = null;
    }
    function deleteSelected(event) {
      if (!shouldConsumeTagDelete(event, selected.size, activeTagDeleteOwner, listElement.value)) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation();
      props.onChange?.((props.tags || []).filter((item, index) => !selected.has(keyOf(item, index))));
      selected.clear();
      activeTagDeleteOwner = null;
    }
    function releaseDeleteOwner(event) {
      if (activeTagDeleteOwner === listElement.value && !managerElement.value?.contains(event.target)) activeTagDeleteOwner = null;
    }
    onMounted(() => {
      window.addEventListener("keydown", deleteSelected, true);
      window.addEventListener("pointerdown", releaseDeleteOwner, true);
      window.addEventListener("focusin", releaseDeleteOwner, true);
    });
    onBeforeUnmount(() => {
      window.removeEventListener("keydown", deleteSelected, true);
      window.removeEventListener("pointerdown", releaseDeleteOwner, true);
      window.removeEventListener("focusin", releaseDeleteOwner, true);
      if (activeTagDeleteOwner === listElement.value) activeTagDeleteOwner = null;
    });

    return () => h("div", { class: "dbcm", ref: managerElement }, [
      h("div", { class: "dbcm-head" }, [
        h("strong", {}, "标签分类管理器"),
        h("span", {}, "顶部始终显示完整标签；在这里单独整理用途分类")
      ]),
      h("div", { class: "dbcm-tabs" }, groups.value.map(group => h("button", {
        class: activeMajor.value === group.key ? "active" : "", onClick: () => { activeMajor.value = group.key; }
      }, [group.label, h("small", {}, String(group.count))]))),
      h("div", { class: "dbcm-tools" }, [
        h("button", { class: "dbs-btn small", onClick: selectVisible }, "选择当前分类"),
        h("button", { class: "dbs-btn small", disabled: !selected.size, onClick: () => {
          selected.clear();
          if (activeTagDeleteOwner === listElement.value) activeTagDeleteOwner = null;
        } }, "取消选择"),
        h("span", {}, "已选 " + selected.size),
        h("select", { class: "dbs-select", value: targetKind.value, onChange: event => { targetKind.value = event.target.value; } },
          ["identity", "appearance", "body", "face", "outfit", "action", "expression", "scene", "environment", "composition", "lighting", "quality", "general"].map(kind => h("option", { value: kind }, TAG_KIND_LABELS[kind] || kind))),
        h("button", { class: "dbs-btn primary", disabled: !selected.size, onClick: applyCategory }, "应用分类")
      ]),
      h("div", { class: "dbcm-tags", ref: listElement, tabindex: 0, onKeydown: deleteSelected,
        title: "选择标签后按 Delete 删除；用途分类保存到工作流" }, visible.value.length ? visible.value.map(entry => {
        const cn = resolveTranslation(entry.item.tag, entry.item.translation);
        const text = danbooruUiSettings.tagDisplayLanguage === "zh" && cn
          ? cn
          : displayDanbooruTag(entry.item.tag) + (danbooruUiSettings.tagDisplayLanguage === "bilingual" && cn ? " · " + cn : "");
        return h("button", {
          class: ["dbcm-tag", selected.has(entry.key) ? "selected" : "", "major-" + entry.major],
          title: (TAG_KIND_LABELS[entry.item.kind] || entry.item.kind || "通用") + " / " + (TAG_SUBGROUP_LABELS[entry.sub] || entry.sub) +
            " / 评级: " + (entry.item.rating && entry.item.rating !== "unknown" ? entry.item.rating : "未知"),
          onClick: event => { toggle(entry); event.currentTarget.parentElement?.focus?.({ preventScroll: true }); }
        }, text);
      }) : [h("span", { class: "dbcm-empty" }, "当前分类没有标签")])
    ]);
  }
};

const SelectionBar = {
  name: "SelectionBar",
  props: {
    selections: Array,
    onRemove: Function,
    onClear: Function,
  },
  setup(props) {
    return () => {
      const selections = props.selections || [];

      if (selections.length === 0) {
        return h("div", { class: "dbsb-empty" }, "点击中间图片加入输出列表");
      }

      return h("div", { class: "dbsb-wrap vertical" }, [
        h("div", { class: "dbsb-title" }, "已选图像 (" + selections.length + ")"),
        h("div", { class: "dbsb-list" }, selections.map(sel => {
          return h("div", { class: "dbsb-item", key: sel.id }, [
            h("img", {
              class: "dbsb-thumb",
              src: proxiedImageUrl(galleryImageSources(sel)[0]),
            }),
            h("span", { class: "dbsb-name" }, "#" + sel.id),
            h("button", {
              class: "dbsb-remove",
              onClick: () => props.onRemove && props.onRemove(sel.id),
              title: "移除",
            }, "×"),
          ]);
        })),

        h("div", { class: "dbsb-info" }, [
          h("button", {
            class: "dbsb-btn",
            onClick: () => props.onClear && props.onClear(),
          }, "清除"),
        ]),
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 子组件：设置弹窗
// ════════════════════════════════════════════════════════════════════════════

const LIBRARY_BACKGROUND_ACTIVE = new Set(["queued", "running", "pausing", "retrying"]);
const libraryBatchSize = value => Math.min(50, Math.max(1, Math.round(Number(value) || 20)));
function stopLibraryBackgroundPolling(node) {
  clearTimeout(node._dbsLibraryBackgroundTimer);
  node._dbsLibraryBackgroundTimer = null;
  node._dbsLibraryBackgroundController?.abort();
  node._dbsLibraryBackgroundController = null;
  node._dbsLibraryBackgroundGeneration = (node._dbsLibraryBackgroundGeneration || 0) + 1;
}
function recordLibraryProgress(node, job, options = {}) {
  node._dbsLibraryProgressObservation = observeAnnotationProgress(node._dbsLibraryProgressObservation, job, Date.now(), options);
  node._dbsReceiveLibraryProgress?.(node._dbsLibraryProgressObservation);
  node._dbsReceiveLibraryBadge?.(job);
}
function setLibraryBackground(node, job, options = {}) {
  node._dbsLibraryBackground = job;
  recordLibraryProgress(node, job, options);
  node._dbsReceiveLibraryBackground?.(job);
  clearTimeout(node._dbsLibraryBackgroundTimer);
  node._dbsLibraryBackgroundTimer = null;
  if (job && (job.running || LIBRARY_BACKGROUND_ACTIVE.has(job.status))) {
    node._dbsLibraryBackgroundTimer = setTimeout(() => void refreshLibraryBackground(node), 2500);
  }
}
async function refreshLibraryBackground(node) {
  if (node._dbsLibraryBackgroundController) return;
  const generation = node._dbsLibraryBackgroundGeneration || 0;
  const controller = new AbortController();
  node._dbsLibraryBackgroundController = controller;
  clearTimeout(node._dbsLibraryBackgroundTimer);
  node._dbsLibraryBackgroundTimer = null;
  try {
    const nodeId = node._dbsLibraryBackground?.node_id || String(node.id);
    const response = await fetch(`/danbooru_search/library?background_only=1&node_id=${encodeURIComponent(nodeId)}`, {signal:controller.signal});
    const data = await readJsonResponse(response, "后台注释状态接口");
    if (!response.ok || !data.success) throw new Error(data.error || "读取后台注释状态失败");
    if (!Object.hasOwn(data, "background")) throw new Error("后台接口尚未加载，请重启 ComfyUI 后重试");
    const job = data.background;
    if (controller.signal.aborted || generation !== (node._dbsLibraryBackgroundGeneration || 0)) return;
    // A model-loading dependency may still be queued. Do not replace that
    // explicit startup intent with an older finished server job.
    if (node._dbsLibraryBackgroundExpected && job?.job_id !== node._dbsLibraryBackgroundExpected && job?.request_id !== node._dbsLibraryBackgroundExpected) {
      recordLibraryProgress(node, node._dbsLibraryBackground, {confirmed:true});
      node._dbsLibraryBackgroundTimer = setTimeout(() => void refreshLibraryBackground(node), 2500);
      return;
    }
    node._dbsLibraryBackgroundExpected = null;
    const previous = node._dbsLibraryBackground;
    setLibraryBackground(node, job || null, {confirmed:true});
    if (!node._dbsReceiveLibraryBackground && job && (!previous || previous.applied !== job.applied || previous.status !== job.status)) {
      readSharedDanbooruJson("/danbooru_search/library", {fresh:true}).then(applyLibraryInfo).catch(() => {});
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    recordLibraryProgress(node, node._dbsLibraryBackground, {error:true});
    node._dbsReceiveLibraryBackground?.(node._dbsLibraryBackground, `后台状态暂时不可用：${error.message}；任务可能仍在运行，可刷新重试。`);
    if (node._dbsLibraryBackground && (node._dbsLibraryBackground.running || LIBRARY_BACKGROUND_ACTIVE.has(node._dbsLibraryBackground.status))) {
      node._dbsLibraryBackgroundTimer = setTimeout(() => void refreshLibraryBackground(node), 5000);
    }
  } finally {
    if (node._dbsLibraryBackgroundController === controller) node._dbsLibraryBackgroundController = null;
  }
}

const TagLibraryPanel = {
  name: "TagLibraryPanel",
  props: {
    node: { type: Object, required: true },
  },
  setup(props) {
    const info = ref(null), error = ref(""), busy = ref(false);
    const pages = ref(10), batch = ref(20);
    const modelResult = ref(props.node._dbsLibraryAnnotationResult || null);
    const backgroundJob = ref(props.node._dbsLibraryBackground || null);
    const progressObservation = ref(props.node._dbsLibraryProgressObservation || null), progressNow = ref(Date.now());
    const progressClock = createAnnotationProgressClock(now => {progressNow.value = now;});
    const receiveProgress = observation => {progressObservation.value = observation;};
    const backgroundError = ref("");
    const annotationQuery = ref(""), annotationResults = ref([]), annotationSearching = ref(false);
    const searchedQuery = ref(""), editingName = ref("");
    const annotationEdits = reactive(Object.create(null)), notice = ref("");
    let timer = null, alive = true, refreshGeneration = 0, searchGeneration = 0;
    function selectionWidget() {
      return (props.node.widgets || []).find(item => item.name === "selection_data");
    }
    function readSelectionPayload() {
      try { return JSON.parse(selectionWidget()?.value || "{}"); }
      catch (_) { return {}; }
    }
    function saveBatch() {
      const widget = selectionWidget();
      if (!widget) throw new Error("找不到 selection_data，刷新页面或重新创建节点后再试。");
      const payload = readSelectionPayload();
      payload.library_enrichment_batch = libraryBatchSize(batch.value);
      payload.library_background_auto_approve = true;
      widget.value = JSON.stringify(payload);
      if (typeof widget.callback === "function") widget.callback(widget.value, widget, props.node);
      props.node.graph?.change?.();
      props.node.graph?.setDirtyCanvas?.(true, true);
    }
    async function refresh(includeBackground = true) {
      if (!alive) return;
      const generation = ++refreshGeneration;
      clearTimeout(timer);
      try {
        const data = await readSharedDanbooruJson("/danbooru_search/library?include_annotations=0", { fresh: true });
        if (!data.success) throw new Error(data.error || "读取词库状态失败");
        if (!alive || generation !== refreshGeneration) return;
        info.value = data;
        applyLibraryInfo(data);
        if (data.job?.running) timer = setTimeout(() => refresh(), 2500);
        if (includeBackground) void refreshLibraryBackground(props.node);
      } catch (e) { if (alive && generation === refreshGeneration) error.value = e.message; }
    }
    function receiveLibraryAnnotation(result) {
      modelResult.value = result;
      refresh();
    }
    function receiveLibraryBackground(job, message) {
      if (!alive) return;
      const previous = backgroundJob.value;
      backgroundJob.value = job;
      backgroundError.value = message || "";
      if (job && (job.running || LIBRARY_BACKGROUND_ACTIVE.has(job.status))) {
        if (job.batch) batch.value = libraryBatchSize(job.batch);
      }
      if (job && (previous?.applied !== job.applied || previous?.status !== job.status)) void refresh(false);
    }
    async function run(action, extra = {}) {
      busy.value = true; error.value = ""; notice.value = "";
      try {
        const res = await fetch("/danbooru_search/library", { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, pages: pages.value, batch: batch.value, ...extra }) });
        const data = await readJsonResponse(res, "词库任务接口");
        if (!res.ok || !data.success) throw new Error(data.error || "任务失败");
        readSharedDanbooruJson.invalidate("/danbooru_search/library");
        if (action === "edit_annotation") {
          const affected = [extra.name,extra.source_name,extra.tag].filter(Boolean).map(name => String(name).trim().toLowerCase().replace(/\s+/g,"_"));
          invalidateAnnotations(affected);
          delete annotationEdits[extra.source_name];
          editingName.value = "";
          notice.value = "修订已保存并立即生效；目标不存在时保存为本地自定义标签。";
        }
        await refresh();
        if (action === "edit_annotation" && searchedQuery.value) await searchAnnotations();
      } catch (e) { error.value = e.message; }
      finally { busy.value = false; }
    }
    function invalidateAnnotations(names = []) {
      for (const key of new Set([...Object.keys(translationCache), ...Object.keys(approvedMetadataCache), ...names])) {
        delete translationCache[key]; delete approvedMetadataCache[key];
        translationVersions.set(key, (translationVersions.get(key) || 0) + 1);
        _pendingTranslate.delete(key);
      }
      const selected = (readSelectionPayload().selected_tags || []).map(item => item.tag).filter(Boolean);
      requestTranslations([...new Set([...selected, ...names])], true);
    }
    async function applyPendingOnce() {
      if (props.node._dbsAutomaticAnnotationsApplied || props.node._dbsAutomaticAnnotationsAttempted) return;
      if (info.value?.capabilities?.automatic_annotations !== true) {
        if (alive) notice.value = "自动注释接口尚未加载，请重启 ComfyUI 并强刷页面；当前不会提交迁移请求。";
        return;
      }
      props.node._dbsAutomaticAnnotationsAttempted = true;
      try {
        const response = await fetch("/danbooru_search/library", {method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action:"apply_pending_annotations"})});
        const data = await readJsonResponse(response, "自动注释接口");
        if (!response.ok || !data.success) throw new Error(data.error || "历史注释生效失败");
        props.node._dbsAutomaticAnnotationsApplied = true;
        invalidateAnnotations();
        readSharedDanbooruJson.invalidate("/danbooru_search/library");
        if (!alive) return;
        const result = data.result || {};
        if (result.applied) notice.value = `已有 ${result.applied} 条注释已自动生效${result.invalid ? `，${result.invalid} 条格式异常已跳过` : ""}。`;
        await refresh(false);
        if (searchedQuery.value) await searchAnnotations();
      } catch (e) { if (alive) error.value = `已有注释处理未完成：${e.message}；请重启 ComfyUI 后重试。`; }
    }
    async function searchAnnotations() {
      const query = annotationQuery.value.trim();
      const generation = ++searchGeneration;
      annotationResults.value = []; searchedQuery.value = query; editingName.value = "";
      if (!query) { annotationSearching.value = false; return; }
      if (info.value?.capabilities?.annotation_search !== true) {
        error.value = "注释查询接口尚未加载，请重启 ComfyUI 并强刷页面。";
        return;
      }
      annotationSearching.value = true; error.value = "";
      try {
        const params = new URLSearchParams({include_annotations:"1",annotation_query:query,annotation_limit:"20"});
        const data = await readSharedDanbooruJson(`/danbooru_search/library?${params}`, {fresh:true});
        if (!data.success) throw new Error(data.error || "查询失败");
        if (!alive || generation !== searchGeneration) return;
        annotationResults.value = (data.annotations || []).slice(0,20);
        for (const item of annotationResults.value) {
          if (!annotationEdits[item.name]) annotationEdits[item.name] = {tag:item.tag || item.name,cn_name:item.cn_name || "",note:item.note || ""};
        }
      } catch (e) { if (alive && generation === searchGeneration) error.value = e.message; }
      finally { if (alive && generation === searchGeneration) annotationSearching.value = false; }
    }
    function inputConnected(name) {
      const input = (props.node?.inputs || []).find(item => item?.name === name);
      return !!input && (input.link != null || (Array.isArray(input.links) && input.links.length > 0));
    }
    async function startBackground(action = "start") {
      pauseReviewAutoQueue(app);
      error.value = "";
      if (!inputConnected("local_model") && !inputConnected("clip") && !inputConnected("api_config")) {
        error.value = "请先在节点左侧连接 local_model、生成型 CLIP（Qwen3-VL等）或 api_config；优先级为 local_model > clip > api_config。";
        return;
      }
      busy.value = true;
      const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
      try {
        if (!info.value) await refresh(false);
        // New JavaScript can load before Python is restarted. An older native
        // node would ignore this action and execute its normal image workflow.
        if (!Object.prototype.hasOwnProperty.call(info.value || {}, "background")) {
          throw new Error("后台接口尚未加载，请重启 ComfyUI 并强刷页面。");
        }
        const widget = selectionWidget();
        if (!widget) throw new Error("找不到 selection_data，请刷新节点后重试。");
        const payload = readSelectionPayload();
        batch.value = libraryBatchSize(batch.value);
        const request = {id:requestId,node_id:String(props.node.id),action,batch:batch.value,scope:"all",auto_approve:true};
        if (action === "resume" && backgroundJob.value?.job_id) request.job_id = backgroundJob.value.job_id;
        payload.library_enrichment_enabled = false;
        payload.library_enrichment_batch = batch.value;
        payload.library_background_auto_approve = true;
        payload.library_background_request = request;
        delete payload.library_fill_request;
        widget.value = JSON.stringify(payload);
        widget.callback?.(widget.value, widget, props.node);
        props.node.graph?.change?.();
        stopLibraryBackgroundPolling(props.node);
        props.node._dbsLibraryBackgroundExpected = requestId;
        setLibraryBackground(props.node, {...(action === "resume" ? backgroundJob.value : {}),
          job_id:request.job_id || requestId,request_id:requestId,node_id:String(props.node.id),scope:"all",batch:batch.value,auto_approve:true,status:"queued",running:true,
          phase:"queued",phase_started_at:0,batch_started_at:0,batch_elapsed_seconds:0,updated_at:0,
          message:"已提交模型任务，等待模型准备完成；后台启动后会连续处理全部剩余标签。"});
        // Only attach the selected node's native model dependencies once. The
        // backend owns the subsequent batches, including after this panel closes.
        await queueNodeTask(app, props.node);
      } catch (e) {
        const widget = selectionWidget(), payload = readSelectionPayload();
        if (payload.library_background_request?.id === requestId) {
          delete payload.library_background_request;
          if (widget) widget.value = JSON.stringify(payload);
        }
        props.node._dbsLibraryBackgroundExpected = null;
        stopLibraryBackgroundPolling(props.node);
        error.value = "提交模型填充失败：" + e.message;
        setLibraryBackground(props.node, {...backgroundJob.value,status:"error",running:false,error:error.value,can_resume:!!backgroundJob.value?.job_id});
      } finally {
        busy.value = false;
      }
    }
    async function pauseBackground() {
      busy.value = true; error.value = "";
      try {
        const job = backgroundJob.value;
        const response = await fetch("/danbooru_search/library", {method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action:"background_pause",job_id:job?.job_id,node_id:job?.node_id || String(props.node.id)})});
        const data = await readJsonResponse(response, "后台注释控制接口");
        if (!response.ok || !data.success) throw new Error(data.error || "暂停失败");
        props.node._dbsLibraryBackgroundExpected = null;
        stopLibraryBackgroundPolling(props.node);
        setLibraryBackground(props.node, data.job || {...job,status:"pausing",running:true,message:"已请求暂停，等待当前批次结束。"}, {confirmed:true});
        await refresh();
      } catch (e) {error.value = e.message;}
      finally {busy.value = false;}
    }
    onMounted(() => {
      props.node._dbsReceiveLibraryAnnotation = receiveLibraryAnnotation;
      props.node._dbsReceiveLibraryBackground = receiveLibraryBackground;
      props.node._dbsReceiveLibraryProgress = receiveProgress;
      progressClock.start();
      const payload = readSelectionPayload();
      if (Number(payload.library_enrichment_batch) > 0) {
        batch.value = libraryBatchSize(payload.library_enrichment_batch);
      }
      void refresh().then(() => { if (alive) return applyPendingOnce(); });
    });
    onBeforeUnmount(() => {
      alive = false; clearTimeout(timer);
      progressClock.stop();
      if (props.node._dbsReceiveLibraryProgress === receiveProgress) delete props.node._dbsReceiveLibraryProgress;
      if (props.node._dbsReceiveLibraryAnnotation === receiveLibraryAnnotation) delete props.node._dbsReceiveLibraryAnnotation;
      if (props.node._dbsReceiveLibraryBackground === receiveLibraryBackground) delete props.node._dbsReceiveLibraryBackground;
    });
    return () => {
      const data = info.value, background = backgroundJob.value;
      const backgroundRunning = background && (background.running || LIBRARY_BACKGROUND_ACTIVE.has(background.status));
      const running = busy.value || data?.job?.running || backgroundRunning;
      const button = (label, action) => h("button", {class:"dbs-btn",disabled:running,onClick:()=>run(action)}, label);
      const bootstrap = data?.bootstrap || {};
      const progress = data?.job?.progress || {};
      const backgroundProgress = annotationProgressView(background || {}, progressObservation.value, progressNow.value);
      return h("section", {class:"dbs-setting-section dbs-tag-library"}, [
        h("h4", {}, "标签数据"),
        h("p", {class:"dbs-setting-desc"}, data
          ? `本地标签 ${data.status.total || 0} 条 · 中文译名 ${data.status.translated || 0} 条 · 已生效注释 ${data.status.annotations?.approved || 0} 条`
          : "正在读取本地标签库…"),
        h("p", {class:"dbs-setting-desc"}, "中文注释保存后自动生效，无需逐条审核。遇到不准确的内容，可在使用标签时修订，或在下方查找并纠正；人工修订优先保留。"),
        h("p", {class:"dbs-setting-desc dbs-background-unlimited"}, "连续处理全部待补全标签，运行总量不限；每批保存后自动继续，直到完成或手动暂停。"),
        h("div", {class:"dbs-setting-checks"}, [
          backgroundRunning ? h("button", {class:"dbs-btn danger",disabled:busy.value || background.status==="pausing",onClick:pauseBackground},
            background.status==="pausing" ? "等待当前批次结束后暂停" : "暂停后台补全") :
            h("button", {class:"dbs-btn primary",disabled:busy.value || !!data?.job?.running,
              onClick:()=>startBackground(background?.can_resume || background?.needs_reattach || ["paused","needs_resume","error"].includes(background?.status) && background?.job_id ? "resume" : "start")},
              background?.can_resume || background?.needs_reattach || ["paused","needs_resume","error"].includes(background?.status) && background?.job_id ? "继续后台补全" : "开始后台连续补全"),
          h("button", {class:"dbs-btn",onClick:()=>refresh()}, "刷新状态"),
        ]),
        h("details", {class:"dbs-background-request-options"}, [
          h("summary", {}, "高级请求设置"),
          h("label", {}, ["单次请求上限 ",h("input", {type:"number","aria-label":"单次请求上限",min:1,max:50,step:1,value:batch.value,disabled:!!backgroundRunning,
            style:{width:"80px"},onInput:event=>{batch.value=libraryBatchSize(event.target.value);},
            onChange:()=>{try {saveBatch();} catch(e) {error.value=e.message;}}})]),
          h("p", {class:"dbs-setting-desc"}, "仅控制一次发给模型的标签数量，不限制总量。格式错误时自动缩小批次，网络问题会延迟重试。连接或配置错误会明确提示。"),
        ]),
        background ? h("div", {class:"dbs-status-card","data-background-status":background.status,role:"status"}, [
          h("strong", {}, `后台中文注释 · ${{idle:"尚未开始",queued:"等待模型",running:"运行中",retrying:"正在退避重试",pausing:"准备暂停",paused:"已暂停",needs_resume:"等待重新挂接模型",completed:"已完成",error:"已停止"}[background.status] || background.status}`),
          h("strong", {class:"dbs-background-total"}, `整体进度 ${backgroundProgress.percentText} · 已处理 ${backgroundProgress.processed} / ${backgroundProgress.total || "统计中"} · 已保存 ${backgroundProgress.saved}`),
          h("progress", {max:Math.max(1,Number(background.total)||1),value:Math.max(0,Number(background.processed)||0),"aria-label":"后台补全进度"}),
          h("span", {class:"dbs-background-stage"}, `${backgroundProgress.batchText} · ${backgroundProgress.phaseText} · ${backgroundProgress.elapsedText}`),
          backgroundProgress.batchSizeText ? h("span", {class:"dbs-background-batch-size"}, backgroundProgress.batchSizeText) : null,
          backgroundProgress.retryText ? h("strong", {class:"dbs-background-retry"}, backgroundProgress.retryText) : null,
          backgroundProgress.errorFieldText ? h("span", {class:"dbs-background-error-field"}, backgroundProgress.errorFieldText) : null,
          backgroundProgress.active ? h("progress", {class:"dbs-background-activity","aria-label":"当前批次活动"}) : null,
          backgroundProgress.active ? h("small", {}, "本批完成后计入整体进度；活动条不表示精确完成比例。") : null,
          backgroundProgress.previousBatchText ? h("span", {}, backgroundProgress.previousBatchText) : null,
          h("span", {class:"dbs-background-save"}, backgroundProgress.lastSavedText),
          h("span", {class:backgroundProgress.stale ? "dbs-background-stale" : "dbs-background-refresh"}, `${backgroundProgress.refreshText}；状态连接不代表模型已返回。`),
          backgroundProgress.diagnosticText ? h("span", {role:"alert"}, backgroundProgress.diagnosticText) : null,
          h("span", {}, background.message || "后台状态待更新"),
          background.error ? h("span", {role:"alert"}, `后台补全失败：${background.error}`) : null,
          background.error_code ? h("span", {role:"alert"}, `后台状态：${background.error_code} · 错误 ${Number(background.errors)||0} 次`) : null,
        ]) : null,
        h("p", {class:"dbs-setting-desc"}, "后台连续处理所有类别的未废弃标签，包含稀有、零投稿标签；关闭设置或浏览器后仍会继续。暂停会完成当前批并保留断点。只有点击开始或继续才会调用模型。"),
        h("p", {class:"dbs-setting-desc"}, "模型优先级：local_model > clip > api_config。clip 需使用生成型 CLIP（Qwen3-VL等）；普通 SDXL、T5 或旧 Qwen-Image 编码器不支持生成，失败不会静默切换模型。"),
        modelResult.value ? h("p", {role:modelResult.value.status==="error" ? "alert" : "status"},
          modelResult.value.status==="error" ? `中文注释失败：${modelResult.value.error || "模型未返回有效结果"}` :
            `本批已保存 ${modelResult.value.applied || 0} 条中文注释，后续使用时会自动读取。`) : null,
        error.value ? h("p", {role:"alert"}, error.value) : null,
        backgroundError.value ? h("p", {role:"alert"}, backgroundError.value) : null,
        notice.value ? h("p", {role:"status",class:"dbs-setting-desc"}, notice.value) : null,
        h("div", {class:"dbs-annotation-search"}, [
          h("h4", {}, "查找并修正注释"),
          h("form", {class:"dbs-setting-checks",onSubmit:event=>{event.preventDefault();void searchAnnotations();}}, [
            h("input", {class:"dbs-input-line","aria-label":"查找英文标签或中文注释",placeholder:"输入英文标签或中文注释",value:annotationQuery.value,
              onInput:event=>{annotationQuery.value=event.target.value;}}),
            h("button", {class:"dbs-btn",type:"submit",disabled:annotationSearching.value}, annotationSearching.value ? "查询中…" : "查询注释"),
          ]),
          !searchedQuery.value ? h("p", {class:"dbs-setting-desc"}, "输入后点击查询，最多显示 20 条匹配注释。") :
            !annotationSearching.value && !annotationResults.value.length ? h("p", {class:"dbs-setting-desc",role:"status"}, "没有找到匹配的注释。") : null,
          ...annotationResults.value.map(item=>h("div", {class:"dbs-annotation-row",key:item.name,"data-annotation-name":item.name}, [
            h("div", {class:"dbs-annotation-line"}, [
              h("strong", {title:item.name}, displayDanbooruTag(item.name)+" → "+(item.cn_name || "译名不确定")),
              h("button", {class:"dbs-btn small",disabled:busy.value,onClick:()=>{editingName.value=editingName.value===item.name ? "" : item.name;}}, editingName.value===item.name ? "收起" : "编辑"),
            ]),
            editingName.value===item.name ? h("div", {class:"dbs-annotation-editor"}, [
              h("div", {style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:"8px"}}, [
                h("label", {}, ["英文标签",h("input", {class:"dbs-input-line",value:annotationEdits[item.name]?.tag || "",disabled:busy.value,
                  onInput:event=>{annotationEdits[item.name].tag=event.target.value;}})]),
                h("label", {}, ["中文注释",h("input", {class:"dbs-input-line",value:annotationEdits[item.name]?.cn_name || "",disabled:busy.value,
                  onInput:event=>{annotationEdits[item.name].cn_name=event.target.value;}})]),
                h("label", {style:{gridColumn:"1/-1"}}, ["注释说明",h("textarea", {class:"dbs-input-line",rows:2,value:annotationEdits[item.name]?.note || "",disabled:busy.value,
                  onInput:event=>{annotationEdits[item.name].note=event.target.value;}})]),
              ]),
              h("p", {class:"dbs-setting-desc"}, "保存后立即生效；目标不存在时保存为本地自定义标签，不会重命名官方标签。"),
              h("button", {class:"dbs-btn primary",disabled:busy.value,onClick:()=>run("edit_annotation",{source_name:item.name,...annotationEdits[item.name]})}, "保存修订"),
            ]) : null,
          ])),
        ]),
        h("details", {class:"dbs-library-tools"}, [
          h("summary", {}, "数据同步与导出"),
          h("p", {class:"dbs-setting-desc"}, bootstrap.ready ? "首次词库初始化已完成；需要更新元数据时再手动同步。" : "本地词库尚未完成初始化，可从已保存断点继续；同步只读标签元数据，不抓图片。"),
          h("div", {class:"dbs-setting-checks"}, [
            h("button", {class:"dbs-btn",disabled:running || bootstrap.ready,onClick:()=>run("bootstrap")}, bootstrap.tag_records ? "继续首次初始化" : "开始首次初始化"),
            button("导入/补充随附词表","seed"),
            h("label", {}, ["每轮页数 ",h("input", {type:"number",min:0,value:pages.value,style:{width:"70px"},onInput:event=>{pages.value=Math.max(0,Number(event.target.value)||0);}})]),
            button("手动同步/续传官方标签","tags"),button("手动同步/续传 Wiki 组","groups"),button("检索下一批官方释义","wiki"),
            button("导出 JSONL + 注释 Markdown","export"),
            h("button", {class:"dbs-btn",disabled:!data?.job?.running,onClick:()=>run("stop")}, "停止采集并保留断点"),
          ]),
          data?.job?.running ? h("p", {class:"dbs-library-progress",role:"status"}, `${data.job.message || "正在同步"} · 本轮 ${progress.pages_this_run || 0} 页 · 已记录 ${progress.records || 0} 条`) : null,
          h("p", {class:"dbs-setting-desc"}, "手动同步默认每轮 10 页，0 表示持续到结束；请求限流与重试沿用连接设置。"),
        ]),
      ]);
    };
  },
};

const SettingsDialog = {
  name: "SettingsDialog",
  props: {
    visible: Boolean,
    onClose: Function,
    onSaved: Function,
    initialTab: String,
    node: { type: Object, required: true },
  },
  setup(props) {
    const activeTab = ref(props.initialTab === "gacha" ? "models" : (props.initialTab || "general"));
    const tagDisplayLanguage = ref("bilingual");
    const groupOutputTags = ref(false);
    const includeSelectedImageTags = ref(true);
    const underscoreMode = ref("space");
    const normalizePunctuation = ref(true);
    const defaultGalleryCollapsed = ref(false);
    const modelPath = ref("");
    const username = ref("");
    const apiKey = ref("");
    const ratingFilter = ref("general");
    const hideAi = ref(true);
    const proxyUrl = ref("");
    const apiBaseUrl = ref("https://danbooru.donmai.us");
    const libraryRequestInterval = ref(3);
    const libraryRequestJitter = ref(1);
    const libraryPauseEveryPages = ref(25);
    const libraryPauseSeconds = ref(15);
    const libraryRefreshDays = ref(30);
    const enableModelCalls = ref(false);
    const searchMode = ref("hybrid");
    const searchTopK = ref(80);
    const searchResultLimit = ref(80);
    const searchPopularityWeight = ref(0.15);
    const searchTagTypes = ref(["General", "Artist", "Copyright", "Character", "Meta"]);
    const semanticUseLibrary = ref(true);
    const semanticLibraryLimit = ref(60000);
    const semanticLibraryMinPostCount = ref(100);
    const semanticTestStatus = ref("");
    const testingSemantic = ref(false);
    const libraryModelProvider = ref("comfyui_model");
    const gachaApiProfile = ref("");
    const gachaLocalUrl = ref("http://127.0.0.1:11434/v1");
    const gachaLocalModel = ref("");
    const gachaComfyModel = ref("");
    const gachaComfyDevice = ref("auto");
    const gachaComfyDtype = ref("bf16");
    const exclusiveModelMemory = ref(true);
    const historyLimit = ref(50);
    const thumbnailConcurrency = ref(6);
    const lazyLoadImages = ref(true);
    const gachaProfiles = ref([]);
    const localModels = ref([]);
    const ollamaModels = ref([]);
    const tagDataStatus = ref(null);
    const reloadingTags = ref(false);
    const saving = ref(false);
    const errorMsg = ref("");
    const importInput = ref(null);

    async function scanOllama() {
      try {
        const res = await fetch("/danbooru_search/ollama_models");
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Ollama 连接失败");
        ollamaModels.value = data.models || [];
        gachaLocalUrl.value = data.base_url;
        libraryModelProvider.value = "local_openai";
        const names = ollamaModels.value.map(model => model.name);
        if (!names.includes(gachaLocalModel.value)) {
          gachaLocalModel.value = names.find(name => /^qwen.*27b/i.test(name))
            || names.find(name => /^gemma.*12b/i.test(name))
            || names[0]
            || "";
        }
        errorMsg.value = gachaLocalModel.value
          ? `✅ 已连接 Ollama，发现 ${names.length} 个模型，已选 ${gachaLocalModel.value}；保存后生效`
          : "Ollama 已连接，但未发现可用模型";
      } catch (e) { errorMsg.value = e.message; }
    }

    const tabs = [
      ["general", "通用"], ["connection", "Danbooru 连接"], ["search", "搜索与匹配"],
      ["data", "标签数据"], ["models", "模型"], ["workspace", "工作区与性能"],
    ];

    function applySettings(s) {
      tagDisplayLanguage.value = s.tag_display_language || "bilingual";
      groupOutputTags.value = false;
      includeSelectedImageTags.value = s.include_selected_image_tags !== false;
      applyDanbooruUiSettings(s);
      underscoreMode.value = s.underscore_mode || "space";
      normalizePunctuation.value = s.normalize_punctuation !== false;
      defaultGalleryCollapsed.value = s.default_gallery_collapsed === true;
      modelPath.value = s.model_path || "";
      username.value = s.danbooru_username || "";
      apiKey.value = s.danbooru_api_key || "";
      ratingFilter.value = s.rating_filter || "general";
      hideAi.value = s.hide_ai !== false;
      proxyUrl.value = s.proxy_url || "";
      apiBaseUrl.value = s.api_base_url || "https://danbooru.donmai.us";
      libraryRequestInterval.value = Number(s.library_request_interval ?? 3);
      libraryRequestJitter.value = Number(s.library_request_jitter ?? 1);
      libraryPauseEveryPages.value = Number(s.library_pause_every_pages ?? 25);
      libraryPauseSeconds.value = Number(s.library_pause_seconds ?? 15);
      libraryRefreshDays.value = Number(s.library_refresh_days ?? 30);
      searchMode.value = s.search_mode || "hybrid";
      searchTopK.value = Number(s.search_top_k || 80);
      searchResultLimit.value = Number(s.search_result_limit || 80);
      searchPopularityWeight.value = Number(s.search_popularity_weight ?? 0.15);
      searchTagTypes.value = Array.isArray(s.search_tag_types) ? s.search_tag_types.slice() : ["General", "Artist", "Copyright", "Character", "Meta"];
      semanticUseLibrary.value = s.semantic_use_library !== false;
      semanticLibraryLimit.value = Number(s.semantic_library_limit || 60000);
      semanticLibraryMinPostCount.value = Number(s.semantic_library_min_post_count ?? 100);
      enableModelCalls.value = s.enable_model_calls === true;
      libraryModelProvider.value = s.library_model_provider || "comfyui_model";
      gachaApiProfile.value = s.gacha_api_profile || "";
      gachaLocalUrl.value = s.gacha_local_url || "http://127.0.0.1:11434/v1";
      gachaLocalModel.value = s.gacha_local_model || "";
      gachaComfyModel.value = s.gacha_comfy_model || "";
      gachaComfyDevice.value = s.gacha_comfy_device || "auto";
      gachaComfyDtype.value = s.gacha_comfy_dtype || "bf16";
      exclusiveModelMemory.value = s.exclusive_model_memory !== false;
      historyLimit.value = Number(s.history_limit || 50);
      thumbnailConcurrency.value = Number(s.thumbnail_concurrency || 6);
      lazyLoadImages.value = s.lazy_load_images !== false;
    }

    function collectSettings() {
      return {
        tag_display_language: tagDisplayLanguage.value,
        group_output_tags: false,
        include_selected_image_tags: includeSelectedImageTags.value,
        underscore_mode: underscoreMode.value, normalize_punctuation: normalizePunctuation.value,
        default_gallery_collapsed: defaultGalleryCollapsed.value, model_path: modelPath.value,
        danbooru_username: username.value, danbooru_api_key: apiKey.value,
        rating_filter: ratingFilter.value, hide_ai: hideAi.value, proxy_url: proxyUrl.value,
        api_base_url: apiBaseUrl.value,
        library_request_interval: libraryRequestInterval.value,
        library_request_jitter: libraryRequestJitter.value,
        library_pause_every_pages: libraryPauseEveryPages.value,
        library_pause_seconds: libraryPauseSeconds.value,
        library_refresh_days: libraryRefreshDays.value,
        search_mode: searchMode.value,
        search_top_k: searchTopK.value, search_result_limit: searchResultLimit.value,
        search_popularity_weight: searchPopularityWeight.value, search_tag_types: searchTagTypes.value,
        semantic_use_library: semanticUseLibrary.value,
        semantic_library_limit: semanticLibraryLimit.value,
        semantic_library_min_post_count: semanticLibraryMinPostCount.value,
        enable_model_calls: enableModelCalls.value, library_model_provider: libraryModelProvider.value,
        gacha_api_profile: gachaApiProfile.value,
        gacha_local_url: gachaLocalUrl.value, gacha_local_model: gachaLocalModel.value,
        gacha_comfy_model: gachaComfyModel.value, gacha_comfy_device: gachaComfyDevice.value,
        gacha_comfy_dtype: gachaComfyDtype.value, exclusive_model_memory: exclusiveModelMemory.value,
        history_limit: historyLimit.value, thumbnail_concurrency: thumbnailConcurrency.value,
        lazy_load_images: lazyLoadImages.value,
      };
    }

    async function loadSettings() {
      errorMsg.value = "";
      try {
        const data = await readSharedDanbooruJson("/danbooru_search/settings");

        if (data.success && data.settings) {
          applySettings(data.settings);
        } else {
          errorMsg.value = data.error || "读取设置失败";
        }
        const profilesRes = await fetch("/danbooru_search/gacha_profiles");
        const profilesData = await readJsonResponse(profilesRes, "模型配置接口");
        gachaProfiles.value = profilesData.success && Array.isArray(profilesData.profiles) ? profilesData.profiles : [];
        const [modelsRes, statusRes] = await Promise.all([
          fetch("/danbooru_search/local_models"),
          fetch("/danbooru_search/tag_data_status"),
        ]);
        const modelsData = await readJsonResponse(modelsRes, "本地模型接口");
        const statusData = await readJsonResponse(statusRes, "标签状态接口");
        localModels.value = modelsData.success && Array.isArray(modelsData.models) ? modelsData.models : [];
        tagDataStatus.value = statusData.success ? statusData.data : null;
        const libraryData = await readSharedDanbooruJson("/danbooru_search/library");
        applyLibraryInfo(libraryData);
      } catch (e) {
        errorMsg.value = "读取设置失败: " + e.message;
      }
    }

    async function saveSettings() {
      saving.value = true;
      errorMsg.value = "";

      try {
        const res = await fetch("/danbooru_search/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(collectSettings()),
        });
        const data = await readJsonResponse(res, "设置保存接口");
        if (!res.ok || !data.success) {
          throw new Error(data.error || ("HTTP " + res.status));
        }
        const savedSettings = data.settings || collectSettings();
        readSharedDanbooruJson.invalidate("/danbooru_search/settings");
        applyDanbooruUiSettings(savedSettings);
        if (props.onSaved) props.onSaved(savedSettings);
        if (props.onClose) props.onClose();
      } catch (e) {
        errorMsg.value = "保存失败: " + e.message;
      } finally {
        saving.value = false;
      }
    }

    async function reloadTagData() {
      if (reloadingTags.value) return;
      reloadingTags.value = true;
      errorMsg.value = "";
      try {
        const res = await fetch("/danbooru_search/reload_tag_data", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            semantic_use_library: semanticUseLibrary.value,
            semantic_library_limit: semanticLibraryLimit.value,
            semantic_library_min_post_count: semanticLibraryMinPostCount.value,
          }),
        });
        const data = await readJsonResponse(res, "标签数据刷新接口");
        if (!res.ok || !data.success) throw new Error(data.error || ("HTTP " + res.status));
        tagDataStatus.value = data.data || null;
        Object.keys(translationCache).forEach(key => { delete translationCache[key]; });
        errorMsg.value = "✅ " + data.message;
      } catch (error) {
        errorMsg.value = "标签重载失败: " + error.message;
      } finally {
        reloadingTags.value = false;
      }
    }

    async function testSemanticModel() {
      if (testingSemantic.value) return;
      testingSemantic.value = true;
      semanticTestStatus.value = "正在加载编码器并校验中英文向量…";
      try {
        const res = await fetch("/danbooru_search/test_semantic_model", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model_path: modelPath.value }),
        });
        const data = await readJsonResponse(res, "向量模型校验接口");
        if (!res.ok || !data.success) throw new Error(data.error || ("HTTP " + res.status));
        const value = data.result || {};
        semanticTestStatus.value = `✅ 校验通过 · ${value.dimension || "?"} 维 · ${value.device || "?"} · 中英相似度 ${value.bilingual_similarity ?? "?"} · ${value.seconds ?? "?"} 秒`;
      } catch (error) {
        semanticTestStatus.value = "❌ " + error.message;
      } finally {
        testingSemantic.value = false;
      }
    }

    async function unloadModel(kind) {
      errorMsg.value = "";
      try {
        const res = await fetch("/danbooru_search/unload_" + kind + "_model", { method: "POST" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || ("HTTP " + res.status));
        errorMsg.value = "✅ " + data.message;
      } catch (error) { errorMsg.value = "释放模型失败: " + error.message; }
    }

    async function testDanbooru() {
      errorMsg.value = "正在测试 Danbooru…";
      try {
        const res = await fetch("/danbooru_search/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tags: "", page: 1, limit: 1, rating_filter: ratingFilter.value }) });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || ("HTTP " + res.status));
        errorMsg.value = "✅ Danbooru 连接正常";
      } catch (error) { errorMsg.value = "连接失败: " + error.message; }
    }

    function exportSettings() {
      const blob = new Blob([JSON.stringify(collectSettings(), null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = "danbooru_search_settings.json"; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function importSettings(event) {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const value = JSON.parse(await file.text());
        applySettings(value);
        errorMsg.value = "✅ 设置已导入到界面，点击保存后生效";
      } catch (error) { errorMsg.value = "导入失败: " + error.message; }
      event.target.value = "";
    }

    watch(() => props.visible, (visible) => {
      if (visible) loadSettings();
    }, { immediate: true });

    return () => {
      if (!props.visible) return h("div");

      const row = (label, control, hint = "") => h("div", { class: "dbs-setting-row" }, [
        h("div", { class: "dbs-setting-label" }, label),
        h("div", { class: "dbs-setting-control" }, [control, hint ? h("small", {}, hint) : null]),
      ]);
      const section = (title, children, desc = "") => h("section", { class: "dbs-setting-section" }, [
        h("h4", {}, title), desc ? h("p", { class: "dbs-setting-desc" }, desc) : null, ...children,
      ]);
      const select = (value, onchange, options) => h("select", { class: "dbs-input-line", value, onChange: e => onchange(e.target.value) }, options.map(option => h("option", { value: option[0], disabled: !!option[2] }, option[1])));
      const numberInput = (value, onchange, min, max, step = 1) => h("input", { class: "dbs-input-line", type: "number", value, min, max, step, onInput: e => onchange(Number(e.target.value)) });
      let panel;
      if (activeTab.value === "general") panel = [
        section("基础显示", [
          row("标签显示", select(tagDisplayLanguage.value, v => { tagDisplayLanguage.value = v; }, [["bilingual", "英文 + 中文（两行）"], ["en", "仅英文"], ["zh", "仅中文"]])),
          row("顶部标签显示", h("span", { style: { color: "#9fc5f8" } }, "始终显示完整有序标签"), "分类与批量整理已移到“抽卡匹配约束”下方的标签分类管理器"),
          row("选图合并完整标签", h("input", { type: "checkbox", checked: includeSelectedImageTags.value, onChange: e => { includeSelectedImageTags.value = e.target.checked; } }), "选中图片后，执行时同时输出该图片的完整 Danbooru 标签；关闭后仅输出上方标签编辑区"),
          row("下划线输出", select(underscoreMode.value, v => { underscoreMode.value = v; }, [["space", "输出时转为空格"], ["keep", "保留下划线"]])),
          row("标点规范化", h("input", { type: "checkbox", checked: normalizePunctuation.value, onChange: e => { normalizePunctuation.value = e.target.checked; } }), "把中文逗号、分号和顿号统一识别为标签分隔符"),
          row("默认折叠画廊", h("input", { type: "checkbox", checked: defaultGalleryCollapsed.value, onChange: e => { defaultGalleryCollapsed.value = e.target.checked; } })),
        ]),
      ];
      else if (activeTab.value === "connection") panel = [
        section("Danbooru API 与账户", [
          row("用户名", h("input", { class: "dbs-input-line", value: username.value, placeholder: "可选", onInput: e => { username.value = e.target.value; } })),
          row("API Key", h("input", { class: "dbs-input-line", type: "password", value: apiKey.value, placeholder: "可选", onInput: e => { apiKey.value = e.target.value; } })),
          row("API 基址", h("input", { class: "dbs-input-line", value: apiBaseUrl.value, onInput: e => { apiBaseUrl.value = e.target.value; } }), "支持官方地址或你信任的 HTTPS 反代；本机可使用 HTTP"),
          row("本地代理", h("input", { class: "dbs-input-line", value: proxyUrl.value, placeholder: "例如 http://127.0.0.1:7890", onInput: e => { proxyUrl.value = e.target.value; } })),
          row("默认评级", select(ratingFilter.value, v => { ratingFilter.value = v; }, RATING_OPTIONS.map(item => [item.value, item.label]))),
          row("隐藏 AI 图片", h("input", { type: "checkbox", checked: hideAi.value, onChange: e => { hideAi.value = e.target.checked; } }), "在响应后过滤，不占用匿名 API 的标签额度"),
          h("button", { class: "dbs-btn", onClick: testDanbooru }, "测试连接"),
        ]),
        section("词库同步节奏", [
          row("请求基础间隔（秒）", numberInput(libraryRequestInterval.value, v => { libraryRequestInterval.value = Math.max(2, Math.min(60, v || 2)); }, 2, 60, 0.5), "每次元数据请求之间至少等待该时间"),
          row("随机抖动（秒）", numberInput(libraryRequestJitter.value, v => { libraryRequestJitter.value = Math.max(0, Math.min(30, v || 0)); }, 0, 30, 0.5), "用于平滑多个客户端同时请求，不用于规避识别"),
          row("每隔多少页长休息", numberInput(libraryPauseEveryPages.value, v => { libraryPauseEveryPages.value = Math.max(0, Math.min(1000, v || 0)); }, 0, 1000), "0 表示关闭周期性长休息"),
          row("长休息秒数", numberInput(libraryPauseSeconds.value, v => { libraryPauseSeconds.value = Math.max(0, Math.min(600, v || 0)); }, 0, 600, 1)),
          row("完整刷新提醒（天）", numberInput(libraryRefreshDays.value, v => { libraryRefreshDays.value = Math.max(1, Math.min(365, v || 30)); }, 1, 365), "只提醒，不会在打开节点时自动联网"),
        ], "推荐保持默认：3–4 秒一次、每 25 页额外休息约 15 秒。修改后先保存，再启动首次初始化。"),
      ];
      else if (activeTab.value === "search") panel = [
        section("搜索与排序", [
          row("搜索模式", select(searchMode.value, v => { searchMode.value = v; }, [["direct", "直接标签"], ["semantic", "语义搜索"], ["hybrid", "混合搜索"]])),
          row("Top K", numberInput(searchTopK.value, v => { searchTopK.value = Math.max(1, Math.min(200, v || 1)); }, 1, 200)),
          row("结果上限", numberInput(searchResultLimit.value, v => { searchResultLimit.value = Math.max(10, Math.min(200, v || 10)); }, 10, 200, 10)),
          row("热度权重", numberInput(searchPopularityWeight.value, v => { searchPopularityWeight.value = Math.max(0, Math.min(1, v || 0)); }, 0, 1, 0.05)),
          row("标签类型", h("div", { class: "dbs-setting-checks" }, ["General", "Artist", "Copyright", "Character", "Meta"].map(type => h("label", {}, [h("input", { type: "checkbox", checked: searchTagTypes.value.includes(type), onChange: e => { searchTagTypes.value = e.target.checked ? [...new Set([...searchTagTypes.value, type])] : searchTagTypes.value.filter(v => v !== type); } }), type])))),
        ], "直接搜索不加载模型；语义/混合搜索才按需加载语义编码器。"),
      ];
      else if (activeTab.value === "data") panel = [
        h(TagLibraryPanel, { node: props.node }),
        section("本地检索数据源", [
          h("div", { class: "dbs-status-card" }, tagDataStatus.value?.tags?.exists ? [
            h("strong", {}, `SQLite ${Number(tagDataStatus.value?.library?.tags || 0).toLocaleString()} 条 · CSV 种子可用`),
            h("span", {}, `数据库丰富条目 ${Number(tagDataStatus.value?.library?.enriched || 0).toLocaleString()} · 已审核 ${Number(tagDataStatus.value?.library?.approved || 0).toLocaleString()}`),
            h("span", {}, `当前向量候选 ${Number(tagDataStatus.value?.semantic_catalog?.rows || 0).toLocaleString()} 条${tagDataStatus.value?.semantic_catalog_dirty ? " · 等待更新" : ""}`),
            h("code", { title: tagDataStatus.value.tags.path }, tagDataStatus.value.tags.path),
          ] : "未找到 tags_enhanced.csv"),
          row("SQLite 加入向量索引", h("input", { type: "checkbox", checked: semanticUseLibrary.value, onChange: e => { semanticUseLibrary.value = e.target.checked; } }), "关闭时仅使用随附 CSV"),
          row("向量候选上限", numberInput(semanticLibraryLimit.value, v => { semanticLibraryLimit.value = Math.max(1000, Math.min(250000, v || 60000)); }, 1000, 250000, 1000), "默认 60,000；完整数据库仍可直接查找"),
          row("英文标签最低热度", numberInput(semanticLibraryMinPostCount.value, v => { semanticLibraryMinPostCount.value = Math.max(0, v || 0); }, 0, 1000000, 10), "有中文、释义或审核分类的标签不受此门槛影响"),
          h("button", { class: "dbs-btn", disabled: reloadingTags.value, onClick: reloadTagData }, reloadingTags.value ? "合并中…" : "刷新 SQLite + CSV 向量数据源"),
        ], "直接检索会查询完整 tags.sqlite3；语义检索使用数据库优先的有界快照，CSV 只负责补缺。限制候选数是为了避免四路 1024 维向量耗尽内存/显存。"),
        section("语义编码器（只用于语义搜索）", [
          row("已扫描模型", select(modelPath.value, v => { modelPath.value = v; }, [["", "默认 BAAI/bge-m3"], ...localModels.value.filter(model => model.semantic).map(model => [model.name, model.name])])),
          row("自定义路径", h("input", { class: "dbs-input-line", value: modelPath.value, placeholder: "models/LLM/...、models/text_encoders/... 或绝对路径", onInput: e => { modelPath.value = e.target.value; } })),
          h("div", { class: "dbs-setting-actions" }, [
            h("button", { class: "dbs-btn primary", disabled: testingSemantic.value, onClick: testSemanticModel }, testingSemantic.value ? "检测中…" : "检测中英向量模型"),
            h("button", { class: "dbs-btn danger", onClick: () => unloadModel("semantic") }, "卸载语义模型"),
          ]),
          semanticTestStatus.value ? h("p", { class: "dbs-setting-desc", role: "status" }, semanticTestStatus.value) : null,
        ], "检测会验证模型能否产生有限、归一化的中英文文本向量，并显示维度与跨语言相似度；不会在检测时重建完整标签索引。纯 CLIP/T5 通常不兼容 SentenceTransformer。"),
      ];
      else if (activeTab.value === "models") panel = [
        section("调用总开关", [
          row("允许 LLM / API", h("input", { type: "checkbox", checked: enableModelCalls.value, onChange: e => { enableModelCalls.value = e.target.checked; } }), "工作流执行时还必须把节点 enable_language_model 端口设为 true"),
          row("显存互斥", h("input", { type: "checkbox", checked: exclusiveModelMemory.value, onChange: e => { exclusiveModelMemory.value = e.target.checked; } }), "加载本地生成模型前释放语义模型；开始语义搜索前释放生成模型"),
        ]),
        section("Eagle API Profiles", [
          h("div", { class: "dbs-profile-list" }, gachaProfiles.value.length ? gachaProfiles.value.map(profile => h("div", { class: "dbs-profile-row" }, [h("strong", {}, profile.name), h("span", {}, profile.model || "未填写模型"), h("small", {}, profile.base_url || "")])) : [h("div", { class: "dbs-settings-note" }, "api_config.json 中没有 LLM Profile")]),
          row("抽卡 Profile", select(gachaApiProfile.value, v => { gachaApiProfile.value = v; }, [["", "使用当前激活 LLM"], ...gachaProfiles.value.map(profile => [profile.name, profile.name + (profile.model ? " · " + profile.model : "")])])),
        ], "这里只读取 api_config.json 的安全摘要；新增、编辑和删除仍由 Eagle API 配置加载器统一同步。"),
        section("本地服务与 ComfyUI 生成模型", [
          h("button", { class: "dbs-btn", onClick: scanOllama }, "检测本机 Ollama / 列出模型"),
          ollamaModels.value.length ? row("Ollama 模型", select(gachaLocalModel.value, v => { gachaLocalModel.value = v; }, [["", "请选择"], ...ollamaModels.value.map(model => [model.name, model.name])])) : null,
          row("服务 URL", h("input", { class: "dbs-input-line", value: gachaLocalUrl.value, onInput: e => { gachaLocalUrl.value = e.target.value; } })),
          row("服务模型名", h("input", { class: "dbs-input-line", value: gachaLocalModel.value, onInput: e => { gachaLocalModel.value = e.target.value; } })),
          row("ComfyUI 模型", select(gachaComfyModel.value, v => { gachaComfyModel.value = v; }, [["", "请选择本地生成模型"], ...localModels.value.filter(model => model.generative).map(model => [model.name, model.name])])),
          h("div", { class: "dbs-inline-settings" }, [row("设备", select(gachaComfyDevice.value, v => { gachaComfyDevice.value = v; }, [["auto", "auto"], ["cuda", "cuda"], ["cpu", "cpu"]])), row("精度", select(gachaComfyDtype.value, v => { gachaComfyDtype.value = v; }, [["bf16", "bf16"], ["fp16", "fp16"], ["fp32", "fp32"]]))]),
        ], "本节只保留给自动 AI 抽卡等旧设置流程。词库翻译/细分类使用左侧 local_model、生成型 CLIP（Qwen3-VL等）或 api_config，优先级 local_model > clip > api_config；Ollama 可在 API 配置加载器中使用 http://127.0.0.1:11434/v1，API Key 可留空。"),
      ];
      else panel = [
        section("工作区", [
          row("历史上限", numberInput(historyLimit.value, v => { historyLimit.value = Math.max(10, Math.min(500, v || 10)); }, 10, 500, 10)),
          h("div", { class: "dbs-setting-actions" }, [
            h("button", { class: "dbs-btn", onClick: exportSettings }, "导出设置"),
            h("button", { class: "dbs-btn", onClick: () => importInput.value?.click() }, "导入设置"),
            h("input", { ref: importInput, type: "file", accept: ".json,application/json", style: { display: "none" }, onChange: importSettings }),
          ]),
        ]),
        section("性能", [
          row("缩略图并发", numberInput(thumbnailConcurrency.value, v => { thumbnailConcurrency.value = Math.max(1, Math.min(16, v || 1)); }, 1, 16)),
          row("缩略图懒加载", h("input", { type: "checkbox", checked: lazyLoadImages.value, onChange: e => { lazyLoadImages.value = e.target.checked; } }), "只在进入可视区时加载图片，降低节点展开时的带宽和内存占用"),
        ]),
      ];

      return h("div", { class: "dbs-modal-backdrop", onClick: props.onClose }, [
        h("div", {
          class: "dbs-modal dbs-settings-modal",
          onClick: e => e.stopPropagation(),
        }, [
          h("div", { class: "dbs-settings-head" }, [h("div", {}, [h("h3", {}, "⚙ Danbooru 标签搜索设置"), h("small", {}, "连接、模型与工作区资源；抽卡约束在随机搭配页调整")]), h("button", { class: "dbs-btn", onClick: props.onClose }, "×")]),
          h("div", { class: "dbs-settings-shell" }, [
            h("nav", { class: "dbs-settings-nav" }, tabs.map(tab => h("button", { class: activeTab.value === tab[0] ? "active" : "", onClick: () => { activeTab.value = tab[0]; } }, tab[1]))),
            h("main", { class: "dbs-settings-content" }, panel),
          ]),
          errorMsg.value ? h("div", { class: ["dbs-settings-message", errorMsg.value.startsWith("✅") ? "ok" : ""] }, errorMsg.value) : null,
          h("div", { class: "dbs-modal-actions dbs-settings-footer" }, [
            h("button", { class: "dbs-btn", onClick: props.onClose }, "取消"),
            h("button", {
              class: "dbs-btn primary",
              onClick: saveSettings,
            }, saving.value ? "保存中…" : "保存"),
          ]),
        ]),
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 主组件
// ════════════════════════════════════════════════════════════════════════════

const DanbooruSearchApp = {
  name: "DanbooruSearchApp",
  props: {
    node: { type: Object, required: true },
  },
  setup(props) {
    const appElement = ref(null);
    const selectedGalleryTags = ref("");
    const selectedPosts = ref([]);
    const selectedOutputTags = ref([]);
    const settingsOpen = ref(false);
    const backgroundBadge = ref(annotationProgressBadge(props.node._dbsLibraryBackground));
    const receiveLibraryBadge = job => {backgroundBadge.value = annotationProgressBadge(job);};
    props.node._dbsReceiveLibraryBadge = receiveLibraryBadge;
    const settingsTab = ref("general");
    const libraryBootstrap = ref(null);
    const taskMode = ref(props.node.properties?.eagle_danbooru_task || "tags");
    const galleryCollapsed = ref(false);
    const lastGachaCard = ref("");
    const gachaLoading = ref(false);
    const gachaStatus = ref("");
    const autoGacha = ref(false);
    const reverseEnabled = ref(false);
    const reverseScopes = ref([...DEFAULT_REVERSE_SCOPES]);
    const reverseResult = ref(null);
    let gachaDefaults = {};
    function savedGachaControls() {
      try { return JSON.parse((props.node.widgets || []).find(w => w.name === "selection_data")?.value || "{}"); }
      catch (_) { return {}; }
    }
    const gachaConfig = ref(normalizeGachaConfig(savedGachaControls()));
    function ensureGachaHistory() {
      const widget = (props.node.widgets || []).find(item => item.name === "selection_data");
      if (!widget) return;
      const saved = savedGachaControls();
      let config = normalizeGachaConfig(saved);
      const duplicate = (props.node.graph?._nodes || []).some(node => {
        if (node === props.node) return false;
        try { return JSON.parse((node.widgets || []).find(item => item.name === "selection_data")?.value || "{}").gacha_history_id === config.gacha_history_id; }
        catch (_) { return false; }
      });
      if (duplicate) config = normalizeGachaConfig({ ...saved, gacha_history_id: "" });
      gachaConfig.value = { ...gachaConfig.value, gacha_history_id: config.gacha_history_id };
      // Allocate the ID before settings arrive, but leave legacy controls
      // unmarked so global defaults can still be migrated on the first read.
      if (saved.gacha_history_id !== config.gacha_history_id) {
        widget.value = JSON.stringify({ ...saved, gacha_history_id: config.gacha_history_id });
        props.node.graph?.change?.();
      }
    }
    function persistGachaControls() {
      const widget = (props.node.widgets || []).find(item => item.name === "selection_data");
      if (!widget) return;
      widget.value = JSON.stringify(upgradeGachaWorkflow(savedGachaControls(), gachaConfig.value));
      props.node.graph?.change?.();
    }
    ensureGachaHistory();
    const gachaModelsEnabled = ref(false);
    const gachaBackendVersion = ref(null);
    const gachaCompatibilityMessage = () => gachaBackendVersion.value === null
      ? "正在读取抽卡接口状态…"
      : "抽卡新版用途开关尚未加载。请在当前任务结束后正常重启 ComfyUI，再按 Ctrl+F5 刷新。";
    const gachaField = key => computed({ get: () => gachaConfig.value[key], set: value => { gachaConfig.value = { ...gachaConfig.value, [key]: value }; } });
    const gachaContext = gachaField("gacha_context");
    const gachaContentLevel = gachaField("gacha_content_level");
    const gachaHoldingMode = gachaField("gacha_holding_mode");
    const gachaExcludedTags = gachaField("gacha_excluded_tags");
    const releaseModelAfterOutput = ref(false);
    props.node._dbsReceiveGacha = card => {
      selectedOutputTags.value = mergeTagItems(keepGachaTags(selectedOutputTags.value, card.replaced_tags), card.tags, { source: "gacha" });
      lastGachaCard.value = card.name || "新搭配";
      gachaStatus.value = card.warning || "本轮搭配已更新";
      // This is the executed result, not a new user draft. Keep its revision
      // so the matching output snapshot remains current.
      syncSelection({ fromExecution: true });
    };
    const modelReleaseRequest = ref("");
    const enrichmentBusy = ref(false);
    const enrichmentStatus = ref("");
    const outputSnapshot = ref(null);
    const outputFormat = ref("anima_prompt");
    const outputOpen = ref(false);
    const outputDirty = ref(false);
    const outputCopyStatus = ref("");
    let restoreSelectionTimer = null;
    let stopVisibleInit = null;
    let appAlive = true;
    const MAX_SIDE_RATIO_SUM = 0.68;
    const leftRatio = ref(0.28);
    const selectedRatio = ref(0.19);
    let activeSplitCleanup = null;

    function restoreOutput() {
      const saved = props.node.properties || {};
      outputSnapshot.value = saved.eagle_danbooru_output || null;
      outputDirty.value = !!saved.eagle_danbooru_output_dirty || outputDraftChanged(props.node, outputSnapshot.value);
      outputFormat.value = ["tags", "sdxl_prompt", "anima_prompt"].includes(saved.eagle_danbooru_output_format)
        ? saved.eagle_danbooru_output_format : "anima_prompt";
      outputOpen.value = saved.eagle_danbooru_output_open ?? !!outputSnapshot.value;
    }
    restoreOutput();
    props.node._dbsRestoreOutput = restoreOutput;
    props.node._dbsReceiveOutput = snapshot => {
      outputSnapshot.value = snapshot;
      outputDirty.value = !!props.node.properties.eagle_danbooru_output_dirty;
      outputCopyStatus.value = "";
      outputOpen.value = true;
      props.node.properties.eagle_danbooru_output_open = true;
    };
    function saveOutputView() {
      props.node.properties ||= {};
      props.node.properties.eagle_danbooru_output_format = outputFormat.value;
      props.node.properties.eagle_danbooru_output_open = outputOpen.value;
      props.node.graph?.change?.();
    }
    async function copyOutput() {
      try {
        await navigator.clipboard.writeText(outputSnapshot.value?.[outputFormat.value] || "");
        outputCopyStatus.value = "已复制";
      } catch (_) { outputCopyStatus.value = "请选中文本复制"; }
    }

    props.node._dbsReceiveReverse = result => { reverseResult.value = result; };
    props.node._dbsReceiveAnnotation = result => {
      readSharedDanbooruJson.invalidate("/danbooru_search/library");
      readSharedDanbooruJson("/danbooru_search/library").then(applyLibraryInfo).catch(() => {});
      if (result?.status === "error") {
        enrichmentStatus.value = `中文注释失败：${result.error || "模型未返回有效结果"}`;
      } else if (result?.status === "approved" || result?.status === "cached") {
        enrichmentStatus.value = result.status === "cached"
          ? `已回读 ${result.cached || result.readback_names?.length || 0} 条本地中文注释，无需重复调用模型`
          : `已添加 ${result.applied || 0} 条中文注释；已回读 ${result.cached || 0} 条；跳过 ${result.skipped || 0} 条`;
        const names = result.readback_names || result.applied_names || result.reused_names || [];
        if (names.length) void refreshAppliedTranslations(names);
      } else if (result?.status === "empty") {
        enrichmentStatus.value = "所选标签已有注释或不在本地词库中";
      }
    };
    if (props.node._dbsReverseResult) reverseResult.value = props.node._dbsReverseResult;

    function validReverseScopes(value) {
      if (!Array.isArray(value)) return [...DEFAULT_REVERSE_SCOPES];
      return REVERSE_SCOPES.filter(item => value.includes(item.key)).map(item => item.key);
    }

    function restoreSplitLayout() {
      const savedSplit = props.node.properties?.eagle_danbooru_split_layout || {};
      let restoredLeft = Math.max(0.18, Math.min(0.45, Number(savedSplit.left_ratio) || 0.28));
      let restoredSelected = Math.max(0.14, Math.min(0.36, Number(savedSplit.selected_ratio) || 0.19));
      if (restoredLeft + restoredSelected > MAX_SIDE_RATIO_SUM) {
        restoredSelected = Math.max(0.14, MAX_SIDE_RATIO_SUM - restoredLeft);
        restoredLeft = Math.max(0.18, Math.min(restoredLeft, MAX_SIDE_RATIO_SUM - restoredSelected));
      }
      leftRatio.value = restoredLeft;
      selectedRatio.value = restoredSelected;
    }
    restoreSplitLayout();

    function persistSplitLayout(commit = false) {
      props.node.properties ||= {};
      props.node.properties.eagle_danbooru_split_layout = {
        version: 1,
        left_ratio: Number(leftRatio.value.toFixed(5)),
        selected_ratio: Number(selectedRatio.value.toFixed(5)),
      };
      props.node.setDirtyCanvas?.(true, true);
      if (commit) props.node.graph?.change?.();
    }

    function stopSplitDrag() { activeSplitCleanup?.(); }

    function beginColumnResize(event, ratioRef, invert = false) {
      if (event.pointerType !== "touch" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stopSplitDrag();
      const target = event.currentTarget;
      const layout = target?.parentElement;
      const rect = layout?.getBoundingClientRect?.();
      if (!target || !rect || rect.width < 1) return;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startPixels = ratioRef.value * rect.width;
      const oldCursor = document.body.style.cursor;
      const oldUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      target.setPointerCapture?.(pointerId);
      const move = moveEvent => {
        if (moveEvent.pointerId !== pointerId) return;
        moveEvent.preventDefault();
        const width = Math.max(1, layout.getBoundingClientRect().width);
        let delta = moveEvent.clientX - startX;
        if (invert) delta = -delta;
        const next = (startPixels + delta) / width;
        if (ratioRef === leftRatio) {
          leftRatio.value = Math.max(0.18, Math.min(0.45, MAX_SIDE_RATIO_SUM - selectedRatio.value, next));
        } else {
          selectedRatio.value = Math.max(0.14, Math.min(0.36, MAX_SIDE_RATIO_SUM - leftRatio.value, next));
        }
        persistSplitLayout(false);
      };
      const finish = finishEvent => {
        if (finishEvent?.pointerId != null && finishEvent.pointerId !== pointerId) return;
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", finish);
        target.removeEventListener("pointercancel", finish);
        target.removeEventListener("lostpointercapture", finish);
        if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
        document.body.style.cursor = oldCursor;
        document.body.style.userSelect = oldUserSelect;
        if (activeSplitCleanup === finish) activeSplitCleanup = null;
        persistSplitLayout(true);
      };
      activeSplitCleanup = finish;
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", finish);
      target.addEventListener("pointercancel", finish);
      target.addEventListener("lostpointercapture", finish);
    }

    const beginLeftResize = event => beginColumnResize(event, leftRatio, false);
    const beginSelectedResize = event => beginColumnResize(event, selectedRatio, true);
    props.node._dbsStopSplitDrag = stopSplitDrag;
    props.node._dbsRestoreSplitLayout = restoreSplitLayout;

    const contentLevelLabels = ["SFW 安全", "SFW 轻微", "NSFW 成人", "NSFW 明确"];

    function chooseTask(mode) {
      if (!["tags", "reverse", "gacha"].includes(mode)) return;
      taskMode.value = mode;
      props.node.properties ||= {};
      props.node.properties.eagle_danbooru_task = mode;
      props.node.graph?.change?.();
    }
    function restoreTask() {
      const saved = props.node.properties?.eagle_danbooru_task;
      taskMode.value = ["tags", "reverse", "gacha"].includes(saved) ? saved
        : reverseEnabled.value ? "reverse" : autoGacha.value ? "gacha" : "tags";
    }

    function protectNativeEditing(event) {
      if (!shouldProtectDanbooruEditing(event, appElement.value)) return;
      // Nodes 2.0 may route Delete from an input to its graph-wide node
      // shortcut. Keep the browser's default text deletion, while preventing
      // the key from reaching ComfyUI's capture/bubble graph handlers.
      event.stopImmediatePropagation?.();
      event.stopPropagation();
    }

    function inputConnected(name) {
      const input = (props.node?.inputs || []).find(item => item?.name === name);
      return !!input && (input.link != null || (Array.isArray(input.links) && input.links.length > 0));
    }

    function addOutputTags(items, defaults = {}) {
      selectedOutputTags.value = mergeTagItems(selectedOutputTags.value, items, defaults);
      syncSelection();
    }

    function addSearchOutput(items) {
      addOutputTags(items, { source: "semantic", kind: "semantic" });
    }

    function searchGallery(items) {
      const value = (items || []).map(item => item.tag).filter(Boolean).join(" ");
      if (!value) return;
      if (selectedGalleryTags.value === value) {
        selectedGalleryTags.value = "";
        setTimeout(() => { selectedGalleryTags.value = value; }, 0);
      } else {
        selectedGalleryTags.value = value;
      }
    }

    function onGallerySelectionChange(selections) {
      selectedPosts.value = selections;
      syncSelection();
    }

    function removeSelection(id) {
      selectedPosts.value = selectedPosts.value.filter(p => String(p.id) !== String(id));
      syncSelection();
    }

    function clearSelection() {
      selectedPosts.value = [];
      syncSelection();
    }

    function updateOutputTags(items) {
      selectedOutputTags.value = (items || []).map(item => normalizeTagItem(item)).filter(Boolean);
      syncSelection();
    }

    function applyApprovedMetadata() {
      let changed = false;
      const next = selectedOutputTags.value.map(item => {
        const meta = approvedMetadataCache[item.tag];
        if (!meta || typeof meta !== "object") return item;
        const patch = {};
        // Old workflow items have no manual marker: treat an already-specific
        // purpose or nonempty translation as potentially hand-edited.
        if (!item.kind_manual && ["general", "semantic", "detail", "manual"].includes(item.kind) &&
            meta.kind && meta.kind !== item.kind) patch.kind = meta.kind;
        if (!item.translation_manual && meta.cn_name && meta.cn_name !== item.translation &&
            (!item.translation || ["model", "catalog"].includes(item.annotation_source))) patch.translation = meta.cn_name;
        if (!item.translation_manual || (meta.translation_manual && meta.cn_name === item.translation)) {
          for (const key of ANNOTATION_FIELDS) if (meta[key] !== undefined && meta[key] !== item[key]) patch[key] = meta[key];
          if (meta.translation_manual && meta.cn_name === (patch.translation || item.translation)) patch.translation_manual = true;
        }
        if (Array.isArray(meta.facets) && JSON.stringify(meta.facets) !== JSON.stringify(item.facets || [])) patch.facets = meta.facets.slice();
        if (meta.facet_labels && JSON.stringify(meta.facet_labels) !== JSON.stringify(item.facet_labels || {})) patch.facet_labels = { ...meta.facet_labels };
        if (meta.rating && meta.rating !== item.rating) patch.rating = meta.rating;
        const nsfw = normalizeNsfwTriState(meta.nsfw);
        if (nsfw !== item.nsfw) patch.nsfw = nsfw;
        if (!Object.keys(patch).length) return item;
        changed = true;
        return { ...item, ...patch };
      });
      if (changed) {
        selectedOutputTags.value = next;
        syncSelection();
        enrichmentStatus.value = "已回读词库中的中文注释与标签分类";
      }
    }

    function refreshApprovedTags() {
      const tags = selectedOutputTags.value.map(item => item.tag).filter(Boolean);
      if (!tags.length) return;
      enrichmentStatus.value = `回读 ${tags.length} 个标签的词库注释…`;
      requestTranslations(tags, true);
    }

    async function readbackSelectedAnnotations(tags) {
      const versions = new Map();
      for (const tag of tags) {
        // Invalidate both displayed values and in-flight memoized translations:
        // an older response must not undo a freshly adopted local annotation.
        delete translationCache[tag];
        delete approvedMetadataCache[tag];
        _pendingTranslate.delete(tag);
        const version = (translationVersions.get(tag) || 0) + 1;
        translationVersions.set(tag, version);
        versions.set(tag, version);
      }
      const response = await fetch("/danbooru_search/translate_tags_batch", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags }),
      });
      const data = await readJsonResponse(response, "中文注释回读接口");
      if (!response.ok || !data.success) throw new Error(data.error || "回读失败");
      const fresh = new Set();
      for (const tag of tags) {
        if (versions.get(tag) !== translationVersions.get(tag)) continue;
        fresh.add(tag);
        translationCache[tag] = typeof data.translations?.[tag] === "string" ? data.translations[tag] : "";
        if (data.metadata?.[tag] && typeof data.metadata[tag] === "object") approvedMetadataCache[tag] = data.metadata[tag];
      }
      selectedOutputTags.value = selectedOutputTags.value.map(item => {
        const label = fresh.has(item.tag) && data.translations?.[item.tag];
        return label && !item.translation_manual ? { ...item, translation: label } : item;
      });
      syncSelection();
      const missing = tags.filter(tag => !String(data.translations?.[tag] || "").trim());
      return { missing, read: tags.length - missing.length };
    }

    async function refreshAppliedTranslations(names) {
      const applied = new Set(names.map(name => String(name).toLowerCase()));
      const tags = selectedOutputTags.value.map(item => item.tag)
        .filter(tag => applied.has(String(tag).trim().toLowerCase().replace(/\s+/g, "_")));
      if (!tags.length) return;
      try {
        await readbackSelectedAnnotations(tags);
      } catch (error) {
        enrichmentStatus.value += `；回读失败：${error.message}`;
      }
    }

    async function saveTranslation(item) {
      const name = String(item?.tag || "").trim();
      const label = String(item?.translation || "").trim();
      if (!name || !label) { enrichmentStatus.value = "先输入标签和中文译名"; return; }
      try {
        const response = await fetch("/danbooru_search/library", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "edit_translation", name, cn_name: label }),
        });
        const data = await readJsonResponse(response, "词库译名保存接口");
        if (!response.ok || !data.success) throw new Error(data.error || "保存失败");
        selectedOutputTags.value = selectedOutputTags.value.map(tag =>
          tag.tag === name ? { ...tag, translation: label, translation_manual: true } : tag);
        translationCache[name] = label;
        readSharedDanbooruJson.invalidate("/danbooru_search/library");
        readSharedDanbooruJson("/danbooru_search/library").then(applyLibraryInfo).catch(() => {});
        syncSelection();
        requestTranslations([name], true);
        enrichmentStatus.value = `已将 ${name} 的中文注释保存到词库`;
      } catch (error) {
        enrichmentStatus.value = `词库保存失败：${error.message}`;
      }
    }

    watch(approvedMetadataCache, applyApprovedMetadata, { deep: true });

    async function drawGacha() {
      if (!(gachaBackendVersion.value >= 2)) { gachaStatus.value = gachaCompatibilityMessage(); return; }
      if (gachaLoading.value) return;
      gachaLoading.value = true;
      gachaStatus.value = "";
      try {
        const currentContext = selectedOutputTags.value
          .filter(item => item.enabled !== false && !isGachaItem(item))
          .map(item => item.tag).join(", ");
        const response = await fetch("/danbooru_search/gacha", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            node_id: String(props.node.id),
            character_tags: currentContext,
            selected_tags: selectedOutputTags.value,
            selections: selectedPosts.value,
            ...gachaRequest(gachaConfig.value),
            gacha_context: gachaContext.value,
            gacha_content_level: gachaContentLevel.value,
            gacha_holding_mode: gachaHoldingMode.value,
            gacha_excluded_tags: gachaExcludedTags.value,
          }),
        });
        const raw = await response.text();
        let data;
        try {
          data = JSON.parse(raw);
        } catch (_) {
          throw new Error("服务返回了非 JSON 内容：" + (raw || "空响应").slice(0, 180));
        }
        if (!response.ok || !data.success) throw new Error(data.error || ("HTTP " + response.status));
        if (Number(data.gacha_controls_version) !== 2) throw new Error("抽卡接口尚未加载新版用途开关；请正常重启 ComfyUI 后按 Ctrl+F5 刷新。");
        lastGachaCard.value = data.name || "新组合";
        const kept = keepGachaTags(selectedOutputTags.value, data.replaced_tags);
        selectedOutputTags.value = mergeTagItems(kept, data.tags || [], { source: "gacha" });
        const providerLabels = { database: "本地 SQLite 标签库", danbooru_random: "Danbooru 在线共现", gallery: "已选画廊标签组合", rules: "旧版规则卡" };
        const sourceLabels = { sqlite: "SQLite 数据库", csv: "随附 CSV 回退", parquet: "Parquet 回退" };
        const source = sourceLabels[data.data_source] ? ` · 来源：${sourceLabels[data.data_source]}` : "";
        gachaStatus.value = data.warning ? data.warning + source : (providerLabels[data.provider] || "生成式模型智能编排") + source;
        syncSelection();
      } catch (error) {
        gachaStatus.value = "抽卡失败：" + error.message;
      } finally {
        gachaLoading.value = false;
      }
    }

    function clearGacha() {
      selectedOutputTags.value = selectedOutputTags.value.filter(item => !isGachaItem(item));
      lastGachaCard.value = "";
      gachaStatus.value = "";
      syncSelection();
    }

    async function requestModelRelease() {
      if (!inputConnected("local_model")) {
        gachaStatus.value = "此按钮仅卸载已连接的 local_model；CLIP 和 API 模型不在此处卸载。";
        return;
      }
      pauseReviewAutoQueue(app);
      modelReleaseRequest.value = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      syncSelection();
      try {
        await queueNodeTask(app, props.node);
        modelReleaseRequest.value = "";
        syncSelection();
        gachaStatus.value = "已提交本地生成模型释放请求；本次节点执行完成后释放显存。";
      } catch (error) {
        gachaStatus.value = "提交释放请求失败：" + error.message;
      }
    }

    async function enrichSelectedTags(items) {
      if (enrichmentBusy.value) return;
      const tags = [...new Set((items || []).filter(item => item.enabled !== false)
        .map(item => String(item.tag || "").trim()).filter(Boolean))].slice(0, 50);
      if (!tags.length) { enrichmentStatus.value = "先框选有效标签"; return; }
      enrichmentBusy.value = true;
      enrichmentStatus.value = `回读 ${tags.length} 个标签的本地中文注释…`;
      let readback;
      try {
        readback = await readbackSelectedAnnotations(tags);
      } catch (error) {
        enrichmentStatus.value = `词库注释回读失败：${error.message}`;
        enrichmentBusy.value = false;
        return;
      }
      const missing = readback.missing;
      if (!missing.length) {
        enrichmentStatus.value = `已回读 ${readback.read} 条本地中文注释，无需重复调用模型`;
        enrichmentBusy.value = false;
        return;
      }
      if (!inputConnected("local_model") && !inputConnected("clip") && !inputConnected("api_config")) {
        enrichmentStatus.value = `已回读 ${readback.read} 条；其余 ${missing.length} 个标签需先连接 local_model、生成型 CLIP（Qwen3-VL等）或 api_config`;
        enrichmentBusy.value = false;
        return;
      }
      const widget = (props.node.widgets || []).find(item => item.name === "selection_data");
      if (!widget) { enrichmentStatus.value = "找不到节点状态，请刷新页面"; enrichmentBusy.value = false; return; }
      let payload;
      try { payload = JSON.parse(widget.value || "{}"); } catch (_) { payload = {}; }
      const request = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        node_id: String(props.node.id),
        batch: missing.length,
        tags: missing,
        auto_apply_translations: true,
      };
      pauseReviewAutoQueue(app);
      payload.selected_tag_enrichment_request = request;
      widget.value = JSON.stringify(payload);
      widget.callback?.(widget.value, widget, props.node);
      props.node.graph?.change?.();
      const submittedStatus = `已回读 ${readback.read} 条；提交其余 ${missing.length} 个标签…`;
      enrichmentStatus.value = submittedStatus;
      try {
        // Queue only this node and its required upstream inputs. Running the
        // whole graph here could unintentionally start an H3 sampler merely
        // because the user asked to classify a few tags.
        await queueNodeTask(app, props.node);
        // queuePrompt has already serialized the submitted prompt. Do not
        // persist an accepted one-shot action in later workflow saves: if the
        // SQLite library is moved or reset, a stale widget request could bill
        // the connected API again on an unrelated future queue.
        try {
          const current = JSON.parse(widget.value || "{}");
          if (current.selected_tag_enrichment_request?.id === request.id) {
            delete current.selected_tag_enrichment_request;
            widget.value = JSON.stringify(current);
            widget.callback?.(widget.value, widget, props.node);
            props.node.graph?.change?.();
          }
        } catch (_) {}
        if (enrichmentStatus.value === submittedStatus) {
          enrichmentStatus.value = `已回读 ${readback.read} 条；已提交 ${missing.length} 个标签，等待模型生成中文注释`;
        }
      } catch (error) {
        // A failed queue submission must not leave a stale one-shot request.
        try {
          const current = JSON.parse(widget.value || "{}");
          if (current.selected_tag_enrichment_request?.id === request.id) {
            delete current.selected_tag_enrichment_request;
            widget.value = JSON.stringify(current);
            widget.callback?.(widget.value, widget, props.node);
          }
        } catch (_) {}
        enrichmentStatus.value = `提交失败：${error.message}`;
      } finally {
        enrichmentBusy.value = false;
      }
    }

    function syncSelection(options = {}) {
      const nodeId = String(props.node.id);
      // Carry this editor version through execution, including the first run.
      // A late result must never mark edits made while it was running as clean.
      const fromExecution = options?.fromExecution === true;
      const draftRevision = fromExecution ? (savedGachaControls().draft_revision || "") : (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`);
      if (outputSnapshot.value && !fromExecution) {
        outputDirty.value = true;
        props.node.properties.eagle_danbooru_output_dirty = true;
      }

      const payload = {
        node_id: nodeId,
        draft_revision: draftRevision,
        selections: selectedPosts.value,
        selected_tags: selectedOutputTags.value,
        gallery_collapsed: galleryCollapsed.value,
        auto_gacha: autoGacha.value,
        reverse_enabled: reverseEnabled.value,
        reverse_scopes: reverseScopes.value,
        ...normalizeGachaConfig(gachaConfig.value),
        gacha_context: gachaContext.value,
        gacha_content_level: gachaContentLevel.value,
        gacha_holding_mode: gachaHoldingMode.value,
        gacha_excluded_tags: gachaExcludedTags.value,
        release_model_after_output: releaseModelAfterOutput.value,
        model_release_request: modelReleaseRequest.value,
      };

      fetch("/danbooru_search/cache_selection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => {});

      const widget = (props.node.widgets || []).find(w => w.name === "selection_data");
      if (widget) {
        let controls = {};
        try { controls = JSON.parse(widget.value || "{}"); } catch (_) { controls = {}; }
        widget.value = JSON.stringify({
          draft_revision: draftRevision,
          selections: selectedPosts.value,
          selected_tags: selectedOutputTags.value,
          gallery_collapsed: galleryCollapsed.value,
          auto_gacha: autoGacha.value,
          reverse_enabled: reverseEnabled.value,
          reverse_scopes: reverseScopes.value,
          ...normalizeGachaConfig(gachaConfig.value),
          gacha_context: gachaContext.value,
          gacha_content_level: gachaContentLevel.value,
          gacha_holding_mode: gachaHoldingMode.value,
          gacha_excluded_tags: gachaExcludedTags.value,
          release_model_after_output: releaseModelAfterOutput.value,
          model_release_request: modelReleaseRequest.value,
          // Settings-panel workflow controls live in the same hidden widget.
          // Preserve them when the editor changes tags or image selections.
          library_enrichment_enabled: !!controls.library_enrichment_enabled,
          library_enrichment_batch: libraryBatchSize(controls.library_enrichment_batch),
          library_background_auto_approve: true,
          ...(controls.selected_tag_enrichment_request && typeof controls.selected_tag_enrichment_request === "object"
            ? { selected_tag_enrichment_request: controls.selected_tag_enrichment_request } : {}),
          ...(controls.library_fill_request && typeof controls.library_fill_request === "object"
            ? { library_fill_request: controls.library_fill_request } : {}),
          ...(controls.library_background_request && typeof controls.library_background_request === "object"
            ? { library_background_request: controls.library_background_request } : {}),
        });
        if (typeof widget.callback === "function") widget.callback(widget.value, widget, props.node);
        if (props.node.graph) {
          props.node.graph.change?.();
          props.node.graph.setDirtyCanvas(true, true);
        }
      }
    }

    function restoreSelection() {
      ensureGachaHistory();
      const nodeId = String(props.node.id);
      let workflowPayload = null;

      // 服务端缓存重启后会丢失，先从工作流隐藏 widget 恢复。
      try {
        const widget = (props.node.widgets || []).find(w => w.name === "selection_data");
        const saved = JSON.parse(widget?.value || "{}");
        // An empty new-node object is authoritative too. A reused numeric
        // node ID must not import another workflow's previous configuration.
        if (widget && saved && typeof saved === "object" && !Array.isArray(saved)) workflowPayload = saved;
        if (Array.isArray(saved.selections)) selectedPosts.value = saved.selections;
        if (Array.isArray(saved.selected_tags)) selectedOutputTags.value = saved.selected_tags.map(item => normalizeTagItem(item)).filter(Boolean);
        applyApprovedMetadata();
        galleryCollapsed.value = !!saved.gallery_collapsed;
        autoGacha.value = !!saved.auto_gacha;
        reverseEnabled.value = !!saved.reverse_enabled;
        reverseScopes.value = validReverseScopes(saved.reverse_scopes);
        if (autoGacha.value) selectedOutputTags.value = keepGachaTags(selectedOutputTags.value);
        gachaConfig.value = normalizeGachaConfig(saved, gachaDefaults);
        releaseModelAfterOutput.value = !!saved.release_model_after_output;
        modelReleaseRequest.value = saved.model_release_request || "";
        restoreTask();
      } catch (_) {
        // 旧工作流值损坏时忽略，仍继续尝试服务端缓存。
      }

      // 工作流内的值必须优先于按 node_id 保存的进程内缓存。不同工作流可以
      // 复用相同节点编号；如果让缓存覆盖，切换工作流时就会串到另一份状态。
      if (workflowPayload) {
        fetch("/danbooru_search/cache_selection", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            node_id: nodeId,
            selections: selectedPosts.value,
            selected_tags: selectedOutputTags.value,
            gallery_collapsed: galleryCollapsed.value,
            auto_gacha: autoGacha.value,
            reverse_enabled: reverseEnabled.value,
            reverse_scopes: reverseScopes.value,
            ...normalizeGachaConfig(gachaConfig.value),
            gacha_context: gachaContext.value,
            gacha_content_level: gachaContentLevel.value,
            gacha_holding_mode: gachaHoldingMode.value,
            gacha_excluded_tags: gachaExcludedTags.value,
            release_model_after_output: releaseModelAfterOutput.value,
            model_release_request: modelReleaseRequest.value,
          }),
        }).catch(() => {});
        return;
      }

      fetch("/danbooru_search/cache_selection?node_id=" + encodeURIComponent(nodeId))
        .then(r => readJsonResponse(r, "节点状态缓存接口"))
        .then(data => {
          if (data.success && data.found !== false) {
            if (Array.isArray(data.selections)) selectedPosts.value = data.selections;
            if (Array.isArray(data.selected_tags)) selectedOutputTags.value = data.selected_tags.map(item => normalizeTagItem(item)).filter(Boolean);
            applyApprovedMetadata();
            galleryCollapsed.value = !!data.gallery_collapsed;
            if (typeof data.auto_gacha === "boolean") autoGacha.value = data.auto_gacha;
            if (typeof data.reverse_enabled === "boolean") reverseEnabled.value = data.reverse_enabled;
            reverseScopes.value = validReverseScopes(data.reverse_scopes);
            if (autoGacha.value) selectedOutputTags.value = keepGachaTags(selectedOutputTags.value);
            gachaConfig.value = normalizeGachaConfig(data, gachaDefaults);
            if (typeof data.gacha_context === "string") gachaContext.value = data.gacha_context;
            if (Number.isFinite(Number(data.gacha_content_level))) gachaContentLevel.value = Math.max(0, Math.min(3, Number(data.gacha_content_level)));
            if (["none", "daily", "weapon", "any"].includes(data.gacha_holding_mode)) gachaHoldingMode.value = data.gacha_holding_mode;
            if (typeof data.gacha_excluded_tags === "string") gachaExcludedTags.value = data.gacha_excluded_tags;
            if (typeof data.release_model_after_output === "boolean") releaseModelAfterOutput.value = data.release_model_after_output;
            if (typeof data.model_release_request === "string") modelReleaseRequest.value = data.model_release_request;
            restoreTask();
          }
        })
        .catch(() => {});
    }

    props.node._eagleRestoreUiState = restoreSelection;

    onMounted(() => {
      window.addEventListener("keydown", protectNativeEditing, true);
      stopVisibleInit=loadGalleryWhenVisible(appElement.value,async ()=>{
      try {
        const [data, libraryData] = await Promise.all([
          readSharedDanbooruJson("/danbooru_search/settings"),
          readSharedDanbooruJson("/danbooru_search/library"),
        ]);
        if (!appAlive) return;
        gachaBackendVersion.value = Number(data.capabilities?.gacha_controls_version) || 0;
        if (data.success && data.settings) {
          applyDanbooruUiSettings(data.settings);
          let saved = {};
          try { saved = JSON.parse((props.node.widgets || []).find(w => w.name === "selection_data")?.value || "{}"); } catch (_) {}
          gachaDefaults = data.settings;
          gachaModelsEnabled.value = data.settings.enable_model_calls === true;
          gachaConfig.value = normalizeGachaConfig(saved, gachaDefaults);
          persistGachaControls();
        }
        applyLibraryInfo(libraryData);
        if (libraryData.success && Object.hasOwn(libraryData, "background") && !props.node._dbsLibraryBackgroundExpected) {
          setLibraryBackground(props.node, libraryData.background, {confirmed:true});
        }
        if (libraryData.success) libraryBootstrap.value = libraryData.bootstrap || null;
      } catch (_) {
        gachaBackendVersion.value = 0;
        // 设置读取失败不阻断节点加载，使用模块内默认值。
      }
      });
      restoreSelectionTimer = setTimeout(() => {
        restoreSelectionTimer = null;
        restoreSelection();
      }, 500);
    });

    onBeforeUnmount(() => {
      appAlive = false;
      if (props.node._dbsReceiveLibraryBadge === receiveLibraryBadge) delete props.node._dbsReceiveLibraryBadge;
      stopSplitDrag();
      stopVisibleInit?.();
      clearTimeout(restoreSelectionTimer);
      restoreSelectionTimer = null;
      if (props.node._dbsStopSplitDrag === stopSplitDrag) delete props.node._dbsStopSplitDrag;
      if (props.node._dbsRestoreSplitLayout === restoreSplitLayout) delete props.node._dbsRestoreSplitLayout;
      window.removeEventListener("keydown", protectNativeEditing, true);
      if (props.node._eagleRestoreUiState === restoreSelection) {
        delete props.node._eagleRestoreUiState;
      }
      delete props.node._dbsReceiveReverse;
      delete props.node._dbsReceiveGacha;
      delete props.node._dbsReceiveAnnotation;
      delete props.node._dbsReceiveOutput;
      delete props.node._dbsRestoreOutput;
    });

    return () => {
      // Keep blank-space and node-title right-clicks available to ComfyUI.
      // Only tag chips and image cards consume their own context-menu event.
      return h("div", { class: "dbs-root", ref: appElement }, [
        h("nav", { class: "dbs-task-bar", "aria-label": "Danbooru 任务" }, [
          ...[["tags", "找标签"], ["reverse", "参考图反推"], ["gacha", "随机搭配"]].map(([key, label]) =>
            h("button", { class: ["dbs-btn dbs-task-tab", taskMode.value === key ? "primary" : ""],
              "data-task": key, "aria-pressed": taskMode.value === key, onClick: () => chooseTask(key) }, label)),
          h("span", { class: "dbs-task-spacer" }),
          h("span", { class: ["dbs-task-state", reverseEnabled.value ? "enabled" : ""] }, `反推：${reverseEnabled.value ? "已启用" : "关闭"}`),
          h("span", { class: ["dbs-task-state", autoGacha.value ? "enabled" : ""] }, `自动换卡：${autoGacha.value ? "已启用" : "关闭"}`),
          h("button", { class: "dbs-btn small dbs-annotation-status", onClick: () => { settingsTab.value = "data"; settingsOpen.value = true; },
            title: `已生效 ${librarySummary.approved} 条注释 · 更新 ${annotationDate(librarySummary.updatedAt)}` },
            backgroundBadge.value ? `中文注释 · ${backgroundBadge.value}` : "中文注释 · 管理"),
        ]),
        h("div", { class: ["dbs-preview-bar", galleryCollapsed.value ? "collapsed" : ""] }, [
          h(TagEditor, {
            tags: selectedOutputTags.value,
            collapsed: galleryCollapsed.value,
            onChange: updateOutputTags,
            onAdd: items => addOutputTags(items, { source: "manual", kind: "manual" }),
            onToggleCollapse: () => { chooseTask("tags"); galleryCollapsed.value = !galleryCollapsed.value; syncSelection(); },
            onGacha: drawGacha,
            onClearGacha: clearGacha,
            onOpenSettings: () => { settingsTab.value = "general"; settingsOpen.value = true; },
            gachaName: lastGachaCard.value,
            gachaLoading: gachaLoading.value,
            gachaBackendReady: gachaBackendVersion.value >= 2,
            gachaCompatibilityMessage: gachaCompatibilityMessage(),
            autoGacha: autoGacha.value,
            reverseEnabled: reverseEnabled.value,
            onReverseToggle: value => {
              reverseEnabled.value = value;
              if (!value) reverseResult.value = null;
              syncSelection();
            },
            onAutoGacha: value => {
              if (value && !(gachaBackendVersion.value >= 2)) { gachaStatus.value = gachaCompatibilityMessage(); return; }
              autoGacha.value = value;
              if (value) {
                selectedOutputTags.value = keepGachaTags(selectedOutputTags.value);
                lastGachaCard.value = "";
                gachaStatus.value = "已启用：每次执行根据 character_tags 动态生成，界面不显示过期抽卡标签";
              }
              syncSelection();
            },
            onClearAll: () => { selectedOutputTags.value = []; lastGachaCard.value = ""; gachaStatus.value = ""; syncSelection(); },
            onEnrichSelected: enrichSelectedTags,
            enrichmentBusy: enrichmentBusy.value,
            enrichmentStatus: enrichmentStatus.value,
            onRefreshApproved: refreshApprovedTags,
            onSaveTranslation: saveTranslation,
          }),
        ]),

        h("section", { class: "dbs-output" }, [
          h("div", { class: "dbs-output-head" }, [
            h("button", { class: "dbs-btn small", onClick: () => { outputOpen.value = !outputOpen.value; saveOutputView(); } },
              `${outputOpen.value ? "▾" : "▸"} 实际输出（最近执行）`),
            h("span", { class: "dbs-output-status" }, outputSnapshot.value
              ? outputDirty.value ? "编辑已修改 · 下次执行后更新" : `${outputSnapshot.value.tag_count || 0} 个标签 · ${outputSnapshot.value.selected_image_count || 0} 张选图`
              : "执行后显示下游收到的完整提示词"),
            ...[["tags", "Tags"], ["sdxl_prompt", "SDXL"], ["anima_prompt", "Anima"]].map(([key, label]) =>
              h("button", { class: ["dbs-btn small", outputFormat.value === key ? "primary" : ""], "data-format": key,
                onClick: () => { outputFormat.value = key; outputCopyStatus.value = ""; saveOutputView(); } }, label)),
            h("button", { class: "dbs-btn small dbs-output-copy", disabled: !outputSnapshot.value,
              onClick: copyOutput }, outputCopyStatus.value || "复制全部"),
          ]),
          outputOpen.value && outputSnapshot.value ? h("div", { class: "dbs-output-body" }, [
            h("textarea", { class: "dbs-output-text", readonly: true, value: outputSnapshot.value[outputFormat.value] || "",
              "aria-label": "最近执行的实际提示词输出", spellcheck: false }),
            h("small", { title: (outputSnapshot.value.tag_sources || []).map(item =>
              `${item.tag}: ${(item.sources || []).map(source => TAG_SOURCE_LABELS[source] || source).join("、")}`).join("\n") },
              `执行时间：${outputSnapshot.value.generated_at || "未知"} · 悬停查看标签来源；保存工作流可保留本次结果`),
          ]) : null,
        ]),

        h("div", { class: "dbs-reverse-panel dbs-workspace-reverse", style: { display: taskMode.value === "reverse" ? "block" : "none" } }, [
          h("p", { class: "dbs-workspace-hint" }, reverseEnabled.value
            ? "运行工作流时按所选范围识别参考图或转换中文描述。角色输入保留为约束。"
            : "先选择反推范围，再勾选上方“启用反推”。仅切换到此页不会调用模型。"),
          h("div", { class: "dbs-reverse-scopes" }, [
            h("strong", {}, "反推范围"),
            ...REVERSE_SCOPES.map(item => h("label", { key: item.key }, [
              h("input", {
                type: "checkbox", checked: reverseScopes.value.includes(item.key),
                onChange: event => {
                  reverseScopes.value = event.target.checked
                    ? [...reverseScopes.value, item.key]
                    : reverseScopes.value.filter(key => key !== item.key);
                  syncSelection();
                },
              }),
              item.label,
            ])),
          ]),
          h("div", { class: "dbs-reverse-hint" }, inputConnected("reference_image")
            ? "执行时读取参考图；需连接有图像能力的 local_model、生成型 CLIP（Qwen3-VL等）或 api_config。优先级 local_model > clip > api_config。"
            : "未连接参考图：只转换 character_tags 中的中文描述；需连接 local_model、生成型 CLIP（Qwen3-VL等）或 api_config。优先级 local_model > clip > api_config。"),
          h("div", { class: "dbs-reverse-hint" }, "英文 tag 中文注释：将标签加入上方列表并框选，点“一键添加中文注释”；译名可在标签详情里修订并保存到词库。"),
          reverseResult.value ? h("div", { class: ["dbs-reverse-result", reverseResult.value.ok ? "" : "error"] }, [
            h("span", {}, reverseResult.value.ok
              ? `已验证 ${(reverseResult.value.tags || []).length} 个标签、${(reverseResult.value.phrases || []).length} 个 Anima 英文短语；未映射 ${(reverseResult.value.unresolved || []).length} 项，拒绝 ${(reverseResult.value.rejected || []).length} 项。`
              : `反推未完成：${reverseResult.value.error || "模型未返回有效结果"}`),
            reverseResult.value.ok && (reverseResult.value.tags || []).length
              ? h("button", { class: "dbs-btn small", onClick: () => addOutputTags(reverseResult.value.tags, { source: "reverse" }) }, "加入上方标签") : null,
            reverseResult.value.ok && (reverseResult.value.tags || []).length
              ? h("span", { title: (reverseResult.value.tags || []).map(item => item.tag).join(", ") },
                  (reverseResult.value.tags || []).slice(0, 12).map(item => displayDanbooruTag(item.tag)).join(", ") + ((reverseResult.value.tags || []).length > 12 ? "…" : "")) : null,
            (reverseResult.value.unresolved || []).length
              ? h("span", { title: reverseResult.value.unresolved.join("；") }, `未映射：${reverseResult.value.unresolved.slice(0, 3).join("；")}`) : null,
          ]) : null,
        ]),

        libraryBootstrap.value && !libraryBootstrap.value.ready ? h("div", { class: "dbs-first-run-banner" }, [
          h("strong", {}, "本地标签库尚未完成首次初始化"),
          h("span", {}, `已保存官方标签 ${libraryBootstrap.value.tag_records || 0} 条；可以继续使用现有词表，也可后台续传完整元数据。`),
          h("button", { class: "dbs-btn primary", onClick: () => { settingsTab.value = "data"; settingsOpen.value = true; } }, "打开首次初始化"),
        ]) : null,

        h("div", { class: "dbs-collapsed-tools dbs-workspace-gacha", style: { display: taskMode.value === "gacha" ? "block" : "none" } }, [
          h("section", { class: "dbs-collapsed-panel dbs-gacha-context" }, [
            h("div", { class: "dbs-collapsed-title" }, "随机搭配 · 当前节点"),
            !(gachaBackendVersion.value >= 2) ? h("p", { class: "dbs-gacha-compatibility", role: "status" }, gachaCompatibilityMessage()) : null,
            h("p", { class: "dbs-workspace-hint dbs-gacha-flow" }, "角色设置 → 搭配条件 → 抽取与校验 → 输出"),
            h(GachaControls, { modelValue: gachaConfig.value, enableModelCalls: gachaModelsEnabled.value,
              onChange: value => { gachaConfig.value = value; syncSelection(); } }),
            h("p", { class: "dbs-workspace-hint" }, "配置后点击上方“抽取搭配”查看结果，或勾选“每次执行换卡”。"),
            h("textarea", {
              class: "dbs-query-input",
              value: gachaContext.value,
              placeholder: "可选语义要求：补充画风、题材与搭配偏好。仅连接生成式模型时理解自由文本；硬排除请使用下方控件。",
              onInput: e => { gachaContext.value = e.target.value; },
              onChange: syncSelection,
            }),
            h("div", { class: "dbs-runtime-constraints" }, [
              h("label", { class: "dbs-runtime-field" }, [
                h("span", {}, `内容尺度 · ${contentLevelLabels[gachaContentLevel.value]}`),
                h("input", {
                  type: "range", min: 0, max: 3, step: 1, value: gachaContentLevel.value,
                  onInput: e => { gachaContentLevel.value = Number(e.target.value); }, onChange: syncSelection,
                }),
              ]),
              h("label", { class: "dbs-runtime-field" }, [
                h("span", {}, "手持物品"),
                h("select", { value: gachaHoldingMode.value, onChange: e => { gachaHoldingMode.value = e.target.value; syncSelection(); } }, [
                  h("option", { value: "none" }, "不增加持物"),
                  h("option", { value: "daily" }, "仅生活道具"),
                  h("option", { value: "weapon" }, "仅武器"),
                  h("option", { value: "any" }, "不限（按搭配）"),
                ]),
              ]),
              h("div", { class: "dbs-runtime-field grow" }, [
                h("span", {}, "硬排除标签 / 通配符"),
                h(ExclusionInput, { modelValue: gachaExcludedTags.value,
                  onChange: value => { gachaExcludedTags.value = value; syncSelection(); } }),
              ]),
            ]),
            h("div", { class: "dbs-runtime-model" }, [
              h("label", {}, [h("input", {
                type: "checkbox", checked: releaseModelAfterOutput.value,
                onChange: e => { releaseModelAfterOutput.value = e.target.checked; syncSelection(); },
              }), " 输出后自动卸载本地 LLM"]),
              h("button", { class: "dbs-btn danger small", onClick: requestModelRelease }, "立即卸载本地 LLM"),
              h("span", { class: "dbs-settings-note" }, inputConnected("reference_image")
                ? "参考图已连接：VLM 会读取图像；纯文本模型只读取角色提示词。"
                : "可连接 reference_image；图像会从 image_passthrough 原样输出。"),
            ]),
            h(TagCategoryManager, { tags: selectedOutputTags.value, onChange: updateOutputTags }),
            h("div", { class: "dbs-settings-note" }, "角色默认固定；启用角色变化后只替换实际生成的特征，手工固定标签保留。内容尺度、持物和排除条件始终生效。"),
            gachaStatus.value ? h("div", { class: ["dbs-gacha-status", gachaStatus.value.startsWith("抽卡失败") ? "error" : ""] }, gachaStatus.value) : null,
          ]),
        ]),
        h("div", { class: ["dbs-layout", galleryCollapsed.value ? "gallery-hidden" : ""],
          style: { display: taskMode.value === "tags" ? "flex" : "none" } }, [
          h("div", {
            class: "dbs-left",
            style: { flex: `0 0 ${leftRatio.value * 100}%` },
          }, [
            h(TagSearchPanel, {
              onAddOutput: addSearchOutput,
              onSearchGallery: searchGallery,
            }),
          ]),

          h("div", {
            class: "dbs-column-splitter",
            role: "separator",
            tabindex: 0,
            "aria-orientation": "vertical",
            "aria-label": "调整标签搜索与图库宽度",
            onPointerdown: beginLeftResize,
            onKeydown: event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              leftRatio.value = Math.max(0.18, Math.min(0.45, MAX_SIDE_RATIO_SUM - selectedRatio.value, leftRatio.value + (event.key === "ArrowRight" ? 0.02 : -0.02)));
              persistSplitLayout(true);
            },
          }),

          h("div", { class: "dbs-right" }, [
            h(GalleryPanel, {
              initialTags: selectedGalleryTags.value,
              initialSelections: selectedPosts.value,
              onSelectionChange: onGallerySelectionChange,
              onAddTags: items => addOutputTags(items, { source: "detail", kind: "detail" }),
            }),
          ]),

          h("div", {
            class: "dbs-column-splitter",
            role: "separator",
            tabindex: 0,
            "aria-orientation": "vertical",
            "aria-label": "调整图库与已选内容宽度",
            onPointerdown: beginSelectedResize,
            onKeydown: event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              selectedRatio.value = Math.max(0.14, Math.min(0.36, MAX_SIDE_RATIO_SUM - leftRatio.value, selectedRatio.value + (event.key === "ArrowLeft" ? 0.02 : -0.02)));
              persistSplitLayout(true);
            },
          }),

          h("div", {
            class: "dbs-selected-side",
            style: { flex: `0 0 ${selectedRatio.value * 100}%` },
          }, [
            h(SelectionBar, { selections: selectedPosts.value, onRemove: removeSelection, onClear: clearSelection }),
          ]),
        ]),

        settingsOpen.value
          ? h(SettingsDialog, {
              visible: true,
              initialTab: settingsTab.value,
              node: props.node,
              onClose: () => { settingsOpen.value = false; },
              onSaved: value => { applyDanbooruUiSettings(value); gachaModelsEnabled.value = value.enable_model_calls === true; },
            })
          : null,
      ]);
    };
  },
};

// ════════════════════════════════════════════════════════════════════════════
// CSS 样式
// ════════════════════════════════════════════════════════════════════════════

const CSS = `
/* ── 根容器 ──────────────────────────────────────────────────────────── */
.dbs-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background: #1a1a1e;
  color: #ddd;
  font-family: sans-serif;
  font-size: 12px;
  overflow: hidden;
}
.dbs-output { flex:0 0 auto; min-width:0; padding:6px 12px; border-bottom:1px solid #364154; background:#171d28; }
.dbs-output-head { display:flex; align-items:center; flex-wrap:wrap; gap:5px; }
.dbs-output-status { flex:1; min-width:140px; color:#9fb4ce; font-size:11px; }
.dbs-output-body { display:flex; flex-direction:column; gap:4px; margin-top:5px; }
.dbs-output-text { width:100%; height:100px; min-height:55px; max-height:190px; resize:vertical; overflow:auto; box-sizing:border-box; background:#0d1017; color:#dbe8ff; border:1px solid #364154; border-radius:5px; padding:7px; font:12px/1.5 monospace; }
.dbs-output-body small { color:#8c98ac; font-size:10px; }
.dbte-annotation-meta { color:#9fb4ce; font-size:10px; line-height:1.5; overflow-wrap:anywhere; padding:3px 0; }
.dbs-task-bar { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:7px 12px; flex:0 0 auto; border-bottom:1px solid #333c4c; background:#171b23; }
.dbs-task-spacer { flex:1; }
.dbs-task-state { font-size:10px; color:#8b94a2; border:1px solid #343b47; border-radius:4px; padding:3px 6px; }
.dbs-task-state.enabled { color:#a9dfb9; border-color:#3d7050; background:#203b29; }
.dbs-workspace-hint { margin:3px 0 10px; color:#a9bbd1; line-height:1.5; }
.dbs-reverse-panel.dbs-workspace-reverse { flex:1 1 0; min-height:0; max-height:none; padding:12px; }
.dbs-layout.gallery-hidden .dbs-right,.dbs-layout.gallery-hidden .dbs-column-splitter { display:none; }
.dbs-layout.gallery-hidden .dbs-left { flex:1 1 0 !important; }

.dbs-preview-bar {
  padding: 8px 12px;
  background: #1e1e22;
  border-bottom: 1px solid #333;
  min-height: 72px;
  max-height: 250px;
  /* 大批量标签必须留在自己的面板内，不能越过分隔线盖住画廊。 */
  overflow: hidden;
  flex-shrink: 0;
}

.dbsb-empty {
  color: #666;
  text-align: center;
  padding: 16px;
  font-size: 11px;
}

.dbsb-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 100%;
}
.dbs-preview-bar.collapsed { flex:0 0 auto; max-height:280px; min-height:0; }
.dbs-reverse-panel { flex:0 0 auto; max-height:145px; overflow-y:auto; padding:6px 12px; border-bottom:1px solid #394659; background:#1a2230; }
.dbs-reverse-scopes { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px; }
.dbs-reverse-scopes label { display:inline-flex; align-items:center; gap:3px; white-space:nowrap; cursor:pointer; }
.dbs-reverse-scopes input { margin:0; }
.dbs-reverse-hint { color:#9fb4ce; margin-top:4px; }
.dbs-reverse-result { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:5px; color:#b7dfc2; }
.dbs-reverse-result.error { color:#ffaaaa; }
.dbs-first-run-banner { display:flex; align-items:center; gap:9px; padding:7px 12px; flex:0 0 auto; border-bottom:1px solid #5b4929; background:#2a2418; color:#d9c59c; }
.dbs-first-run-banner strong { color:#f1d79f; white-space:nowrap; }
.dbs-first-run-banner span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

.dbsb-wrap.vertical { flex-direction: column; align-items: stretch; gap: 8px; height: auto; }
.dbsb-title { font-weight: 700; color: #eee; padding: 4px 2px; }
.dbsb-wrap.vertical .dbsb-list { flex-direction: column; overflow-y: auto; overflow-x: hidden; }
.dbsb-wrap.vertical .dbsb-item { width: auto; height: 58px; display: flex; align-items: center; gap: 8px; padding: 5px; overflow: visible; }
.dbsb-wrap.vertical .dbsb-thumb { width: 48px; height: 48px; border-radius: 4px; }
.dbsb-name { flex: 1; overflow: hidden; text-overflow: ellipsis; color: #bbb; }
.dbsb-wrap.vertical .dbsb-remove { opacity: 1; position: static; margin-left: auto; }

.dbs-selected-side {
  min-width: 130px; padding: 8px; box-sizing: border-box; flex-shrink: 0;
  background: #1e1e22; overflow: hidden;
}

.dbte { display: flex; flex-direction: column; gap: 7px; min-height: 55px; }
.dbte.expanded { min-height: 0; }
.dbte-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.dbte-body { min-width:0; display:block; }
.dbte-body.has-inspector { display:flex; flex-wrap:wrap; gap:8px; align-items:start; }
.dbte-tags-pane { min-width:0; display:flex; flex-direction:column; gap:6px; }
.dbte-body.has-inspector .dbte-tags-pane { flex:1 1 350px; }
.dbte-spacer { flex: 1; min-width: 8px; }
.dbte-auto { display:flex; align-items:center; gap:3px; color:#b9b9c2; white-space:nowrap; }
.dbte-tip { color: #7f8794; font-size: 10px; white-space: nowrap; padding: 0 4px; }
.dbte-add { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.dbte-add .dbs-input-line { margin: 0; min-width: 160px; flex:1; }
.dbte-taxonomy { display:flex; flex-direction:column; gap:5px; padding:5px 6px; background:#15171c; border:1px solid #30343d; border-radius:6px; }
.dbte-major-tabs,.dbte-sub-tabs { display:flex; align-items:center; flex-wrap:wrap; gap:4px; }
.dbte-taxonomy button { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border:1px solid #3e434d; border-radius:999px; background:#24272e; color:#aeb5c1; font-size:10px; cursor:pointer; }
.dbte-taxonomy button:hover { border-color:#6081ae; color:#fff; }
.dbte-taxonomy button.active { border-color:#4b87cb; background:#294b78; color:#fff; }
.dbte-sub-tabs { padding-top:4px; border-top:1px solid #292d35; }
.dbte-sub-tabs button { background:#1c2026; }
.dbte-taxonomy button span { min-width:15px; padding:0 4px; border-radius:8px; background:#101216; color:#8e99a9; text-align:center; }
.dbte-list { position:relative; display:flex; flex-wrap:wrap; align-items:flex-start; align-content:flex-start; gap:5px; max-height:145px; overflow-y:auto; overflow-x:hidden; scrollbar-width:thin; scrollbar-color:#465262 transparent; }
.dbte-list::-webkit-scrollbar { width:6px; }
.dbte-list::-webkit-scrollbar-thumb { background:#465262; border-radius:4px; }
.dbte-empty { color: #666; padding: 6px; }
.dbte-chip { position:relative; display: inline-flex; align-items: center; gap: 4px; min-height:31px; border: 1px solid #466985; background: #203746; border-radius: 5px; padding: 3px 6px; cursor:grab; user-select:none; }
.dbte-chip:active { cursor:grabbing; }
.dbte-chip.dragging { opacity:.28; transform:scale(.96); }
.dbte-chip.drop-target { outline:2px solid #77aaff; outline-offset:2px; }
.dbte-chip.group-selected { outline:2px solid #8fb8ff; outline-offset:1px; box-shadow:0 0 0 2px #17243c inset; }
.dbte-selection-count { color:#9dc0ff; font-size:10px; white-space:nowrap; }
.dbte-marquee { position:absolute; z-index:30; pointer-events:none; border:1px solid #6aa3ff; background:rgba(75,132,225,.2); border-radius:3px; }
.dbte-drag-handle { color:#9aa1ae; font-size:13px; line-height:1; }
.dbte-drag-note { color:#7f8795; font-size:10px; margin-right:auto; }
.dbte-chip.kind-outfit { background:#3b3152; border-color:#775da2; }
.dbte-chip.kind-identity,.dbte-chip.kind-appearance,.dbte-chip.kind-body,.dbte-chip.kind-face { background:#303d4a; border-color:#5a7a9e; }
.dbte-chip.kind-action { background:#264936; border-color:#4c8b69; }
.dbte-chip.kind-expression { background:#4a2f3d; border-color:#985c78; }
.dbte-chip.kind-scene { background:#423b24; border-color:#8e7d3f; }
.dbte-chip.kind-environment { background:#24453f; border-color:#4f8c7f; }
.dbte-chip.kind-composition { background:#263d51; border-color:#4e7898; }
.dbte-chip.kind-lighting { background:#4b3523; border-color:#9b6a3d; }
.dbte-chip.kind-quality { background:#4c294c; border-color:#965696; }
.dbte-chip.kind-semantic { background:#233d55; border-color:#497da5; }
.dbte-chip.kind-detail { background:#24463f; border-color:#4d8c7e; }
.dbte-chip.kind-manual { background:#3c3c43; border-color:#696974; }
.dbte-chip.disabled { opacity:.4; filter:grayscale(1); }
.dbte-text { display:flex; flex-direction:column; min-width:0; line-height:1.15; }
.dbte-name { color:#eee; white-space:nowrap; }
.dbte-cn { color:#a7c7b0; font-size:9px; max-width:150px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dbte-weight-badge { align-self:flex-start; background:#111a; color:#eee; border-radius:3px; padding:1px 3px; font-size:9px; }
.dbte-inspector { box-sizing:border-box; flex:0 1 max(340px,35%); min-width:0; margin-left:auto; display:flex; flex-direction:column; align-items:stretch; gap:6px; padding:7px; background:#111318; border:1px solid #3e4655; border-radius:6px; box-shadow:0 3px 10px #0007; }
.dbte-inspector-close { font-size:15px; line-height:1; }
.dbte-pop-head,.dbte-pop-row { display:flex; align-items:center; gap:7px; }
.dbte-pop-row { flex-wrap:wrap; }
.dbte-pop-head strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; color:#eee; }
.dbte-source { color:#7f8794; font-size:9px; }
.dbte-pop-row label { display:flex; align-items:center; gap:4px; color:#aaa; }
.dbte-pop-row.actions { flex-wrap:wrap; }
.dbte-kind-select { background:#090a0c; color:#eee; border:1px solid #555; border-radius:3px; padding:2px 4px; }
.dbte-translation { display:flex; align-items:center; gap:5px; color:#aaa; }
.dbte-translation input { flex:1; min-width:0; background:#090a0c; color:#eee; border:1px solid #555; border-radius:3px; padding:3px 5px; }
.dbte-toggle,.dbte-remove { border:1px solid #555; border-radius:3px; background:#282b31; color:#ddd; cursor:pointer; padding:2px 5px; }
.dbte-remove { color:#ff8a8a; }
.dbte-kind { color:#aaa; font-size:9px; }
.dbte-weight { min-width:3.6ch; max-width:6ch; background:#090a0c; color:#eee; border:1px solid #555; border-radius:3px; padding:1px 2px; }
.dbs-btn.gacha { background:#5a3f72; border-color:#8d61b3; }
.dbs-btn.danger { color:#ff9a9a; border-color:#704343; }
.dbs-gacha-name { color:#d9b6f2; font-size:10px; }
.dbs-collapsed-tools { flex:1; min-height:0; overflow:auto; display:grid; grid-template-columns:minmax(300px,.9fr) minmax(320px,1.1fr); gap:8px; padding:8px 12px 12px; background:#18181c; }
.dbs-collapsed-panel { min-width:0; min-height:0; overflow:auto; border:1px solid #333743; border-radius:6px; background:#1e1e23; padding:8px; }
.dbs-collapsed-panel .dbs-panel { height:auto; min-height:360px; overflow:visible; }
.dbs-collapsed-panel .dbs-results { min-height:150px; max-height:260px; }
.dbs-collapsed-title { font-weight:700; color:#ddd; margin-bottom:7px; }
.dbs-gacha-context { display:flex; flex-direction:column; gap:7px; }
.dbs-workspace-gacha .dbs-gacha-context { overflow:visible; }
.dbs-gacha-controls { flex:none; min-width:0; }
.dbs-gacha-controls { container-type:inline-size; }
.dbs-gacha-switches,.dbs-gacha-character-switches { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:7px; margin-top:9px; }
.dbs-gacha-switch { display:flex; align-items:center; justify-content:space-between; gap:6px; min-width:0; padding:9px 10px; border:1px solid #3f4653; border-radius:6px; background:#1a1d25; color:#929caa; cursor:pointer; }
.dbs-gacha-switch small { font-size:10px; white-space:nowrap; color:#748092; }
.dbs-gacha-switch.enabled { background:#223f5b; border-color:#4c87be; color:#e0efff; }
.dbs-gacha-switch.enabled small { color:#9acbf4; }
.dbs-gacha-switch:focus-visible { outline:2px solid #83c5ff; outline-offset:2px; }
.dbs-gacha-character { margin-top:10px; border:1px solid #3b4659; border-radius:7px; padding:9px 10px; background:#151c27; }
.dbs-gacha-character-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; color:#c8ddf5; }
.dbs-gacha-character-modes { display:flex; gap:5px; }
@container (max-width:550px) { .dbs-gacha-switches,.dbs-gacha-character-switches { grid-template-columns:repeat(2,minmax(0,1fr)); } }
.dbs-gacha-common { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:9px; }
.dbs-gacha-control { display:flex; flex-direction:column; gap:5px; min-width:0; color:#b8c2d0; font-size:11px; }
.dbs-gacha-control select,.dbs-gacha-control .dbs-input-line { width:100%; min-width:0; margin:0; box-sizing:border-box; }
.dbs-gacha-control select { border:1px solid #3f4654; border-radius:5px; padding:6px; background:#101218; color:#ddd; }
.dbs-gacha-control small { color:#8994a5; line-height:1.4; }
.dbs-gacha-checks { display:flex; flex-wrap:wrap; gap:16px; margin:9px 0; }
.dbs-gacha-check { display:flex; align-items:center; gap:6px; color:#b8c2d0; }
.dbs-gacha-advanced { border:1px solid #3a4352; border-radius:6px; margin:9px 0; padding:10px; }
.dbs-gacha-advanced>summary { cursor:pointer; color:#a5c6ec; }
.dbs-gacha-advanced[open]>summary { margin-bottom:10px; }
.dbs-gacha-flow { color:#9fbbd9; }
.dbs-gacha-compatibility { margin:0; padding:8px 10px; border:1px solid #78613c; border-radius:6px; background:#30281c; color:#e4c18a; font-size:11px; }

.dbs-gacha-context .dbs-query-input { flex:0 0 92px; min-height:92px; }
.dbs-runtime-constraints { display:grid; grid-template-columns:minmax(150px,.75fr) minmax(130px,.55fr) minmax(220px,1.2fr); gap:7px; }
.dbs-runtime-field { display:flex; flex-direction:column; gap:4px; min-width:0; color:#aeb5c1; font-size:10px; }
.dbs-runtime-field input[type="range"] { width:100%; accent-color:#4f91df; }
.dbs-runtime-field select,.dbs-runtime-field .dbs-input-line { width:100%; min-width:0; box-sizing:border-box; }
.dbs-runtime-model { display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:6px 7px; border:1px solid #303641; border-radius:6px; background:#171a20; }
.dbs-runtime-model label { display:flex; align-items:center; gap:5px; color:#b8bec8; white-space:nowrap; }
.dbs-runtime-model .dbs-settings-note { margin:0; flex:1; min-width:220px; }
.dbs-gacha-status { color:#76c99a; padding:6px; border-radius:4px; background:#173124; overflow-wrap:anywhere; }
.dbs-gacha-status.error { color:#ff8c8c; background:#351b1b; }
.dbs-settings-separator { margin:15px 0 8px; padding-top:10px; border-top:1px solid #3b3b43; font-weight:700; color:#d7b4ed; }
.dbs-settings-note { margin-top:6px; color:#8b8b96; font-size:10px; line-height:1.45; }
.dbs-bootstrap-card { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:10px 12px; padding:9px 10px; border:1px solid #5c4c2f; border-radius:7px; background:#292318; }
.dbs-bootstrap-card.ready { border-color:#376348; background:#192a20; }
.dbs-bootstrap-card strong { color:#f0d59a; }
.dbs-bootstrap-card.ready strong { color:#92d4aa; }
.dbs-bootstrap-card span { flex:1; min-width:260px; color:#aeb4c0; }
.dbs-library-progress { margin:8px 12px; padding:7px 9px; border-radius:5px; background:#16263a; color:#8dc2ff; font-family:Consolas,monospace; overflow-wrap:anywhere; }
.dbs-tag-data-row { display:flex; align-items:center; gap:8px; margin-top:8px; }
.dbs-tag-data-row .dbs-settings-note { margin:0; }
.dbs-data-path { margin-top:5px; color:#6f7683; font:9px/1.4 Consolas,monospace; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dbs-inline-settings { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px; }
.dbs-model-master-switch { display:flex !important; align-items:center; gap:8px; margin:0 0 10px !important; padding:9px; border:1px solid #52416a; border-radius:6px; background:#292235; }
.dbs-model-master-switch span { display:flex; flex-direction:column; gap:2px; }
.dbs-model-master-switch strong { color:#eee; }
.dbs-model-master-switch small { color:#9a91a5; }
@media (max-width: 760px) { .dbs-collapsed-tools { grid-template-columns:1fr; } .dbs-runtime-constraints { grid-template-columns:1fr; } .dbte-tip { display:none; } }

.dbsb-list {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  flex: 1;
  scrollbar-width: thin;
  scrollbar-color: #333 transparent;
}

.dbsb-list::-webkit-scrollbar { height: 4px; }
.dbsb-list::-webkit-scrollbar-thumb { background: #333; border-radius: 2px; }

.dbsb-item {
  position: relative;
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid #333;
  background: #000;
  transition: transform 0.1s, border-color 0.2s;
}

.dbsb-item:hover {
  transform: scale(1.1);
  border-color: #4a7de0;
  z-index: 5;
}

.dbsb-thumb { width: 100%; height: 100%; object-fit: contain; }

.dbsb-remove {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 18px;
  height: 18px;
  background: rgba(229, 85, 85, 0.95);
  color: #fff;
  border: none;
  border-radius: 50%;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  z-index: 10;
  opacity: 0;
  transition: opacity 0.2s;
}

.dbsb-item:hover .dbsb-remove { opacity: 1; }

.dbsb-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #999;
  white-space: nowrap;
  flex-shrink: 0;
}

.dbsb-btn {
  padding: 3px 8px;
  background: #333;
  border: 1px solid #444;
  border-radius: 4px;
  color: #ddd;
  font-size: 10px;
  cursor: pointer;
}

.dbsb-btn:hover { background: #3a3a40; }

.dbs-layout {
  flex: 1;
  display: flex;
  overflow: hidden;
  min-height: 0;
}

.dbs-left {
  min-width: 150px;
  box-sizing: border-box;
  flex-shrink: 0;
  background: #1e1e22;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.dbs-column-splitter {
  position: relative;
  z-index: 4;
  flex: 0 0 8px;
  min-width: 8px;
  cursor: col-resize;
  touch-action: none;
  background: #202126;
  border-left: 1px solid #30333a;
  border-right: 1px solid #30333a;
  transition: background-color .12s ease, border-color .12s ease;
}
.dbs-column-splitter::after {
  content: "";
  position: absolute;
  top: 45%;
  bottom: 45%;
  left: 3px;
  width: 2px;
  min-height: 28px;
  border-radius: 999px;
  background: #606877;
}
.dbs-column-splitter:hover,
.dbs-column-splitter:focus-visible {
  outline: none;
  background: #2c4260;
  border-color: #517fba;
}

.dbs-right {
  flex: 1;
  min-width: 180px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #16161a;
}

/* 左侧：标签搜索面板 */
.dbs-panel { display: flex; flex-direction: column; height: 100%; overflow: hidden; }

.dbs-search-box { padding: 8px; border-bottom: 1px solid #333; flex-shrink: 0; }

.dbs-input {
  width: 100%;
  box-sizing: border-box;
  background: #111;
  color: #ddd;
  border: 1px solid #333;
  border-radius: 4px;
  padding: 6px;
  font-size: 12px;
  resize: vertical;
  min-height: 56px;
  font-family: inherit;
}

.dbs-input:focus { outline: none; border-color: #4a7de0; }

.dbs-toolbar { display: flex; gap: 6px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
.dbs-search-box .dbs-select { flex:1 1 auto; min-width:0; }
.dbs-search-box .dbs-toolbar > .dbs-btn { margin-left:auto; }

.dbs-select {
  background: #222;
  color: #ddd;
  border: 1px solid #333;
  border-radius: 4px;
  padding: 4px 6px;
  font-size: 11px;
  cursor: pointer;
}

.dbs-check { display: flex; align-items: center; gap: 4px; font-size: 11px; cursor: pointer; }

.dbs-btn {
  background: #2a2a30;
  color: #ddd;
  border: 1px solid #3a3a3a;
  border-radius: 4px;
  padding: 5px 10px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.dbs-btn:hover { background: #35353c; }
.dbs-btn.primary { background: #3a6ea5; border-color: #4a7eb5; color: #fff; }
.dbs-btn.primary:hover { background: #4a7eb5; }
.dbs-btn.small { padding: 3px 8px; font-size: 10px; }

.dbs-search-meta { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:5px; font-size:10px; color:#aab0bb; white-space:nowrap; }
.dbs-search-terms { min-width:0; overflow:hidden; text-overflow:ellipsis; }

.dbs-results { flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; padding: 4px; }

.dbs-table { display: flex; flex-direction: column; }

.dbs-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.15s;
}

.dbs-row:hover { background: #25252b; }
.dbs-row.selected { background: #2a3a4a; }

.dbs-tag {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #7fb4ff;
}

.dbs-cn {
  width: 90px;
  flex-shrink: 0;
  color: #aaa;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}

.dbs-cat {
  width: 60px;
  flex-shrink: 0;
  font-size: 9px;
  padding: 1px 4px;
  border-radius: 3px;
  text-align: center;
  background: #333;
}

.dbs-cat-character { background: #4a3a5a; }
.dbs-cat-copyright { background: #3a4a5a; }

.dbs-count { width:52px; flex:0 0 auto; text-align:right; color:#7f8794; font-size:9px; }
.dbs-score { width: 36px; flex-shrink: 0; text-align: right; color: #888; font-size: 10px; }

.dbs-empty, .dbs-empty-small, .dbs-error {
  color: #777;
  text-align: center;
  padding: 20px 8px;
  font-size: 11px;
}

.dbs-error { color: #e77; }

.dbs-selected {
  border-top: 1px solid #333;
  display: flex;
  flex-direction: column;
  max-height: 35%;
  min-height: 80px;
  overflow: hidden;
  flex-shrink: 0;
}

.dbs-selected-header {
  padding: 6px 8px;
  font-size: 11px;
  color: #999;
  border-bottom: 1px solid #2a2a2a;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dbs-selected-header span:first-child { flex: 1; }

.dbs-chips {
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-height: 0;
}

.dbs-chip {
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: #2a2a30;
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 11px;
}

.dbs-chip span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbs-chip-del { cursor: pointer; color: #e55; flex-shrink: 0; margin-left: 6px; }

.dbs-related {
  border-top: 1px solid #333;
  display: flex;
  flex-direction: column;
  max-height: 30%;
  min-height: 60px;
  overflow: hidden;
  flex-shrink: 0;
}

.dbs-related-header { padding: 6px 8px; font-size: 11px; color: #999; border-bottom: 1px solid #2a2a2a; flex-shrink: 0; }
.dbs-related-list { flex: 1; overflow-y: auto; padding: 4px; min-height: 0; }

.dbs-related-row {
  display: flex;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 4px;
  cursor: pointer;
  align-items: center;
  transition: background 0.15s;
}

.dbs-related-row:hover { background: #25252b; }

/* 右侧：图库浏览面板 */
.dbg-panel { display: flex; flex-direction: column; height: 100%; overflow: hidden; }

.dbg-search-bar {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 8px 12px;
  background: #1e1e22;
  border-bottom: 1px solid #333;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.dbg-input {
  flex: 1;
  min-width: 200px;
  padding: 5px 8px;
  background: #111;
  color: #ddd;
  border: 1px solid #333;
  border-radius: 4px;
  font-size: 12px;
}

.dbg-input:focus { outline: none; border-color: #4a7de0; }

.dbg-select {
  background: #222;
  color: #ddd;
  border: 1px solid #333;
  border-radius: 4px;
  padding: 5px 8px;
  font-size: 11px;
  cursor: pointer;
}

.dbg-btn {
  background: #2a2a30;
  color: #ddd;
  border: 1px solid #3a3a3a;
  border-radius: 4px;
  padding: 5px 12px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.dbg-btn:hover { background: #35353c; }
.dbg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.dbg-btn.primary { background: #3a6ea5; border-color: #4a7eb5; color: #fff; }
.dbg-btn.primary:hover { background: #4a7eb5; }

.dbg-page-info { font-size: 11px; color: #888; }
.dbg-filter-bar {
  display:flex; align-items:center; flex-wrap:wrap; gap:8px 12px;
  padding:5px 12px; border-bottom:1px solid #2d2f36; background:#191a1f;
  color:#8f96a3; font-size:10px; flex:0 0 auto;
}
.dbg-filter-bar label { display:flex; align-items:center; gap:5px; white-space:nowrap; }
.dbg-filter-bar > span { flex:1; min-width:180px; text-align:right; }
.dbg-number {
  width:64px; padding:3px 5px; border:1px solid #343842; border-radius:4px;
  background:#101116; color:#ddd; font-size:10px;
}
.dbg-number:focus { outline:none; border-color:#4a7de0; }
.dbg-pool-search { position:relative; display:flex; align-items:center; gap:5px; }
.dbg-pool-input {
  width:120px; min-width:90px; padding:3px 5px; border:1px solid #343842;
  border-radius:4px; background:#101116; color:#ddd; font-size:10px;
}
.dbg-pool-input:focus { outline:none; border-color:#4a7de0; }
.dbg-pool-results {
  position:absolute; z-index:80; top:calc(100% + 5px); left:0; width:260px;
  max-height:220px; overflow:auto; padding:4px; border:1px solid #464c58;
  border-radius:6px; background:#15171d; box-shadow:0 8px 24px #000a;
}
.dbg-pool-results button {
  width:100%; display:flex; align-items:center; gap:8px; padding:6px 7px;
  border:0; border-radius:4px; background:transparent; color:#d4d8e0;
  text-align:left; cursor:pointer;
}
.dbg-pool-results button:hover { background:#273448; }
.dbg-pool-results button span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dbg-pool-results button small { color:#8993a3; }

.dbg-grid {
  flex: 1;
  overflow-y: auto;
  overflow-anchor:none;
  padding: 12px;
  display: block;
  min-height:0;
}
.dbg-window {position: relative;}

.dbg-grid::-webkit-scrollbar { width: 8px; }
.dbg-grid::-webkit-scrollbar-track { background: transparent; }
.dbg-grid::-webkit-scrollbar-thumb { background: #333; border-radius: 4px; }

.dbg-card {
  box-sizing:border-box;
  position: absolute;
  background: #1a1a22;
  border-radius: 6px;
  overflow: hidden;
  cursor: pointer;
  border: 2px solid transparent;
  transition: border-color 0.2s, box-shadow 0.2s;
  display: flex;
  flex-direction: column;
}

.dbg-card:hover {
  border-color: #4a7de0;
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
}

.dbg-card.selected {
  border-color: #4a7de0;
  background: #1e2a40;
  box-shadow: inset 0 0 0 1px #4a7de0;
}

.dbg-img-box {
  position: relative;
  width: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: #000;
}

.dbg-img { width: 100%; height: 100%; object-fit: contain; display: block; }

.dbg-edit-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  border: 1px solid #4a7de0;
  cursor: pointer;
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 4;
  opacity: 0;
  transition: opacity 0.2s;
  padding: 0;
}

.dbg-card:hover .dbg-edit-btn { opacity: 1; }
.dbg-edit-btn:hover { background: #3a6ea5; }

.dbg-info {
  position: absolute;
  top: 4px;
  left: 4px;
  right: 32px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  z-index: 2;
}

.dbg-size {
  padding: 2px 5px;
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  font-size: 9px;
  border-radius: 3px;
  font-family: monospace;
  backdrop-filter: blur(2px);
}

.dbg-rating { padding: 2px 5px; color: #fff; font-size: 9px; font-weight: 600; border-radius: 3px; }

.dbg-stats {
  position: absolute;
  bottom: 4px;
  left: 4px;
  right: 4px;
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  z-index: 2;
}

.dbg-check {
  position: absolute;
  inset: 0;
  background: rgba(74, 125, 224, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3;
  pointer-events: none;
}

.dbg-check::after {
  content: '✓';
  width: 32px;
  height: 32px;
  background: #4a7de0;
  border-radius: 50%;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: bold;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.4);
  border: 2px solid #fff;
}

.dbg-loading, .dbg-empty, .dbg-error {
  grid-column: 1 / -1;
  text-align: center;
  padding: 40px;
  color: #666;
  font-size: 13px;
}

.dbg-error { color: #e66; }

.dbg-load-more {
  grid-column: 1 / -1;
  text-align: center;
  padding: 16px;
  color: #666;
  font-size: 12px;
}

/* 已编辑徽章 */
.dbs-edited-badge {
  position: absolute;
  top: 4px;
  left: 4px;
  background: #7B68EE;
  color: white;
  padding: 2px 6px;
  font-size: 9px;
  border-radius: 4px;
  z-index: 6;
  font-weight: 600;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.3);
}

/* 设置 / 详情弹窗 */
.dbs-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.dbs-modal {
  background: #222;
  border: 1px solid #444;
  border-radius: 8px;
  padding: 20px;
  width: 380px;
  max-width: 90%;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.7);
}

.dbs-modal h3 { margin: 0 0 16px; font-size: 14px; color: #eee; }
.dbs-modal label { display: block; margin-bottom: 4px; font-size: 11px; color: #aaa; }

.dbs-input-line {
  width: 100%;
  padding: 6px 8px;
  background: #111;
  border: 1px solid #333;
  border-radius: 4px;
  color: #eee;
  font-size: 12px;
  box-sizing: border-box;
  margin-bottom: 8px;
}

.dbs-input-line:focus { outline: none; border-color: #4a7de0; }

.dbs-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid #333;
}

/* 详情 / 编辑弹窗 */
.dbs-detail-modal {
  width: min(1180px, 94vw) !important;
  height: min(820px, 90vh);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
}
.dbs-settings-modal { width:min(980px,94%); height:min(720px,88%); max-height:88%; overflow:hidden; box-sizing:border-box; padding:0; display:flex; flex-direction:column; }
.dbs-settings-head { min-height:58px; padding:12px 16px; border-bottom:1px solid #373741; display:flex; align-items:center; justify-content:space-between; flex-shrink:0; }
.dbs-settings-head h3 { margin:0 0 3px; }
.dbs-settings-head small { color:#777f8e; }
.dbs-settings-shell { display:grid; grid-template-columns:180px minmax(0,1fr); flex:1; min-height:0; }
.dbs-settings-nav { padding:10px 8px; border-right:1px solid #373741; background:#1c1d22; display:flex; flex-direction:column; gap:4px; overflow-y:auto; }
.dbs-settings-nav button { text-align:left; color:#aeb3be; background:transparent; border:1px solid transparent; border-radius:6px; padding:9px 10px; cursor:pointer; }
.dbs-settings-nav button:hover { background:#292b32; color:#eee; }
.dbs-settings-nav button.active { background:#294b79; border-color:#477fbd; color:#fff; }
.dbs-settings-content { min-width:0; min-height:0; padding:14px; overflow-y:auto; background:#202126; }
.dbs-setting-section { border:1px solid #393b45; border-radius:8px; background:#1b1c21; margin-bottom:12px; overflow:hidden; }
.dbs-setting-section h4 { margin:0; padding:10px 12px; color:#e4e7ed; border-bottom:1px solid #343640; font-size:12px; }
.dbs-setting-desc { margin:0; padding:8px 12px; color:#858c9b; background:#1e2026; line-height:1.45; }
.dbs-setting-row { display:grid; grid-template-columns:150px minmax(0,1fr); gap:12px; align-items:start; padding:9px 12px; border-top:1px solid #2c2e36; }
.dbs-setting-row:first-of-type { border-top:0; }
.dbs-setting-label { color:#b9bec8; padding-top:6px; }
.dbs-setting-control { min-width:0; }
.dbs-setting-control .dbs-input-line { margin:0; }
.dbs-setting-control small { display:block; color:#747c8b; margin-top:5px; line-height:1.4; }
.dbs-setting-checks { display:flex; flex-wrap:wrap; gap:10px; padding:5px 0; }
.dbs-setting-checks label { display:flex; align-items:center; gap:4px; margin:0; }
.dbs-status-card { margin:10px 12px; padding:9px; border:1px solid #344b42; border-radius:6px; background:#1c2b25; display:flex; flex-direction:column; gap:4px; }
.dbs-status-card code { color:#778397; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dbs-status-card progress { width:100%; height:9px; accent-color:#68b6f5; }
.dbs-background-total { color:#d2eaff; font-variant-numeric:tabular-nums; }
.dbs-background-stale { color:#eabf78; }
.dbs-library-tools { margin:12px; border-top:1px solid #343640; padding-top:10px; }
.dbs-library-tools summary { cursor:pointer; color:#a9c6ef; padding:4px 0; }
.dbs-annotation-search { border-top:1px solid #343640; margin-top:10px; }
.dbs-annotation-search form .dbs-input-line { flex:1; min-width:140px; }
.dbs-annotation-row { margin:0 12px; border-bottom:1px solid #30343e; padding:6px 0; }
.dbs-annotation-line { display:flex; align-items:center; gap:8px; min-width:0; }
.dbs-annotation-line strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
.dbs-annotation-editor { padding:10px 0 4px; }
.dbs-setting-section > .dbs-btn,.dbs-setting-section > .dbs-setting-actions { margin:0 12px 10px; }
.dbs-gacha-counts { display:grid; grid-template-columns:repeat(4,minmax(110px,1fr)); gap:8px; padding:10px 12px; }
.dbs-gacha-counts label { display:flex; align-items:center; gap:6px; margin:0; color:#bbb; }
.dbs-gacha-counts label span { flex:1; }
.dbs-gacha-counts .dbs-input-line { width:54px; margin:0; }
.dbs-gacha-intent { margin:10px 12px; padding:10px; border:1px solid #343945; border-radius:7px; background:#181a20; }
.dbs-gacha-intent-head { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:8px; }
.dbs-gacha-intent-head small { color:#777f8e; }
.dbs-gacha-facet-blocks { display:flex; flex-direction:column; gap:8px; padding:8px 12px; }
.dbs-gacha-facet-block { border:1px solid #343945; border-radius:7px; background:#171a20; overflow:hidden; }
.dbs-gacha-facet-group-title { padding:7px 10px; border-bottom:1px solid #303540; color:#9fc7f2; font-weight:650; }
.dbs-gacha-facet-block .dbs-gacha-facet-grid { padding:8px; }
.dbs-gacha-mode-grid { display:grid; grid-template-columns:repeat(4,minmax(92px,1fr)); gap:7px; }
.dbs-gacha-mode,.dbs-gacha-facet { min-width:0; display:flex; align-items:center; justify-content:space-between; gap:7px; padding:7px 9px;
  border:1px solid #414651; border-radius:6px; background:#262930; color:#d7dbe4; cursor:pointer; }
.dbs-gacha-mode small,.dbs-gacha-facet small { color:#8e96a5; white-space:nowrap; }
.dbs-gacha-mode.mode-required,.dbs-gacha-facet.mode-required { background:#23466a; border-color:#4d90cf; color:#fff; }
.dbs-gacha-mode.mode-required small,.dbs-gacha-facet.mode-required small { color:#a9d7ff; }
.dbs-gacha-mode.mode-off { opacity:.62; background:#292326; border-color:#5a4147; text-decoration:line-through; }
.dbs-gacha-facet.mode-prefer { background:#303823; border-color:#668443; }
.dbs-gacha-facet-tabs { display:flex; flex-wrap:wrap; gap:6px; padding:10px 12px 8px; border-bottom:1px solid #30323a; }
.dbs-gacha-facet-tabs button { padding:6px 11px; border:1px solid #414651; border-radius:6px; background:#25282f; color:#c9ced8; cursor:pointer; }
.dbs-gacha-facet-tabs button.active { background:#315b91; border-color:#5791d3; color:#fff; }
.dbs-gacha-facet-grid { display:grid; grid-template-columns:repeat(4,minmax(110px,1fr)); gap:7px; max-height:210px; overflow:auto; padding:10px 12px; }
.dbs-gacha-facet { font-size:11px; }
.dbs-gacha-exact { margin:10px 12px; border:1px solid #363a44; border-radius:6px; background:#181a20; }
.dbs-gacha-exact > summary { padding:9px 11px; color:#cbd1db; cursor:pointer; }
.dbs-gacha-facet-counts { display:grid; grid-template-columns:repeat(3,minmax(150px,1fr)); gap:7px; max-height:300px; overflow:auto; padding:9px; border-top:1px solid #30333b; }
.dbs-gacha-facet-counts label { min-width:0; display:grid; grid-template-columns:minmax(0,1fr) 52px; gap:6px; align-items:center; padding:6px 7px; border:1px solid #30343d; border-radius:5px; color:#aeb5c1; }
.dbs-gacha-facet-counts label span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dbs-gacha-facet-counts .dbs-input-line { width:52px; margin:0; }
.dbcm { margin-top:10px; border:1px solid #3a3d46; border-radius:8px; background:#18191e; overflow:hidden; }
.dbcm-head { display:flex; align-items:baseline; gap:10px; padding:9px 11px; border-bottom:1px solid #30323a; }
.dbcm-head strong { color:#e4e8ef; }
.dbcm-head span { color:#7f8796; font-size:11px; }
.dbcm-tabs { display:flex; flex-wrap:wrap; gap:5px; padding:8px 10px; border-bottom:1px solid #2d2f36; }
.dbcm-tabs button { display:inline-flex; align-items:center; gap:6px; padding:5px 9px; border:1px solid #444955; border-radius:5px; background:#282a31; color:#c6cbd4; cursor:pointer; }
.dbcm-tabs button.active { background:#315b91; border-color:#5791d3; color:#fff; }
.dbcm-tabs small { min-width:17px; padding:0 4px; border-radius:9px; background:rgba(255,255,255,.1); text-align:center; }
.dbcm-tools { display:flex; align-items:center; flex-wrap:wrap; gap:7px; padding:8px 10px; background:#1e2026; }
.dbcm-tools > span { color:#8d95a3; font-size:11px; }
.dbcm-tools .dbs-select { min-width:125px; }
.dbcm-tags { display:flex; flex-wrap:wrap; gap:6px; max-height:190px; overflow:auto; padding:10px; }
.dbcm-tag { padding:5px 8px; border:1px solid #444955; border-radius:5px; background:#292b32; color:#d7dbe3; cursor:pointer; text-align:left; }
.dbcm-tag:hover { border-color:#668cc1; }
.dbcm-tag.selected { border-color:#67a9ff; background:#24466f; box-shadow:inset 0 0 0 1px #67a9ff; }
.dbcm-tag.major-character { border-left:3px solid #6fa8dc; }
.dbcm-tag.major-styling { border-left:3px solid #b989c9; }
.dbcm-tag.major-action { border-left:3px solid #d8a35c; }
.dbcm-tag.major-world { border-left:3px solid #65aa82; }
.dbcm-tag.major-visual { border-left:3px solid #65b7c2; }
.dbcm-empty { color:#777f8e; padding:8px; }
.dbs-profile-list { margin:10px 12px; border:1px solid #343742; border-radius:6px; overflow:hidden; }
.dbs-profile-row { display:grid; grid-template-columns:160px 1fr 1.3fr; gap:8px; padding:7px 9px; border-top:1px solid #30323b; }
.dbs-profile-row:first-child { border-top:0; }
.dbs-profile-row span,.dbs-profile-row small { color:#8c94a3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dbs-setting-actions { display:flex; gap:8px; }
.dbs-settings-message { padding:7px 14px; color:#ff9a9a; background:#351e22; border-top:1px solid #53343a; flex-shrink:0; }
.dbs-settings-message.ok { color:#82d8a6; background:#183326; border-color:#295440; }
.dbs-settings-footer { margin:0; padding:10px 14px; flex-shrink:0; background:#1c1d22; }
@media (max-width:760px) { .dbs-settings-shell { grid-template-columns:130px minmax(0,1fr); } .dbs-setting-row { grid-template-columns:1fr; gap:4px; } .dbs-gacha-counts,.dbs-gacha-mode-grid,.dbs-gacha-facet-grid,.dbs-gacha-facet-counts { grid-template-columns:repeat(2,1fr); } }

.dbs-detail-body { display:grid; grid-template-columns:minmax(300px, 44%) minmax(0, 1fr); gap:14px; flex:1; min-height:0; overflow:hidden; }

.dbs-detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  flex-shrink: 0;
}

.dbs-detail-header h3 { margin: 0; }

.dbs-detail-preview {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  background: #000;
  border-radius: 6px;
  overflow: auto;
  margin-bottom: 0;
  min-height: 0;
}
.dbs-detail-preview img { display:block; width:auto; max-width:100%; height:auto; object-fit:contain; }
.dbs-detail-side { min-width:0; min-height:0; display:flex; flex-direction:column; overflow:hidden; }

.dbs-detail-tags {
  flex: 1;
  overflow-y: auto;
  margin-bottom: 0;
  min-height: 0;
  padding-right: 6px;
  scrollbar-gutter: stable;
}
.dbs-detail-footer { flex-shrink:0; padding-top:9px; background:#222228; border-top:1px solid #33343b; }

.dbs-tag-section { margin-bottom: 12px; }

.dbs-tag-section-title {
  font-size: 11px;
  font-weight: 600;
  color: #aaa;
  margin-bottom: 6px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.dbs-tag-group { display: flex; flex-wrap: wrap; gap: 4px; }

.dbs-tag-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s;
  user-select: none;
}

.dbs-tag-chip:hover { transform: scale(1.05); filter: brightness(1.1); }
.dbs-tag-chip.highlighted { box-shadow:0 0 0 2px #4a9eff,0 0 10px #4a9eff77; transform:translateY(-1px); }

/* 标签分类配色 */
.dbs-tag-category-artist    { background-color: #FFF3CD; color: #664D03; border: 1px solid #FFE69C; }
.dbs-tag-category-copyright { background-color: #F8D7DA; color: #58151D; border: 1px solid #F5C2C7; }
.dbs-tag-category-character { background-color: #D4EDDA; color: #155724; border: 1px solid #C3E6CB; }
.dbs-tag-category-general   { background-color: #D1ECF1; color: #0C5460; border: 1px solid #BEE5EB; }
.dbs-tag-category-meta      { background-color: #F8F9FA; color: #383D41; border: 1px solid #DFE2E5; }

.dbs-add-tag-row {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 12px;
  flex-shrink: 0;
}

.dbs-detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid #333;
  flex-shrink: 0;
}

.dbs-detail-btn {
  flex: 1 1 120px;
  padding: 8px 12px;
  background: #2a2a30;
  border: 1px solid #3a3a3a;
  border-radius: 4px;
  color: #ddd;
  font-size: 12px;
  cursor: pointer;
}

@media (max-width:760px) {
  .dbs-detail-modal { height:min(900px,94vh); }
  .dbs-detail-body { grid-template-columns:1fr; grid-template-rows:minmax(180px,38vh) minmax(0,1fr); }
}

.dbs-detail-btn:hover { background: #35353c; }
.dbs-detail-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.dbs-detail-btn.primary { background: #3a6ea5; border-color: #4a7eb5; color: #fff; }
.dbs-detail-btn.primary:hover { background: #4a7eb5; }

/* 标签右键菜单 */
.dbs-tag-context-menu {
  position: fixed;
  background: #2a2a30;
  border: 1px solid #444;
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
  z-index: 10002;
  padding: 6px;
  min-width: 130px;
}

.dbs-tag-context-menu-item {
  padding: 8px 12px;
  cursor: pointer;
  border-radius: 4px;
  transition: background 0.2s;
  font-size: 12px;
  color: #ddd;
  user-select: none;
}

.dbs-tag-context-menu-item:hover { background: rgba(74, 125, 224, 0.3); }
`;

// ════════════════════════════════════════════════════════════════════════════
// ComfyUI 扩展注册
// ════════════════════════════════════════════════════════════════════════════

function suppressDanbooruStateDefinition(nodeData) {
  // Nodes 2.0 may create its parameter-row component before onNodeCreated can
  // hide the classic widget. Mark the definition itself to prevent a raw JSON
  // textarea from flashing or permanently reserving preview space.
  const inputDefs = nodeData?.input || nodeData?.inputs;
  const definition = inputDefs?.required?.selection_data;
  if (!Array.isArray(definition)) return false;
  definition[1] = {
    ...(definition[1] || {}),
    hidden: true,
    vueNode: "never",
    hideInPanel: true,
  };
  return true;
}

function hideDanbooruStateWidget(node) {
  const widgets = (node?.widgets || []).filter(widget => widget?.name === "selection_data");
  if (!widgets.length) return false;
  for (const widget of widgets) {
    const needsNodes2Refresh = widget.options?.hidden !== true;
    widget.type = "hidden";
    widget.options ||= {};
    Object.assign(widget.options, {
      hidden: true,
      vueNode: "never",
      hideInPanel: true,
    });
    widget.computeSize = () => [0, -4];
    widget.hidden = true;
    widget.draw = () => {};
    // Nodes 2.0 keeps widgets in a shallowReactive array. Mutating nested
    // options after its first render is not observable, so replace the same
    // item through splice once when the hidden flag is first applied.
    if (needsNodes2Refresh && Array.isArray(node.widgets)) {
      const index = node.widgets.indexOf(widget);
      if (index >= 0) node.widgets.splice(index, 1, widget);
    }
  }
  node.setDirtyCanvas?.(true, true);
  return true;
}

function scheduleDanbooruStateWidgetHiding(node) {
  for (const timer of node?._dbsHideWidgetTimers || []) clearTimeout(timer);
  hideDanbooruStateWidget(node);
  // Workflow switching and Nodes 2.0 can recreate native wrappers on a later
  // tick. Bounded retries avoid a long-lived observer and are lifecycle-clean.
  node._dbsHideWidgetTimers = [0, 250, 500].map(delay => setTimeout(() => {
    if (node?._dbsInit !== false) hideDanbooruStateWidget(node);
  }, delay));
}

app.registerExtension({
  name: "EagleSuite.DanbooruSearchVue",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "DanbooruVueSearchNode") return;

    suppressDanbooruStateDefinition(nodeData);

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);

      if (this._dbsInit || this._dbsMounting) return;
      this._dbsMounting = true;

      const initialSize = Array.isArray(this.size) ? this.size : [0, 0];
      if ((Number(initialSize[0]) || 0) < 620 || (Number(initialSize[1]) || 0) < 260) {
        this.setSize([960, 720]);
      }

      scheduleDanbooruStateWidgetHiding(this);

      let container = null;
      let vueApp = null;
      try {
        // Always refresh this node's scoped stylesheet. This also fixes stale
        // CSS left behind by a frontend hot reload without touching ComfyUI's
        // global theme or any other Vue node.
        let style = document.getElementById("dbs-style");
        if (!style) {
          style = document.createElement("style");
          style.id = "dbs-style";
          document.head.appendChild(style);
        }
        style.textContent = CSS;

          container = document.createElement("div");
          container.style.cssText = "width:940px;max-width:none;min-width:0;height:100%;min-height:280px;contain:size;box-sizing:border-box;overflow:hidden;position:relative;";

        const DEFAULT_VIEWPORT_HEIGHT = 570;
        const MIN_VIEWPORT_HEIGHT = 280;
        let currentViewportHeight = DEFAULT_VIEWPORT_HEIGHT;
        const MAX_VIEWPORT_HEIGHT = 4096;
        const widget = this.addDOMWidget("danbooru_search_vue", "div", container, {
          serialize: false,
          // This is a full canvas application, not an editable parameter.
          // ComfyUI 1.49's right panel otherwise mounts WidgetLegacy and writes
          // its narrow sidebar width back to widget.width, clipping the canvas UI.
          hideInPanel: true,
          getMinHeight: () => MIN_VIEWPORT_HEIGHT,
          getMaxHeight: () => MAX_VIEWPORT_HEIGHT,
          getHeight: () => currentViewportHeight,
        });
        widget.width = undefined;
        widget._eagleViewportHeight = DEFAULT_VIEWPORT_HEIGHT;
        // Keep the native DOMWidgetImpl.computeLayoutSize contract. Defining an
        // instance computeSize here makes LiteGraph classify this as a fixed
        // widget, so only MIN_VIEWPORT_HEIGHT is allocated and the larger Vue
        // surface is clipped after a user resize or workflow restore.
        const galleryHeight = (size) => Math.min(MAX_VIEWPORT_HEIGHT, Math.max(MIN_VIEWPORT_HEIGHT, (Number(size?.[1]) || 720) - 150));
        this._dbsWidget = widget;

        vueApp = createApp(DanbooruSearchApp, { node: this });
        vueApp.config.errorHandler = (error, instance, info) => {
          console.error("[Eagle Suite] Danbooru Vue render error:", info, error);
        };
        vueApp.mount(container);
        this._vueApp = vueApp;
        this._dbsContainer = container;
        this._dbsInit = true;

          const syncWidgetLayout = (size) => {
            const currentSize = size || this.size || [960, 720];
            const nodeWidth = Math.max(640, Number(currentSize[0]) || 960);
            const width = Math.max(620, nodeWidth - 20);
            const hgt = galleryHeight(currentSize);
            currentViewportHeight = hgt;
            widget._eagleViewportHeight = hgt;

            container.style.width = width + "px";
            container.style.maxWidth = "none";
            container.style.minWidth = "0";
            container.style.height = hgt + "px";

            const host = container.parentElement;
            if (host) {
              host.style.width = width + "px";
              host.style.maxWidth = "none";
              host.style.minWidth = "0";
              host.style.boxSizing = "border-box";
              host.style.overflow = "hidden";
            }
            return hgt;
          };
          // The renderer owns host height. A 100% child fills either renderer's
          // allocated slot without writing node.size back into Nodes 2.0 bounds.
          this._dbsSyncLayout = syncWidgetLayout;
          syncWidgetLayout(this.size);
          requestAnimationFrame(() => syncWidgetLayout(this.size));
          setTimeout(() => syncWidgetLayout(this.size), 250);

          const onResize = this.onResize;
          this.onResize = function (size) {
            onResize?.apply(this, arguments);
            this._dbsSyncLayout?.(size);
          };

          const onConfigure = this.onConfigure;
          this.onConfigure = function () {
            onConfigure?.apply(this, arguments);
            this._dbsRestoreSplitLayout?.();
            this._dbsRestoreOutput?.();
            this.properties = this.properties || {};
            if (Number(this.properties.eagle_dbs_layout_version || 0) < 4) {
              // Recover old workflows whose feedback loop already persisted a
              // several-thousand-pixel height. This runs once; later deliberate
              // user resizing is preserved by the version marker.
              const restoredWidth = Math.max(640, Number(this.size?.[0]) || 960);
              const restoredHeight = Number(this.size?.[1]) || 720;
              // 只修复旧 Nodes 2.0 反馈循环产生的异常高度。正常用户缩放
              // 无论是 620/700/900 都按工作流原样恢复。
              if (restoredHeight > 1800) this.setSize([restoredWidth, 720]);
              this.properties.eagle_dbs_layout_version = 4;
            }
            scheduleDanbooruStateWidgetHiding(this);
            requestAnimationFrame(() => this._dbsSyncLayout?.(this.size));
          };
      } catch (error) {
        try { vueApp?.unmount(); } catch (_) {}
        this._vueApp = null;
        this._dbsInit = false;
        console.error("[Eagle Suite] Danbooru Vue mount failed:", error);
        if (container) {
          container.replaceChildren();
          const errorBox = document.createElement("div");
          errorBox.className = "dbs-mount-error";
          errorBox.style.cssText = "padding:16px;color:#ff8b8b;white-space:pre-wrap;";
          errorBox.textContent = "Danbooru 界面加载失败。请刷新 ComfyUI 前端；详细错误已写入浏览器控制台。\n" + String(error?.message || error);
          container.appendChild(errorBox);
        }
      } finally {
        this._dbsMounting = false;
      }
    };

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (data) {
      onExecuted?.apply(this, arguments);
      const rawGacha = Array.isArray(data?.gacha_result) ? data.gacha_result[0] : null;
      if (typeof rawGacha === "string") {
        try {
          const card = JSON.parse(rawGacha);
          if (!Array.isArray(card?.tags) || card.tags.length > 256 || card.tags.some(item => typeof item?.tag !== "string")) throw new Error("抽卡标签无效");
          if (card.replaced_tags !== undefined && (!Array.isArray(card.replaced_tags) || card.replaced_tags.some(tag => typeof tag !== "string"))) throw new Error("替换标签无效");
          if (card.warning !== undefined && typeof card.warning !== "string") throw new Error("搭配提示无效");
          this._dbsReceiveGacha?.(card);
        } catch (error) { console.warn("[Eagle Suite] Danbooru gacha result invalid:", error); }
      }
      const output = Array.isArray(data?.danbooru_output) ? data.danbooru_output[0] : null;
      if (typeof output === "string") {
        try {
          const snapshot = JSON.parse(output);
          if (!["tags", "sdxl_prompt", "anima_prompt"].every(key => typeof snapshot?.[key] === "string")) throw new Error("输出字段不完整");
          this.properties ||= {};
          this.properties.eagle_danbooru_output = snapshot;
          this.properties.eagle_danbooru_output_dirty = outputDraftChanged(this, snapshot);
          this._dbsReceiveOutput?.(snapshot);
          this.graph?.change?.();
        } catch (error) { console.warn("[Eagle Suite] Danbooru output snapshot invalid:", error); }
      }
      const raw = Array.isArray(data?.reverse_result) ? data.reverse_result[0] : null;
      if (typeof raw === "string") {
        try {
          const result = JSON.parse(raw);
          this._dbsReverseResult = result;
          this._dbsReceiveReverse?.(result);
        } catch (error) {
          console.warn("[Eagle Suite] Danbooru reverse result invalid:", error);
        }
      }
      const annotation = Array.isArray(data?.selected_annotation_result) ? data.selected_annotation_result[0] : null;
      if (typeof annotation === "string") {
        try { this._dbsReceiveAnnotation?.(JSON.parse(annotation)); }
        catch (error) { console.warn("[Eagle Suite] Danbooru annotation result invalid:", error); }
      }
      const libraryAnnotation = Array.isArray(data?.library_annotation_result) ? data.library_annotation_result[0] : null;
      if (typeof libraryAnnotation === "string") {
        try {
          const result = JSON.parse(libraryAnnotation);
          this._dbsLibraryAnnotationResult = result;
          readSharedDanbooruJson.invalidate("/danbooru_search/library");
          if (this._dbsReceiveLibraryAnnotation) this._dbsReceiveLibraryAnnotation(result);
          else readSharedDanbooruJson("/danbooru_search/library").then(applyLibraryInfo).catch(() => {});
        } catch (error) { console.warn("[Eagle Suite] Danbooru library result invalid:", error); }
      }
      const rawBackground = Array.isArray(data?.danbooru_library_background) ? data.danbooru_library_background[0] : null;
      if (rawBackground && (typeof rawBackground === "string" || typeof rawBackground === "object")) {
        try {
          const job = typeof rawBackground === "string" ? JSON.parse(rawBackground) : rawBackground;
          if (!job || typeof job.status !== "string") throw new Error("后台任务状态无效");
          const widget = (this.widgets || []).find(item => item.name === "selection_data");
          let payload = {}; try { payload = JSON.parse(widget?.value || "{}"); } catch (_) {}
          const request = payload.library_background_request;
          if (request && (request.id === job.request_id || request.id === job.job_id)) {
            delete payload.library_background_request;
            if (widget) widget.value = JSON.stringify(payload);
          }
          this._dbsLibraryBackgroundExpected = null;
          stopLibraryBackgroundPolling(this);
          setLibraryBackground(this, job, {confirmed:true});
          readSharedDanbooruJson("/danbooru_search/library", {fresh:true}).then(applyLibraryInfo).catch(() => {});
        } catch (error) {console.warn("[Eagle Suite] Danbooru background result invalid:", error);}
      }
    };

    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      stopLibraryBackgroundPolling(this);
      this._dbsStopSplitDrag?.();
      this._dbsStopSplitDrag = null;
      if (this._vueApp) {
        this._vueApp.unmount();
        this._vueApp = null;
      }
      this._dbsInit = false;
      this._dbsMounting = false;
      for (const timer of this._dbsHideWidgetTimers || []) clearTimeout(timer);
      this._dbsHideWidgetTimers = [];
          this._dbsContainer = null;
          this._dbsWidget = null;
          this._dbsSyncLayout = null;
      onRemoved?.apply(this, arguments);
    };
  },
});
