import type { DisplayInfo, LayoutItem, PlatformInfo, SystemConfig, SystemStats } from './types';

const BAR_HEIGHT: Record<string, number> = { small: 36, medium: 48, big: 64 };

/** Target tile size used for physical panel capacity. */
export const MIN_CELL = 90;
const MIN_COLS = 4;
export const MAX_PANES = 8;
const MAX_COLS = 16;
/** Visual gap between adjacent widget tiles (px). */
export const GRID_GAP = 10;
/** GridStack margin — inset inside each cell; two adjacent tiles = GRID_GAP between them. */
export const TILE_MARGIN = GRID_GAP / 2;
const WORKSPACE_PAD = 8;
const STAGE_PAD = GRID_GAP;

export interface GridCapacity {
  cols: number;
  rows: number;
}

export interface GridSpec extends GridCapacity {
  cellH: number;
  gap: number;
  workspaceW: number;
  workspaceH: number;
  taskbarH: number;
  gridPixelH: number;
}

export function taskbarHeight(config: SystemConfig): number {
  return BAR_HEIGHT[config.barHeight] ?? 48;
}

export function getPhysicalDisplay(display: DisplayInfo | null): { width: number; height: number } {
  if (display && display.width > 0 && display.height > 0) {
    return { width: display.width, height: display.height };
  }
  return getBrowserViewport();
}

export function getBrowserViewport(): { width: number; height: number } {
  return {
    width: Math.max(window.innerWidth || 0, 320),
    height: Math.max(window.innerHeight || 0, 240),
  };
}

export function workspaceDims(
  viewportW: number,
  viewportH: number,
  taskbarH: number,
): { workspaceW: number; workspaceH: number } {
  const inset = WORKSPACE_PAD * 2 + STAGE_PAD * 2;
  return {
    workspaceW: Math.max(viewportW - inset, MIN_CELL * MIN_COLS),
    workspaceH: Math.max(viewportH - taskbarH - inset, MIN_CELL),
  };
}

/** Choose a stable layout at the smallest taskbar size. A larger bar
 * compresses the rendered rows without changing saved tile coordinates. */
export function computeGridCapacity(physicalW: number, physicalH: number): GridCapacity {
  const { workspaceW, workspaceH } = workspaceDims(physicalW, physicalH, BAR_HEIGHT.small);
  const count = (pixels: number) => Math.floor((pixels - GRID_GAP) / (MIN_CELL + GRID_GAP));
  return {
    cols: Math.max(MIN_COLS, Math.min(MAX_COLS, count(workspaceW))),
    rows: Math.max(1, count(workspaceH)),
  };
}

/** Render viewport → cell size (cols/rows from physical capacity). */
export function computeGridSpec(
  capacity: GridCapacity,
  renderW: number,
  renderH: number,
  taskbarH: number,
): GridSpec {
  const { workspaceW, workspaceH } = workspaceDims(renderW, renderH, taskbarH);
  // GridStack already insets each tile by TILE_MARGIN. Adding separate gaps
  // to the row pitch would count that spacing twice.
  const cell = Math.min(Math.round(workspaceW / capacity.cols), Math.floor(workspaceH / capacity.rows));

  return {
    cols: capacity.cols,
    rows: capacity.rows,
    cellH: cell,
    gap: GRID_GAP,
    workspaceW,
    workspaceH,
    taskbarH,
    gridPixelH: capacity.rows * cell,
  };
}

export function gridCapacityKey(capacity: GridCapacity): string {
  return `${capacity.cols}x${capacity.rows}`;
}

