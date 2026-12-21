import type { ComponentInfo, PlatformInfo, SystemConfig } from './types';
import { accentColor, shellSSE } from './api';
import { widgetQuery } from './geometry';

let active: { frame: HTMLIFrameElement; onClose?: () => void } | null = null;

function onMessage(event: MessageEvent): void {
  if (active && event.source === active.frame.contentWindow &&
      event.origin === location.origin && event.data?.type === 'CLOSE_APP') {
    closeAppOverlay();
  }
}

export function openAppOverlay(
  component: ComponentInfo,
  config: SystemConfig,
  platform: PlatformInfo,
  onClose?: () => void,
): void {
  closeAppOverlay();

  const instanceId = `app_${Date.now()}`;
  const src = `${component.entry_url}?${widgetQuery(config, instanceId, platform)}`;

  const overlay = document.createElement('div');
  overlay.className = 'app-overlay';
  const iframe = document.createElement('iframe');
  iframe.className = 'app-overlay-frame';
  iframe.title = component.name;
  iframe.src = src;
  active = { frame: iframe, onClose };
  window.addEventListener('message', onMessage);
  iframe.addEventListener('load', () => {
    if (active?.frame !== iframe) return;
    shellSSE.registerIframe(iframe);
    iframe.contentWindow?.postMessage(
      { type: 'OS_THEME_UPDATE', theme: config.theme, accent: accentColor(config) },
      location.origin,
    );
  });
  overlay.appendChild(iframe);
  document.body.appendChild(overlay);
  document.body.classList.add('app-open');
}

export function closeAppOverlay(): void {
  if (!active) return;
  const { frame, onClose } = active;
  active = null;
  window.removeEventListener('message', onMessage);
  shellSSE.unregisterIframe(frame);
  frame.parentElement?.remove();
  document.body.classList.remove('app-open');
  onClose?.();
}

export function isAppOverlayOpen(): boolean {
  return active !== null;
}
