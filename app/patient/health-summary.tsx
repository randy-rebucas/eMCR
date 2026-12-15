import { ReactNode, useState } from 'react';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, errorMessage } from '@/lib/api';
import { openPdfLink } from '@/lib/documents';
import { useApiData } from '@/lib/useApiData';
import { useProfile } from '@/lib/profile';
import { HealthSummary, SummaryMedication } from '@/lib/types';
import { formatDate, humanize } from '@/lib/format';
import { colors, radius, spacing } from '@/lib/theme';
import { IconName, LoadingView, RefreshErrorBanner, useBottomPadding } from '@/components/ui';
import { AppHeader } from '@/components/AppHeader';
import { ErrorState } from '@/components/ErrorState';
import { OfflineBanner } from '@/components/OfflineBanner';
import { possessiveName, useT } from '@/lib/i18n';

const SEVERE = new Set(['severe', 'high', 'life-threatening', 'anaphylaxis']);

/**
 * The patient's record from every clinic in one place: allergies, current medicines, conditions
 * and vaccinations, with a PDF to hand to a new clinic.
 */
export default function HealthSummaryScreen() {
  const t = useT();
  const bottomPad = useBottomPadding();
  const { viewing } = useProfile();
  const { data, loading, refreshing, error, refresh, offline, stale, updatedAt } = useApiData<HealthSummary>(
    '/api/patients/me/health-summary',
    { refreshOn: ['prescriptions', 'profile'], offline: true }
  );
  const [downloading, setDownloading] = useState(false);

  async function downloadPdf() {
    setDownloading(true);
    try {
      const link = await apiRequest<{ url: string }>('/api/patients/me/health-summary/pdf-link', { method: 'POST' });
      await openPdfLink(link.url, t('healthSummary.pdfFileName'), t('healthSummary.pdfTitle'));
    } catch (err) {
      Alert.alert(t('healthSummary.pdfFailed'), errorMessage(err, t('healthSummary.pdfFailedFallback')));
    } finally {
      setDownloading(false);
    }
  }

  const header = (
    <SafeAreaView edges={['top']}>
      <AppHeader back />
      <Text style={styles.title} accessibilityRole="header">
        {t('healthSummary.title')}
      </Text>
      <Text style={styles.subtitle}>
        {!viewing || viewing.self
          ? t('healthSummary.subtitleSelf')
          : t('healthSummary.subtitleOther', { whose: possessiveName(viewing.firstName) })}
      </Text>
    </SafeAreaView>
  );

  if (loading && !data) {
    return (
      <View style={styles.root}>
        <View style={styles.content}>{header}</View>
        <LoadingView />
      </View>
    );
  }

  const s = data;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingBottom: bottomPad }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
      showsVerticalScrollIndicator={false}
    >
      {header}

      <OfflineBanner offline={offline} updatedAt={updatedAt} />
      {/* Any other failed refresh: what's below is the last copy. */}
      <RefreshErrorBanner error={error} show={!offline && !!s} />
      {error && !s ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : s ? (
        <>
          {/* What a new clinic would see first, and the two ways to hand it over: on navy. */}
          <View style={styles.hero}>
            <Text style={styles.heroEyebrow}>{t('healthSummary.heroEyebrow')}</Text>
            <Text style={styles.heroName}>
              {[s.patient.firstName, s.patient.middleName, s.patient.lastName, s.patient.suffix].filter(Boolean).join(' ')}
            </Text>
            {s.patient.dateOfBirth ? (
              <Text style={styles.heroMeta}>
                {t('healthSummary.born', { date: formatDate(s.patient.dateOfBirth, { utc: true, month: 'long', day: 'numeric', year: 'numeric' }) })}
              </Text>
            ) : null}
            <View style={styles.heroFacts}>
              {s.allergies.length ? (
                <View style={styles.allergyChip}>
                  <Ionicons name="alert-circle" size={14} color={colors.warning} />
                  <Text style={styles.allergyChipText}>
                    {t('healthSummary.allergicTo', { list: s.allergies.map((a) => a.substance).join(', ') })}
                  </Text>
                </View>
              ) : (
                <Text style={styles.heroFact}>{t('healthSummary.noAllergiesShort')}</Text>
              )}
              <Text style={styles.heroFact}>
                {t('healthSummary.counts', {
                  meds: t('healthSummary.medsCount', { count: s.medications.current.length }),
                  conditions: t('healthSummary.conditionsCount', { count: s.conditions.filter((c) => c.status !== 'resolved').length }),
                })}
              </Text>
            </View>
            <View style={styles.heroActions}>
              <TouchableOpacity
                style={[styles.heroButton, styles.heroButtonPrimary, (offline || stale) && styles.heroButtonOff]}
                onPress={downloadPdf}
                disabled={downloading || !!offline || stale}
                accessibilityRole="button"
                accessibilityState={{ disabled: downloading || !!offline || stale, busy: downloading }}
              >
                {downloading ? (
                  <ActivityIndicator color={colors.primaryText} />
                ) : (
                  <Ionicons name="download-outline" size={18} color={colors.primaryText} />
                )}
                <Text style={styles.heroButtonText}>{t('healthSummary.downloadPdf')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.heroButton, styles.heroButtonGhost]}
                onPress={() => router.push('/patient/share')}
                accessibilityRole="button"
              >
                <Ionicons name="share-social-outline" size={18} color={colors.primaryText} />
                <Text style={styles.heroButtonText}>{t('healthSummary.shareWithDoctor')}</Text>
              </TouchableOpacity>
            </View>
            {offline || stale ? <Text style={styles.heroNote}>{t('healthSummary.pdfNeedsConnection')}</Text> : null}
          </View>
          {s.clinics.length ? (
            <Text style={styles.sources}>
              {t('healthSummary.sources', { clinics: s.clinics.map((c) => c.name).join(', '), date: formatDate(s.generatedAt) })}
            </Text>
          ) : null}

          <Section title={t('healthSummary.allergies')} icon="alert-circle-outline" alert={s.allergies.length > 0}>
            {s.allergies.length ? (
              s.allergies.map((a, i) => (
                <Item
                  key={a.substance}
                  title={a.substance}
                  lines={[[a.reaction, a.severity ? humanize(a.severity) : null].filter(Boolean).join(' · '), a.clinics.join(', ')]}
                  flag={a.severity && SEVERE.has(a.severity.toLowerCase()) ? t('healthSummary.severe') : null}
                  last={i === s.allergies.length - 1}
                />
              ))
            ) : (
              <Empty text={t('healthSummary.noAllergies')} />
            )}
          </Section>

          <Section title={t('healthSummary.currentMedicines')} icon="bandage-outline">
            {s.medications.current.length ? (
              s.medications.current.map((m, i) => (
                <MedicationItem key={m.prescriptionId + m.name} med={m} current last={i === s.medications.current.length - 1} />
              ))
            ) : (
              <Empty text={t('healthSummary.noCurrentMedicines')} />
            )}
          </Section>

          <Section title={t('healthSummary.conditions')} icon="medkit-outline">
            {s.conditions.length ? (
              s.conditions.map((c, i) => (
                <Item
                  key={c.condition}
                  title={c.condition}
                  lines={[
                    [humanize(c.status), c.diagnosisDate ? t('healthSummary.since', { date: formatDate(c.diagnosisDate, { utc: true }) }) : null]
                      .filter(Boolean)
                      .join(' · '),
                    c.notes,
                    c.clinics.join(', '),
                  ]}
                  muted={c.status === 'resolved'}
                  last={i === s.conditions.length - 1}
                />
              ))
            ) : (
              <Empty text={t('healthSummary.noConditions')} />
            )}
          </Section>

          <Section title={t('healthSummary.vaccinations')} icon="shield-checkmark-outline">
            {s.immunizations.length ? (
              s.immunizations.map((v, i) => (
                <Item
                  key={`${v.name}-${v.date}`}
                  title={v.name}
                  lines={[formatDate(v.date, { utc: true }), [v.clinic, v.batch ? t('healthSummary.batch', { batch: v.batch }) : null].filter(Boolean).join(' · ')]}
                  last={i === s.immunizations.length - 1}
                />
              ))
            ) : (
              <Empty text={t('healthSummary.noVaccinations')} />
            )}
          </Section>

          {s.medications.recent.length ? (
            <Section title={t('healthSummary.otherMedicines')} icon="time-outline">
              {s.medications.recent.map((m, i) => (
                <MedicationItem key={m.prescriptionId + m.name} med={m} last={i === s.medications.recent.length - 1} />
              ))}
            </Section>
          ) : null}

          <View style={styles.note}>
            <Ionicons name="information-circle-outline" size={18} color={colors.slate} />
            <Text style={styles.noteText}>{t('healthSummary.note')}</Text>
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}

