import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { ApiError, apiRequest, setActiveProfileId, setProfileLostHandler } from './api';
import { useAuth } from './auth';
import { clearDocumentCache } from './documents';
import { useRefreshOn } from './events';
import { t } from './i18n';
import { offlineCacheEpoch, offlineCacheKey, readOffline, removeOffline, shouldDropCacheOnStatus, writeOffline } from './offlineCache';
import { FamilyMember, FamilyOverview } from './types';

/** The person whose records the app is showing. */
export interface ViewingPerson {
  id: string;
  firstName: string;
  lastName: string;
  /**
   * True for the signed-in person; false for a family member they manage. Always false for a
   * guardian-only eMCR session, which is signed in on a managed record.
   */
  self: boolean;
  /**
   * The person's picture (data URI). For a family member it's fetched when their profile opens,
   * so it is null (initials) until that lands.
   */
  profileImage?: string | null;
}

/**
 * - `here`: that person's records were already on screen; nothing moved
 * - `switched`: their profile is opening, on the asked screen
 * - `unknown`: the family list doesn't have them (any more)
 * - `unavailable`: the family list couldn't load, so whose record it is can't be told
 * - `cancelled`: the patient signed out (or someone else signed in) meanwhile
 */
export type SwitchResult = 'here' | 'switched' | 'unknown' | 'unavailable' | 'cancelled';

interface ProfileContextValue {
  /** Null only while the signed-in person's summary hasn't loaded. */
  viewing: ViewingPerson | null;
  /**
   * Changes when the app turns to another person's records (screens remount on it), and not when
   * the signed-in person's summary merely loads late.
   */
  profileKey: string;
  /** The family list (`GET /api/patients/me/family`), once loaded. */
  family: FamilyOverview | null;
  refreshFamily: () => Promise<FamilyOverview | null>;
  /**
   * Show a family member's records (null = the signed-in person's). Every screen reloads for
   * that person; then the app opens `href` (default: Home).
   */
  switchTo: (member: FamilyMember | null, href?: string) => void;
  /**
   * Show the records of the person with this record id, any of their records; null = the signed-in
   * person. Opens `href` only when it had to switch.
   */
  switchToId: (id: string | null, href?: string) => Promise<SwitchResult>;
  /** Taken once by the screen tree after a switch: where to go. */
  takePendingRoute: () => string | null;
}

const ProfileContext = createContext<ProfileContextValue | null>(null);

const HOME = '/patient/home';

const FAMILY_PATH = '/api/patients/me/family';
/** Kept with the offline copies, so a reminder about a child opens theirs without a connection. */
const FAMILY_CACHE_KEY = offlineCacheKey(FAMILY_PATH, null, 'family');

/** Whether a record id is this person's: an event can carry any of their records (one per clinic). */
function isRecordOf(person: { id: string; recordIds?: string[] }, id: string): boolean {
  return person.id === id || !!person.recordIds?.includes(id);
}

/**
 * Family accounts. Holds the active family profile and puts it on every API call
 * (`X-Patient-Profile`, see lib/api.ts). Starts as the signed-in person on every launch.
 */
