import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { getCalendars } from 'expo-localization';
import * as SecureStore from 'expo-secure-store';
import { ApiError, apiFetch, ListEnvelope } from './api';
import { useRefreshOn } from './events';
import { Notifications } from './notifications';
import { getSession } from './storage';
import { isCurrent, isOpenForReminders } from './prescriptions';
import { clinicEpoch, clinicYmd, formatDate, toYmd } from './format';
import { Medication, Prescription } from './types';
import { PlainKey, possessiveName, t, useLanguage } from './i18n';

/**
 * Medicine reminders, scheduled on this phone only (no server sync).
 *
 * The schedule is kept per family profile in SecureStore (medicine names are PHI), in a compact
 * form. Notifications are one per profile, time of day and date, never one per dose, and their text
 * never names a medicine. They are scheduled a limited number of days ahead and topped up whenever
 * the app is opened, so reminders for a prescription the clinic stopped end by themselves. Times
 * are the phone's local wall clock.
 */

// ── Frequency → suggested times ──────────────────────────────────────────────

export type TimeSuggestion =
  | { kind: 'times'; times: string[]; basis: PlainKey }
  | { kind: 'prn' }
  | { kind: 'unknown' };

/**
 * `count` = doses a day. Within one count, interval patterns ("every 8 hours") come first so they
 * win over the plain count ("TID"). `weak` patterns (plain "daily") give way to any other match,
 * so "twice daily" is twice, not once.
 */
const PATTERNS: { count: number; times: string[]; basis: PlainKey; re: RegExp; weak?: boolean }[] = [
  {
    count: 1,
    times: ['08:00'],
    basis: 'medicines.basis.onceADay',
    weak: true,
    re: /\b(od|qd|q24h|once (a |per |each )?day|once daily|daily|every ?day|every 24 hours|1x( a| per)? day|isang beses( sa isang)? araw|minsan sa isang araw|araw[- ]araw|kada araw)\b/,
  },
  { count: 1, times: ['08:00'], basis: 'medicines.basis.everyMorning', re: /\b(qam|every morning|tuwing umaga)\b/ },
  { count: 1, times: ['21:00'], basis: 'medicines.basis.atBedtime', re: /\b(hs|qhs|at bedtime|before bed(time)?|bago matulog)\b/ },
  {
    count: 2,
    times: ['08:00', '20:00'],
    basis: 'medicines.basis.twiceADay',
    re: /\b(bid|q12h?|twice (a |per |each )?day|twice daily|2x( a| per)? day|every 12 hours|(tuwing|kada) 12 oras|dalawang beses|2 beses|umaga at gabi)\b/,
  },
  { count: 3, times: ['06:00', '14:00', '22:00'], basis: 'medicines.basis.every8Hours', re: /\b(q8h?|every 8 hours|(tuwing|kada) 8 oras)\b/ },
  {
    count: 3,
    times: ['08:00', '14:00', '20:00'],
    basis: 'medicines.basis.threeTimesADay',
    re: /\b(tid|thrice (a |per )?day|thrice daily|three times (a |per |each )?day|three times daily|3x( a| per)? day|tatlong beses|3 beses)\b/,
  },
  {
    count: 4,
    times: ['00:00', '06:00', '12:00', '18:00'],
    basis: 'medicines.basis.every6Hours',
    re: /\b(q6h?|every 6 hours|(tuwing|kada) 6 oras)\b/,
  },
  {
    count: 4,
    times: ['08:00', '12:00', '16:00', '20:00'],
    basis: 'medicines.basis.fourTimesADay',
    re: /\b(qid|four times (a |per |each )?day|four times daily|4x( a| per)? day|apat na beses|4 beses)\b/,
  },
];

const PRN = /\b(prn|as needed|when needed|if needed|as required|sos|kung kailangan|kapag kailangan|pag kailangan|kung masakit|kapag masakit)\b/;

/**
 * Times suggested by a free-text frequency, only when it's unambiguous (every match agrees on
 * how many doses a day). "As needed" never gets a reminder by default. The patient always confirms.
 */
