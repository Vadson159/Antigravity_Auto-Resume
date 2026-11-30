// Sidecar AUX_PANE dashboard UI for Auto-Resume.
// Uses prefixed `--qar-*` tokens so Antigravity preload.js theme variables
// (`--background`, `--foreground`, `--muted`, `--muted-foreground`, etc.) never collide.
// Shares widget styling, preset detection, timer formatting, and prompt presets via widget_shared.mjs.

import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from './settings.mjs';
import { buildWidgetSharedScript } from './widget_shared.mjs';

export const UI_VERSION = 7;

const WIDGET_META_JSON = JSON.stringify({
  defaults: DEFAULT_WIDGET_SETTINGS,
  presets: WIDGET_PRESETS,
  densities: WIDGET_DENSITY_VALUES,
}).replace(/</g, '\\u003c');

const WIDGET_SHARED_JS = buildWidgetSharedScript();

const LOGO_SVG = `<svg width="20" height="20" viewBox="0 0 128 128" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="qarLogoGrad" x1="16" y1="14" x2="112" y2="114" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="52%" stop-color="#06B6D4"/>
      <stop offset="100%" stop-color="#10B981"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="30" fill="url(#qarLogoGrad)"/>
  <path d="M91 60A28 28 0 1 0 85.5 81" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round"/>
  <path d="M92.5 42V61.5H73" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M56 50.5C56 48.8 57.9 47.8 59.3 48.8L77 61.2C78.2 62 78.2 64 77 64.8L59.3 77.2C57.9 78.2 56 77.2 56 75.5V50.5Z" fill="#FFFFFF"/>
</svg>`;

