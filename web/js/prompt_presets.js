import { app } from "../../../scripts/app.js";
import { createApp, h, ref, reactive, computed, onMounted, onUnmounted, watch } from "../lib/vue.esm-browser.js";
import { loadGalleryWhenVisible } from "./gallery_visibility.js";
import { dropAfterMidpoint, moveVisibleKey, startRowDrag } from "./reorder_utils.js";
import { bindNodeWidgetScroll } from "./node_scroll.js";
import "./eagle_vue_theme.js";

// ============ 样式加载 ============
// 提示词预设不依赖通用画廊主题：通用主题不会覆盖 pp-* 专用类，缺失时会退回
// 到浏览器原生白色 button。样式必须限定在本节点根元素内，避免影响其他 Vue 节点。
function loadStyles() {
  ["eagle-prompt-presets-style", "eagle-prompt-presets-style-v2"].forEach(function(id) {
    var staleStyle = document.getElementById(id);
    if (staleStyle) staleStyle.remove();
  });
  // Reuse the node but always refresh its contents. ComfyUI can hot-reload
  // extensions without rebuilding <head>; returning here would leave an old
  // layout active until the whole browser process was restarted.
  var styleId = "eagle-prompt-presets-style-v3";
  var style = document.getElementById(styleId);
  if (!style) {
    style = document.createElement("style");
    style.id = styleId;
    document.head.appendChild(style);
  }
  var cssText = `
    .eagle-prompt-presets-root, .eagle-prompt-presets-root * { box-sizing: border-box; }
    .eagle-prompt-presets-root {
      width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden;
      position: relative; display: flex; flex-direction: column; isolation: isolate;
      color: var(--ppui-text); background: var(--ppui-bg);
      font-family: inherit; font-size: 13px; line-height: 1.35;
      --ppui-theme-bg: var(--comfy-menu-bg, var(--bg-color, #17181e));
      --ppui-text: var(--fg-color, #e8ebf2);
      --ppui-bg: var(--ppui-theme-bg);
      --ppui-panel: color-mix(in srgb, var(--ppui-theme-bg) 94%, var(--ppui-text) 6%);
      --ppui-surface: color-mix(in srgb, var(--ppui-theme-bg) 88%, var(--ppui-text) 12%);
      --ppui-surface-alt: color-mix(in srgb, var(--ppui-theme-bg) 82%, var(--ppui-text) 18%);
      --ppui-hover: color-mix(in srgb, var(--ppui-theme-bg) 74%, var(--ppui-text) 26%);
      --ppui-input: var(--comfy-input-bg, var(--input-bg, color-mix(in srgb, var(--ppui-theme-bg) 97%, #000 3%)));
      --ppui-border: var(--border-color, color-mix(in srgb, var(--ppui-theme-bg) 68%, var(--ppui-text) 32%));
      --ppui-muted: var(--descrip-text, color-mix(in srgb, var(--ppui-text) 64%, var(--ppui-theme-bg) 36%));
      --ppui-primary: var(--p-primary-color, #4a7de0); --ppui-primary-hover: var(--p-primary-hover-color, #5a8fe0);
      --ppui-danger: #a43a3a; --ppui-danger-hover: #bd4747;
      --ppui-radius: 7px;
    }
    .eagle-prompt-presets-root button,
    .eagle-prompt-presets-root input,
    .eagle-prompt-presets-root select,
    .eagle-prompt-presets-root textarea { font: inherit; color: inherit; }
    .eagle-prompt-presets-root button { appearance: none; cursor: pointer; }
    .eagle-prompt-presets-root .ppui-toolbar {
      flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      padding: 10px 12px; background: var(--ppui-panel); border-bottom: 1px solid var(--ppui-border);
    }
    .eagle-prompt-presets-root .ppui-btn,
    .eagle-prompt-presets-root .ppui-mode-toggle button,
    .eagle-prompt-presets-root .ppui-mode-toggle > span {
      min-height: 34px; padding: 6px 11px; border: 1px solid var(--ppui-border); border-radius: 7px;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--ppui-surface-alt); color: var(--ppui-text); cursor: pointer; user-select: none;
    }
    .eagle-prompt-presets-root .ppui-btn:hover,
    .eagle-prompt-presets-root .ppui-mode-toggle button:hover,
    .eagle-prompt-presets-root .ppui-mode-toggle > span:hover { background: var(--ppui-hover); }
    .eagle-prompt-presets-root .ppui-mode-toggle { display: flex; gap: 5px; }
    .eagle-prompt-presets-root .ppui-mode-toggle .active { background: var(--ppui-primary); border-color: var(--ppui-primary); color: #fff; }
    .eagle-prompt-presets-root .ppui-search {
      flex: 1 1 210px; min-width: 160px; height: 34px; padding: 6px 10px;
      background: var(--ppui-input); border: 1px solid var(--ppui-border); border-radius: 7px; outline: none;
    }
    .eagle-prompt-presets-root .ppui-search:focus,
    .eagle-prompt-presets-root input:focus,
    .eagle-prompt-presets-root textarea:focus,
    .eagle-prompt-presets-root select:focus { border-color: var(--ppui-primary); outline: none; }
    .eagle-prompt-presets-root .ppui-main {
      flex: 1 1 auto; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column;
    }
    .eagle-prompt-presets-root .pp-split-layout { display:flex; width:100%; height:100%; min-width:0; min-height:0; overflow:hidden; }
    .eagle-prompt-presets-root .ppui-sidebar.pp-master {
      min-width: 0 !important; min-height: 0 !important; overflow: auto !important; padding: 10px !important;
      display: block !important; grid-template-columns: none !important;
      background: var(--ppui-panel) !important; border-right: 0 !important;
    }
    .eagle-prompt-presets-root .pp-splitter {
      flex:0 0 8px; width:8px; position:relative; cursor:col-resize; touch-action:none; user-select:none;
      background:var(--ppui-bg); border-left:1px solid var(--ppui-border); border-right:1px solid var(--ppui-border);
    }
    .eagle-prompt-presets-root .pp-splitter::after { content:""; position:absolute; inset:0 2px; background:transparent; transition:background .12s ease; }
    .eagle-prompt-presets-root .pp-splitter:hover::after,
    .eagle-prompt-presets-root .pp-splitter:focus-visible::after { background:var(--ppui-primary); outline:none; }
    .eagle-prompt-presets-root .pp-master-item {
      width: 100% !important; min-width: 0; min-height: 66px; margin: 0 0 8px; padding: 8px;
      display: grid !important; grid-template-columns: 22px 46px minmax(0, 1fr) auto !important; gap: 9px; align-items: center;
      text-align: left; border: 1px solid var(--ppui-border); border-radius: 9px;
      background: var(--ppui-surface) !important; color: var(--ppui-text) !important; transition: background .14s ease, border-color .14s ease;
    }
    .eagle-prompt-presets-root .pp-master-item:hover { background: var(--ppui-surface-alt) !important; border-color: var(--ppui-primary); }
    .eagle-prompt-presets-root .pp-master-item.active { background: color-mix(in srgb, var(--ppui-primary) 30%, var(--ppui-bg) 70%) !important; border-color: var(--ppui-primary); box-shadow: inset 3px 0 var(--ppui-primary); }
    .eagle-prompt-presets-root .pp-master-item.drop-before { box-shadow:inset 0 3px #78aaff; }
    .eagle-prompt-presets-root .pp-master-item.drop-after { box-shadow:inset 0 -3px #78aaff; }
    .eagle-prompt-presets-root .pp-master-handle { display:grid; place-items:center; align-self:stretch; cursor:grab; color:#9bb5dc; user-select:none; touch-action:none; font-size:13px; }
    .eagle-prompt-presets-root .pp-master-handle:focus-visible { outline:2px solid #78aaff; border-radius:3px; }
    .eagle-prompt-presets-root .pp-master-handle:active { cursor:grabbing; }
    .eagle-prompt-presets-root .pp-master-cover {
      width: 46px; height: 46px; object-fit: cover; border-radius: 7px; background: var(--ppui-surface-alt);
    }
    .eagle-prompt-presets-root .pp-cover-placeholder {
      display: grid; place-items: center; color: #b8c9e9; font-weight: 700; font-size: 18px;
      background: linear-gradient(145deg, #3d356c, #244564);
    }
    .eagle-prompt-presets-root .pp-master-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .eagle-prompt-presets-root .pp-master-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
    .eagle-prompt-presets-root .pp-master-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ppui-muted); font-size: 11px; }
    .eagle-prompt-presets-root .pp-var-count { color: #8ec0ff; font-size: 11px; white-space: nowrap; }
    /* ── 详情面板（右侧） ────────────────────────────── */
    .eagle-prompt-presets-root .pp-detail {
      flex: 1 1 0; display: flex; flex-direction: column; min-width: 0; min-height: 0;
      overflow-y: auto; overflow-x: hidden;
      padding: 15px 17px; background: var(--ppui-bg); height: 100%;
    }
    .eagle-prompt-presets-root .pp-detail-head { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 14px; flex-shrink: 0; }
    .eagle-prompt-presets-root .pp-detail-identity { min-width: 0; display: flex; align-items: center; gap: 10px; flex: 1; }
    .eagle-prompt-presets-root .pp-detail-cover { width: 58px; height: 58px; object-fit: cover; border-radius: 9px; background: var(--ppui-surface-alt); }
    .eagle-prompt-presets-root .pp-detail-title { margin: 0; font-size: 19px; color: var(--ppui-text); }
    .eagle-prompt-presets-root .pp-detail-subtitle { margin-top: 3px; color: var(--ppui-muted); }
    .eagle-prompt-presets-root .pp-detail-tools { margin-left: auto; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 7px; flex-shrink: 0; }
    .eagle-prompt-presets-root .pp-detail-actions { display: flex; justify-content: flex-end; gap: 7px; margin-top: 15px; flex-shrink: 0; }
    .eagle-prompt-presets-root .pp-detail-preview-strip { display:flex; gap:8px; flex:0 0 auto; overflow-x:auto; overflow-y:hidden; margin:0 0 10px; padding:8px; border:1px solid var(--ppui-border); border-radius:8px; background:var(--ppui-panel); }
    .eagle-prompt-presets-root .pp-detail-preview-strip img { width:112px; height:84px; flex:0 0 112px; object-fit:contain; border:1px solid var(--ppui-border); border-radius:6px; background:#090c11; }
    .eagle-prompt-presets-root .pp-detail-scroll { display: flex; flex-direction: column; gap: 11px; min-width: 0; flex: 1; }
    .eagle-prompt-presets-root .pp-detail-section { padding: 12px; border: 1px solid var(--ppui-border); border-radius: 9px; background: var(--ppui-surface); }
    .eagle-prompt-presets-root .pp-detail-section h4 { margin: 0 0 8px; color: #c8d2e5; }
    .eagle-prompt-presets-root .pp-section-label { color: #cbd6eb; font-weight: 700; }
    .eagle-prompt-presets-root .pp-example-line { margin-top: 8px; color: #aab2c1; font-style: italic; }
    .eagle-prompt-presets-root .pp-template-source,
    .eagle-prompt-presets-root .pp-output-preview,
    .eagle-prompt-presets-root .pp-markdown-preview {
      width: 100%; min-height: 92px; padding: 11px; overflow: auto; border: 1px solid #333743;
      border-radius: 7px; background: var(--ppui-input); color: var(--ppui-text); white-space: pre-wrap; font-family: Consolas, monospace;
    }
    .eagle-prompt-presets-root .pp-variable-row { display: flex; align-items: center; gap: 8px; margin: 7px 0; }
    .eagle-prompt-presets-root .pp-variable-row label { min-width: 92px; color: #bfc6d4; }
    .eagle-prompt-presets-root .pp-variable-row input,
    .eagle-prompt-presets-root textarea,
    .eagle-prompt-presets-root select { background: var(--ppui-input); border: 1px solid var(--ppui-border); border-radius: 6px; padding: 7px 9px; }
    .eagle-prompt-presets-root .pp-variable-row input { flex: 1; min-width: 0; }
    .eagle-prompt-presets-root .pp-var-heading,
    .eagle-prompt-presets-root .pp-preview-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap:wrap; }
    .eagle-prompt-presets-root .pp-section-hint { color: #8b94a5; font-size: 11px; }
    .eagle-prompt-presets-root .pp-external-hint { color: #75c4ff; }
    .eagle-prompt-presets-root .pp-var-switcher { display: flex; gap: 8px; margin: 10px 0; }
    .eagle-prompt-presets-root .pp-var-switcher .pp-var-select { flex: 0 0 150px; min-width: 0; }
    .eagle-prompt-presets-root .pp-var-switcher .pp-var-input { flex: 1; min-width: 0; }
    .eagle-prompt-presets-root .pp-var-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
    .eagle-prompt-presets-root .pp-var-tag { padding: 3px 8px; border: 1px solid #3c526f; border-radius: 5px; background: #1c314b; color: #b7d9ff; }
    .eagle-prompt-presets-root .pp-var-tag.active { background: #2368b5; border-color: #70adf5; color: #fff; }
    .eagle-prompt-presets-root .pp-var-tag.external { border-color: #5d8e86; color: #a7e8d8; }
    .eagle-prompt-presets-root .pp-var-source { margin-left: 4px; font-size: 10px; }
    .eagle-prompt-presets-root .pp-preview-section {
      display: flex; flex-direction: column; flex: 1 0 auto;
    }
    .eagle-prompt-presets-root .pp-preview-mode,
    .eagle-prompt-presets-root .pp-preview-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
    .eagle-prompt-presets-root .pp-preview-actions { justify-content: flex-end; margin-left: auto; }
    .eagle-prompt-presets-root .pp-preview-actions button:disabled { opacity: .55; cursor: default; }
    .eagle-prompt-presets-root .pp-preview-markdown,
    .eagle-prompt-presets-root .pp-preview-textarea {
      flex: 1 1 0; contain: size; width: 100%; min-height: 88px; margin-top: 9px; padding: 10px;
      border: 1px solid var(--ppui-border); border-radius: 7px; background: var(--ppui-input); color: var(--ppui-text);
      overflow: auto; white-space: pre-wrap;
    }
    .eagle-prompt-presets-root .pp-preview-markdown { white-space: normal; overflow-wrap: anywhere; }
    .eagle-prompt-presets-root .pp-preview-textarea { display: block; min-width: 0; resize: none; font-family: Consolas, monospace; line-height: 1.5; }
    .eagle-prompt-presets-root .pp-preview-markdown h1,
    .eagle-prompt-presets-root .pp-preview-markdown h2,
    .eagle-prompt-presets-root .pp-preview-markdown h3,
    .eagle-prompt-presets-root .pp-preview-markdown h4,
    .eagle-prompt-presets-root .pp-preview-markdown h5,
    .eagle-prompt-presets-root .pp-preview-markdown h6 { margin: .75em 0 .4em; line-height: 1.25; color: var(--ppui-text); }
    .eagle-prompt-presets-root .pp-preview-markdown p { margin: .55em 0; }
    .eagle-prompt-presets-root .pp-preview-markdown ul,
    .eagle-prompt-presets-root .pp-preview-markdown ol { margin: .5em 0; padding-left: 1.6em; }
    .eagle-prompt-presets-root .pp-preview-markdown a { color: #77b7ff; text-decoration: none; }
    .eagle-prompt-presets-root .pp-preview-markdown a:hover { text-decoration: underline; }
    .eagle-prompt-presets-root .pp-preview-markdown code { padding: 1px 4px; border-radius: 4px; background: #252835; color: #ffd8a8; }
    .eagle-prompt-presets-root .pp-preview-markdown pre code { padding: 0; background: transparent; color: inherit; }
    .eagle-prompt-presets-root .pp-preview-markdown hr { border: 0; border-top: 1px solid #393d49; margin: 12px 0; }
    .eagle-prompt-presets-root .ppui-btn.primary { background: var(--ppui-primary); border-color: var(--ppui-primary); color: #fff; }
    .eagle-prompt-presets-root .ppui-toolbar-sep { flex: 1 1 auto; min-width: 8px; }
    .eagle-prompt-presets-root .ppui-badge {
      display: inline-flex; align-items: center; min-height: 22px; padding: 2px 7px;
      border: 1px solid var(--ppui-border); border-radius: 999px; background: var(--ppui-surface-alt);
      color: var(--ppui-text); font-size: 11px; white-space: nowrap;
    }
    .eagle-prompt-presets-root .ppui-btn-sm { min-height: 28px; padding: 4px 8px; }
    .eagle-prompt-presets-root .ppui-danger {
      border-color: #c14b4b; background: var(--ppui-danger); color: #fff;
    }
    .eagle-prompt-presets-root .ppui-danger:hover { background: var(--ppui-danger-hover); }
    .eagle-prompt-presets-root .ppui-border { border: 1px solid var(--ppui-border); }
    .eagle-prompt-presets-root .ppui-loading,
    .eagle-prompt-presets-root .ppui-error {
      display: grid; place-items: center; min-height: 120px; padding: 16px;
      color: var(--ppui-muted); text-align: center;
    }
    .eagle-prompt-presets-root .ppui-error { color: #ff9b9b; }
    .eagle-prompt-presets-root .ppui-settings-row {
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0;
    }
    .eagle-prompt-presets-root .ppui-settings-hint {
      display: block; margin-top: 5px; color: var(--ppui-muted); font-size: 11px;
    }
    .eagle-prompt-presets-root .pp-empty,
    .eagle-prompt-presets-root .ppui-empty { display: grid; place-items: center; min-height: 180px; color: #7e8594; }
    .eagle-prompt-presets-root .pp-md-code { padding: 10px; border-radius: 6px; background: #111217; overflow: auto; }
    .eagle-prompt-presets-root .pp-md-quote { border-left: 3px solid #4b89df; margin: 8px 0; padding-left: 10px; color: #c3cad7; }
    .eagle-prompt-presets-root .pp-md-table { width: 100%; border-collapse: collapse; }
    .eagle-prompt-presets-root .pp-md-table td, .eagle-prompt-presets-root .pp-md-table th { padding: 5px; border: 1px solid #3b3d49; text-align: left; }
    .eagle-prompt-presets-root .ppui-settings-backdrop {
      position: absolute !important; inset: 0 !important; z-index: 50; display: flex !important;
      align-items: center; justify-content: center; padding: 16px; overflow: auto;
      background: rgba(7, 8, 12, .72);
    }
    .eagle-prompt-presets-root .ppui-settings-panel {
      width: min(640px, 100%) !important; max-height: calc(100% - 12px) !important;
      padding: 18px !important; overflow: auto !important; border: 1px solid var(--ppui-border);
      border-radius: 10px; background: var(--ppui-panel) !important; box-shadow: 0 18px 48px rgba(0,0,0,.5);
    }
    .eagle-prompt-presets-root .pp-setting-card { margin-bottom: 16px; padding: 14px; border: 1px solid var(--ppui-border); border-radius: 10px; background: var(--ppui-surface); }
    .eagle-prompt-presets-root .pp-setting-card > h4 { margin: 0 0 12px; font-size: 14px; color: var(--ppui-text); display: flex; align-items: center; gap: 8px; }
    .eagle-prompt-presets-root .pp-setting-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; }
    .eagle-prompt-presets-root .pp-setting-grid .pp-full { grid-column: 1 / -1; }
    .eagle-prompt-presets-root .pp-field { display: flex; flex-direction: column; gap: 4px; }
    .eagle-prompt-presets-root .pp-field > span { color: #9aa2b1; font-size: 12px; }
    .eagle-prompt-presets-root .pp-setting-toggle { display: flex; align-items: center; gap: 8px; cursor: pointer; color: #cfd6e4; font-size: 13px; }
    .eagle-prompt-presets-root .ppui-settings-panel {
      width:min(760px,96%)!important; max-height:calc(100% - 24px)!important; padding:0!important;
      display:flex!important; flex-direction:column; overflow:auto!important;
    }
    .eagle-prompt-presets-root .pp-settings-title {
      position:sticky; top:0; z-index:2; margin:0!important; padding:14px 18px;
      border-bottom:1px solid var(--ppui-border); background:var(--ppui-panel);
    }
    .eagle-prompt-presets-root .ppui-settings-panel > .pp-setting-card { margin:12px 16px 0; }
    .eagle-prompt-presets-root .pp-setting-card .ppui-search,
    .eagle-prompt-presets-root .pp-setting-card input:not([type="checkbox"]),
    .eagle-prompt-presets-root .pp-setting-card select {
      width:100%!important; min-width:0!important; height:36px!important; min-height:36px!important;
      flex:none!important; padding:6px 9px!important;
    }
    .eagle-prompt-presets-root .pp-setting-card input[type="checkbox"] { width:16px!important; height:16px!important; min-height:16px!important; }
    .eagle-prompt-presets-root .pp-settings-footer {
      position:sticky; bottom:0; z-index:2; justify-content:flex-end; margin:12px 0 0!important;
      padding:11px 16px!important; border-top:1px solid var(--ppui-border)!important; background:var(--ppui-panel);
    }
    .eagle-prompt-presets-root .pp-settings-message { margin:12px 16px 0; padding:8px 10px; border:1px solid #3c5c83; border-radius:6px; background:#1d2b3d; color:#9fc7fa; }
    .eagle-prompt-presets-root .pp-settings-message.error { border-color:#81414a; background:#3b2227; color:#ff9eaa; }
    .eagle-prompt-presets-root .pp-test-row { display: flex; align-items: center; gap: 10px; }
    .eagle-prompt-presets-root .pp-test-result { padding: 8px 12px; border-radius: 6px; font-size: 12px; }
    .eagle-prompt-presets-root .pp-test-result.ok { background: rgba(76,175,80,.12); border: 1px solid #4caf50; color: #81c784; }
    .eagle-prompt-presets-root .pp-test-result.fail { background: rgba(244,67,54,.12); border: 1px solid #f44336; color: #e57373; }
    .eagle-prompt-presets-root .pp-cover-editor { display:flex; flex-direction:column; align-items:stretch; gap:9px; min-height:0; padding:9px; border:1px dashed var(--ppui-border); border-radius:8px; background:var(--ppui-panel); }
    .eagle-prompt-presets-root .pp-cover-fallback { width:44px; height:44px; flex:0 0 44px; display:grid; place-items:center; border-radius:6px; background:var(--ppui-surface-alt); color:var(--ppui-text); font-size:18px; font-weight:700; }
    .eagle-prompt-presets-root .pp-cover-editor .ppui-search { flex:0 0 auto; width:100%; height:32px; min-height:32px; }
    .eagle-prompt-presets-root .pp-cover-primary-row { display:flex; align-items:center; gap:8px; min-width:0; }
    .eagle-prompt-presets-root .pp-template-preview-grid { display:flex; flex-wrap:wrap; gap:8px; min-height:76px; }
    .eagle-prompt-presets-root .pp-template-preview-card { position:relative; width:96px; height:76px; flex:0 0 96px; border:1px solid var(--ppui-border); border-radius:7px; overflow:hidden; background:#0c0f15; }
    .eagle-prompt-presets-root .pp-template-preview-card.primary { border-color:var(--ppui-primary); box-shadow:inset 0 0 0 1px var(--ppui-primary); }
    .eagle-prompt-presets-root .pp-template-preview-image { width:100%; height:100%; padding:0; border:0; background:transparent; cursor:pointer; }
    .eagle-prompt-presets-root .pp-template-preview-image img { display:block; width:100%; height:100%; object-fit:contain; }
    .eagle-prompt-presets-root .pp-template-preview-badge { position:absolute; left:4px; bottom:4px; padding:2px 5px; border-radius:4px; background:rgba(20,87,181,.9); color:#fff; font-size:10px; pointer-events:none; }
    .eagle-prompt-presets-root .pp-template-preview-remove { position:absolute; top:3px; right:3px; width:20px; height:20px; padding:0; border:0; border-radius:50%; background:rgba(166,48,58,.92); color:#fff; line-height:20px; cursor:pointer; }
    .eagle-prompt-presets-root .pp-template-preview-add { width:96px; height:76px; flex:0 0 96px; display:grid; place-items:center; border:1px dashed var(--ppui-border); border-radius:7px; color:var(--ppui-muted); cursor:pointer; text-align:center; }
    .eagle-prompt-presets-root .pp-template-preview-add:hover { border-color:var(--ppui-primary); color:var(--ppui-text); }
    .eagle-prompt-presets-root .pp-category-row {
      display:grid; grid-template-columns:minmax(0, 1fr); gap:8px; align-items:center;
    }
    .eagle-prompt-presets-root .pp-category-row.custom { grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); }
    .eagle-prompt-presets-root .pp-category-row .ppui-search { width:100%; min-width:0; }
    .eagle-prompt-presets-root .pp-master-item { position:relative; padding-right:32px; }
    .eagle-prompt-presets-root .pp-template-delete {
      position:absolute; top:6px; right:6px; width:20px; height:20px; padding:0; min-height:20px;
      display:flex; align-items:center; justify-content:center; border:0; border-radius:4px;
      background:transparent; color:var(--ppui-muted); font-size:15px; line-height:1;
      opacity:0; pointer-events:none; transition:opacity .12s ease, background .12s ease, color .12s ease;
    }
    .eagle-prompt-presets-root .pp-master-item:hover .pp-template-delete,
    .eagle-prompt-presets-root .pp-master-item:focus-within .pp-template-delete { opacity:1; pointer-events:auto; }
    .eagle-prompt-presets-root .pp-template-delete:hover,
    .eagle-prompt-presets-root .pp-template-delete:focus-visible { background:var(--ppui-danger); color:#fff; outline:none; }
    /* ── 导演技能面板 ────────────────────────────── */
    .eagle-prompt-presets-root .pp-director-layout {
      display: grid; grid-template-columns: 220px 1fr; width: 100%; height: 100%;
      min-width: 0; min-height: 0; overflow: hidden; flex: 1;
    }
    .eagle-prompt-presets-root .pp-director-sidebar {
      display: flex; flex-direction: column; min-height: 0; overflow: hidden;
      background: var(--ppui-panel); border-right: 1px solid var(--ppui-border);
    }
    .eagle-prompt-presets-root .pp-sidebar-head {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
      padding: 10px 12px; border-bottom: 1px solid var(--ppui-border);
    }
    .eagle-prompt-presets-root .pp-sidebar-head h3 { margin: 0; font-size: 13px; color: #c8d4e8; }
    .eagle-prompt-presets-root .pp-skills-list {
      flex: 1; overflow-y: auto; overflow-x: hidden; padding: 8px;
      display: flex; flex-direction: column; gap: 6px;
    }
    .eagle-prompt-presets-root .pp-skill-item {
      width: 100%; padding: 8px 10px; text-align: left; border: 1px solid var(--ppui-border);
      border-radius: 7px; background: var(--ppui-surface); color: var(--ppui-text); cursor: pointer;
    }
    .eagle-prompt-presets-root .pp-skill-item:hover { background: var(--ppui-surface-alt); border-color: var(--ppui-primary); }
    .eagle-prompt-presets-root .pp-skill-item.active { background: color-mix(in srgb,var(--ppui-primary) 30%,var(--ppui-bg) 70%); border-color: var(--ppui-primary); }
    .eagle-prompt-presets-root .pp-skill-name { font-weight: 600; font-size: 13px; }
    .eagle-prompt-presets-root .pp-skill-meta { color: #8a90a0; font-size: 11px; margin-top: 2px; }
    .eagle-prompt-presets-root .pp-director-main {
      display: flex; flex-direction: column; min-height: 0; overflow: hidden; background: var(--ppui-bg);
    }
    .eagle-prompt-presets-root .pp-director-toolbar {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
      padding: 10px 14px; border-bottom: 1px solid var(--ppui-border); background: var(--ppui-panel);
    }
    .eagle-prompt-presets-root .pp-director-tools { display: flex; gap: 7px; }
    .eagle-prompt-presets-root .pp-director-content {
      flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden;
      padding: 12px 14px; display: flex; flex-direction: column; gap: 12px;
    }
    .eagle-prompt-presets-root .pp-director-section { display: flex; flex-direction: column; gap: 6px; }
    .eagle-prompt-presets-root .pp-director-editor {
      width: 100%; min-height: 240px; resize: vertical; font-family: ui-monospace, Consolas, monospace;
      font-size: 12px; line-height: 1.5;
    }
    .eagle-prompt-presets-root .pp-director-preview {
      min-height: 80px; max-height: 240px; overflow: auto; padding: 10px;
      border: 1px solid var(--ppui-border); border-radius: 7px; background: var(--ppui-input);
      color: #d7f1dc; white-space: normal; overflow-wrap: anywhere;
    }
    .eagle-prompt-presets-root .pp-filmstrip-grid {
      display: flex; flex-wrap: wrap; gap: 8px; padding: 8px;
      border: 2px dashed var(--ppui-border); border-radius: 8px; min-height: 80px;
      background: var(--ppui-panel);
    }
    .eagle-prompt-presets-root .pp-filmstrip-item {
      position: relative; width: 80px; height: 60px; border-radius: 6px; overflow: hidden;
      border: 1px solid #3a3e4c;
    }
    .eagle-prompt-presets-root .pp-filmstrip-item img { width: 100%; height: 100%; object-fit: cover; }
    .eagle-prompt-presets-root .pp-filmstrip-remove {
      position: absolute; top: 2px; right: 2px; width: 18px; height: 18px;
      border: none; border-radius: 50%; background: rgba(160,40,40,.85); color: #fff;
      font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center;
    }
    .eagle-prompt-presets-root .pp-filmstrip-add {
      display: flex; align-items: center; justify-content: center;
      width: 80px; height: 60px; border-radius: 6px; border: 1px dashed #4a5268;
      background: #1e2130; color: #8a90a0; font-size: 12px; cursor: pointer;
    }
    .eagle-prompt-presets-root .pp-filmstrip-add:hover { background: #252840; border-color: #5a7db0; color: #b0c4e8; }
    @media (max-width: 700px) {
      .eagle-prompt-presets-root .ppui-main { grid-template-columns: minmax(180px, 42%) minmax(0, 1fr); }
      .eagle-prompt-presets-root .pp-master-item { grid-template-columns: 22px 38px minmax(0, 1fr) auto !important; }
      .eagle-prompt-presets-root .pp-master-cover { width: 38px; height: 38px; }
      .eagle-prompt-presets-root .pp-var-count { display: none; }
      .eagle-prompt-presets-root .pp-director-layout { grid-template-columns: 1fr; }
    }
  `;
  if (style.textContent !== cssText) style.textContent = cssText;
}


