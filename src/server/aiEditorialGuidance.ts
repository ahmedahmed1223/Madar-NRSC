import { editorialPublishingError, type EditorialPublishingSettings } from '../shared/editorialStylebook';
import { activeStationPolicy, currentStudioEditorialGuidance } from './aiStudioGovernanceRouter';
import { policyPrompt, type StationPolicy } from '../shared/aiEditorialPolicy';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';

export interface EditorialStyleGuidance {
  policy?: StationPolicy;
  styleText: string;
  scopedRulesText: string;
  guidance: ReturnType<typeof currentStudioEditorialGuidance>['instructions'];
  labels: string[];
  combined: string;
}

export function buildEditorialStyleGuidance(
  db: NewsroomDatabase,
  actor: AuthContext,
  domain?: 'news' | 'programmes',
  hold = false,
): EditorialStyleGuidance {
  const value = db.getRow('settings', 'singleton')?.d.editorialPublishing as EditorialPublishingSettings | undefined;
  const rules = value && !editorialPublishingError(value) ? value.stylebook : undefined;
  const styleText = rules
    ? [
        rules.numbers !== 'keep' ? 'الأرقام: ' + (rules.numbers === 'arab' ? 'عربية ١٢٣' : 'لاتينية 123') : null,
        rules.dates !== 'keep' ? 'التواريخ: ' + (rules.dates === 'iso' ? 'YYYY-MM-DD' : 'DD/MM/YYYY') : null,
        rules.currencies !== 'keep' ? 'رمز العملة ' + (rules.currencies === 'code-before' ? 'قبل القيمة' : 'بعد القيمة') : null,
        ...rules.terms.slice(0, 40).map(({ term, replacement }) =>
          replacement ? `استخدم «${replacement}» بدلاً من «${term}».` : `تجنّب عبارة «${term}».`,
        ),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 1400)
    : '';

  const mod = domain === 'programmes' ? 'programmeAi' : 'editorialAi';
  const guidance =
    domain && actor.moduleAllowed?.(mod)
      ? currentStudioEditorialGuidance(db, actor, domain).instructions.slice(0, 3)
      : [];
  const policy = domain && actor.moduleAllowed?.(mod)
    ? activeStationPolicy(db, actor.user.stationId, domain, hold) : undefined;
  const active = policyPrompt(policy?.rules ?? []);
  const published = guidance
    .map(item => item.title + ' (الإصدار ' + item.version + ')\n' + item.body.slice(0, 420))
    .join('\n\n')
    .slice(0, 1400);

  const scopedRulesText = [active, published].filter(Boolean).join('\n\n');
  const labels = [
    ...(active ? ['سياسات المحطة · ' + policy!.revision] : []),
    ...(styleText ? ['دليل الأسلوب المؤسسي'] : []),
    ...guidance.map(item => item.title + ' · ' + item.version),
  ];

  const combined = [
    active,
    styleText ? 'دليل الأسلوب المؤسسي\n' + styleText : '',
    published ? 'تعليمات القسم المعتمدة\n' + published : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { styleText, scopedRulesText, guidance, labels, combined, policy };
}
