import {
  deletePlugin,
  fetchMarketplaceCatalog,
  fetchPlatform,
  fetchPlugins,
  installPlugin,
  updatePlugin,
} from './api';
import { icon, icons } from './icons';
import type { Modals } from './modals';
import type { MarketplaceCatalog, MarketplaceEntry, PluginSummary } from './store-types';
import type { PlatformInfo } from './types';
import { showToast } from './toast';

function semverLt(current: string, latest: string): boolean {
  const parse = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(current);
  const b = parse(latest);
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! < b[i]!) return true;
    if (a[i]! > b[i]!) return false;
  }
  return false;
}

function catalogEntry(
  entry: MarketplaceEntry,
  installed: PluginSummary | undefined,
  platform: PlatformInfo,
): { status: string; action: 'install' | 'update' | 'installed' | 'bundled' | 'incompatible' } {
  if (entry.api_version > platform.plugin_api_version ||
      (entry.homelabos_min && semverLt(platform.core_version, entry.homelabos_min))) {
    return { status: 'Requires newer HomelabOS core', action: 'incompatible' };
  }
  if (installed?.bundled) return { status: 'Bundled with core', action: 'bundled' };
  if (!installed) return { status: 'Not installed', action: 'install' };
  if (!installed.enabled) {
    return { status: installed.message ?? 'Incompatible with this core', action: 'incompatible' };
  }
  if (semverLt(installed.version, entry.version)) {
    return { status: `Update available (${installed.version} → ${entry.version})`, action: 'update' };
  }
  return { status: `Installed (${installed.version})`, action: 'installed' };
}

function notifyPluginAction(message: string, variant: 'success' | 'error' = 'success'): void {
  showToast(message, variant);
}

export function openPluginStore(modals: Modals, onChanged: () => void): void {
  void renderStore(modals, onChanged, 'store');
}

async function renderStore(
  modals: Modals,
  onChanged: () => void,
  tab: 'store' | 'installed',
): Promise<void> {
  modals.openShell(`
    <div class="modal-backdrop">
      <div class="modal-card modal-wide store-modal">
        <div class="modal-header">
          <h2>Plugin store</h2>
          <button type="button" class="taskbar-btn modal-close-btn" data-modal-close title="Close">
            ${icon(icons.close)}
          </button>
        </div>
        <div class="store-tabs">
          <button type="button" class="store-tab ${tab === 'store' ? 'active' : ''}" data-tab="store">Browse</button>
          <button type="button" class="store-tab ${tab === 'installed' ? 'active' : ''}" data-tab="installed">Installed</button>
        </div>
        <div class="modal-body store-body">
          <p class="muted store-loading">Loading…</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="modal-btn" data-modal-close>Close</button>
        </div>
      </div>
    </div>
  `);

  const body = modals.querySelector('.store-body');
  if (!body) return;

  modals.querySelectorAll('.store-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = (btn as HTMLElement).dataset.tab as 'store' | 'installed';
      void renderStore(modals, onChanged, next);
    });
  });

  try {
    const [catalog, installed, platform] = await Promise.all([
      tab === 'installed'
        ? fetchMarketplaceCatalog().catch((): MarketplaceCatalog => ({ version: 1, plugins: [] }))
        : fetchMarketplaceCatalog(),
      fetchPlugins(),
      fetchPlatform(),
    ]);
    const byId = new Map(installed.map((row) => [row.id, row]));

    if (tab === 'store') {
      body.innerHTML = renderCatalog(catalog, byId, platform);
      bindCatalogActions(modals, body, catalog, platform, onChanged);
    } else {
      body.innerHTML = renderInstalled(installed, catalog);
      bindInstalledActions(modals, body, catalog, onChanged);
    }
  } catch (err) {
    body.textContent = err instanceof Error ? err.message : 'Failed to load store';
  }
}

