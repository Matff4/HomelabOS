import type { ComponentInfo } from './types';

export interface ActionResult {
  ok?: boolean;
  state?: string;
  active?: boolean;
}

function actionPath(component: ComponentInfo): string {
  return `/api/plugins/${encodeURIComponent(component.plugin_id)}/action/${encodeURIComponent(component.id)}`;
}

async function postAction(path: string, data: object): Promise<Response> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === 'string' ? body.detail : 'Action failed');
  }
  return response;
}

export async function prepareAction(component: ComponentInfo): Promise<{message: string; token: string}> {
  return (await postAction(actionPath(component) + '/prepare', {})).json();
}

export async function invokePluginAction(component: ComponentInfo, token?: string): Promise<ActionResult> {
  const mode = component.action_mode ?? 'momentary';
  if (mode === 'confirm' && !token) throw new Error('Confirmation required');
  return (await postAction(actionPath(component), {mode, token})).json();
}

export async function fetchActionActive(component: ComponentInfo): Promise<boolean> {
  if (component.action_mode !== 'toggle') return false;
  try {
    const res = await fetch(
      `/api/plugins/${encodeURIComponent(component.plugin_id)}/action/${encodeURIComponent(component.id)}/state`,
    );
    if (!res.ok) return false;
    const body = (await res.json()) as { active?: boolean };
    return Boolean(body.active);
  } catch {
    return false;
  }
}
