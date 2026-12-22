import { fetchConfig, shellSSE } from './api';
import type { SystemConfig } from './types';

type IdleSettings = Pick<SystemConfig, 'displayDimSeconds' | 'displaySleepSeconds' | 'displayDimPercent'>;

export function startDisplayIdle(config: SystemConfig): (settings: IdleSettings) => void {
  const local = location.hostname === '127.0.0.1';
  const shield = document.createElement('dialog');
  shield.id = 'display-idle';
  shield.setAttribute('aria-label', 'Tap to wake the display');
  shield.addEventListener('cancel', event => event.preventDefault());
  document.body.append(shield);

  let dimTimer = 0;
  let sleepTimer = 0;
  let releaseTimer = 0;
  let lease = 0;
  let waking = false;
  let hardwareSleep = false;
  let lastInput = 0;
  let pending = Promise.resolve(false);

  // Serialize even a tap arriving while the sleep command is still in flight.
  function panel(action: 'sleep' | 'renew' | 'wake'): Promise<boolean> {
    if (!local) return Promise.resolve(false);
    pending = pending.then(async () => {
      try {
        const response = await fetch('/api/system/display/idle', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }), signal: AbortSignal.timeout(15000),
        });
        return response.ok && (await response.json()).ok;
      } catch {
        return false;
      }
    });
    return pending;
  }

  function cover(state: 'dim' | 'sleep'): void {
    shield.dataset.state = state;
    shield.style.opacity = state === 'sleep' ? '1' : String(1 - config.displayDimPercent / 100);
    if (!shield.open) shield.showModal();
    if (state === 'sleep' && local) {
      void panel('sleep').then(ok => {
        hardwareSleep = ok;
        if (!ok || shield.dataset.state !== 'sleep') return;
        lease = window.setInterval(() => {
          void panel('renew').then(renewed => {
            if (!renewed) window.clearInterval(lease);
          });
        }, 15000);
      });
    }
  }

  function arm(): void {
    window.clearTimeout(dimTimer);
    window.clearTimeout(sleepTimer);
    lastInput = performance.now();
    if (config.displayDimSeconds) {
      dimTimer = window.setTimeout(() => cover('dim'), config.displayDimSeconds * 1000);
    }
    if (config.displaySleepSeconds) {
      sleepTimer = window.setTimeout(() => cover('sleep'), config.displaySleepSeconds * 1000);
    }
  }

  function release(): void {
    window.clearTimeout(releaseTimer);
    // Keep the modal intercepting pointer-up, compatibility clicks and repeated taps.
    releaseTimer = window.setTimeout(() => {
      shield.close();
      delete shield.dataset.state;
      arm();
    }, 350);
  }

  async function wake(): Promise<void> {
    if (waking) return;
    if (shield.dataset.state === 'waking') return release();
    window.clearTimeout(dimTimer);
    window.clearTimeout(sleepTimer);
    window.clearInterval(lease);
    const sleeping = shield.dataset.state === 'sleep';
    waking = true;
    shield.dataset.state = 'waking';
    shield.style.opacity = '0';
    if (sleeping && local) {
      // Keep input shielded during retries if the panel is slow to answer.
      // After a confirmed hardware sleep, never expose controls on a dark panel.
      while (!(await panel('wake')) && hardwareSleep) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
      }
      hardwareSleep = false;
    }
    waking = false;
    release();
  }

  function input(event: Event): void {
    if (!event.isTrusted) return;
    if (shield.open) {
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      if (event.type !== 'pointermove' && event.type !== 'contextmenu') void wake();
    } else if (event.type !== 'pointermove' || performance.now() - lastInput >= 250) {
      arm();
    }
  }

  function watch(doc: Document): void {
    for (const type of ['pointerdown', 'pointerup', 'pointermove', 'wheel', 'keydown', 'click', 'contextmenu']) {
      doc.addEventListener(type, input, { capture: true, passive: false });
    }
  }
  watch(document);
  // Input inside same-origin widgets and fullscreen apps does not bubble to the shell.
  document.addEventListener('load', event => {
    const frame = event.target;
    if (frame instanceof HTMLIFrameElement && frame.contentDocument) watch(frame.contentDocument);
  }, true);

  function update(settings: IdleSettings): void {
    if (settings.displayDimSeconds === config.displayDimSeconds &&
        settings.displaySleepSeconds === config.displaySleepSeconds &&
        settings.displayDimPercent === config.displayDimPercent) return;
    config.displayDimSeconds = settings.displayDimSeconds;
    config.displaySleepSeconds = settings.displaySleepSeconds;
    config.displayDimPercent = settings.displayDimPercent;
    if (shield.open) void wake();
    else arm();
  }

  shellSSE.onMessage(message => {
    if (message.channel === 'system.idle') update(message.data as IdleSettings);
  });
  document.addEventListener('homelabos:sse-status', () => {
    if (shellSSE.isConnected()) void fetchConfig().then(update).catch(() => {});
  });
  void panel('wake');
  arm();
  return update;
}
