import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { installHiddenWidgetInputCleanup } from "./hidden_widget_inputs.js";
import { createApp, h, ref, reactive, computed, onMounted, onBeforeUnmount, watch } from "../lib/vue.esm-browser.js";
import "./eagle_vue_theme.js";

console.log("[Eagle Suite] director_skill_node.js module loaded", new Date().toISOString());

// ──────────────────────────────────────────────────────────────
// skill工作台从提示词预设中独立出来。
// 复用 /eaglePromptPresets/director_skills 后端存储（共享同一技能库）。
// 选中/编辑的技能内容实时写入 director_skill 输出端口，供 H3 导演台等连线使用。
// ──────────────────────────────────────────────────────────────

const SKILL_WORKBENCH_TITLE = "🦅 skill工作台";
const DIRECTOR_SKILLS_CHANGED = "eagle_director_skills_changed";
const OFFICIAL_H3_SKILL_ID = "official-minimax-h3-prompt-writing";
const OFFICIAL_H3_SKILL_REF = `<!-- eagle-director-skill-ref:${OFFICIAL_H3_SKILL_ID} -->`;

function isOfficialH3Skill(skill) {
  return skill?.id === OFFICIAL_H3_SKILL_ID;
}

// The skill document is user-controlled and is inserted through Vue's
// `innerHTML`.  Keep this renderer dependency-free for ComfyUI 1.x/2.x, but
// always escape source text before adding the small, explicit GFM subset.
function escapeMarkdownHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeMarkdownHref(value) {
  var href = String(value || "").trim();
  if (!/^(?:https?:|mailto:|#|\/(?!\/)|\.\.?\/)/i.test(href)) return "";
  return escapeMarkdownHtml(href);
}

function renderMarkdownInline(value) {
  var tokens = [];
  function token(html) {
    var index = tokens.push(html) - 1;
    return "\u0000DS" + index + "\u0000";
  }

  var html = escapeMarkdownHtml(value);
  // Protect code spans and links before applying emphasis. The source and URL
  // have already been escaped/validated, so the restored tokens remain safe.
  html = html.replace(/`([^`\n]+)`/g, function (_, code) {
    return token('<code class="pp-md-icode">' + code + "</code>");
  });
  html = html.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g, function (_, label, href) {
    var safeHref = safeMarkdownHref(href.replace(/&amp;/g, "&"));
    if (!safeHref) return label;
    return token('<a href="' + safeHref + '" target="_blank" rel="noopener noreferrer">' + label + "</a>");
  });
  html = html
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  return html.replace(/\u0000DS(\d+)\u0000/g, function (_, index) {
    return tokens[Number(index)] || "";
  });
}

function splitMarkdownTableRow(line) {
  var value = String(line || "").trim().replace(/^\|/, "").replace(/\|$/, "");
  var cells = [];
  var current = "";
  var escaped = false;
  var inCode = false;
  for (var i = 0; i < value.length; i += 1) {
    var character = value.charAt(i);
    if (escaped) {
      current += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "`") {
      inCode = !inCode;
      current += character;
    } else if (character === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  if (escaped) current += "\\";
  cells.push(current.trim());
  return cells;
}

function markdownTableAlignments(line) {
  var cells = splitMarkdownTableRow(line);
  if (!cells.length || !cells.every(function (cell) { return /^:?-{3,}:?$/.test(cell); })) return null;
  return cells.map(function (cell) {
    return cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "left";
  });
}

function renderMarkdown(text) {
  if (!text) return "";

  var lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  var output = [];
  var paragraph = [];
  var listType = "";
  var inCode = false;
  var codeFence = "";
  var codeLanguage = "";
  var codeLines = [];

  function flushParagraph() {
    if (!paragraph.length) return;
    output.push('<p class="pp-md-p">' + paragraph.map(renderMarkdownInline).join("<br>") + "</p>");
    paragraph = [];
  }

  function closeList() {
    if (!listType) return;
    output.push("</" + listType + ">");
    listType = "";
  }

  function openList(type) {
    if (listType === type) return;
    closeList();
    listType = type;
    output.push("<" + type + ">");
  }

  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];

    if (inCode) {
      var closingFence = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (closingFence && closingFence[1].charAt(0) === codeFence.charAt(0) && closingFence[1].length >= codeFence.length) {
        output.push('<pre class="pp-md-code"><code' + (codeLanguage ? ' data-language="' + escapeMarkdownHtml(codeLanguage) + '"' : "") + ">" + escapeMarkdownHtml(codeLines.join("\n")) + "</code></pre>");
        inCode = false;
        codeFence = "";
        codeLanguage = "";
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }

    var fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*)?.*$/);
    if (fence) {
      flushParagraph();
      closeList();
      inCode = true;
      codeFence = fence[1];
      codeLanguage = fence[2] || "";
      continue;
    }

    var alignments = i + 1 < lines.length ? markdownTableAlignments(lines[i + 1]) : null;
    if (alignments && line.indexOf("|") >= 0) {
      flushParagraph();
      closeList();
      var headers = splitMarkdownTableRow(line);
      // A separator row defines the GFM column count. Pad/truncate all rows so
      // malformed content cannot break the table layout.
      output.push('<div class="pp-md-table-wrap"><table class="pp-md-table"><thead><tr>' + alignments.map(function (alignment, column) {
        return '<th class="pp-md-align-' + alignment + '">' + renderMarkdownInline(headers[column] || "") + "</th>";
      }).join("") + "</tr></thead><tbody>");
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) {
        var cells = splitMarkdownTableRow(lines[i]);
        output.push("<tr>" + alignments.map(function (alignment, column) {
          return '<td class="pp-md-align-' + alignment + '">' + renderMarkdownInline(cells[column] || "") + "</td>";
        }).join("") + "</tr>");
        i += 1;
      }
      output.push("</tbody></table></div>");
      i -= 1;
      continue;
    }

    var heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      closeList();
      var level = heading[1].length;
      output.push('<h' + level + ' class="pp-md-h">' + renderMarkdownInline(heading[2]) + "</h" + level + ">");
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flushParagraph();
      closeList();
      output.push("<hr>");
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      flushParagraph();
      closeList();
      var quoteLines = [];
      while (i < lines.length) {
        var quote = lines[i].match(/^\s{0,3}>\s?(.*)$/);
        if (!quote) break;
        quoteLines.push(quote[1]);
        i += 1;
      }
      output.push('<blockquote class="pp-md-quote">' + quoteLines.map(renderMarkdownInline).join("<br>") + "</blockquote>");
      i -= 1;
      continue;
    }

    var unordered = line.match(/^\s*[-+*]\s+(?:\[([ xX])\]\s+)?(.*)$/);
    if (unordered) {
      flushParagraph();
      openList("ul");
      var checkbox = unordered[1] == null ? "" : '<input class="pp-md-task" type="checkbox" disabled' + (/x/i.test(unordered[1]) ? " checked" : "") + "> ";
      output.push("<li>" + checkbox + renderMarkdownInline(unordered[2]) + "</li>");
      continue;
    }

    var ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      flushParagraph();
      openList("ol");
      output.push("<li>" + renderMarkdownInline(ordered[1]) + "</li>");
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    closeList();
    paragraph.push(line.trim());
  }

  if (inCode) {
    output.push('<pre class="pp-md-code"><code>' + escapeMarkdownHtml(codeLines.join("\n")) + "</code></pre>");
  }
  flushParagraph();
  closeList();
  return output.join("");
}