// ============ 工具函数（保持不变）============
function generateId() {
  return 'tpl_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

function extractVariables(text) {
  const matches = String(text || "").match(/\{\{\s*(\w+)\s*\}\}/g) || [];
  return [...new Set(matches.map(m => m.replace(/\{\{|\}\}/g, '').trim()))];
}

function coverValueFromResponse(data) {
  return String((data && (data.cover || data.path || data.url)) || "").trim();
}

function isPersistentCoverReference(value) {
  var cover = String(value || "").trim().replace(/\\/g, "/");
  if (!cover) return true;
  if (/^eagle-user:\/\/prompt-presets\/covers\/cover_[0-9a-f]{32}\.(?:png|jpe?g|webp|gif)$/i.test(cover)) return true;
  if (/^covers\/[A-Za-z0-9._/-]+$/i.test(cover)) return true;
  return /^\/eaglePromptPresets\/cover(?:\?|$)/.test(cover);
}

function resolveTemplateCoverSource(cover, templateFilePath) {
  var value = String(cover || "").trim();
  if (!value || isPersistentCoverReference(value)) return value;
  if (/^(?:https?:|data:|blob:)/i.test(value)) return value;
  if (/^(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return value;

  var templatePath = String(templateFilePath || "").trim();
  if (!templatePath) return value;
  if (/^file:\/\//i.test(templatePath)) {
    try {
      return new URL(value.replace(/\\/g, "/"), templatePath).href;
    } catch (error) {
      return value;
    }
  }
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(templatePath)) return value;
  var slashIndex = Math.max(templatePath.lastIndexOf("/"), templatePath.lastIndexOf("\\"));
  if (slashIndex < 0) return value;
  var separator = templatePath.lastIndexOf("\\") > templatePath.lastIndexOf("/") ? "\\" : "/";
  return templatePath.slice(0, slashIndex + 1) + value.replace(/^[.\\/]+/, "").replace(/[\\/]/g, separator);
}

async function readCoverResponse(response, fallbackMessage) {
  var data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = {};
  }
  if (!response.ok || !data.success) {
    var requestError = new Error(data.error || fallbackMessage);
    requestError.status = response.status;
    throw requestError;
  }
  var cover = coverValueFromResponse(data);
  if (!cover) throw new Error("封面接口没有返回可保存的引用");
  return cover;
}

async function importCoverRequest(body, headers) {
  var response = await fetch("/eaglePromptPresets/import_cover", {
    method: "POST",
    headers: headers || undefined,
    body: body
  });
  return readCoverResponse(response, "封面导入失败");
}

async function uploadPersistentCover(file, templateId) {
  var body = new FormData();
  body.append("file", file, file.name || "cover.png");
  if (templateId) body.append("template_id", String(templateId));
  var response = await fetch("/eaglePromptPresets/upload_cover", {
    method: "POST",
    body: body
  });
  return readCoverResponse(response, "封面上传失败");
}

async function persistCoverSource(source, templateId) {
  var value = String(source || "").trim();
  if (!value || isPersistentCoverReference(value)) return value;

  // Remote covers intentionally remain external. The server-side importer
  // refuses http(s) to avoid turning ComfyUI into an SSRF/download proxy.
  if (/^https?:\/\//i.test(value)) return value;

  if (/^blob:/i.test(value)) {
    var localResponse = await fetch(value);
    if (!localResponse.ok) throw new Error("无法读取浏览器中的封面数据");
    var blob = await localResponse.blob();
    var extension = String(blob.type || "image/png").split("/")[1] || "png";
    return uploadPersistentCover(new File([blob], "cover." + extension, { type: blob.type || "image/png" }), templateId);
  }

  try {
    return await importCoverRequest(JSON.stringify({
      source: value
    }), { "Content-Type": "application/json" });
  } catch (error) {
    // A stale Python backend must not make existing URL/path based presets
    // unsaveable. Once import_cover is present, invalid sources return 400.
    if (error.status === 404 || error.status === 405) return value;
    throw error;
  }
}

var TEMPLATE_PREVIEW_IMAGE_LIMIT = 12;

function templatePreviewImages(template) {
  var source = template && Object.prototype.hasOwnProperty.call(template, "preview_images")
    ? template.preview_images
    : [template && template.cover];
  if (typeof source === "string") {
    var trimmed = source.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        var parsed = JSON.parse(trimmed);
        source = Array.isArray(parsed) ? parsed : [trimmed];
      } catch (error) {
        source = trimmed ? [trimmed] : [];
      }
    } else {
      source = trimmed ? [trimmed] : [];
    }
  }
  if (!Array.isArray(source)) source = [];
  var seen = new Set();
  var result = [];
  source.forEach(function(value) {
    var reference = String(value || "").trim();
    if (!reference || seen.has(reference) || result.length >= TEMPLATE_PREVIEW_IMAGE_LIMIT) return;
    seen.add(reference);
    result.push(reference);
  });
  return result;
}

