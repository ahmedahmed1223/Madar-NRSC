import { editorialDefaultsError } from './editorialDefaults';
import { validAssistance } from './editorialAssistance';
import { bulletinTypeSettingsError } from './bulletins';
import type { SystemSettings } from '../types';
import { DISPLAY_CALENDARS, validZone } from './dateFormat';
import { stationGroupsError, stationsArchiveError, stationsError, stationsOf } from './stations';
import { departmentsError } from './departments';
import { setupStateError } from './setup';
import { validateStorage } from './storage';
import { stepTypesError } from './productionCards';
import { taskWorkflowError } from './taskWorkflow';
import { customCardKindsError, taskCategoriesError, taskCustomFieldsError, taskTemplatesError } from './taskCustomization';
import { editorialPublishingError } from './editorialStylebook';
import { moduleAccessError } from './moduleAccess';
import { isColorPalette } from './appearancePalette';
import { isLegacyUiStyle } from './uiStyle';
import { trashRetentionError } from './trash';
import { isMessageChangeMinutes } from './chat';
import { contributorDropLinkSettingsError } from './contributorDropLinkSettings';

export const INITIAL_SETTINGS: SystemSettings = {
  organizationName: 'شبكة الأخبار والإنتاج التلفزيوني الإقليمية',
  organizationNameEn: 'Regional News & Broadcast Network',
  logoUrl: '',
  defaultTimezone: 'Asia/Riyadh',
  defaultLanguage: 'العربية (Arabic)',
  primaryChannelName: 'القناة الإخبارية الأولى HD',
  autoSaveIntervalSeconds: 30,
  allowGuestProposals: true,
  enableAuditLog: true,
};

