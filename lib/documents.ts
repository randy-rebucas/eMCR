import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import {
  ApiError,
  authHeaders,
  getAccessToken,
  recoverFromUnauthorized,
  reportActivationRequired,
  apiRequest,
} from './api';
import { API_BASE_URL } from './config';
import { t } from './i18n';
import { PatientDocument } from './types';

/**
 * Patient documents are fetched with the Bearer header into the app's cache and
 * handed to the OS share/open sheet. The URL is never given to a browser (it
 * wouldn't send the token). Files are PHI and are stored unencrypted while open, so each file is
 * deleted as soon as the share/open sheet is done with it, and the folder is emptied at launch,
 * before every download, on sign-out and when App Lock locks the app.
 */
function cacheDir(): Directory {
  return new Directory(Paths.cache, 'patient-documents');
}

export function clearDocumentCache(): void {
  try {
    const dir = cacheDir();
    if (dir.exists) dir.delete();
  } catch {
    // Best effort.
  }
}

const MIME: Record<string, { mimeType?: string; UTI?: string }> = {
  pdf: { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' },
  image: { mimeType: 'image/*', UTI: 'public.image' },
};

function safeFileName(doc: PatientDocument): string {
  const base = (doc.filename || doc.title || 'document').replace(/[^\w.\- ]+/g, '_').slice(0, 80);
  const withExt = /\.[a-z0-9]{2,5}$/i.test(base) ? base : doc.documentType === 'pdf' ? `${base}.pdf` : base;
  return `${doc._id}-${withExt}`;
}

function statusOf(error: unknown): number | null {
  const match = /\b(401|402|403|404|410|429|5\d\d)\b/.exec(error instanceof Error ? error.message : String(error));
  return match ? Number(match[1]) : null;
}

/**
 * Give up on a download when nothing has arrived for this long. Not a limit on the whole download:
 * a large file on a slow connection may take as long as it keeps coming. Generous, since the server
 * may first have to make the PDF or fetch the stored file.
 */
const STALL_TIMEOUT_MS = 45_000;

async function download(url: string, target: File, token?: string): Promise<File> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUp: (error: Error) => void = () => {};
  const stalled = new Promise<never>((_, reject) => {
    giveUp = reject;
  });
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      giveUp(new ApiError(t('common.network'), 0, 'NETWORK'));
      controller.abort();
    }, STALL_TIMEOUT_MS);
  };
  arm();
  try {
    return await Promise.race([
      File.downloadFileAsync(url, target, {
        ...(token ? { headers: authHeaders(token) } : {}),
        idempotent: true,
        signal: controller.signal,
        onProgress: arm,
      }),
      stalled,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function openDocument(doc: PatientDocument): Promise<void> {
  clearDocumentCache();
  const dir = cacheDir();
  dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, safeFileName(doc));
  const url = `${API_BASE_URL}/api/patients/me/documents/${encodeURIComponent(doc._id)}?download=true`;

  let token = await getAccessToken();
  let file: File;
  try {
    file = await download(url, target, token);
  } catch (error) {
    const status = statusOf(error);
    if (status === 401) {
      token = await recoverFromUnauthorized(token);
      try {
        file = await download(url, target, token);
      } catch (retryError) {
        throw toApiError(retryError);
      }
    } else {
      throw toApiError(error);
    }
  }

  await share(file, MIME[doc.documentType ?? ''] ?? {}, doc.title);
}

/**
 * Open a PDF from a short-lived signed link (health summary, e-prescription). The link is
 * downloaded into the same cache as documents rather than handed to the browser, so it doesn't
 * land in browser history or the Downloads folder.
 */
export async function openPdfLink(url: string, fileName: string, title: string): Promise<void> {
  clearDocumentCache();
  const dir = cacheDir();
  dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, `${fileName.replace(/[^\w.\- ]+/g, '_').slice(0, 80)}.pdf`);
  let file: File;
  try {
    file = await download(url, target);
  } catch (error) {
    throw toApiError(error);
  }
  await share(file, MIME.pdf, title);
}

async function share(file: File, type: { mimeType?: string; UTI?: string }, title?: string): Promise<void> {
  try {
    if (!(await Sharing.isAvailableAsync())) {
      throw new ApiError(t('documents.notSupported'), 0);
    }
    await Sharing.shareAsync(file.uri, { ...type, dialogTitle: title });
  } finally {
    // iOS resolves once the sheet has closed and any copy is made, so the file can go now. Android
    // can resolve while the viewer app is still reading it through the content URI, so leave it:
    // the folder is emptied at the next launch or download, on sign-out and when App Lock locks.
    if (Platform.OS === 'ios') deleteQuietly(file);
  }
}

function deleteQuietly(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best effort: the folder is emptied again before the next download and on sign-out.
  }
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const status = statusOf(error);
  if (status === 402) {
    reportActivationRequired();
    return new ApiError(t('documents.activationRequired'), 402, 'ACTIVATION_REQUIRED');
  }
  if (status === 403) {
    // The download can't read the JSON code, so a plain API call with the same profile asks
    // again: if the server refuses the family profile (PROFILE_FORBIDDEN) or the account
    // (ACCOUNT_INACTIVE) or wants the temporary password replaced (PASSWORD_CHANGE_REQUIRED), the
    // api layer's own handlers take over from there. No `include=photo`: only the status matters.
    apiRequest('/api/patients/me').catch(() => {});
    return new ApiError(t('documents.downloadFailed'), 403);
  }
  if (status === 404 || status === 410) return new ApiError(t('documents.gone'), status);
  if (status === 401) return new ApiError(t('documents.sessionExpired'), 401);
  if (status === 429) return new ApiError(t('documents.tooMany'), 429);
  // 502/503/504: the server is up but couldn't fetch the stored file. Worth another try.
  if (status === 502 || status === 503 || status === 504) return new ApiError(t('documents.fetchFailed'), status);
  return new ApiError(t('documents.downloadFailed'), status ?? 0);
}
