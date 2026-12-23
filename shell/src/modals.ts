import type { ComponentInfo, SystemConfig } from './types';
import { applyTheme, saveConfig } from './api';
import { bindAddDrawer, renderAddDrawer, type AddDrawerHandlers } from './add-drawer';
import { selectOptions } from './format';
import { icon, icons } from './icons';
import { openPluginStore } from './store-modal';
import { showToast } from './toast';
import { readWidgetSettingsForm, renderWidgetSettingsForm } from './widget-settings';
import type { WidgetSetting } from './types';

function idleOptions(selected: number): string {
  return [0, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map(seconds => {
    const label = !seconds ? 'Never' : seconds < 60 ? `${seconds} sec` : `${seconds / 60} min`;
    return `<option value="${seconds}" ${seconds === selected ? 'selected' : ''}>${label}</option>`;
  }).join('');
}

type ConfirmHandler = () => void | Promise<void | boolean>;

export class Modals {
  private readonly root: HTMLElement;

  constructor(rootId = 'modal-root') {
    const el = document.getElementById(rootId);
    if (!el) throw new Error('modal-root missing');
    this.root = el;
  }

  private open(content: string): void {
    this.root.innerHTML = content;
    this.root.hidden = false;
    this.root.querySelectorAll('[data-modal-close]').forEach((btn) => {
      btn.addEventListener('click', () => this.close());
    });
  }

  close(): void {
    this.root.hidden = true;
    this.root.innerHTML = '';
  }

  /** Render modal HTML and wire close buttons (used by store UI). */
  openShell(content: string): void {
    this.open(content);
  }

  querySelector<T extends Element = Element>(selector: string): T | null {
    return this.root.querySelector(selector);
  }

  querySelectorAll<T extends Element = Element>(selector: string): NodeListOf<T> {
    return this.root.querySelectorAll(selector);
  }

  alert(title: string, message: string): void {
    this.open(`
      <div class="modal-backdrop">
        <div class="modal-card modal-compact">
          <div class="modal-header"><h2>${title}</h2></div>
          <div class="modal-body"><p class="store-alert">${message.replace(/\n/g, '<br>')}</p></div>
          <div class="modal-footer">
            <button type="button" class="modal-btn primary" data-modal-close>OK</button>
          </div>
        </div>
      </div>
    `);
  }

  openStore(onChanged: () => void): void {
    openPluginStore(this, onChanged);
  }

  confirm(title: string, message: string, onConfirm: ConfirmHandler, danger = true): void {
    this.open(`
      <div class="modal-backdrop">
        <div class="modal-card modal-compact">
          <div class="modal-header"><h2></h2></div>
          <div class="modal-body"><p></p></div>
          <div class="modal-footer">
            <button type="button" class="modal-btn" data-modal-close>Cancel</button>
            <button type="button" class="modal-btn ${danger ? 'danger' : 'primary'}" id="modal-confirm">Confirm</button>
          </div>
        </div>
      </div>
    `);
    this.root.querySelector('h2')!.textContent = title;
    this.root.querySelector('.modal-body p')!.textContent = message;
    const confirm = this.root.querySelector<HTMLButtonElement>('#modal-confirm')!;
    confirm.addEventListener('click', async () => {
      if (confirm.disabled) return;
      const buttons = this.root.querySelectorAll('button');
      buttons.forEach((button) => { button.disabled = true; });
      try {
        const keepOpen = await onConfirm();
        if (keepOpen !== false && confirm.isConnected) this.close();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Action failed', 'error');
      } finally {
        buttons.forEach((button) => { button.disabled = false; });
      }
    });
  }

  openSettings(config: SystemConfig, onSaved: (cfg: SystemConfig) => void): void {
    const home = () => this.openSettings(config, onSaved);
    this.open(`<div class="modal-backdrop"><div class="modal-card modal-wide dashboard-settings">
      <div class="modal-header">
        <h2>Dashboard Settings</h2>
        <button type="button" class="taskbar-btn modal-close-btn" data-modal-close title="Close">${icon(icons.close)}</button>
      </div>
      <div class="modal-body settings-tiles"></div>
    </div></div>`);
    const tiles = this.root.querySelector('.settings-tiles')!;
    const tile = (name: string, symbol: string, open: () => void, id = '') => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'modal-btn settings-tile';
      if (id) button.id = id;
      button.innerHTML = icon(symbol);
      button.append(name);
      button.addEventListener('click', open);
      tiles.appendChild(button);
    };
    const section = (name: 'Appearance' | 'System' | 'Display') => this.openSettingsSection(name, config, onSaved, home);
    tile('Appearance', 'palette', () => section('Appearance'));
    tile('System', 'tune', () => section('System'));
    tile('Display', 'monitor', () => section('Display'));
    void fetch('/api/plugin-settings', { headers: { 'X-HomelabOS': 'console' } })
      .then(async res => res.ok ? await res.json() : [])
      .then((pages: Array<{id: string; name: string; url: string}>) => {
        if (!tiles.isConnected) return;
        for (const page of pages) {
          tile(page.name, 'extension', () => {
            this.open(`<div class="modal-backdrop"><section class="modal-card modal-wide dashboard-settings">
              <div class="modal-header"><h2></h2><button class="modal-btn settings-back">Back</button></div>
              <iframe class="plugin-settings" sandbox="allow-scripts allow-same-origin allow-forms allow-modals"></iframe>
            </section></div>`);
            this.root.querySelector('h2')!.textContent = page.name;
            this.root.querySelector('button')!.onclick = home;
            const frame = this.root.querySelector('iframe')!;
            frame.title = page.name + ' settings';
            frame.src = page.url + '?' + new URLSearchParams({theme: config.theme, accent: config.accentColor});
          }, page.id + '-btn');
        }
      }).catch(() => showToast('Plugin settings unavailable', 'error'));
  }

  private openSettingsSection(name: 'Appearance' | 'System' | 'Display', config: SystemConfig,
    onSaved: (cfg: SystemConfig) => void, back: () => void): void {
    this.open(`
      <div class="modal-backdrop">
        <div class="modal-card modal-wide dashboard-settings">
          <div class="modal-header">
            <h2>${name}</h2>
            <button type="button" class="modal-btn settings-back">Back</button>
            <button type="button" class="taskbar-btn modal-close-btn" data-modal-close title="Close">
              ${icon(icons.close)}
            </button>
          </div>
          <form id="settings-form" class="modal-body">
            <div class="settings-form">
              <label class="setting-row">Theme
                <select name="theme">${selectOptions(['dark', 'light'], config.theme)}</select>
              </label>
              <label class="setting-row">Accent
                <select name="accentColor">${selectOptions(['blue', 'green', 'purple', 'red', 'orange', 'yellow'], config.accentColor)}</select>
              </label>
              <label class="setting-row">Time format
                <select name="timeFormat">${selectOptions(['24', '12'], config.timeFormat)}</select>
              </label>
              <label class="setting-row">RAM display
                <select name="ramFormat">${selectOptions(['percent', 'absolute'], config.ramFormat)}</select>
              </label>
              <label class="setting-row">Taskbar size
                <select name="barHeight">${selectOptions(['small', 'medium', 'big'], config.barHeight)}</select>
              </label>
              <label class="setting-row">Widget title bar
                <select name="widgetBarHeight">${selectOptions(['small', 'medium', 'big'], config.widgetBarHeight)}</select>
              </label>
              <label class="setting-row store-url">Plugin store URL
                <input type="url" name="marketplaceUrl" class="setting-input"
                  value=""
                  placeholder="https://raw.githubusercontent.com/…/index.json" />
              </label>
              <label class="setting-row">Dim after
                <select name="displayDimSeconds">${idleOptions(config.displayDimSeconds)}</select>
              </label>
              <label class="setting-row">Dim brightness
                <select name="displayDimPercent">${[10,20,30,40,50].map(p =>
                  `<option value="${p}" ${p === config.displayDimPercent ? 'selected' : ''}>${p}%</option>`
                ).join('')}</select>
              </label>
              <label class="setting-row">Sleep after
                <select name="displaySleepSeconds">${idleOptions(config.displaySleepSeconds)}</select>
              </label>
              <span class="setting-row idle-hint">Kiosk inactivity<br>Tap once to wake</span>
            </div>
          </form>
          <div class="modal-footer">
            <button type="button" class="modal-btn" data-modal-close>Cancel</button>
            <button type="submit" form="settings-form" class="modal-btn primary">Save</button>
          </div>
        </div>
      </div>
    `);

    const form = this.root.querySelector('#settings-form') as HTMLFormElement | null;
    this.root.querySelector('.settings-back')?.addEventListener('click', back);
    if (!form) return;
    form.querySelector<HTMLInputElement>('[name=marketplaceUrl]')!.value = config.marketplaceUrl ?? '';
    for (const row of form.querySelectorAll<HTMLElement>('.setting-row')) {
      const field = row.querySelector<HTMLInputElement | HTMLSelectElement>('[name]');
      const key = field?.name ?? 'displayHint';
      const group = key.startsWith('display') ? 'Display'
        : ['timeFormat', 'ramFormat', 'marketplaceUrl'].includes(key) ? 'System' : 'Appearance';
      row.hidden = group !== name;
      if (field) field.disabled = row.hidden;
    }
    const dim = form.querySelector<HTMLSelectElement>('[name=displayDimSeconds]')!;
    const sleep = form.querySelector<HTMLSelectElement>('[name=displaySleepSeconds]')!;
    form.addEventListener('change', () => {
      sleep.setCustomValidity(Number(sleep.value) && Number(sleep.value) <= Number(dim.value)
        ? 'Set sleep later than dim, or choose Never.' : '');
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const next = { ...config };
      if (name === 'Appearance') {
        next.theme = data.get('theme') as SystemConfig['theme'];
        next.accentColor = data.get('accentColor') as SystemConfig['accentColor'];
        next.barHeight = data.get('barHeight') as SystemConfig['barHeight'];
        next.widgetBarHeight = data.get('widgetBarHeight') as SystemConfig['widgetBarHeight'];
      } else if (name === 'System') {
        next.timeFormat = data.get('timeFormat') as SystemConfig['timeFormat'];
        next.ramFormat = data.get('ramFormat') as SystemConfig['ramFormat'];
        next.marketplaceUrl = String(data.get('marketplaceUrl') ?? '').trim() || null;
      } else {
        next.displayDimSeconds = Number(dim.value);
        next.displaySleepSeconds = Number(sleep.value);
        next.displayDimPercent = Number(data.get('displayDimPercent'));
      }
      void saveConfig(next).then(() => {
        applyTheme(next);
        onSaved(next);
        this.close();
      }).catch(() => showToast('Could not save dashboard settings', 'error'));
    });
  }

  openPower(kiosk: boolean): void {
    const devBackup = kiosk
      ? ''
      : `<a class="modal-btn sys-btn" href="/api/system/backup" download>Download data backup</a>`;
    this.open(`
      <div class="modal-backdrop">
        <div class="modal-card modal-compact">
          <div class="modal-header"><h2>Core Management</h2></div>
          <div class="modal-body modal-actions vertical">
            <button type="button" class="modal-btn sys-btn danger" id="soft-reset-btn">Clear panes &amp; cache</button>
            <button type="button" class="modal-btn sys-btn" data-power="restart-kiosk">Restart Kiosk</button>
            ${devBackup}
            <button type="button" class="modal-btn sys-btn danger" data-power="reboot">Reboot</button>
            <button type="button" class="modal-btn sys-btn danger" data-power="shutdown">Shutdown</button>
          </div>
          <div class="modal-footer">
            <button type="button" class="modal-btn" data-modal-close>Cancel</button>
          </div>
        </div>
      </div>
    `);

    this.root.querySelector('#soft-reset-btn')?.addEventListener('click', () => {
      this.confirm(
        'Clear dashboard?',
        'Removes all widgets from every pane and taskbar buttons, then restarts the kiosk to clear browser cache. Installed plugins and settings are kept.',
        async () => {
          const res = await fetch('/api/system/soft-reset', { method: 'POST' });
          if (!res.ok) {
            throw new Error('Reset failed');
          }
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((key) => caches.delete(key)));
          }
          try {
            localStorage.clear();
            sessionStorage.clear();
          } catch {
            /* ignore */
          }
          const restart = await fetch('/api/system/power', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'restart-kiosk' }),
          });
          if (!restart.ok) {
            window.location.reload();
            return;
          }
          window.setTimeout(() => window.location.reload(), 2500);
        },
        true,
      );
    });

    this.root.querySelectorAll('[data-power]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = (btn as HTMLElement).dataset.power!;
        const labels: Record<string, string> = {
          reboot: 'Reboot the host?',
          shutdown: 'Shut down the host?',
          'restart-kiosk': 'Restart the kiosk service?',
        };
        this.confirm('Confirm', labels[action] ?? 'Proceed?', async () => {
          const res = await fetch('/api/system/power', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          });
          if (!res.ok) {
            throw new Error(
              'Power action was rejected. Run homelabos-update on the Pi to install sudo permissions.',
            );
          }
        });
      });
    });
  }

  openAddDrawer(components: ComponentInfo[], handlers: AddDrawerHandlers): void {
    this.open(renderAddDrawer(components));
    bindAddDrawer(this.root, components, {
      onWidget: (component) => {
        this.close();
        window.setTimeout(() => handlers.onWidget(component), 0);
      },
      onApp: (component) => {
        this.close();
        window.setTimeout(() => handlers.onApp(component), 0);
      },
      onAction: (component) => {
        this.close();
        window.setTimeout(() => handlers.onAction(component), 0);
      },
    });
  }

  openWidgetSettings(
    widgetName: string,
    settings: WidgetSetting[],
    config: Record<string, unknown>,
    onSave: (next: Record<string, unknown>) => Promise<void>,
  ): void {
    this.open(`
      <div class="modal-backdrop">
        <div class="modal-card modal-widget-settings">
          <div class="modal-header">
            <h2></h2>
            <button type="button" class="taskbar-btn modal-close-btn" data-modal-close title="Close">
              ${icon(icons.close)}
            </button>
          </div>
          <form id="widget-settings-form" class="modal-body">
            <div class="widget-settings-form">
              ${renderWidgetSettingsForm(settings, config)}
            </div>
          </form>
          <div class="modal-footer">
            <button type="button" class="modal-btn" data-modal-close>Cancel</button>
            <button type="submit" form="widget-settings-form" class="modal-btn primary">Save</button>
          </div>
        </div>
      </div>
    `);

    this.root.querySelector('h2')!.textContent = widgetName;
    const form = this.root.querySelector('#widget-settings-form') as HTMLFormElement | null;
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const next = readWidgetSettingsForm(form, settings, config);
      void onSave(next).then(() => this.close());
    });
  }
}