function assignTemplatePreviewImages(template, images) {
  var normalized = templatePreviewImages({ preview_images: Array.isArray(images) ? images : [] });
  template.preview_images = normalized;
  template.cover = normalized[0] || "";
  return normalized;
}

// ... 其他工具函数保持不变 ...

// ============ 子组件：模板编辑器（使用统一样式）============
var TemplateEditor = {
  name: "TemplateEditor",
  props: {
    visible: Boolean,
    template: Object,
    categories: Array,
    onClose: Function,
    onSave: Function
  },
  setup: function(props) {
    var DEFAULT_CATEGORY = '图片编辑 (kontext)';
    var CUSTOM_CATEGORY = '__eagle_custom_category__';
    var coverInput = ref(null);
    var coverUploading = ref(false);
    var formError = ref("");
    var categorySelection = ref(DEFAULT_CATEGORY);
    var customCategory = ref("");
    var form = reactive({
      id: '',
      Label: '',
      Instruction: '',
      example: '',
      category: '图片编辑 (kontext)',
      tags: [],
      cover: '',
      preview_images: []
    });

    var categoryOptions = computed(function() {
      var seen = {};
      var result = [];
      (props.categories || []).forEach(function(category) {
        var value = String(category || "").trim();
        if (!value || value === "全部" || value === CUSTOM_CATEGORY || seen[value]) return;
        seen[value] = true;
        result.push(value);
      });
      if (!result.length) result.push(DEFAULT_CATEGORY);
      return result;
    });

    function syncCategoryEditor(value) {
      var category = String(value || "").trim();
      if (category && categoryOptions.value.indexOf(category) >= 0) {
        categorySelection.value = category;
        form.category = category;
        customCategory.value = "";
      } else {
        categorySelection.value = CUSTOM_CATEGORY;
        customCategory.value = category;
        form.category = category;
      }
    }

    var variables = computed(function() {
      return extractVariables(form.Instruction);
    });

    watch(() => props.template, function(newVal) {
      if (newVal) {
        Object.assign(form, {
          id: '', Label: '', Instruction: '', example: '',
          category: '图片编辑 (kontext)', tags: [], cover: '', preview_images: [], file_path: '', source: 'user'
        }, newVal);
      } else {
        Object.assign(form, {
          id: '', Label: '', Instruction: '', example: '',
          category: '图片编辑 (kontext)', tags: [], cover: '', preview_images: [], file_path: '', source: 'user'
        });
      }
      if (!newVal || !Object.prototype.hasOwnProperty.call(newVal, "preview_images")) {
        delete form.preview_images;
      }
      assignTemplatePreviewImages(form, templatePreviewImages(form));
      syncCategoryEditor(form.category);
    }, { immediate: true });

    watch(() => props.visible, function(visible) {
      if (visible) syncCategoryEditor(form.category);
    });

    async function handleSave() {
      if (!form.Label || !form.Instruction) {
        formError.value = "请填写标签名称和指令模板";
        return;
      }
      form.category = String(form.category || "").trim();
      if (!form.category) {
        formError.value = categorySelection.value === CUSTOM_CATEGORY
          ? "请输入自定义分类"
          : "请选择分类";
        return;
      }
      formError.value = "";
      coverUploading.value = true;
      try {
        var persistedPreviews = [];
        for (var previewSource of templatePreviewImages(form)) {
          var persistedPreview = await persistCoverSource(
            resolveTemplateCoverSource(previewSource, form.file_path),
            form.id
          );
          if (persistedPreview && persistedPreviews.indexOf(persistedPreview) < 0) persistedPreviews.push(persistedPreview);
        }
        assignTemplatePreviewImages(form, persistedPreviews);
        await props.onSave({ ...form });
      } catch (error) {
        formError.value = error.message || String(error);
      } finally {
        coverUploading.value = false;
      }
    }

    async function uploadCovers(fileList) {
      var files = Array.from(fileList || []);
      if (!files.length || files.some(function(file) { return !String(file.type || "").startsWith("image/"); })) {
        formError.value = "请拖入或选择图片文件";
        return;
      }
      var previews = templatePreviewImages(form);
      var remaining = TEMPLATE_PREVIEW_IMAGE_LIMIT - previews.length;
      if (remaining <= 0) {
        formError.value = "每个预设最多保存 " + TEMPLATE_PREVIEW_IMAGE_LIMIT + " 张预览效果素材";
        return;
      }
      var selected = files.slice(0, remaining);
      coverUploading.value = true;
      try {
        for (var file of selected) {
          var uploaded = await uploadPersistentCover(file, form.id);
          if (uploaded && previews.indexOf(uploaded) < 0) {
            previews.push(uploaded);
            // Keep every successful upload referenced even if a later file fails.
            assignTemplatePreviewImages(form, previews);
          }
        }
        assignTemplatePreviewImages(form, previews);
        formError.value = files.length > selected.length
          ? "已达到 " + TEMPLATE_PREVIEW_IMAGE_LIMIT + " 张上限，多余文件未添加"
          : "";
      } catch (error) {
        formError.value = error.message || String(error);
      } finally {
        coverUploading.value = false;
        if (coverInput.value) coverInput.value.value = "";
      }
    }

    function updatePrimaryPreview(value) {
      var previous = String(form.cover || "").trim();
      var next = String(value || "").trim();
      var remaining = templatePreviewImages(form).filter(function(reference) {
        return reference !== previous && reference !== next;
      });
      assignTemplatePreviewImages(form, next ? [next].concat(remaining) : remaining);
    }

    function makePrimaryPreview(index) {
      var previews = templatePreviewImages(form);
      if (index <= 0 || index >= previews.length) return;
      var selected = previews.splice(index, 1)[0];
      assignTemplatePreviewImages(form, [selected].concat(previews));
    }

    function removePreview(index) {
      var previews = templatePreviewImages(form);
      previews.splice(index, 1);
      assignTemplatePreviewImages(form, previews);
    }

    return function() {
      if (!props.visible) return null;
      var previewImages = templatePreviewImages(form);

      // ✅ 使用统一样式类名
      return h("div", { class: "ppui-settings-backdrop show", onClick: props.onClose }, [
        h("div", {
          class: "ppui-settings-panel",
          style: { width: "600px", maxHeight: "90vh", overflowY: "auto" },
          onClick: function(e) { e.stopPropagation(); }
        }, [
          // 标题栏
          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" } }, [
            h("h3", { style: { margin: 0, fontSize: "16px" } }, props.template?.id ? "✏️ 编辑模板" : "➕ 新建模板"),
            h("button", {
              class: "ppui-btn",
              style: { padding: "2px 8px" },
              onClick: props.onClose
            }, "×")
          ]),

          // 表单内容
          h("div", { style: { display: "flex", flexDirection: "column", gap: "12px" } }, [
            // 标签名称
            h("div", {}, [
              h("label", { style: { display: "block", marginBottom: "4px", color: "#aaa", fontSize: "12px" } }, "标签名称"),
              h("input", {
                class: "ppui-search",
                type: "text",
                value: form.Label,
                placeholder: "例：移除物体",
                onInput: function(e) { form.Label = e.target.value; }
              })
            ]),

            // 分类
            h("div", {}, [
              h("label", { style: { display: "block", marginBottom: "4px", color: "#aaa", fontSize: "12px" } }, "分类"),
              h("div", { class: ["pp-category-row", categorySelection.value === CUSTOM_CATEGORY ? "custom" : ""] }, [
                h("select", {
                  class: "ppui-search",
                  value: categorySelection.value,
                  title: "选择已有分类，或选择自定义分类",
                  onChange: function(e) {
                    categorySelection.value = e.target.value;
                    form.category = categorySelection.value === CUSTOM_CATEGORY
                      ? customCategory.value
                      : categorySelection.value;
                  }
                }, [
                  ...categoryOptions.value.map(function(category) {
                    return h("option", { value: category }, category);
                  }),
                  h("option", { value: CUSTOM_CATEGORY }, "＋ 自定义分类…")
                ]),
                categorySelection.value === CUSTOM_CATEGORY ? h("input", {
                  class: "ppui-search",
                  type: "text",
                  value: customCategory.value,
                  placeholder: "输入新分类名称",
                  autofocus: true,
                  onInput: function(e) {
                    customCategory.value = e.target.value;
                    form.category = e.target.value;
                  }
                }) : null
              ]),
              h("span", { class: "ppui-settings-hint" }, categorySelection.value === CUSTOM_CATEGORY
                ? "自定义名称将作为模板分类保存"
                : "从已有分类中选择；需要新分类时选择“自定义分类”")
            ]),

            // 预览效果素材（首张同时作为列表封面）
            h("div", {}, [
              h("label", { style: { display: "block", marginBottom: "4px", color: "#aaa", fontSize: "12px" } }, [
                "预览效果素材 ",
                h("span", { class: "ppui-settings-hint", style: { display: "inline" } },
                  "(最多 " + TEMPLATE_PREVIEW_IMAGE_LIMIT + " 张；首张作为列表封面)")
              ]),
              h("div", {
                class: "pp-cover-editor",
                style: coverUploading.value ? { opacity: 0.6, pointerEvents: "none" } : {},
                onDragover: function(e) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
                onDrop: function(e) { e.preventDefault(); uploadCovers(e.dataTransfer.files); }
              }, [
                h("div", { class: "pp-cover-primary-row" }, [
                  form.cover
                    ? h("img", { src: templateCoverUrl(form.cover, form.file_path), style: { width: "44px", height: "44px", objectFit: "contain", borderRadius: "6px", flex: "0 0 44px", background: "#090c11" } })
                    : h("span", { class: "pp-cover-fallback" }, (form.Label || "P").slice(0, 1)),
                  h("input", {
                    class: "ppui-search",
                    type: "text",
                    value: form.cover || "",
                    placeholder: "首张封面 URL / 本地路径（也可直接拖入多张图片）",
                    onInput: function(e) { updatePrimaryPreview(e.target.value); }
                  })
                ]),
                h("div", { class: "pp-template-preview-grid" }, [
                  ...previewImages.map(function(reference, index) {
                    return h("div", { class: ["pp-template-preview-card", index === 0 ? "primary" : ""] }, [
                      h("button", {
                        type: "button",
                        class: "pp-template-preview-image",
                        title: index === 0 ? "当前列表封面" : "设为列表封面",
                        onClick: function() { makePrimaryPreview(index); }
                      }, [h("img", { src: templateCoverUrl(reference, form.file_path), alt: "预览效果 " + (index + 1), loading: "lazy" })]),
                      index === 0 ? h("span", { class: "pp-template-preview-badge" }, "封面") : null,
                      h("button", {
                        type: "button",
                        class: "pp-template-preview-remove",
                        title: "移除该素材引用",
                        onClick: function(e) { e.stopPropagation(); removePreview(index); }
                      }, "×")
                    ]);
                  }),
                  previewImages.length < TEMPLATE_PREVIEW_IMAGE_LIMIT
                    ? h("label", { class: "pp-template-preview-add" }, [
                        coverUploading.value ? "上传中…" : "+ 添加多张素材",
                        h("input", {
                          ref: coverInput,
                          type: "file",
                          multiple: true,
                          accept: "image/png,image/jpeg,image/webp,image/gif",
                          style: "display:none",
                          onChange: function(e) { uploadCovers(e.target.files); }
                        })
                      ])
                    : null
                ]),
                h("span", { class: "ppui-settings-hint" },
                  "点击缩略图可设为首图；支持 PNG/JPG/WebP/GIF，单张最大 8MB")
              ])
            ]),

            // 指令模板
            h("div", {}, [
              h("label", { style: { display: "block", marginBottom: "4px", color: "#aaa", fontSize: "12px" } }, [
                "指令模板 ",
                h("span", { class: "ppui-settings-hint", style: { display: "inline" } }, "(使用 {{变量名}} 作为占位符)")
              ]),
              h("textarea", {
                class: "ppui-search",
                style: { width: "100%", minHeight: "80px", resize: "vertical", fontFamily: "monospace" },
                value: form.Instruction,
                placeholder: "例：remove the {{target}} from {{position}}",
                onInput: function(e) { form.Instruction = e.target.value; }
              }),
              variables.value.length > 0 && h("div", { class: "pp-variables", style: { marginTop: "8px" } }, [
                h("span", { style: { color: "#888", fontSize: "11px" } }, "检测到变量："),
                ...variables.value.map(function(v) {
                  return h("span", { class: "pp-var-tag" }, "{{" + v + "}}");
                })
              ])
            ]),

            // 示例
            h("div", {}, [
              h("label", { style: { display: "block", marginBottom: "4px", color: "#aaa", fontSize: "12px" } }, "示例"),
              h("textarea", {
                class: "ppui-search",
                style: { width: "100%", minHeight: "60px", resize: "vertical" },
                value: form.example,
                placeholder: "例：remove the grapes from the left side",
                onInput: function(e) { form.example = e.target.value; }
              })
            ])
          ]),

          formError.value ? h("div", { class: "pp-settings-message error" }, formError.value) : null,

          // 底部按钮
          h("div", { class: "ppui-settings-row", style: { marginTop: "16px", paddingTop: "12px", borderTop: "1px solid var(--ppui-border)" } }, [
            h("button", { class: "ppui-btn", onClick: props.onClose }, "取消"),
            h("button", {
              class: "ppui-btn primary",
              disabled: coverUploading.value,
              onClick: handleSave
            }, coverUploading.value ? "处理封面…" : "保存")
          ])
        ])
      ]);
    };
  }
};