export function suggestTimes(frequency: string | undefined): TimeSuggestion {
  const text = (frequency ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  if (!text) return { kind: 'unknown' };
  if (PRN.test(text)) return { kind: 'prn' };
  let hits = PATTERNS.filter((p) => p.re.test(text));
  if (hits.some((h) => !h.weak)) hits = hits.filter((h) => !h.weak);
  // Morning and bedtime are both once a day but different times: still ambiguous.
  const distinct = new Set(hits.map((h) => (h.count === 1 ? h.times.join(',') : String(h.count))));
  if (distinct.size !== 1) return { kind: 'unknown' };
  return { kind: 'times', times: hits[0].times, basis: hits[0].basis };
}

// ── Time helpers ─────────────────────────────────────────────────────────────

/** "HH:mm" → minutes after midnight. */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function fromMinutes(total: number): string {
  const t = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** "08:00" → "8:00 AM". */
export function formatSlot(hhmm: string): string {
  const mins = toMinutes(hhmm);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function sortTimes(times: string[]): string[] {
  return [...new Set(times)].sort((a, b) => toMinutes(a) - toMinutes(b));
}

// ── Stored schedule ──────────────────────────────────────────────────────────

/** A medicine with reminders on. `key` = `<prescriptionId>.<index>`. */
export interface ReminderMed {
  key: string;
  name: string;
  times: string[];
  /** Epoch ms when the course ends (exclusive), or null when the duration isn't known. */
  end: number | null;
}

export interface ProfileSchedule {
  /** First name for a family member's reminders; null for the signed-in person. */
  who: string | null;
  meds: ReminderMed[];
  /** Doses marked taken today (`<key>@HH:mm`), for `day` (device-local YYYY-MM-DD). */
  taken: { day: string; keys: string[] };
}

/** Compact JSON stored per profile: { w, m: [[key, name, "0800,2000", end|0]], d, t }. */
interface Compact {
  w?: string;
  m: [string, string, string, number][];
  d?: string;
  t?: string[];
}

const INDEX_KEY = 'medrem_index';
const MAX_MEDS = 20;
const MAX_TIMES = 6;
const ID_PREFIX = 'medrem-';
const CHANNEL_ID = 'medicine-reminders';
/**
 * Most notifications scheduled at once. iOS keeps only 64 pending ones per app; leave headroom.
 * Android allows 500 alarms per app; this keeps rescheduling quick.
 */
const NOTIFICATION_BUDGET = Platform.OS === 'ios' ? 60 : 120;
/** How many days ahead reminders are scheduled at most; opening the app extends them again. */
const MAX_DAYS_AHEAD = 30;
/**
 * With so many reminder times that each would get fewer days than this, a time repeats daily
 * instead (until the app next syncs): reminders that stop after a day or two would be worse.
 */
const MIN_DAYS_AHEAD = 3;
const DAY = 24 * 60 * 60 * 1000;

const safeId = (id: string) => id.replace(/[^\w.-]/g, '');
const profileKey = (profileId: string) => `medrem_p_${safeId(profileId)}`;

interface Index {
  /** The signed-in account the schedules belong to. */
  owner: string;
  profiles: string[];
}

async function readIndex(): Promise<Index | null> {
  try {
    const raw = await SecureStore.getItemAsync(INDEX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Index;
    return parsed && Array.isArray(parsed.profiles) ? parsed : null;
  } catch {
    return null;
  }
}

async function writeIndex(index: Index): Promise<void> {
  await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(index));
}

const emptySchedule = (): ProfileSchedule => ({ who: null, meds: [], taken: { day: toYmd(new Date()), keys: [] } });

export async function loadSchedule(profileId: string): Promise<ProfileSchedule> {
  try {
    const raw = await SecureStore.getItemAsync(profileKey(profileId));
    if (!raw) return emptySchedule();
    const c = JSON.parse(raw) as Compact;
    const today = toYmd(new Date());
    return {
      who: c.w ?? null,
      meds: (c.m ?? []).map(([key, name, times, end]) => ({
        key,
        name,
        times: times ? times.split(',').map((t) => `${t.slice(0, 2)}:${t.slice(2)}`) : [],
        end: end || null,
      })),
      taken: { day: today, keys: c.d === today ? c.t ?? [] : [] },
    };
  } catch {
    return emptySchedule();
  }
}

async function saveSchedule(owner: string, profileId: string, schedule: ProfileSchedule): Promise<void> {
  const meds = schedule.meds.filter((m) => m.times.length).slice(0, MAX_MEDS);
  const index = (await readIndex()) ?? { owner, profiles: [] };
  const key = profileKey(profileId);
  if (!meds.length) {
    await SecureStore.deleteItemAsync(key);
    index.profiles = index.profiles.filter((p) => p !== profileId);
  } else {
    const compact: Compact = {
      m: meds.map((m) => [m.key, m.name, m.times.map((t) => t.replace(':', '')).join(','), m.end ?? 0]),
    };
    if (schedule.who) compact.w = schedule.who;
    if (schedule.taken.keys.length) {
      compact.d = schedule.taken.day;
      compact.t = schedule.taken.keys;
    }
    await SecureStore.setItemAsync(key, JSON.stringify(compact));
    if (!index.profiles.includes(profileId)) index.profiles.push(profileId);
  }
  index.owner = owner;
  await writeIndex(index);
}

// ── Medicines on current prescriptions ───────────────────────────────────────

export interface ActiveMedicine {
  key: string;
  prescription: Prescription;
  med: Medication;
  /** Epoch ms when this medicine's course ends (exclusive), or null. */
  end: number | null;
}

/**
 * Midnight at the clinic (Asia/Manila) after the last day of the course. Days are counted from
 * the clinic calendar day the prescription was issued, the same way `courseDay` counts them, so
 * "Day 7 of 7" and the last reminder fall on the same day wherever the phone is.
 */
export function courseEndFor(p: Prescription, med: Medication): number | null {
  if (!med.durationDays || med.durationDays <= 0) return null;
  const start = new Date(p.issuedAt ?? p.createdAt);
  if (isNaN(start.getTime())) return null;
  const startDay = Date.parse(`${clinicYmd(start)}T00:00:00Z`);
  const endYmd = new Date(startDay + med.durationDays * DAY).toISOString().slice(0, 10);
  const end = clinicEpoch(endYmd);
  return isNaN(end) ? null : end;
}

/**
 * Every medicine on a current prescription whose course hasn't ended. Medicines in `withReminders`
 * (keys that already have reminders) also stay while their prescription is open for reminders:
 * a maintenance prescription without durations leaves the "current" list after 30 days, but its
 * reminders keep going until the clinic closes it.
 */
export function activeMedicines(
  prescriptions: Prescription[],
  now = Date.now(),
  withReminders?: ReadonlySet<string>
): ActiveMedicine[] {
  const out: ActiveMedicine[] = [];
  for (const p of prescriptions) {
    const current = isCurrent(p);
    if (!current && !(withReminders?.size && isOpenForReminders(p))) continue;
    (p.medications ?? []).forEach((med, i) => {
      if (!med?.name) return;
      const key = `${p._id}.${i}`;
      if (!current && !withReminders?.has(key)) return;
      const end = courseEndFor(p, med);
      if (end !== null && end <= now) return;
      out.push({ key, prescription: p, med, end });
    });
  }
  return out;
}

/** The keys of a schedule's medicines, for `activeMedicines(…, withReminders)`. */
export function reminderKeys(schedule: ProfileSchedule | null | undefined): Set<string> {
  return new Set((schedule?.meds ?? []).map((m) => m.key));
}

/** The server's largest page (GET /api/patients/me/prescriptions, newest first). */
const PRESCRIPTIONS_PAGE_SIZE = 50;
/** Background sync reads at most this many pages per profile. */
const MAX_PRESCRIPTION_PAGES = 10;
const PRESCRIPTIONS_PATH = `/api/patients/me/prescriptions?limit=${PRESCRIPTIONS_PAGE_SIZE}`;
export { PRESCRIPTIONS_PATH as MEDICINE_PRESCRIPTIONS_PATH };

/** The prescription id of a reminder key (`<prescriptionId>.<index>`). */
const prescriptionOf = (key: string) => key.slice(0, key.lastIndexOf('.'));

/**
 * Drops medicines that are no longer on a current prescription (stopped, cancelled, course
 * over, or edited to a different medicine) and refreshes course ends. Returns the new schedule.
 * `fetched` is the prescriptions it was checked against; unless `complete` (every prescription
 * was fetched), a medicine whose prescription isn't among them is kept as it is: an older
 * maintenance prescription past the newest page is not a stopped one.
 */
function reconcile(
  schedule: ProfileSchedule,
  active: ActiveMedicine[],
  fetched: Prescription[],
  complete: boolean
): ProfileSchedule {
  const byKey = new Map(active.map((a) => [a.key, a]));
  const seen = new Set(fetched.map((p) => p._id));
  const meds = schedule.meds.flatMap((m) => {
    const a = byKey.get(m.key);
    if (!a && !complete && !seen.has(prescriptionOf(m.key))) return [m];
    if (!a || a.med.name !== m.name) return [];
    return [{ ...m, end: a.end }];
  });
  const keys = new Set(meds.map((m) => m.key));
  return { ...schedule, meds, taken: { ...schedule.taken, keys: schedule.taken.keys.filter((k) => keys.has(k.split('@')[0])) } };
}

// ── Notification permission ──────────────────────────────────────────────────

export type ReminderPermission = 'unavailable' | 'granted' | 'denied' | 'undetermined';

function localSupported(): boolean {
  return !!Notifications && (Platform.OS === 'ios' || Platform.OS === 'android');
}

export async function getReminderPermission(): Promise<ReminderPermission> {
  if (!localSupported() || !Notifications) return 'unavailable';
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  return status === 'undetermined' && canAskAgain ? 'undetermined' : 'denied';
}

/** Asks the OS when it hasn't been asked yet. */
export async function requestReminderPermission(): Promise<ReminderPermission> {
  const current = await getReminderPermission();
  if (current !== 'undetermined' || !Notifications) return current;
  await Notifications.requestPermissionsAsync();
  return getReminderPermission();
}

/**
 * Android 12+: whether reminders can fire at the exact minute. Without the "Alarms & reminders"
 * permission (denied by default for new installs on Android 14+), Android may deliver them late.
 * Null where it doesn't apply (iOS, older Android, or the check isn't available).
 */
export async function getExactAlarmAllowed(): Promise<boolean | null> {
  if (Platform.OS !== 'android' || !Notifications?.getExactAlarmPermissionsAsync) return null;
  try {
    return (await Notifications.getExactAlarmPermissionsAsync()).granted;
  } catch {
    return null;
  }
}

/**
 * Opens the system "Alarms & reminders" screen for this app. Resolves when the patient comes back;
 * reminders are rescheduled then, so they switch to exact timing. Falls back to the app's settings.
 */
export async function requestExactAlarms(): Promise<boolean | null> {
  if (Platform.OS !== 'android' || !Notifications) return null;
  try {
    const result = await Notifications.requestExactAlarmPermissionsAsync();
    if (result.granted) await rescheduleAll();
    return result.granted;
  } catch {
    return null;
  }
}

// ── Scheduling ───────────────────────────────────────────────────────────────

interface Slot {
  profileId: string;
  who: string | null;
  time: string;
  /** Latest course end among the slot's medicines; null if any runs open-ended. */
  end: number | null;
}

/** The next fire dates (device-local) for a slot, up to its courses' `end` and `MAX_DAYS_AHEAD`. */
function fireDates(time: string, end: number | null, now: number): Date[] {
  const out: Date[] = [];
  const mins = toMinutes(time);
  const d = new Date(now);
  d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  while ((end === null || d.getTime() < end) && out.length < MAX_DAYS_AHEAD) {
    out.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/**
 * Translated when the reminder is scheduled, in the app's language at that moment. `until`: a
 * repeating reminder for courses that end (no room for one-off ones) says when the course ends,
 * since the OS repeats it until the app next syncs, which may be after that day. `last`: the last
 * one scheduled though the medicine goes on asks the patient to open the app, which adds more.
 */
function content(slot: Slot, { until, last = false }: { until?: number; last?: boolean } = {}) {
  const body = slot.who
    ? t('medicines.notify.bodyFor', { whose: possessiveName(slot.who) })
    : t('medicines.notify.body');
  const text =
    until !== undefined
      ? `${body} ${t('medicines.notify.courseUntil', { date: formatDate(new Date(until - 1), { month: 'short', day: 'numeric' }) })}`
      : last
        ? `${body} ${t('medicines.notify.openToContinue')}`
        : body;
  return {
    title: slot.who ? t('medicines.notify.titleFor', { name: slot.who }) : t('medicines.notify.title'),
    body: text,
    data: { tag: `medicine-reminder-${slot.time}`, profileId: slot.profileId, slot: slot.time },
  };
}

async function cancelOurs(): Promise<void> {
  if (!Notifications) return;
  const pending = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    pending
      .filter((n) => n.identifier.startsWith(ID_PREFIX))
      .map((n) => Notifications!.cancelScheduledNotificationAsync(n.identifier).catch(() => {}))
  );
}

let queue: Promise<unknown> = Promise.resolve();
/** Set when the session ends without a sign-out; cleared when that account signs in again. */
let suspended = false;
/** Scheduling runs one at a time so overlapping syncs can't double-schedule. */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

/** The phone's time zone as last scheduled with (`rescheduleNow`), to notice a change on return. */
let scheduledZone: string | null = null;

/** Zone name and current offset, read from the OS (the JS engine may keep the zone it started with). */
function phoneZone(): string {
  let zone: string | null = null;
  try {
    zone = getCalendars()[0]?.timeZone ?? null;
  } catch {
    // The offset alone still notices most changes.
  }
  return `${zone ?? ''}|${new Date().getTimezoneOffset()}`;
}

/**
 * How far this JS engine's local time is off the phone's, in ms (0 except after the time zone
 * changed while the app was running). A `Date` built at `now - skew` reads the phone's wall clock;
 * adding the skew back gives the real moment.
 */
function zoneSkew(now: number): number {
  try {
    const timeZone = getCalendars()[0]?.timeZone;
    if (!timeZone) return 0;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(now));
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour') % 24, part('minute'));
    const phoneOffset = wall - Math.floor(now / 60_000) * 60_000;
    const skew = -new Date(now).getTimezoneOffset() * 60_000 - phoneOffset;
    return Number.isFinite(skew) ? skew : 0;
  } catch {
    return 0;
  }
}

/** Whether the phone moved to another time zone since the reminders were scheduled. */
export function reminderZoneChanged(): boolean {
  return scheduledZone !== null && scheduledZone !== phoneZone();
}

/**
 * Replaces this app's medicine notifications with the stored schedules of every profile.
 * Every slot gets one-off notifications for its next days, up to the end of its courses and
 * `MAX_DAYS_AHEAD`, sharing the budget evenly. The app has no background task to cancel them when
 * the clinic stops a prescription, so this bounds how long they can go on. Every sync (launch,
 * return to the app, prescription refresh) starts the window again from today; the last one
 * scheduled for a medicine that goes on asks the patient to open the app. Only when there are so
 * many times that each would get less than `MIN_DAYS_AHEAD` days does a slot fall back to a daily
 * repeating trigger; for a course that ends its text says the end date, so one that still fires
 * after the course (app not opened since) explains itself.
 */
export function rescheduleAll(): Promise<void> {
  return serial(rescheduleNow);
}

/** `rescheduleAll` without the queue, for tasks already running inside `serial`. */
async function rescheduleNow(): Promise<void> {
  if (!Notifications) return;
  await cancelOurs();
  // After the session ended (suspended, or no stored session), nothing is scheduled again until
  // the same account signs back in: a sync that was already running must not restore them.
  if (suspended || !(await getSession())) return;
  if ((await getReminderPermission()) !== 'granted') return;
  const index = await readIndex();
  if (!index?.profiles.length) return;

  scheduledZone = phoneZone();
  const now = Date.now();
  // Dates below are in the engine's local time; shifted so it reads the phone's wall clock.
  const skew = zoneSkew(now);
  const slots = new Map<string, Slot>();
  for (const profileId of index.profiles) {
    const schedule = await loadSchedule(profileId);
    for (const med of schedule.meds) {
      if (med.end !== null && med.end <= now) continue;
      for (const time of med.times) {
        const id = `${profileId}|${time}`;
        const slot = slots.get(id);
        if (!slot) slots.set(id, { profileId, who: schedule.who, time, end: med.end });
        else slot.end = slot.end === null || med.end === null ? null : Math.max(slot.end, med.end);
      }
    }
  }

  const list = [...slots.values()].slice(0, NOTIFICATION_BUDGET);
  const plans = list
    .map((slot) => ({ slot, dates: fireDates(slot.time, slot.end === null ? null : slot.end - skew, now - skew) as Date[] | null, last: false }))
    .filter((p) => p.dates?.length);
  // Share the budget evenly, shortest first: what a course ending soon doesn't need goes to the rest.
  let spare = NOTIFICATION_BUDGET;
  let left = plans.length;
  for (const plan of [...plans].sort((a, b) => a.dates!.length - b.dates!.length)) {
    const dates = plan.dates!;
    const share = Math.floor(spare / left--);
    if (dates.length > share && share < MIN_DAYS_AHEAD) {
      plan.dates = null;
      spare--;
      continue;
    }
    plan.dates = dates.slice(0, share);
    spare -= plan.dates.length;
    // More doses follow than are scheduled: the last one says so.
    const next = new Date(plan.dates[plan.dates.length - 1]);
    next.setDate(next.getDate() + 1);
    plan.last = plan.slot.end === null || next.getTime() + skew < plan.slot.end;
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: t('medicines.notify.channel'),
      importance: Notifications.AndroidImportance.HIGH,
    });
  }

  const T = Notifications.SchedulableTriggerInputTypes;
  for (const { slot, dates, last } of plans) {
    const base = `${ID_PREFIX}${safeId(slot.profileId)}-${slot.time.replace(':', '')}`;
    const mins = toMinutes(slot.time);
    if (dates) {
      for (const [i, date] of dates.entries()) {
        await Notifications.scheduleNotificationAsync({
          identifier: `${base}-${toYmd(date)}`,
          content: content(slot, { last: last && i === dates.length - 1 }),
          // iOS: calendar parts, not a moment, so the reminder keeps its clock time when the phone
          // changes time zone. Android only has moments; `useMedicineReminderSync` reschedules there.
          trigger:
            Platform.OS === 'ios'
              ? {
                  type: T.CALENDAR,
                  year: date.getFullYear(),
                  month: date.getMonth() + 1,
                  day: date.getDate(),
                  hour: date.getHours(),
                  minute: date.getMinutes(),
                  repeats: false,
                }
              : { type: T.DATE, date: new Date(date.getTime() + skew), channelId: CHANNEL_ID },
        });
      }
    } else {
      await Notifications.scheduleNotificationAsync({
        identifier: base,
        content: content(slot, { until: slot.end ?? undefined }),
        trigger: { type: T.DAILY, hour: Math.floor(mins / 60), minute: mins % 60, channelId: CHANNEL_ID },
      });
    }
  }
}

// ── Public API for the screen ────────────────────────────────────────────────

/**
 * Turn reminders on (with confirmed times) or off (`times: []`) for one medicine. Like every
 * write below, it runs in the scheduling queue, so overlapping saves can't drop each other's edits.
 */
export function setMedicineReminder(
  owner: string,
  profile: { id: string; who: string | null },
  medicine: ActiveMedicine,
  times: string[]
): Promise<ProfileSchedule> {
  return serial(async () => {
    const schedule = await loadSchedule(profile.id);
    const others = schedule.meds.filter((m) => m.key !== medicine.key);
    const clean = sortTimes(times).slice(0, MAX_TIMES);
    const meds = clean.length
      ? [...others, { key: medicine.key, name: medicine.med.name, times: clean, end: medicine.end }]
      : others;
    const next: ProfileSchedule = {
      who: profile.who,
      meds,
      taken: {
        ...schedule.taken,
        keys: clean.length ? schedule.taken.keys : schedule.taken.keys.filter((k) => !k.startsWith(`${medicine.key}@`)),
      },
    };
    await saveSchedule(owner, profile.id, next);
    await rescheduleNow();
    return next;
  });
}

/** Mark (or unmark) today's dose at `time` as taken. Local only. */
export function setDoseTaken(owner: string, profileId: string, key: string, time: string, taken: boolean): Promise<ProfileSchedule> {
  return serial(async () => {
    const schedule = await loadSchedule(profileId);
    const doseKey = `${key}@${time}`;
    const keys = schedule.taken.keys.filter((k) => k !== doseKey);
    if (taken) keys.push(doseKey);
    const next = { ...schedule, taken: { day: toYmd(new Date()), keys } };
    await saveSchedule(owner, profileId, next);
    return next;
  });
}

/**
 * Load, reconcile and save one profile's schedule. Runs inside `serial`. `complete`: the list
 * holds every prescription (see `reconcile`).
 */
async function reconcileProfile(
  owner: string,
  profile: { id: string; who?: string | null },
  prescriptions: Prescription[],
  complete: boolean
): Promise<ProfileSchedule> {
  const schedule = await loadSchedule(profile.id);
  const active = activeMedicines(prescriptions, Date.now(), reminderKeys(schedule));
  const next = {
    ...reconcile(schedule, active, prescriptions, complete),
    who: profile.who === undefined ? schedule.who : profile.who,
  };
  if (schedule.meds.length || next.meds.length) await saveSchedule(owner, profile.id, next);
  return next;
}

/**
 * Re-check one profile's schedule against its prescriptions and reschedule. Medicines that were
 * stopped, cancelled or finished drop out. Returns the reconciled schedule. `who` left undefined
 * keeps the stored name. `prescriptions` is one page (`MEDICINE_PRESCRIPTIONS_PATH`): a full page
 * may not be everything, so then medicines on prescriptions it doesn't include are left alone
 * (the background sync reads every page).
 */
export function syncMedicineReminders(
  owner: string,
  profile: { id: string; who?: string | null },
  prescriptions: Prescription[],
  /** Known to hold every prescription (e.g. from `fetchAllPrescriptions`). */
  knownComplete?: boolean
): Promise<ProfileSchedule> {
  return serial(async () => {
    const complete = knownComplete ?? prescriptions.length < PRESCRIPTIONS_PAGE_SIZE;
    const next = await reconcileProfile(owner, profile, prescriptions, complete);
    await rescheduleNow();
    return next;
  });
}

async function wipeNow(): Promise<void> {
  await cancelOurs().catch(() => {});
  const index = await readIndex();
  for (const profileId of index?.profiles ?? []) {
    await SecureStore.deleteItemAsync(profileKey(profileId)).catch(() => {});
  }
  await SecureStore.deleteItemAsync(INDEX_KEY).catch(() => {});
}

/** Cancels every scheduled medicine reminder and deletes all stored schedules. Call on sign-out. */
export async function clearMedicineReminders(): Promise<void> {
  await serial(wipeNow);
}

/**
 * The session ended without a sign-out (expired, refresh rejected): stop the notifications but
 * keep the saved schedules, so they come back when the same account signs in again.
 */
export async function suspendMedicineReminders(): Promise<void> {
  suspended = true;
  await serial(() => cancelOurs().catch(() => {}));
}

/**
 * After a sign-in as `owner`: schedules saved by a different account are wiped; the same
 * account's schedules (kept by `suspendMedicineReminders`) are scheduled again.
 */
export async function resumeMedicineReminders(owner: string): Promise<void> {
  await serial(async () => {
    suspended = false;
    const index = await readIndex();
    if (!index) return;
    if (index.owner !== owner) {
      await wipeNow();
      return;
    }
    if (index.profiles.length) await rescheduleNow();
  });
}

// ── Today ────────────────────────────────────────────────────────────────────

export type DoseStatus = 'taken' | 'due' | 'missed' | 'upcoming';

/** A dose counts as "due" for this long after its time, then "missed". */
const DUE_WINDOW_MIN = 180;

export function doseStatus(schedule: ProfileSchedule, key: string, time: string, now = new Date()): DoseStatus {
  if (schedule.taken.day === toYmd(now) && schedule.taken.keys.includes(`${key}@${time}`)) return 'taken';
  const diff = now.getHours() * 60 + now.getMinutes() - toMinutes(time);
  if (diff < 0) return 'upcoming';
  return diff <= DUE_WINDOW_MIN ? 'due' : 'missed';
}

// ── Background sync (mounted once in the signed-in area) ─────────────────────

const SYNC_INTERVAL = 6 * 60 * 60 * 1000;

/**
 * Every prescription of one profile, page by page (newest first), up to `MAX_PRESCRIPTION_PAGES`.
 * `complete` is false when it stopped early (the cap, or a server that ignores `page`). Throws when
 * the first page fails; a later page failing returns what was read, incomplete. `profileId` null
 * means the signed-in person (no family-profile header).
 */
export async function fetchAllPrescriptions(profileId: string | null): Promise<{ prescriptions: Prescription[]; complete: boolean }> {
  const byId = new Map<string, Prescription>();
  for (let page = 1; page <= MAX_PRESCRIPTION_PAGES; page++) {
    let envelope: ListEnvelope<Prescription>;
    try {
      envelope = await apiFetch<ListEnvelope<Prescription>>(`${PRESCRIPTIONS_PATH}&page=${page}`, { profileId });
    } catch (error) {
      if (page === 1) throw error;
      return { prescriptions: [...byId.values()], complete: false };
    }
    const data = Array.isArray(envelope?.data) ? envelope.data : [];
    let added = 0;
    for (const p of data) {
      if (p?._id && !byId.has(p._id)) {
        byId.set(p._id, p);
        added++;
      }
    }
    const pagination = envelope?.pagination;
    const totalPages = pagination?.totalPages ?? pagination?.pages;
    const done =
      data.length < PRESCRIPTIONS_PAGE_SIZE ||
      (typeof totalPages === 'number' && page >= totalPages) ||
      (typeof pagination?.total === 'number' && byId.size >= pagination.total);
    if (done) return { prescriptions: [...byId.values()], complete: true };
    // The same page again (a server that ignores `page`): stop, without claiming it's everything.
    if (!added) break;
  }
  return { prescriptions: [...byId.values()], complete: false };
}

/**
 * Reconcile every profile that has reminders with its own prescriptions, then reschedule once.
 * Each request names its profile explicitly (never the app's current one), so switching profile
 * mid-sync can't reconcile one person's schedule against another's prescriptions.
 */
async function syncAllProfiles(owner: string): Promise<void> {
  const index = await readIndex();
  if (index && index.owner !== owner) {
    await clearMedicineReminders();
    return;
  }
  if (!index?.profiles.length) return;
  let failed: unknown = null;
  for (const profileId of [...index.profiles]) {
    let fetched: { prescriptions: Prescription[]; complete: boolean };
    try {
      // The signed-in person's own record goes without the family-profile header.
      fetched = await fetchAllPrescriptions(profileId === owner ? null : profileId);
    } catch (error) {
      // The family member is no longer reachable (unlinked, turned 18): their reminders stop.
      if (error instanceof ApiError && error.status === 403 && error.code === 'PROFILE_FORBIDDEN') {
        fetched = { prescriptions: [], complete: true };
      } else {
        failed = error;
        // Signed out mid-sync (refresh rejected): the remaining profiles would fail the same way.
        if (error instanceof ApiError && error.status === 401) break;
        continue;
      }
    }
    await serial(() => reconcileProfile(owner, { id: profileId }, fetched.prescriptions, fetched.complete));
  }
  // Rolling date triggers forward is cheap and also restores reminders after a sign-in.
  await rescheduleAll();
  if (failed) throw failed;
}

/**
 * Keeps reminders in step without the Medicines screen open: on launch, on return to the app
 * (at most every few hours; at once when the phone's time zone changed), whenever prescriptions
 * refresh, and when the app language changes (the notification text is translated when it is
 * scheduled). Every profile with reminders is
 * reconciled, not only the one on screen. Schedules left by a different account are wiped.
 */
export function useMedicineReminderSync(owner: string | null | undefined) {
  const lastSync = useRef(0);
  const { language } = useLanguage();

  const run = useRef<(force: boolean) => void>(() => {});
  run.current = (force: boolean) => {
    if (!owner) return;
    if (!force && Date.now() - lastSync.current < SYNC_INTERVAL) return;
    lastSync.current = Date.now();
    syncAllProfiles(owner).catch(() => {
      lastSync.current = 0;
    });
  };

  useEffect(() => {
    run.current(true);
  }, [owner]);

  // Reschedule in the new language (no server call needed).
  const lastLanguage = useRef(language);
  useEffect(() => {
    if (lastLanguage.current === language) return;
    lastLanguage.current = language;
    if (owner) rescheduleAll().catch(() => {});
  }, [language, owner]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      // Needs no server call, so it isn't held back by the sync interval or a dead connection.
      if (reminderZoneChanged()) rescheduleAll().catch(() => {});
      run.current(false);
    });
    return () => sub.remove();
  }, []);

  useRefreshOn('prescriptions', () => run.current(true));
}

/** Days left in a course, for "Ends in 3 days" copy. */
export function daysLeft(end: number | null, now = Date.now()): number | null {
  return end === null ? null : Math.max(0, Math.ceil((end - now) / DAY));
}
