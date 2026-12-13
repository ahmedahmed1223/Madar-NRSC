import { editorialPublishingError, type EditorialPublishingSettings } from '../shared/editorialStylebook';
import { currentStudioEditorialGuidance } from './aiStudioGovernanceRouter';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';

export interface EditorialStyleGuidance {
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
  const scopedRulesText = guidance
    .map(item => item.title + ' (الإصدار ' + item.version + ')\n' + item.body.slice(0, 420))
    .join('\n\n')
    .slice(0, 1400);

  const labels = [
    ...(styleText ? ['دليل الأسلوب المؤسسي'] : []),
    ...guidance.map(item => item.title + ' · ' + item.version),
  ];

  const combined = [
    styleText ? 'دليل الأسلوب المؤسسي\n' + styleText : '',
    scopedRulesText ? 'تعليمات القسم المعتمدة\n' + scopedRulesText : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { styleText, scopedRulesText, guidance, labels, combined };
}