// ============ 子组件：导入对话框（使用统一样式）============
var ImportDialog = {
  name: "ImportDialog",
  props: {
    visible: Boolean,
    onClose: Function,
    onImported: Function
  },
  setup: function(props) {
    var fileInput = ref(null);
    var importing = ref(false);
    var importStatus = reactive({ text: "", error: false });

    function handleImport() {
      if (!fileInput.value) return;
      fileInput.value.click();
    }

    function handleFileChange(e) {
      var file = e.target.files[0];
      if (!file) return;

      importing.value = true;
      importStatus.text = "";
      var formData = new FormData();
      formData.append('file', file);

      fetch('/eaglePromptPresets/import_file', {
        method: 'POST',
        body: formData
      })
      .then(function(r) { return r.json(); })
      .then(function(d) {
        importing.value = false;
        if (d.success) {
          importStatus.text = '成功导入 ' + d.imported_count + ' 个模板';
          importStatus.error = false;
          props.onImported();
        } else {
          importStatus.text = '导入失败：' + d.error;
          importStatus.error = true;
        }
      })
      .catch(function(e) {
        importing.value = false;
        importStatus.text = '导入出错：' + e.message;
        importStatus.error = true;
      });
    }

    return function() {
      if (!props.visible) return null;

      return h("div", { class: "ppui-settings-backdrop show", onClick: props.onClose }, [
        h("div", {
          class: "ppui-settings-panel",
          style: { width: "400px" },
          onClick: function(e) { e.stopPropagation(); }
        }, [
          h("h3", {}, "📁 导入模板文件"),
          
          h("input", {
            ref: fileInput,
            type: "file",
            accept: ".json,.txt",
            style: "display:none",
            onChange: handleFileChange
          }),

          h("div", { style: { textAlign: "center", padding: "20px 0" } }, [
            h("div", { style: { fontSize: "48px", marginBottom: "16px" } }, "📄"),
            h("p", { style: { color: "#aaa", marginBottom: "12px" } }, "支持的文件格式："),
            h("ul", { style: { listStyle: "none", padding: 0, color: "#888", fontSize: "12px" } }, [
              h("li", {}, "• JSON - 结构化模板数据"),
              h("li", {}, "• TXT - 纯文本提示词（每行一条）")
            ]),
            h("button", {
              class: "ppui-btn primary",
              style: { marginTop: "16px", width: "200px" },
              onClick: handleImport,
              disabled: importing.value
            }, importing.value ? "导入中..." : "选择文件")
          ]),
          importStatus.text ? h("div", { class: ["pp-settings-message", importStatus.error ? "error" : ""] }, importStatus.text) : null,
          h("div", { class: "ppui-settings-row pp-settings-footer" }, [
            h("button", { class: "ppui-btn", onClick: props.onClose }, "关闭")
          ])
        ])
      ]);
    };
  }
};

// ============ 子组件：设置对话框（使用统一样式）============
var SettingsDialog = {
  name: "SettingsDialog",
  props: {
    node: Object,
    visible: Boolean,
    categories: Array,
    onClose: Function,
    onSaved: Function
  },
  setup: function(props) {
    function nodeWidget(name) {
      var widgets = props.node && Array.isArray(props.node.widgets) ? props.node.widgets : [];
      return widgets.find(function(widget) { return widget.name === name; });
    }

    function parseObject(value, fallback) {
      try {
        var parsed = JSON.parse(String(value || ""));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
      } catch (error) {
        return fallback;
      }
    }

    var stateWidget = nodeWidget("ui_state");
    var localVariablesWidget = nodeWidget("local_variables");
    var restoredState = parseObject(stateWidget && stateWidget.value, {});
    var restoredVariables = parseObject(localVariablesWidget && localVariablesWidget.value, {});
    var loading = ref(true);
    var saving = ref(false);
    var testing = ref(false);
    var testResult = ref(null);
    var saveResult = reactive({ text: "", error: false });
    
    var config = reactive({
      obsidian: {
        enabled: false,
        api_url: "https://127.0.0.1:27124",
        api_key: "",
        vault_path: "",
        prompts_folder: "ComfyUI/Prompts"
      },
      local_paths: [],
      auto_sync: true,
      default_category: "自定义"
    });

    onMounted(async function() {
      if (!props.visible) return;
      loading.value = true;
      try {
        var response = await fetch("/eaglePromptPresets/config");
        var data = await response.json();
        if (data.success) Object.assign(config, data.data);
      } catch (e) {
        console.error("加载配置失败:", e);
      } finally {
        loading.value = false;
      }
    });

    watch(() => props.visible, async function(newVal) {
      if (!newVal) return;
      loading.value = true;
      try {
        var response = await fetch("/eaglePromptPresets/config");
        var data = await response.json();
        if (data.success) Object.assign(config, data.data);
      } catch (e) {
        console.error("加载配置失败:", e);
      } finally {
        loading.value = false;
      }
    });

    async function handleSave() {
      saving.value = true;
      saveResult.text = "";
      try {
        var response = await fetch("/eaglePromptPresets/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: config })
        });
        var data = await response.json();
        if (data.success) {
          saveResult.text = "设置已保存，模板列表已刷新";
          saveResult.error = false;
          props.onSaved && props.onSaved();
        } else {
          saveResult.text = "保存失败：" + data.error;
          saveResult.error = true;
        }
      } catch (e) {
        saveResult.text = "保存出错：" + e.message;
        saveResult.error = true;
      } finally {
        saving.value = false;
      }
    }

    async function handleTest() {
      testing.value = true;
      testResult.value = null;
      try {
        var response = await fetch("/eaglePromptPresets/test_obsidian", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(config.obsidian)
        });
        var data = await response.json();
        if (data.success && data.api_url) {
          config.obsidian.api_url = data.api_url;
        }
        testResult.value = data;
      } catch (e) {
        testResult.value = { success: false, error: e.message };
      } finally {
        testing.value = false;
      }
    }

    return function() {
      if (!props.visible) return null;

      return h("div", { class: "ppui-settings-backdrop show", onClick: props.onClose }, [
        h("div", {
          class: "ppui-settings-panel",
          onClick: function(e) { e.stopPropagation(); }
        }, [
          h("h3", { class: "pp-settings-title" }, "⚙️ 提示词预设设置"),

          loading.value ? h("div", { class: "ppui-loading" }, "加载中...") : [
            // Obsidian 集成
            h("div", { class: "pp-setting-card" }, [
              h("h4", {}, [
                h("span", {}, "📓 Obsidian 集成"),
                config.obsidian.enabled
                  ? h("span", { style: { fontSize: "11px", color: "#81c784" } }, "已启用")
                  : h("span", { style: { fontSize: "11px", color: "#9aa2b1" } }, "未启用")
              ]),
              
              h("label", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", cursor: "pointer" } }, [
                h("input", {
                  type: "checkbox",
                  checked: config.obsidian.enabled,
                  onChange: function(e) { config.obsidian.enabled = e.target.checked; }
                }),
                h("span", { style: { color: "#aaa", fontSize: "12px" } }, "启用 Obsidian Vault 同步")
              ]),

              config.obsidian.enabled && [
                h("div", { style: { marginBottom: "12px" } }, [
                  h("label", { class: "ppui-settings-hint" }, "Vault 本地路径（可选）"),
                  h("input", {
                    class: "ppui-search",
                    type: "text",
                    value: config.obsidian.vault_path,
                    placeholder: "例：C:/Users/你的用户名/Documents/ObsidianVault",
                    onInput: function(e) { config.obsidian.vault_path = e.target.value; }
                  })
                ]),

                h("div", { style: { marginBottom: "12px" } }, [
                  h("label", { class: "ppui-settings-hint" }, "提示词目录"),
                  h("input", {
                    class: "ppui-search",
                    type: "text",
                    value: config.obsidian.prompts_folder,
                    placeholder: "例：ComfyUI/Prompts",
                    onInput: function(e) { config.obsidian.prompts_folder = e.target.value; }
                  })
                ]),

                h("div", { style: { marginBottom: "12px" } }, [
                  h("label", { class: "ppui-settings-hint" }, "API 地址"),
                  h("input", {
                    class: "ppui-search",
                    type: "text",
                    value: config.obsidian.api_url,
                    placeholder: "https://127.0.0.1:27124",
                    onInput: function(e) { config.obsidian.api_url = e.target.value; }
                  })
                ]),

                h("div", { style: { marginBottom: "12px" } }, [
                  h("label", { class: "ppui-settings-hint" }, "API Key"),
                  h("input", {
                    class: "ppui-search",
                    type: "password",
                    value: config.obsidian.api_key,
                    placeholder: "从 Obsidian Local REST API 插件获取",
                    onInput: function(e) { config.obsidian.api_key = e.target.value; }
                  })
                ]),

                h("button", {
                  class: "ppui-btn",
                  disabled: testing.value,
                  onClick: handleTest
                }, testing.value ? "测试中..." : "🔍 测试连接"),

                testResult.value && h("div", {
                  style: {
                    marginTop: "12px",
                    padding: "8px 12px",
                    borderRadius: "4px",
                    background: testResult.value.success ? "rgba(76, 175, 80, 0.1)" : "rgba(244, 67, 54, 0.1)",
                    border: testResult.value.success ? "1px solid #4caf50" : "1px solid #f44336",
                    color: testResult.value.success ? "#81c784" : "#e57373"
                  }
                }, [
                  h("strong", {}, testResult.value.success ? "✅ 连接成功" : "❌ 连接失败"),
                  h("p", { style: { margin: "4px 0 0", fontSize: "11px" } }, testResult.value.message || testResult.value.error)
                ])
              ]
            ]),

            // 其他设置
            h("div", { class: "pp-setting-card" }, [
              h("h4", {}, "⚙️ 其他设置"),

              h("div", { class: "pp-setting-grid" }, [
                h("div", { class: "pp-field" }, [
                  h("span", {}, "默认分类"),
                  h("select", { class: "ppui-search", value: config.default_category, onChange: function(e) { config.default_category = e.target.value; } }, [
                    h("option", { value: "" }, "（无）"),
                    ...(props.categories || []).filter(function(c) { return c && c !== "全部"; }).map(function(c) { return h("option", { value: c }, c); }),
                    (config.default_category && (props.categories || []).indexOf(config.default_category) < 0) ? h("option", { value: config.default_category }, config.default_category) : null
                  ])
                ]),
                h("label", { class: "pp-setting-toggle", style: { alignSelf: "end" } }, [
                  h("input", {
                    type: "checkbox",
                    checked: config.auto_sync,
                    onChange: function(e) { config.auto_sync = e.target.checked; }
                  }),
                  h("span", { style: { color: "#9aa2b1", fontSize: "12px" } }, "自动同步模板")
                ])
              ])
            ]),

            // 数据存储路径
            h("div", { class: "pp-setting-card" }, [
              h("h4", {}, "💾 数据存储路径"),
              h("div", { class: "pp-field" }, [
                h("span", {}, "技能/模板额外目录（逗号分隔，留空用插件默认路径）"),
                h("input", { class: "ppui-search", type: "text", value: (config.local_paths || []).join(", "), placeholder: "例：D:/ComfyUI-Data/EagleSuite", onInput: function(e) { config.local_paths = e.target.value.split(",").map(function(s) { return s.trim(); }).filter(Boolean); } })
              ])
            ])
          ],

          saveResult.text ? h("div", { class: ["pp-settings-message", saveResult.error ? "error" : ""] }, saveResult.text) : null,
          h("div", { class: "ppui-settings-row pp-settings-footer" }, [
            h("button", { class: "ppui-btn", onClick: props.onClose }, "取消"),
            h("button", {
              class: "ppui-btn primary",
              disabled: saving.value,
              onClick: handleSave
            }, saving.value ? "保存中..." : "保存")
          ])
        ])
      ]);
    };
  }
};