function loadStyles() {
  if (document.getElementById("eagle-director-skill-style")) return;
  var style = document.createElement("style");
  style.id = "eagle-director-skill-style";
  style.textContent = `
    .eagle-director-skill-root {
      position:relative; font-size:13px;
      --ppui-theme-bg:var(--comfy-menu-bg, var(--bg-color, #1e1e1e));
      --ppui-text:var(--fg-color, #d4d4d4);
      --ppui-bg:var(--ppui-theme-bg);
      --ppui-panel:color-mix(in srgb, var(--ppui-theme-bg) 94%, var(--ppui-text) 6%);
      --ppui-surface:color-mix(in srgb, var(--ppui-theme-bg) 87%, var(--ppui-text) 13%);
      --ppui-surface-alt:color-mix(in srgb, var(--ppui-theme-bg) 80%, var(--ppui-text) 20%);
      --ppui-hover:color-mix(in srgb, var(--ppui-theme-bg) 73%, var(--ppui-text) 27%);
      --ppui-input:var(--comfy-input-bg, var(--input-bg, color-mix(in srgb, var(--ppui-theme-bg) 97%, #000 3%)));
      --ppui-border:var(--border-color, color-mix(in srgb, var(--ppui-theme-bg) 67%, var(--ppui-text) 33%));
      --ppui-muted:var(--descrip-text, color-mix(in srgb, var(--ppui-text) 62%, var(--ppui-theme-bg) 38%));
      --ppui-primary:var(--p-primary-color, #2f6fd1);
      background:var(--ppui-bg); color:var(--ppui-text);
    }
    .eagle-director-skill-root .ppui-toolbar {
      display:flex; align-items:center; gap:6px; padding:8px 10px;
      background:var(--ppui-panel); border-bottom:1px solid var(--ppui-border); flex-shrink:0;
    }
    .eagle-director-skill-root .ppui-btn {
      background:var(--ppui-surface-alt); color:var(--ppui-text); border:1px solid var(--ppui-border); border-radius:4px;
      padding:4px 10px; cursor:pointer; font-size:12px;
    }
    .eagle-director-skill-root .ppui-btn:hover { background:var(--ppui-hover); }
    .eagle-director-skill-root .ppui-btn.primary { background:var(--ppui-primary); border-color:var(--ppui-primary); color:#fff; }
    .eagle-director-skill-root .ppui-btn.primary:hover { filter:brightness(1.12); }
    .eagle-director-skill-root .ppui-btn:disabled { opacity:.55; cursor:default; }
    .eagle-director-skill-root .ppui-btn-sm { padding:3px 8px; }
    .eagle-director-skill-root .pp-director-layout { display:flex; min-width:0; min-height:0; flex:1 1 auto; overflow:hidden; }
    .eagle-director-skill-root .pp-director-sidebar {
      min-width:150px; flex-shrink:0; overflow-y:auto;
      background:var(--ppui-panel); padding:8px;
    }
    .eagle-director-skill-root .pp-director-splitter {
      flex:0 0 8px; width:8px; position:relative; cursor:col-resize; touch-action:none; user-select:none;
      background:var(--ppui-bg); border-left:1px solid var(--ppui-border); border-right:1px solid var(--ppui-border);
    }
    .eagle-director-skill-root .pp-director-splitter::after {
      content:""; position:absolute; inset:0 2px; background:transparent; transition:background .12s ease;
    }
    .eagle-director-skill-root .pp-director-splitter:hover::after,
    .eagle-director-skill-root .pp-director-splitter:focus-visible::after { background:var(--ppui-primary); outline:none; }
    .eagle-director-skill-root .pp-sidebar-head {
      display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;
    }
    .eagle-director-skill-root .pp-skills-list { display:flex; flex-direction:column; gap:6px; }
    .eagle-director-skill-root .pp-skill-item {
      text-align:left; background:var(--ppui-surface); color:var(--ppui-text); border:1px solid var(--ppui-border);
      border-radius:6px; padding:8px 56px 8px 10px; cursor:pointer; position:relative;
    }
    .eagle-director-skill-root .pp-skill-item:hover { background:var(--ppui-surface-alt); }
    .eagle-director-skill-root .pp-skill-item.enabled { border-color:var(--ppui-primary); background:color-mix(in srgb, var(--ppui-primary) 28%, var(--ppui-bg) 72%); box-shadow:inset 3px 0 var(--ppui-primary); }
    .eagle-director-skill-root .pp-skill-item.enabled:hover { background:color-mix(in srgb, var(--ppui-primary) 38%, var(--ppui-bg) 62%); }
    .eagle-director-skill-root .pp-skill-item.active:not(.enabled) { border-color:#626b7a; outline:1px dashed #626b7a; outline-offset:-3px; }
    .eagle-director-skill-root .pp-skill-name { font-weight:600; overflow-wrap:anywhere; }
    .eagle-director-skill-root .pp-skill-meta { color:var(--ppui-muted); font-size:11px; margin-top:2px; }
    .eagle-director-skill-root .pp-skill-actions { position:absolute; top:6px; right:6px; display:flex; gap:3px; }
    .eagle-director-skill-root .pp-skill-actions button {
      width:20px; height:20px; padding:0;
      display:flex; align-items:center; justify-content:center; border:0; border-radius:4px;
      background:transparent; color:#9aa0aa; font-size:15px; line-height:1; cursor:pointer;
    }
    .eagle-director-skill-root .pp-skill-actions .pp-skill-delete {
      opacity:0; pointer-events:none; transition:opacity .12s ease, background .12s ease, color .12s ease;
    }
    .eagle-director-skill-root .pp-skill-item:hover .pp-skill-delete,
    .eagle-director-skill-root .pp-skill-item:focus-within .pp-skill-delete {
      opacity:1; pointer-events:auto;
    }
    .eagle-director-skill-root .pp-skill-delete:hover,
    .eagle-director-skill-root .pp-skill-delete:focus-visible {
      background:#b84a55; color:#fff; outline:none;
    }
    .eagle-director-skill-root .pp-skill-rename:hover,
    .eagle-director-skill-root .pp-skill-rename:focus-visible {
      background:var(--ppui-primary); color:#fff;
    }
    .eagle-director-skill-root .pp-director-main {
      flex:1 1 auto; min-width:0; min-height:0; overflow-y:auto; padding:12px;
      display:flex; flex-direction:column;
    }
    .eagle-director-skill-root .pp-director-section { margin-bottom:14px; flex:0 0 auto; }
    .eagle-director-skill-root .pp-director-preview-section {
      flex:1 1 180px; min-height:180px; margin-bottom:0; display:flex; flex-direction:column;
    }
    .eagle-director-skill-root .pp-director-document-header {
      display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px; margin-bottom:6px;
      color:var(--ppui-muted); font-size:12px; flex-shrink:0;
    }
    .eagle-director-skill-root .pp-director-document-actions {
      margin-left:auto; display:flex; align-items:center; gap:6px;
    }
    .eagle-director-skill-root .pp-director-document {
      display:flex; flex-direction:column; flex:1 1 0; min-height:0; overflow:hidden;
      background:var(--ppui-input); border:1px solid var(--ppui-border); border-radius:6px;
    }
    .eagle-director-skill-root .pp-director-document:focus-within { border-color:var(--ppui-primary); }
    .eagle-director-skill-root .pp-director-section > label { display:block; margin-bottom:6px; color:var(--ppui-muted); font-size:12px; }
    .eagle-director-skill-root .ds-official-actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:6px; }
    .eagle-director-skill-root .ds-official-actions span { color:var(--ppui-muted); font-size:12px; }
    .eagle-director-skill-root .ds-official-links { display:flex; flex-wrap:wrap; gap:12px; }
    .eagle-director-skill-root .ds-official-links a { color:var(--link-color, #77b7ff); }
    .eagle-director-skill-root .pp-director-editor {
      flex:1 1 0; width:100%; min-height:0; resize:none; overflow:auto;
      font:inherit; font-family:monospace; line-height:1.5;
      background:transparent; color:var(--ppui-text); border:0; outline:none; padding:10px;
    }
    .eagle-director-skill-root .pp-filmstrip-grid {
      display:flex; flex-wrap:wrap; gap:8px; min-height:60px; padding:8px;
      border:1px dashed #444; border-radius:6px;
    }
    .eagle-director-skill-root .pp-filmstrip-item { position:relative; }
    .eagle-director-skill-root .pp-filmstrip-item img {
      width:88px; height:88px; object-fit:cover; border-radius:6px; display:block;
    }
    .eagle-director-skill-root .pp-filmstrip-remove {
      position:absolute; top:-6px; right:-6px; width:20px; height:20px; border-radius:50%;
      border:none; background:#e06c5a; color:#fff; cursor:pointer; line-height:18px; padding:0;
    }
    .eagle-director-skill-root .pp-filmstrip-add {
      width:88px; height:88px; display:flex; align-items:center; justify-content:center;
      border:1px dashed #555; border-radius:6px; color:#8a8a8a; cursor:pointer; font-size:12px; text-align:center;
    }
    .eagle-director-skill-root .pp-preview-markdown {
      padding:10px; flex:1 1 auto; min-height:0; max-height:none;
      overflow:auto; line-height:1.5; overflow-wrap:anywhere;
    }
    .eagle-director-skill-root .pp-preview-markdown p { margin:0 0 8px; }
    .eagle-director-skill-root .pp-preview-markdown p:last-child { margin-bottom:0; }
    .eagle-director-skill-root .pp-preview-markdown ul,
    .eagle-director-skill-root .pp-preview-markdown ol { margin:5px 0 9px; padding-left:22px; }
    .eagle-director-skill-root .pp-preview-markdown li { margin:2px 0; }
    .eagle-director-skill-root .pp-preview-markdown h1,
    .eagle-director-skill-root .pp-preview-markdown h2,
    .eagle-director-skill-root .pp-preview-markdown h3,
    .eagle-director-skill-root .pp-preview-markdown h4,
    .eagle-director-skill-root .pp-preview-markdown h5,
    .eagle-director-skill-root .pp-preview-markdown h6 { color:var(--ppui-text); margin:10px 0 5px; line-height:1.25; }
    .eagle-director-skill-root .pp-preview-markdown h1:first-child,
    .eagle-director-skill-root .pp-preview-markdown h2:first-child,
    .eagle-director-skill-root .pp-preview-markdown h3:first-child,
    .eagle-director-skill-root .pp-preview-markdown h4:first-child,
    .eagle-director-skill-root .pp-preview-markdown h5:first-child,
    .eagle-director-skill-root .pp-preview-markdown h6:first-child { margin-top:0; }
    .eagle-director-skill-root .pp-preview-markdown h1 { font-size:1.52em; }
    .eagle-director-skill-root .pp-preview-markdown h2 { font-size:1.34em; }
    .eagle-director-skill-root .pp-preview-markdown h3 { font-size:1.19em; }
    .eagle-director-skill-root .pp-preview-markdown h4,
    .eagle-director-skill-root .pp-preview-markdown h5,
    .eagle-director-skill-root .pp-preview-markdown h6 { font-size:1.05em; }
    .eagle-director-skill-root .pp-preview-markdown pre { margin:6px 0 9px; background:#000; padding:8px; border-radius:4px; overflow:auto; white-space:pre-wrap; }
    .eagle-director-skill-root .pp-preview-markdown code { background:#000; padding:1px 4px; border-radius:3px; }
    .eagle-director-skill-root .pp-preview-markdown pre code { padding:0; background:transparent; }
    .eagle-director-skill-root .pp-preview-markdown a { color:#77b7ff; text-decoration:none; }
    .eagle-director-skill-root .pp-preview-markdown a:hover { text-decoration:underline; }
    .eagle-director-skill-root .pp-preview-markdown del { color:var(--ppui-muted); }
    .eagle-director-skill-root .pp-preview-markdown blockquote {
      border-left:3px solid #4a9eff; margin:6px 0; padding-left:8px; color:#9fb3c8;
    }
    .eagle-director-skill-root .pp-preview-markdown hr { margin:9px 0; border:0; border-top:1px solid #3a3a3a; }
    .eagle-director-skill-root .pp-md-table-wrap { max-width:100%; margin:8px 0 10px; overflow-x:auto; }
    .eagle-director-skill-root .pp-md-table { width:100%; border-collapse:collapse; background:var(--ppui-panel); }
    .eagle-director-skill-root .pp-md-table th,
    .eagle-director-skill-root .pp-md-table td { min-width:72px; padding:6px 8px; border:1px solid var(--ppui-border); vertical-align:top; }
    .eagle-director-skill-root .pp-md-table th { background:var(--ppui-surface-alt); color:var(--ppui-text); font-weight:700; }
    .eagle-director-skill-root .pp-md-align-left { text-align:left; }
    .eagle-director-skill-root .pp-md-align-center { text-align:center; }
    .eagle-director-skill-root .pp-md-align-right { text-align:right; }
    .eagle-director-skill-root .pp-md-task { width:auto; margin:0 5px 0 0; vertical-align:-1px; pointer-events:none; }
    .eagle-director-skill-root, .eagle-director-skill-root * { box-sizing:border-box; }
    .eagle-director-skill-root .ds-modal-backdrop {
      position:absolute; inset:0; z-index:80; display:flex; align-items:center; justify-content:center;
      padding:16px; background:rgba(5,7,11,.76); backdrop-filter:blur(2px);
    }
    .eagle-director-skill-root .ds-modal {
      width:min(720px,96%); max-height:calc(100% - 24px); display:flex; flex-direction:column;
      border:1px solid var(--ppui-border); border-radius:11px; background:var(--ppui-bg); box-shadow:0 20px 55px rgba(0,0,0,.55); overflow:hidden;
    }
    .eagle-director-skill-root .ds-modal.compact { width:min(430px,94%); }
    .eagle-director-skill-root .ds-modal-head { display:flex; align-items:center; gap:10px; padding:13px 16px; border-bottom:1px solid var(--ppui-border); }
    .eagle-director-skill-root .ds-modal-head h3 { margin:0; font-size:15px; color:var(--ppui-text); }
    .eagle-director-skill-root .ds-modal-head button { margin-left:auto; }
    .eagle-director-skill-root .ds-modal-body { padding:14px 16px; overflow:auto; min-height:0; }
    .eagle-director-skill-root .ds-modal-foot { display:flex; justify-content:flex-end; gap:8px; padding:11px 16px; border-top:1px solid var(--ppui-border); background:var(--ppui-panel); }
    .eagle-director-skill-root .ds-setting-card { margin-bottom:12px; padding:12px; border:1px solid var(--ppui-border); border-radius:9px; background:var(--ppui-surface); }
    .eagle-director-skill-root .ds-setting-card h4 { margin:0 0 10px; color:var(--ppui-text); }
    .eagle-director-skill-root .ds-setting-grid { display:grid; grid-template-columns:1fr 1fr; gap:10px 12px; }
    .eagle-director-skill-root .ds-field { min-width:0; display:flex; flex-direction:column; gap:5px; color:var(--ppui-muted); font-size:12px; }
    .eagle-director-skill-root .ds-field.full { grid-column:1/-1; }
    .eagle-director-skill-root .ds-input { width:100%; height:34px!important; min-height:34px!important; padding:6px 9px; color:var(--ppui-text); background:var(--ppui-input); border:1px solid var(--ppui-border); border-radius:6px; }
    .eagle-director-skill-root .ds-check { display:flex; align-items:center; gap:8px; cursor:pointer; }
    .eagle-director-skill-root .ds-message { margin-top:9px; padding:8px 10px; border-radius:6px; background:#222b38; color:#9fc5f8; white-space:pre-wrap; }
    .eagle-director-skill-root .ds-message.error { background:#3a2025; color:#ff9aa7; }
    .eagle-director-skill-root .ds-toast { position:absolute; right:14px; bottom:38px; z-index:100; max-width:420px; padding:9px 12px; border:1px solid #41628c; border-radius:7px; background:#20334d; color:#dcecff; box-shadow:0 8px 24px rgba(0,0,0,.45); }
    .eagle-director-skill-root .ds-toast.error { border-color:#8d414b; background:#45242a; color:#ffd8dc; }
    @media (max-width:700px) { .eagle-director-skill-root .ds-setting-grid { grid-template-columns:1fr; } .eagle-director-skill-root .ds-field.full { grid-column:auto; } }
  `;
  document.head.appendChild(style);
}

