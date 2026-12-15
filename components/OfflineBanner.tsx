import { formatDate, formatTime } from '@/lib/format';
import { useT } from '@/lib/i18n';
import type { OfflineState } from '@/lib/useApiData';
import { Banner } from './ui';

/** "Oct 30, 9:41 AM" for when a saved copy was made. */
export function savedAtLabel(updatedAt: number): string {
  return `${formatDate(updatedAt, { month: 'short', day: 'numeric' })}, ${formatTime(updatedAt)}`;
}

/**
 * Shown above records that come from the device's saved copy because the server couldn't be
 * reached ("Offline") or can't answer right now ("Can't update right now", e.g. maintenance). Pass
 * the hook's `offline` and `updatedAt`; renders nothing when the records are up to date.
 */
export function OfflineBanner({
  offline,
  updatedAt,
  subject,
}: {
  offline: OfflineState;
  updatedAt: number | null;
  /**
   * What is on screen, translated, e.g. t('queue.offlineSubject') → "your last queue position" /
   * "huling puwesto mo sa pila" (Filipino without a leading "ang"). Default: "your records".
   */
  subject?: string;
}) {
  const t = useT();
  if (!offline) return null;
  const what = subject ?? t('common.offline.yourRecords');
  const down = offline === 'unavailable';
  const message = updatedAt
    ? t(down ? 'common.offline.unavailableWhen' : 'common.offline.bannerWhen', { subject: what, when: savedAtLabel(updatedAt) })
    : t(down ? 'common.offline.unavailable' : 'common.offline.banner', { subject: what });
  return <Banner tone="warning" message={message} />;
}