// ============ 主应用组件（工具栏和网格使用统一样式）============
var PromptPresetsApp = {
  name: "PromptPresetsApp",
  props: {
    node: Object,
    onApply: Function
  },
  setup: function(props) {
    function nodeWidget(name) {
      var widgets = props.node && Array.isArray(props.node.widgets) ? props.node.widgets : [];
      return widgets.find(function(widget) {
        return widget.name === name;
      });
    }

    function parseObject(value, fallback) {
      try {
        var parsed = typeof value === "string" ? JSON.parse(value || "{}") : value;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
      } catch (error) {
        return fallback;
      }
    }

    var stateWidget = nodeWidget("ui_state");
    var localVariablesWidget = nodeWidget("local_variables");
    var restoredState = parseObject(stateWidget && stateWidget.value, {});
    var restoredVariables = parseObject(localVariablesWidget && localVariablesWidget.value, {});

    var loading = ref(true);
    var templates = ref([]);
    var categories = ref(["全部"]);
    var selectedCategory = ref("全部");
    var keyword = ref("");
    var selectedId = ref("");
    var templateOrder = ref(Array.isArray(restoredState.templateOrder) ? restoredState.templateOrder.slice() : []);
    var templateDrop = ref(null);
    var draggedTemplateKey = null;
    var activeVariable = ref("");
    var variableValues = reactive({});
    var externalVariableValues = reactive({});
    var documentMode = ref("preview");
    var instructionDrafts = reactive(new Map());
    var savingInstructionKey = ref("");
    var errorMessage = ref("");
    var showEditor = ref(false);
    var editingTemplate = ref(null);
    var showImport = ref(false);
    var showSettings = ref(false);
    var deleteTarget = ref(null);
    var notice = reactive({ text: "", error: false });
    var activeTab = ref("presets");
    var stateReady = false;
    var masterRatio = ref(0.34);
    var activeSplitCleanup = null;
    var noticeTimer = 0;
    var retryTimers = new Set();
    var coverLoadStates = reactive({});
    var loadGeneration = 0;
    var visibleRoot = null;
    var stopVisibleLoad = null;

    function scheduleRetry(callback, delay) {
      var timer = setTimeout(function() {
        retryTimers.delete(timer);
        callback();
      }, delay);
      retryTimers.add(timer);
      return timer;
    }

    function coverLoadKey(template, slot) {
      return String(slot || "cover") + "::" + templateKey(template) + "::" + String((template && template.cover) || "");
    }

    function coverDisplay(template, slot) {
      var key = coverLoadKey(template, slot);
      var state = coverLoadStates[key] || { attempts: 0, nonce: 0 };
      var url = templateCoverUrl(template && template.cover, template && template.file_path);
      if (url && state.attempts === 1 && /^\/eaglePromptPresets\/cover(?:\?|$)/.test(url)) {
        url += (url.indexOf("?") >= 0 ? "&" : "?") + "_eagle_cover_retry=" + encodeURIComponent(state.nonce);
      }
      return { key: key, url: state.attempts >= 2 ? "" : url };
    }

    function handleCoverLoadError(template, slot) {
      var key = coverLoadKey(template, slot);
      var state = coverLoadStates[key] || { attempts: 0, nonce: 0 };
      var url = templateCoverUrl(template && template.cover, template && template.file_path);
      if (state.attempts === 0 && /^\/eaglePromptPresets\/cover(?:\?|$)/.test(url)) {
        coverLoadStates[key] = { attempts: 1, nonce: Date.now() };
      } else {
        coverLoadStates[key] = { attempts: 2, nonce: state.nonce || Date.now() };
      }
    }

    function restoreSplitLayout() {
      var savedSplit = props.node.properties && props.node.properties.eagle_prompt_presets_split_layout;
      var savedRatio = Number(savedSplit && savedSplit.master_ratio);
      masterRatio.value = Math.max(0.20, Math.min(0.60, Number.isFinite(savedRatio) ? savedRatio : 0.34));
    }
    restoreSplitLayout();

    function persistSplitLayout(commit) {
      props.node.properties = props.node.properties || {};
      props.node.properties.eagle_prompt_presets_split_layout = {
        version: 1,
        master_ratio: Number(masterRatio.value.toFixed(5))
      };
      props.node.setDirtyCanvas?.(true, true);
      if (commit) props.node.graph?.change?.();
    }

    function stopSplitDrag() {
      if (activeSplitCleanup) activeSplitCleanup();
    }

    function beginMasterResize(event) {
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
      var startPixels = masterRatio.value * rect.width;
      var oldCursor = document.body.style.cursor;
      var oldUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      target.setPointerCapture?.(pointerId);

      function move(moveEvent) {
        if (moveEvent.pointerId !== pointerId) return;
        moveEvent.preventDefault();
        var width = Math.max(1, layout.getBoundingClientRect().width);
        var minPixels = Math.min(190, width * 0.44);
        var maxPixels = Math.max(minPixels, width - Math.min(320, width * 0.52));
        var pixels = Math.max(minPixels, Math.min(maxPixels, startPixels + moveEvent.clientX - startX));
        masterRatio.value = Math.max(0.20, Math.min(0.60, pixels / width));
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

    props.node._ppStopSplitDrag = stopSplitDrag;
    props.node._ppRestoreSplitLayout = restoreSplitLayout;

    function showNotice(text, isError) {
      notice.text = String(text || "");
      notice.error = !!isError;
      clearTimeout(noticeTimer);
      noticeTimer = notice.text ? setTimeout(function() { notice.text = ""; noticeTimer = 0; }, 3200) : 0;
    }

    function applyWidgetState(nextState, nextVariables) {
      nextState = nextState && typeof nextState === "object" ? nextState : {};
      nextVariables = nextVariables && typeof nextVariables === "object" ? nextVariables : {};
      if (typeof nextState.selectedCategory === "string") selectedCategory.value = nextState.selectedCategory;
      if (typeof nextState.selectedId === "string") selectedId.value = nextState.selectedId;
      if (Array.isArray(nextState.templateOrder)) templateOrder.value = nextState.templateOrder.slice();
      if (typeof nextState.activeVariable === "string") activeVariable.value = nextState.activeVariable;
      if (nextState.activeTab === "presets") activeTab.value = nextState.activeTab;

      Object.keys(variableValues).forEach(function(name) { delete variableValues[name]; });
      if (nextState.variableValues && typeof nextState.variableValues === "object") {
        Object.assign(variableValues, nextState.variableValues);
      }
      Object.assign(variableValues, nextVariables);
    }

    applyWidgetState(restoredState, restoredVariables);

    // Vue mounts during node construction, before some ComfyUI versions have
    // restored widgets_values.  onConfigure calls this hook once the workflow
    // values are available so the component does not persist its defaults over
    // the saved category/template/variable values.
    props.node._eagleRestoreUiState = function() {
      var wasReady = stateReady;
      stateReady = false;
      var currentState = parseObject(nodeWidget("ui_state")?.value, {});
      var currentVariables = parseObject(nodeWidget("local_variables")?.value, {});
      applyWidgetState(currentState, currentVariables);
      if (templates.value.length) {
        var current = templates.value.find(function(template) { return templateKey(template) === selectedId.value; });
        if (current) {
          ensureVariables(current);
          syncLinkedPromptVariableNames(props.node, selectedVariables.value);
          applySelected();
        }
      }
      stateReady = wasReady;
    };

    function persistUiState() {
      if (!stateReady) return;
      var nextState = {
        version: 1,
        selectedCategory: selectedCategory.value,
        selectedId: selectedId.value,
        templateOrder: templateOrder.value.slice(),
        activeVariable: activeVariable.value,
        activeTab: activeTab.value,
        variableValues: Object.assign({}, variableValues)
      };
      var currentStateWidget = nodeWidget("ui_state");
      var currentVariablesWidget = nodeWidget("local_variables");
      var stateValue = JSON.stringify(nextState);
      var variableValue = JSON.stringify(variableValues);
      var changed = false;
      if (currentStateWidget && currentStateWidget.value !== stateValue) {
        currentStateWidget.value = stateValue;
        changed = true;
      }
      if (currentVariablesWidget && currentVariablesWidget.value !== variableValue) {
        currentVariablesWidget.value = variableValue;
        changed = true;
      }
      if (changed) {
        props.node.graph?.change?.();
        props.node.setDirtyCanvas(true, true);
      }
    }

    // ... 工具函数和计算属性保持不变 ...
    
    function allTemplateKeys() {
      var available = templates.value.map(templateKey);
      var known = new Set(available);
      var seen = new Set();
      return templateOrder.value.filter(function(key) {
        if (!known.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).concat(available.filter(function(key) {
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }));
    }

    var filteredTemplates = computed(function() {
      var ranks = new Map(allTemplateKeys().map(function(key, index) { return [key, index]; }));
      var result = templates.value.slice().sort(function(a, b) {
        return ranks.get(templateKey(a)) - ranks.get(templateKey(b));
      });
      if (selectedCategory.value !== "全部") {
        result = result.filter(function(t) { return t.category === selectedCategory.value; });
      }
      if (keyword.value) {
        var kw = keyword.value.toLowerCase();
        result = result.filter(function(t) {
          return (t.Label || "").toLowerCase().includes(kw) ||
                 (t.Instruction || "").toLowerCase().includes(kw) ||
                 (t.example || "").toLowerCase().includes(kw) ||
                 (Array.isArray(t.tags) ? t.tags.join(" ").toLowerCase().includes(kw) : false);
        });
      }
      return result;
    });

    function reorderTemplate(source, target, after) {
      var original = allTemplateKeys();
      var next = moveVisibleKey(
        original, filteredTemplates.value.map(templateKey), source, target, after
      );
      if (next.some(function(key, index) { return key !== original[index]; })) {
        templateOrder.value = next;
        persistUiState();
      }
    }

    function startTemplateDrag(event, key) {
      draggedTemplateKey = key;
      startRowDrag(event, key);
    }

    function hoverTemplateDrag(event, key) {
      if (!draggedTemplateKey) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      if (draggedTemplateKey === key) { templateDrop.value = null; return; }
      var after = dropAfterMidpoint(event);
      if (!templateDrop.value || templateDrop.value.key !== key || templateDrop.value.after !== after) {
        templateDrop.value = { key: key, after: after };
      }
    }

    function dropTemplate(event, key) {
      if (!draggedTemplateKey) return;
      event.preventDefault(); event.stopPropagation();
      reorderTemplate(draggedTemplateKey, key, dropAfterMidpoint(event));
      draggedTemplateKey = null;
      templateDrop.value = null;
    }

    function moveTemplateByKey(key, direction) {
      var visible = filteredTemplates.value.map(templateKey);
      var index = visible.indexOf(key);
      var target = visible[index + direction];
      if (index >= 0 && target) reorderTemplate(key, target, direction > 0);
    }

    var selectedTemplate = computed(function() {
      return templates.value.find(function(t) { return templateKey(t) === selectedId.value; }) ||
        filteredTemplates.value[0] || null;
    });

    function instructionFor(template) {
      if (!template) return "";
      return instructionDrafts.get(templateKey(template)) ?? String(template.Instruction || "");
    }

    var selectedInstruction = computed(function() { return instructionFor(selectedTemplate.value); });
    var selectedVariables = computed(function() { return extractVariables(selectedInstruction.value); });

    // 外部「变量输入」节点提供的变量名（连接后自动出现，带「外」标记）
    var externalVariableNames = computed(function() {
      return Object.keys(externalVariableValues);
    });

    // 模板变量与外部变量合并后的完整可选项，供下拉/标签页/渲染使用
    var displayedVariables = computed(function() {
      var seen = {};
      selectedVariables.value.concat(externalVariableNames.value).forEach(function(name) {
        if (name) seen[name] = true;
      });
      return Object.keys(seen);
    });

    var renderedPrompt = computed(function() {
      if (!selectedTemplate.value) return "";
      var text = selectedInstruction.value;
      displayedVariables.value.forEach(function(v) {
        var value = effectiveVariableValue(v);
        var replacement = value === undefined || value === "" ? "{{" + v + "}}" : String(value);
        text = text.replace(new RegExp("\\{\\{\\s*" + escapeRegExp(v) + "\\s*\\}\\}", "g"), function() { return replacement; });
      });
      return text;
    });

    function hasExternalVariable(name) {
      return Object.prototype.hasOwnProperty.call(externalVariableValues, name);
    }

    function effectiveVariableValue(name) {
      return hasExternalVariable(name) ? externalVariableValues[name] : variableValues[name];
    }

    function syncExternalVariables() {
      var next = readLinkedPromptVariables(props.node);
      var changed = false;
      Object.keys(externalVariableValues).forEach(function(name) {
        if (!Object.prototype.hasOwnProperty.call(next, name)) {
          delete externalVariableValues[name];
          changed = true;
        }
      });
      Object.keys(next).forEach(function(name) {
        if (externalVariableValues[name] !== next[name]) {
          externalVariableValues[name] = next[name];
          changed = true;
        }
      });
      return changed;
    }

    function escapeRegExp(value) {
      return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function templateKey(template) {
      if (!template) return "";
      return String(template.id || template.path || ((template.Label || "") + "::" + (template.Instruction || "")));
    }

    function sourceLabel(template) {
      if (!template) return "";
      if (template.source === "obsidian") return "Obsidian";
      if (template.source === "local") return "Local";
      if (template.source === "user") return "自定义";
      return "内置";
    }

    function isReadOnly(template) {
      return !template || template.source === "built-in" || template.source === "obsidian" || template.source === "local";
    }

    function ensureVariables(template) {
      var names = extractVariables(instructionFor(template));
      names.forEach(function(name) {
        if (variableValues[name] === undefined) variableValues[name] = "";
      });
      if (!names.includes(activeVariable.value) && !hasExternalVariable(activeVariable.value)) activeVariable.value = names[0] || "";
      return names;
    }

    function selectTemplate(template) {
      if (!template) return;
      selectedId.value = templateKey(template);
      var names = ensureVariables(template);
      syncLinkedPromptVariableNames(props.node, names);
      applySelected();
    }

    function updateInstructionDraft(template, text) {
      var key = templateKey(template);
      if (text === String(template.Instruction || "")) instructionDrafts.delete(key);
      else instructionDrafts.set(key, text);
      ensureVariables(template);
    }

    async function loadTemplates(options) {
      var forceRefresh = !!(options && options.forceRefresh === true);
      var requestGeneration = ++loadGeneration;
      loading.value = true;
      errorMessage.value = "";
      try {
        var url = "/eaglePromptPresets/search_template" + (forceRefresh ? "?refresh=1" : "");
        var response = await fetch(url);
        var data = await response.json();
        if (requestGeneration !== loadGeneration) return;
        if (!response.ok || !data.success) throw new Error(data.error || ("HTTP " + response.status));
        templates.value = (data.data && data.data.list_data) || [];
        categories.value = ["全部"].concat((data.data && data.data.categories) || []);
        templates.value.forEach(function(template) {
          var key = templateKey(template);
          if (instructionDrafts.get(key) === String(template.Instruction || "")) instructionDrafts.delete(key);
        });
        var current = templates.value.find(function(t) { return templateKey(t) === selectedId.value; });
        selectTemplate(current || templates.value[0]);
      } catch (e) {
        if (requestGeneration !== loadGeneration) return;
        console.error("加载模板失败:", e);
        errorMessage.value = "加载模板失败：" + e.message;
      } finally {
        if (requestGeneration === loadGeneration) loading.value = false;
      }
    }

    onMounted(function() {
      // An off-screen preset library must not load and render every template
      // while the user is panning a workflow containing many DOM nodes.
      stopVisibleLoad = loadGalleryWhenVisible(visibleRoot, function() {
        loadTemplates().finally(function() {
          stateReady = true;
          persistUiState();
        });

        // ComfyUI may restore linked variable widgets after onConfigure.
        function trySyncExternalVariables(attempt) {
          syncExternalVariables();
          if (attempt < 3) {
            scheduleRetry(function() { trySyncExternalVariables(attempt + 1); }, 250 * (attempt + 1));
          }
        }
        scheduleRetry(function() { trySyncExternalVariables(0); }, 100);
      });

      props.node._ppSyncExternalVariables = function() {
        syncLinkedPromptVariableNames(props.node, selectedVariables.value);
        if (syncExternalVariables()) applySelected();
        persistUiState();
      };
    });

    onUnmounted(function() {
      loadGeneration += 1;
      stopVisibleLoad?.();
      stopSplitDrag();
      clearTimeout(noticeTimer);
      noticeTimer = 0;
      retryTimers.forEach(function(timer) { clearTimeout(timer); });
      retryTimers.clear();
      if (props.node._ppStopSplitDrag === stopSplitDrag) delete props.node._ppStopSplitDrag;
      if (props.node._ppRestoreSplitLayout === restoreSplitLayout) delete props.node._ppRestoreSplitLayout;
      if (props.node._ppSyncExternalVariables) delete props.node._ppSyncExternalVariables;
      if (props.node._eagleRestoreUiState) delete props.node._eagleRestoreUiState;
    });

    watch([selectedCategory, keyword], function() {
      var visible = filteredTemplates.value;
      if (!visible.some(function(t) { return templateKey(t) === selectedId.value; })) {
        if (visible[0]) selectTemplate(visible[0]);
        else selectedId.value = "";
      }
    });

    watch([selectedId, selectedInstruction, renderedPrompt], function() {
      if (selectedTemplate.value) applySelected();
    });

    watch(function() {
      return {
        selectedCategory: selectedCategory.value,
        selectedId: selectedId.value,
        activeVariable: activeVariable.value,
        activeTab: activeTab.value,
        variableValues: Object.assign({}, variableValues)
      };
    }, persistUiState, { deep: true });

    function applySelected() {
      var item = selectedTemplate.value;
      if (!item) return;
      props.onApply(
        renderedPrompt.value,
        selectedInstruction.value,
        JSON.stringify(variableValues)
      );
    }

    function handleEdit(template) {
      if (!template) return;
      if (isReadOnly(template)) {
        handleDuplicate(template);
        return;
      }
      editingTemplate.value = { ...template, Instruction: instructionFor(template) };
      showEditor.value = true;
    }

    function handleDuplicate(template) {
      if (!template) return;
      editingTemplate.value = { ...template, Instruction: instructionFor(template), id: "", Label: (template.Label || "未命名") + " 副本", source: "user" };
      showEditor.value = true;
    }

    function handleCreate() {
      editingTemplate.value = null;
      showEditor.value = true;
    }

    async function requestTemplateSave(template) {
      var response = await fetch("/eaglePromptPresets/save_template", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template: template, format: "json" })
      });
      var data = await response.json();
      if (!response.ok || !data.success || !data.data) {
        throw new Error(data.error || ("HTTP " + response.status));
      }
      return data.data;
    }

    async function handleSave(template) {
      try {
        var saved = await requestTemplateSave(template);
        if (template.id) instructionDrafts.delete(templateKey(template));
        selectedId.value = templateKey(saved);
        showEditor.value = false;
        await loadTemplates();
      } catch (e) {
        showNotice("保存失败：" + e.message, true);
      }
    }

    async function saveInstruction(template) {
      var key = templateKey(template);
      if (savingInstructionKey.value || !instructionDrafts.has(key)) return;
      var readOnlyCopy = isReadOnly(template);
      var prepared = { ...template, Instruction: instructionFor(template) };
      if (readOnlyCopy) {
        prepared.id = "";
        prepared.source = "user";
        prepared.Label = (template.Label || "未命名模板") + " 副本";
      }

      savingInstructionKey.value = key;
      try {
        var saved = await requestTemplateSave(prepared);
        if (!visibleRoot) return;
        var isCurrent = templateKey(selectedTemplate.value) === key;
        var index = readOnlyCopy ? -1 : templates.value.findIndex(function(t) { return templateKey(t) === key; });
        if (index < 0) templates.value.push(saved);
        else templates.value[index] = saved;
        instructionDrafts.delete(key);
        if (isCurrent && templateKey(saved) !== key) selectTemplate(saved);
        // A refresh started before the write might still return the old record.
        if (loading.value) await loadTemplates();
        showNotice(readOnlyCopy ? "只读来源已保存为可编辑副本" : "指令模板已保存", false);
      } catch (e) {
        if (visibleRoot) showNotice("保存失败：" + e.message, true);
      } finally {
        savingInstructionKey.value = "";
      }
    }
    async function handleDelete(template) {
      if (isReadOnly(template)) {
        showNotice("内置、Obsidian 或本地只读模板不能直接删除", true);
        return;
      }

      deleteTarget.value = template;
    }

    async function confirmDelete() {
      var template = deleteTarget.value;
      if (!template) return;
      deleteTarget.value = null;

      try {
        var response = await fetch("/eaglePromptPresets/delete_template?id=" + encodeURIComponent(template.id), {
          method: "DELETE"
        });
        var data = await response.json();

        if (data.success) {
          instructionDrafts.delete(templateKey(template));
          selectedId.value = "";
          await loadTemplates();
          showNotice("模板已删除", false);
        } else {
          showNotice("删除失败：" + data.error, true);
        }
      } catch (e) {
        showNotice("删除出错：" + e.message, true);
      }
    }

    async function copyPrompt() {
      var text = renderedPrompt.value;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch (e) {
        var area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
    }

    function renderMasterItem(template) {
      var key = templateKey(template);
      var active = key === templateKey(selectedTemplate.value);
      var drop = templateDrop.value && templateDrop.value.key === key ? templateDrop.value : null;
      var cover = coverDisplay(template, "master");
      var readOnly = isReadOnly(template);
      return h("div", {
        key: key,
        role: "button",
        tabindex: "0",
        class: ["pp-master-item", active ? "active" : "", drop ? (drop.after ? "drop-after" : "drop-before") : ""],
        onClick: function() { selectTemplate(template); },
        onDblclick: function() { selectTemplate(template); applySelected(); },
        onDragover: function(event) { hoverTemplateDrag(event, key); },
        onDragleave: function(event) {
          if (templateDrop.value?.key === key && !event.currentTarget.contains(event.relatedTarget)) templateDrop.value = null;
        },
        onDrop: function(event) { dropTemplate(event, key); },
        onKeydown: function(event) {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            selectTemplate(template);
          }
        }
      }, [
        h("span", {
          class: "pp-master-handle", draggable: true, role: "button", tabindex: 0,
          title: "拖动调整预设顺序；方向键也可调整",
          "aria-label": "调整 " + (template.Label || "预设") + " 的顺序",
          onClick: function(event) { event.stopPropagation(); },
          onDblclick: function(event) { event.stopPropagation(); },
          onPointerdown: function(event) { if (event.button === 0) event.stopPropagation(); },
          onDragstart: function(event) { startTemplateDrag(event, key); },
          onDragend: function() { draggedTemplateKey = null; templateDrop.value = null; },
          onKeydown: function(event) {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault(); event.stopPropagation();
            moveTemplateByKey(key, event.key === "ArrowUp" ? -1 : 1);
          }
        }, "⋮⋮"),
        cover.url
          ? h("img", {
              class: "pp-master-cover",
              src: cover.url,
              alt: "",
              loading: "eager",
              decoding: "async",
              onError: function() { handleCoverLoadError(template, "master"); }
            })
          : h("div", { class: "pp-master-cover pp-cover-placeholder" }, String(template.Label || "模").slice(0, 1)),
        h("div", { class: "pp-master-copy" }, [
          h("strong", { class: "pp-master-label", title: template.Label || "" }, template.Label || "未命名模板"),
          h("span", { class: "pp-master-meta" }, [
            h("span", {}, template.category || "未分类"),
            h("span", {}, sourceLabel(template))
          ])
        ]),
        h("span", { class: "pp-var-count" }, extractVariables(template.Instruction).length + " 变量"),
        !readOnly ? h("button", {
          type: "button",
          class: "pp-template-delete",
          title: "删除“" + (template.Label || "未命名模板") + "”",
          "aria-label": "删除“" + (template.Label || "未命名模板") + "”",
          onClick: function(event) {
            event.stopPropagation();
            handleDelete(template);
          },
          onDblclick: function(event) { event.stopPropagation(); },
          onKeydown: function(event) { event.stopPropagation(); }
        }, "×") : null
      ]);
    }

    function renderDetail() {
      var template = selectedTemplate.value;
      if (!template) return h("div", { class: "ppui-empty" }, "请选择一个模板");
      
      var vars = displayedVariables.value;
      var cover = coverDisplay(template, "detail");
      var previewImages = templatePreviewImages(template);
      var readOnly = isReadOnly(template);
      var key = templateKey(template);
      var dirty = instructionDrafts.has(key);
      var saving = savingInstructionKey.value === key;
      var activeIsExternal = !!activeVariable.value && hasExternalVariable(activeVariable.value);

      return h("section", { class: "pp-detail" }, [
        // 标题区域
        h("div", { class: "pp-detail-head" }, [
          h("div", { class: "pp-detail-identity" }, [
            cover.url
              ? h("img", {
                  class: "pp-detail-cover",
                  src: cover.url,
                  alt: "",
                  loading: "eager",
                  decoding: "async",
                  onError: function() { handleCoverLoadError(template, "detail"); }
                })
              : h("div", { class: "pp-detail-cover pp-cover-placeholder" }, String(template.Label || "模").slice(0, 1)),
            h("div", {}, [
              h("h3", {}, template.Label || "未命名模板"),
              h("div", { class: "pp-detail-meta" }, (template.category || "未分类") + " · " + sourceLabel(template))
            ])
          ]),
          h("div", { class: "pp-detail-tools" }, [
            h("button", { class: "ppui-btn", onClick: function() { handleEdit(template); } }, readOnly ? "✎ 编辑副本" : "✎ 编辑"),
            h("button", { class: "ppui-btn", onClick: function() { handleDuplicate(template); } }, "另存副本")
          ])
        ]),

        previewImages.length ? h("div", {
          class: "pp-detail-preview-strip",
          title: "预设效果素材（首张作为列表封面）"
        }, previewImages.map(function(reference, index) {
          return h("img", {
            src: templateCoverUrl(reference, template.file_path),
            alt: (template.Label || "提示词预设") + " 效果素材 " + (index + 1),
            title: (index === 0 ? "封面 · " : "") + (index + 1) + " / " + previewImages.length,
            loading: "lazy"
          });
        })) : null,

        // 滚动区域
        h("div", { class: "pp-detail-scroll" }, [
          // 变量编辑器
          h("div", { class: "pp-detail-section" }, [
            h("div", { class: "pp-var-heading" }, [
              h("button", {
                class: "ppui-btn",
                type: "button",
                title: "Sync linked variables",
                onClick: function() {
                  if (props.node && props.node._ppSyncExternalVariables) {
                    props.node._ppSyncExternalVariables();
                  }
                }
              }, "↻"),
              h("span", { class: "pp-section-label" }, "变量"),
              h("span", { class: ["pp-section-hint", activeIsExternal ? "pp-external-hint" : ""] },
                activeIsExternal ? "外部「变量输入」已接管当前值" : "外部「变量输入」在执行时优先覆盖这里的预览值")
            ]),
            vars.length ? h("div", { class: "pp-vars-editor" }, [
              h("div", { class: "pp-var-switcher" }, [
                h("select", {
                  class: "ppui-search pp-var-select",
                  value: activeVariable.value,
                  onChange: function(e) { activeVariable.value = e.target.value; }
                }, vars.map(function(name) { return h("option", { value: name }, "{{" + name + "}}"); })),
                h("input", {
                  class: "ppui-search pp-var-input",
                  value: effectiveVariableValue(activeVariable.value) || "",
                  disabled: activeIsExternal,
                  title: activeIsExternal ? "当前变量由外部「变量输入」节点控制" : "本地模板变量",
                  placeholder: activeVariable.value ? (activeIsExternal ? "由外部变量节点控制" : ("输入 " + activeVariable.value)) : "无变量",
                  onInput: function(e) {
                    if (activeVariable.value && !hasExternalVariable(activeVariable.value)) {
                      variableValues[activeVariable.value] = e.target.value;
                    }
                  }
                })
              ]),
              h("div", { class: "pp-var-tabs" }, vars.map(function(name) {
                return h("button", {
                  type: "button",
                  class: ["pp-var-tag", activeVariable.value === name ? "active" : "", hasExternalVariable(name) ? "external" : ""],
                  title: hasExternalVariable(name) ? "外部变量输入已接管" : "模板内变量",
                  onClick: function() { activeVariable.value = name; }
                }, [name, hasExternalVariable(name) ? h("span", { class: "pp-var-source" }, "外") : null]);
              }))
            ]) : h("div", { class: "pp-no-vars" }, "此模板没有变量，可直接应用。")
          ]),

          h("section", { class: "pp-detail-section pp-preview-section", "aria-label": "指令模板" }, [
            h("div", { class: "pp-preview-heading" }, [
              h("div", { class: "pp-preview-mode" }, [
                h("button", {
                  type: "button",
                  class: ["ppui-btn", documentMode.value === "source" ? "primary" : ""],
                  "aria-pressed": documentMode.value === "source",
                  onClick: function() { documentMode.value = "source"; }
                }, "源码"),
                h("button", {
                  type: "button",
                  class: ["ppui-btn", documentMode.value === "preview" ? "primary" : ""],
                  "aria-pressed": documentMode.value === "preview",
                  onClick: function() { documentMode.value = "preview"; }
                }, "预览")
              ]),
              h("div", { class: "pp-preview-actions" }, [
                dirty ? h("span", { class: "pp-section-hint", role: "status" }, "未保存") : null,
                h("button", { type: "button", class: "ppui-btn", onClick: copyPrompt }, "复制"),
                h("button", { type: "button", class: "ppui-btn", onClick: applySelected }, "应用到节点输出"),
                h("button", {
                  type: "button",
                  class: "ppui-btn primary",
                  disabled: !dirty || !!savingInstructionKey.value,
                  onClick: function() { return saveInstruction(template); }
                }, saving ? "保存中…" : readOnly ? "另存副本" : "保存")
              ])
            ]),
            documentMode.value === "source"
              ? h("textarea", {
                  key: key,
                  class: "pp-preview-textarea",
                  "aria-label": "指令模板源码",
                  readonly: saving,
                  value: selectedInstruction.value,
                  onInput: function(e) { updateInstructionDraft(template, e.target.value); }
                })
              : h("div", { class: "pp-preview-markdown", innerHTML: renderMarkdown(renderedPrompt.value) }),
            template.example ? h("div", { class: "pp-example-line" }, [h("b", {}, "示例："), String(template.example)]) : null
          ])
        ])
      ]);
    }

    return function() {
      // ✅ 使用统一样式类名
      return h("div", { class: "ppui-root eagle-prompt-presets-root", ref: function(el) { visibleRoot = el; }, style: "height:100%;display:flex;flex-direction:column;overflow:hidden;" }, [
        // 工具栏
        h("div", { class: "ppui-toolbar", style: "flex-shrink:0" }, [
          h("select", {
            class: "ppui-btn",
            value: selectedCategory.value,
            onChange: function(e) { selectedCategory.value = e.target.value; }
          }, categories.value.map(function(cat) { return h("option", { value: cat }, cat); })),

          h("input", {
            class: "ppui-search",
            type: "text",
            placeholder: "搜索名称、指令、示例或标签...",
            value: keyword.value,
            onInput: function(e) { keyword.value = e.target.value; }
          }),
          h("span", { class: "ppui-badge" }, filteredTemplates.value.length + " / " + templates.value.length),
          h("div", { class: "ppui-toolbar-sep" }),
          h("button", {
            class: "ppui-btn",
            title: "刷新",
            onClick: function() { loadTemplates({ forceRefresh: true }); }
          }, "↻"),
          h("button", { class: "ppui-btn", onClick: function() { showImport.value = true; } }, "📁 导入"),
          h("button", { class: "ppui-btn primary", onClick: handleCreate }, "＋ 新建"),
          h("button", { class: "ppui-btn", title: "设置", onClick: function() { showSettings.value = true; } }, "⚙")
        ]),

        // 主体区域
        loading.value
          ? h("div", { class: "ppui-loading" }, "加载模板中...")
          : errorMessage.value
            ? h("div", { class: "ppui-error" }, [
                errorMessage.value,
                h("button", {
                  class: "ppui-btn",
                  onClick: function() { loadTemplates({ forceRefresh: true }); }
                }, "重试")
              ])
            : h("div", { class: "ppui-main", style: { flex: "1 1 auto", overflow: "hidden", minHeight: "0", height: "100%" } }, [
                h("div", { class: "pp-split-layout" }, [
                  h("aside", {
                    class: "ppui-sidebar pp-master",
                    style: { flex: "0 0 " + (masterRatio.value * 100).toFixed(3) + "%", width: "auto" }
                  }, filteredTemplates.value.length
                    ? filteredTemplates.value.map(renderMasterItem)
                    : [h("div", { class: "ppui-empty" }, "没有匹配的模板")]),
                  h("div", {
                    class: "pp-splitter",
                    role: "separator",
                    tabindex: "0",
                    "aria-orientation": "vertical",
                    title: "拖拽调整模板列表与详情区比例",
                    onPointerdown: beginMasterResize,
                    onKeydown: function(event) {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      masterRatio.value = Math.max(0.20, Math.min(0.60, masterRatio.value + (event.key === "ArrowLeft" ? -0.02 : 0.02)));
                      persistSplitLayout(true);
                    }
                  }),
                  renderDetail()
                ])
              ]),

        // 对话框
        h(TemplateEditor, {
          visible: showEditor.value,
          template: editingTemplate.value,
          categories: categories.value,
          onClose: function() { showEditor.value = false; },
          onSave: handleSave
        }),

        h(ImportDialog, {
          visible: showImport.value,
          onClose: function() { showImport.value = false; },
          onImported: function() { loadTemplates(); }
        }),

        h(SettingsDialog, {
          node: props.node,
          visible: showSettings.value,
          categories: categories.value,
          onClose: function() { showSettings.value = false; },
          onSaved: function() { loadTemplates(); }
        }),

        deleteTarget.value ? h("div", { class: "ppui-settings-backdrop show", onClick: function() { deleteTarget.value = null; } }, [
          h("div", { class: "ppui-settings-panel", style: { width: "420px" }, onClick: function(e) { e.stopPropagation(); } }, [
            h("h3", { class: "pp-settings-title" }, "删除模板"),
            h("div", { class: "pp-setting-card" }, "确定删除模板「" + (deleteTarget.value.Label || "未命名") + "」吗？此操作不可撤销。"),
            h("div", { class: "ppui-settings-row pp-settings-footer" }, [
              h("button", { class: "ppui-btn", onClick: function() { deleteTarget.value = null; } }, "取消"),
              h("button", { class: "ppui-btn ppui-danger", onClick: confirmDelete }, "删除")
            ])
          ])
        ]) : null,

        notice.text ? h("div", {
          class: ["pp-settings-message", notice.error ? "error" : ""],
          style: { position: "absolute", right: "16px", bottom: "16px", zIndex: 80, maxWidth: "420px" }
        }, notice.text) : null
      ]);
    };
  }
};

// ============ 注册 ComfyUI 扩展 ============
app.registerExtension({
  name: "EagleSuite.PromptPresets",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "EaglePromptPresets") return;

    var HIDDEN_WIDGETS = ["prompt", "template", "local_variables", "ui_state"];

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
        var widget = node.widgets[i];
        if (HIDDEN_WIDGETS.indexOf(widget.name) < 0) continue;
        widget.type = "hidden";
        widget.options = widget.options || {};
        Object.assign(widget.options, { hidden: true, vueNode: "never", hideInPanel: true });
        widget.computeSize = function() { return [0, -4]; };
        widget.hidden = true;
        widget.draw = function() {};
        node.widgets.splice(i, 1, widget);
        found = true;
      }
      if (found) node.setDirtyCanvas(true, true);
      return found;
    };

    var originalOnNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function() {
      if (originalOnNodeCreated) originalOnNodeCreated.apply(this, arguments);
      if (this._ppInit || this._ppMounting) return;
      this._ppMounting = true;

      var node = this;
      if (!this.size || Number(this.size[0]) < 420 || Number(this.size[1]) < 260) {
        this.setSize([960, 720]);
      }
      hideWidgets(this);

      setTimeout(function() {
        if (!hideWidgets(node)) setTimeout(function() { hideWidgets(node); }, 500);
      }, 300);

      // ✅ 加载统一样式
      var container = null;
      try {
        loadStyles();

      this.serialize_widgets = true;

          container = document.createElement("div");
          container.className = "eagle-prompt-presets-root";
          // ComfyUI may cache a DOM widget host's creation-time percentage width.
          // Start with the node's real pixel width and keep it synchronized below.
          // Prevent the Nodes 2.0 auto grid from using the entire list and
          // Markdown document as this widget's intrinsic height. The native
          // flex row can grow and shrink while the panes scroll internally.
          container.style.cssText = "width:940px;max-width:none;min-width:0;min-height:280px;contain:size;box-sizing:border-box;overflow:hidden;";

          var PRESETS_MIN_VIEWPORT_HEIGHT = 280;
          var PRESETS_DEFAULT_VIEWPORT_HEIGHT = 600;
          var currentViewportHeight = PRESETS_DEFAULT_VIEWPORT_HEIGHT;
          var MAX_VIEWPORT_HEIGHT = 4096;
          var domWidget = this.addDOMWidget("preview", "div", container, {
            serialize: false,
            hideOnZoom: false,
            hideInPanel: true,
            getMinHeight: function() { return PRESETS_MIN_VIEWPORT_HEIGHT; },
            getMaxHeight: function() { return MAX_VIEWPORT_HEIGHT; },
            getHeight: function() { return currentViewportHeight; },
          });
          domWidget.width = undefined;
          domWidget._eagleViewportHeight = PRESETS_DEFAULT_VIEWPORT_HEIGHT;
          // No instance computeSize: that opts this full-surface DOMWidget into
          // LiteGraph's fixed-height path. The native computeLayoutSize keeps
          // the minimum bounded while assigning the user's remaining height.
          this._ppWidget = domWidget;

      var vueApp = createApp({
        render: function() {
          return h(PromptPresetsApp, {
            node: node,
            onApply: function(prompt, template, localVariables) {
              var promptWidget = node.widgets.find(function(w) { return w.name === "prompt"; });
              var templateWidget = node.widgets.find(function(w) { return w.name === "template"; });
              var variablesWidget = node.widgets.find(function(w) { return w.name === "local_variables"; });

              if (promptWidget) promptWidget.value = prompt;
              if (templateWidget) templateWidget.value = template;
               if (variablesWidget) variablesWidget.value = localVariables;

               node.graph?.change?.();
               node.setDirtyCanvas(true, true);
            }
          });
        }
      });

      vueApp.mount(container);
      this._ppVueApp = vueApp;
      this._ppContainer = container;
      this._ppReleaseWheel = bindNodeWidgetScroll(container);
      this._ppInit = true;
      this._ppMounting = false;

          // LiteGraph 会在选中、拖动或恢复工作流时重新测量 DOMWidget。
          // 根元素使用节点的实时像素宽高；DOMWidget 本身继续使用原生可增长
          // 布局契约，避免固定最小高度裁剪及恢复时的高度反馈。
          var syncLayout = function(target, size) {
            if (!target || !target._ppContainer) return;
            var currentSize = size || target.size || [960, 720];
            var nodeWidth = Math.max(440, Number(currentSize[0]) || 960);
            var width = Math.max(420, nodeWidth - 20);
            currentViewportHeight = Math.min(MAX_VIEWPORT_HEIGHT, Math.max(PRESETS_MIN_VIEWPORT_HEIGHT, (Number(currentSize[1]) || 720) - 120));
            target._ppWidget._eagleViewportHeight = currentViewportHeight;
            var root = target._ppContainer;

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
            // The renderer owns the host height; inner panes scroll internally.
          };
          this._ppSyncLayout = function(size) {
            syncLayout(this, size || this.size);
          };

          var previousOnResize = this.onResize;
          this.onResize = function(size) {
            if (previousOnResize) previousOnResize.apply(this, arguments);
            this._ppSyncLayout?.(size);
          };
          this.onResize(this.size);
          requestAnimationFrame(() => this._ppSyncLayout?.(this.size));
          setTimeout(() => this._ppSyncLayout?.(this.size), 250);

          var previousOnConfigure = this.onConfigure;
          this.onConfigure = function() {
            if (previousOnConfigure) previousOnConfigure.apply(this, arguments);
            hideWidgets(this);
            this._ppRestoreSplitLayout?.();
            setTimeout(() => this._eagleRestoreUiState?.(), 0);
            requestAnimationFrame(() => {
              hideWidgets(this);
              this._ppSyncLayout?.(this.size);
            });
          };

      var previousOnConnectionsChange = this.onConnectionsChange;
      this.onConnectionsChange = function() {
        if (previousOnConnectionsChange) previousOnConnectionsChange.apply(this, arguments);
        var node = this;
        setTimeout(function() {
          if (node._ppSyncExternalVariables) node._ppSyncExternalVariables();
        }, 0);
      };

      var previousOnRemoved = this.onRemoved;
      this.onRemoved = function() {
        this._ppReleaseWheel?.();
        this._ppReleaseWheel = null;
        this._ppStopSplitDrag?.();
        if (this._ppVueApp) this._ppVueApp.unmount();
            this._ppVueApp = null;
            this._ppContainer = null;
            this._ppWidget = null;
            this._ppSyncLayout = null;
            this._ppInit = false;
            this._ppMounting = false;
            if (previousOnRemoved) previousOnRemoved.apply(this, arguments);
          };
      } catch (error) {
        this._ppReleaseWheel?.();
        this._ppReleaseWheel = null;
        this._ppInit = false;
        this._ppMounting = false;
        hideWidgets(this);
        console.error("[Eagle Suite] Prompt Presets Vue mount failed:", error);
        if (container) {
          container.className = "eagle-prompt-presets-root";
          container.style.cssText = "height:100%;padding:16px;overflow:auto;";
          container.textContent = "Prompt Presets UI failed to initialize. Check the browser console and refresh after fixing the extension error.";
        }
      }
    };
  }
});

