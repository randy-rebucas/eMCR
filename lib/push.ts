import { Platform } from 'react-native';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { ApiError, apiRequest, AUTH_ENDPOINTS } from './api';
import { RefreshTopic } from './events';
import { t } from './i18n';
import { Notifications } from './notifications';
import { serverSignOutsSettled } from './signOutQueue';
import { getOrCreateDeviceId, getSession } from './storage';

Notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

function pushSupported(): boolean {
  return !!Notifications && Device.isDevice && (Platform.OS === 'ios' || Platform.OS === 'android');
}

/**
 * True when the OS hasn't been asked for notification permission yet, so the
 * app should show its own "Stay updated" screen before triggering the prompt.
 */
export async function shouldAskForNotifications(): Promise<boolean> {
  if (!pushSupported() || !Notifications) return false;
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  return status === 'undetermined' && canAskAgain;
}

// ── Sign-out ─────────────────────────────────────────────────────────────────

/** Set while this phone still has to be taken off push after a sign-out. */
const UNREGISTER_PENDING_KEY = 'push_unregister_pending';
/** Registering again waits for a running unregister, but no longer than this. */
const UNREGISTER_WAIT_MS = 15_000;

let unregistering: Promise<void> | null = null;
/** A push token being fetched: an unregister runs after it, or the fetch would undo it. */
let fetchingToken: Promise<unknown> | null = null;

function startUnregister(): Promise<void> {
  if (!unregistering) {
    unregistering = (async () => {
      if (!pushSupported() || !Notifications) return;
      await fetchingToken?.catch(() => {});
      // First, or expo-notifications would link a new device token to the same Expo push token.
      await Notifications.setAutoServerRegistrationEnabledAsync(false);
      await Notifications.unregisterForNotificationsAsync();
      await SecureStore.deleteItemAsync(UNREGISTER_PENDING_KEY);
    })().finally(() => {
      unregistering = null;
    });
  }
  return unregistering;
}

/** Waits for a running unregister, but not for ever. */
function unregisterSettled(): Promise<void> {
  const running = unregistering;
  if (!running) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, UNREGISTER_WAIT_MS);
    running
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

/**
 * Sign-out: this phone's push token stops working, whether or not the server could be told, so the
 * next person to hold the phone doesn't get the patient's alerts. Call once the session is cleared.
 * Runs on in the background: Android asks Google to drop the token, which needs a connection, and
 * `retryPushUnregister` tries again when that failed. Local reminders aren't push. Never rejects.
 */
export async function unregisterPush(): Promise<void> {
  if (!pushSupported()) return;
  await SecureStore.setItemAsync(UNREGISTER_PENDING_KEY, '1').catch(() => {});
  startUnregister().catch(() => {});
}

/** Finish an earlier `unregisterPush`, while nobody is signed in. Never rejects. */
export async function retryPushUnregister(): Promise<void> {
  try {
    if ((await SecureStore.getItemAsync(UNREGISTER_PENDING_KEY)) === null || (await getSession())) return;
    await startUnregister();
  } catch {
    // Tried again later.
  }
}

/**
 * Obtains an Expo push token when permission allows and registers this device
 * with the devices endpoint. With `prompt` (the default) it asks for permission
 * first if the OS hasn't been asked yet; `prompt: false` never shows the OS
 * dialog. Call after sign-in and whenever the push token changes. Silently
 * no-ops on simulators/emulators and on web, where push tokens aren't available.
 */
export async function registerForPushNotifications({ prompt = true }: { prompt?: boolean } = {}): Promise<void> {
  if (!pushSupported() || !Notifications) return;

  // Signed in again: what an earlier sign-out left to do must not undo this registration.
  await Promise.all([serverSignOutsSettled(), unregisterSettled()]);
  if (!(await getSession())) return;
  await SecureStore.deleteItemAsync(UNREGISTER_PENDING_KEY).catch(() => {});

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: t('patient.notifSettings.channelDefault'),
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted' && prompt) {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  const deviceId = await getOrCreateDeviceId();
  // The permission prompt can stay up for long: signed out meanwhile, the phone stays unregistered.
  if (!(await getSession())) return;
  let pushToken: string | undefined;
  if (finalStatus === 'granted') {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    try {
      // Throws without an EAS projectId (run `eas init`) or when the push service is unreachable.
      const fetching = Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
      fetchingToken = fetching;
      pushToken = (await fetching.finally(() => {
        if (fetchingToken === fetching) fetchingToken = null;
      })).data;
    } catch (error) {
      // Logged in release too: a release build without google-services.json (Android) or a push
      // entitlement (iOS) fails here, and staying silent hid that pushes never arrive.
      console.warn('[push] Could not get an Expo push token; registering device without one.', error);
    }
  }

  // Registered even without a push token so the backend knows the device for sign-out.
  await apiRequest(AUTH_ENDPOINTS.devices, {
    method: 'POST',
    body: {
      deviceId,
      platform: Platform.OS,
      pushToken,
      appVersion: Constants.expoConfig?.version,
    },
  });
}

/**
 * The OS notification permission for this app: 'unavailable' where push can't work at all
 * (Expo Go on Android, simulators, web), otherwise the OS status.
 */
export type PushPermission = 'unavailable' | 'granted' | 'denied' | 'undetermined';

export async function getPushPermission(): Promise<PushPermission> {
  if (!pushSupported() || !Notifications) return 'unavailable';
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  // Asked once and refused: only the phone's Settings app can turn it back on.
  return status === 'undetermined' && canAskAgain ? 'undetermined' : 'denied';
}