var DirectorSkillApp = {
  name: "DirectorSkillApp",
  props: { node: Object },
  setup: function (props) {
    function nodeWidget(name) {
      var widgets = props.node && Array.isArray(props.node.widgets) ? props.node.widgets : [];
      return widgets.find(function (w) { return w.name === name; });
    }

    var skills = ref([]);
    var selectedSkillId = ref("");
    var enabledSkillIds = ref([]);
    var skillContent = ref("");
    var skillFilmstrip = ref([]);
    var documentMode = ref("preview");
    var filmstripUploading = ref(false);
    var skillsLoading = ref(false);
    var installingOfficialH3 = ref(false);
    var pendingSkillLoad = Promise.resolve(false);
    var libraryDisposed = false;
    var errorMsg = ref("");
    var infoMsg = ref("");
    var storagePath = ref("");
    var storageSource = ref("eagle");
    var exportInput = ref(null);
    var settingsOpen = ref(false);
    var settingsLoading = ref(false);
    var settingsSaving = ref(false);
    var settingsTesting = ref(false);
    var settingsSyncing = ref(false);
    var settingsMessage = reactive({ text: "", error: false });
    var toast = reactive({ visible: false, text: "", error: false });
    var dialog = reactive({ visible: false, mode: "text", title: "", message: "", value: "", confirmText: "确定", action: null });
    var config = reactive({
      obsidian: {
        enabled: false,
        api_url: "https://127.0.0.1:27124",
        api_key: "",
        vault_path: "",
        prompts_folder: "ComfyUI/Prompts",
        director_skills_folder: "ComfyUI/DirectorSkills",
        director_skills_file: "Eagle Director Skills.md"
      },
      director_skills: { source: "eagle", custom_path: "", filmstrip_megapixels: 1.0 },
      local_paths: [], auto_sync: true, default_category: "自定义"
    });
    var toastTimer = 0;
    var sidebarRatio = ref(0.28);
    var activeSplitCleanup = null;

    function restoreSplitLayout() {
      var savedSplit = props.node.properties && props.node.properties.eagle_director_skill_split_layout;
      var savedRatio = Number(savedSplit && savedSplit.sidebar_ratio);
      sidebarRatio.value = Math.max(0.18, Math.min(0.58, Number.isFinite(savedRatio) ? savedRatio : 0.28));
    }
    restoreSplitLayout();

    function persistSplitLayout(commit) {
      props.node.properties = props.node.properties || {};
      props.node.properties.eagle_director_skill_split_layout = {
        version: 1,
        sidebar_ratio: Number(sidebarRatio.value.toFixed(5))
      };
      props.node.setDirtyCanvas?.(true, true);
      if (commit) props.node.graph?.change?.();
    }

    function stopSplitDrag() {
      if (activeSplitCleanup) activeSplitCleanup();
    }

    function beginSidebarResize(event) {
      if (event.pointerType !== "touch" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stopSplitDrag();
      var target = event.currentTarget;
      var layout = target && target.parentElement;
      var rect = layout && layout.getBoundingClientRect ? layout.getBoundingClientRect() : null;
      if (!target || !rect || rect.width < 1) return;
      var pointerId = event.pointerId;
      var startX = event.clientX;
      var startPixels = sidebarRatio.value * rect.width;
      var oldCursor = document.body.style.cursor;
      var oldUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      target.setPointerCapture?.(pointerId);

      function move(moveEvent) {
        if (moveEvent.pointerId !== pointerId) return;
        moveEvent.preventDefault();
        var width = Math.max(1, layout.getBoundingClientRect().width);
        var minPixels = Math.min(180, width * 0.42);
        var maxPixels = Math.max(minPixels, width - Math.min(320, width * 0.52));
        var pixels = Math.max(minPixels, Math.min(maxPixels, startPixels + moveEvent.clientX - startX));
        sidebarRatio.value = Math.max(0.18, Math.min(0.58, pixels / width));
        persistSplitLayout(false);
      }

      function finish(finishEvent) {
        if (finishEvent && finishEvent.pointerId != null && finishEvent.pointerId !== pointerId) return;
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", finish);
        target.removeEventListener("pointercancel", finish);
        target.removeEventListener("lostpointercapture", finish);
        if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
        document.body.style.cursor = oldCursor;
        document.body.style.userSelect = oldUserSelect;
        if (activeSplitCleanup === finish) activeSplitCleanup = null;
        persistSplitLayout(true);
      }

      activeSplitCleanup = finish;
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", finish);
      target.addEventListener("pointercancel", finish);
      target.addEventListener("lostpointercapture", finish);
    }

    props.node._dsStopSplitDrag = stopSplitDrag;
    props.node._dsRestoreSplitLayout = restoreSplitLayout;

    function showToast(text, error) {
      toast.text = String(text || "");
      toast.error = !!error;
      toast.visible = true;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toast.visible = false; }, 3200);
    }

    async function readJsonResponse(response, label) {
      var text = await response.text();
      if (!text.trim()) {
        throw new Error(label + "：HTTP " + response.status + " 返回空响应，请重启 ComfyUI 后重试");
      }
      var data;
      try {
        data = JSON.parse(text);
      } catch (error) {
        throw new Error(label + "：HTTP " + response.status + " 返回了非 JSON 响应");
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error || (label + "失败（HTTP " + response.status + "）"));
      }
      return data;
    }

    function jsonRequest(path, payload, method) {
      // Some recent ComfyUI frontend builds clone/normalize RequestInit inside
      // api.fetchApi and can drop a string body for custom-node POST routes.
      // Use the same-origin browser fetch directly for JSON mutations while
      // retaining api.apiURL for installations mounted under a URL prefix.
      var url = api && typeof api.apiURL === "function" ? api.apiURL(path) : path;
      return fetch(url, {
        method: method || "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json;charset=UTF-8" },
        body: JSON.stringify(payload || {}),
        credentials: "same-origin",
        cache: "no-store"
      });
    }

    function getRequest(path) {
      var url = api && typeof api.apiURL === "function" ? api.apiURL(path) : path;
      return fetch(url, {
        method: "GET",
        headers: { "Accept": "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      });
    }

    function openTextDialog(title, initialValue, action) {
      Object.assign(dialog, { visible: true, mode: "text", title: title, message: "", value: initialValue || "", confirmText: "确定", action: action });
    }

    function openConfirmDialog(title, message, action) {
      Object.assign(dialog, { visible: true, mode: "confirm", title: title, message: message, value: "", confirmText: "删除", action: action });
    }

    async function confirmDialog() {
      var action = dialog.action;
      var value = dialog.value.trim();
      if (dialog.mode === "text" && !value) return;
      dialog.visible = false;
      dialog.action = null;
      if (typeof action === "function") await action(value);
    }

    async function loadSettings() {
      settingsLoading.value = true;
      settingsMessage.text = "";
      try {
        var response = await getRequest("/eaglePromptPresets/config/read");
        var data = await readJsonResponse(response, "读取设置");
        Object.assign(config, data.data || {});
        config.obsidian = Object.assign({
          enabled: false, api_url: "https://127.0.0.1:27124", api_key: "", vault_path: "",
          prompts_folder: "ComfyUI/Prompts", director_skills_folder: "ComfyUI/DirectorSkills", director_skills_file: "Eagle Director Skills.md"
        }, (data.data && data.data.obsidian) || {});
        config.director_skills = Object.assign(
          { source: "eagle", custom_path: "", filmstrip_megapixels: 1.0 },
          (data.data && data.data.director_skills) || {}
        );
        config.director_skills.filmstrip_megapixels = Math.min(
          10, Math.max(1, Number(config.director_skills.filmstrip_megapixels) || 1)
        );
      } catch (error) {
        settingsMessage.text = error.message || String(error);
        settingsMessage.error = true;
      } finally { settingsLoading.value = false; }
    }

    async function openSettings() {
      settingsOpen.value = true;
      await loadSettings();
    }

    async function saveSettings(closeAfter) {
      settingsSaving.value = true;
      settingsMessage.text = "";
      try {
        config.director_skills.filmstrip_megapixels = Math.min(
          10, Math.max(1, Number(config.director_skills.filmstrip_megapixels) || 1)
        );
        var response = await jsonRequest("/eaglePromptPresets/config", { config: config });
        var data = await readJsonResponse(response, "保存设置");
        if (!response.ok || !data.success) throw new Error(data.error || "保存设置失败");
        settingsMessage.text = "设置已保存";
        settingsMessage.error = false;
        showToast("skill工作台设置已保存", false);
        await refreshSharedLibrary();
        if (closeAfter) settingsOpen.value = false;
        return true;
      } catch (error) {
        settingsMessage.text = error.message || String(error);
        settingsMessage.error = true;
        return false;
      } finally { settingsSaving.value = false; }
    }

    async function testObsidian() {
      settingsTesting.value = true;
      settingsMessage.text = "";
      try {
        var payload = Object.assign({}, config.obsidian, { prompts_folder: config.obsidian.director_skills_folder });
        var response = await jsonRequest("/eaglePromptPresets/test_obsidian", payload);
        var data = await readJsonResponse(response, "测试 Obsidian 连接");
        if (!response.ok || !data.success) throw new Error(data.error || "连接失败");
        settingsMessage.text = data.message || "Obsidian Vault 连接正常";
        settingsMessage.error = false;
      } catch (error) {
        settingsMessage.text = error.message || String(error);
        settingsMessage.error = true;
      } finally { settingsTesting.value = false; }
    }

    async function syncObsidian() {
      settingsSyncing.value = true;
      settingsMessage.text = "";
      try {
        if (!await saveSettings(false)) return;
        var response = await jsonRequest("/eaglePromptPresets/director_skills/sync_obsidian", {});
        var data = await readJsonResponse(response, "同步 Obsidian 技能库");
        if (!response.ok || !data.success) throw new Error(data.error || "同步失败");
        settingsMessage.text = (data.message || "同步完成") + "\n" + (data.path || "");
        settingsMessage.error = false;
        await refreshSharedLibrary();
        showToast("Obsidian 导演技能已同步", false);
      } catch (error) {
        settingsMessage.text = error.message || String(error);
        settingsMessage.error = true;
      } finally { settingsSyncing.value = false; }
    }

    var selectedSkill = computed(function () {
      return skills.value.find(function (s) { return s.id === selectedSkillId.value; }) || null;
    });

    function hasUnsavedChanges(skill) {
      return skillContent.value !== (skill?.content || "") ||
        JSON.stringify(skillFilmstrip.value) !== JSON.stringify(skill?.filmstrip || []);
    }

    function persistUiState() {
      var w = nodeWidget("ui_state");
      if (w) w.value = JSON.stringify({
        selectedSkillId: selectedSkillId.value,
        enabledSkillIds: enabledSkillIds.value.slice()
      });
      props.node.graph?.change?.();
      props.node.setDirtyCanvas(true, true);
    }

    function compiledSkillMarkdown() {
      var active = skills.value.filter(function (skill) {
        return enabledSkillIds.value.indexOf(skill.id) >= 0;
      });
      return active.map(function (skill) {
        if (isOfficialH3Skill(skill)) return OFFICIAL_H3_SKILL_REF;
        var meta = [];
        if (typeof skill.id === "string" && /^[A-Za-z0-9_.-]+$/.test(skill.id)) meta.push("id: " + skill.id);
        if (skill.category) meta.push("category: " + skill.category);
        if (Array.isArray(skill.tasks) && skill.tasks.length) meta.push("tasks: " + skill.tasks.join(", "));
        return [
          "## " + (skill.name || "Director Skill"),
          meta.length ? "> " + meta.join(" | ") : "",
          skill.id === selectedSkillId.value ? skillContent.value : (skill.content || "")
        ].filter(Boolean).join("\n\n");
      }).join("\n\n---\n\n");
    }

    function selectedSkillMarkdown() {
      var skill = selectedSkill.value;
      var content = String(skillContent.value || "").trim();
      if (!skill && !content) return "";
      return "# " + ((skill && skill.name) || "未命名技能") + (content ? "\n\n" + content : "");
    }

    function pushToOutput() {
      var w = nodeWidget("director_skill");
      if (w) {
        w.value = compiledSkillMarkdown();
        if (typeof w.callback === "function") w.callback(w.value, w, props.node);
        if (props.node.graph) props.node.graph.change();
        props.node.setDirtyCanvas(true, true);
      }
    }

    function toggleSkill(skill) {
      var index = enabledSkillIds.value.indexOf(skill.id);
      if (isOfficialH3Skill(skill) && !skill.available && index < 0) return;
      if (index >= 0) enabledSkillIds.value.splice(index, 1);
      else enabledSkillIds.value.push(skill.id);
      pushToOutput();
      persistUiState();
    }

    function loadSkills(preserveDraft) {
      pendingSkillLoad = pendingSkillLoad.then(function () { return readSkills(preserveDraft); });
      return pendingSkillLoad;
    }

    function onSharedSkillsChanged() {
      loadSkills(true);
    }

    function refreshSharedLibrary() {
      api.dispatchEvent(new Event(DIRECTOR_SKILLS_CHANGED));
      return pendingSkillLoad;
    }

    async function readSkills(preserveDraft) {
      if (libraryDisposed) return false;
      skillsLoading.value = true;
      try {
        var resp = await getRequest("/eaglePromptPresets/director_skills/list");
        var data = await readJsonResponse(resp, "加载技能");
        if (libraryDisposed) return false;

        var previous = selectedSkill.value;
        var hasDraft = preserveDraft && previous && !isOfficialH3Skill(previous) && hasUnsavedChanges(previous);
        skills.value = Array.isArray(data.data) ? data.data.slice().sort(function (first, second) {
          return Number(isOfficialH3Skill(second)) - Number(isOfficialH3Skill(first));
        }) : [];
        storagePath.value = data.storage_path || storagePath.value;
        storageSource.value = data.effective_source || data.source || "eagle";
        errorMsg.value = "";

        if (!skills.value.length) {
          // 空库是正常状态，给友好提示，不当作错误
          infoMsg.value = "暂无导演技能，点击「+ 新建」创建第一个技能。";
          selectedSkillId.value = "";
          documentMode.value = "preview";
          enabledSkillIds.value = [];
          skillContent.value = "";
          skillFilmstrip.value = [];
          pushToOutput();
          persistUiState();
          return true;
        }
        infoMsg.value = data.fallback_reason ? ("技能库已回退到 " + storageSource.value + "：" + data.fallback_reason) : "";

        var st = {};
        try {
          var uw = nodeWidget("ui_state");
          st = (uw && uw.value ? JSON.parse(uw.value) : {}) || {};
        } catch (e) { st = {}; }
        var defaultSkill = skills.value.find(function (skill) { return !isOfficialH3Skill(skill); });
        enabledSkillIds.value = Array.isArray(st.enabledSkillIds)
          ? st.enabledSkillIds.filter(function (id) {
              return skills.value.some(function (skill) { return skill.id === id; });
            })
          : (defaultSkill ? [defaultSkill.id] : []);
        var restored = skills.value.find(function (skill) { return skill.id === st.selectedSkillId; }) || defaultSkill || skills.value[0];
        if (hasDraft && restored.id === previous.id) {
          pushToOutput();
          persistUiState();
        } else {
          selectSkill(restored);
        }
        return true;
      } catch (e) {
        console.error("加载导演技能失败:", e);
        infoMsg.value = "";
        errorMsg.value = "加载技能失败：" + (e.message || "未知错误") + "\n请检查 ComfyUI 后端日志。";
        return false;
      } finally {
        skillsLoading.value = false;
      }
    }

    async function refreshSkillsVue() {
      if (skillsLoading.value) return;
      await loadSettings();
      var loaded = await loadSkills();
      if (loaded) showToast("技能库已刷新，共 " + skills.value.length + " 项", false);
    }

    function selectSkill(skill, toggleOutput) {
      if (!skill) return;
      if (selectedSkillId.value !== skill.id) documentMode.value = "preview";
      selectedSkillId.value = skill.id;
      skillContent.value = skill.content || "";
      skillFilmstrip.value = Array.isArray(skill.filmstrip) ? skill.filmstrip.slice() : [];
      if (toggleOutput) toggleSkill(skill);
      else {
        pushToOutput();
        persistUiState();
      }
    }

    function toggleSkillFromList(skill) {
      selectSkill(skill, !isOfficialH3Skill(skill));
    }

    async function installOfficialH3Skill() {
      if (installingOfficialH3.value) return;
      installingOfficialH3.value = true;
      try {
        var response = await jsonRequest("/eaglePromptPresets/director_skills/install_official_h3", {});
        await readJsonResponse(response, "安装 MiniMax H3 官方技能");
        await refreshSharedLibrary();
        showToast("MiniMax H3 官方技能已安装", false);
      } catch (error) {
        showToast(error.message || String(error), true);
      } finally {
        installingOfficialH3.value = false;
      }
    }

    function exportSkillsVue() {
      try {
        var items = skills.value.filter(function (skill) { return !isOfficialH3Skill(skill); });
        var blob = new Blob([JSON.stringify(items, null, 2)], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        var anchor = document.createElement("a");
        anchor.href = url; anchor.download = "eagle_director_skills.json"; anchor.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 500);
      } catch (error) { showToast("导出失败：" + error.message, true); }
    }

    function importSkillsVue(file) {
      if (!file) return;
      var reader = new FileReader();
      reader.onload = async function () {
        var last = null;
        var imported = 0;
        try {
          var list = JSON.parse(reader.result);
          if (!Array.isArray(list)) throw new Error("文件格式应为技能数组 JSON");
          for (var item of list) {
            if (isOfficialH3Skill(item)) continue;
            var skill = Object.assign({ category: "custom", tasks: ["script", "shots", "dialogue"], tags: [], content: "", filmstrip: [] }, item || {});
            var response = await jsonRequest("/eaglePromptPresets/director_skills", { skill: skill });
            var data = await readJsonResponse(response, "导入导演技能");
            last = data.data.id;
            imported++;
          }
          showToast("已导入 " + imported + " 个技能", false);
        } catch (error) {
          showToast((imported ? "已导入 " + imported + " 个技能，其余导入失败：" : "导入失败：") + error.message, true);
        } finally {
          if (imported) {
            await refreshSharedLibrary();
            selectSkill(skills.value.find(function (item) { return item.id === last; }));
          }
        }
      };
      reader.readAsText(file);
    }

    function createSkillVue() {
      openTextDialog("新建导演技能", "新技能", async function (name) {
        try {
          var response = await jsonRequest("/eaglePromptPresets/director_skills", {
            skill: { name: name, category: "custom", tasks: ["script", "shots", "dialogue"], tags: [], content: "", filmstrip: [] }
          });
          var data = await readJsonResponse(response, "新建导演技能");
          if (!response.ok || !data.success) throw new Error(data.error || "新建失败");
          await refreshSharedLibrary();
          selectSkill(skills.value.find(function (item) { return item.id === data.data.id; }));
          documentMode.value = "source";
          showToast("已新建技能：" + name, false);
        } catch (error) { showToast("新建失败：" + error.message, true); }
      });
    }

    async function saveSkillWithNameVue(name) {
      if (isOfficialH3Skill(selectedSkill.value)) return;
      try {
        var source = selectedSkill.value || {};
        var skill = {
          ...source, name: name, content: skillContent.value, filmstrip: skillFilmstrip.value.slice()
        };
        var response = await jsonRequest("/eaglePromptPresets/director_skills", { skill: skill });
        var data = await readJsonResponse(response, "保存导演技能");
        if (!response.ok || !data.success) throw new Error(data.error || "保存失败");
        selectedSkillId.value = data.data.id;
        await refreshSharedLibrary();
        selectSkill(skills.value.find(function (item) { return item.id === data.data.id; }));
        showToast("导演技能已保存", false);
      } catch (error) { showToast("保存失败：" + error.message, true); }
    }

    function saveSkillVue() {
      if (selectedSkill.value) return saveSkillWithNameVue(selectedSkill.value.name);
      else openTextDialog("保存导演技能", "新技能", saveSkillWithNameVue);
    }

    function renameSkillVue(skill) {
      openTextDialog("重命名导演技能", skill.name, async function (name) {
        if (name === skill.name) return;
        try {
          var response = await jsonRequest("/eaglePromptPresets/director_skills/rename", { id: skill.id, name: name });
          var data = await readJsonResponse(response, "重命名导演技能");
          skills.value = skills.value.map(function (item) { return item.id === skill.id ? data.data : item; });
          pushToOutput();
          showToast("已重命名技能：" + data.data.name, false);
        } catch (error) { showToast("重命名失败：" + error.message, true); }
      });
    }

    function deleteSkillVue(skill) {
      skill = skill || selectedSkill.value;
      if (!skill || isOfficialH3Skill(skill)) return;
      openConfirmDialog("删除导演技能", "确定删除“" + skill.name + "”吗？", async function () {
        try {
          var response = await jsonRequest("/eaglePromptPresets/director_skills/delete", { id: skill.id });
          var data = await readJsonResponse(response, "删除导演技能");
          if (!response.ok || !data.success) throw new Error(data.error || "删除失败");
          var deletedSelected = selectedSkillId.value === skill.id;
          enabledSkillIds.value = enabledSkillIds.value.filter(function (id) { return id !== skill.id; });
          if (deletedSelected) {
            selectedSkillId.value = "";
            documentMode.value = "preview";
            skillContent.value = "";
            skillFilmstrip.value = [];
          }
          persistUiState();
          pushToOutput();
          await refreshSharedLibrary();
          showToast("技能已删除", false);
        } catch (error) { showToast("删除失败：" + error.message, true); }
      });
    }

    async function uploadFilmstripImageVue(file) {
      if (isOfficialH3Skill(selectedSkill.value)) return;
      if (!file || !String(file.type || "").startsWith("image/")) { showToast("请选择图片文件", true); return; }
      var filmstrip = skillFilmstrip.value;
      filmstripUploading.value = true;
      try {
        var body = new FormData();
        body.append("file", file, file.name || "filmstrip.png");
        body.append("megapixels", String(Math.min(10, Math.max(1, Number(config.director_skills.filmstrip_megapixels) || 1))));
        var response = await api.fetchApi("/eaglePromptPresets/upload_filmstrip", { method: "POST", body: body });
        var data = await readJsonResponse(response, "上传素材胶片");
        if (!response.ok || !data.success) throw new Error(data.error || "上传失败");
        filmstrip.push(data.path);
        showToast(data.width && data.height
          ? "素材已处理为 " + data.width + "×" + data.height + "（" + Number(data.megapixels || 0).toFixed(2) + " MP）"
          : "素材已上传", false);
      } catch (error) { showToast(error.message || String(error), true); }
      finally { filmstripUploading.value = false; }
    }

    function applyToOutputVue() { pushToOutput(); showToast("已更新技能输出端口", false); }

    function removeFilmstripImage(index) { skillFilmstrip.value.splice(index, 1); }

    // 编辑时实时同步到输出端口（供 H3 导演台等连线消费）
    watch(skillContent, function () { pushToOutput(); });

    function coverUrl(path) {
      if (!path) return "";
      if (path.startsWith("http") || path.startsWith("data:") || path.startsWith("/")) return path;
      return "/eaglePromptPresets/filmstrip?path=" + encodeURIComponent(path);
    }

    function officialSourceLink(url, label) {
      return /^https:\/\//i.test(url || "") ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, label) : null;
    }

    onMounted(function () {
      loadStyles();
      props.node._dsReloadSkills = loadSkills;
      api.addEventListener(DIRECTOR_SKILLS_CHANGED, onSharedSkillsChanged);
      loadSkills();
      loadSettings();
    });

    onBeforeUnmount(function () {
      libraryDisposed = true;
      api.removeEventListener(DIRECTOR_SKILLS_CHANGED, onSharedSkillsChanged);
      stopSplitDrag();
      clearTimeout(toastTimer);
      toastTimer = 0;
      if (props.node._dsStopSplitDrag === stopSplitDrag) delete props.node._dsStopSplitDrag;
      if (props.node._dsRestoreSplitLayout === restoreSplitLayout) delete props.node._dsRestoreSplitLayout;
      if (props.node._dsReloadSkills === loadSkills) delete props.node._dsReloadSkills;
    });

    return function () {
      var officialSkill = isOfficialH3Skill(selectedSkill.value) ? selectedSkill.value : null;
      var officialEnabled = officialSkill && enabledSkillIds.value.includes(officialSkill.id);
      var documentDirty = !officialSkill && hasUnsavedChanges(selectedSkill.value);
      var sourceMode = documentMode.value === "source";
      return h("div", {
        class: "ppui-root eagle-director-skill-root",
        style: "height:100%;display:flex;flex-direction:column;overflow:hidden;"
      }, [
        h("div", { class: "ppui-toolbar" }, [
          h("h3", { style: { margin: "0 8px 0 0", fontSize: "14px" } }, SKILL_WORKBENCH_TITLE),
          h("button", { class: "ppui-btn ppui-btn-sm primary", onClick: createSkillVue }, "+ 新建"),
          h("span", { style: { color: "#8a8a8a", fontSize: "11px" } }, "已组合 " + enabledSkillIds.value.length + " 项"),
          h("button", { class: "ppui-btn primary", onClick: applyToOutputVue,
            title: "director_skill 接 Eagle 节点，any 传递 Markdown 正文，也可连接 Qwen TE 的「skill加载器」" }, "输出到端口"),
          h("span", { style: { flex: "1 1 auto" } }),
          h("button", {
            class: "ppui-btn",
            disabled: skillsLoading.value,
            title: "重新读取设置来源和技能文件",
            onClick: refreshSkillsVue
          }, skillsLoading.value ? "刷新中…" : "⟳ 刷新"),
          h("button", { class: "ppui-btn", onClick: exportSkillsVue }, "⬇ 导出"),
          h("button", { class: "ppui-btn", onClick: function () { if (exportInput.value) exportInput.value.click(); } }, "⬆ 导入"),
          h("input", {
            ref: exportInput, type: "file", accept: "application/json,.json", style: "display:none",
            onChange: function (e) {
              importSkillsVue(e.target.files && e.target.files[0]);
              e.target.value = "";
            }
          }),
          h("button", { class: "ppui-btn", title: "设置与 Obsidian 同步", onClick: openSettings }, "⚙ 设置")
        ]),

        errorMsg.value
          ? h("div", { style: { padding: "10px", color: "#e06c5a", whiteSpace: "pre-wrap" } }, errorMsg.value)
          : h("div", { style: { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: "0" } }, [
              infoMsg.value
                ? h("div", { style: { padding: "10px", color: "#61afef", background: "#1e2a3a", borderBottom: "1px solid #2f455a" } }, infoMsg.value)
                : null,
              h("div", { class: "pp-director-layout" }, [
                h("aside", {
                  class: "pp-director-sidebar",
                  style: { flex: "0 0 " + (sidebarRatio.value * 100).toFixed(3) + "%", width: "auto" }
                }, [
                  h("div", { class: "pp-skills-list" },
                  skills.value.map(function (skill) {
                    var enabled = enabledSkillIds.value.indexOf(skill.id) >= 0;
                    var official = isOfficialH3Skill(skill);
                    return h("div", {
                      key: skill.id,
                      role: "button",
                      tabindex: "0",
                      class: [
                        "pp-skill-item",
                        selectedSkillId.value === skill.id ? "active" : "",
                        enabled ? "enabled" : ""
                      ],
                      title: official ? "查看 MiniMax H3 官方技能" : (enabled ? "已启用，点击取消" : "未启用，点击加入输出"),
                      onClick: function () { toggleSkillFromList(skill); },
                      onKeydown: function (event) {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          toggleSkillFromList(skill);
                        }
                      }
                    }, [
                      h("div", { class: "pp-skill-name" }, skill.name || "未命名技能"),
                      h("div", { class: "pp-skill-meta" }, official ? (skill.available ? "官方原文 · 已安装" : "官方原文 · 待安装") : [
                        (skill.filmstrip ? skill.filmstrip.length : 0) + " 个素材",
                        " · ",
                        skill.updated_at ? new Date(skill.updated_at).toLocaleDateString() : ""
                      ]),
                      official ? null : h("div", { class: "pp-skill-actions" }, [
                        h("button", {
                          type: "button", class: "pp-skill-rename",
                          title: "重命名技能", "aria-label": "重命名“" + (skill.name || "未命名技能") + "”",
                          onClick: function (event) { event.stopPropagation(); renameSkillVue(skill); },
                          onKeydown: function (event) { event.stopPropagation(); }
                        }, "✎"),
                        h("button", {
                          type: "button", class: "pp-skill-delete",
                          title: "删除“" + (skill.name || "未命名技能") + "”",
                          "aria-label": "删除“" + (skill.name || "未命名技能") + "”",
                          onClick: function (event) { event.stopPropagation(); deleteSkillVue(skill); },
                          onKeydown: function (event) { event.stopPropagation(); }
                        }, "×")
                      ])
                    ]);
                  })
                )
              ]),
              h("div", {
                class: "pp-director-splitter",
                role: "separator",
                tabindex: "0",
                "aria-orientation": "vertical",
                title: "拖拽调整技能列表与编辑区比例",
                onPointerdown: beginSidebarResize,
                onKeydown: function(event) {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  sidebarRatio.value = Math.max(0.18, Math.min(0.58, sidebarRatio.value + (event.key === "ArrowLeft" ? -0.02 : 0.02)));
                  persistSplitLayout(true);
                }
              }),
              h("div", { class: "pp-director-main" }, [
                officialSkill ? h("div", { class: "pp-director-section" }, [
                  h("div", { class: "ds-official-actions" }, [
                    h("span", {}, officialSkill.available ? "已本地安装 · 只读" : "安装后可离线预览和使用"),
                    !officialSkill.available ? h("button", {
                      class: "ppui-btn primary", disabled: installingOfficialH3.value, onClick: installOfficialH3Skill
                    }, installingOfficialH3.value ? "安装中…" : "安装官方 Skill") : null,
                    officialSkill.available || officialEnabled ? h("button", {
                      class: ["ppui-btn", officialEnabled ? "" : "primary"],
                      "aria-pressed": !!officialEnabled,
                      onClick: function () { toggleSkill(officialSkill); }
                    }, officialEnabled ? "取消输出" : "加入输出") : null
                  ]),
                  h("div", { class: "ds-official-links" }, [
                    officialSourceLink(officialSkill.source_url, "官方原文"),
                    officialSourceLink(officialSkill.license_url, "许可条款")
                  ])
                ]) : null,
                officialSkill ? null : h("div", { class: "pp-director-section" }, [
                  h("label", {}, "🎞️ 素材胶片"),
                  h("div", {
                    class: "pp-filmstrip-grid",
                    onDragover: function (e) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
                    onDrop: function (e) {
                      e.preventDefault();
                      uploadFilmstripImageVue(e.dataTransfer.files && e.dataTransfer.files[0]);
                    }
                  }, [
                    skillFilmstrip.value.map(function (path, index) {
                      return h("div", { class: "pp-filmstrip-item" }, [
                        h("img", { src: coverUrl(path), loading: "lazy" }),
                        h("button", {
                          class: "pp-filmstrip-remove",
                          onClick: function () { removeFilmstripImage(index); }
                        }, "×")
                      ]);
                    }),
                    h("label", { class: "pp-filmstrip-add" }, [
                      filmstripUploading.value ? "上传中..." : "+ 添加素材",
                      h("input", {
                        type: "file",
                        accept: "image/*",
                        style: "display:none",
                        onChange: function (e) { uploadFilmstripImageVue(e.target.files && e.target.files[0]); }
                      })
                    ])
                  ])
                ]),
                officialSkill && !officialSkill.available ? null : h("div", { class: "pp-director-section pp-director-preview-section" }, [
                  h("div", { class: "pp-director-document-header" }, [
                    h("span", {}, "技能文档（Markdown）"),
                    documentDirty ? h("span", { role: "status" }, "未保存") : null,
                    h("div", { class: "pp-director-document-actions" }, [
                      h("button", {
                        type: "button", class: ["ppui-btn ppui-btn-sm", sourceMode ? "primary" : ""],
                        "aria-pressed": sourceMode,
                        onClick: function () { documentMode.value = "source"; }
                      }, "源码"),
                      h("button", {
                        type: "button", class: ["ppui-btn ppui-btn-sm", sourceMode ? "" : "primary"],
                        "aria-pressed": !sourceMode,
                        onClick: function () { documentMode.value = "preview"; }
                      }, "预览"),
                      h("button", {
                        type: "button", class: ["ppui-btn ppui-btn-sm", documentDirty ? "primary" : ""],
                        disabled: !!officialSkill, onClick: saveSkillVue
                      }, "保存")
                    ])
                  ]),
                  h("div", { class: "pp-director-document", key: selectedSkillId.value }, [
                    sourceMode ? h("textarea", {
                      class: "pp-director-editor", value: skillContent.value,
                      readonly: !!officialSkill, spellcheck: false,
                      "aria-label": "技能文档源码",
                      placeholder: "输入导演技能说明，支持 Markdown 格式…",
                      onInput: officialSkill ? undefined : function (event) { skillContent.value = event.target.value; }
                    }) : h("div", {
                      class: "pp-preview-markdown",
                      innerHTML: selectedSkillMarkdown()
                        ? renderMarkdown(selectedSkillMarkdown())
                        : '<span style="color:var(--ppui-muted)">当前技能暂无可预览内容</span>'
                    })
                  ])
                ])
              ])
              ])
            ]),
        h("div", {
          class: "ppui-statusbar",
          style: { padding: "6px 10px", borderTop: "1px solid #2f455a", color: "#8a8a8a", fontSize: "11px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: "0 0 auto" },
          title: storagePath.value
        }, "📁 存储路径：" + (storagePath.value || "（未知）")),

        settingsOpen.value ? h("div", { class: "ds-modal-backdrop", onClick: function () { settingsOpen.value = false; } }, [
          h("div", { class: "ds-modal", onClick: function (event) { event.stopPropagation(); } }, [
            h("div", { class: "ds-modal-head" }, [
              h("h3", {}, SKILL_WORKBENCH_TITLE + "设置"),
              h("button", { class: "ppui-btn", onClick: function () { settingsOpen.value = false; } }, "×")
            ]),
            h("div", { class: "ds-modal-body" }, settingsLoading.value ? [h("div", {}, "正在读取设置…")] : [
              h("section", { class: "ds-setting-card" }, [
                h("h4", {}, "🦅 技能读取源"),
                h("label", { class: "ds-field" }, [
                  h("span", {}, "默认来源"),
                  h("select", {
                    class: "ds-input",
                    value: config.director_skills.source || "eagle",
                    onChange: function (event) { config.director_skills.source = event.target.value; }
                  }, [
                    h("option", { value: "eagle" }, "Eagle 节点技能库（默认）"),
                    h("option", { value: "obsidian" }, "Obsidian Markdown 技能库"),
                    h("option", { value: "custom" }, "自定义 JSON 文件或目录")
                  ])
                ]),
                config.director_skills.source === "custom" ? h("label", { class: "ds-field", style: { marginTop: "10px" } }, [
                  h("span", {}, "自定义技能库路径"),
                  h("input", {
                    class: "ds-input", value: config.director_skills.custom_path || "",
                    placeholder: "D:/Skills/director_skills.json（也可填写目录）",
                    onInput: function (event) { config.director_skills.custom_path = event.target.value; }
                  })
                ]) : null,
                h("div", { style: { marginTop: "8px", color: "#8f9bad", fontSize: "12px", lineHeight: 1.55 } },
                  config.director_skills.source === "obsidian"
                    ? "直接从下方配置的 Vault Markdown 文件读取；Vault 不可用时自动回退到 Eagle，不会清空本地技能。"
                    : config.director_skills.source === "custom"
                      ? "自定义源由用户自行维护；切换来源不会删除或覆盖 Eagle 技能库。"
                      : "默认读取 eagle_suite/skills/director_skills.json；导演技能、素材与 Markdown 用户模板统一归档在 skills 下。")
              ]),
              h("section", { class: "ds-setting-card" }, [
                h("h4", {}, "📓 Obsidian Vault 集成"),
                h("label", { class: "ds-check" }, [
                  h("input", { type: "checkbox", checked: !!config.obsidian.enabled, onChange: function (event) { config.obsidian.enabled = event.target.checked; } }),
                  h("span", {}, "启用导演技能 Markdown 双向同步")
                ]),
                h("div", { class: "ds-setting-grid", style: { marginTop: "11px" } }, [
                  h("label", { class: "ds-field full" }, [h("span", {}, "Vault 本地路径"), h("input", { class: "ds-input", value: config.obsidian.vault_path || "", placeholder: "D:/Obsidian/MyVault", onInput: function (event) { config.obsidian.vault_path = event.target.value; } })]),
                  h("label", { class: "ds-field" }, [h("span", {}, "技能目录（Vault 内相对路径）"), h("input", { class: "ds-input", value: config.obsidian.director_skills_folder || "", placeholder: "ComfyUI/DirectorSkills", onInput: function (event) { config.obsidian.director_skills_folder = event.target.value; } })]),
                  h("label", { class: "ds-field" }, [h("span", {}, "技能库 Markdown 文件"), h("input", { class: "ds-input", value: config.obsidian.director_skills_file || "", placeholder: "Eagle Director Skills.md", onInput: function (event) { config.obsidian.director_skills_file = event.target.value; } })]),
                  h("label", { class: "ds-field" }, [h("span", {}, "Local REST API（可选）"), h("input", { class: "ds-input", value: config.obsidian.api_url || "", onInput: function (event) { config.obsidian.api_url = event.target.value; } })]),
                  h("label", { class: "ds-field" }, [h("span", {}, "API Key（可选）"), h("input", { class: "ds-input", type: "password", value: config.obsidian.api_key || "", onInput: function (event) { config.obsidian.api_key = event.target.value; } })])
                ]),
                h("div", { style: { display: "flex", gap: "8px", marginTop: "11px", flexWrap: "wrap" } }, [
                  h("button", { class: "ppui-btn", disabled: settingsTesting.value, onClick: testObsidian }, settingsTesting.value ? "测试中…" : "测试连接"),
                  h("button", { class: "ppui-btn primary", disabled: settingsSyncing.value || !config.obsidian.enabled, onClick: syncObsidian }, settingsSyncing.value ? "同步中…" : "立即双向同步")
                ])
              ]),
              h("section", { class: "ds-setting-card" }, [
                h("h4", {}, "🎞️ 素材图像处理"),
                h("label", { class: "ds-field" }, [
                  h("span", {}, "最大百万像素（MP）"),
                  h("input", {
                    class: "ds-input", type: "number", min: "1", max: "10", step: "0.1",
                    value: config.director_skills.filmstrip_megapixels || 1,
                    onInput: function (event) { config.director_skills.filmstrip_megapixels = event.target.value; },
                    onChange: function (event) {
                      var value = Math.min(10, Math.max(1, Number(event.target.value) || 1));
                      config.director_skills.filmstrip_megapixels = value;
                      event.target.value = String(value);
                    }
                  })
                ]),
                h("div", { style: { marginTop: "7px", color: "#8f9bad", fontSize: "12px", lineHeight: 1.5 } },
                  "范围为 1–10 MP。超过目标的大图按原比例使用 Lanczos 缩小；较小图片保持原尺寸，不进行无意义放大。")
              ]),
              h("section", { class: "ds-setting-card" }, [
                h("h4", {}, "📁 当前本地技能库"),
                h("div", { style: { marginBottom: "6px", color: "#c8d5ea" } }, "来源：" + ({ eagle: "Eagle 节点", obsidian: "Obsidian", custom: "自定义 JSON" }[storageSource.value] || storageSource.value)),
                h("div", { title: storagePath.value, style: { color: "#9aa5b8", overflowWrap: "anywhere" } }, storagePath.value || "尚未加载")
              ]),
              settingsMessage.text ? h("div", { class: ["ds-message", settingsMessage.error ? "error" : ""] }, settingsMessage.text) : null
            ]),
            h("div", { class: "ds-modal-foot" }, [
              h("button", { class: "ppui-btn", onClick: function () { settingsOpen.value = false; } }, "取消"),
              h("button", { class: "ppui-btn primary", disabled: settingsSaving.value, onClick: function () { saveSettings(true); } }, settingsSaving.value ? "保存中…" : "保存")
            ])
          ])
        ]) : null,

        dialog.visible ? h("div", { class: "ds-modal-backdrop", onClick: function () { dialog.visible = false; } }, [
          h("div", { class: "ds-modal compact", onClick: function (event) { event.stopPropagation(); } }, [
            h("div", { class: "ds-modal-head" }, [h("h3", {}, dialog.title), h("button", { class: "ppui-btn", onClick: function () { dialog.visible = false; } }, "×")]),
            h("div", { class: "ds-modal-body" }, dialog.mode === "text"
              ? [h("label", { class: "ds-field" }, [h("span", {}, "名称"), h("input", { class: "ds-input", autofocus: true, value: dialog.value, onInput: function (event) { dialog.value = event.target.value; }, onKeydown: function (event) { if (event.key === "Enter" && !event.isComposing) confirmDialog(); } })])]
              : [h("p", { style: { margin: 0, lineHeight: 1.6 } }, dialog.message)]),
            h("div", { class: "ds-modal-foot" }, [
              h("button", { class: "ppui-btn", onClick: function () { dialog.visible = false; } }, "取消"),
              h("button", { class: ["ppui-btn", dialog.mode === "confirm" ? "" : "primary"], style: dialog.mode === "confirm" ? { background: "#a43a3a", color: "#fff" } : {}, onClick: confirmDialog }, dialog.confirmText)
            ])
          ])
        ]) : null,

        toast.visible ? h("div", { class: ["ds-toast", toast.error ? "error" : ""] }, toast.text) : null
      ]);
    };
  }
};

function scheduleDirectorSkillTimer(node, callback, delay) {
  var timer = setTimeout(function () {
    node._dsLifecycleTimers = (node._dsLifecycleTimers || []).filter(function (item) { return item !== timer; });
    if (!node._dsDisposed) callback();
  }, delay);
  (node._dsLifecycleTimers || (node._dsLifecycleTimers = [])).push(timer);
  return timer;
}

function clearDirectorSkillTimers(node) {
  (node._dsLifecycleTimers || []).forEach(function (timer) { clearTimeout(timer); });
  node._dsLifecycleTimers = [];
}

function mountDirectorSkillNode(node) {
  if (!node || node._dsInit || node._dsMounting) return;
  node._dsDisposed = false;
  node._dsMounting = true;
  var hiddenNames = ["director_skill", "ui_state"];
  var hide = function () {
    (node.widgets || []).forEach(function (widget, index) {
      if (hiddenNames.indexOf(widget.name) < 0) return;
      widget.type = "hidden";
      widget.hidden = true;
      widget.options = widget.options || {};
      Object.assign(widget.options, { hidden: true, vueNode: "never", hideInPanel: true });
      widget.computeSize = function () { return [0, -4]; };
      widget.draw = function () {};
      node.widgets.splice(index, 1, widget);
    });
  };
  try {
    loadStyles();
    node.serialize_widgets = true;
    // loadedGraphNode runs after configure() on several ComfyUI builds.  Never
    // replace a persisted user size here; the new-node hook owns the 960x720
    // default and the DOM viewport can still render a malformed legacy node.
    hide();

    var container = document.createElement("div");
    container.className = "eagle-director-skill-host";
    container.style.cssText = "width:940px;max-width:none;min-width:0;box-sizing:border-box;overflow:hidden;position:relative;";
    var DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT = 280;
    var DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT = 620;
    var currentViewportHeight = DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT;
    var MAX_VIEWPORT_HEIGHT = 4096;
    node._dsWidget = node.addDOMWidget("director_skill_ui", "div", container, {
      serialize: false,
      hideOnZoom: false,
      hideInPanel: true,
      getMinHeight: function () { return DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT; },
      getMaxHeight: function () { return MAX_VIEWPORT_HEIGHT; },
      getHeight: function () { return currentViewportHeight; },
    });
    node._dsWidget.width = undefined;
    node._dsWidget._eagleViewportHeight = DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT;
    // Do not add an instance computeSize: current LiteGraph treats such DOM
    // widgets as fixed-height and clips the Vue surface to the minimum. The
    // inherited computeLayoutSize uses the bounded growable options above.
    node._dsVueApp = createApp({
      render: function () { return h(DirectorSkillApp, { node: node }); }
    });
    node._dsVueApp.mount(container);
    node._dsContainer = container;

    node._dsSyncLayout = function (size) {
      var current = size || node.size || [960, 720];
      var width = Math.max(420, (Number(current[0]) || 960) - 20);
      currentViewportHeight = Math.min(MAX_VIEWPORT_HEIGHT, Math.max(DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT, (Number(current[1]) || 720) - 100));
      node._dsWidget._eagleViewportHeight = currentViewportHeight;
      container.style.width = width + "px";
      container.style.maxWidth = "none";
      container.style.height = currentViewportHeight + "px";
      var host = container.parentElement;
      if (host) {
        host.style.width = width + "px";
        host.style.maxWidth = "none";
        host.style.minWidth = "0";
        host.style.boxSizing = "border-box";
        host.style.overflow = "hidden";
      }
    };

    var previousResize = node.onResize;
    node.onResize = function (size) {
      if (previousResize) previousResize.apply(this, arguments);
      this._dsSyncLayout?.(size);
    };
    node.onResize(node.size);
    scheduleDirectorSkillTimer(node, function () { node._dsSyncLayout?.(node.size); }, 250);
    var previousConfigure = node.onConfigure;
    node.onConfigure = function () {
      if (previousConfigure) previousConfigure.apply(this, arguments);
      hide();
      this._dsRestoreSplitLayout?.();
      requestAnimationFrame(function () {
        node._dsSyncLayout?.(node.size);
        node._dsReloadSkills?.();
      });
    };
    var previousRemoved = node.onRemoved;
    node.onRemoved = function () {
      node._dsDisposed = true;
      clearDirectorSkillTimers(node);
      this._dsStopSplitDrag?.();
      if (this._dsVueApp) this._dsVueApp.unmount();
      this._dsVueApp = null;
      this._dsContainer = null;
      this._dsReloadSkills = null;
      this._dsInit = false;
      this._dsMounting = false;
      if (previousRemoved) previousRemoved.apply(this, arguments);
    };

    node._dsInit = true;
    node._dsMounting = false;
    node._dsSyncLayout(node.size);
    requestAnimationFrame(function () { node._dsSyncLayout?.(node.size); });
    scheduleDirectorSkillTimer(node, hide, 250);
  } catch (error) {
    node._dsInit = false;
    node._dsMounting = false;
    console.error("[Eagle Suite] Director Skill fallback mount failed:", error);
  }
}


// 旧版第三个输出并入 any。保留前两个端口的标签和连线，同步更新工作流的连线表。
function migrateDirectorSkillOutputs(graph) {
  const migrated = new Set();
  for (const node of graph.nodes || []) {
    if (node.type !== "EagleDirectorSkillNode") continue;
    // Some workflows store the old default as an explicit title. Preserve custom names.
    if (["🦅 导演技能库", "🎬 导演技能库", "导演技能库"].includes(node.title)) {
      node.title = SKILL_WORKBENCH_TITLE;
    }
    const outputs = node.outputs;
    if (outputs?.length !== 3 || outputs[2]?.type !== "QWEN_TE_SKILL") continue;
    const links = [...(outputs[1].links || []), ...(outputs[2].links || [])];
    outputs[1].links = links.length ? [...new Set(links)] : null;
    outputs.pop();
    migrated.add(String(node.id));
  }
  if (migrated.size) {
    for (const link of [...(graph.links || []), ...(graph.floatingLinks || [])]) {
      if (Array.isArray(link)) {
        if (link[2] === 2 && migrated.has(String(link[1]))) link[2] = 1;
      } else if (link?.origin_slot === 2 && migrated.has(String(link.origin_id))) {
        link.origin_slot = 1;
      }
    }
  }
  for (const subgraph of graph.definitions?.subgraphs || []) migrateDirectorSkillOutputs(subgraph);
}

app.registerExtension({
  name: "EagleSuite.DirectorSkill",
  beforeConfigureGraph: migrateDirectorSkillOutputs,

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "EagleDirectorSkillNode") return;

    var HIDDEN_WIDGETS = ["director_skill", "ui_state"];
    installHiddenWidgetInputCleanup(nodeType, HIDDEN_WIDGETS);

    var inputDefs = nodeData && (nodeData.input || nodeData.inputs);
    ["required", "optional"].forEach(function (groupName) {
      var group = inputDefs && inputDefs[groupName];
      HIDDEN_WIDGETS.forEach(function (name) {
        var definition = group && group[name];
        if (!Array.isArray(definition)) return;
        definition[1] = Object.assign({}, definition[1] || {}, {
          hidden: true, vueNode: "never", hideInPanel: true
        });
      });
    });

    var hideWidgets = function (node) {
      if (!node.widgets || !node.widgets.length) return false;
      var found = false;
      for (var i = 0; i < node.widgets.length; i++) {
        var widget = node.widgets[i];
        if (HIDDEN_WIDGETS.indexOf(widget.name) < 0) continue;
        widget.type = "hidden";
        widget.options = widget.options || {};
        Object.assign(widget.options, { hidden: true, vueNode: "never", hideInPanel: true });
        widget.computeSize = function () { return [0, -4]; };
        widget.hidden = true;
        widget.draw = function () {};
        node.widgets.splice(i, 1, widget);
        found = true;
      }
      if (found) node.setDirtyCanvas(true, true);
      return found;
    };

    var originalOnNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      console.log("[Eagle Suite] DirectorSkill onNodeCreated", this.id, this.type);
      if (originalOnNodeCreated) originalOnNodeCreated.apply(this, arguments);
      if (this._dsInit || this._dsMounting) return;
      this._dsDisposed = false;
      this._dsMounting = true;

      var node = this;
      if (!this.size || Number(this.size[0]) < 420 || Number(this.size[1]) < 300) {
        this.setSize([960, 720]);
      }
      hideWidgets(this);

      scheduleDirectorSkillTimer(node, function () {
        if (!hideWidgets(node)) scheduleDirectorSkillTimer(node, function () { hideWidgets(node); }, 500);
      }, 300);

      try {
        loadStyles();
        this.serialize_widgets = true;

        var container = document.createElement("div");
        container.className = "eagle-director-skill-root";
        container.style.cssText = "width:940px;max-width:none;min-width:0;box-sizing:border-box;overflow:hidden;";

        var DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT = 280;
        var DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT = 620;
        var currentViewportHeight = DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT;
        var MAX_VIEWPORT_HEIGHT = 4096;
        var domWidget = this.addDOMWidget("preview", "div", container, {
          serialize: false,
          hideOnZoom: false,
          hideInPanel: true,
          getMinHeight: function () { return DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT; },
          getMaxHeight: function () { return MAX_VIEWPORT_HEIGHT; },
          getHeight: function () { return currentViewportHeight; },
        });
        domWidget.width = undefined;
        domWidget._eagleViewportHeight = DIRECTOR_SKILL_DEFAULT_VIEWPORT_HEIGHT;
        // Leave computeSize inherited so both classic and Nodes 2.0 allocate
        // the remaining body height through DOMWidgetImpl.computeLayoutSize.
        this._dsWidget = domWidget;

        var vueApp = createApp({
          render: function () {
            return h(DirectorSkillApp, { node: node });
          }
        });

        vueApp.mount(container);
        this._dsVueApp = vueApp;
        this._dsContainer = container;
        this._dsInit = true;
        this._dsMounting = false;

        var syncLayout = function (target, size) {
          if (!target || !target._dsContainer) return;
          var currentSize = size || target.size || [960, 720];
          var nodeWidth = Math.max(440, Number(currentSize[0]) || 960);
          var width = Math.max(420, nodeWidth - 20);
          currentViewportHeight = Math.min(MAX_VIEWPORT_HEIGHT, Math.max(DIRECTOR_SKILL_MIN_VIEWPORT_HEIGHT, (Number(currentSize[1]) || 720) - 100));
          target._dsWidget._eagleViewportHeight = currentViewportHeight;
          var root = target._dsContainer;
          root.style.width = width + "px";
          root.style.maxWidth = "none";
          root.style.minWidth = "0";
          root.style.boxSizing = "border-box";
          root.style.height = currentViewportHeight + "px";
          root.style.overflow = "hidden";
          var host = root.parentElement;
          if (host) {
            host.style.width = width + "px";
            host.style.maxWidth = "none";
            host.style.minWidth = "0";
            host.style.boxSizing = "border-box";
            host.style.overflow = "hidden";
          }
        };
        this._dsSyncLayout = function (size) {
          syncLayout(this, size || this.size);
        };

        var previousOnResize = this.onResize;
        this.onResize = function (size) {
          if (previousOnResize) previousOnResize.apply(this, arguments);
          this._dsSyncLayout?.(size);
        };
        this.onResize(this.size);
        requestAnimationFrame(function () { this._dsSyncLayout?.(this.size); }.bind(this));
        scheduleDirectorSkillTimer(this, function () { this._dsSyncLayout?.(this.size); }.bind(this), 250);

        var previousOnConfigure = this.onConfigure;
        this.onConfigure = function () {
          if (previousOnConfigure) previousOnConfigure.apply(this, arguments);
          hideWidgets(this);
          this._dsRestoreSplitLayout?.();
          requestAnimationFrame(function () {
            hideWidgets(this);
            this._dsSyncLayout?.(this.size);
            this._dsReloadSkills?.();
          }.bind(this));
        };

        var previousOnRemoved = this.onRemoved;
        this.onRemoved = function () {
          this._dsDisposed = true;
          clearDirectorSkillTimers(this);
          this._dsStopSplitDrag?.();
          if (this._dsVueApp) this._dsVueApp.unmount();
          this._dsVueApp = null;
          this._dsContainer = null;
          this._dsWidget = null;
          this._dsSyncLayout = null;
          this._dsReloadSkills = null;
          this._dsInit = false;
          this._dsMounting = false;
          if (previousOnRemoved) previousOnRemoved.apply(this, arguments);
        };
      } catch (error) {
        this._dsInit = false;
        this._dsMounting = false;
        hideWidgets(this);
        var errText = "[Eagle Suite] Director Skill Vue mount failed: " + (error && error.stack ? error.stack : String(error));
        console.error(errText);
        if (container) {
          container.className = "eagle-director-skill-root";
          container.style.cssText = "height:100%;padding:16px;overflow:auto;";
          container.textContent = "Director Skill UI failed to initialize. Check the browser console and refresh after fixing the extension error.";
        }
      }
    };
  },

  // ComfyUI frontends do not all invoke prototype hooks in the same order.
  // Retry through the patched lifecycle after the concrete node exists.  The
  // _dsInit/_dsMounting guards make this idempotent on current frontends.
  nodeCreated(node) {
    if (!node || (node.comfyClass !== "EagleDirectorSkillNode" && node.type !== "EagleDirectorSkillNode")) return;
    scheduleDirectorSkillTimer(node, function () { mountDirectorSkillNode(node); }, 0);
  },

  loadedGraphNode(node) {
    if (!node || (node.comfyClass !== "EagleDirectorSkillNode" && node.type !== "EagleDirectorSkillNode")) return;
    mountDirectorSkillNode(node);
    scheduleDirectorSkillTimer(node, function () {
      node._dsSyncLayout?.(node.size);
      node._dsReloadSkills?.();
    }, 0);
  }
});

// Named exports make the Vue mount independently testable without relying on
// a particular ComfyUI frontend's internal LiteGraph globals.
export { DirectorSkillApp, mountDirectorSkillNode };