// ============ 辅助函数 ============
function readLinkedPromptVariables(node) {
  var result = {};
  if (!node || !node.inputs) return result;
  var graph = node.graph || app.graph;
  if (!graph) return result;

  for (var i = 0; i < node.inputs.length; i++) {
    var input = node.inputs[i];
    if (input.name !== "variables" || input.link == null) continue;

    var link = graph.links && graph.links[input.link];
    if (!link) continue;

    var originNode = graph.getNodeById && graph.getNodeById(link.origin_id);
    if (!originNode) continue;

    // 优先使用 EaglePromptVariablesNode 暴露的统一 getter，避免直接遍历 widgets
    // 时因 hidden widget 或未初始化导致读取失败。
    if (typeof originNode._ppGetVariables === "function") {
      try {
        var fromNode = originNode._ppGetVariables();
        if (fromNode && typeof fromNode === "object") {
          Object.keys(fromNode).forEach(function(key) {
            if (key) result[key] = fromNode[key];
          });
        }
        continue;
      } catch (e) { console.warn("[EaglePromptPresets] _ppGetVariables 失败:", e); }
    }

    // Fallback：直接读取左侧节点的 widgets（兼容 EaglePromptVariablesNode 未挂载或旧版本）
    var widgets = originNode.widgets || [];
    var countWidget = widgets.find(function(w) { return w.name === "变量数量"; });
    var count = Math.max(0, Math.min(32, Number(countWidget && countWidget.value) || 0));
    for (var index = 1; index <= count; index++) {
      var nameWidget = widgets.find(function(w) { return w.name === "变量名_" + index; });
      var valueWidget = widgets.find(function(w) { return w.name === "变量值_" + index; });
      var key = String(nameWidget && nameWidget.value || "").trim()
        .replace(/^\{\{\s*|\s*\}\}$/g, "");
      if (key) result[key] = valueWidget ? String(valueWidget.value == null ? "" : valueWidget.value) : "";
    }

    // 兼容早期 JSON 变量节点，避免已有工作流失效。
    var variablesWidget = widgets.find(function(w) { return w.name === "variables_json"; });
    if (variablesWidget) try {
      var parsed = JSON.parse(variablesWidget.value || "{}");
      Object.keys(parsed).forEach(function(key) { result[key] = parsed[key]; });
    } catch (e) { console.warn("解析外部变量 JSON 失败:", e); }
  }

  return result;
}

