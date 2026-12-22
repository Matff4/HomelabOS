import type { Modals } from './modals';
import { showToast } from './toast';

interface Device {
  id: string;
  name: string;
  version: string | null;
  online: boolean;
  last_seen: number | null;
  expires: number;
  integrations: string[];
}

async function request(path = '', method = 'GET') {
  const res = await fetch('/api/agents' + path, { method, headers: { 'X-HomelabOS': 'console' } });
  if (res.status === 403) throw Error('Manage agents on the kiosk or through a local SSH tunnel.');
  if (!res.ok) throw Error('Agent service unavailable. Check core logs.');
  return await res.json();
}

export function openAgents(modal: Modals, back: () => void) {
  modal.openShell(`<div class="modal-backdrop">
    <section class="modal-card modal-wide" id="agents">
      <div class="modal-header"><h2>Agents</h2><button class="modal-btn" id="agent-back">Back</button></div>
      <div class="modal-body">
        <p id="agent-status" role="status">Connecting…</p>
        <div id="agent-invite" hidden>
          <p>Paste into <strong>homelabos-agent pair</strong> within five minutes.</p>
          <input readonly aria-label="One-time pairing code" autocomplete="off">
        </div>
        <div id="agent-list"></div>
      </div>
      <div class="modal-footer">
        <button class="modal-btn" id="agent-cancel" hidden>Cancel pairing</button>
        <button class="modal-btn primary" id="agent-create" disabled>Pair agent</button>
      </div>
    </section></div>`);
  const root = modal.querySelector<HTMLElement>('#agents')!;
  const el = (id: string) => root.querySelector<HTMLButtonElement>('#agent-' + id)!;
  const input = root.querySelector('input')!;
  input.onclick = () => input.select();
  el('back').onclick = back;

  function deviceRow(device: Device) {
    const row = document.createElement('div');
    row.className = 'agent-row';
    const details = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = device.name;
    const state = document.createElement('span');
    state.textContent = device.online ? 'Online' : device.last_seen ? 'Offline' : 'No report yet';
    state.className = device.online ? 'agent-online' : '';
    const subtitle = document.createElement('small');
    const seen = device.last_seen ? new Date(device.last_seen * 1000).toLocaleString() : '';
    subtitle.textContent = [device.id.slice(0, 10), device.version && 'v' + device.version,
      device.integrations.join(', ').toUpperCase(), seen && 'Last report ' + seen,
      'Expires ' + new Date(device.expires * 1000).toLocaleDateString()].filter(Boolean).join(' · ');
    details.append(title, state, subtitle);
    const revoke = document.createElement('button');
    revoke.className = 'modal-btn danger';
    revoke.textContent = 'Revoke';
    revoke.onclick = () => modal.confirm('Revoke agent?', 'Disconnect ' + device.name +
      ' and discard its latest report? A new pairing will be required.', async () => {
      await request('/' + device.id, 'DELETE');
      openAgents(modal, back);
      return false;
    });
    row.append(details, revoke);
    return row;
  }

  let serial = 0;
  async function refresh() {
    const current = ++serial;
    try {
      const data = await request();
      if (current !== serial || !root.isConnected) return;
      const devices: Device[] = data.devices;
      el('create').disabled = data.pairing;
      el('cancel').hidden = !data.pairing;
      if (!data.pairing) input.value = '';
      el('invite').hidden = !input.value;
      el('status').textContent = `TLS · TCP ${data.port}   /   ${devices.filter(d => d.online).length} of ${devices.length} online` +
        (data.pairing ? '   /   Waiting for enrollment' : devices.length ? '' : '   /   Pair a collector to begin');
      const list = el('list');
      const key = JSON.stringify(devices);
      if (list.dataset.key !== key) {
        list.dataset.key = key;
        list.replaceChildren(...devices.map(deviceRow));
      }
    } catch (error) {
      el('status').textContent = (error as Error).message;
      el('create').disabled = true;
      el('invite').hidden = true;
    }
  }

  async function invite(create: boolean) {
    serial++;
    el('create').disabled = true;
    try {
      const result = await request('/invite', create ? 'POST' : 'DELETE');
      input.value = result.code ?? '';
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
    await refresh();
  }
  el('create').onclick = () => void invite(true);
  el('cancel').onclick = () => void invite(false);
  void refresh();
  const interval = window.setInterval(() => {
    if (!root.isConnected) window.clearInterval(interval);
    else void refresh();
  }, 3000);
}