function renderCatalog(
  catalog: MarketplaceCatalog,
  installed: Map<string, PluginSummary>,
  platform: PlatformInfo,
): string {
  if (catalog.plugins.length === 0) {
    return '<p class="muted">No plugins in the catalog.</p>';
  }
  return `<ul class="store-list">${catalog.plugins
    .map((entry) => {
      const meta = catalogEntry(entry, installed.get(entry.id), platform);
      const glyph = entry.icon ? icon(entry.icon) : icon(icons.widget);
      const disabled = meta.action === 'installed' || meta.action === 'bundled' || meta.action === 'incompatible';
      const label =
        meta.action === 'install'
          ? 'Install'
          : meta.action === 'update'
            ? 'Update'
            : meta.action === 'bundled'
              ? 'Core'
              : meta.action === 'incompatible'
                ? 'Unavailable'
              : 'Installed';
      return `<li class="store-row">
        <div class="store-row-main">
          <span class="store-icon">${glyph}</span>
          <div class="store-copy">
            <strong>${entry.name}</strong>
            <span class="muted store-meta">v${entry.version} · ${meta.status}</span>
            ${entry.description ? `<p class="store-desc">${entry.description}</p>` : ''}
          </div>
        </div>
        <button type="button" class="modal-btn ${meta.action === 'update' ? 'primary' : ''} store-action"
          data-action="${meta.action}" data-id="${entry.id}" ${disabled ? 'disabled' : ''}>${label}</button>
      </li>`;
    })
    .join('')}</ul>`;
}

function renderInstalled(installed: PluginSummary[], catalog: MarketplaceCatalog): string {
  if (installed.length === 0) {
    return '<p class="muted">No plugins installed.</p>';
  }
  const catalogById = new Map(catalog.plugins.map((row) => [row.id, row]));
  return `<ul class="store-list">${installed
    .map((plugin) => {
      const entry = catalogById.get(plugin.id);
      const update =
        entry && !plugin.bundled && semverLt(plugin.version, entry.version)
          ? `<button type="button" class="modal-btn primary store-installed-update" data-id="${plugin.id}">Update to v${entry.version}</button>`
          : '';
      const remove = plugin.bundled
        ? '<span class="muted store-tag">Bundled</span>'
        : `<button type="button" class="modal-btn danger store-installed-remove" data-id="${plugin.id}">Remove</button>`;
      const status = plugin.enabled
        ? `<span class="muted store-meta">${plugin.id} · v${plugin.version}</span>`
        : `<span class="store-tag store-tag-warn">${plugin.message ?? 'Incompatible'}</span>`;
      return `<li class="store-row ${plugin.enabled ? '' : 'store-row-disabled'}">
        <div class="store-row-main">
          <span class="store-icon">${icon(icons.widget)}</span>
          <div class="store-copy">
            <strong>${plugin.name}</strong>
            ${status}
          </div>
        </div>
        <div class="store-row-actions">${update}${remove}</div>
      </li>`;
    })
    .join('')}</ul>`;
}

function bindCatalogActions(
  modals: Modals,
  body: Element,
  catalog: MarketplaceCatalog,
  platform: PlatformInfo,
  onChanged: () => void,
): void {
  body.querySelectorAll('.store-action').forEach((btn) => {
    btn.addEventListener('click', () => {
      const el = btn as HTMLElement;
      const action = el.dataset.action;
      const id = el.dataset.id;
      if (!id || action === 'installed' || action === 'bundled' || action === 'incompatible') return;
      const entry = catalog.plugins.find((row) => row.id === id);
      if (!entry) return;

      const verb = action === 'update' ? 'Update' : 'Install';
      if (entry.api_version > platform.plugin_api_version ||
      (entry.homelabos_min && semverLt(platform.core_version, entry.homelabos_min))) {
        notifyPluginAction('This plugin requires a newer HomelabOS core.', 'error');
        return;
      }
      modals.confirm(`${verb} ${entry.name}?`, `Version ${entry.version}`, async () => {
        const result =
          action === 'update'
            ? await updatePlugin(entry.id, entry.tarball_url)
            : await installPlugin(entry.tarball_url);
        onChanged();
        notifyPluginAction(result.message);
        await renderStore(modals, onChanged, 'store');
        return false;
      }, false);
    });
  });
}

function bindInstalledActions(
  modals: Modals,
  body: Element,
  catalog: MarketplaceCatalog,
  onChanged: () => void,
): void {
  body.querySelectorAll('.store-installed-update').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.id!;
      const entry = catalog.plugins.find((row) => row.id === id);
      if (!entry) return;
      modals.confirm(`Update ${entry.name}?`, `Install version ${entry.version}`, async () => {
        const result = await updatePlugin(id, entry.tarball_url);
        onChanged();
        notifyPluginAction(result.message);
        await renderStore(modals, onChanged, 'installed');
        return false;
      }, false);
    });
  });

  body.querySelectorAll('.store-installed-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.id!;
      modals.confirm('Remove plugin?', `Remove ${id} from this device`, async () => {
        const result = await deletePlugin(id);
        onChanged();
        notifyPluginAction(result.message);
        await renderStore(modals, onChanged, 'installed');
        return false;
      });
    });
  });
}