function syncLinkedPromptVariableNames(node, names) {
  if (!node || !node.inputs) return;
  var graph = node.graph || app.graph;
  if (!graph) return;

  for (var i = 0; i < node.inputs.length; i++) {
    var input = node.inputs[i];
    if (input.name !== "variables" || input.link == null) continue;
    var link = graph.links && graph.links[input.link];
    if (!link) continue;
    var originNode = graph.getNodeById && graph.getNodeById(link.origin_id);
    if (originNode && originNode._ppSetRequiredVariables) {
      originNode._ppSetRequiredVariables(names || []);
    }
  }
}

function templateCoverUrl(cover, templateFilePath) {
  var resolvedCover = resolveTemplateCoverSource(cover, templateFilePath);
  if (!resolvedCover) return "";
  if (String(resolvedCover).startsWith("http://") || String(resolvedCover).startsWith("https://")) return resolvedCover;
  if (String(resolvedCover).startsWith("data:")) return resolvedCover;
  if (String(resolvedCover).startsWith("blob:")) return resolvedCover;
  if (/^\/(?:eaglePromptPresets\/cover(?:\?|$)|view\?|api\/)/.test(String(resolvedCover))) return resolvedCover;
  return "/eaglePromptPresets/cover?path=" + encodeURIComponent(resolvedCover);
}