export function clampLayoutItem(item: LayoutItem, spec: GridCapacity): LayoutItem {
  const w = Math.max(1, Math.min(item.w, spec.cols));
  const x = Math.max(0, Math.min(item.x, spec.cols - w));
  const h = Math.max(1, Math.min(item.h, spec.rows));
  const y = Math.max(0, Math.min(item.y, spec.rows - h));
  return { ...item, x, y, w, h };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

/** First free cell for a w×h tile on a pane (float layout — GridStack will not push). */
export function findEmptyCell(
  layout: LayoutItem[],
  pane: number,
  w: number,
  h: number,
  cols: number,
  rows: number,
  excludeInstanceId?: string,
): { x: number; y: number } | null {
  const ww = Math.max(1, Math.min(w, cols));
  const hh = Math.max(1, Math.min(h, rows));
  const others = layout.filter(
    (item) => item.pane === pane && item.instance_id !== excludeInstanceId,
  );

  for (let y = 0; y <= rows - hh; y += 1) {
    for (let x = 0; x <= cols - ww; x += 1) {
      const candidate = { x, y, w: ww, h: hh };
      if (!others.some((item) => rectsOverlap(candidate, item))) {
        return { x, y };
      }
    }
  }
  return null;
}

/** Move colliding items to free cells (keeps first item in each collision pair). */
export function resolveLayoutCollisions(
  layout: LayoutItem[],
  capacity: GridCapacity,
): LayoutItem[] {
  const result: LayoutItem[] = [];
  for (const raw of layout) {
    const item = clampLayoutItem(raw, capacity);
    const hit = result.some(
      (placed) => placed.pane === item.pane && rectsOverlap(placed, item),
    );
    if (!hit) {
      result.push(item);
      continue;
    }
    const slot = findEmptyCell(
      result,
      item.pane,
      item.w,
      item.h,
      capacity.cols,
      capacity.rows,
      item.instance_id,
    );
    if (slot) result.push({ ...item, ...slot });
    else {
      // Preserve entries from older, overfilled layouts without covering the first tile.
      let moved = false;
      for (let pane = 0; pane < MAX_PANES; pane++) {
        if (pane === item.pane) continue;
        const free = findEmptyCell([...layout, ...result], pane, item.w, item.h, capacity.cols, capacity.rows);
        if (!free) continue;
        result.push({ ...item, ...free, pane });
        moved = true;
        break;
      }
      if (!moved) result.push(item); // Never discard an existing instance.
    }
  }
  return result;
}

export function applyGridSpecToDocument(spec: GridSpec): void {
  document.documentElement.style.setProperty('--grid-cols', String(spec.cols));
  document.documentElement.style.setProperty('--grid-rows', String(spec.rows));
  document.documentElement.style.setProperty('--grid-cell-h', `${spec.cellH}px`);
  document.documentElement.style.setProperty('--grid-gap', `${spec.gap}px`);
  document.documentElement.style.setProperty('--grid-workspace-w', `${spec.workspaceW}px`);
  document.documentElement.style.setProperty('--grid-pixel-h', `${spec.gridPixelH}px`);
}

export function widgetQuery(
  config: SystemConfig,
  instanceId: string,
  platform?: PlatformInfo | null,
): string {
  const params = new URLSearchParams({
    kiosk: String(document.documentElement.classList.contains('kiosk-mode')),
    theme: config.theme,
    accent: config.accentColor,
    instance: instanceId,
  });
  if (platform) {
    params.set('coreVersion', platform.core_version);
    params.set('pluginApiVersion', String(platform.plugin_api_version));
    params.set('sdkVersion', platform.sdk_version);
  }
  return params.toString();
}

export function formatStats(stats: SystemStats, config: SystemConfig): { cpu: string; ram: string } {
  const cpu = `${stats.cpu_percent.toFixed(1).padStart(4, ' ')}%`;
  let ram: string;
  if (config.ramFormat === 'absolute') {
    const used = (stats.mem_used_mb / 1024).toFixed(1);
    const total = (stats.mem_total_mb / 1024).toFixed(1);
    ram = `${used} / ${total} GB`;
  } else {
    ram = `${stats.mem_percent.toFixed(1).padStart(4, ' ')}%`;
  }
  return { cpu, ram };
}

export function formatClock(config: SystemConfig): string {
  const opts: Intl.DateTimeFormatOptions =
    config.timeFormat === '12'
      ? { hour: 'numeric', minute: '2-digit', hour12: true }
      : { hour: '2-digit', minute: '2-digit', hour12: false };
  return new Date().toLocaleTimeString([], opts);
}