export function settingsError(settings: Partial<SystemSettings>, previous?: Partial<SystemSettings>): string | null {
  if (settings.editorialAssistance !== undefined && !validAssistance(settings.editorialAssistance, stationsOf(settings))) {
    return 'تحقق من المحطة وخيار فرز البرقيات وعدد مصادر الملخص من ٢ إلى ٦.';
  }
  const bulletinError = bulletinTypeSettingsError(settings, previous);
  if (bulletinError) return bulletinError;
  const retentionError = trashRetentionError(settings.trashRetentionDays);
  if (retentionError) return retentionError;
  const linkError = contributorDropLinkSettingsError(settings);
  if (linkError) return linkError;
  if (settings.messageChangeMinutes !== undefined && !isMessageChangeMinutes(settings.messageChangeMinutes)) {
    return 'مهلة تعديل وحذف الرسائل عدد صحيح بين 0 و1440 دقيقة';
  }
  if (settings.colorPalette !== undefined && !isColorPalette(settings.colorPalette)) return 'لوحة الألوان غير معروفة';
  if (settings.uiStyle !== undefined && !isLegacyUiStyle(settings.uiStyle)) return 'نمط الواجهة غير معروف';
  if (settings.uiStyleExtension !== undefined && settings.uiStyleExtension !== null && settings.uiStyleExtension !== 'midone') return 'نمط الواجهة الإضافي غير معروف';
  const modulesError = moduleAccessError(settings.moduleAccess);
  if (modulesError) return modulesError;
  const editorialError = editorialPublishingError(settings.editorialPublishing);
  if (editorialError) return editorialError;
  const workflowError = taskWorkflowError(settings.taskWorkflow);
  if (workflowError) return workflowError;
  const categoriesError = taskCategoriesError(settings.taskCategories);
  if (categoriesError) return categoriesError;
  const templatesError = taskTemplatesError(settings.taskTemplates);
  if (templatesError) return templatesError;
  const customFieldsError = taskCustomFieldsError(settings.taskCustomFields);
  if (customFieldsError) return customFieldsError;
  const cardKindsError = customCardKindsError(settings.cardKinds);
  if (cardKindsError) return cardKindsError;
  if (previous?.cardKinds?.some(kind => !settings.cardKinds?.some(next => next.id === kind.id))) {
    return 'أرشف نوع المادة بدل حذفه للحفاظ على التكليفات والقوالب المحفوظة';
  }
  for (const key of ['onAirDisplayMode', 'studioDisplayMode'] as const) {
    if (settings[key] !== undefined && !['OPERATIONAL', 'TEXT'].includes(settings[key]!)) return 'وضع العرض غير صالح';
  }
  if (settings.allowOfflineScriptEdits !== undefined && typeof settings.allowOfflineScriptEdits !== 'boolean') return 'خيار التعديل المحلي غير صالح';
  if (typeof settings.organizationName !== 'string' || !settings.organizationName.trim() || settings.organizationName.length > 120) return 'اسم المؤسسة مطلوب وبحد أقصى 120 حرفاً';
  if (typeof settings.defaultTimezone !== 'string' || !validZone(settings.defaultTimezone)) return 'المنطقة الزمنية غير معروفة';
  if (settings.dateTime !== undefined) {
    const value = settings.dateTime;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'إعدادات التاريخ والوقت غير صالحة';
    const options: Record<string, readonly unknown[]> = { digits: ['latn', 'arab'], calendar: DISPLAY_CALENDARS, hourCycle: ['h23', 'h12'], dateStyle: ['long', 'numeric'], clockSeconds: [true, false], timeBasis: ['station', 'device'] };
    if (Object.entries(value).some(([key, item]) => !options[key]?.includes(item))) return 'خيارات التاريخ والوقت غير صالحة';
  }
  if (settings.stations !== undefined) {
    const error = stationsError(settings.stations);
    if (error) return error;
  }
  const defaultsError = editorialDefaultsError(settings);
  if (defaultsError) return defaultsError;
  if (settings.stationGroups !== undefined) {
    const error = stationGroupsError(settings.stationGroups, stationsOf(settings));
    if (error) return error;
  }
  if (settings.stationsArchive !== undefined) {
    const error = stationsArchiveError(settings.stationsArchive);
    if (error) return error;
  }
  if (settings.departments !== undefined) {
    const error = departmentsError(settings.departments, { stationIds: stationsOf(settings).map((s) => s.id), previous: previous?.departments });
    if (error) return error;
  }
  if (settings.cardStepTypes !== undefined) {
    const error = stepTypesError(settings.cardStepTypes);
    if (error) return error;
  }
  if (settings.storage !== undefined) {
    const error = validateStorage(settings.storage);
    if (error) return error;
  }
  if (settings.setup !== undefined) {
    const error = setupStateError(settings.setup);
    if (error) return error;
  }
  if (settings.enableAuditLog !== true) return 'سجل التدقيق إلزامي ولا يمكن تعطيله';
  if (settings.newsTemplates !== undefined) {
    if (!Array.isArray(settings.newsTemplates) || settings.newsTemplates.length > 20) return 'الحد الأقصى 20 قالب أخبار';
    if (settings.newsTemplates.reduce((total, item) => total + (typeof item?.body === 'string' ? item.body.length : 0), 0) > 50000) return 'مجموع نصوص القوالب يتجاوز 50000 حرف';
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const template of settings.newsTemplates) {
      if (!template || typeof template.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(template.id) || typeof template.name !== 'string' || !template.name.trim() || template.name.length > 80 || typeof template.body !== 'string' || !template.body.trim() || template.body.length > 20000) return 'اسم القالب ونصه مطلوبان؛ الاسم حتى 80 حرفاً والنص حتى 20000 حرف';
      const name = template.name.trim().toLocaleLowerCase();
      if (ids.has(template.id) || names.has(name)) return 'اسم القالب أو معرفه مكرر';
      ids.add(template.id); names.add(name);
    }
  }
  for (const key of ['organizationNameEn', 'primaryChannelName'] as const) {
    if (settings[key] !== undefined && (typeof settings[key] !== 'string' || settings[key]!.length > 120)) return 'اسم المؤسسة أو القناة يتجاوز 120 حرفاً';
  }
  return null;
}