function renderMarkdownLegacy(text) {
  if (!text) return "";

  var html = String(text)
    // 转义 HTML 特殊字符
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    // 代码块
    .replace(/```([\s\S]*?)```/g, function(_, code) {
      return '<pre class="pp-md-code">' + code.trim() + '</pre>';
    })
    // 行内代码
    .replace(/`([^`]+)`/g, '<code class="pp-md-icode">$1</code>')
    // 标题
    .replace(/^### (.+)$/gm, '<h4 class="pp-md-h">$1</h4>')
    .replace(/^## (.+)$/gm, '<h3 class="pp-md-h">$1</h3>')
    .replace(/^# (.+)$/gm, '<h2 class="pp-md-h">$1</h2>')
    // 粗体
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // 斜体
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    // 引用块
    .replace(/^&gt; (.+)$/gm, '<blockquote class="pp-md-quote">$1</blockquote>')
    // 无序列表
    .replace(/^- (.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>')
    // 有序列表
    .replace(/^\d+\. (.+)$/gm, '<li>$1</li>')
    // 链接
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    // 换行
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>');

  // 表格处理（简化版）
  var lines = html.split('<br>');
  var inTable = false;
  var tableHtml = [];
  var result = [];

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    
    if (line.includes('|')) {
      if (!inTable) {
        inTable = true;
        tableHtml = ['<table class="pp-md-table">'];
      }
      
      var cells = line.split('|').filter(function(c) { return c.trim(); });
      
      // 检查是否为分隔行
      if (cells.every(function(c) { return /^[\s:-]+$/.test(c); })) {
        continue;
      }
      
      var isHeader = !tableHtml.some(function(h) { return h.includes('<tr>'); });
      var tag = isHeader ? 'th' : 'td';
      
      tableHtml.push('<tr>');
      cells.forEach(function(cell) {
        tableHtml.push('<' + tag + '>' + cell.trim() + '</' + tag + '>');
      });
      tableHtml.push('</tr>');
    } else {
      if (inTable) {
        tableHtml.push('</table>');
        result.push(tableHtml.join(''));
        tableHtml = [];
        inTable = false;
      }
      result.push(line);
    }
  }

  if (inTable) {
    tableHtml.push('</table>');
    result.push(tableHtml.join(''));
  }

  return result.join('<br>');
}

function escapeMarkdownHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeMarkdownHref(value) {
  var href = String(value || "").trim();
  if (!/^(https?:|mailto:|#|\/)/i.test(href)) return "";
  return escapeMarkdownHtml(href);
}

function renderMarkdownInline(value) {
  var tokens = [];
  var token = function(html) {
    var index = tokens.push(html) - 1;
    return "\u0000PP" + index + "\u0000";
  };

  var html = escapeMarkdownHtml(value);
  html = html.replace(/`([^`]+)`/g, function(_, code) {
    return token('<code class="pp-md-icode">' + code + '</code>');
  });
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+[\"'][^\"']*[\"'])?\)/g, function(_, label, href) {
    var safeHref = safeMarkdownHref(href.replace(/&amp;/g, "&"));
    if (!safeHref) return label;
    return token('<a href="' + safeHref + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
  });
  html = html.replace(/\{\{\s*\w+\s*\}\}/g, token);
  html = html
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  html = html.replace(/\u0000PP(\d+)\u0000/g, function(_, index) {
    return tokens[Number(index)] || "";
  });
  return html;
}

function splitMarkdownCells(line) {
  var value = String(line || "").trim().replace(/^\|/, "").replace(/\|$/, "");
  var cells = [];
  var current = "";
  var escaped = false;
  for (var i = 0; i < value.length; i += 1) {
    var character = value.charAt(i);
    if (escaped) {
      current += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "|") {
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

function renderMarkdown(text) {
  if (!text) return "";

  var lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  var output = [];
  var paragraph = [];
  var listType = "";
  var inCode = false;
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

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    if (inCode) {
      if (/^\s*```/.test(line)) {
        output.push('<pre class="pp-md-code"><code' + (codeLanguage ? ' data-language="' + escapeMarkdownHtml(codeLanguage) + '"' : "") + '>' + escapeMarkdownHtml(codeLines.join("\n")) + "</code></pre>");
        inCode = false;
        codeLanguage = "";
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }

    var fence = line.match(/^\s*```\s*([^\s`]*)/);
    if (fence) {
      flushParagraph();
      closeList();
      inCode = true;
      codeLanguage = fence[1] || "";
      continue;
    }

    if (line.indexOf("|") >= 0 && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      flushParagraph();
      closeList();
      var headers = splitMarkdownCells(line);
      output.push('<table class="pp-md-table"><thead><tr>' + headers.map(function(cell) {
        return "<th>" + renderMarkdownInline(cell) + "</th>";
      }).join("") + "</tr></thead><tbody>");
      i += 2;
      while (i < lines.length && lines[i].indexOf("|") >= 0 && lines[i].trim()) {
        var cells = splitMarkdownCells(lines[i]);
        output.push("<tr>" + cells.map(function(cell) {
          return "<td>" + renderMarkdownInline(cell) + "</td>";
        }).join("") + "</tr>");
        i++;
      }
      output.push("</tbody></table>");
      i--;
      continue;
    }

    var heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      closeList();
      var level = Math.min(6, heading[1].length + 1);
      output.push('<h' + level + ' class="pp-md-h">' + renderMarkdownInline(heading[2]) + "</h" + level + ">");
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flushParagraph();
      closeList();
      output.push("<hr>");
      continue;
    }

    var quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      closeList();
      output.push('<blockquote class="pp-md-quote">' + renderMarkdownInline(quote[1]) + "</blockquote>");
      continue;
    }

    var unordered = line.match(/^\s*[-+*]\s+(?:\[([ xX])\]\s+)?(.*)$/);
    if (unordered) {
      flushParagraph();
      openList("ul");
      var checkbox = unordered[1] == null ? "" : '<input type="checkbox" disabled' + (/x/i.test(unordered[1]) ? " checked" : "") + "> ";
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
    paragraph.push(line);
  }

  if (inCode) {
    output.push('<pre class="pp-md-code"><code>' + escapeMarkdownHtml(codeLines.join("\n")) + "</code></pre>");
  }
  flushParagraph();
  closeList();
  return output.join("");
}