export function ProfileProvider({ children }: { children: React.ReactNode }) {
  const { signedIn, signIn, recordId, patient, guardianOnly } = useAuth();
  const [family, setFamily] = useState<FamilyOverview | null>(null);
  const [active, setActive] = useState<FamilyMember | null>(null);
  /** The active family member's picture; the family list carries none (it would be heavy). */
  const [memberPhoto, setMemberPhoto] = useState<{ id: string; image: string | null } | null>(null);
  const pendingRoute = useRef<string | null>(null);
  // Read after awaits, where the rendered values may be old.
  const familyRef = useRef<FamilyOverview | null>(null);
  const activeRef = useRef<FamilyMember | null>(null);
  const savedFamily = useRef<Promise<void> | null>(null);
  const session = useRef({ signIn, recordId, live: true });
  session.current.signIn = signIn;
  session.current.recordId = recordId;
  useEffect(() => {
    session.current.live = true;
    return () => {
      session.current.live = false;
    };
  }, []);

  const activeId = active?.id ?? null;
  const loadMemberPhoto = useCallback(async (id: string, isCurrent: () => boolean) => {
    try {
      // Sent with that member's X-Patient-Profile header, so /me answers for them.
      const me = await apiRequest<{ profileImage?: string | null }>('/api/patients/me?include=photo');
      if (isCurrent()) setMemberPhoto({ id, image: me?.profileImage ?? null });
    } catch {
      // Initials until the next switch or save; the screen itself shows any error.
    }
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let current = true;
    loadMemberPhoto(activeId, () => current);
    return () => {
      current = false;
    };
  }, [activeId, loadMemberPhoto]);

  // The profile screen saved or removed a picture.
  useRefreshOn(activeId ? 'profile' : null, () => {
    if (activeId) loadMemberPhoto(activeId, () => true);
  });

  const keepFamily = useCallback((overview: FamilyOverview | null) => {
    familyRef.current = overview;
    setFamily(overview);
  }, []);

  const refreshFamily = useCallback(async () => {
    // Bumped by every sign-out and sign-in: a list that lands after one is someone else's.
    const epoch = offlineCacheEpoch();
    try {
      const overview = await apiRequest<FamilyOverview>(FAMILY_PATH, { profile: false });
      if (epoch !== offlineCacheEpoch()) return null;
      writeOffline(FAMILY_CACHE_KEY, overview, epoch);
      keepFamily(overview);
      return overview;
    } catch (err) {
      if (err instanceof ApiError && shouldDropCacheOnStatus(err.status, err.code)) removeOffline(FAMILY_CACHE_KEY);
      return null;
    }
  }, [keepFamily]);

  /** The list saved last time, until (or in place of) the server's. Read once per sign-in. */
  const loadSavedFamily = useCallback(() => {
    if (!savedFamily.current) {
      const epoch = offlineCacheEpoch();
      savedFamily.current = readOffline<FamilyOverview>(FAMILY_CACHE_KEY).then((hit) => {
        if (hit?.data && !familyRef.current && epoch === offlineCacheEpoch()) keepFamily(hit.data);
      });
    }
    return savedFamily.current;
  }, [keepFamily]);

  const switchTo = useCallback((member: FamilyMember | null, href: string = HOME) => {
    setActiveProfileId(member?.id ?? null);
    clearDocumentCache();
    // Already theirs: the screens don't remount, so nothing would pick the route up.
    if ((activeRef.current?.id ?? null) === (member?.id ?? null)) {
      router.navigate(href as never);
      return;
    }
    pendingRoute.current = href;
    activeRef.current = member;
    setActive(member);
  }, []);

  const switchToId = useCallback(
    async (id: string | null, href?: string): Promise<SwitchResult> => {
      const startedIn = session.current.signIn;
      /** null = the signed-in person; undefined = not in the list as it is known now. */
      const find = (): FamilyMember | null | undefined => {
        const own = session.current.recordId;
        const overview = familyRef.current;
        if (id === null || id === own || (overview?.self && isRecordOf(overview.self, id))) return null;
        const member = overview?.members.find((m) => isRecordOf(m, id));
        // A guardian-only session is signed in on one of the members: that one shows as "self".
        return member && own && isRecordOf(member, own) ? null : member;
      };
      let target = find();
      if (target === undefined) {
        await loadSavedFamily();
        target = find();
      }
      if (target === undefined) {
        const overview = await refreshFamily();
        target = find();
        if (target === undefined && !overview) return session.current.live ? 'unavailable' : 'cancelled';
      }
      if (!session.current.live || startedIn !== session.current.signIn) return 'cancelled';
      if (target === undefined) return 'unknown';
      const active = activeRef.current;
      if (target === null ? active === null : !!active && isRecordOf(target, active.id)) return 'here';
      switchTo(target, href);
      return 'switched';
    },
    [loadSavedFamily, refreshFamily, switchTo]
  );

  // A new sign-in (also one that replaced the session): back to "me", forget the family. Not when
  // the signed-in person's summary loads late, which must not move the app off a child's records.
  useEffect(() => {
    setActiveProfileId(null);
    activeRef.current = null;
    setActive(null);
    setMemberPhoto(null);
    savedFamily.current = null;
    keepFamily(null);
    if (!signedIn) return;
    loadSavedFamily();
    refreshFamily();
  }, [signedIn, signIn, keepFamily, loadSavedFamily, refreshFamily]);

  // A claim or removal elsewhere in the app changed who is in the family.
  useRefreshOn(signedIn ? 'family' : null, () => {
    refreshFamily();
  });

  // The server refused the active profile: back to the signed-in person and say why.
  useEffect(() => {
    setProfileLostHandler((message) => {
      switchTo(null);
      refreshFamily();
      Alert.alert(t('patient.switchedBack'), message);
    });
    return () => setProfileLostHandler(null);
  }, [refreshFamily, switchTo]);

  const viewing = useMemo<ViewingPerson | null>(() => {
    if (active) {
      return {
        id: active.id,
        firstName: active.firstName,
        lastName: active.lastName,
        self: false,
        profileImage: memberPhoto?.id === active.id ? memberPhoto.image : null,
      };
    }
    if (patient) {
      return {
        id: patient.id,
        firstName: patient.firstName,
        lastName: patient.lastName,
        self: !guardianOnly,
        profileImage: patient.profileImage ?? null,
      };
    }
    return null;
  }, [active, memberPhoto, patient, guardianOnly]);

  const value = useMemo<ProfileContextValue>(
    () => ({
      viewing,
      profileKey: active ? active.id : `self-${signIn}`,
      family,
      refreshFamily,
      switchTo,
      switchToId,
      takePendingRoute: () => {
        const href = pendingRoute.current;
        pendingRoute.current = null;
        return href;
      },
    }),
    [viewing, active, signIn, family, refreshFamily, switchTo, switchToId]
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error('useProfile must be used within ProfileProvider');
  return ctx;
}

/** "Ana's" / "Your" for copy that names whose records are on screen. */
export function possessive(viewing: ViewingPerson | null): string {
  if (!viewing || viewing.self) return 'Your';
  return viewing.firstName.endsWith('s') ? `${viewing.firstName}'` : `${viewing.firstName}'s`;
}