export function createSidebarHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Auto-Resume</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      color-scheme: light dark;
      --qar-bg: var(--background, #141417);
      --qar-card: var(--card, #1c1c21);
      --qar-fg: var(--foreground, #f4f4f5);
      --qar-fg-2: color-mix(in srgb, var(--foreground, #f4f4f5) 76%, transparent);
      --qar-fg-muted: color-mix(in srgb, var(--foreground, #f4f4f5) 56%, transparent);
      --qar-border: color-mix(in srgb, var(--foreground, #f4f4f5) 11%, transparent);
      --qar-border-strong: color-mix(in srgb, var(--foreground, #f4f4f5) 18%, transparent);
      --qar-fill: color-mix(in srgb, var(--foreground, #f4f4f5) 5.5%, transparent);
      --qar-fill-hover: color-mix(in srgb, var(--foreground, #f4f4f5) 10%, transparent);
      --qar-field: color-mix(in srgb, var(--foreground, #f4f4f5) 4%, transparent);
      --qar-accent: #06b6d4;
      --qar-accent-2: #3b82f6;
      --qar-ok: #22c55e;
      --qar-warn: #f59e0b;
      --qar-danger: #ef4444;
      --qar-font: var(--font-family, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      --qar-mono: var(--editor-font-family, "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--qar-bg);
      color: var(--qar-fg);
      font-family: var(--qar-font);
      font-size: 13px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }

    * { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--qar-fg) 20%, transparent) transparent; }

    .shell {
      max-width: 680px;
      margin: 0 auto;
      padding: 16px 16px 28px;
    }

    /* Top Bar */
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-weight: 600;
      font-size: 14.5px;
      letter-spacing: -0.01em;
    }
    .brand-icon {
      display: inline-flex;
      border-radius: 6px;
      box-shadow: 0 2px 8px rgba(6, 182, 212, 0.25);
    }
    .topbar-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 500;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      color: var(--qar-fg-2);
    }
    .status-pill.accent {
      background: color-mix(in srgb, var(--qar-accent) 14%, transparent);
      border-color: color-mix(in srgb, var(--qar-accent) 35%, transparent);
      color: var(--qar-accent);
    }
    .status-pill.warn {
      background: color-mix(in srgb, var(--qar-warn) 14%, transparent);
      border-color: color-mix(in srgb, var(--qar-warn) 38%, transparent);
      color: var(--qar-warn);
    }
    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--qar-ok);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--qar-ok) 22%, transparent);
    }
    .status-dot.warn {
      background: var(--qar-warn);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--qar-warn) 22%, transparent);
    }
    .icon-btn {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      color: var(--qar-fg-2);
      display: inline-grid;
      place-items: center;
      cursor: pointer;
      transition: background 0.14s ease, color 0.14s ease, transform 0.15s ease;
    }
    .icon-btn:hover {
      background: var(--qar-fill-hover);
      color: var(--qar-fg);
    }
    .icon-btn.spinning svg { animation: qar-spin 0.65s linear infinite; }
    @keyframes qar-spin { to { transform: rotate(360deg); } }

    /* Segmented Tabs */
    .tabs {
      display: inline-grid;
      grid-template-columns: 1fr 1fr;
      width: 100%;
      gap: 4px;
      padding: 4px;
      border-radius: 11px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      margin-bottom: 16px;
    }
    .tab-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 0;
      border-radius: 8px;
      padding: 7px 12px;
      background: transparent;
      color: var(--qar-fg-muted);
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
    }
    .tab-btn:hover { color: var(--qar-fg); }
    .tab-btn.active {
      background: var(--qar-card);
      color: var(--qar-fg);
      font-weight: 600;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18), 0 0 0 1px var(--qar-border);
    }
    .tab-count {
      font-size: 11px;
      font-weight: 600;
      padding: 0 6px;
      min-width: 18px;
      height: 18px;
      line-height: 18px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--qar-accent) 20%, transparent);
      color: var(--qar-accent);
      font-variant-numeric: tabular-nums;
    }

    /* Cards & Sections */
    .card {
      background: var(--qar-card);
      border: 1px solid var(--qar-border);
      border-radius: 14px;
      padding: 14px 16px;
      margin-bottom: 12px;
    }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 11px;
      flex-wrap: wrap;
    }
    .card-title {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: var(--qar-fg-muted);
    }
    .card-title svg { opacity: 0.85; }
    .card-meta {
      font-size: 11.5px;
      color: var(--qar-fg-muted);
      font-variant-numeric: tabular-nums;
    }

    /* Hero Current Conversation Control */
    .hero-box {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 11px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      transition: border-color 0.18s ease, background 0.18s ease;
    }
    .hero-box[data-armed="true"] {
      border-color: color-mix(in srgb, var(--qar-accent) 55%, var(--qar-border));
      background: color-mix(in srgb, var(--qar-accent) 9%, var(--qar-fill));
    }
    .hero-box[data-paused="true"] {
      border-color: color-mix(in srgb, var(--qar-warn) 65%, var(--qar-border));
      background: color-mix(in srgb, var(--qar-warn) 10%, var(--qar-fill));
    }
    .hero-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .hero-check {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      cursor: pointer;
      font-weight: 600;
      font-size: 13.5px;
      user-select: none;
    }
    .custom-check {
      appearance: none;
      -webkit-appearance: none;
      width: 18px;
      height: 18px;
      margin: 0;
      border-radius: 5px;
      border: 1.5px solid var(--qar-border-strong);
      background: var(--qar-card);
      display: inline-grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: all 0.14s ease;
    }
    .custom-check:hover { border-color: var(--qar-accent); }
    .custom-check:checked {
      background: linear-gradient(135deg, var(--qar-accent-2), var(--qar-accent));
      border-color: transparent;
    }
    .custom-check:checked::after {
      content: "";
      width: 9px;
      height: 5px;
      border-left: 2px solid #fff;
      border-bottom: 2px solid #fff;
      transform: rotate(-45deg) translate(1px, -1px);
    }
    .countdown-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-family: var(--qar-mono);
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      background: color-mix(in srgb, var(--qar-accent) 16%, transparent);
      color: var(--qar-accent);
    }
    .hero-sub {
      padding-left: 28px;
      font-size: 12px;
      color: var(--qar-fg-2);
    }
    .hero-warn {
      margin-left: 28px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--qar-warn) 45%, transparent);
      background: color-mix(in srgb, var(--qar-warn) 12%, transparent);
      font-size: 12px;
      color: var(--qar-fg);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .hero-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-left: 28px;
      flex-wrap: wrap;
    }
    .model-tag {
      font-size: 11.5px;
      font-weight: 500;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      color: var(--qar-fg-2);
    }

    /* Quota Timers Responsive Grid */
    .quota-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 10px;
    }
    .quota-tile {
      padding: 12px;
      border-radius: 11px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .quota-tile-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-weight: 600;
      font-size: 13px;
    }
    .bucket-block {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .bucket-header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .bucket-label {
      color: var(--qar-fg-2);
      font-weight: 500;
    }
    .bucket-values {
      display: inline-flex;
      align-items: baseline;
      gap: 6px;
      font-variant-numeric: tabular-nums;
    }
    .bucket-pct {
      font-weight: 600;
      color: var(--qar-fg);
    }
    .bucket-timer {
      font-size: 11.5px;
      color: var(--qar-fg-muted);
    }
    .bucket-burn {
      font-size: 11px;
      color: var(--qar-fg-muted);
      font-variant-numeric: tabular-nums;
    }
    .bucket-burn.warn {
      color: var(--qar-warn);
      font-weight: 500;
    }
    .bucket-burn.danger {
      color: var(--qar-danger);
      font-weight: 600;
    }
    .bar-track {
      height: 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--qar-fg) 10%, transparent);
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 0.25s ease;
    }

    /* Queue & History Rows */
    .row-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      margin-bottom: 8px;
      flex-wrap: wrap;
    }
    .row-item.is-paused {
      border-color: color-mix(in srgb, var(--qar-warn) 50%, var(--qar-border));
      background: color-mix(in srgb, var(--qar-warn) 8%, var(--qar-fill));
    }
    .row-item.is-editing {
      border-color: var(--qar-accent);
    }
    .row-item:last-child { margin-bottom: 0; }
    .row-priority {
      display: inline-flex;
      flex-direction: column;
      gap: 2px;
      flex-shrink: 0;
    }
    .prio-btn {
      width: 20px;
      height: 16px;
      padding: 0;
      border-radius: 4px;
      border: 1px solid var(--qar-border);
      background: var(--qar-card);
      color: var(--qar-fg-2);
      font-size: 9.5px;
      line-height: 1;
      cursor: pointer;
      display: inline-grid;
      place-items: center;
    }
    .prio-btn:hover:not(:disabled) {
      border-color: var(--qar-accent);
      color: var(--qar-fg);
    }
    .prio-btn:disabled {
      opacity: 0.3;
      cursor: default;
    }
    .row-main {
      flex: 1;
      min-width: 140px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .row-title {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .row-sub {
      font-size: 11.5px;
      color: var(--qar-fg-muted);
      font-variant-numeric: tabular-nums;
    }
    .row-sub.warn {
      color: var(--qar-warn);
    }
    .row-right {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }

    /* Inline Task Editor Panel */
    .task-editor {
      margin-top: 10px;
      padding: 12px;
      border-radius: 11px;
      border: 1px solid color-mix(in srgb, var(--qar-accent) 48%, var(--qar-border));
      background: color-mix(in srgb, var(--qar-accent) 6%, var(--qar-fill));
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .task-editor-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-weight: 600;
      font-size: 12.5px;
    }
    .editor-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 8px 12px;
    }
    .field-col {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .field-label {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--qar-fg-2);
    }
    .select-input {
      width: 100%;
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-card);
      color: var(--qar-fg);
      font: inherit;
      font-size: 12px;
      outline: none;
    }
    .select-input:focus { border-color: var(--qar-accent); }

    /* History Stats Bar */
    .history-stats {
      font-size: 11.5px;
      color: var(--qar-fg-2);
      font-variant-numeric: tabular-nums;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      margin-bottom: 10px;
    }

    /* Badges & Buttons */
    .badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--qar-accent) 16%, transparent);
      color: var(--qar-accent);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .badge.ok { background: color-mix(in srgb, var(--qar-ok) 16%, transparent); color: var(--qar-ok); }
    .badge.warn { background: color-mix(in srgb, var(--qar-warn) 18%, transparent); color: var(--qar-warn); }
    .badge.danger { background: color-mix(in srgb, var(--qar-danger) 16%, transparent); color: var(--qar-danger); }
    .badge.muted { background: var(--qar-fill); color: var(--qar-fg-muted); border: 1px solid var(--qar-border); }

    .btn {
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-fill);
      color: var(--qar-fg);
      border-radius: 8px;
      padding: 5px 11px;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
    }
    .btn:hover { background: var(--qar-fill-hover); }
    .btn.primary {
      background: linear-gradient(135deg, var(--qar-accent-2), var(--qar-accent));
      border-color: transparent;
      color: #ffffff;
      font-weight: 600;
    }
    .btn.primary:hover { filter: brightness(1.08); }
    .btn.warn {
      color: var(--qar-warn);
      border-color: color-mix(in srgb, var(--qar-warn) 45%, transparent);
      background: color-mix(in srgb, var(--qar-warn) 12%, transparent);
      font-weight: 600;
    }
    .btn.warn:hover { background: color-mix(in srgb, var(--qar-warn) 20%, transparent); }
    .btn.danger {
      color: var(--qar-danger);
      border-color: color-mix(in srgb, var(--qar-danger) 35%, transparent);
      background: color-mix(in srgb, var(--qar-danger) 10%, transparent);
    }
    .btn.danger:hover { background: color-mix(in srgb, var(--qar-danger) 18%, transparent); }
    .btn.active {
      border-color: color-mix(in srgb, var(--qar-accent) 60%, transparent);
      background: color-mix(in srgb, var(--qar-accent) 16%, transparent);
      color: var(--qar-fg);
      font-weight: 600;
    }
    .btn.sm { padding: 3px 8px; font-size: 11.5px; }

    /* Settings Controls */
    .setting-list {
      display: flex;
      flex-direction: column;
    }
    .setting-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 11px 0;
      border-top: 1px solid var(--qar-border);
      flex-wrap: wrap;
    }
    .setting-item:first-child { border-top: 0; padding-top: 2px; }
    .setting-item:last-child { padding-bottom: 2px; }
    .setting-item.is-disabled { opacity: 0.48; pointer-events: none; }
    .setting-info {
      flex: 1;
      min-width: 170px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .setting-name {
      font-weight: 500;
      font-size: 13px;
      color: var(--qar-fg);
    }
    .setting-desc {
      font-size: 12px;
      color: var(--qar-fg-muted);
      line-height: 1.4;
    }
    .inline-controls {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .time-input {
      padding: 4px 7px;
      border-radius: 7px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-field);
      color: var(--qar-fg);
      font: inherit;
      font-family: var(--qar-mono);
      font-size: 12px;
      outline: none;
    }
    .time-input:focus { border-color: var(--qar-accent); }

    /* Pill Toggle Switch */
    .switch {
      position: relative;
      display: inline-flex;
      width: 38px;
      height: 22px;
      flex-shrink: 0;
      cursor: pointer;
    }
    .switch input {
      position: absolute;
      opacity: 0;
      width: 0;
      height: 0;
    }
    .switch-track {
      width: 100%;
      height: 100%;
      border-radius: 999px;
      background: color-mix(in srgb, var(--qar-fg) 18%, transparent);
      border: 1px solid var(--qar-border);
      transition: background 0.18s ease, border-color 0.18s ease;
    }
    .switch-track::after {
      content: "";
      position: absolute;
      top: 3px;
      left: 3px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
      transition: transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .switch input:checked + .switch-track {
      background: linear-gradient(135deg, var(--qar-accent-2), var(--qar-accent));
      border-color: transparent;
    }
    .switch input:checked + .switch-track::after {
      transform: translateX(16px);
    }
    .switch input:focus-visible + .switch-track {
      outline: 2px solid var(--qar-accent);
      outline-offset: 2px;
    }

    /* Segmented Pill Picker */
    .seg-group {
      display: inline-flex;
      gap: 2px;
      padding: 3px;
      border-radius: 9px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      flex-shrink: 0;
    }
    .seg-opt {
      border: 0;
      border-radius: 6px;
      padding: 4px 10px;
      background: transparent;
      color: var(--qar-fg-muted);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, color 0.14s ease;
    }
    .seg-opt:hover { color: var(--qar-fg); }
    .seg-opt.active {
      background: var(--qar-card);
      color: var(--qar-fg);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.16), 0 0 0 1px var(--qar-border);
    }

    /* Buffer Controls */
    .buffer-controls {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .num-input-wrap {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: 8px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-field);
      font-size: 12px;
      color: var(--qar-fg-muted);
    }
    .num-input {
      width: 44px;
      border: 0;
      background: transparent;
      color: var(--qar-fg);
      font: inherit;
      font-weight: 600;
      text-align: right;
      font-variant-numeric: tabular-nums;
      outline: none;
    }

    /* Prompt Editor & JSON Box */
    .prompt-area {
      width: 100%;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-field);
      color: var(--qar-fg);
      font: inherit;
      font-size: 12.5px;
      line-height: 1.45;
      resize: vertical;
      min-height: 62px;
      outline: none;
      transition: border-color 0.15s ease;
    }
    .prompt-area.mono {
      font-family: var(--qar-mono);
      font-size: 11.5px;
    }
    .prompt-area:focus { border-color: var(--qar-accent); }
    .preset-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 8px;
      flex-wrap: wrap;
    }
    .preset-chips {
      display: flex;
      gap: 5px;
      flex-wrap: wrap;
    }
    .chip-btn {
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      color: var(--qar-fg-2);
      border-radius: 999px;
      padding: 3px 9px;
      font: inherit;
      font-size: 11.5px;
      cursor: pointer;
    }
    .chip-btn:hover { background: var(--qar-fill-hover); color: var(--qar-fg); }
    .chip-btn.var-chip {
      font-family: var(--qar-mono);
      font-size: 11px;
      color: var(--qar-accent);
      border-color: color-mix(in srgb, var(--qar-accent) 40%, transparent);
    }
    .var-hint {
      font-size: 11px;
      color: var(--qar-fg-muted);
      margin-top: 6px;
    }
    .save-feedback {
      font-size: 12px;
      font-weight: 500;
      color: var(--qar-ok);
    }
    .save-feedback.err {
      color: var(--qar-danger);
    }

    /* Webhook Config Box */
    .webhook-box {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      margin-top: 8px;
      transition: opacity 0.16s ease;
    }
    .webhook-box.is-disabled {
      opacity: 0.45;
      pointer-events: none;
    }

    /* Theme JSON Export/Import Strip */
    .theme-json-box {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 10px;
      border-radius: 10px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
    }

    /* Notice Banner */
    .notice {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 11px 13px;
      border-radius: 11px;
      border: 1px solid color-mix(in srgb, var(--qar-warn) 40%, transparent);
      background: color-mix(in srgb, var(--qar-warn) 9%, var(--qar-card));
      margin-bottom: 12px;
      font-size: 12px;
      color: var(--qar-fg-2);
    }
    .notice-title { font-weight: 600; color: var(--qar-fg); }
    .notice code {
      display: inline-block;
      padding: 3px 7px;
      border-radius: 6px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
      font-family: var(--qar-mono);
      font-size: 11px;
      color: var(--qar-fg);
      word-break: break-all;
    }

    .empty {
      color: var(--qar-fg-muted);
      font-size: 12.5px;
      padding: 6px 2px;
    }

    /* Widget Customization Studio */
    .card-head-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .studio-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      transition: opacity 0.16s ease;
    }
    .studio-body.is-disabled {
      opacity: 0.45;
      pointer-events: none;
    }
    .preview-shell {
      border-radius: 12px;
      border: 1px solid var(--qar-border);
      overflow: hidden;
      background: var(--qar-fill);
    }
    .preview-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border-bottom: 1px solid var(--qar-border);
      background: var(--qar-fill);
      flex-wrap: wrap;
    }
    .preview-toolbar-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--qar-fg-2);
    }
    .preview-toolbar-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .preview-canvas {
      position: relative;
      padding: 14px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--qar-bg);
      color: var(--qar-fg);
      --pw-theme-card: var(--card, #18181b);
      --pw-theme-fg: var(--foreground, #e4e4e7);
      --pw-theme-muted: var(--muted-foreground, #a1a1aa);
      --pw-theme-border: var(--border, rgba(142, 142, 147, 0.36));
      --pw-theme-secondary: var(--secondary, rgba(142, 142, 147, 0.16));
      overflow: hidden;
      transition: background 0.18s ease, color 0.18s ease;
    }
    .preview-canvas[data-backdrop="oled"] {
      background: #000000;
      --pw-theme-card: #121215;
      --pw-theme-fg: #f4f4f5;
      --pw-theme-muted: #a1a1aa;
      --pw-theme-border: rgba(255, 255, 255, 0.16);
      --pw-theme-secondary: rgba(255, 255, 255, 0.08);
    }
    .preview-canvas[data-backdrop="light"] {
      background: #f4f4f7;
      --pw-theme-card: #ffffff;
      --pw-theme-fg: #18181b;
      --pw-theme-muted: #52525b;
      --pw-theme-border: rgba(24, 24, 27, 0.18);
      --pw-theme-secondary: rgba(24, 24, 27, 0.07);
    }
    .preview-canvas[data-has-blur="true"]::before {
      content: "";
      position: absolute;
      inset: -12px;
      background:
        radial-gradient(circle at 22% 35%, color-mix(in srgb, var(--pw-accent, #38bdf8) 26%, transparent), transparent 46%),
        radial-gradient(circle at 80% 65%, rgba(168, 85, 247, 0.22), transparent 48%);
      pointer-events: none;
    }
    .preview-composer {
      position: relative;
      z-index: 1;
      padding: 8px 11px;
      border-radius: 10px;
      border: 1px solid var(--pw-theme-border);
      background: color-mix(in srgb, var(--pw-theme-card) 82%, transparent);
      color: var(--pw-theme-muted);
      font-size: 11.5px;
      user-select: none;
    }
    .pw-host {
      position: relative;
      z-index: 1;
      display: flex;
      justify-content: var(--pw-align, center);
      width: 100%;
    }
    .pw-card {
      --pw-idle-bg: color-mix(in srgb, var(--pw-bg-base, var(--pw-theme-card)) var(--pw-bg-opacity, 92%), transparent);
      --pw-armed-bg: color-mix(in srgb, var(--pw-accent, #38bdf8) var(--pw-armed-tint, 8%), var(--pw-idle-bg));
      --pw-idle-border: color-mix(in srgb, var(--pw-theme-border) var(--pw-border-opacity, 85%), transparent);
      --pw-armed-border: color-mix(in srgb, color-mix(in srgb, var(--pw-accent, #38bdf8) 54%, var(--pw-theme-border)) var(--pw-border-opacity, 85%), transparent);
      width: 100%;
      max-width: var(--pw-max-width, 100%);
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: var(--pw-pad-y, 10px) var(--pw-pad-x, 12px);
      border-radius: var(--pw-radius, 10px);
      border: var(--pw-border-width, 1px) solid var(--pw-idle-border);
      background: var(--pw-idle-bg);
      color: var(--pw-theme-fg);
      font-size: var(--pw-font-size, 12.5px);
      line-height: 1.4;
      transition: border-color 0.14s ease, background-color 0.14s ease, border-radius 0.14s ease, padding 0.14s ease, max-width 0.14s ease;
    }
    .pw-card[data-blur="true"] {
      -webkit-backdrop-filter: blur(var(--pw-blur, 0px));
      backdrop-filter: blur(var(--pw-blur, 0px));
    }
    .pw-card[data-armed="true"] {
      border-color: var(--pw-armed-border);
      background: var(--pw-armed-bg);
    }
    .pw-top {
      display: flex;
      align-items: center;
      gap: 6px 10px;
      flex-wrap: wrap;
    }
    .pw-check-label {
      order: 1;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      user-select: none;
      font-weight: 500;
      color: var(--pw-theme-fg);
    }
    .pw-checkbox {
      appearance: none;
      -webkit-appearance: none;
      width: 16px;
      height: 16px;
      margin: 0;
      border-radius: 4px;
      border: 1.5px solid color-mix(in srgb, var(--pw-theme-muted) 72%, transparent);
      background: transparent;
      display: inline-grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .pw-checkbox:checked {
      background: linear-gradient(135deg, color-mix(in srgb, var(--pw-accent, #38bdf8) 80%, #09090b), var(--pw-accent, #38bdf8));
      border-color: transparent;
    }
    .pw-checkbox:checked::after {
      content: "";
      width: 9px;
      height: 5px;
      border-left: 2px solid var(--pw-check-ink, #ffffff);
      border-bottom: 2px solid var(--pw-check-ink, #ffffff);
      transform: rotate(-45deg) translate(1px, -1px);
    }
    .pw-right {
      order: 2;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-left: auto;
    }
    .pw-countdown {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-variant-numeric: tabular-nums;
      font-size: max(10.5px, calc(var(--pw-font-size, 12.5px) - 0.5px));
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--pw-accent, #38bdf8) 16%, transparent);
      color: var(--pw-accent, #38bdf8);
      white-space: nowrap;
    }
    .pw-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--pw-accent, #38bdf8);
      animation: pw-pulse 1.8s ease-in-out infinite;
    }
    @keyframes pw-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.8); }
    }
    .pw-meta {
      order: 3;
      flex-basis: 100%;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px 8px;
      padding-left: 24px;
      font-size: max(10px, calc(var(--pw-font-size, 12.5px) - 1px));
      color: var(--pw-theme-muted);
    }
    .pw-card[data-layout="inline"] .pw-top { gap: 5px 8px; }
    .pw-card[data-layout="inline"] .pw-meta {
      order: 2;
      flex-basis: auto;
      padding-left: 0;
    }
    .pw-card[data-layout="inline"] .pw-right { order: 3; }
    .pw-chip {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: 6px;
      background: color-mix(in srgb, var(--pw-theme-secondary) 85%, transparent);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .pw-btn {
      border: 1px solid color-mix(in srgb, var(--pw-theme-border) 80%, transparent);
      background: transparent;
      color: var(--pw-theme-muted);
      border-radius: 6px;
      padding: 2px 7px;
      font: inherit;
      font-size: max(10.5px, calc(var(--pw-font-size, 12.5px) - 1px));
      white-space: nowrap;
    }

    /* Subtabs & Preset Cards */
    .subtabs {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 3px;
      padding: 3px;
      border-radius: 9px;
      background: var(--qar-fill);
      border: 1px solid var(--qar-border);
    }
    .subtab-btn {
      border: 0;
      border-radius: 6px;
      padding: 5px 6px;
      background: transparent;
      color: var(--qar-fg-muted);
      font: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, color 0.14s ease;
    }
    .subtab-btn:hover { color: var(--qar-fg); }
    .subtab-btn.active {
      background: var(--qar-card);
      color: var(--qar-fg);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.16), 0 0 0 1px var(--qar-border);
    }
    .preset-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 7px;
    }
    .preset-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 8px;
      border-radius: 9px;
      border: 1px solid var(--qar-border);
      background: var(--qar-fill);
      color: var(--qar-fg-2);
      font: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
    }
    .preset-card:hover {
      background: var(--qar-fill-hover);
      color: var(--qar-fg);
    }
    .preset-card.active {
      border-color: var(--qar-accent);
      background: color-mix(in srgb, var(--qar-accent) 12%, var(--qar-fill));
      color: var(--qar-fg);
      font-weight: 600;
    }
    .preset-thumb {
      width: 100%;
      height: 20px;
      border-radius: 5px;
      display: flex;
      align-items: center;
      padding: 0 6px;
      gap: 5px;
    }
    .preset-thumb-dot {
      width: 7px;
      height: 7px;
      border-radius: 2px;
      flex-shrink: 0;
    }
    .preset-thumb-line {
      height: 4px;
      border-radius: 99px;
      flex: 1;
      opacity: 0.42;
      background: currentColor;
    }
    .preset-thumb.t-default { background: #1c1c22; border: 1px solid rgba(56, 189, 248, 0.5); color: #e4e4e7; }
    .preset-thumb.t-oled { background: #050507; border: 1px solid rgba(255, 255, 255, 0.16); color: #e4e4e7; }
    .preset-thumb.t-minimal { background: transparent; border: 1px solid rgba(161, 161, 170, 0.35); color: var(--qar-fg-2); }
    .preset-thumb.t-glass { background: linear-gradient(135deg, rgba(15, 23, 42, 0.65), rgba(34, 211, 238, 0.22)); border: 1px solid rgba(34, 211, 238, 0.45); color: #e0f2fe; }

    /* Swatches, Color Pickers & Sliders */
    .control-block {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .control-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .control-label {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--qar-fg);
    }
    .swatch-strip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .swatch-btn {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      border: 1.5px solid rgba(255, 255, 255, 0.22);
      padding: 0;
      cursor: pointer;
      transition: transform 0.12s ease, box-shadow 0.12s ease;
    }
    .swatch-btn:hover { transform: scale(1.12); }
    .swatch-btn.active {
      box-shadow: 0 0 0 2px var(--qar-card), 0 0 0 3.5px var(--qar-accent);
    }
    .color-pill {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 8px 3px 5px;
      border-radius: 999px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-field);
      color: var(--qar-fg-2);
      font-family: var(--qar-mono);
      font-size: 11px;
      cursor: pointer;
    }
    .color-pill.active {
      border-color: var(--qar-accent);
      color: var(--qar-fg);
    }
    .color-pill-chip {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.25);
      flex-shrink: 0;
    }
    .color-pill input[type="color"] {
      position: absolute;
      inset: 0;
      opacity: 0;
      width: 100%;
      height: 100%;
      cursor: pointer;
    }
    .slider-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
      gap: 10px 14px;
    }
    .slider-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .slider-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
      font-size: 12px;
    }
    .slider-name {
      color: var(--qar-fg-2);
      font-weight: 500;
    }
    .slider-val {
      font-family: var(--qar-mono);
      font-size: 11px;
      color: var(--qar-fg);
      font-variant-numeric: tabular-nums;
    }
    .range-input {
      width: 100%;
      height: 5px;
      margin: 2px 0;
      accent-color: var(--qar-accent);
      cursor: pointer;
    }
    .text-input-row {
      display: flex;
      gap: 6px;
      align-items: center;
      width: 100%;
      margin-top: 6px;
      flex-wrap: wrap;
    }
    .text-input {
      flex: 1;
      min-width: 120px;
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--qar-border-strong);
      background: var(--qar-field);
      color: var(--qar-fg);
      font: inherit;
      font-size: 12.5px;
      outline: none;
    }
    .text-input:focus { border-color: var(--qar-accent); }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-icon">${LOGO_SVG}</span>
        <span>Auto-Resume</span>
      </div>
      <div class="topbar-right">
        <span class="status-pill accent" id="wakelock-pill" hidden>
          <span data-i18n="wakeLockPill">Awake</span>
        </span>
        <span class="status-pill warn" id="quiet-pill" hidden>
          <span id="quiet-pill-text">Quiet</span>
        </span>
        <span class="status-pill" id="cdp-pill">
          <span class="status-dot" id="cdp-dot"></span>
          <span id="cdp-label">Live</span>
        </span>
        <button type="button" class="icon-btn" id="btn-refresh-top" title="Refresh timers" aria-label="Refresh timers">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
          </svg>
        </button>
      </div>
    </header>

    <div class="tabs" role="tablist">
      <button type="button" class="tab-btn active" data-tab="main" id="tab-main">
        <span data-i18n="tabMain">Monitor</span>
        <span class="tab-count" id="tab-armed-badge" hidden>0</span>
      </button>
      <button type="button" class="tab-btn" data-tab="settings" id="tab-settings">
        <span data-i18n="tabSettings">Settings</span>
      </button>
    </div>

    <!-- MONITOR TAB -->
    <div id="view-main">
      <div class="notice" id="cdp-notice" hidden>
        <div class="notice-title" data-i18n="cdpOffTitle">Inline chat checkbox paused</div>
        <div data-i18n="cdpOffBody">Auto-resume and 5h/weekly timers still work here. To also display the checkbox directly inside chat quota-limit messages, launch Antigravity with:</div>
        <div><code>--remote-debugging-port=0 --remote-debugging-address=127.0.0.1</code></div>
      </div>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            <span data-i18n="currentChat">Current conversation</span>
          </span>
          <span class="model-tag" id="active-model" hidden></span>
        </div>

        <div id="no-conv" class="empty" data-i18n="noConv">Open a conversation to arm auto-resume.</div>
        <div id="conv-card" class="hero-box" hidden>
          <div class="hero-top">
            <label class="hero-check">
              <input type="checkbox" class="custom-check" id="active-checkbox" />
              <span>Auto resume task after quota refresh</span>
            </label>
            <span id="active-countdown" class="countdown-pill" hidden></span>
          </div>
          <div id="active-status" class="hero-sub"></div>
          <div id="active-git-warn" class="hero-warn" hidden>
            <span id="active-git-warn-text"></span>
            <button type="button" class="btn sm warn" id="btn-active-unpause" data-i18n="unpauseBtn">Continue</button>
          </div>
          <div class="hero-actions" id="active-actions" hidden>
            <button type="button" class="btn sm" id="btn-active-loop">1×</button>
            <button type="button" class="btn primary sm" id="btn-resume-now" data-i18n="resumeNow">Resume now</button>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
            <span data-i18n="quotaTimers">Quota timers (5h &amp; Weekly)</span>
          </span>
          <span class="card-meta" id="quota-updated"></span>
        </div>
        <div id="quota-list" class="empty" data-i18n="loadingQuota">Loading quota timers…</div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
            <span data-i18n="armedQueue">Armed conversations</span>
          </span>
          <div class="card-head-actions">
            <span class="badge muted" id="queue-mode-badge" hidden data-i18n="queueSequentialBadge">1 by 1</span>
            <span class="card-meta" id="armed-count">0</span>
          </div>
        </div>
        <div id="armed-list" class="empty" data-i18n="noArmed">No conversations waiting for quota refresh.</div>

        <!-- Persistent Queue Task Editor (outside #armed-list so 1s polling never steals focus) -->
        <div id="task-editor-box" class="task-editor" hidden>
          <div class="task-editor-head">
            <span id="edit-task-title">Edit task</span>
            <button type="button" class="btn sm" id="btn-edit-close">✕</button>
          </div>
          <div class="editor-grid">
            <div class="field-col">
              <label class="field-label" for="edit-task-group" data-i18n="editQuotaGroup">Quota group</label>
              <select id="edit-task-group" class="select-input"></select>
            </div>
            <div class="field-col">
              <span class="field-label" data-i18n="editLoopMode">Loop mode</span>
              <div class="inline-controls" style="justify-content:flex-start;">
                <div class="seg-group" id="edit-loop-picker">
                  <button type="button" class="seg-opt" data-eloop="once">1×</button>
                  <button type="button" class="seg-opt" data-eloop="until_done">∞</button>
                </div>
                <label class="num-input-wrap" id="edit-cycles-wrap">
                  <input type="number" min="1" max="20" class="num-input" id="edit-task-maxCycles" value="3" />
                  <span data-i18n="cyclesUnit">cycles</span>
                </label>
              </div>
            </div>
          </div>
          <div class="field-col">
            <label class="field-label" for="edit-task-prompt" data-i18n="editPrompt">Resume prompt</label>
            <textarea id="edit-task-prompt" class="prompt-area" rows="2"></textarea>
            <div class="preset-row">
              <div class="preset-chips" id="edit-prompt-presets"></div>
              <button type="button" class="chip-btn var-chip" id="btn-edit-insert-lasttask">{lastTask}</button>
            </div>
          </div>
          <div class="preset-row">
            <span class="save-feedback" id="edit-task-feedback" hidden></span>
            <div class="inline-controls">
              <button type="button" class="btn sm" id="btn-edit-cancel" data-i18n="cancel">Cancel</button>
              <button type="button" class="btn sm primary" id="btn-edit-save" data-i18n="wSave">Save</button>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span data-i18n="recentHistory">Recent activity</span>
          </span>
          <button type="button" class="btn sm" id="btn-clear-history" hidden data-i18n="clearHistory">Clear</button>
        </div>
        <div id="history-stats" class="history-stats" hidden></div>
        <div id="history-list" class="empty" data-i18n="noHistory">No auto-resume events yet.</div>
      </section>
    </div>

    <!-- SETTINGS TAB -->
    <div id="view-settings" hidden>
      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            <span data-i18n="secAutomation">Automation &amp; Queue</span>
          </span>
        </div>
        <div class="setting-list">
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setAutoArm">Auto-arm on quota limit</div>
              <div class="setting-desc" data-i18n="setAutoArmDesc">Automatically enable auto-resume whenever a task hits quota</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-autoArmByDefault" />
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="setting-item" id="row-autoArmScope">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setAutoArmScope">Auto-arm window rule</div>
              <div class="setting-desc" data-i18n="setAutoArmScopeDesc">Choose whether auto-arm triggers on both 5h &amp; weekly limits or 5h only</div>
            </div>
            <div class="seg-group" id="auto-arm-scope-picker">
              <button type="button" class="seg-opt" data-armscope="all" data-i18n="scopeAll">5h + Weekly</button>
              <button type="button" class="seg-opt" data-armscope="5h_only" data-i18n="scope5hOnly">5h only</button>
            </div>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setVerify">Verify quota &gt; 0% before resuming</div>
              <div class="setting-desc" data-i18n="setVerifyDesc">Confirms the server bucket actually refreshed before sending</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-verifyQuotaBeforeResume" />
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setQueueMode">Queue execution mode</div>
              <div class="setting-desc" data-i18n="setQueueModeDesc">Run ready tasks simultaneously or strictly one-by-one in priority order</div>
            </div>
            <div class="seg-group" id="queue-mode-picker">
              <button type="button" class="seg-opt" data-qmode="parallel" data-i18n="qParallel">Parallel</button>
              <button type="button" class="seg-opt" data-qmode="sequential" data-i18n="qSequential">1 by 1</button>
            </div>
          </div>
          <div class="setting-item" id="row-seq-options">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setSeqRules">Sequential pacing</div>
              <div class="setting-desc" data-i18n="setSeqRulesDesc">Wait for previous chat to become idle and pause N seconds between launches</div>
            </div>
            <div class="inline-controls">
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--qar-fg-2);cursor:pointer;">
                <input type="checkbox" id="set-queueWaitForIdle" />
                <span data-i18n="waitIdle">Wait idle</span>
              </label>
              <label class="num-input-wrap">
                <input type="number" min="0" max="600" class="num-input" id="set-queueStaggerSec" />
                <span>s</span>
              </label>
            </div>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setDefaultLoop">Default loop mode</div>
              <div class="setting-desc" data-i18n="setDefaultLoopDesc">Resume once (1×) or re-arm in standby until done (∞ up to cycle limit)</div>
            </div>
            <div class="inline-controls">
              <div class="seg-group" id="default-loop-picker">
                <button type="button" class="seg-opt" data-dloop="once">1×</button>
                <button type="button" class="seg-opt" data-dloop="until_done">∞</button>
              </div>
              <label class="num-input-wrap">
                <input type="number" min="1" max="20" class="num-input" id="set-defaultMaxCycles" />
                <span data-i18n="cyclesUnit">cycles</span>
              </label>
            </div>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setQuietHours">Quiet hours</div>
              <div class="setting-desc" data-i18n="setQuietHoursDesc">Hold automatic resumes during blocked local hours</div>
            </div>
            <div class="inline-controls">
              <div class="inline-controls" id="row-quiet-times">
                <input type="time" class="time-input" id="set-quietHoursStart" />
                <span>–</span>
                <input type="time" class="time-input" id="set-quietHoursEnd" />
              </div>
              <label class="switch">
                <input type="checkbox" id="set-quietHoursEnabled" />
                <span class="switch-track"></span>
              </label>
            </div>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setGitGuard">Git / Branch Guard</div>
              <div class="setting-desc" data-i18n="setGitGuardDesc">Pause with a warning if git branch changed or new commits appeared while waiting</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-gitGuardEnabled" />
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setKeepAwake">Keep OS awake for 5h tasks</div>
              <div class="setting-desc" data-i18n="setKeepAwakeDesc">Hold an OS wake lock while an active 5-hour quota task is waiting</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-keepAwakeOn5h" />
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setLowWarn">Low-quota early warning</div>
              <div class="setting-desc" data-i18n="setLowWarnDesc">Alert before hitting 0% when remaining quota drops below threshold</div>
            </div>
            <div class="inline-controls">
              <label class="num-input-wrap" id="row-low-warn-pct">
                <input type="number" min="5" max="50" class="num-input" id="set-lowQuotaWarningPct" />
                <span>%</span>
              </label>
              <label class="switch">
                <input type="checkbox" id="set-lowQuotaWarningEnabled" />
                <span class="switch-track"></span>
              </label>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            <span data-i18n="secNotifications">Notifications &amp; Webhooks</span>
          </span>
          <div class="card-head-actions">
            <span class="save-feedback" id="test-notify-status" hidden></span>
            <button type="button" class="btn sm" id="btn-test-notify" data-i18n="testNotify">Test notification</button>
          </div>
        </div>
        <div class="setting-list">
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setNotify">Desktop notifications</div>
              <div class="setting-desc" data-i18n="setNotifyDesc">Native OS toast when tasks resume, pause, fail, or quota runs low</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-notifyOnResume" />
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setWebhook">External webhook channel</div>
              <div class="setting-desc" data-i18n="setWebhookDesc">Send alerts to Telegram, Discord, Slack, ntfy, or a custom webhook</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="set-webhookEnabled" />
              <span class="switch-track"></span>
            </label>
          </div>
        </div>
        <div class="webhook-box" id="webhook-config-box">
          <div class="editor-grid">
            <div class="field-col">
              <label class="field-label" for="set-webhookType" data-i18n="webhookProvider">Provider</label>
              <select id="set-webhookType" class="select-input">
                <option value="auto">Auto-detect</option>
                <option value="telegram">Telegram Bot API</option>
                <option value="discord">Discord Webhook</option>
                <option value="slack">Slack Incoming Webhook</option>
                <option value="ntfy">ntfy</option>
                <option value="generic">Generic JSON</option>
              </select>
            </div>
            <div class="field-col" id="row-telegram-chatid" hidden>
              <label class="field-label" for="set-webhookTelegramChatId" data-i18n="telegramChatId">Telegram chat_id</label>
              <input type="text" class="text-input" id="set-webhookTelegramChatId" placeholder="123456789" />
            </div>
          </div>
          <div class="field-col">
            <label class="field-label" for="set-webhookUrl" data-i18n="webhookUrl">Webhook URL</label>
            <div class="text-input-row" style="margin-top:0;">
              <input type="url" class="text-input" id="set-webhookUrl" placeholder="https://ntfy.sh/my-topic" />
              <button type="button" class="btn sm primary" id="btn-save-webhook" data-i18n="wSave">Save</button>
            </div>
          </div>
          <span class="save-feedback" id="webhook-saved" hidden data-i18n="saved">✓ Saved</span>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/></svg>
            <span data-i18n="secChatUi">Custom Chat Window</span>
          </span>
          <div class="card-head-actions">
            <button type="button" class="btn sm" id="btn-theme-json" data-i18n="wJsonBtn">JSON</button>
            <button type="button" class="btn sm" id="btn-reset-widget" data-i18n="wReset">↺ Reset</button>
            <label class="switch" title="Show inline chat window">
              <input type="checkbox" id="set-showInlineCheckbox" />
              <span class="switch-track"></span>
            </label>
          </div>
        </div>

        <div class="studio-body" id="widget-studio">
          <!-- Theme JSON Export / Import Box -->
          <div class="theme-json-box" id="theme-json-box" hidden>
            <div class="field-label" data-i18n="wJsonTitle">Export / Import widget theme JSON</div>
            <textarea id="theme-json-input" class="prompt-area mono" rows="3"></textarea>
            <div class="preset-row" style="margin-top:0;">
              <span class="save-feedback" id="theme-json-status" hidden></span>
              <div class="inline-controls">
                <button type="button" class="btn sm" id="btn-theme-copy" data-i18n="wJsonCopy">Copy</button>
                <button type="button" class="btn sm primary" id="btn-theme-import" data-i18n="wJsonImport">Import</button>
                <button type="button" class="btn sm" id="btn-theme-close">✕</button>
              </div>
            </div>
          </div>

          <!-- Interactive Live Preview -->
          <div class="preview-shell">
            <div class="preview-toolbar">
              <div class="preview-toolbar-left">
                <span data-i18n="wPreview">Live preview</span>
                <span class="badge muted" id="w-preset-badge">Default</span>
              </div>
              <div class="preview-toolbar-right">
                <button type="button" class="btn sm" id="btn-preview-armed"></button>
                <div class="seg-group" id="preview-backdrop-picker">
                  <button type="button" class="seg-opt active" data-backdrop="theme" data-i18n="wBgTheme">Theme</button>
                  <button type="button" class="seg-opt" data-backdrop="oled">OLED</button>
                  <button type="button" class="seg-opt" data-backdrop="light" data-i18n="wBgLight">Light</button>
                </div>
              </div>
            </div>
            <div class="preview-canvas" id="preview-canvas" data-backdrop="theme">
              <div class="preview-composer" id="preview-composer-top" hidden>Ask anything, @ to mention, / for actions</div>
              <div class="pw-host" id="pw-host">
                <div class="pw-card" id="pw-card" data-armed="true" data-layout="standard">
                  <div class="pw-top">
                    <label class="pw-check-label">
                      <input type="checkbox" class="pw-checkbox" id="pw-checkbox" checked />
                      <span id="pw-label">Auto resume task after quota refresh</span>
                    </label>
                    <div class="pw-meta" id="pw-meta">
                      <span id="pw-status"></span>
                      <span class="pw-chip" id="pw-chip-5h"></span>
                      <span class="pw-chip" id="pw-chip-weekly"></span>
                    </div>
                    <div class="pw-right">
                      <span class="pw-countdown" id="pw-countdown">
                        <span class="pw-dot" id="pw-dot"></span>
                        <span id="pw-countdown-text"></span>
                      </span>
                      <span class="pw-btn" id="pw-options">Options ▾</span>
                    </div>
                  </div>
                </div>
              </div>
              <div class="preview-composer" id="preview-composer-bottom">Ask anything, @ to mention, / for actions</div>
            </div>
          </div>

          <!-- Studio Sub-tabs -->
          <div class="subtabs" id="widget-subtabs" role="tablist">
            <button type="button" class="subtab-btn active" data-wtab="style" data-i18n="wTabStyle">Style</button>
            <button type="button" class="subtab-btn" data-wtab="size" data-i18n="wTabSize">Size</button>
            <button type="button" class="subtab-btn" data-wtab="elements" data-i18n="wTabElements">Elements</button>
            <button type="button" class="subtab-btn" data-wtab="display" data-i18n="wTabDisplay">Display</button>
          </div>

          <!-- STYLE SUB-TAB -->
          <div class="control-block" id="wpane-style">
            <div class="preset-grid" id="w-preset-grid">
              <button type="button" class="preset-card" data-wpreset="default">
                <span class="preset-thumb t-default"><span class="preset-thumb-dot" style="background:#38bdf8"></span><span class="preset-thumb-line"></span></span>
                <span>Default</span>
              </button>
              <button type="button" class="preset-card" data-wpreset="oled">
                <span class="preset-thumb t-oled"><span class="preset-thumb-dot" style="background:#38bdf8"></span><span class="preset-thumb-line"></span></span>
                <span>OLED</span>
              </button>
              <button type="button" class="preset-card" data-wpreset="minimal">
                <span class="preset-thumb t-minimal"><span class="preset-thumb-dot" style="background:#a1a1aa"></span><span class="preset-thumb-line"></span></span>
                <span>Minimal</span>
              </button>
              <button type="button" class="preset-card" data-wpreset="glass">
                <span class="preset-thumb t-glass"><span class="preset-thumb-dot" style="background:#22d3ee"></span><span class="preset-thumb-line"></span></span>
                <span>Glass</span>
              </button>
            </div>

            <div class="control-row">
              <span class="control-label" data-i18n="wAccent">Accent color</span>
              <div class="swatch-strip" id="w-accent-swatches">
                <button type="button" class="swatch-btn" data-waccent="#38bdf8" style="background:#38bdf8" title="Sky"></button>
                <button type="button" class="swatch-btn" data-waccent="#3b82f6" style="background:#3b82f6" title="Blue"></button>
                <button type="button" class="swatch-btn" data-waccent="#10b981" style="background:#10b981" title="Emerald"></button>
                <button type="button" class="swatch-btn" data-waccent="#a855f7" style="background:#a855f7" title="Violet"></button>
                <button type="button" class="swatch-btn" data-waccent="#f59e0b" style="background:#f59e0b" title="Amber"></button>
                <button type="button" class="swatch-btn" data-waccent="#f43f5e" style="background:#f43f5e" title="Rose"></button>
                <button type="button" class="swatch-btn" data-waccent="#a1a1aa" style="background:#a1a1aa" title="Neutral"></button>
                <label class="color-pill" id="w-accent-pill">
                  <span class="color-pill-chip" id="w-accent-chip"></span>
                  <span id="w-accent-hex">#38bdf8</span>
                  <input type="color" id="w-accentColor" value="#38bdf8" />
                </label>
              </div>
            </div>

            <div class="control-row">
              <span class="control-label" data-i18n="wBgColor">Background</span>
              <div class="swatch-strip" id="w-bg-swatches">
                <button type="button" class="btn sm" data-wbg="" id="w-bg-auto" data-i18n="wAuto">Auto</button>
                <button type="button" class="swatch-btn" data-wbg="#050507" style="background:#050507" title="OLED Black"></button>
                <button type="button" class="swatch-btn" data-wbg="#0f172a" style="background:#0f172a" title="Deep Slate"></button>
                <button type="button" class="swatch-btn" data-wbg="#18181b" style="background:#18181b" title="Zinc"></button>
                <label class="color-pill" id="w-bg-pill">
                  <span class="color-pill-chip" id="w-bg-chip"></span>
                  <span id="w-bg-hex">Auto</span>
                  <input type="color" id="w-bgColor" value="#18181b" />
                </label>
              </div>
            </div>

            <div class="slider-grid">
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wBgOpacity">Background opacity</span><span class="slider-val" id="wval-bgOpacity">92%</span></span>
                <input type="range" class="range-input" min="0" max="100" step="2" data-wrange="bgOpacity" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wArmedTint">Armed accent tint</span><span class="slider-val" id="wval-armedTint">8%</span></span>
                <input type="range" class="range-input" min="0" max="40" step="1" data-wrange="armedTint" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wBorderOpacity">Border opacity</span><span class="slider-val" id="wval-borderOpacity">85%</span></span>
                <input type="range" class="range-input" min="0" max="100" step="5" data-wrange="borderOpacity" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wBorderWidth">Border width</span><span class="slider-val" id="wval-borderWidth">1px</span></span>
                <input type="range" class="range-input" min="0" max="3" step="1" data-wrange="borderWidth" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wBlur">Backdrop blur (Glass)</span><span class="slider-val" id="wval-blurPx">0px</span></span>
                <input type="range" class="range-input" min="0" max="24" step="1" data-wrange="blurPx" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wRadius">Corner radius</span><span class="slider-val" id="wval-borderRadius">10px</span></span>
                <input type="range" class="range-input" min="0" max="24" step="1" data-wrange="borderRadius" />
              </label>
            </div>
          </div>

          <!-- SIZE & DENSITY SUB-TAB -->
          <div class="control-block" id="wpane-size" hidden>
            <div class="setting-list">
              <div class="setting-item">
                <div class="setting-info">
                  <div class="setting-name" data-i18n="wLayout">Layout mode</div>
                  <div class="setting-desc" data-i18n="wLayoutDesc">Two rows with meta line or a compact single-row bar</div>
                </div>
                <div class="seg-group" id="w-layout-picker">
                  <button type="button" class="seg-opt" data-wlayout="standard" data-i18n="wTwoRows">2 rows</button>
                  <button type="button" class="seg-opt" data-wlayout="inline" data-i18n="wOneRow">1 row</button>
                </div>
              </div>
              <div class="setting-item">
                <div class="setting-info">
                  <div class="setting-name" data-i18n="wDensity">Density preset</div>
                  <div class="setting-desc" data-i18n="wDensityDesc">Quick spacing &amp; typography preset</div>
                </div>
                <div class="seg-group" id="w-density-picker">
                  <button type="button" class="seg-opt" data-wdensity="compact" data-i18n="wCompact">Compact</button>
                  <button type="button" class="seg-opt" data-wdensity="normal" data-i18n="wNormal">Normal</button>
                  <button type="button" class="seg-opt" data-wdensity="cozy" data-i18n="wCozy">Cozy</button>
                </div>
              </div>
            </div>

            <div class="slider-grid">
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wFontSize">Font size</span><span class="slider-val" id="wval-fontSize">12.5px</span></span>
                <input type="range" class="range-input" min="10" max="16" step="0.5" data-wrange="fontSize" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wMaxWidth">Max width</span><span class="slider-val" id="wval-maxWidthPct">100%</span></span>
                <input type="range" class="range-input" min="40" max="100" step="2" data-wrange="maxWidthPct" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wPadY">Vertical padding</span><span class="slider-val" id="wval-paddingY">10px</span></span>
                <input type="range" class="range-input" min="4" max="20" step="1" data-wrange="paddingY" />
              </label>
              <label class="slider-field">
                <span class="slider-head"><span class="slider-name" data-i18n="wPadX">Horizontal padding</span><span class="slider-val" id="wval-paddingX">12px</span></span>
                <input type="range" class="range-input" min="6" max="24" step="1" data-wrange="paddingX" />
              </label>
            </div>

            <div class="setting-item" id="row-w-align" style="border-top:1px solid var(--qar-border);padding-top:10px;">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wAlign">Horizontal alignment</div>
                <div class="setting-desc" data-i18n="wAlignDesc">Applies when max width is below 100%</div>
              </div>
              <div class="seg-group" id="w-align-picker">
                <button type="button" class="seg-opt" data-walign="left" data-i18n="wLeft">Left</button>
                <button type="button" class="seg-opt" data-walign="center" data-i18n="wCenter">Center</button>
                <button type="button" class="seg-opt" data-walign="right" data-i18n="wRight">Right</button>
              </div>
            </div>
          </div>

          <!-- ELEMENTS SUB-TAB -->
          <div class="setting-list" id="wpane-elements" hidden>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElCountdown">Countdown badge</div>
                <div class="setting-desc" data-i18n="wElCountdownDesc">Highlighted live countdown pill while armed</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showCountdown" />
                <span class="switch-track"></span>
              </label>
            </div>
            <div class="setting-item" id="row-w-pulse">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElPulse">Pulsing dot indicator</div>
                <div class="setting-desc" data-i18n="wElPulseDesc">Animated dot inside the countdown pill</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showPulseDot" />
                <span class="switch-track"></span>
              </label>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElStatus">Status text line</div>
                <div class="setting-desc" data-i18n="wElStatusDesc">Shows reset window, model group, and local reset time</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showStatusLine" />
                <span class="switch-track"></span>
              </label>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElChip5h">5-hour quota chip</div>
                <div class="setting-desc" data-i18n="wElChip5hDesc">Remaining % and countdown for the 5h window</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showChip5h" />
                <span class="switch-track"></span>
              </label>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElChipWeekly">Weekly quota chip</div>
                <div class="setting-desc" data-i18n="wElChipWeeklyDesc">Remaining % and countdown for the weekly window</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showChipWeekly" />
                <span class="switch-track"></span>
              </label>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wElOptions">Options button</div>
                <div class="setting-desc" data-i18n="wElOptionsDesc">Shows the expandable prompt &amp; quick-style menu</div>
              </div>
              <label class="switch">
                <input type="checkbox" data-wtoggle="showOptionsButton" />
                <span class="switch-track"></span>
              </label>
            </div>
          </div>

          <!-- DISPLAY & PLACEMENT SUB-TAB -->
          <div class="setting-list" id="wpane-display" hidden>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wVisibility">Visibility mode</div>
                <div class="setting-desc" data-i18n="wVisibilityDesc">Show only on quota limit / armed, or keep visible in every chat</div>
              </div>
              <div class="seg-group" id="w-visibility-picker">
                <button type="button" class="seg-opt" data-wvis="contextual" data-i18n="wVisContextual">On limit</button>
                <button type="button" class="seg-opt" data-wvis="always" data-i18n="wVisAlways">Always</button>
              </div>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wPlacement">Position in chat</div>
                <div class="setting-desc" data-i18n="wPlacementDesc">Auto embeds inside quota banners; Above/Below docks to input box</div>
              </div>
              <div class="seg-group" id="w-placement-picker">
                <button type="button" class="seg-opt" data-wplace="auto" data-i18n="wAuto">Auto</button>
                <button type="button" class="seg-opt" data-wplace="composer" data-i18n="wPosAbove">Above</button>
                <button type="button" class="seg-opt" data-wplace="composer-below" data-i18n="wPosBelow">Below</button>
              </div>
            </div>
            <div class="setting-item">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wLang">Widget text language</div>
                <div class="setting-desc" data-i18n="wLangDesc">Language for labels and timers inside the chat widget</div>
              </div>
              <div class="seg-group" id="w-lang-picker">
                <button type="button" class="seg-opt" data-wlang="follow" data-i18n="wAuto">Auto</button>
                <button type="button" class="seg-opt" data-wlang="en">EN</button>
                <button type="button" class="seg-opt" data-wlang="ru">RU</button>
              </div>
            </div>
            <div class="setting-item" style="flex-direction:column;align-items:stretch;gap:4px;">
              <div class="setting-info">
                <div class="setting-name" data-i18n="wCustomLabel">Custom checkbox label</div>
                <div class="setting-desc" data-i18n="wCustomLabelDesc">Leave empty to use the default text</div>
              </div>
              <div class="text-input-row">
                <input type="text" class="text-input" id="w-customLabel" maxlength="80" placeholder="Auto resume task after quota refresh" />
                <button type="button" class="btn sm primary" id="btn-save-wlabel" data-i18n="wSave">Save</button>
                <button type="button" class="btn sm" id="btn-clear-wlabel" data-i18n="wClear">Clear</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            <span data-i18n="secTiming">Timing &amp; Interface</span>
          </span>
        </div>
        <div class="setting-list">
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setBuffer">Post-reset safety buffer</div>
              <div class="setting-desc" data-i18n="setBufferDesc">Extra pause after nominal reset before resuming (0–300s)</div>
            </div>
            <div class="buffer-controls">
              <div class="seg-group" id="buffer-presets">
                <button type="button" class="seg-opt" data-buffer="0">0s</button>
                <button type="button" class="seg-opt" data-buffer="15">15s</button>
                <button type="button" class="seg-opt" data-buffer="30">30s</button>
                <button type="button" class="seg-opt" data-buffer="60">60s</button>
              </div>
              <label class="num-input-wrap">
                <input type="number" min="0" max="300" class="num-input" id="set-resetBufferSec" />
                <span>s</span>
              </label>
            </div>
          </div>
          <div class="setting-item">
            <div class="setting-info">
              <div class="setting-name" data-i18n="setLang">Panel language</div>
              <div class="setting-desc" data-i18n="setLangDesc">Language for this sidebar panel</div>
            </div>
            <div class="seg-group" id="lang-picker">
              <button type="button" class="seg-opt" data-lang="auto">Auto</button>
              <button type="button" class="seg-opt" data-lang="en">EN</button>
              <button type="button" class="seg-opt" data-lang="ru">RU</button>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="card-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            <span data-i18n="setPrompt">Default resume prompt</span>
          </span>
          <span class="save-feedback" id="prompt-saved" hidden data-i18n="saved">✓ Saved</span>
        </div>
        <textarea id="set-resumePrompt" class="prompt-area" rows="2"></textarea>
        <div class="preset-row">
          <div class="preset-chips" id="default-prompt-presets"></div>
          <div class="inline-controls">
            <button type="button" class="chip-btn var-chip" id="btn-insert-lasttask">{lastTask}</button>
            <button type="button" class="btn primary" id="btn-save-prompt" data-i18n="savePrompt">Save prompt</button>
          </div>
        </div>
        <div class="var-hint" data-i18n="promptVarsHint">Variables: {lastTask} (from last prompt), {model}, {group}, {cycle}</div>
      </section>
    </div>
  </div>

  <script>
    const WIDGET_META = ${WIDGET_META_JSON};
    const WIDGET_PRESET_KEYS = Object.keys(WIDGET_META.presets.default || {});
    ${WIDGET_SHARED_JS}

    const DICT = {
      en: {
        tabMain: 'Monitor', tabSettings: 'Settings',
        currentChat: 'Current conversation', noConv: 'Open a conversation to arm auto-resume.',
        resumeNow: 'Resume now', unpauseBtn: 'Continue',
        quotaTimers: 'Quota timers (5h & Weekly)', loadingQuota: 'Loading quota timers…',
        armedQueue: 'Armed conversations', noArmed: 'No conversations waiting for quota refresh.',
        queueSequentialBadge: '1 by 1',
        recentHistory: 'Recent activity', noHistory: 'No auto-resume events yet.', clearHistory: 'Clear',
        cdpOffTitle: 'Inline chat checkbox paused',
        cdpOffBody: 'Auto-resume and 5h/weekly timers still work here. To also display the checkbox directly inside chat quota-limit messages, launch Antigravity with:',
        wakeLockPill: 'Awake', quietPill: 'Quiet until',
        secAutomation: 'Automation & Queue', secNotifications: 'Notifications & Webhooks',
        secChatUi: 'Custom Chat Window', secTiming: 'Timing & Interface',
        setAutoArm: 'Auto-arm on quota limit', setAutoArmDesc: 'Automatically enable auto-resume whenever a task hits quota',
        setAutoArmScope: 'Auto-arm window rule', setAutoArmScopeDesc: 'Choose whether auto-arm triggers on both 5h & weekly limits or 5h only',
        scopeAll: '5h + Weekly', scope5hOnly: '5h only',
        setVerify: 'Verify quota > 0% before resuming', setVerifyDesc: 'Confirms the server bucket actually refreshed before sending',
        setQueueMode: 'Queue execution mode', setQueueModeDesc: 'Run ready tasks simultaneously or strictly one-by-one in priority order',
        qParallel: 'Parallel', qSequential: '1 by 1',
        setSeqRules: 'Sequential pacing', setSeqRulesDesc: 'Wait for previous chat to become idle and pause N seconds between launches',
        waitIdle: 'Wait idle',
        setDefaultLoop: 'Default loop mode', setDefaultLoopDesc: 'Resume once (1×) or re-arm in standby until done (∞ up to cycle limit)',
        cyclesUnit: 'cycles',
        setQuietHours: 'Quiet hours', setQuietHoursDesc: 'Hold automatic resumes during blocked local hours',
        setGitGuard: 'Git / Branch Guard', setGitGuardDesc: 'Pause with a warning if git branch changed or new commits appeared while waiting',
        setKeepAwake: 'Keep OS awake for 5h tasks', setKeepAwakeDesc: 'Hold an OS wake lock while an active 5-hour quota task is waiting',
        setLowWarn: 'Low-quota early warning', setLowWarnDesc: 'Alert before hitting 0% when remaining quota drops below threshold',
        setNotify: 'Desktop notifications', setNotifyDesc: 'Native OS toast when tasks resume, pause, fail, or quota runs low',
        setWebhook: 'External webhook channel', setWebhookDesc: 'Send alerts to Telegram, Discord, Slack, ntfy, or a custom webhook',
        webhookProvider: 'Provider', telegramChatId: 'Telegram chat_id', webhookUrl: 'Webhook URL',
        testNotify: 'Test notification', testOk: '✓ Sent', testFail: 'Failed',
        setBuffer: 'Post-reset safety buffer', setBufferDesc: 'Extra pause after nominal reset before resuming (0–300s)',
        setLang: 'Panel language', setLangDesc: 'Language for this sidebar panel',
        setPrompt: 'Default resume prompt', savePrompt: 'Save prompt', saved: '✓ Saved',
        promptVarsHint: 'Variables: {lastTask} (from last prompt), {model}, {group}, {cycle}',
        editQuotaGroup: 'Quota group', editLoopMode: 'Loop mode', editPrompt: 'Resume prompt',
        editBtn: 'Edit',
        fiveHours: '5 Hours', weekly: 'Weekly', win5hShort: '5h', winRate: 'Rate limit', open: 'Open', cancel: 'Cancel',
        webhookInvalidUrl: 'Invalid URL (http/https required)',
        noteQuietHours: 'Quiet hours active — resumes after',
        noteQueueBusy: 'Queued — waiting for previous chat',
        noteQueueStagger: 'Queued — stagger delay',
        noteWeeklyBlocked: 'Weekly quota exhausted; waiting for weekly reset',
        noteGitBranch: 'Paused: git branch changed',
        noteGitCommits: 'Paused: new git commits',
        cdpConnected: 'Chat UI linked', cdpSidebarOnly: 'Sidebar mode',
        noQuotaData: 'No subscription quota groups reported (or Pay-As-You-Go account).',
        waitingFor: 'Waiting for reset', resetIn: 'Resets in', readyToArm: 'Ready to arm',
        standbyBadge: 'Standby', standbyStatus: 'Armed — will resume only if quota runs out',
        pausedBadge: 'Paused',
        quotaExhausted: 'Exhausted', quotaOk: 'Available', quotaLow: 'Low',
        burnEtaPrefix: 'At current pace: ~', burnEtaSuffix: 'left', burnSafePrefix: 'Pace:',
        statsResumed: 'Resumed', statsSaved: 'Automated wait',
        stResumed: 'Resumed', stCanceled: 'Canceled', stFailed: 'Failed',
        rQuotaRefreshed: 'Quota refreshed',
        rQuotaRefreshedEarly: 'Quota refreshed early',
        rTimerElapsed: 'Reset timer elapsed',
        rTimerOverride: 'Timer elapsed (unverified)',
        rManual: 'Resumed manually',
        rUserContinued: 'You continued the chat',
        rGenResumed: 'Generation already resumed',
        rAlreadyRunning: 'Chat already running',
        rWeeklySkipped: 'Skipped weekly limit (5h-only)',
        rUserUnchecked: 'Canceled by user',
        wJsonBtn: 'JSON', wJsonTitle: 'Export / Import widget theme JSON',
        wJsonCopy: 'Copy', wJsonImport: 'Import', wJsonCopied: '✓ Copied',
        wJsonImported: '✓ Imported', wJsonInvalid: 'Invalid JSON',
        wReset: '↺ Reset', wPreview: 'Live preview', wBgTheme: 'Theme', wBgLight: 'Light',
        wStateArmed: 'Armed', wStateIdle: 'Idle', wCustom: 'Custom',
        wTabStyle: 'Style', wTabSize: 'Size', wTabElements: 'Elements', wTabDisplay: 'Display',
        wAccent: 'Accent color', wBgColor: 'Background', wAuto: 'Auto',
        wBgOpacity: 'Background opacity', wArmedTint: 'Armed accent tint',
        wBorderOpacity: 'Border opacity', wBorderWidth: 'Border width',
        wBlur: 'Backdrop blur (Glass)', wRadius: 'Corner radius',
        wLayout: 'Layout mode', wLayoutDesc: 'Two rows with meta line or a compact single-row bar',
        wTwoRows: '2 rows', wOneRow: '1 row',
        wDensity: 'Density preset', wDensityDesc: 'Quick spacing & typography preset',
        wCompact: 'Compact', wNormal: 'Normal', wCozy: 'Cozy',
        wFontSize: 'Font size', wMaxWidth: 'Max width', wPadY: 'Vertical padding', wPadX: 'Horizontal padding',
        wAlign: 'Horizontal alignment', wAlignDesc: 'Applies when max width is below 100%',
        wLeft: 'Left', wCenter: 'Center', wRight: 'Right',
        wElCountdown: 'Countdown badge', wElCountdownDesc: 'Highlighted live countdown pill while armed',
        wElPulse: 'Pulsing dot indicator', wElPulseDesc: 'Animated dot inside the countdown pill',
        wElStatus: 'Status text line', wElStatusDesc: 'Shows reset window, model group, and local reset time',
        wElChip5h: '5-hour quota chip', wElChip5hDesc: 'Remaining % and countdown for the 5h window',
        wElChipWeekly: 'Weekly quota chip', wElChipWeeklyDesc: 'Remaining % and countdown for the weekly window',
        wElOptions: 'Options button', wElOptionsDesc: 'Shows the expandable prompt & quick-style menu',
        wVisibility: 'Visibility mode', wVisibilityDesc: 'Show only on quota limit / armed, or keep visible in every chat',
        wVisContextual: 'On limit', wVisAlways: 'Always',
        wPlacement: 'Position in chat', wPlacementDesc: 'Auto embeds inside quota banners; Above/Below docks to input box',
        wPosAbove: 'Above', wPosBelow: 'Below',
        wLang: 'Widget text language', wLangDesc: 'Language for labels and timers inside the chat widget',
        wCustomLabel: 'Custom checkbox label', wCustomLabelDesc: 'Leave empty to use the default text',
        wSave: 'Save', wClear: 'Clear',
      },
      ru: {
        tabMain: 'Монитор', tabSettings: 'Настройки',
        currentChat: 'Текущий диалог', noConv: 'Откройте диалог, чтобы включить авто-возобновление.',
        resumeNow: 'Возобновить сейчас', unpauseBtn: 'Продолжить',
        quotaTimers: 'Таймеры квоты (5ч и неделя)', loadingQuota: 'Загрузка таймеров квоты…',
        armedQueue: 'Ожидающие диалоги', noArmed: 'Нет диалогов в очереди на возобновление.',
        queueSequentialBadge: 'По одному',
        recentHistory: 'Последние события', noHistory: 'Событий авто-возобновления пока нет.', clearHistory: 'Очистить',
        cdpOffTitle: 'Чекбокс внутри чата не подключён',
        cdpOffBody: 'Авто-возобновление и таймеры 5ч/недельной квоты уже работают здесь. Чтобы чекбокс также появлялся прямо в сообщении о лимите в чате, запустите Antigravity с флагами:',
        wakeLockPill: 'Не спать', quietPill: 'Тишина до',
        secAutomation: 'Автоматизация и очередь', secNotifications: 'Уведомления и вебхуки',
        secChatUi: 'Кастомное окно в чате', secTiming: 'Тайминги и интерфейс',
        setAutoArm: 'Автоматически включать при лимите', setAutoArmDesc: 'Сразу ставить задачу в очередь при достижении лимита квоты',
        setAutoArmScope: 'Правило окон квоты', setAutoArmScopeDesc: 'Авто-ставить при любом лимите или только при 5-часовом (без недельного)',
        scopeAll: '5ч + Неделя', scope5hOnly: 'Только 5ч',
        setVerify: 'Проверять квоту > 0% перед запуском', setVerifyDesc: 'Убеждается, что сервер обновил квоту, прежде чем отправлять запрос',
        setQueueMode: 'Режим запуска очереди', setQueueModeDesc: 'Запускать готовые задачи сразу или строго по одной по приоритету',
        qParallel: 'Параллельно', qSequential: 'По одному',
        setSeqRules: 'Шаг между задачами', setSeqRulesDesc: 'Ждать завершения прошлого чата (idle) и паузу N сек между запусками',
        waitIdle: 'Ждать idle',
        setDefaultLoop: 'Режим циклов по умолчанию', setDefaultLoopDesc: 'Запустить 1 раз (1×) или повторять до завершения (∞ с лимитом циклов)',
        cyclesUnit: 'цикл.',
        setQuietHours: 'Окно тишины', setQuietHoursDesc: 'Не запускать возобновление в запрещённые локальные часы',
        setGitGuard: 'Git / Branch Guard', setGitGuardDesc: 'Ставить на паузу с предупреждением, если сменилась ветка или появились коммиты',
        setKeepAwake: 'Защита от сна (5ч задачи)', setKeepAwakeDesc: 'Не давать ОС засыпать, пока в очереди есть активная 5-часовая задача',
        setLowWarn: 'Раннее предупреждение квоты', setLowWarnDesc: 'Уведомлять заранее, когда остаток квоты падает ниже порога',
        setNotify: 'Системные уведомления', setNotifyDesc: 'Нативный Windows Toast / уведомление ОС о возобновлении, паузе и ошибках',
        setWebhook: 'Внешний webhook-канал', setWebhookDesc: 'Отправлять уведомления в Telegram, Discord, Slack, ntfy или свой webhook',
        webhookProvider: 'Провайдер', telegramChatId: 'Telegram chat_id', webhookUrl: 'URL вебхука',
        testNotify: 'Тест уведомления', testOk: '✓ Отправлено', testFail: 'Ошибка',
        setBuffer: 'Запас после сброса', setBufferDesc: 'Пауза после времени сброса перед отправкой (0–300 сек)',
        setLang: 'Язык панели', setLangDesc: 'Язык интерфейса этой боковой панели',
        setPrompt: 'Текст сообщения для продолжения', savePrompt: 'Сохранить', saved: '✓ Сохранено',
        promptVarsHint: 'Переменные: {lastTask} (из последнего запроса), {model}, {group}, {cycle}',
        editQuotaGroup: 'Группа квоты', editLoopMode: 'Цикл', editPrompt: 'Промпт продолжения',
        editBtn: 'Правка',
        fiveHours: '5 часов', weekly: 'Неделя', win5hShort: '5ч', winRate: 'Лимит', open: 'Открыть', cancel: 'Отменить',
        webhookInvalidUrl: 'Неверный URL (нужен http/https)',
        noteQuietHours: 'Окно тишины — запуск после',
        noteQueueBusy: 'В очереди — ждёт прошлый чат',
        noteQueueStagger: 'В очереди — пауза между запусками',
        noteWeeklyBlocked: 'Недельная квота исчерпана; ожидание сброса',
        noteGitBranch: 'Пауза: сменилась git-ветка',
        noteGitCommits: 'Пауза: появились новые коммиты',
        cdpConnected: 'Чат подключён', cdpSidebarOnly: 'Режим панели',
        noQuotaData: 'Данные подписочных квот не получены (или активен Pay-As-You-Go).',
        waitingFor: 'Ожидание сброса', resetIn: 'Сброс через', readyToArm: 'Готово к постановке',
        standbyBadge: 'Ожидание', standbyStatus: 'Включено — сработает только при исчерпании квоты',
        pausedBadge: 'Пауза',
        quotaExhausted: 'Исчерпана', quotaOk: 'Доступна', quotaLow: 'Мало',
        burnEtaPrefix: 'При текущем темпе закончится через ~', burnEtaSuffix: '', burnSafePrefix: 'Темп:',
        statsResumed: 'Возобновлено задач', statsSaved: 'Сэкономлено ожиданий',
        stResumed: 'Возобновлено', stCanceled: 'Отменено', stFailed: 'Ошибка',
        rQuotaRefreshed: 'Квота обновилась',
        rQuotaRefreshedEarly: 'Квота обновилась раньше',
        rTimerElapsed: 'Таймер сброса истёк',
        rTimerOverride: 'Таймер истёк (без проверки)',
        rManual: 'Запущено вручную',
        rUserContinued: 'Вы продолжили чат вручную',
        rGenResumed: 'Генерация уже продолжилась',
        rAlreadyRunning: 'Диалог уже выполняется',
        rWeeklySkipped: 'Недельный лимит пропущен (только 5ч)',
        rUserUnchecked: 'Отменено пользователем',
        wJsonBtn: 'JSON', wJsonTitle: 'Экспорт / импорт темы виджета (JSON)',
        wJsonCopy: 'Копировать', wJsonImport: 'Импорт', wJsonCopied: '✓ Скопировано',
        wJsonImported: '✓ Импортировано', wJsonInvalid: 'Неверный JSON',
        wReset: '↺ Сброс', wPreview: 'Живое превью', wBgTheme: 'Тема', wBgLight: 'Светлая',
        wStateArmed: 'Активно', wStateIdle: 'Ожидание', wCustom: 'Свой',
        wTabStyle: 'Стиль', wTabSize: 'Размеры', wTabElements: 'Элементы', wTabDisplay: 'Показ',
        wAccent: 'Акцентный цвет', wBgColor: 'Цвет фона', wAuto: 'Авто',
        wBgOpacity: 'Прозрачность фона', wArmedTint: 'Подсветка при активации',
        wBorderOpacity: 'Видимость рамки', wBorderWidth: 'Толщина рамки',
        wBlur: 'Размытие фона (Glass)', wRadius: 'Скругление углов',
        wLayout: 'Режим компоновки', wLayoutDesc: 'Две строки со статусом или компактная одна строка',
        wTwoRows: '2 строки', wOneRow: '1 строка',
        wDensity: 'Плотность', wDensityDesc: 'Быстрый пресет отступов и размера шрифта',
        wCompact: 'Компакт', wNormal: 'Обычный', wCozy: 'Крупный',
        wFontSize: 'Размер шрифта', wMaxWidth: 'Макс. ширина', wPadY: 'Отступы сверху/снизу', wPadX: 'Отступы по бокам',
        wAlign: 'Выравнивание', wAlignDesc: 'Работает, если ширина меньше 100%',
        wLeft: 'Слева', wCenter: 'Центр', wRight: 'Справа',
        wElCountdown: 'Плашка таймера', wElCountdownDesc: 'Яркий бейдж обратного отсчёта при активации',
        wElPulse: 'Пульсирующая точка', wElPulseDesc: 'Анимированная точка внутри плашки таймера',
        wElStatus: 'Строка статуса', wElStatusDesc: 'Показывает окно сброса, группу моделей и время',
        wElChip5h: 'Бейдж 5-часовой квоты', wElChip5hDesc: 'Остаток % и таймер для 5-часового окна',
        wElChipWeekly: 'Бейдж недельной квоты', wElChipWeeklyDesc: 'Остаток % и таймер для недельной квоты',
        wElOptions: 'Кнопка Options', wElOptionsDesc: 'Показывает выпадающее меню промпта и быстрых настроек',
        wVisibility: 'Режим показа', wVisibilityDesc: 'Показывать только при лимите / активации или всегда во всех чатах',
        wVisContextual: 'При лимите', wVisAlways: 'Всегда',
        wPlacement: 'Позиция в чате', wPlacementDesc: 'Авто — в баннере квоты; Над / Под — привязка к полю ввода',
        wPosAbove: 'Над полем', wPosBelow: 'Под полем',
        wLang: 'Язык текста окна', wLangDesc: 'Язык подписей и таймеров внутри кастомного окна',
        wCustomLabel: 'Своя подпись чекбокса', wCustomLabelDesc: 'Оставьте пустым для стандартного текста',
        wSave: 'Сохранить', wClear: 'Сбросить',
      },
    };

    let lastOverview = null;
    let activeTab = 'main';
    let activeWidgetTab = 'style';
    let previewArmed = true;
    let previewBackdrop = 'theme';
    let widgetDraft = null;
    let widgetDraftUntilMs = 0;
    let pendingWidgetPatch = null;
    let widgetSaveTimer = null;
    let saveToastTimer = null;
    let webhookToastTimer = null;
    let editingTaskId = null;
    let editLoopMode = 'once';
    let lastRenderedPresetsLang = '';
    let webhookDirty = false;
    let promptDirty = false;

    function resolveLang(pref) {
      if (pref === 'ru' || pref === 'en') return pref;
      return (navigator.language || '').toLowerCase().startsWith('ru') ? 'ru' : 'en';
    }

    function currentLang() {
      return resolveLang(lastOverview?.settings?.language);
    }

    function t(key) {
      const lang = currentLang();
      return (DICT[lang] || DICT.en)[key] || DICT.en[key] || key;
    }

    function applyI18n() {
      for (const el of document.querySelectorAll('[data-i18n]')) {
        const val = t(el.dataset.i18n);
        if (val && el.textContent !== val) el.textContent = val;
      }
    }

    function localizeReason(reason) {
      const map = {
        quota_refreshed: 'rQuotaRefreshed',
        quota_refreshed_early: 'rQuotaRefreshedEarly',
        timer_elapsed_unverified: 'rTimerElapsed',
        timer_elapsed_override: 'rTimerOverride',
        manual_trigger: 'rManual',
        user_already_continued: 'rUserContinued',
        generation_already_resumed: 'rGenResumed',
        conversation_already_running: 'rAlreadyRunning',
        weekly_limit_skipped: 'rWeeklySkipped',
        user_unchecked: 'rUserUnchecked',
      };
      if (reason && map[reason]) return t(map[reason]);
      return reason || '';
    }

    function localizeStatus(status) {
      if (status === 'resumed') return t('stResumed');
      if (status === 'canceled') return t('stCanceled');
      if (status === 'failed') return t('stFailed');
      return status || '';
    }

    function localizeWindow(win) {
      if (win === 'weekly') return t('weekly');
      if (win === 'both') return t('win5hShort') + ' + ' + t('weekly');
      if (win === 'rate_limit') return t('winRate');
      if (win === '5h') return t('fiveHours');
      return win && win !== 'none' && win !== 'unknown' ? win : t('fiveHours');
    }

    function localizeTaskNote(task) {
      if (!task) return '';
      if (task.waitReason === 'git_changed' && task.gitWarning) {
        if (task.gitWarning.reason === 'branch_changed') {
          return t('noteGitBranch') + ' (' + (task.gitWarning.oldBranch || '?') + ' → ' + (task.gitWarning.newBranch || '?') + ')';
        }
        return t('noteGitCommits') + ' (' + String(task.gitWarning.oldCommit || '').slice(0, 7) + ' → ' + String(task.gitWarning.newCommit || '').slice(0, 7) + ')';
      }
      if (task.waitReason === 'quiet_hours') {
        const m = /(\\d{2}:\\d{2})/.exec(task.statusNote || '');
        return t('noteQuietHours') + (m ? ' ' + m[1] : '');
      }
      if (task.waitReason === 'queue_busy') return t('noteQueueBusy');
      if (task.waitReason === 'queue_stagger') {
        const m = /\\((\\d+s)\\)/.exec(task.statusNote || '');
        return t('noteQueueStagger') + (m ? ' (' + m[1] + ')' : '');
      }
      if (task.waitReason === 'weekly_blocked') return t('noteWeeklyBlocked');
      return task.statusNote || '';
    }

    async function postApi(path, body = {}) {
      const token = window.sidecar?.token || '';
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['X-Sidecar-Token'] = token;
      const res = await (window.sidecar?.fetch || fetch)(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return res.json();
    }

    function currentConversationId() {
      return window.sidecar?.conversationId || new URLSearchParams(location.search).get('conversationId') || '';
    }

    function barColor(pct) {
      return pct <= 10 ? '#ef4444' : pct <= 25 ? '#f59e0b' : '#22c55e';
    }

    function renderPromptPresetChips(lang) {
      if (lastRenderedPresetsLang === lang) return;
      lastRenderedPresetsLang = lang;
      const presets = PROMPT_PRESETS[lang] || PROMPT_PRESETS.en;

      const defaultWrap = document.getElementById('default-prompt-presets');
      defaultWrap.innerHTML = '';
      for (const p of presets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip-btn';
        btn.textContent = p.label;
        btn.title = p.prompt;
        btn.addEventListener('click', async () => {
          promptDirty = false;
          document.getElementById('set-resumePrompt').value = p.prompt;
          await postApi('/api/settings', { resumePrompt: p.prompt });
          flashSaved();
          void refresh();
        });
        defaultWrap.append(btn);
      }

      const editWrap = document.getElementById('edit-prompt-presets');
      editWrap.innerHTML = '';
      for (const p of presets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip-btn';
        btn.textContent = p.label;
        btn.title = p.prompt;
        btn.addEventListener('click', () => {
          document.getElementById('edit-task-prompt').value = p.prompt;
        });
        editWrap.append(btn);
      }
    }

    function syncEditLoopButtons() {
      for (const btn of document.querySelectorAll('#edit-loop-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.eloop === editLoopMode);
      }
      document.getElementById('edit-cycles-wrap').style.opacity = editLoopMode === 'until_done' ? '1' : '0.45';
    }

    function openTaskEditor(item, groups) {
      editingTaskId = item.conversationId;
      editLoopMode = item.loopMode === 'until_done' ? 'until_done' : 'once';

      document.getElementById('edit-task-title').textContent = (t('editBtn') + ': ') + (item.title || item.conversationId.slice(0, 8));

      const sel = document.getElementById('edit-task-group');
      sel.innerHTML = '';
      const seen = new Set();
      const addOpt = (val, label) => {
        if (!val || seen.has(val)) return;
        seen.add(val);
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label || val;
        sel.append(opt);
      };
      for (const g of groups || []) {
        addOpt(g.displayName, g.shortName ? g.shortName + ' (' + g.displayName + ')' : g.displayName);
      }
      if (item.quotaGroup) addOpt(item.quotaGroup, item.quotaGroupShort || item.quotaGroup);
      if (item.quotaGroup) sel.value = item.quotaGroup;

      document.getElementById('edit-task-maxCycles').value = String(item.maxCycles || 3);
      document.getElementById('edit-task-prompt').value = item.resumePrompt || lastOverview?.settings?.resumePrompt || '';
      document.getElementById('edit-task-feedback').hidden = true;
      syncEditLoopButtons();

      document.getElementById('task-editor-box').hidden = false;
    }

    function closeTaskEditor(rerender = true) {
      editingTaskId = null;
      document.getElementById('task-editor-box').hidden = true;
      if (rerender && lastOverview) render(lastOverview);
    }

    function syncTelegramRowVisibility() {
      const typeVal = document.getElementById('set-webhookType').value;
      const urlVal = document.getElementById('set-webhookUrl').value || '';
      const isTg = typeVal === 'telegram' || (typeVal === 'auto' && /api\.telegram\.org/i.test(urlVal));
      document.getElementById('row-telegram-chatid').hidden = !isTg;
    }

    function render(data) {
      if (!data) return;
      if (data.uiVersion && data.uiVersion !== ${UI_VERSION}) {
        location.reload();
        return;
      }
      lastOverview = data;
      applyI18n();
      const lang = currentLang();
      renderPromptPresetChips(lang);
      const nowMs = Date.now();

      // Topbar status pills (Wake Lock, Quiet Hours, CDP)
      document.getElementById('wakelock-pill').hidden = !data.wakeLockActive;
      const qPill = document.getElementById('quiet-pill');
      qPill.hidden = !data.quietHoursActive;
      if (data.quietHoursActive) {
        const endTxt = data.settings?.quietHoursEnd || '';
        document.getElementById('quiet-pill-text').textContent = t('quietPill') + (endTxt ? ' ' + endTxt : '');
      }

      const cdpOk = data.cdpStatus === 'ok';
      document.getElementById('cdp-dot').className = 'status-dot' + (cdpOk ? '' : ' warn');
      document.getElementById('cdp-label').textContent = cdpOk ? t('cdpConnected') : t('cdpSidebarOnly');
      document.getElementById('cdp-notice').hidden = cdpOk || data.cdpStatus === 'unknown' || data.settings?.showInlineCheckbox === false;

      // Active conversation card
      const active = data.active || {};
      const convId = active.conversationId || currentConversationId();
      const modelTag = document.getElementById('active-model');
      if (active.modelName) {
        modelTag.hidden = false;
        modelTag.textContent = active.modelName;
      } else {
        modelTag.hidden = true;
      }
      document.getElementById('no-conv').hidden = Boolean(convId);
      const card = document.getElementById('conv-card');
      card.hidden = !convId;
      if (convId) {
        const isArmed = Boolean(active.isArmed);
        const isStandby = isArmed && active.task?.status === 'standby';
        const isPaused = isArmed && active.task?.status === 'paused';
        card.dataset.armed = String(isArmed);
        card.dataset.paused = String(isPaused);
        document.getElementById('active-checkbox').checked = isArmed;
        const cdEl = document.getElementById('active-countdown');
        if (isArmed && !isStandby && !isPaused && active.targetResetAtMs) {
          cdEl.hidden = false;
          cdEl.textContent = formatCountdown(active.targetResetAtMs, nowMs, lang) || '—';
        } else if (isPaused) {
          cdEl.hidden = false;
          cdEl.textContent = t('pausedBadge');
        } else {
          cdEl.hidden = true;
        }
        const win = localizeWindow(active.blockingWindow);
        const group = active.matchedGroup?.shortName ? ' (' + active.matchedGroup.shortName + ')' : '';
        const localizedActiveNote = localizeTaskNote(active.task);
        const parts = [];
        if (isPaused) {
          parts.push(localizedActiveNote || t('pausedBadge'));
        } else if (isStandby) {
          parts.push(t('standbyStatus') + group);
        } else if (isArmed) {
          parts.push(localizedActiveNote || (t('waitingFor') + ': ' + win + group));
          if (active.targetResetAtMs) parts.push('~' + formatLocalResetClock(active.targetResetAtMs, nowMs, lang));
        } else if (active.targetResetAtMs) {
          parts.push(win + group + ' · ' + t('resetIn') + ' ' + formatCountdown(active.targetResetAtMs, nowMs, lang) + ' (~' + formatLocalResetClock(active.targetResetAtMs, nowMs, lang) + ')');
        } else {
          parts.push(t('readyToArm'));
        }
        document.getElementById('active-status').textContent = parts.join(' · ');

        const gitWarnBox = document.getElementById('active-git-warn');
        gitWarnBox.hidden = !isPaused;
        if (isPaused) {
          document.getElementById('active-git-warn-text').textContent = localizedActiveNote || t('pausedBadge');
        }

        const loopBtn = document.getElementById('btn-active-loop');
        const loopMode = active.task?.loopMode || data.settings?.defaultLoopMode || 'once';
        const maxCyc = active.task?.maxCycles || data.settings?.defaultMaxCycles || 3;
        const doneCyc = active.task?.cyclesCompleted || 0;
        loopBtn.textContent = loopMode === 'until_done' ? ('∞ ' + doneCyc + '/' + maxCyc) : '1×';
        loopBtn.classList.toggle('active', loopMode === 'until_done');

        document.getElementById('active-actions').hidden = !isArmed && !active.hasQuotaError;
      }

      // Quota groups (responsive 2-column cards + burn rate forecast)
      const qList = document.getElementById('quota-list');
      const groups = Array.isArray(data.quotaGroups) ? data.quotaGroups : [];
      document.getElementById('quota-updated').textContent = data.quotaFetchedAtMs
        ? new Date(data.quotaFetchedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '';
      if (!groups.length) {
        qList.className = 'empty';
        qList.textContent = t('noQuotaData');
      } else {
        qList.className = 'quota-grid';
        qList.innerHTML = '';
        for (const g of groups) {
          const tile = document.createElement('div');
          tile.className = 'quota-tile';

          const minPct = Math.min(...(g.buckets || []).map(b => b.remainingPct));
          const head = document.createElement('div');
          head.className = 'quota-tile-head';
          const nameSpan = document.createElement('span');
          nameSpan.textContent = g.shortName || g.displayName;
          const pill = document.createElement('span');
          pill.className = 'badge ' + (minPct <= 0 ? 'danger' : minPct <= 25 ? '' : 'ok');
          pill.textContent = minPct <= 0 ? t('quotaExhausted') : minPct <= 25 ? t('quotaLow') : t('quotaOk');
          head.append(nameSpan, pill);
          tile.append(head);

          for (const b of g.buckets || []) {
            const block = document.createElement('div');
            block.className = 'bucket-block';
            const hdr = document.createElement('div');
            hdr.className = 'bucket-header';
            const lbl = document.createElement('span');
            lbl.className = 'bucket-label';
            lbl.textContent = b.window === 'weekly' ? t('weekly') : b.window === '5h' ? t('fiveHours') : b.displayName;

            const vals = document.createElement('span');
            vals.className = 'bucket-values';
            const pct = document.createElement('span');
            pct.className = 'bucket-pct';
            pct.textContent = b.remainingPct + '%';
            const timer = document.createElement('span');
            timer.className = 'bucket-timer';
            timer.textContent = b.resetAtMs
              ? formatCountdown(b.resetAtMs, nowMs, lang) + ' · ' + formatLocalResetClock(b.resetAtMs, nowMs, lang)
              : '';
            vals.append(pct, timer);
            hdr.append(lbl, vals);

            const track = document.createElement('div');
            track.className = 'bar-track';
            const fill = document.createElement('div');
            fill.className = 'bar-fill';
            fill.style.width = b.remainingPct + '%';
            fill.style.background = barColor(b.remainingPct);
            track.append(fill);

            block.append(hdr, track);

            if (b.burnRate && b.burnRate.etaMs) {
              const burnEl = document.createElement('div');
              const urgent = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 25;
              const warning = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 90;
              burnEl.className = 'bucket-burn' + (urgent ? ' danger' : warning ? ' warn' : '');
              const etaStr = formatDurationShort(b.burnRate.etaMs, lang);
              const paceStr = '-' + b.burnRate.pctPerHour + '%/' + (lang === 'ru' ? 'ч' : 'h');
              if (b.burnRate.willExhaustBeforeReset) {
                burnEl.textContent = t('burnEtaPrefix') + etaStr + (t('burnEtaSuffix') ? ' ' + t('burnEtaSuffix') : '') + ' · ' + paceStr;
              } else {
                burnEl.textContent = t('burnSafePrefix') + ' ' + paceStr;
              }
              block.append(burnEl);
            }

            tile.append(block);
          }
          qList.append(tile);
        }
      }

      // Armed queue (priority order, ↑/↓, loop toggle, edit, unpause, cancel)
      const armed = Array.isArray(data.armedTasks) ? data.armedTasks : [];
      document.getElementById('armed-count').textContent = String(armed.length);
      document.getElementById('queue-mode-badge').hidden = data.settings?.queueMode !== 'sequential';
      const tabBadge = document.getElementById('tab-armed-badge');
      tabBadge.hidden = armed.length === 0;
      tabBadge.textContent = String(armed.length);

      const editingItem = editingTaskId ? armed.find(item => item.conversationId === editingTaskId) : null;
      if (editingTaskId && !editingItem) {
        closeTaskEditor(false);
      } else if (editingItem) {
        document.getElementById('edit-task-title').textContent = (t('editBtn') + ': ') + (editingItem.title || editingItem.conversationId.slice(0, 8));
      }

      const aList = document.getElementById('armed-list');
      if (!armed.length) {
        aList.className = 'empty';
        aList.textContent = t('noArmed');
      } else {
        aList.className = '';
        aList.innerHTML = '';
        armed.forEach((item, idx) => {
          const isItemStandby = item.status === 'standby';
          const isItemPaused = item.status === 'paused';
          const row = document.createElement('div');
          row.className = 'row-item' + (isItemPaused ? ' is-paused' : '') + (editingTaskId === item.conversationId ? ' is-editing' : '');

          if (armed.length > 1) {
            const prio = document.createElement('div');
            prio.className = 'row-priority';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'prio-btn';
            upBtn.textContent = '▲';
            upBtn.disabled = idx === 0;
            upBtn.addEventListener('click', async () => {
              await postApi('/api/reorder-task', { conversationId: item.conversationId, direction: 'up' });
              void refresh();
            });
            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'prio-btn';
            downBtn.textContent = '▼';
            downBtn.disabled = idx === armed.length - 1;
            downBtn.addEventListener('click', async () => {
              await postApi('/api/reorder-task', { conversationId: item.conversationId, direction: 'down' });
              void refresh();
            });
            prio.append(upBtn, downBtn);
            row.append(prio);
          }

          const main = document.createElement('div');
          main.className = 'row-main';
          const title = document.createElement('div');
          title.className = 'row-title';
          title.textContent = item.title || item.conversationId.slice(0, 8);
          const sub = document.createElement('div');
          sub.className = 'row-sub' + (isItemPaused ? ' warn' : '');
          const localizedItemNote = localizeTaskNote(item);
          if (isItemPaused) {
            sub.textContent = localizedItemNote || t('pausedBadge');
          } else if (isItemStandby) {
            sub.textContent = [item.quotaGroupShort || item.modelName, t('standbyStatus')].filter(Boolean).join(' · ');
          } else {
            sub.textContent = [
              item.quotaGroupShort || item.modelName,
              item.blockingWindow && item.blockingWindow !== 'none' ? localizeWindow(item.blockingWindow) : '',
              item.targetResetAtMs ? '~' + formatLocalResetClock(item.targetResetAtMs, nowMs, lang) : '',
              localizedItemNote,
            ].filter(Boolean).join(' · ');
          }
          main.append(title, sub);

          const right = document.createElement('div');
          right.className = 'row-right';

          const badge = document.createElement('span');
          badge.className = 'badge' + (isItemPaused ? ' warn' : isItemStandby ? ' muted' : '');
          badge.textContent = isItemPaused
            ? t('pausedBadge')
            : isItemStandby
              ? t('standbyBadge')
              : item.targetResetAtMs ? formatCountdown(item.targetResetAtMs, nowMs, lang) : item.status;
          right.append(badge);

          const loopBtn = document.createElement('button');
          loopBtn.type = 'button';
          loopBtn.className = 'btn sm' + (item.loopMode === 'until_done' ? ' active' : '');
          loopBtn.textContent = item.loopMode === 'until_done'
            ? ('∞ ' + (item.cyclesCompleted || 0) + '/' + (item.maxCycles || 3))
            : '1×';
          loopBtn.addEventListener('click', async () => {
            const nextMode = item.loopMode === 'until_done' ? 'once' : 'until_done';
            await postApi('/api/update-task', { conversationId: item.conversationId, loopMode: nextMode });
            void refresh();
          });
          right.append(loopBtn);

          if (isItemPaused) {
            const unpauseBtn = document.createElement('button');
            unpauseBtn.type = 'button';
            unpauseBtn.className = 'btn sm warn';
            unpauseBtn.textContent = t('unpauseBtn');
            unpauseBtn.addEventListener('click', async () => {
              await postApi('/api/unpause-task', { conversationId: item.conversationId });
              void refresh();
            });
            right.append(unpauseBtn);
          }

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'btn sm' + (editingTaskId === item.conversationId ? ' active' : '');
          editBtn.textContent = '✎';
          editBtn.title = t('editBtn');
          editBtn.addEventListener('click', () => {
            if (editingTaskId === item.conversationId) {
              closeTaskEditor(false);
            } else {
              openTaskEditor(item, groups);
            }
            render(lastOverview);
          });
          right.append(editBtn);

          if (window.sidecar?.ui?.toggleConversation) {
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'btn sm';
            openBtn.textContent = t('open');
            openBtn.addEventListener('click', () => window.sidecar.ui.toggleConversation(item.conversationId));
            right.append(openBtn);
          }

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn sm danger';
          cancelBtn.textContent = t('cancel');
          cancelBtn.addEventListener('click', async () => {
            await postApi('/api/disarm', { conversationId: item.conversationId });
            void refresh();
          });
          right.append(cancelBtn);

          row.append(main, right);
          aList.append(row);
        });
      }

      // History + Stats + Localized Reasons + Clear button
      const hist = Array.isArray(data.history) ? data.history.slice(0, 10) : [];
      document.getElementById('btn-clear-history').hidden = hist.length === 0;

      const statsEl = document.getElementById('history-stats');
      const totalResumed = Number(data.stats?.totalResumed || 0);
      const totalSavedMs = Number(data.stats?.totalSavedWaitMs || 0);
      if (totalResumed > 0) {
        statsEl.hidden = false;
        statsEl.textContent = t('statsResumed') + ': ' + totalResumed + ' · ' + t('statsSaved') + ': ' + formatDurationShort(totalSavedMs, lang);
      } else {
        statsEl.hidden = true;
      }

      const hList = document.getElementById('history-list');
      if (!hist.length) {
        hList.className = 'empty';
        hList.textContent = t('noHistory');
      } else {
        hList.className = '';
        hList.innerHTML = '';
        for (const h of hist) {
          const row = document.createElement('div');
          row.className = 'row-item';
          const main = document.createElement('div');
          main.className = 'row-main';
          const title = document.createElement('div');
          title.className = 'row-title';
          title.textContent = h.title || h.conversationId.slice(0, 8);
          const sub = document.createElement('div');
          sub.className = 'row-sub';
          const cyclePart = h.maxCycles > 1 && h.cycle ? ('#' + h.cycle + '/' + h.maxCycles) : '';
          sub.textContent = [
            localizeReason(h.reason),
            h.quotaGroup,
            cyclePart,
            formatLocalResetClock(h.finishedAtMs, nowMs, lang),
          ].filter(Boolean).join(' · ');
          main.append(title, sub);

          const badge = document.createElement('span');
          badge.className = 'badge ' + (h.status === 'resumed' ? 'ok' : h.status === 'failed' ? 'danger' : 'muted');
          badge.textContent = localizeStatus(h.status);
          row.append(main, badge);
          hList.append(row);
        }
      }

      // Sync Settings Controls
      const s = data.settings || {};
      for (const k of [
        'autoArmByDefault',
        'showInlineCheckbox',
        'verifyQuotaBeforeResume',
        'notifyOnResume',
        'queueWaitForIdle',
        'quietHoursEnabled',
        'gitGuardEnabled',
        'keepAwakeOn5h',
        'lowQuotaWarningEnabled',
        'webhookEnabled',
      ]) {
        const input = document.getElementById('set-' + k);
        if (input && document.activeElement !== input) input.checked = Boolean(s[k]);
      }

      // Auto-arm scope
      const scopeVal = s.autoArmScope || 'all';
      document.getElementById('row-autoArmScope').classList.toggle('is-disabled', !s.autoArmByDefault);
      for (const btn of document.querySelectorAll('#auto-arm-scope-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.armscope === scopeVal);
      }

      // Queue execution mode & stagger
      const qMode = s.queueMode || 'parallel';
      for (const btn of document.querySelectorAll('#queue-mode-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.qmode === qMode);
      }
      document.getElementById('row-seq-options').classList.toggle('is-disabled', qMode !== 'sequential');
      const staggerInput = document.getElementById('set-queueStaggerSec');
      if (staggerInput && document.activeElement !== staggerInput) staggerInput.value = String(s.queueStaggerSec ?? 15);

      // Default loop mode & max cycles
      const dLoop = s.defaultLoopMode || 'once';
      for (const btn of document.querySelectorAll('#default-loop-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.dloop === dLoop);
      }
      const cycInput = document.getElementById('set-defaultMaxCycles');
      if (cycInput && document.activeElement !== cycInput) cycInput.value = String(s.defaultMaxCycles ?? 3);

      // Quiet hours times
      document.getElementById('row-quiet-times').style.opacity = s.quietHoursEnabled ? '1' : '0.45';
      const qStart = document.getElementById('set-quietHoursStart');
      if (qStart && document.activeElement !== qStart) qStart.value = s.quietHoursStart || '23:00';
      const qEnd = document.getElementById('set-quietHoursEnd');
      if (qEnd && document.activeElement !== qEnd) qEnd.value = s.quietHoursEnd || '08:00';

      // Low-quota warning %
      document.getElementById('row-low-warn-pct').style.opacity = s.lowQuotaWarningEnabled ? '1' : '0.45';
      const lowPctInput = document.getElementById('set-lowQuotaWarningPct');
      if (lowPctInput && document.activeElement !== lowPctInput) lowPctInput.value = String(s.lowQuotaWarningPct ?? 15);

      // Webhook settings
      document.getElementById('webhook-config-box').classList.toggle('is-disabled', !s.webhookEnabled);
      const whType = document.getElementById('set-webhookType');
      if (whType && !webhookDirty && document.activeElement !== whType) whType.value = s.webhookType || 'auto';
      const whUrl = document.getElementById('set-webhookUrl');
      if (whUrl && !webhookDirty && document.activeElement !== whUrl) whUrl.value = s.webhookUrl || '';
      const whChat = document.getElementById('set-webhookTelegramChatId');
      if (whChat && !webhookDirty && document.activeElement !== whChat) whChat.value = s.webhookTelegramChatId || '';
      syncTelegramRowVisibility();

      // Buffer & language
      const buf = Number(s.resetBufferSec ?? 15);
      const bufInput = document.getElementById('set-resetBufferSec');
      if (bufInput && document.activeElement !== bufInput) bufInput.value = String(buf);
      for (const btn of document.querySelectorAll('#buffer-presets .seg-opt')) {
        btn.classList.toggle('active', Number(btn.dataset.buffer) === buf);
      }

      const langVal = s.language || 'auto';
      for (const btn of document.querySelectorAll('#lang-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.lang === langVal);
      }

      const promptEl = document.getElementById('set-resumePrompt');
      if (promptEl && !promptDirty && document.activeElement !== promptEl) promptEl.value = s.resumePrompt || '';

      renderWidgetStudio(s, data);
    }

    function getEffectiveWidget(settingsObj) {
      if (widgetDraft && Date.now() < widgetDraftUntilMs) return widgetDraft;
      return Object.assign({}, WIDGET_META.defaults, settingsObj?.widget || lastOverview?.settings?.widget || {});
    }

    function renderPreviewWidget(cfg, overview) {
      const nowMs = Date.now();
      const lang = resolveWidgetLang(cfg, overview?.settings?.language);

      const canvas = document.getElementById('preview-canvas');
      canvas.dataset.backdrop = previewBackdrop;
      canvas.dataset.hasBlur = cfg.blurPx > 0 ? 'true' : 'false';
      canvas.style.setProperty('--pw-accent', cfg.accentColor || '#38bdf8');

      const below = cfg.placement === 'composer-below';
      document.getElementById('preview-composer-top').hidden = !below;
      document.getElementById('preview-composer-bottom').hidden = below;

      const host = document.getElementById('pw-host');
      const card = document.getElementById('pw-card');
      applyWidgetCssVars(host, card, cfg, '--pw-');
      card.dataset.armed = String(previewArmed);

      document.getElementById('pw-checkbox').checked = previewArmed;
      const defaultLbl = lang === 'ru' ? 'Авто-возобновление после сброса квоты' : 'Auto resume task after quota refresh';
      document.getElementById('pw-label').textContent = cfg.customLabel || defaultLbl;

      // Use real live quota metrics if available, otherwise crisp representative preview metrics.
      const grp = overview?.active?.matchedGroup || overview?.quotaGroups?.[0] || null;
      const grpName = grp?.shortName || 'Gemini';
      const b5 = overview?.active?.bucket5h || grp?.buckets?.find(b => b.window === '5h') || null;
      const bW = overview?.active?.bucketWeekly || grp?.buckets?.find(b => b.window === 'weekly') || null;
      const cd5 = b5?.resetAtMs ? formatCountdown(b5.resetAtMs, nowMs, lang) : (lang === 'ru' ? '4ч 08м 02с' : '4h 08m 02s');
      const cdW = bW?.resetAtMs ? formatCountdown(bW.resetAtMs, nowMs, lang) : (lang === 'ru' ? '6д 02ч 12м' : '6d 02h 12m');
      const pct5 = b5 ? b5.remainingPct : 92;
      const pctW = bW ? bW.remainingPct : 57;
      const clock = b5?.resetAtMs ? formatLocalResetClock(b5.resetAtMs, nowMs, lang) : '02:02';

      const cdEl = document.getElementById('pw-countdown');
      cdEl.hidden = !(cfg.showCountdown && previewArmed);
      document.getElementById('pw-dot').hidden = !cfg.showPulseDot;
      document.getElementById('pw-countdown-text').textContent = cd5;

      const optEl = document.getElementById('pw-options');
      optEl.hidden = !cfg.showOptionsButton;
      optEl.textContent = (lang === 'ru' ? 'Настройки' : 'Options') + ' ▾';

      const statusEl = document.getElementById('pw-status');
      statusEl.hidden = !cfg.showStatusLine;
      if (previewArmed) {
        statusEl.textContent = lang === 'ru'
          ? 'Ожидание сброса (5ч) · ' + grpName + ' · ~' + clock
          : 'Waiting for 5h reset (' + grpName + ') · ~' + clock;
      } else {
        statusEl.textContent = lang === 'ru'
          ? 'Сброс квоты (5ч) через ' + cd5 + ' (~' + clock + ') · ' + grpName
          : '5h quota resets in ' + cd5 + ' (~' + clock + ') · ' + grpName;
      }

      const c5 = document.getElementById('pw-chip-5h');
      c5.hidden = !cfg.showChip5h;
      c5.textContent = (lang === 'ru' ? '5ч: ' : '5h: ') + pct5 + '% · ' + cd5;

      const cW = document.getElementById('pw-chip-weekly');
      cW.hidden = !cfg.showChipWeekly;
      cW.textContent = (lang === 'ru' ? 'Нед: ' : 'Weekly: ') + pctW + '% · ' + cdW;

      document.getElementById('pw-meta').hidden = !(cfg.showStatusLine || cfg.showChip5h || cfg.showChipWeekly);
    }

    function renderWidgetStudio(s, overview) {
      const studio = document.getElementById('widget-studio');
      studio.classList.toggle('is-disabled', s.showInlineCheckbox === false);

      const cfg = getEffectiveWidget(s);
      const presetNames = { default: 'Default', oled: 'OLED', minimal: 'Minimal', glass: 'Glass', custom: t('wCustom') };
      document.getElementById('w-preset-badge').textContent = presetNames[cfg.preset] || t('wCustom');
      document.getElementById('btn-preview-armed').textContent = previewArmed ? t('wStateArmed') : t('wStateIdle');

      for (const btn of document.querySelectorAll('#w-preset-grid .preset-card')) {
        btn.classList.toggle('active', btn.dataset.wpreset === cfg.preset);
      }

      // Accent swatches & picker
      for (const sw of document.querySelectorAll('#w-accent-swatches .swatch-btn')) {
        sw.classList.toggle('active', sw.dataset.waccent === cfg.accentColor);
      }
      const accInput = document.getElementById('w-accentColor');
      if (document.activeElement !== accInput) accInput.value = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-chip').style.background = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-hex').textContent = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-pill').classList.toggle('active', !ACCENT_SWATCHES.includes(cfg.accentColor));

      // Background swatches & picker
      document.getElementById('w-bg-auto').classList.toggle('primary', !cfg.bgColor);
      for (const sw of document.querySelectorAll('#w-bg-swatches .swatch-btn')) {
        sw.classList.toggle('active', sw.dataset.wbg === cfg.bgColor);
      }
      const bgInput = document.getElementById('w-bgColor');
      if (document.activeElement !== bgInput) bgInput.value = cfg.bgColor || '#18181b';
      document.getElementById('w-bg-chip').style.background = cfg.bgColor || 'var(--qar-card)';
      document.getElementById('w-bg-hex').textContent = cfg.bgColor || t('wAuto');
      document.getElementById('w-bg-pill').classList.toggle('active', Boolean(cfg.bgColor) && !BG_SWATCHES.includes(cfg.bgColor));

      // Sliders
      const units = {
        bgOpacity: '%', armedTint: '%', borderOpacity: '%', borderWidth: 'px',
        blurPx: 'px', borderRadius: 'px', fontSize: 'px', maxWidthPct: '%',
        paddingY: 'px', paddingX: 'px',
      };
      for (const rng of document.querySelectorAll('[data-wrange]')) {
        const key = rng.dataset.wrange;
        if (document.activeElement !== rng) rng.value = String(cfg[key]);
        const valEl = document.getElementById('wval-' + key);
        if (valEl) valEl.textContent = String(cfg[key]) + (units[key] || '');
      }

      // Segmented pickers
      for (const btn of document.querySelectorAll('#w-layout-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wlayout === cfg.layout);
      }
      for (const btn of document.querySelectorAll('#w-density-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wdensity === cfg.density);
      }
      for (const btn of document.querySelectorAll('#w-align-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.walign === cfg.align);
      }
      document.getElementById('row-w-align').classList.toggle('is-disabled', Number(cfg.maxWidthPct) >= 100);

      // Element switches
      for (const input of document.querySelectorAll('[data-wtoggle]')) {
        const key = input.dataset.wtoggle;
        if (document.activeElement !== input) input.checked = Boolean(cfg[key]);
      }
      document.getElementById('row-w-pulse').classList.toggle('is-disabled', !cfg.showCountdown);

      // Display & placement pickers
      for (const btn of document.querySelectorAll('#w-visibility-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wvis === cfg.visibilityMode);
      }
      for (const btn of document.querySelectorAll('#w-placement-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wplace === cfg.placement);
      }
      for (const btn of document.querySelectorAll('#w-lang-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wlang === cfg.widgetLanguage);
      }

      const labelInput = document.getElementById('w-customLabel');
      if (document.activeElement !== labelInput) labelInput.value = cfg.customLabel || '';

      renderPreviewWidget(cfg, overview);
    }

    async function flushWidgetPatch() {
      if (widgetSaveTimer) {
        clearTimeout(widgetSaveTimer);
        widgetSaveTimer = null;
      }
      if (!pendingWidgetPatch) return;
      const patch = pendingWidgetPatch;
      pendingWidgetPatch = null;
      try {
        const updated = await postApi('/api/settings', { widget: patch });
        if (lastOverview && updated) lastOverview.settings = updated;
        if (!pendingWidgetPatch && updated?.widget) {
          widgetDraft = null;
          widgetDraftUntilMs = 0;
        }
      } catch {}
    }

    function updateWidget(patch, immediate = false) {
      const current = getEffectiveWidget(lastOverview?.settings);
      widgetDraft = mergeWidgetPatch(current, patch, WIDGET_META);
      widgetDraftUntilMs = Date.now() + 2600;
      const mergedPending = Object.assign({}, pendingWidgetPatch || {});
      if (patch.preset && WIDGET_META.presets[patch.preset]) {
        for (const k of WIDGET_PRESET_KEYS) delete mergedPending[k];
      }
      if (patch.density && WIDGET_META.densities[patch.density] && patch.paddingY === undefined && patch.paddingX === undefined && patch.fontSize === undefined) {
        delete mergedPending.paddingY;
        delete mergedPending.paddingX;
        delete mergedPending.fontSize;
      }
      pendingWidgetPatch = Object.assign(mergedPending, patch);
      renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
      if (immediate) {
        void flushWidgetPatch();
      } else {
        if (widgetSaveTimer) clearTimeout(widgetSaveTimer);
        widgetSaveTimer = setTimeout(() => { void flushWidgetPatch(); }, 120);
      }
    }

    async function refresh() {
      try {
        const data = await postApi('/api/overview', {
          conversationId: currentConversationId(),
          projectId: window.sidecar?.projectId || '',
        });
        render(data);
      } catch {}
    }

    // Tabs
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        for (const b of document.querySelectorAll('.tab-btn')) b.classList.toggle('active', b === btn);
        document.getElementById('view-main').hidden = activeTab !== 'main';
        document.getElementById('view-settings').hidden = activeTab !== 'settings';
      });
    }

    // Widget studio sub-tabs
    for (const btn of document.querySelectorAll('#widget-subtabs .subtab-btn')) {
      btn.addEventListener('click', () => {
        activeWidgetTab = btn.dataset.wtab;
        for (const b of document.querySelectorAll('#widget-subtabs .subtab-btn')) b.classList.toggle('active', b === btn);
        for (const pane of ['style', 'size', 'elements', 'display']) {
          document.getElementById('wpane-' + pane).hidden = activeWidgetTab !== pane;
        }
      });
    }

    // Preview toolbar controls
    document.getElementById('btn-preview-armed').addEventListener('click', () => {
      previewArmed = !previewArmed;
      renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
    });
    document.getElementById('pw-checkbox').addEventListener('change', e => {
      previewArmed = e.target.checked;
      renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
    });
    for (const btn of document.querySelectorAll('#preview-backdrop-picker .seg-opt')) {
      btn.addEventListener('click', () => {
        previewBackdrop = btn.dataset.backdrop;
        for (const b of document.querySelectorAll('#preview-backdrop-picker .seg-opt')) b.classList.toggle('active', b === btn);
        renderPreviewWidget(getEffectiveWidget(lastOverview?.settings), lastOverview);
      });
    }

    // Widget Theme Export / Import JSON
    document.getElementById('btn-theme-json').addEventListener('click', () => {
      const box = document.getElementById('theme-json-box');
      const willOpen = box.hidden;
      box.hidden = !willOpen;
      if (willOpen) {
        document.getElementById('theme-json-input').value = JSON.stringify(getEffectiveWidget(lastOverview?.settings), null, 2);
        document.getElementById('theme-json-status').hidden = true;
      }
    });
    document.getElementById('btn-theme-close').addEventListener('click', () => {
      document.getElementById('theme-json-box').hidden = true;
    });
    document.getElementById('btn-theme-copy').addEventListener('click', async () => {
      const input = document.getElementById('theme-json-input');
      const status = document.getElementById('theme-json-status');
      const jsonText = JSON.stringify(getEffectiveWidget(lastOverview?.settings), null, 2);
      input.value = jsonText;
      input.select();
      try {
        await navigator.clipboard?.writeText(jsonText);
      } catch {
        try { document.execCommand('copy'); } catch {}
      }
      status.className = 'save-feedback';
      status.textContent = t('wJsonCopied');
      status.hidden = false;
    });
    document.getElementById('btn-theme-import').addEventListener('click', async () => {
      const input = document.getElementById('theme-json-input');
      const status = document.getElementById('theme-json-status');
      try {
        const parsed = JSON.parse(input.value.trim());
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
        const allowedKeys = new Set(Object.keys(WIDGET_META.defaults || {}));
        const hasValidKey = Object.keys(parsed).some(k => allowedKeys.has(k));
        if (!hasValidKey) throw new Error('no_valid_keys');
        if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
        pendingWidgetPatch = null;
        const updated = await postApi('/api/settings', { widget: parsed });
        if (lastOverview && updated) lastOverview.settings = updated;
        widgetDraft = null;
        widgetDraftUntilMs = 0;
        if (updated?.widget) {
          input.value = JSON.stringify(updated.widget, null, 2);
        }
        status.className = 'save-feedback';
        status.textContent = t('wJsonImported');
        status.hidden = false;
        void refresh();
      } catch {
        status.className = 'save-feedback err';
        status.textContent = t('wJsonInvalid');
        status.hidden = false;
      }
    });

    // Reset widget customization
    document.getElementById('btn-reset-widget').addEventListener('click', async () => {
      if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
      pendingWidgetPatch = null;
      widgetDraft = Object.assign({}, WIDGET_META.defaults);
      widgetDraftUntilMs = Date.now() + 2600;
      renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
      const updated = await postApi('/api/settings', { resetWidget: true });
      if (lastOverview && updated) lastOverview.settings = updated;
      void refresh();
    });

    // Preset cards
    for (const btn of document.querySelectorAll('#w-preset-grid .preset-card')) {
      btn.addEventListener('click', () => updateWidget({ preset: btn.dataset.wpreset }, true));
    }

    // Accent color swatches & picker
    for (const btn of document.querySelectorAll('#w-accent-swatches .swatch-btn')) {
      btn.addEventListener('click', () => updateWidget({ accentColor: btn.dataset.waccent }, true));
    }
    document.getElementById('w-accentColor').addEventListener('input', e => updateWidget({ accentColor: e.target.value }, false));
    document.getElementById('w-accentColor').addEventListener('change', e => updateWidget({ accentColor: e.target.value }, true));

    // Background swatches & picker
    for (const btn of document.querySelectorAll('#w-bg-swatches [data-wbg]')) {
      btn.addEventListener('click', () => updateWidget({ bgColor: btn.dataset.wbg || '' }, true));
    }
    document.getElementById('w-bgColor').addEventListener('input', e => updateWidget({ bgColor: e.target.value }, false));
    document.getElementById('w-bgColor').addEventListener('change', e => updateWidget({ bgColor: e.target.value }, true));

    // Range sliders
    for (const rng of document.querySelectorAll('[data-wrange]')) {
      const key = rng.dataset.wrange;
      rng.addEventListener('input', () => updateWidget({ [key]: Number(rng.value) }, false));
      rng.addEventListener('change', () => updateWidget({ [key]: Number(rng.value) }, true));
    }

    // Layout, density, alignment pickers
    for (const btn of document.querySelectorAll('#w-layout-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ layout: btn.dataset.wlayout }, true));
    }
    for (const btn of document.querySelectorAll('#w-density-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ density: btn.dataset.wdensity }, true));
    }
    for (const btn of document.querySelectorAll('#w-align-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ align: btn.dataset.walign }, true));
    }

    // Element switches
    for (const input of document.querySelectorAll('[data-wtoggle]')) {
      const key = input.dataset.wtoggle;
      input.addEventListener('change', () => updateWidget({ [key]: input.checked }, true));
    }

    // Visibility, placement, widget language pickers
    for (const btn of document.querySelectorAll('#w-visibility-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ visibilityMode: btn.dataset.wvis }, true));
    }
    for (const btn of document.querySelectorAll('#w-placement-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ placement: btn.dataset.wplace }, true));
    }
    for (const btn of document.querySelectorAll('#w-lang-picker .seg-opt')) {
      btn.addEventListener('click', () => updateWidget({ widgetLanguage: btn.dataset.wlang }, true));
    }

    // Custom checkbox label
    const customLabelInput = document.getElementById('w-customLabel');
    customLabelInput.addEventListener('input', () => {
      renderPreviewWidget(Object.assign({}, getEffectiveWidget(lastOverview?.settings), { customLabel: customLabelInput.value.trim() }), lastOverview);
    });
    customLabelInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        updateWidget({ customLabel: customLabelInput.value.trim() }, true);
      }
    });
    document.getElementById('btn-save-wlabel').addEventListener('click', () => {
      updateWidget({ customLabel: customLabelInput.value.trim() }, true);
    });
    document.getElementById('btn-clear-wlabel').addEventListener('click', () => {
      customLabelInput.value = '';
      updateWidget({ customLabel: '' }, true);
    });

    // Header refresh button
    document.getElementById('btn-refresh-top').addEventListener('click', async () => {
      const btn = document.getElementById('btn-refresh-top');
      btn.classList.add('spinning');
      try {
        await postApi('/api/refresh-quota', {});
        await refresh();
      } finally {
        setTimeout(() => btn.classList.remove('spinning'), 350);
      }
    });

    // Main conversation controls
    document.getElementById('active-checkbox').addEventListener('change', async e => {
      const convId = currentConversationId();
      if (!convId) return;
      if (e.target.checked) {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '' });
      } else {
        await postApi('/api/disarm', { conversationId: convId });
      }
      void refresh();
    });

    document.getElementById('btn-active-loop').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      const curMode = lastOverview?.active?.task?.loopMode || lastOverview?.settings?.defaultLoopMode || 'once';
      const nextMode = curMode === 'until_done' ? 'once' : 'until_done';
      if (lastOverview?.active?.task) {
        await postApi('/api/update-task', { conversationId: convId, loopMode: nextMode });
      } else {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '', loopMode: nextMode });
      }
      void refresh();
    });

    document.getElementById('btn-active-unpause').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      await postApi('/api/unpause-task', { conversationId: convId });
      void refresh();
    });

    document.getElementById('btn-resume-now').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      await postApi('/api/resume-now', { conversationId: convId });
      void refresh();
    });

    // Queue Task Editor controls
    document.getElementById('btn-edit-close').addEventListener('click', () => closeTaskEditor(true));
    document.getElementById('btn-edit-cancel').addEventListener('click', () => closeTaskEditor(true));
    for (const btn of document.querySelectorAll('#edit-loop-picker .seg-opt')) {
      btn.addEventListener('click', () => {
        editLoopMode = btn.dataset.eloop;
        syncEditLoopButtons();
      });
    }
    document.getElementById('btn-edit-insert-lasttask').addEventListener('click', () => {
      const area = document.getElementById('edit-task-prompt');
      area.value = (area.value ? area.value.trimEnd() + ' ' : '') + '{lastTask}';
      area.focus();
    });
    document.getElementById('btn-edit-save').addEventListener('click', async () => {
      if (!editingTaskId) return;
      const promptVal = document.getElementById('edit-task-prompt').value.trim();
      const groupVal = document.getElementById('edit-task-group').value;
      const maxCycVal = Number(document.getElementById('edit-task-maxCycles').value);
      await postApi('/api/update-task', {
        conversationId: editingTaskId,
        ...(promptVal ? { resumePrompt: promptVal } : {}),
        ...(groupVal ? { quotaGroup: groupVal } : {}),
        loopMode: editLoopMode,
        maxCycles: maxCycVal,
      });
      closeTaskEditor();
      void refresh();
    });

    // Clear history
    document.getElementById('btn-clear-history').addEventListener('click', async () => {
      await postApi('/api/clear-history', {});
      void refresh();
    });

    // Settings switches
    for (const k of [
      'autoArmByDefault',
      'showInlineCheckbox',
      'verifyQuotaBeforeResume',
      'notifyOnResume',
      'queueWaitForIdle',
      'quietHoursEnabled',
      'gitGuardEnabled',
      'keepAwakeOn5h',
      'lowQuotaWarningEnabled',
      'webhookEnabled',
    ]) {
      document.getElementById('set-' + k).addEventListener('change', async e => {
        await postApi('/api/settings', { [k]: e.target.checked });
        void refresh();
      });
    }

    // Auto-arm scope, queue mode, default loop pickers
    for (const btn of document.querySelectorAll('#auto-arm-scope-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { autoArmScope: btn.dataset.armscope });
        void refresh();
      });
    }
    for (const btn of document.querySelectorAll('#queue-mode-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { queueMode: btn.dataset.qmode });
        void refresh();
      });
    }
    for (const btn of document.querySelectorAll('#default-loop-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { defaultLoopMode: btn.dataset.dloop });
        void refresh();
      });
    }

    // Numeric & time settings inputs
    document.getElementById('set-queueStaggerSec').addEventListener('change', async e => {
      await postApi('/api/settings', { queueStaggerSec: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-defaultMaxCycles').addEventListener('change', async e => {
      await postApi('/api/settings', { defaultMaxCycles: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-quietHoursStart').addEventListener('change', async e => {
      await postApi('/api/settings', { quietHoursStart: e.target.value });
      void refresh();
    });
    document.getElementById('set-quietHoursEnd').addEventListener('change', async e => {
      await postApi('/api/settings', { quietHoursEnd: e.target.value });
      void refresh();
    });
    document.getElementById('set-lowQuotaWarningPct').addEventListener('change', async e => {
      await postApi('/api/settings', { lowQuotaWarningPct: Number(e.target.value) });
      void refresh();
    });

    // Webhook controls & Test notification
    document.getElementById('set-webhookType').addEventListener('change', async e => {
      syncTelegramRowVisibility();
      await postApi('/api/settings', { webhookType: e.target.value });
      void refresh();
    });
    document.getElementById('set-webhookUrl').addEventListener('input', () => {
      webhookDirty = true;
      syncTelegramRowVisibility();
    });
    document.getElementById('set-webhookTelegramChatId').addEventListener('input', () => {
      webhookDirty = true;
    });
    async function saveWebhookSettings(showSavedBanner = true) {
      const urlVal = document.getElementById('set-webhookUrl').value.trim();
      const el = document.getElementById('webhook-saved');
      if (urlVal && !/^https?:\\/\\/\\S+/i.test(urlVal)) {
        el.className = 'save-feedback err';
        el.textContent = t('webhookInvalidUrl');
        el.hidden = false;
        clearTimeout(webhookToastTimer);
        webhookToastTimer = setTimeout(() => { el.hidden = true; }, 2600);
        return false;
      }
      webhookDirty = false;
      await postApi('/api/settings', {
        webhookType: document.getElementById('set-webhookType').value,
        webhookUrl: urlVal,
        webhookTelegramChatId: document.getElementById('set-webhookTelegramChatId').value.trim(),
      });
      if (showSavedBanner) {
        el.className = 'save-feedback';
        el.textContent = t('saved');
        el.hidden = false;
        clearTimeout(webhookToastTimer);
        webhookToastTimer = setTimeout(() => { el.hidden = true; }, 1800);
      }
      void refresh();
      return true;
    }

    document.getElementById('btn-save-webhook').addEventListener('click', async () => {
      await saveWebhookSettings(true);
    });

    document.getElementById('btn-test-notify').addEventListener('click', async () => {
      const status = document.getElementById('test-notify-status');
      status.className = 'save-feedback';
      status.textContent = '…';
      status.hidden = false;
      try {
        if (webhookDirty) {
          const savedOk = await saveWebhookSettings(false);
          if (!savedOk) {
            status.className = 'save-feedback err';
            status.textContent = t('webhookInvalidUrl');
            return;
          }
        }
        const res = await postApi('/api/test-notification', {});
        if (res?.webhook && !res.webhook.ok) {
          status.className = 'save-feedback err';
          status.textContent = t('testFail') + ': ' + (res.webhook.error || res.webhook.status);
        } else if (res?.ok) {
          status.className = 'save-feedback';
          status.textContent = t('testOk') + (res.webhook?.ok ? ' (+ ' + res.webhook.provider + ')' : '');
        } else {
          status.className = 'save-feedback err';
          status.textContent = t('testFail');
        }
      } catch {
        status.className = 'save-feedback err';
        status.textContent = t('testFail');
      }
    });

    // Buffer presets & numeric input
    for (const btn of document.querySelectorAll('#buffer-presets .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { resetBufferSec: Number(btn.dataset.buffer) });
        void refresh();
      });
    }
    document.getElementById('set-resetBufferSec').addEventListener('change', async e => {
      await postApi('/api/settings', { resetBufferSec: Number(e.target.value) });
      void refresh();
    });

    // Language segmented picker
    for (const btn of document.querySelectorAll('#lang-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { language: btn.dataset.lang });
        void refresh();
      });
    }

    // Prompt presets, {lastTask} insert & save
    function flashSaved() {
      const el = document.getElementById('prompt-saved');
      el.hidden = false;
      clearTimeout(saveToastTimer);
      saveToastTimer = setTimeout(() => { el.hidden = true; }, 1800);
    }
    document.getElementById('set-resumePrompt').addEventListener('input', () => {
      promptDirty = true;
    });
    document.getElementById('btn-insert-lasttask').addEventListener('click', () => {
      promptDirty = true;
      const area = document.getElementById('set-resumePrompt');
      area.value = (area.value ? area.value.trimEnd() + ' ' : '') + '{lastTask}';
      area.focus();
    });
    document.getElementById('btn-save-prompt').addEventListener('click', async () => {
      const val = document.getElementById('set-resumePrompt').value.trim();
      if (!val) return;
      promptDirty = false;
      await postApi('/api/settings', { resumePrompt: val });
      flashSaved();
      void refresh();
    });

    void refresh();
    setInterval(() => {
      if (!document.hidden) void refresh();
    }, 1000);
  </script>
</body>
</html>`;
}