/** Push categories the patient can mute on this device (server: MobileDevice.pushPrefs). */
export type PushCategory =
  | 'appointments'
  | 'labResults'
  | 'queue'
  | 'messages'
  | 'billing'
  | 'prescriptions'
  | 'followUps';
export type PushPrefs = Record<PushCategory, boolean>;

const PREFS_ENDPOINT = `${AUTH_ENDPOINTS.devices}/preferences`;

/** A category the server didn't report (an older server) is on, as it is at send time. */
function withDefaults(prefs: Partial<PushPrefs>): PushPrefs {
  return {
    appointments: true,
    labResults: true,
    queue: true,
    messages: true,
    billing: true,
    prescriptions: true,
    followUps: true,
    ...prefs,
  };
}

/** This device's push categories. Registers the device first if the server doesn't know it yet. */
export async function getPushPrefs(): Promise<PushPrefs> {
  const deviceId = await getOrCreateDeviceId();
  const load = () =>
    apiRequest<Partial<PushPrefs>>(`${PREFS_ENDPOINT}?deviceId=${encodeURIComponent(deviceId)}`, { profile: false }).then(
      withDefaults
    );
  try {
    return await load();
  } catch (err) {
    if (!(err instanceof ApiError && err.code === 'DEVICE_NOT_FOUND')) throw err;
    await registerForPushNotifications({ prompt: false });
    return load();
  }
}

/** Turn categories on or off for this device. Returns the full set as saved. */
export async function updatePushPrefs(changes: Partial<PushPrefs>): Promise<PushPrefs> {
  const deviceId = await getOrCreateDeviceId();
  return apiRequest<Partial<PushPrefs>>(PREFS_ENDPOINT, {
    method: 'PATCH',
    body: { deviceId, ...changes },
    profile: false,
  }).then(withDefaults);
}

/** Re-register when the OS rotates the push token. Returns an unsubscribe function. */
export function watchPushToken(): () => void {
  if (!Notifications) return () => {};
  const subscription = Notifications.addPushTokenListener(() => {
    registerForPushNotifications({ prompt: false }).catch(() => {});
  });
  return () => subscription.remove();
}

export interface NotificationRoute {
  /** Screen to open, or null to stay where the user is. */
  href: string | null;
  /** Data to refetch. */
  topics: RefreshTopic[];
}

/**
 * Where a tapped push should take the user. Patient payloads carry `data.tag`
 * (`appointment-confirm-<id>`, `appointment-reminder-<id>`, `lab-result-<id>`, `queue-<id>`,
 * `message-<id>`, `invoice-<id>`, `prescription-refill-<id>`, `followup-<visitId>`) and sometimes
 * a web `data.url`, which is ignored. `data.screen: "activate"` opens the activation screen.
 * Local medicine reminders (lib/medicineReminders.ts) carry `medicine-reminder-<HH:mm>` and `data.slot`.
 */
export function routeForNotification(data: Record<string, unknown> | undefined): NotificationRoute {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  // eMCR activation and renewal reminders (`data.screen: "activate"`, tag `emcr-renewal-…`).
  if (str(data?.screen) === 'activate' || str(data?.tag)?.startsWith('emcr-renewal-')) {
    return { href: '/patient/activate', topics: ['activation'] };
  }

  const tag = str(data?.tag) ?? '';
  const idAfter = (prefix: string) => (tag.startsWith(prefix) ? tag.slice(prefix.length) || null : null);

  if (tag.startsWith('appointment-')) {
    const id = idAfter('appointment-confirm-') ?? idAfter('appointment-reminder-') ?? idAfter('appointment-waitlist-');
    return {
      href: id ? `/patient/appointments/${id}` : '/patient/appointments',
      topics: ['appointments', 'notifications'],
    };
  }
  // Follow-up visit reminders open the booked follow-up (`data.appointmentId`), else Book.
  if (tag.startsWith('followup-')) {
    const appointmentId = str(data?.appointmentId);
    return {
      href: appointmentId ? `/patient/appointments/${appointmentId}` : '/patient/appointments/book',
      topics: ['appointments'],
    };
  }
  if (tag.startsWith('invoice-')) {
    const id = idAfter('invoice-');
    return { href: id ? `/patient/invoices/${id}` : '/patient/invoices', topics: ['invoices'] };
  }
  if (tag.startsWith('prescription-')) {
    const id = idAfter('prescription-refill-');
    return { href: id ? `/patient/prescriptions/${id}` : '/patient/prescriptions', topics: ['prescriptions'] };
  }
  if (tag.startsWith('lab-result-')) {
    const id = idAfter('lab-result-');
    return { href: id ? `/patient/results/${id}` : '/patient/results', topics: ['lab-results', 'notifications'] };
  }
  if (tag.startsWith('message-')) {
    return { href: '/patient/notifications', topics: ['notifications'] };
  }
  if (tag.startsWith('medicine-reminder')) {
    const slot = str(data?.slot);
    return { href: slot ? `/patient/medicines?slot=${encodeURIComponent(slot)}` : '/patient/medicines', topics: [] };
  }
  if (tag.startsWith('queue-')) {
    return { href: '/patient/queue', topics: ['queue'] };
  }
  return { href: null, topics: ['notifications', 'appointments', 'lab-results', 'queue', 'invoices', 'prescriptions'] };
}