function MedicationItem({ med, current, last }: { med: SummaryMedication; current?: boolean; last?: boolean }) {
  const t = useT();
  const dose = [med.strength, med.dose && med.dose !== med.strength ? med.dose : null, med.frequency].filter(Boolean).join(' · ');
  const when =
    current && med.endsAt
      ? t('healthSummary.until', { date: formatDate(med.endsAt, { utc: true }) })
      : t('healthSummary.prescribed', { date: formatDate(med.issuedAt) });
  return (
    <Item
      title={med.name}
      lines={[dose, med.instructions, [when, med.clinic].filter(Boolean).join(' · ')]}
      onPress={() => router.push(`/patient/prescriptions/${med.prescriptionId}`)}
      last={last}
    />
  );
}

function Section({ title, icon, alert, children }: { title: string; icon: IconName; alert?: boolean; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Ionicons name={icon} size={20} color={alert ? colors.warning : colors.primary} />
        <Text style={[styles.sectionTitle, alert && styles.alert]} accessibilityRole="header">
          {title}
        </Text>
      </View>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Item({
  title,
  lines,
  flag,
  muted,
  onPress,
  last,
}: {
  title: string;
  lines: (string | null | undefined)[];
  flag?: string | null;
  muted?: boolean;
  onPress?: () => void;
  last?: boolean;
}) {
  const t = useT();
  const shown = lines.filter((l): l is string => !!l && l.trim() !== '');
  const body = (
    <>
      <View style={styles.itemTop}>
        <Text style={[styles.itemTitle, muted && styles.mutedText]}>{title}</Text>
        {flag ? (
          <View style={styles.flag}>
            <Text style={styles.flagText}>{flag}</Text>
          </View>
        ) : null}
        {onPress ? <Ionicons name="chevron-forward" size={18} color={colors.textMuted} /> : null}
      </View>
      {shown.map((line, i) => (
        <Text key={i} style={styles.itemLine}>
          {line}
        </Text>
      ))}
    </>
  );
  const style = [styles.item, !last && styles.divider];
  return onPress ? (
    <TouchableOpacity onPress={onPress} accessibilityRole="button" accessibilityHint={t('healthSummary.openPrescriptionHint')} style={style}>
      {body}
    </TouchableOpacity>
  ) : (
    <View style={style}>{body}</View>
  );
}

function Empty({ text }: { text: string }) {
  return <Text style={styles.empty}>{text}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: spacing.md + 4 },
  title: { fontSize: 28, fontWeight: '800', color: colors.text, letterSpacing: -0.4 },
  subtitle: { fontSize: 14, color: colors.textMuted, marginTop: 2, marginBottom: spacing.lg },
  hero: { backgroundColor: colors.navy, borderRadius: radius.lg, padding: spacing.md + 4 },
  heroEyebrow: { fontSize: 12, fontWeight: '700', color: colors.onNavyMuted, textTransform: 'uppercase', letterSpacing: 0.6 },
  heroName: { fontSize: 22, lineHeight: 28, fontWeight: '800', color: colors.primaryText, marginTop: spacing.sm },
  heroMeta: { fontSize: 14, color: colors.onNavyMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
  heroFacts: {
    marginTop: spacing.md,
    paddingTop: spacing.sm + 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.navyLine,
    gap: spacing.sm,
  },
  heroFact: { fontSize: 14, color: colors.primaryText, fontVariant: ['tabular-nums'] },
  allergyChip: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.warningSoft,
    borderRadius: 999,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 5,
    maxWidth: '100%',
  },
  allergyChipText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: colors.warning },
  heroActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md + 4 },
  heroButton: {
    flexGrow: 1,
    flexBasis: 140,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
  },
  heroButtonPrimary: { backgroundColor: colors.primary },
  heroButtonGhost: { borderWidth: 1, borderColor: colors.navyLine },
  heroButtonOff: { backgroundColor: colors.navyLine },
  heroButtonText: { fontSize: 15, fontWeight: '600', color: colors.primaryText },
  heroNote: { fontSize: 13, color: colors.onNavyMuted, marginTop: spacing.sm },
  sources: { fontSize: 12, color: colors.textMuted, marginTop: spacing.sm, textAlign: 'center' },
  section: { marginTop: spacing.lg },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  sectionTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  alert: { color: colors.warning },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  item: { paddingVertical: spacing.sm + 4 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  itemTitle: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  itemLine: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
  mutedText: { color: colors.textMuted },
  // Severe allergy: needs attention (amber), not an error; red is kept for destructive actions.
  flag: { backgroundColor: colors.warningSoft, borderRadius: 999, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  flagText: { fontSize: 12, fontWeight: '700', color: colors.warning },
  empty: { fontSize: 14, color: colors.textMuted, paddingVertical: spacing.md },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.slateSoft,
    borderRadius: radius.md,
    padding: spacing.sm + 4,
    marginTop: spacing.lg,
  },
  noteText: { flex: 1, fontSize: 12, lineHeight: 17, color: colors.slate },
});
