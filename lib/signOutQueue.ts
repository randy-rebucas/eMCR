import * as SecureStore from 'expo-secure-store';
import { apiFetch, ApiError, AUTH_ENDPOINTS, query } from './api';
import { getOrCreateDeviceId, getSession } from './storage';

/**
 * A sign-out the server couldn't be told about (offline, maintenance): the session's refresh token
 * is kept here just to have the server revoke it, and is deleted as soon as the server answers.
 * Nothing reads it as a session. It is dropped unsent after `MAX_AGE_MS`, so a phone that stays
 * offline doesn't carry it around for the token's full 60 days.
 */

const KEY = 'pending_sign_outs';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** More than one only when several people signed out on this phone during one outage. */
const MAX_PENDING = 3;

interface PendingSignOut {
  refreshToken: string;
  /** Epoch ms. */
  at: number;
}

// One at a time, so a sign-out being added can't be lost to one being sent.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

async function read(): Promise<PendingSignOut[]> {
  const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as PendingSignOut[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function write(items: PendingSignOut[]): Promise<void> {
  if (items.length) await SecureStore.setItemAsync(KEY, JSON.stringify(items), OPTIONS);
  else await SecureStore.deleteItemAsync(KEY, OPTIONS);
}

/** Whether a failed sign-out call is worth sending again (the server never got to decide). */
export function shouldRetrySignOut(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status === 429 || error.status >= 500;
}

/** Keep this session's refresh token until the server has revoked it. Never rejects. */
export function queueServerSignOut(refreshToken: string): Promise<void> {
  return serial(async () => {
    const items = (await read()).filter((i) => i.refreshToken !== refreshToken);
    await write([...items, { refreshToken, at: Date.now() }].slice(-MAX_PENDING));
  }).catch(() => {});
}

/** Send what is waiting. Safe to call often; never rejects. */
export function flushServerSignOuts(): Promise<void> {
  return serial(async () => {
    for (const item of await read()) {
      const age = Date.now() - item.at;
      const fresh = age >= 0 && age < MAX_AGE_MS;
      if (fresh && !(await send(item.refreshToken))) continue;
      await write((await read()).filter((i) => i.refreshToken !== item.refreshToken));
    }
  }).catch(() => {});
}

/** Resolves once nothing is being sent. Never rejects. */
export function serverSignOutsSettled(): Promise<void> {
  return serial(async () => {}).catch(() => {});
}

/** True when the server answered (revoked, or it no longer knows the token). */
async function send(refreshToken: string): Promise<boolean> {
  // `deviceId` also drops this phone's push registration. Not once someone is signed in again: it
  // may be the same patient, whose new registration has the same device id.
  const deviceId = (await getSession()) ? undefined : await getOrCreateDeviceId();
  try {
    await apiFetch(AUTH_ENDPOINTS.session + query({ deviceId }), { method: 'DELETE', auth: false, body: { refreshToken } });
    return true;
  } catch (error) {
    return !shouldRetrySignOut(error);
  }
}
