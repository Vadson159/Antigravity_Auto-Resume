// Ambient module & runtime declarations for zero-dependency `tsc --noEmit` JSDoc checking.
// Avoids requiring @types/node or sidecar_sdk in node_modules.

declare module 'sidecar_sdk' {
  export class SidecarApp {
    config?: { conversationId?: string; projectId?: string };
    page(route: string, handler: () => string): void;
    api(route: string, handler: (data?: any) => any, method?: string): void;
    run(): Promise<void>;
  }
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: any): any;
  export function readdirSync(path: string, options?: any): any[];
  export function readFileSync(path: string, encoding?: any): any;
  export function realpathSync(path: string): string;
  export function renameSync(oldPath: string, newPath: string): void;
  export function rmSync(path: string, options?: any): void;
  export function statSync(path: string, options?: any): any;
  export function writeFileSync(path: string, data: any, options?: any): void;
}

declare module 'node:path' {
  export function basename(p: string, suffix?: string): string;
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function relative(from: string, to: string): string;
}

declare module 'node:os' {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string | Uint8Array): any;
    digest(encoding: string): string;
  };
  export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare module 'node:http' {
  export function createServer(listener?: (req: any, res: any) => void): any;
  export function request(url: any, options?: any, cb?: (res: any) => void): any;
}

declare module 'node:https' {
  export function request(url: any, options?: any, cb?: (res: any) => void): any;
}

declare module 'node:child_process' {
  export function execFile(file: string, args?: string[], options?: any, cb?: any): any;
  export function execFileSync(file: string, args?: string[], options?: any): any;
  export function spawn(command: string, args?: string[], options?: any): any;
}

declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(location: string, options?: { readOnly?: boolean });
    prepare(sql: string): { get(...args: any[]): any; all(...args: any[]): any[]; run(...args: any[]): any };
    exec(sql: string): void;
    close(): void;
  }
}

// Node.js globals
interface ImportMeta {
  url: string;
}
declare var process: any;
declare var Buffer: any;
declare var console: any;
declare function setTimeout(callback: (...args: any[]) => void, ms?: number, ...args: any[]): any;
declare function clearTimeout(id?: any): void;
declare function setInterval(callback: (...args: any[]) => void, ms?: number, ...args: any[]): any;
declare function clearInterval(id?: any): void;
declare function fetch(input: any, init?: any): Promise<any>;
declare var WebSocket: any;
declare var AbortSignal: any;
declare var URL: any;
declare var Response: any;
declare var globalThis: any;

// Minimal browser globals used inside CDP-serialized functions
declare var document: any;
declare var window: any;
declare var location: any;
declare var navigator: any;
declare var MutationObserver: any;
declare function getComputedStyle(elt: any): any;
declare function requestAnimationFrame(cb: () => void): number;

// Injected bundle globals inside cdp/widget_runtime.mjs installAutoResumeRuntime()
declare const WIDGET_CSS: string;
declare const ACCENT_SWATCHES: readonly string[];
declare const BG_SWATCHES: readonly string[];
declare const PROMPT_PRESETS: Record<string, readonly { id: string; label: string; prompt: string }[]>;
declare function createWidgetI18n(): Record<string, any>;
declare function buildWidgetCardTemplate(swatchHtml: string): string;
declare function computeCheckInk(hex: string): string;
declare function mergeWidgetPatch(baseCfg: any, patch: any, meta: any): any;
declare function applyWidgetCssVars(hostEl: any, cardEl: any, cfg: any, prefix?: string): void;
declare function formatCountdown(targetResetAtMs: number, nowMs: number, lang?: string): string;
declare function formatDurationShort(ms: number, lang?: string): string;
declare function formatLocalResetClock(targetResetAtMs: number, nowMs?: number, lang?: string): string;
declare function resolveWidgetLang(cfg: any, panelLang?: string, navLang?: string): string;
declare function findConversationViews(): any[];
declare function readLastStepErrorFromFiber(conversationId: string): string;
declare function findQuotaBannerAnchor(view: any, serverConfirmedQuotaError: boolean): any;
declare function readRendererQuotaGroups(view: any): Promise<any>;
declare function renderWidgetCard(m: any, viewState: any, nowMs: number, ctx: any): void;
declare function createDomScanController(deps: any): any;
declare function createSidebarLauncherController(deps: any): any;
