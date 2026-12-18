import { displayDanbooruTag } from "./danbooru_tag_format.js";

const SEPARATORS = /[,，;；、\r\n]+/;
const MATCH_LABELS = {
  exact: "标签匹配", prefix: "名称前缀", contains: "名称包含",
  translation: "中文译名", note: "中文注释", related_group: "同资料组",
};
let nextInputId = 0;

export function splitExclusionPatterns(value) {
  return String(value || "").split(SEPARATORS).map(part => part.trim()).filter(Boolean);
}

export function literalExclusionPattern(tag) {
  return [...String(tag)].map(char => ({"*": "[*]", "?": "[?]", "[": "[[]", "]": "[]]"}[char] || char)).join("");
}

const CSS = `
.dbs-exclusions{display:flex;flex-direction:column;gap:5px;min-width:0;width:100%;font-size:11px}
.dbs-exclusion-chips{display:flex;flex-wrap:wrap;gap:4px;max-height:72px;overflow:auto}
.dbs-exclusion-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:3px 6px;border:1px solid #40516c;border-radius:5px;background:#202d41;color:#d7e4f6;overflow-wrap:anywhere}
.dbs-exclusion-chip button{border:0;background:transparent;color:#aabbd1;cursor:pointer;padding:0 2px;font-size:14px;line-height:16px}
.dbs-exclusion-query-row{display:flex;gap:5px;min-width:0}
.dbs-exclusion-query-row input{flex:1;min-width:0;width:100%;box-sizing:border-box}
.dbs-exclusion-add{flex:0 0 auto;padding:3px 7px;border:1px solid #39475b;border-radius:5px;background:#202938;color:#c4d4ea;cursor:pointer}
.dbs-exclusion-hint,.dbs-exclusion-status{font-size:10px;line-height:1.4;color:#899ab2}
.dbs-exclusion-results{list-style:none;padding:3px;margin:0;border:1px solid #394a65;border-radius:6px;background:#111b29;max-height:186px;overflow:auto}
.dbs-exclusion-results button{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;padding:5px 7px;border:0;border-radius:4px;background:transparent;color:#d1e0f4;cursor:pointer}
.dbs-exclusion-results button:hover,.dbs-exclusion-results button[aria-selected=true]{background:#263c5a}
.dbs-exclusion-result-top{display:flex;align-items:baseline;gap:7px;min-width:0;flex-wrap:wrap}
.dbs-exclusion-result-tag{font-size:10px;color:#9ab4d5;overflow-wrap:anywhere}
.dbs-exclusion-result-source{font-size:9px;color:#879ab4;margin-left:auto}
.dbs-exclusion-result-note{font-size:10px;line-height:1.35;color:#8f9fb4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

export function createExclusionInput({ h, ref, watch, onBeforeUnmount }) {
  return {
    name: "DanbooruExclusionInput",
    props: { modelValue: { type: String, default: "" }, onChange: Function },
    setup(props) {
      const saved = ref(String(props.modelValue || ""));
      const query = ref("");
      const items = ref([]);
      const pending = ref(false);
      const message = ref("");
      const partial = ref(false);
      const open = ref(false);
      const active = ref(-1);
      const listId = `dbs-exclusion-options-${++nextInputId}`;
      let timer = null, controller = null, revision = 0, composing = false, alive = true;

      const stopWatch = watch(() => props.modelValue, value => { saved.value = String(value || ""); });
      function invalidate() {
        revision++;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        controller?.abort();
        controller = null;
      }
      function resetQuery() {
        invalidate();
        query.value = "";
        items.value = [];
        pending.value = false;
        partial.value = false;
        message.value = "";
        active.value = -1;
        open.value = false;
      }
      function write(patterns) {
        const value = patterns.join(", ");
        if (value !== saved.value) {
          saved.value = value;
          props.onChange?.(value);
        }
      }
      function append(patterns) {
        const next = splitExclusionPatterns(saved.value);
        const seen = new Set(next.map(value => value.toLowerCase().replace(/ /g, "_")));
        for (const pattern of patterns) {
          if (pattern && !seen.has(pattern)) { next.push(pattern); seen.add(pattern); }
        }
        write(next);
        resetQuery();
      }
      function choose(item) {
        if (!item || typeof item.tag !== "string" || !item.tag.trim()) return;
        if (SEPARATORS.test(item.tag)) {
          message.value = "此标签含分隔符，暂不能使用现有排除格式保存。";
          return;
        }
        append([literalExclusionPattern(item.tag)]);
      }
      function addManual() {
        const value = query.value.trim();
        if (!value || composing) return;
        if (/[^\x20-\x7e]/.test(value)) {
          message.value = "请从本地建议中选择对应标签。";
          return;
        }
        append(splitExclusionPatterns(value).map(part => part.toLowerCase().replace(/\s+/g, "_")));
      }
      async function lookup(value, token) {
        if (!alive || composing || token !== revision) return;
        timer = null;
        const request = new AbortController();
        controller = request;
        pending.value = true;
        try {
          const params = new URLSearchParams({ q: value, limit: "12" });
          const response = await fetch(`/danbooru_search/exclusion_suggestions?${params}`, { signal: request.signal });
          if (!alive || token !== revision) return;
          if (!response.ok) {
            message.value = response.status === 404 || response.status === 405
              ? "标签联想接口暂不可用，原有排除项仍可使用。" : "本地建议暂不可用，请稍后重试。";
            return;
          }
          const data = await response.json();
          if (!alive || token !== revision) return;
          if (data?.error === "database_unavailable") {
            message.value = "本地词库尚未就绪，原有排除项仍保留。";
            return;
          }
          if (data?.success === false || !Array.isArray(data?.items)) {
            message.value = "本地建议暂不可用，原有排除项仍保留。";
            return;
          }
          const seen = new Set();
          items.value = data.items.filter(item => {
            if (!item || typeof item.tag !== "string" || !item.tag.trim() || seen.has(item.tag)) return false;
            seen.add(item.tag);
            return true;
          }).slice(0, 12);
          partial.value = data.partial === true;
          active.value = -1;
          message.value = !items.value.length ? "暂无本地匹配，可换词继续查找。" : "";
        } catch (error) {
          if (alive && token === revision && error?.name !== "AbortError") message.value = "本地建议暂不可用，原有排除项仍保留。";
        } finally {
          if (alive && token === revision) pending.value = false;
          if (controller === request) controller = null;
        }
      }
      function changeQuery(value) {
        invalidate();
        query.value = String(value || "").slice(0, 100);
        items.value = [];
        pending.value = false;
        partial.value = false;
        active.value = -1;
        message.value = "";
        const valueToFind = query.value.trim();
        open.value = !!valueToFind;
        if (valueToFind && !composing) {
          const token = revision;
          timer = setTimeout(() => lookup(valueToFind, token), 200);
        }
      }
      function keydown(event) {
        if (composing || event.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (!items.value.length) return;
          event.preventDefault(); event.stopPropagation();
          open.value = true;
          active.value = active.value < 0
            ? (event.key === "ArrowDown" ? 0 : items.value.length - 1)
            : (active.value + (event.key === "ArrowDown" ? 1 : -1) + items.value.length) % items.value.length;
        } else if (event.key === "Enter") {
          event.preventDefault(); event.stopPropagation();
          if (open.value && active.value >= 0) choose(items.value[active.value]);
          else addManual();
        } else if (event.key === "Escape") {
          event.stopPropagation();
          invalidate();
          items.value = []; pending.value = false; open.value = false;
        }
      }
      onBeforeUnmount(() => {
        alive = false;
        invalidate();
        if (typeof stopWatch === "function") stopWatch();
      });
      return () => h("div", { class: "dbs-exclusions", "data-dbs-exclusions": "", onPointerdown: event => event.stopPropagation() }, [
        h("style", {}, CSS),
        h("div", { class: "dbs-exclusion-chips" }, splitExclusionPatterns(saved.value).map((pattern, index) => h("span", {
          class: "dbs-exclusion-chip", "data-exclusion-chip": "", key: `${index}:${pattern}`,
        }, [h("span", {}, displayDanbooruTag(pattern)), h("button", {
          type: "button", "aria-label": `移除排除项 ${pattern}`,
          onClick: () => write(splitExclusionPatterns(saved.value).filter((_, position) => position !== index)),
        }, "×")]))),
        h("div", { class: "dbs-exclusion-query-row" }, [h("input", {
          class: "dbs-input-line", "data-exclusion-query": "", value: query.value, maxlength: 100,
          placeholder: "输入中文或英文查找标签", "aria-label": "查找排除标签", role: "combobox",
          "aria-autocomplete": "list", "aria-expanded": open.value && items.value.length > 0,
          "aria-controls": listId, "aria-activedescendant": open.value && active.value >= 0 ? `${listId}-${active.value}` : undefined,
          onInput: event => changeQuery(event.target.value), onKeydown: keydown,
          onFocus: () => { open.value = !!query.value.trim(); }, onBlur: () => { open.value = false; },
          onCompositionstart: () => { composing = true; invalidate(); items.value = []; pending.value = false; },
          onCompositionend: event => { composing = false; changeQuery(event.target.value); },
        }), h("button", { class: "dbs-exclusion-add", type: "button", onClick: addManual }, "添加")]),
        h("div", { class: "dbs-exclusion-hint" }, "中文查找后点选；英文标签或通配符可按 Enter 添加。"),
        pending.value || message.value ? h("div", { class: "dbs-exclusion-status", role: "status", "aria-live": "polite" },
          pending.value ? "正在查找本地标签…" : message.value) : null,
        open.value && items.value.length ? h("ul", { class: "dbs-exclusion-results", id: listId, role: "listbox", onWheel: event => event.stopPropagation() },
          items.value.map((item, index) => h("li", { key: item.tag }, [h("button", {
            type: "button", role: "option", id: `${listId}-${index}`, "aria-selected": active.value === index,
            "data-exclusion-suggestion": "", "data-tag": item.tag,
            onPointerdown: event => event.preventDefault(), onClick: () => choose(item),
          }, [h("span", { class: "dbs-exclusion-result-top" }, [
            h("span", {}, typeof item.translation === "string" && item.translation ? item.translation : displayDanbooruTag(item.tag)),
            h("span", { class: "dbs-exclusion-result-tag" }, item.tag),
            h("span", { class: "dbs-exclusion-result-source" }, MATCH_LABELS[item.matched_by] || "本地匹配"),
          ]), item.note ? h("span", { class: "dbs-exclusion-result-note" }, String(item.note).slice(0, 120)) : null])]))
        ) : null,
        partial.value && items.value.length ? h("div", { class: "dbs-exclusion-hint" }, "当前为有限匹配，可补充关键词缩小范围。") : null,
      ]);
    },
  };
}
