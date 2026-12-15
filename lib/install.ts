import { Platform } from 'react-native';
import * as Application from 'expo-application';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { tokenClaims } from './api';
import { clearMedicineReminders } from './medicineReminders';
import { OFFLINE_DIR_NAME } from './offlineCache';
import { queueServerSignOut } from './signOutQueue';
import { clearSession, readStoredSession, setAppLockEnabled } from './storage';

/**
 * iOS keeps an app's keychain when the app is deleted, so a reinstall would open on the previous
 * session, with its App Lock setting and saved medicine reminders. (Android deletes SecureStore
 * with the app.) Run once at launch, before anything else reads the keychain.
 *
 * From this version on, every install has a marker file in the app's own storage, which goes with
 * the app, and a twin in the keychain, which doesn't. Twin without file = reinstalled: wipe.
 *
 * Neither = the first launch of this version, where an update from an older version must be told
 * apart from a reinstall over an older version's keychain. An update kept the app's storage, so its
 * session was issued after that storage was created; after a reinstall the session is older than
 * the storage. Whenever that can't be decided clearly, nothing is wiped.
 */

const MARKER_FILE = 'install-marker';
const MARKER_KEY = 'install_marker';
const MARKER_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
/** The session must be older than the install by more than this: the phone's clock may have moved. */
const CLOCK_MARGIN_MS = 24 * 60 * 60 * 1000;

/** Never rejects: a failed check leaves everything as it is and is made again on the next launch. */
export async function prepareInstall(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    const marker = new File(Paths.document, MARKER_FILE);
    const twin = await SecureStore.getItemAsync(MARKER_KEY, MARKER_OPTIONS);
    if (!marker.exists) {
      if (twin !== null || (await sessionPredatesInstall())) await wipeKeychain();
      // After the wipe, so one that was cut short is done again.
      marker.write('1');
    }
    // Only once the file is really there: a twin alone means "reinstalled".
    if (twin === null && marker.exists) await SecureStore.setItemAsync(MARKER_KEY, '1', MARKER_OPTIONS);
  } catch {
    // See above.
  }
}

/** First launch of this version: whether the stored session is from before the app was installed. */
async function sessionPredatesInstall(): Promise<boolean> {
  // Records saved by an earlier version are still here: the storage was kept, so this is an update.
  if (new Directory(Paths.cache, OFFLINE_DIR_NAME).exists) return false;
  const session = await readStoredSession();
  const claims = session ? tokenClaims(session.accessToken) : null;
  const iat = claims?.iat;
  const exp = claims?.exp;
  if (!session || typeof iat !== 'number' || typeof exp !== 'number') return false;
  // When the token was stored, by the phone's own clock (`accessExpiresAt` is set from it), since
  // it is compared with a file date from that clock.
  const storedAt = session.accessExpiresAt ? session.accessExpiresAt - (exp - iat) * 1000 : iat * 1000;
  const installedAt = (await Application.getInstallationTimeAsync()).getTime();
  // A date in the future says the clock was changed: nothing can be told from it.
  if (!Number.isFinite(installedAt) || installedAt > Date.now()) return false;
  return storedAt < installedAt - CLOCK_MARGIN_MS;
}

/** Everything that belongs to a person. The language, tour and device id stay. */
async function wipeKeychain(): Promise<void> {
  const session = await readStoredSession();
  if (session?.refreshToken) await queueServerSignOut(session.refreshToken);
  await clearMedicineReminders();
  await setAppLockEnabled(false);
  await clearSession();
}
