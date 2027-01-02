import { MessagePolicySettings } from '../components/settings/MessagePolicySettings';
import { SettingsPanelTarget, SettingsSectionOverview } from '../components/settings/SettingsSectionOverview';
import { OgrafStudioSettings } from '../components/settings/OgrafStudioSettings';
import { OgrafEditorialSettings } from '../components/settings/OgrafEditorialSettings';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { SettingsDiscardButton } from '../components/settings/SettingsDiscardButton';
import { SettingsFormGuardContext, type SettingsFormState } from '../hooks/useSettingsFormGuard';
import { sourceTypeLabel, SOURCE_TYPE_SUGGESTIONS, RELIABILITY_OPTIONS, sameName } from '../shared/sourceLabels';
import { monitoringLabel } from '../shared/socialSources';
import { StationDateTimeSettings } from '../components/common/DateTimePrefs';
import { RbacService } from '../services/rbacService';
import { confirmDialog, confirmNamedChanges } from '../services/dialogs';
import { notify } from '../services/notify';
import { FormPage } from '../components/common/FormPage';
import { CgSettingsView } from './CgSettingsView';
import { WorkLogSettings } from '../components/layout/appViews';
import { SettingsNav, GENERAL_LABEL, GENERAL_INPUT, isSettingsSection, settingsSectionLabel, SETTINGS_SECTION_KEY, type SettingsSection } from '../components/settings/SettingsNav';
export type { SettingsSection } from '../components/settings/SettingsNav';
import { matchesQuery } from '../shared/search';
import { Avatar } from '../components/common/Avatar';
import { DataLifecycleSettingsPanel } from '../components/settings/DataLifecycleSettingsPanel';
import { stationTimeZone } from '../shared/dates';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { confirmSaved } from '../services/confirmSave';
import { SINGLETON_ID } from '../shared/collections';
import { settingsError } from '../shared/settings';
import { sanitizeDateSettings } from '../shared/dateFormat';
import { COLOR_PALETTES, resolveColorPalette } from '../shared/appearancePalette';
import { MIDONE_PALETTES, UI_STYLES, UI_STYLE_OPTIONS, organizationUiStylePatch, resolveMidonePalettePreference, resolveOrganizationUiStyle, resolveUiStyle, type UiStylePreference } from '../shared/uiStyle';
import { StationImpactPreview } from '../components/settings/StationImpactPreview';
import { useUiStyle } from '../hooks/useUiStyle';
import { editorialDefaults } from '../shared/editorialDefaults';
import { stationsOf } from '../shared/stations';
import { EditorialDefaultsPanel } from '../components/settings/EditorialDefaultsPanel';
import { SettingsChangeReview, type SettingChange } from '../components/settings/SettingsChangeReview';
import { generalSettingsPatch, generalSettingsValues, recoveredGeneralSettings } from '../components/settings/generalSettingsDraft';
import { canonicalOverrides, displayEditorialValue, editorialKeys, editorialLabels, scopeReview, stationChanges, updateOverride } from '../components/settings/editorialScope';
import { CATEGORY_HAS_CHILDREN, categoryBranchIds, categoryTree } from '../shared/newsCategories';
import { EditorialPublishingSettings } from '../components/settings/EditorialPublishingSettings';
import { MOTION_LEVELS, motionLevel, setMotionLevel, subscribeMotion, type MotionLevel, midonePalettePreference, setMidonePalettePreference, themePreference, setThemePreference, reducedMotion, setReducedMotion, setTextScale, TEXT_SCALES, textScale, type TextScale } from '../services/theme';
import { apiFetch } from '../services/http';
import { useFormDraft } from '../hooks/useFormDraft';

import { ProjectTypeSettings } from '../components/settings/ProjectTypeSettings';
import { NewsTemplatesSettings } from '../components/settings/NewsTemplatesSettings';
import { ProductionListsSettings } from '../components/settings/ProductionListsSettings';
import { WorkflowDesigner } from '../components/settings/WorkflowDesigner';
import { navigateTo } from '../services/uiEvents';
import { AirDisplaySettings } from '../components/settings/AirDisplaySettings';
import { StationsSettings } from '../components/settings/StationsSettings';
import { DepartmentsSettings } from '../components/settings/DepartmentsSettings';
import { OrgStructureSettings } from '../components/settings/OrgStructureSettings';
import { ColorPalettePicker } from '../components/settings/ColorPalettePicker';
import { UiStylePicker } from '../components/settings/UiStylePicker';
import { SystemMonitor } from '../components/settings/SystemMonitor';
import { AiProviderCatalog } from '../components/settings/AiProviderCatalog';
import { AiServicePreferences, type AiServiceReadiness } from '../components/settings/AiServicePreferences';
import { AiWorkspaceLocalSettings } from '../components/settings/AiWorkspaceLocalSettings';
import { WorkspaceAssistantSettings } from '../components/settings/WorkspaceAssistantSettings';
import { AiProviderAccountCredits } from '../components/settings/AiProviderAccountCredits';
import { AiSetupWizard } from '../components/settings/AiSetupWizard';
import { AiStudioQualityCenter } from '../components/settings/aiStudioQuality/AiStudioQualityCenter';
import { GoogleAiSettings } from '../components/settings/GoogleAiSettings';
import { EditorialAssistanceSettings } from '../components/settings/EditorialAssistanceSettings';
import { ProviderConnectionCheck } from '../components/settings/ProviderConnectionCheck';
import { BackupReadinessSummary } from '../components/settings/BackupReadinessSummary';
import { AppUpdatesPanel } from '../components/settings/AppUpdatesPanel';
import { StorageSettings } from '../components/settings/StorageSettings';
import { getStorageTabForHash } from '../components/settings/StorageWorkflowTabs';
import { BulletinTypesSettings } from '../components/settings/BulletinTypesSettings';
import { ProgramTypesSettings } from '../components/settings/ProgramTypesSettings';
import { dataStore } from '../services/dataStore';
import {
  Settings,
  Tv,
  CalendarClock,
  Globe,
  Rss,
  Users,
  Layers,
  Save,
  Plus,
  Trash2,
  Edit2,
  CheckCircle2,
  Download,
  Upload,
  HardDrive,
  AlertTriangle,
  X,
  Search,
  Palette,
  FileText,
  Tag,
  Network,
  Activity,
  Cloud,
  ChevronUp,
  ChevronDown,
  Building2,
  Workflow,
} from 'lucide-react';
import { Category, NewsSource, User, NewsItem } from '../types';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { SourceCatalogue, type WebCatalogueEntry } from '../components/settings/SourceCatalogue';
import { XSourceSettings } from '../components/settings/XSourceSettings';
import { TelegramSourceBotSettings } from '../components/settings/TelegramSourceBotSettings';
import { SourceFeedEditor } from '../components/settings/SourceFeedEditor';
import { PronunciationSettings } from '../components/settings/PronunciationSettings';
import { ModuleAccessSettings } from '../components/settings/ModuleAccessSettings';
import { apiService, type WireFeedStatus } from '../services/api';
import { feedActivity } from '../shared/settingsImpact';
import { AR, countLabel } from '../shared/arabicPlural';

interface SettingsViewProps {
  sectionTabs?: React.ReactNode;
  categories: Category[];
  sources: NewsSource[];
  users: User[];
  newsList?: NewsItem[];
  /** Resolves true once the server confirmed; undefined (legacy handlers) counts as saved. */
  onSaveCategory: (cat: Partial<Category>) => void | boolean | Promise<boolean>;
  onDeleteCategory: (id: string) => void;
  onSaveSource: (source: Partial<NewsSource>) => boolean | Promise<boolean>;
  onDeleteSource: (id: string) => void;
  /** Opens «المستخدمون والصلاحيات». */
  onOpenUsers?: () => void;
  /** Permission-checked system tools keep their existing routes. */
  onOpenSystemTool?: (tool: 'audit' | 'tests') => void;
  /** Section to open with (e.g. 'sources' from the wires screen); wins over the remembered one. */
  initialSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  settingsLeave?: React.RefObject<(() => Promise<boolean>) | null>;
  workLogOnly?: boolean;
  /** Source row to highlight, scroll to and open the feed editor of (with initialSection 'sources'). */
  focusSourceId?: string | null;
}

const settingsShortcut = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600';
const settingsPanel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-4';

const PRESET_COLORS = [
  { name: 'أحمر عاجل / سياسي', hex: '#dc2626' },
  { name: 'أخضر اقتصادي', hex: '#16a34a' },
  { name: 'أزرق محلي / عام', hex: '#2563eb' },
  { name: 'بنفسجي دولي', hex: '#7c3aed' },
  { name: 'سماوي تقني', hex: '#0891b2' },
  { name: 'برتقالي رياضي', hex: '#ea580c' },
  { name: 'كهرماني ثقافي', hex: '#d97706' },
  { name: 'وردي مجتمعي', hex: '#db2777' },
  { name: 'نيلي استقصائي', hex: '#4f46e5' },
  { name: 'رمادي داكن', hex: '#475569' },
];

const PRESET_CATEGORIES = [
  { nameAr: 'تحقيقات استقصائية', nameEn: 'Investigations', color: '#4f46e5', desc: 'تقارير معمقة وتغطيات حصرية استقصائية' },
  { nameAr: 'شؤون الطاقة والنفط', nameEn: 'Energy & Oil', color: '#16a34a', desc: 'أسواق النفط، الغاز، والطاقة المتجددة' },
  { nameAr: 'ذكاء اصطناعي وأمن رقمي', nameEn: 'AI & Cyber', color: '#0891b2', desc: 'الابتكار والتقنيات الناشئة والأمن السيبراني' },
  { nameAr: 'بيئة ومناخ', nameEn: 'Environment', color: '#059669', desc: 'الاستدامة، التغير المناخي، والطقس المتطرف' },
  { nameAr: 'فنون وسينما', nameEn: 'Arts & Cinema', color: '#d97706', desc: 'المهرجانات الفنية والإصدارات السينمائية' },
  { nameAr: 'صحة وطب', nameEn: 'Health & Medicine', color: '#db2777', desc: 'الأبحاث الطبية، الصحة العامة، والمستجدات الوبائية' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  sectionTabs,
  categories = [],
  sources = [],
  users = [],
  newsList = [],
  onSaveCategory,
  onDeleteCategory,
  onSaveSource,
  onDeleteSource,
  onOpenUsers,
  onOpenSystemTool,
  initialSection,
  onSectionChange,
  settingsLeave,
  workLogOnly = false,
  focusSourceId,
}) => {
  const currentSettingsUser = apiService.getCurrentUser();
  const canManageProjectTypes = !workLogOnly && RbacService.hasPermission(currentSettingsUser, 'system.settings');
  const canManageOgraf = !workLogOnly && RbacService.hasPermission(currentSettingsUser, 'system.settings');
  const canManageWorkLog = RbacService.canOpenScreen(currentSettingsUser, 'work-log-settings');
  const canManageAi = RbacService.hasPermission(currentSettingsUser, 'system.settings') &&
    ['ADMIN', 'SUPER_ADMIN'].includes(currentSettingsUser?.role ?? '');
  const [stagedForms] = useState(() => new Map<symbol, SettingsFormState>());
  const canChoose = (value: unknown): value is SettingsSection =>
    isSettingsSection(value) && (!workLogOnly || value === 'workLog') &&
    (value !== 'workLog' || canManageWorkLog) && (value !== 'ai' || canManageAi) &&
    (value !== 'ograf' || canManageOgraf) && (value !== 'project-types' || canManageProjectTypes);
  const defaultSection = (): SettingsSection => {
    if (workLogOnly) return 'workLog';
    if (new URLSearchParams(window.location.search).has('storage') || getStorageTabForHash(window.location.hash)) return 'storage';
    try {
      const saved = localStorage.getItem(SETTINGS_SECTION_KEY);
      if (canChoose(saved)) return saved;
    } catch { /* Private mode. */ }
    return 'system';
  };
  // The root entry keeps its original selection during Back/Forward, rather than
  // silently changing to whichever subsection was visited most recently.
  const [rootSection] = useState(defaultSection);
  const [section, setSection] = useState<SettingsSection>(() =>
    canChoose(initialSection) ? initialSection : rootSection);
  // An explicit, authorized address wins over the remembered selection.
  useEffect(() => {
    const next = canChoose(initialSection) ? initialSection : canChoose(rootSection) ? rootSection : workLogOnly ? 'workLog' : 'system';
    setSection(next);
    try { localStorage.setItem(SETTINGS_SECTION_KEY, next); } catch { /* Private mode. */ }
  }, [initialSection, canManageAi, canManageOgraf, canManageWorkLog, workLogOnly, rootSection]);
  const settingsGrid = useRef<HTMLDivElement>(null);
  const settingsContent = useRef<HTMLDivElement>(null);
  const sectionPrompt = useRef(false);
  const prepareSectionLeave = async () => {
    if (sectionPrompt.current) return false;
    const forms = Array.from(stagedForms.values());
    if (saving || forms.some(form => form.saving)) {
      notify({ type: 'info', message: 'انتظر تأكيد الحفظ قبل الانتقال إلى قسم آخر.' });
      return false;
    }
    if (dirty || forms.some(form => form.dirty)) {
      sectionPrompt.current = true;
      const leave = await confirmDialog({
        title: 'تغييرات غير محفوظة',
        message: 'هل تريد تجاهل تعديلات هذا القسم والانتقال؟',
        confirmLabel: 'تجاهل التغييرات',
        cancelLabel: 'البقاء في القسم',
      });
      sectionPrompt.current = false;
      if (!leave) return false;
    }
    if (dirty) resetGeneral();
    forms.forEach(form => { if (form.dirty) form.discard(); });
    return true;
  };
  const chooseSection = async (next: SettingsSection) => {
    if (!canChoose(next) || sectionPrompt.current) return false;
    if (next === section) { onSectionChange?.(next); return true; }
    if (!await prepareSectionLeave()) return false;
    setSection(next);
    onSectionChange?.(next);
    try { localStorage.setItem(SETTINGS_SECTION_KEY, next); } catch { /* Private mode. */ }
    return true;
  };
  const initialSettings = useMemo(() => apiService.getSettings(), []);
  const [stationName, setStationName] = useState(initialSettings.organizationName || '');
  const [timezone, setTimezone] = useState(initialSettings.defaultTimezone || 'Asia/Riyadh');
  const timezoneOptions = useMemo(() => {
    const common = ['Asia/Riyadh', 'Asia/Dubai', 'Africa/Cairo', 'Asia/Kuwait', 'Asia/Amman', 'Europe/London', 'UTC', 'Europe/Istanbul', 'Asia/Tokyo', 'America/New_York'];
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    let supported: string[] = [];
    try { supported = intl.supportedValuesOf?.('timeZone') || []; } catch { /* Older browsers retain the common zones. */ }
    return [...new Set([...common, initialSettings.defaultTimezone || 'Asia/Riyadh', ...supported])];
  }, [initialSettings.defaultTimezone]);
  const stations = stationsOf(initialSettings);
  const [defaults, setDefaults] = useState(() => editorialDefaults(initialSettings));
  const [overrides, setOverrides] = useState(() => canonicalOverrides(initialSettings.editorialByStation ?? {}, stations));
  const [isSaved, setIsSaved] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [settingsSearch, setSettingsSearch] = useState('');
  const [channelName, setChannelName] = useState(initialSettings.primaryChannelName || '');
  const [colorPalette, setColorPalette] = useState(() => resolveColorPalette(initialSettings.colorPalette));
  const [uiStyle, setUiStyle] = useState(() => resolveOrganizationUiStyle(initialSettings));
  const { style: activeUiStyle, preference: deviceUiStyle, organizationStyle, setPreference: setDeviceUiStyle, isClassic } = useUiStyle();
  const panelCls = isClassic ? settingsPanel : 'midone-work-section min-w-0 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 space-y-4 shadow-2xs';
  const shortcutCls = isClassic ? settingsShortcut : 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-blue-800 shadow-2xs transition-colors hover:border-blue-300 hover:bg-blue-50/70 focus-visible:outline-2 focus-visible:outline-blue-600';
  const [organizationNameEn, setOrganizationNameEn] = useState(initialSettings.organizationNameEn || '');
  const [appearance, setAppearance] = useState(themePreference());
  const [midonePalette, setMidonePalette] = useState(midonePalettePreference);
  const motion = React.useSyncExternalStore(subscribeMotion, motionLevel);
  const [textSize, setTextSize] = useState<TextScale>(textScale());
  const [profile, setProfile] = useState<'reading' | 'desk' | 'default'>('reading');
  const profileScale = profile === 'reading' ? 'larger' : profile === 'desk' ? 'compact' : 'normal';
  const [runtime, setRuntime] = useState<Record<string, any> | null>(null);
  const [runtimeError, setRuntimeError] = useState('');
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [aiReadiness, setAiReadiness] = useState<AiServiceReadiness>();
  const [aiConnectionConfigured, setAiConnectionConfigured] = useState<boolean>();
  const needsRuntime = section === 'system' || section === 'ai';
  useEffect(() => {
    if (!needsRuntime) { setRuntime(null); setRuntimeError(''); return; }
    let active = true;
    setRuntimeError('');
    void apiFetch<{ data: Record<string, any> }>('/api/v1/admin/runtime').then(result => {
      if (active) setRuntime(result.data);
    }).catch(() => { if (active) setRuntimeError('تعذر قراءة حالة النظام. تحقق من الاتصال والصلاحيات.'); });
    return () => { active = false; };
  }, [needsRuntime, runtimeRevision]);
  const [useStationTime, setUseStationTime] = useState(sanitizeDateSettings(initialSettings.dateTime).timeBasis === 'station');
  const values = { organizationName: stationName, organizationNameEn, primaryChannelName: channelName, colorPalette, uiStyle, defaultTimezone: timezone, ...defaults, editorialByStation: overrides, timeBasis: useStationTime };
  const [baseline, setBaseline] = useState(values);
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);
  const restoreGeneral = (saved: typeof values) => {
    setStationName(saved.organizationName); setOrganizationNameEn(saved.organizationNameEn);
    setChannelName(saved.primaryChannelName); setTimezone(saved.defaultTimezone);
    setColorPalette(resolveColorPalette(saved.colorPalette ?? apiService.getSettings().colorPalette));
    setUiStyle(resolveUiStyle(saved.uiStyle ?? resolveOrganizationUiStyle(apiService.getSettings())));
    setDefaults(editorialDefaults({ ...baseline, ...saved, ...organizationUiStylePatch(saved.uiStyle) }));
    setOverrides(canonicalOverrides(saved.editorialByStation ?? baseline.editorialByStation, stations));
    setUseStationTime(saved.timeBasis);
  };
  const draft = useFormDraft(`settings:${apiService.getCurrentUser().id}`, true, { ...values, origin: baseline },
    saved => restoreGeneral(recoveredGeneralSettings(saved, baseline, stations)),
    ['origin', 'colorPalette', 'uiStyle', 'editorialByStation', 'editorAssistantEnabled']);
  const localChanges = stationChanges(baseline.editorialByStation, overrides, stations);
  const review: SettingChange[] = [];
  const identityFields = {
    organizationName: 'اسم المؤسسة', organizationNameEn: 'اسم المؤسسة بالإنجليزية',
    primaryChannelName: 'اسم قناة البث', defaultTimezone: 'المنطقة الزمنية',
    timeBasis: 'توقيت الزملاء', colorPalette: 'لوحة الألوان', uiStyle: 'نمط الواجهة',
  };
  for (const key of Object.keys(identityFields) as (keyof typeof identityFields)[]) {
    if (baseline[key] === values[key]) continue;
    const display = (data: typeof values) => key === 'colorPalette' ? COLOR_PALETTES[data[key]].label
      : key === 'uiStyle' ? UI_STYLES[data[key]].label
      : key === 'timeBasis' ? data[key] ? 'توقيت المحطة' : 'توقيت الجهاز' : String(data[key]);
    review.push({ key, label: identityFields[key], before: display(baseline), after: display(values),
      revert: () => restoreGeneral({ ...values, [key]: baseline[key] }) });
  }
  const deskAccountName = (id: string) => apiService.getUserById(id)?.fullName;
  for (const key of editorialKeys) {
    if (baseline[key] === values[key]) continue;
    review.push({ key, label: 'المؤسسة · ' + editorialLabels[key],
      before: displayEditorialValue(key, baseline[key], deskAccountName), after: displayEditorialValue(key, values[key], deskAccountName),
      revert: () => setDefaults(previous => ({ ...previous, [key]: baseline[key] })) });
  }
  review.push(...scopeReview(baseline, values, localChanges, (id, key) =>
    setOverrides(previous => updateOverride(previous, stations, id, key, baseline.editorialByStation[id]?.[key])), deskAccountName));
  const resetGeneral = () => {
    restoreGeneral(baseline);
    draft.clearDraft({ ...baseline, origin: baseline });
    setGeneralError(null); setIsSaved(false);
  };
  // The same guard protects sidebar links and native browser history. Keep the
  // registered function stable while it reads the latest draft and subform states.
  const latestLeave = useRef(prepareSectionLeave);
  latestLeave.current = prepareSectionLeave;
  React.useLayoutEffect(() => {
    if (!settingsLeave) return;
    const check = () => latestLeave.current();
    settingsLeave.current = check;
    return () => { if (settingsLeave.current === check) settingsLeave.current = null; };
  }, [settingsLeave]);
  const [backupMsg, setBackupMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // Search & Filter Categories
  const [categorySearch, setCategorySearch] = useState('');

  // New Category Form State
  const [newCatNameAr, setNewCatNameAr] = useState('');
  const [newCatParentId, setNewCatParentId] = useState('');
  const [newCatNameEn, setNewCatNameEn] = useState('');
  const [newCatSlug, setNewCatSlug] = useState('');
  const [newCatColor, setNewCatColor] = useState('#2563eb');
  const [newCatDesc, setNewCatDesc] = useState('');

  // Edit Category Modal State
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [editNameAr, setEditNameAr] = useState('');
  const [editParentId, setEditParentId] = useState('');
  const [editNameEn, setEditNameEn] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editColor, setEditColor] = useState('#2563eb');
  const [editDesc, setEditDesc] = useState('');

  // Delete Category Confirmation Modal State
  const [categoryToDelete, setCategoryToDelete] = useState<Category | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [reordering, setReordering] = useState(false);

  // New Source State
  const [catalogueSource, setCatalogueSource] = useState<WebCatalogueEntry | null>(null);
  const [newSourceName, setNewSourceName] = useState('');
  const [feedEditingId, setFeedEditingId] = useState<string | null>(null);
  const [newSourceType, setNewSourceType] = useState('وكالة أنباء عالمية');
  const [newSourceReliability, setNewSourceReliability] = useState(5);
  const [addingSource, setAddingSource] = useState(false);

  // Edit Source State
  const [editingSource, setEditingSource] = useState<NewsSource | null>(null);
  const [editSourceName, setEditSourceName] = useState('');
  const [editSourceType, setEditSourceType] = useState('');
  const [editSourceReliability, setEditSourceReliability] = useState(5);
  const [savingSource, setSavingSource] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  // A source opened from the wires screen (e.g. a failing feed): show it and open its feed editor.
  const onSources = section === 'sources';
  const [feedChecks, setFeedChecks] = useState<Map<string, WireFeedStatus>>(new Map());
  useEffect(() => {
    if (!onSources) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const status = await apiService.getWireStatus();
        if (!cancelled) setFeedChecks(new Map(status.feeds.map(feed => [feed.sourceId, feed])));
      } catch { if (!cancelled) setFeedChecks(new Map()); }
      finally { if (!cancelled) timer = setTimeout(read, 60000); }
    };
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [onSources]);
  useEffect(() => {
    if (!focusSourceId || !onSources) return;
    setFeedEditingId(focusSourceId);
    const t = setTimeout(() => document.getElementById(`source-row-${focusSourceId}`)?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' }), 80);
    return () => clearTimeout(t);
  }, [focusSourceId, onSources]);

  // Count news per category
  const newsCountByCategory = useMemo(() => {
    const counts: Record<string, number> = {};
    (newsList || []).forEach((item) => {
      if (item.categoryId) {
        counts[item.categoryId] = (counts[item.categoryId] || 0) + 1;
      }
      if (item.categoryName) {
        counts[item.categoryName] = (counts[item.categoryName] || 0) + 1;
      }
    });
    return counts;
  }, [newsList]);

  const categoryEntries = useMemo(() => categoryTree(categories), [categories]);
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const reviewMerge = async (source: Category) => {
    if (savingCategory) return;
    const undo = Boolean(source.mergedIntoId);
    const target = categories.find(row => row.id === (source.mergedIntoId || mergeTargets[source.id]));
    if (!target) return;
    const affected = categories.filter(row => row.id === source.id || row.id === target.id || row.mergedIntoId === target.id);
    const materials = (newsList || []).filter(item => affected.some(row =>
      item.categoryId ? item.categoryId === row.id : item.categoryName === row.nameAr));
    if (!await confirmDialog({ title: undo ? 'التراجع عن دمج التصنيف' : 'مراجعة دمج التصنيف',
      message: `«${source.nameAr}» و«${target.nameAr}» · ${materials.length} مادة محمّلة. ${undo ? 'يعود كل تصنيف إلى قائمته المستقلة.' : 'تجتمع المواد تحت التصنيف الثاني ويبقى الاسم الأول متاحًا للبحث.'} تبقى الروابط الأصلية محفوظة.`,
      confirmLabel: undo ? 'فصل التصنيفين' : 'دمج التصنيفين' })) return;
    setSavingCategory(true);
    try {
      await saveCategory({ ...source, mergedIntoId: undo ? null : target.id });
    } finally { setSavingCategory(false); }
  };
  const editingBranch = useMemo(
    () => editingCategory ? categoryBranchIds(categories, editingCategory.id) : null,
    [categories, editingCategory],
  );
  const categorySiblings = (cat: Category) =>
    categoryEntries.map(({ category }) => category).filter(category => (category.parentId ?? null) === (cat.parentId ?? null));

  // Filtered categories
  const filteredCategories = useMemo(() => {
    if (!categorySearch.trim()) return categoryEntries;
    return categoryEntries.filter(({ category: c, path }) => matchesQuery(categorySearch, path, c.nameEn, c.slug, c.description));
  }, [categoryEntries, categorySearch]);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setIsSaved(false);
    setGeneralError(null);
    const name = stationName.trim();
    const duration = defaults.defaultSegmentDurationSeconds;
    if (!name) {
      setGeneralError('اسم المؤسسة مطلوب');
      return;
    }
    if (!Number.isInteger(duration) || duration < 10 || duration > 3600) {
      setGeneralError('الزمن الافتراضي للفقرة يجب أن يكون بين 10 و 3600 ثانية');
      return;
    }
    if (timezone.trim() && !stationTimeZone(timezone)) {
      setGeneralError('المنطقة الزمنية غير معروفة؛ اختر من القائمة مثل Asia/Riyadh');
      return;
    }
    setSaving(true);
    try {
      if (draft.recovered && !await confirmNamedChanges(review.map(item =>
        item.label + ' · من «' + (item.before || 'دون قيمة') + '» إلى «' + (item.after || 'دون قيمة') + '»'))) return;
      if (timezone !== baseline.defaultTimezone || useStationTime !== baseline.timeBasis) {
        if (!await confirmDialog({ title: 'تغيير توقيت المحطة', message: 'يتغير عرض وإدخال الأوقات لجميع الزملاء، ولا تتغير المواعيد المحفوظة. اعتماد التغيير؟', confirmLabel: 'اعتماد التوقيت' })) return;
      }
      // Re-read after the confirmation dialog, which can stay open during another admin's save.
      const current = apiService.getSettings();
      const changed = generalSettingsPatch(baseline, values, current, stations);
      const error = settingsError({ ...current, ...changed }, current);
      if (error) { setGeneralError(error); return; }
      apiService.saveSettings(changed);
      if (!await confirmSaved('settings', SINGLETON_ID, 'حُفظت إعدادات المحطة')) {
        setGeneralError('لم يؤكد الخادم حفظ الإعدادات. بقيت القيم المدخلة؛ أعد المحاولة بعد التحقق من الاتصال.');
        return;
      }
      const confirmed = generalSettingsValues(apiService.getSettings());
      restoreGeneral(confirmed);
      setBaseline(confirmed);
      draft.clearDraft({ ...confirmed, origin: confirmed });
      setIsSaved(true);
    } catch (err: any) {
      setGeneralError(err?.message || 'تعذر حفظ الإعدادات');
      return;
    } finally {
      setSaving(false);
    }
  };

  const handleExportBackup = () => {
    try {
      const json = apiService.exportClientBackup();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `nrcs_newsroom_backup_${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBackupMsg({ text: 'صُدّرت بيانات العمل المتاحة لهذا المتصفح فقط · ' + JSON.parse(json).exportedAt, type: 'success' });
    } catch {
      setBackupMsg({ text: 'تعذر تصدير النسخة الاحتياطية.', type: 'error' });
    }
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const content = event.target?.result as string;
      if (content) {
        try {
          const preview = apiService.previewClientBackup(content);
          const message = [
            'مقارنة ببيانات هذا المتصفح فقط · تاريخ التصدير ' + preview.exportedAt,
            preview.groups.join('، ') || 'لا توجد مجموعات متاحة',
            `إضافة ${preview.added} · تجاوز ${preview.skipped} منها ${preview.conflicts.length} متعارضة`,
            preview.conflicts.slice(0, 8).join('، ') + (preview.conflicts.length > 8 ? ' …' : ''),
            'لا تُستبدل السجلات الحالية أو الحسابات أو إعدادات النظام.',
          ].filter(Boolean).join('\n');
          if (!(await confirmDialog({ title: 'مقارنة ملف التصدير', message, confirmLabel: 'إضافة السجلات الجديدة فقط', cancelLabel: 'إلغاء' }))) return;
          if (JSON.stringify(apiService.previewClientBackup(content)) !== JSON.stringify(preview)) {
            throw new Error('تغيّرت البيانات أثناء المقارنة. افتح الملف مجددًا للمراجعة.');
          }
          const { added, skipped } = apiService.restoreClientBackup(content);
          setBackupMsg({
            text: `أُرسلت ${added} سجلاً جديداً للخادم، وتُخطي ${skipped} (موجود مسبقاً أو غير قابل للاستيراد). أي سجل يرفضه الخادم يظهر في تنبيه منفصل.`,
            type: 'success',
          });
        } catch (err: any) {
          setBackupMsg({ text: err?.message || 'فشل استعادة البيانات. تأكد من صحة ملف JSON.', type: 'error' });
        }
      }
    };
    reader.readAsText(file);
  };

  /** Runs App's save handler; true only when it reports success (undefined = legacy success). */
  const saveCategory = async (cat: Partial<Category>): Promise<boolean> => {
    try {
      const result = await onSaveCategory(cat);
      return result === undefined ? true : result === true;
    } catch (err) {
      notify({ type: 'error', message: err instanceof Error ? err.message : 'تعذر حفظ التصنيف' });
      return false;
    }
  };

  const resetNewCategory = () => {
    setNewCatNameAr('');
    setNewCatParentId('');
    setNewCatNameEn('');
    setNewCatSlug('');
    setNewCatDesc('');
    setNewCatColor('#2563eb');
  };
  const newCategoryDirty = Boolean(newCatNameAr || newCatParentId || newCatNameEn || newCatSlug || newCatDesc || newCatColor !== '#2563eb');

  // Add new category
  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatNameAr.trim() || savingCategory) return;
    if (categories.some((c) => sameName(c.nameAr, newCatNameAr))) {
      notify({ type: 'warning', message: `يوجد تصنيف باسم (${newCatNameAr.trim()}) بالفعل.` });
      return;
    }

    const slug = newCatSlug.trim() || (newCatNameEn.trim() || newCatNameAr.trim()).toLowerCase().replace(/\s+/g, '-');
    const lastOrder = categories.reduce((max, c) => Math.max(max, c.orderIndex ?? 0), 0);
    setSavingCategory(true);
    const saved = await saveCategory({
      nameAr: newCatNameAr.trim(),
      parentId: newCatParentId || null,
      nameEn: newCatNameEn.trim() || newCatNameAr.trim(),
      slug,
      color: newCatColor,
      colorCode: newCatColor,
      description: newCatDesc.trim(),
      orderIndex: Math.max(lastOrder, categories.length) + 1,
    });
    setSavingCategory(false);
    // A refused save keeps what was typed for another attempt.
    if (!saved) return;

    resetNewCategory();
  };

  // Open edit modal
  const handleStartEdit = (cat: Category) => {
    setEditingCategory(cat);
    setEditNameAr(cat.nameAr);
    setEditParentId(cat.parentId || '');
    setEditNameEn(cat.nameEn || '');
    setEditSlug(cat.slug || '');
    setEditColor(cat.colorCode || cat.color || '#2563eb');
    setEditDesc(cat.description || '');
  };

  // Save edited category
  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCategory || !editNameAr.trim() || savingCategory) return;

    setSavingCategory(true);
    try {
      const changes: string[] = [];
      if (editingCategory.nameAr !== editNameAr.trim()) {
        changes.push('إعادة تسمية التصنيف «' + editingCategory.nameAr + '» إلى «' + editNameAr.trim() + '».');
      }
      if ((editingCategory.parentId || '') !== editParentId) {
        const parent = categories.find(category => category.id === editParentId);
        changes.push('نقل التصنيف «' + editNameAr.trim() + '» إلى «' + (parent?.nameAr ?? 'المستوى الرئيسي') + '».');
      }
      if (!await confirmNamedChanges(changes)) return;
      const current = apiService.getCategories().find(category => category.id === editingCategory.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(editingCategory)) {
        notify({ type: 'warning', message: 'تغيّر التصنيف منذ فتحه. أعد فتحه لمراجعة أحدث نسخة.' });
        return;
      }
      const saved = await saveCategory({
        id: editingCategory.id,
        nameAr: editNameAr.trim(),
        parentId: editParentId || null,
        nameEn: editNameEn.trim() || editNameAr.trim(),
        slug: editSlug.trim() || editNameAr.trim().toLowerCase().replace(/\s+/g, '-'),
        color: editColor,
        colorCode: editColor,
        description: editDesc.trim(),
        orderIndex: editingCategory.orderIndex,
      });
      if (saved) setEditingCategory(null);
    } finally {
      setSavingCategory(false);
    }
  };

  // Move a category one step up or down the editorial order: swap orderIndex with its neighbour.
  const moveCategory = async (cat: Category, direction: -1 | 1) => {
    if (reordering) return;
    const orderedCategories = categorySiblings(cat);
    const index = orderedCategories.findIndex((c) => c.id === cat.id);
    const neighbour = orderedCategories[index + direction];
    if (index < 0 || !neighbour) return;
    // Normally the two swap their orderIndex. Missing or duplicate indexes are first
    // renumbered to the visible order, so the move is always what the list shows.
    const distinct = orderedCategories.every((c, j) => c.orderIndex !== undefined && (j === 0 || c.orderIndex !== orderedCategories[j - 1].orderIndex));
    const changes: { id: string; orderIndex: number }[] = [];
    if (distinct) {
      changes.push({ id: cat.id, orderIndex: neighbour.orderIndex as number }, { id: neighbour.id, orderIndex: cat.orderIndex as number });
    } else {
      const next = [...orderedCategories];
      [next[index], next[index + direction]] = [next[index + direction], next[index]];
      next.forEach((c, i) => { if (c.orderIndex !== i + 1) changes.push({ id: c.id, orderIndex: i + 1 }); });
    }
    setReordering(true);
    try {
      const baseline = JSON.stringify(apiService.getCategories());
      const first = direction < 0 ? cat.nameAr : neighbour.nameAr;
      const second = direction < 0 ? neighbour.nameAr : cat.nameAr;
      if (!await confirmNamedChanges(['عرض «' + first + '» قبل «' + second + '» في ترتيب التصنيفات.'])) return;
      if (JSON.stringify(apiService.getCategories()) !== baseline) throw new Error('تغيّرت التصنيفات أثناء المراجعة. اختر الترتيب مجددًا.');
      const saved = changes.map((change) => apiService.saveCategory(change));
      const outcomes = await Promise.all(saved.map((c) => dataStore.awaitWrite('categories', c.id)));
      const failed = outcomes.find((o) => !o.ok);
      if (!failed) notify({ type: 'success', message: `نُقل تصنيف (${cat.nameAr}) ${direction < 0 ? 'إلى الأعلى' : 'إلى الأسفل'}` });
      // A refusal is already announced with the server's reason (App's sync-error toast).
      else if (failed.pending) notify({ type: 'warning', title: 'لم يؤكد الخادم ترتيب التصنيفات بعد', message: failed.message || '' });
    } catch (err) {
      notify({ type: 'error', message: err instanceof Error ? err.message : 'تعذر تغيير ترتيب التصنيفات' });
    } finally {
      setReordering(false);
    }
  };

  // Confirm delete
  const handleConfirmDelete = () => {
    if (categoryToDelete) {
      onDeleteCategory(categoryToDelete.id);
      setCategoryToDelete(null);
    }
  };

  const cancelInlineCreation = async (reset: () => void) => {
    if (await confirmDialog({
      title: 'إلغاء الإضافة',
      message: 'هل تريد مسح البيانات المدخلة؟',
      confirmLabel: 'مسح البيانات',
      cancelLabel: 'البقاء',
    })) reset();
  };
  const newSourceDirty = Boolean(newSourceName || newSourceType !== 'وكالة أنباء عالمية' || newSourceReliability !== 5);
  const resetNewSource = () => {
    setCatalogueSource(null);
    setNewSourceName('');
    setNewSourceType('وكالة أنباء عالمية');
    setNewSourceReliability(5);
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSourceName.trim() || addingSource) return;
    if (sources.some((s) => sameName(s.name, newSourceName))) {
      notify({ type: 'warning', message: `يوجد مصدر باسم (${newSourceName.trim()}) بالفعل.` });
      return;
    }
    setAddingSource(true);
    try {
      if (!(await onSaveSource({
        id: `src-${Date.now()}`,
        name: newSourceName.trim(),
        type: newSourceType.trim() || 'OTHER',
        reliabilityScore: Number(newSourceReliability) || 5,
        ...(catalogueSource ? { feedUrl: catalogueSource.url, monitorTransport: 'web' as const, feedEnabled: false } : {}),
      }))) return;
      if (catalogueSource) setNewSourceType('وكالة أنباء عالمية');
      setCatalogueSource(null);
      setNewSourceName('');
      setNewSourceReliability(5);
    } catch (err) {
      notify({ type: 'error', message: err instanceof Error ? err.message : 'تعذر حفظ المصدر' });
    } finally {
      setAddingSource(false);
    }
  };

  const handleStartEditSource = (src: NewsSource) => {
    setEditingSource(src);
    setEditSourceName(src.name);
    setEditSourceType(sourceTypeLabel(src.type));
    setEditSourceReliability(Math.min(5, Math.max(1, Math.round(Number(src.reliabilityScore) || 5))));
    setSourceError(null);
  };

  const handleSaveSourceEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSource || savingSource) return;
    const name = editSourceName.trim();
    if (!name) { setSourceError('اسم المصدر مطلوب'); return; }
    if (sources.some((s) => s.id !== editingSource.id && sameName(s.name, name))) { setSourceError('يوجد مصدر آخر بالاسم نفسه'); return; }
    // An untouched type keeps its stored code; a changed one is stored as typed.
    const typedType = editSourceType.trim();
    const type = typedType === sourceTypeLabel(editingSource.type) ? editingSource.type : typedType || 'OTHER';
    setSavingSource(true);
    setSourceError(null);
    try {
      if (await onSaveSource({ id: editingSource.id, name, type, reliabilityScore: editSourceReliability })) {
        notify({ type: 'success', message: name !== editingSource.name ? `حُفظ المصدر (${name})؛ تتحدث المواد المرتبطة به تلقائياً` : `حُفظ المصدر (${name})` });
        setEditingSource(null);
      } else {
        setSourceError('لم يؤكد الخادم الحفظ؛ بقيت القيم المدخلة لإعادة المحاولة');
      }
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : 'تعذر حفظ المصدر');
    } finally {
      setSavingSource(false);
    }
  };

  const systemShortcuts = section === 'system' && RbacService.hasPermission(currentSettingsUser, 'system.settings') ? (
    <>
      <button type="button" className={shortcutCls} onClick={() => void chooseSection('modules')}>إدارة إتاحة الوحدات</button>
      {canManageAi && <button type="button" className={shortcutCls} onClick={() => void chooseSection('ai')}>إدارة الذكاء الاصطناعي</button>}
      {onOpenSystemTool && RbacService.canOpenScreen(currentSettingsUser, 'audit') && <button type="button" className={shortcutCls} onClick={() => onOpenSystemTool('audit')}>فتح سجل التدقيق</button>}
      {onOpenSystemTool && RbacService.canOpenScreen(currentSettingsUser, 'tests') && <button type="button" className={shortcutCls} onClick={() => onOpenSystemTool('tests')}>فتح تشخيص وحالة النظام</button>}
    </>
  ) : null;

  return (
    <div data-midone-admin="settings" className={`@container/settings min-w-0 pb-4 ${isClassic ? 'space-y-3' : 'space-y-4'}`}>
      <header data-midone-admin-heading className="workspace-heading items-center">
        {isClassic ? (
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900">
              <Settings className="size-5" aria-hidden="true" />
              الإعدادات
            </h1>
            <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">
              {workLogOnly ? 'إعدادات نماذج العمل للأقسام التي تديرها.' : 'إعدادات المحطة مشتركة بين الزملاء. تفضيلات الجهاز خاصة بهذا المتصفح.'}
            </p>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
              <Settings className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="no-strap text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">الإعدادات</h1>
              <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">
                {workLogOnly ? 'إعدادات نماذج العمل للأقسام التي تديرها.' : 'إعدادات المحطة مشتركة بين الزملاء. تفضيلات الجهاز خاصة بهذا المتصفح.'}
              </p>
            </div>
          </div>
        )}
        {sectionTabs && <div className="min-w-0 w-full @3xl/settings:w-auto">{sectionTabs}</div>}
      </header>

      <div ref={settingsGrid} data-midone-settings-grid className={`grid min-w-0 items-start ${isClassic ? 'gap-3 @3xl/settings:grid-cols-[minmax(12rem,0.32fr)_minmax(0,1fr)]' : 'gap-4 @3xl/settings:grid-cols-[minmax(14rem,0.32fr)_minmax(0,1fr)]'}`}>
      <SettingsNav
        section={section}
        onChange={async (next, focusContent) => {
          if (!await chooseSection(next)) return;
          if (settingsSearch.trim()) setSettingsSearch('');
          requestAnimationFrame(() => {
            const content = settingsContent.current;
            if (!content) return;
            // On phones the picker sits above the form. Scrolling just the form to the
            // toolbar leaves the picker beneath its buttons. Both share a row on wide screens.
            const toolbar = content.closest('.app-scroll')?.querySelector('.workspace-topbar');
            if (focusContent || content.getBoundingClientRect().top < (toolbar?.getBoundingClientRect().bottom ?? 0)) {
              (settingsGrid.current ?? content).scrollIntoView({ block: 'start' });
            }
            if (focusContent) content.focus({ preventScroll: true });
          });
        }}
        canManageWorkLog={canManageWorkLog}
        canManageAi={canManageAi}
        canManageOgraf={canManageOgraf}
        canManageProjectTypes={canManageProjectTypes}
        workLogOnly={workLogOnly}
        counts={{ categories: categories.length, sources: sources.length }}
        query={settingsSearch}
        onQuery={setSettingsSearch}
      />
      <SettingsFormGuardContext.Provider value={stagedForms}>
      <div ref={settingsContent} data-midone-settings-content tabIndex={-1} role="group" aria-label={`محتوى قسم ${settingsSectionLabel(section)}`} className={`min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600 ${isClassic ? 'space-y-3' : 'space-y-4'}`}>
      {isSaved && !dirty && (section === 'station' || section === 'editorial') && (
        <div role="status" className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.</span>
        </div>
      )}
      <SettingsSectionOverview
        section={section}
        actions={!isClassic ? systemShortcuts : undefined}
        omit={[
          ...(!RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') ? ['stylebook', 'workflow', 'programme-types', 'messages'] : []),
          ...(!RbacService.canUseModule(apiService.getCurrentUser(), 'programmes') ? ['programme-types'] : []),
          ...(runtimeError || runtime?.aiProviderCatalogAvailable !== true ? ['ai-providers'] : []),
          ...(runtimeError || !runtime ? ['ai-connection'] : []),
          ...(!canManageAi ? ['ai-accounts', 'ai-service', 'ai-workspace-local', 'ai-workspace-assistant'] : []),
        ]}
      />
      {section === 'preferences' && <section className={panelCls} aria-labelledby="settings-preferences-title">
        <div>
          <h2 id="settings-preferences-title" className="text-base font-bold text-slate-900">تفضيلات هذا الجهاز</h2>
          <p className="text-xs text-slate-600 mt-0.5">تُطبّق هذه التفضيلات فورًا وتُحفظ في هذا المتصفح فقط.</p>
        </div>
        <div className={`grid gap-4 max-w-3xl ${activeUiStyle === 'midone' ? '@4xl/settings:grid-cols-2' : '@4xl/settings:grid-cols-3'}`}>
          <div><label htmlFor="settings-appearance" className="block text-sm font-bold text-slate-700 mb-1">المظهر</label><select id="settings-appearance" value={appearance} onChange={e => { const value = e.target.value as typeof appearance; setAppearance(value); setThemePreference(value); }} className={isClassic ? 'block w-full min-h-11 border border-slate-300 rounded-lg px-3 bg-white text-sm text-slate-900' : 'block w-full min-h-11 border border-slate-200 rounded-xl px-3 bg-slate-50/70 text-sm text-slate-900 focus:bg-white'}><option value="system">حسب الجهاز</option><option value="light">نهاري</option><option value="dark">ليلي</option></select></div>
          <div>
            <label htmlFor="settings-ui-style" className="block text-sm font-bold text-slate-700 mb-1">نمط الواجهة</label>
            <select
              id="settings-ui-style"
              aria-describedby="settings-ui-style-hint"
              value={deviceUiStyle}
              onChange={e => setDeviceUiStyle(e.target.value as UiStylePreference)}
              className={isClassic ? 'block w-full min-h-11 border border-slate-300 rounded-lg px-3 bg-white text-sm text-slate-900' : 'block w-full min-h-11 border border-slate-200 rounded-xl px-3 bg-slate-50/70 text-sm text-slate-900 focus:bg-white'}
            >
              <option value="organization">حسب إعداد المؤسسة ({UI_STYLES[organizationStyle].shortLabel})</option>
              {UI_STYLE_OPTIONS.map(([id, style]) => <option key={id} value={id}>{style.label}</option>)}
            </select>
            <p id="settings-ui-style-hint" className="text-xs text-slate-600 mt-1">تبديل فوري بين واجهة Midone والواجهتين الحديثة والكلاسيكية.</p>
          </div>
          {activeUiStyle === 'midone' && <div>
            <label htmlFor="settings-midone-palette" className="block text-sm font-bold text-slate-700 mb-1">ألوان Midone</label>
            <select
              id="settings-midone-palette"
              aria-describedby="settings-midone-palette-hint"
              value={midonePalette}
              onChange={e => { const value = resolveMidonePalettePreference(e.target.value); setMidonePalette(value); setMidonePalettePreference(value); }}
              className="block w-full min-h-11 border border-slate-200 rounded-xl px-3 bg-slate-50/70 text-sm text-slate-900 focus:bg-white"
            >
              {Object.entries(MIDONE_PALETTES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <p id="settings-midone-palette-hint" className="text-xs text-slate-600 mt-1">هذا الجهاز فقط. لا يغيّر ألوان المؤسسة أو شاشات الهواء والواجهات الأخرى.</p>
          </div>}
          <div><label htmlFor="settings-text-scale" className="block text-sm font-bold text-slate-700 mb-1">حجم الخط</label><select id="settings-text-scale" aria-describedby="settings-text-scale-hint" value={textSize} onChange={e => { const value = e.target.value as TextScale; setTextSize(value); setTextScale(value); }} className={isClassic ? 'block w-full min-h-11 border border-slate-300 rounded-lg px-3 bg-white text-sm text-slate-900' : 'block w-full min-h-11 border border-slate-200 rounded-xl px-3 bg-slate-50/70 text-sm text-slate-900 focus:bg-white'}>{TEXT_SCALES.map(option => <option key={option.id} value={option.id}>{option.name}: {option.hint}</option>)}</select><p id="settings-text-scale-hint" className="text-xs text-slate-600 mt-1">يكبّر النص والأزرار والمسافات معاً.</p></div>
        </div>
        <div className="grid items-center gap-x-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-bold text-slate-700">مستوى الحركة
            <select aria-describedby="motion-hint" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-slate-900"
              value={motion} onChange={e => setMotionLevel(e.target.value as MotionLevel)}>
              {Object.entries(MOTION_LEVELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 min-h-11 text-sm font-bold text-slate-700">
            <input type="checkbox" checked={reducedMotion()} onChange={e => setReducedMotion(e.target.checked)} />تقليل الحركة
          </label>
          <p id="motion-hint" className="text-xs text-slate-600 sm:col-span-2">يُحفظ لحسابك على هذا الجهاز. يسري تفضيل تقليل الحركة في النظام دائمًا. يبقي الوضع المخفّف مؤشر الانتظار فقط.</p>
        </div>
        <details className="rounded-xl border border-slate-200 p-3">
          <summary className="cursor-pointer py-2 font-bold">معاينة ملف القراءة على هذا الجهاز</summary>
          <label>ملف التفضيلات
            <select className="ms-2 min-h-11 max-w-full rounded-lg border px-2" value={profile} onChange={event => setProfile(event.target.value as typeof profile)}>
              <option value="reading">قراءة موسّعة وحركة أقل</option>
              <option value="desk">جدول مضغوط</option>
              <option value="default">الحجم والحركة الافتراضيان</option>
            </select>
          </label>
          <div className="my-3 min-w-0 space-y-2 break-words rounded-lg bg-slate-50 p-3" style={{ fontSize: profile === 'reading' ? '1.3125rem' : profile === 'desk' ? '.9375rem' : '1rem' }}>
            <table className="w-full table-fixed text-start"><thead><tr><th>الخبر</th><th>الحالة</th></tr></thead>
              <tbody><tr><td>موجز الصباح</td><td>قيد المراجعة</td></tr></tbody></table>
            <label>معاينة المحرر<textarea className="block w-full rounded-lg border p-2" readOnly value="تبدأ النشرة في الثامنة صباحًا." /></label>
          </div>
          <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-3 text-white" onClick={() => {
            setTextScale(profileScale); setTextSize(profileScale);
            setReducedMotion(profile === 'reading');
          }}>تطبيق الملف على هذا الجهاز</button>
        </details>
      </section>}
      {isClassic && systemShortcuts && (
        <div className="workspace-actions flex min-w-0 flex-wrap items-center gap-2">
          {systemShortcuts}
        </div>
      )}
      {section === 'workLog' && canManageWorkLog && <WorkLogSettings embedded />}
      {section === 'project-types' && canManageProjectTypes && <ProjectTypeSettings key={currentSettingsUser.id} />}
      {section === 'cg' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') && <CgSettingsView />}
      {section === 'ograf' && canManageOgraf && <div className={panelCls}>
        <OgrafStudioSettings key={currentSettingsUser?.id} canChangeReviewPolicy={['ADMIN', 'SUPER_ADMIN'].includes(currentSettingsUser?.role ?? '')} />
        {import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS !== 'false' && RbacService.hasPermission(currentSettingsUser, 'media.view') &&
          <OgrafEditorialSettings key={JSON.stringify([currentSettingsUser?.id, currentSettingsUser?.stationId, currentSettingsUser?.departmentId])} />}
      </div>}
      {section === 'modules' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') && <ModuleAccessSettings />}
      {section === 'system' && <SettingsPanelTarget id="security"><section className={panelCls} aria-labelledby="settings-system-title">
        <div>
          <h2 id="settings-system-title" className="text-base font-bold text-slate-900">حالة الأمان والخادم</h2>
          <p className="text-xs text-slate-600 mt-0.5">يعرض هذا القسم القيم التي يضبطها الخادم عند التشغيل.</p>
        </div>
        {runtimeError ? <p role="alert" className="text-sm font-bold text-rose-700">{runtimeError}</p> : !runtime ? <p role="status" className="text-sm text-slate-600">جارٍ قراءة الحالة...</p> : <dl className={isClassic ? 'grid grid-cols-1 @4xl/settings:grid-cols-2 gap-x-6 text-sm' : 'grid grid-cols-1 @xl/settings:grid-cols-2 @6xl/settings:grid-cols-3 gap-x-6 text-sm'}>
          {([
            ['الإصدار', runtime.version, false],
            ['قاعدة البيانات', runtime.databaseHealthy ? 'سليمة' : 'تحتاج مراجعة', !runtime.databaseHealthy],
            ['مهلة الجلسة (ساعة)', runtime.sessionTtlHours, false],
            ['حد الطلبات في الدقيقة', runtime.rateLimitPerMinute, false],
            ['النسخ الدوري (ساعة)', runtime.backupIntervalHours || 'معطل', !runtime.backupIntervalHours],
            ['عدد النسخ المحلية المحتفظ بها', runtime.backupRetention, false],
            ['وجهة النسخ الخارجية', runtime.externalBackup ? 'معدة' : 'غير معدة', false],
            ['الوجهة السحابية', runtime.cloudBackup ? 'معدة' : 'غير معدة', false],
            ['كوكي الاتصال الآمن', runtime.secureCookie ? 'مفعلة' : 'غير مفعلة', !runtime.secureCookie],
          ] as [string, unknown, boolean][]).map(([key, value, attention]) => (
            <div key={key} className={isClassic
              ? 'flex items-baseline justify-between gap-3 border-b border-slate-200 py-2.5'
              : 'flex min-w-0 items-center justify-between gap-2 border-t border-slate-200 py-2.5'}>
              <dt className={isClassic ? 'text-slate-600' : 'text-xs font-medium text-slate-600'}>{key}</dt>
              <dd className={isClassic
                ? 'font-semibold break-words tabular-nums text-end'
                : 'flex flex-wrap items-center justify-end gap-1.5 font-semibold break-words tabular-nums text-end text-slate-900'}>
                <span dir={typeof value === 'number' || key === 'الإصدار' ? 'ltr' : undefined}>{String(value)}</span>
                {attention && <span className={`${isClassic ? 'ms-2 ' : ''}inline-flex items-center rounded-md bg-amber-100 px-1.5 py-0.5 text-2xs font-bold text-amber-900`}>يحتاج ضبطاً</span>}
              </dd>
            </div>
          ))}
        </dl>}
      </section></SettingsPanelTarget>}
      {section === 'ai' && canManageAi && <>
        <SettingsPanelTarget id="ai-workspace-assistant">
          <WorkspaceAssistantSettings key={JSON.stringify([currentSettingsUser.id, dataStore.workspaceDatabase(currentSettingsUser.id)])} />
        </SettingsPanelTarget>
        <AiSetupWizard encrypted={aiReadiness?.encrypted} generationEnabled={aiReadiness?.generationEnabled}
          catalogEnabled={runtime?.aiProviderCatalogAvailable ?? aiReadiness?.catalogEnabled} hasUsableProvider={aiConnectionConfigured}
          onOpen={id => {
            const region = document.getElementById('settings-panel-' + id);
            region?.scrollIntoView({ block: 'start' });
            region?.focus({ preventScroll: true });
          }} />
        {runtimeError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{runtimeError}</p>}
        {!runtime && !runtimeError && <p role="status" className="text-sm text-slate-600">جارٍ التحقق من حالة المزوّدين…</p>}
        {runtime?.aiProviderCatalogAvailable === true && !runtimeError &&
          <SettingsPanelTarget id="ai-providers"><AiProviderCatalog onConfigured={setAiConnectionConfigured} onSaved={() => setRuntimeRevision(value => value + 1)} /></SettingsPanelTarget>}
        <SettingsPanelTarget id="ai-workspace-local"><AiWorkspaceLocalSettings /></SettingsPanelTarget>
        <EditorialAssistanceSettings />
        <SettingsPanelTarget id="ai-service">
          <AiServicePreferences onReadiness={setAiReadiness} onSaved={() => setRuntimeRevision(value => value + 1)} />
        </SettingsPanelTarget>
        {!!runtime && !runtimeError && <SettingsPanelTarget id="ai-connection">
          <ProviderConnectionCheck provider="openai" availability={runtime.openAiConnectionCheck}
            reviewRequired={runtime.openAiConnectionCheckReviewRequired === true} />
          <ProviderConnectionCheck provider="gemini" availability={runtime.geminiConnectionCheck}
            reviewRequired={runtime.geminiConnectionCheckReviewRequired === true} />
          <ProviderConnectionCheck provider="openrouter" availability={runtime.openRouterConnectionCheck}
            reviewRequired={runtime.openRouterConnectionCheckReviewRequired === true} />
          {runtime.openRouterConnectionCheck === 'available' && <AiProviderAccountCredits />}
          <ProviderConnectionCheck provider="anthropic" availability={runtime.anthropicConnectionCheck}
            reviewRequired={runtime.anthropicConnectionCheckReviewRequired === true} />
          <ProviderConnectionCheck provider="deepseek" availability={runtime.deepSeekConnectionCheck}
            reviewRequired={runtime.deepSeekConnectionCheckReviewRequired === true} />
        </SettingsPanelTarget>}
        <SettingsPanelTarget id="ai-accounts"><GoogleAiSettings /></SettingsPanelTarget>
        <SettingsPanelTarget id="ai-quality"><AiStudioQualityCenter /></SettingsPanelTarget>
      </>}
      {section === 'system' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') &&
        <SettingsPanelTarget id="messages"><MessagePolicySettings /></SettingsPanelTarget>}
      {section === 'system' && <SettingsPanelTarget id="backup"><BackupReadinessSummary canOpenBackups={RbacService.hasPermission(apiService.getCurrentUser(), 'system.database_manage') && RbacService.canOpenScreen(apiService.getCurrentUser(), 'database')} /></SettingsPanelTarget>}
      {section === 'system' && <SettingsPanelTarget id="updates"><AppUpdatesPanel canManage={RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings')} /></SettingsPanelTarget>}

      {(section === 'station' || section === 'editorial') && (
        <div className={`grid grid-cols-1 ${isClassic ? 'gap-3' : 'gap-4'} ${section === 'station' ? '@6xl/settings:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}`}>
        {/* General Station Config */}
        <div id="settings-panel-identity" tabIndex={-1} className={panelCls}>
          <h2 className="text-base font-bold text-slate-900 border-b border-slate-100 pb-2 flex items-center gap-2">
            {section === 'station' ? <Tv className="w-4 h-4 text-blue-600" aria-hidden="true" /> : <FileText className="w-4 h-4 text-blue-600" aria-hidden="true" />}
            <span>{section === 'station' ? 'بيانات المؤسسة والبث' : 'الافتراضات التحريرية'}</span>
          </h2>

          <form onSubmit={handleSaveGeneral} className="space-y-4 text-sm" aria-busy={saving}>
            {draft.recovered && <p role="status" className="text-xs text-slate-700">استُعيدت مسودة من هذا الجهاز. راجع التعديلات قبل حفظها.</p>}
            <SettingsChangeReview changes={review} saving={saving}>
            <fieldset disabled={saving} aria-label="إعدادات المحطة والتحرير" className="min-w-0 space-y-4">
            {section === 'station' && <>
            <div>
              <label htmlFor="station-name-input" className={GENERAL_LABEL}>اسم القناة / المؤسسة الإعلامية</label>
              <input id="station-name-input" aria-describedby={generalError ? 'settings-error' : undefined} required maxLength={120} type="text" value={stationName} onChange={(e) => setStationName(e.target.value)} className={GENERAL_INPUT} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={GENERAL_LABEL}>اسم المؤسسة بالإنجليزية<input value={organizationNameEn} maxLength={120} onChange={e => setOrganizationNameEn(e.target.value)} dir="ltr" className={`${GENERAL_INPUT} mt-1 font-normal`} /></label>
              <label className={GENERAL_LABEL}>اسم قناة البث<input value={channelName} maxLength={120} onChange={e => setChannelName(e.target.value)} className={`${GENERAL_INPUT} mt-1 font-normal`} /></label>
            </div>
            <div>
              <label htmlFor="station-timezone-input" className={GENERAL_LABEL}>المنطقة الزمنية</label>
              <select id="station-timezone-input" aria-describedby={generalError ? 'settings-error' : 'station-time-basis'} value={timezone} onChange={(e) => setTimezone(e.target.value)} className={`${GENERAL_INPUT} font-mono`} dir="ltr">
                {[...new Set([...timezoneOptions, timezone])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </div>
            <div>
              <label className="flex items-center gap-2 min-h-11 font-bold text-slate-700"><input type="checkbox" checked={useStationTime} onChange={e => setUseStationTime(e.target.checked)} />اعتماد توقيت المحطة لجميع الزملاء</label>
              <p id="station-time-basis" role="status" className="text-xs text-slate-600">{useStationTime ? `تُعرض الأوقات وتُدخل بتوقيت ${timezone} على كل الأجهزة.` : 'يعمل كل زميل بتوقيت جهازه؛ لا تُطبق المنطقة المختارة على حقول المواعيد حتى تفعيل هذا الخيار.'}</p>
            </div>
            <StationImpactPreview previous={baseline} next={values} stations={stations} />
            <ColorPalettePicker value={colorPalette} onChange={setColorPalette} />
            <UiStylePicker value={uiStyle} onChange={setUiStyle} />
            </>}

            {section === 'editorial' && <EditorialDefaultsPanel stations={stations} members={apiService.getUsers()} defaults={defaults} baseline={baseline}
              previous={baseline.editorialByStation} overrides={overrides} onChange={(id, key, value) => {
                setGeneralError(null);
                if (id) setOverrides(previous => updateOverride(previous, stations, id, key, value));
                else if (value !== undefined) setDefaults(previous => ({ ...previous, [key]: value }));
              }} />}
            </fieldset>
            </SettingsChangeReview>
            {generalError && <p id="settings-error" role="alert" className="text-rose-700 font-bold">{generalError}</p>}
            <FormSaveBar className="workspace-actions max-sm:pe-10 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs" draft={draft} saving={saving} status={isSaved ? 'حُفظت الإعدادات على الخادم' : undefined}>
              <button type="submit" disabled={saving || !dirty} className={isClassic
                ? 'flex min-h-11 items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold transition-colors disabled:opacity-50'
                : 'flex min-h-11 items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold shadow-2xs transition-colors disabled:opacity-50'}>
                <Save className="w-4 h-4" aria-hidden="true" />
                <span>{saving ? 'جارٍ الحفظ...' : 'حفظ الإعدادات العامة'}</span>
              </button>
              <SettingsDiscardButton disabled={saving || !dirty} onDiscard={resetGeneral} />
            </FormSaveBar>
          </form>
        </div>

        {/* Team summary: the full directory lives in «المستخدمون والصلاحيات». */}
        {section === 'station' && <div id="settings-panel-directory" tabIndex={-1} className={panelCls + " @container self-start"}>
          <h2 className="text-base font-bold text-slate-900 border-b border-slate-100 pb-2 flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-600" aria-hidden="true" />
            <span>الفريق والصلاحيات</span>
          </h2>
          <div className="grid grid-cols-1 @[24rem]:grid-cols-3 gap-2 text-center">
            <div className={isClassic ? 'p-3 rounded-xl bg-slate-50 border border-slate-200' : 'p-3 rounded-xl bg-slate-50/80 border border-slate-200/80'}>
              <p className="text-lg font-extrabold text-slate-900 tabular-nums">{users.filter((u) => u.isActive !== false).length}</p>
              <p className="text-2xs font-medium text-slate-600">حساب نشط</p>
            </div>
            <div className={isClassic ? 'p-3 rounded-xl bg-slate-50 border border-slate-200' : 'p-3 rounded-xl bg-slate-50/80 border border-slate-200/80'}>
              <p className="text-lg font-extrabold text-slate-900 tabular-nums">{users.filter((u) => u.isActive === false).length}</p>
              <p className="text-2xs font-medium text-slate-600">موقوف</p>
            </div>
            <div className={isClassic ? 'p-3 rounded-xl bg-slate-50 border border-slate-200' : 'p-3 rounded-xl bg-slate-50/80 border border-slate-200/80'}>
              <p className="text-lg font-extrabold text-slate-900 tabular-nums">{users.filter((u) => u.twoFactorEnabled).length}</p>
              <p className="text-2xs font-medium text-slate-600">بالتحقق بخطوتين</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {users.slice(0, 10).map((u) => (
              <Avatar key={u.id} src={u.avatarUrl} name={u.fullName} className="w-8 h-8 rounded-full" />
            ))}
          </div>
          {onOpenUsers && (
            <button type="button" onClick={onOpenUsers} className={isClassic
              ? 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-700'
              : 'inline-flex min-h-11 items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 bg-white shadow-2xs hover:border-blue-300 hover:bg-blue-50/60 text-xs font-bold text-slate-800 transition-colors'}>
              <Users className="w-3.5 h-3.5" aria-hidden="true" /> إدارة المستخدمين والأدوار
            </button>
          )}
        </div>}
        </div>
      )}

      {section === 'editorial' && <SettingsPanelTarget id="news-templates"><NewsTemplatesSettings /></SettingsPanelTarget>}
      {section === 'editorial' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') && <SettingsPanelTarget id="stylebook"><EditorialPublishingSettings /></SettingsPanelTarget>}
      {section === 'editorial' && <SettingsPanelTarget id="pronunciation"><PronunciationSettings /></SettingsPanelTarget>}
      {section === 'production' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') && (
        <SettingsPanelTarget id="workflow"><WorkflowDesigner onBeforeChange={prepareSectionLeave}
          onOpenStepTypes={() => void chooseSection('stations')}
          onOpenTemplates={RbacService.hasPermission(apiService.getCurrentUser(), 'cards.manage') && RbacService.canOpenScreen(apiService.getCurrentUser(), 'cards')
            ? () => navigateTo.emit('/cards') : undefined}
        /></SettingsPanelTarget>
      )}
      {section === 'bulletins' && <BulletinTypesSettings />}
      {section === 'production' && <SettingsPanelTarget id="production-lists"><ProductionListsSettings currentUser={apiService.getCurrentUser()} /></SettingsPanelTarget>}
      {section === 'programme-types' && RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings') &&
        RbacService.canUseModule(apiService.getCurrentUser(), 'programmes') && <SettingsPanelTarget id="programme-types"><ProgramTypesSettings currentUser={apiService.getCurrentUser()} /></SettingsPanelTarget>}
      {section === 'airDisplay' && <AirDisplaySettings />}
      {section === 'stations' && <StationsSettings />}
      {section === 'departments' && <DepartmentsSettings />}
      {section === 'structure' && <OrgStructureSettings onOpenSection={(next) => void chooseSection(next)} />}
      {section === 'monitor' && <SystemMonitor />}
      {section === 'storage' && <StorageSettings />}
      {section === 'categories' && (
      <div className={panelCls}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-800 flex items-center gap-2">
                <span>تصنيفات الأخبار وألوانها</span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold tabular-nums">
                  {countLabel(categories.length, { one: 'تصنيف واحد', two: 'تصنيفان', few: 'تصنيفات', many: 'تصنيفاً', zero: 'لا تصنيفات' })}
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                تصنّف المواد الإخبارية وتلوّنها في القوائم ومحرر الأخبار. ترتيبها هنا هو ترتيبها في القوائم. تختلف عن «الأقسام الإدارية».
              </p>
            </div>
          </div>
        </div>

        {/* Categories Overview & Creation Grid */}
        <div className="grid grid-cols-1 2xl:grid-cols-12 gap-4">
          {/* Create New Category Form (5 cols on lg) */}
          <div className="order-last 2xl:order-none 2xl:col-span-5 bg-slate-50/80 p-3 sm:p-4 rounded-xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800 flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-600" />
                <span>إضافة تصنيف جديد</span>
              </h3>
            </div>

            <form onSubmit={handleAddCategory} className="space-y-3.5 text-xs">
              {/* Arabic Name */}
              <div>
                <label htmlFor="new-cat-name-ar-input" className="block font-bold text-slate-700 mb-1">
                  اسم التصنيف بالعربية <span className="text-rose-700" aria-hidden="true">*</span>
                </label>
                <div className="relative">
                  <input
                    id="new-cat-name-ar-input"
                    type="text"
                    required
                    value={newCatNameAr}
                    onChange={(e) => {
                      setNewCatNameAr(e.target.value);
                      if (!newCatSlug) {
                        setNewCatSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'));
                      }
                    }}
                    placeholder="مثال: ذكاء اصطناعي، طاقة وبيئة..."
                    className="w-full min-h-11 ps-3 pe-11 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-medium"
                  />
                  {newCatNameAr && (
                    <button
                      type="button"
                      onClick={() => setNewCatNameAr('')}
                      aria-label="مسح اسم التصنيف"
                      className="absolute end-0 top-1/2 -translate-y-1/2 grid min-h-11 min-w-11 place-items-center text-slate-500 hover:text-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="new-cat-parent" className="block font-bold text-slate-700 mb-1">التصنيف الرئيسي</label>
                <select id="new-cat-parent" value={newCatParentId} onChange={(e) => setNewCatParentId(e.target.value)} className="w-full min-h-11 px-3 py-2 border border-slate-300 rounded-xl bg-white">
                  <option value="">بدون تصنيف رئيسي</option>
                  {categoryEntries.map(({ category, path }) => <option key={category.id} value={category.id}>{path}</option>)}
                </select>
              </div>

              {/* English Name & Slug */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-cat-name-en-input" className="block font-bold text-slate-700 mb-1">الاسم بالإنجليزية</label>
                  <input
                    id="new-cat-name-en-input"
                    type="text"
                    value={newCatNameEn}
                    onChange={(e) => setNewCatNameEn(e.target.value)}
                    placeholder="e.g. Technology"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-mono"
                    dir="ltr"
                    autoCapitalize="none"
                    spellCheck="false"
                  />
                </div>
                <div>
                  <label htmlFor="new-cat-slug-input" className="block font-bold text-slate-700 mb-1">المعرف (Slug)</label>
                  <input
                    id="new-cat-slug-input"
                    type="text"
                    value={newCatSlug}
                    onChange={(e) => setNewCatSlug(e.target.value)}
                    placeholder="e.g. tech"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-mono"
                    dir="ltr"
                    autoCapitalize="none"
                    spellCheck="false"
                  />
                </div>
              </div>

              {/* Color Picker & Curated Swatches */}
              <div>
                <label htmlFor="new-cat-color-picker" className="block font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Palette className="w-3.5 h-3.5 text-blue-600" />
                    <span>لون التصنيف المخصص</span>
                  </span>
                  <span className="font-mono text-2xs text-slate-500 bg-white px-2 py-0.5 rounded border border-slate-200">
                    {newCatColor}
                  </span>
                </label>

                <div className="flex items-center gap-2 mb-2">
                  <input
                    id="new-cat-color-picker"
                    type="color"
                    value={newCatColor}
                    onChange={(e) => setNewCatColor(e.target.value)}
                    className="w-10 h-10 p-0.5 border border-slate-300 rounded-xl cursor-pointer shrink-0 bg-white shadow-2xs"
                    title="اختر لوناً مخصصاً بدقة"
                  />
                  <input
                    id="new-cat-color-hex"
                    type="text"
                    value={newCatColor}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewCatColor(val.startsWith('#') ? val : `#${val}`);
                    }}
                    placeholder="#2563eb"
                    pattern="^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$"
                    maxLength={7}
                    dir="ltr"
                    className="w-24 px-2.5 py-2 border border-slate-300 rounded-xl text-xs font-mono font-bold bg-white focus:ring-2 focus:ring-blue-500 uppercase"
                    title="رمز اللون بنظام Hex مثل #2563eb"
                  />
                  <div className="text-2xs text-slate-500 leading-tight">
                    انقر على المربع اللوني، أو اكتب كود Hex، أو اختر نموذجاً من الأسفل.
                  </div>
                </div>

                {/* Preset Color Swatches */}
                <div className="flex flex-wrap gap-1.5 p-2 bg-white rounded-xl border border-slate-200/80">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setNewCatColor(c.hex)}
                      title={c.name}
                      className={`w-6 h-6 rounded-lg transition-transform ${
                        newCatColor.toLowerCase() === c.hex.toLowerCase()
                          ? 'ring-2 ring-offset-2 ring-slate-800 scale-110'
                          : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>
              </div>

              {/* Description */}
              <div>
                <label htmlFor="new-cat-desc-input" className="block font-bold text-slate-700 mb-1">وصف موجز لنطاق التغطية</label>
                <textarea
                  id="new-cat-desc-input"
                  rows={2}
                  value={newCatDesc}
                  onChange={(e) => setNewCatDesc(e.target.value)}
                  placeholder="وصف طبيعة الأخبار والمواد التابعة لهذا التصنيف..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 resize-none"
                />
              </div>

              {/* Live Preview Card */}
              <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                <div className="text-2xs font-bold text-slate-500">معاينة الشارة</div>
                <div className="flex items-center gap-3">
                  <span
                    className="px-3 py-1 rounded-lg text-xs font-bold border flex items-center gap-1.5 transition-all shadow-2xs"
                    style={{
                      backgroundColor: `${newCatColor}15`,
                      color: newCatColor,
                      borderColor: `${newCatColor}40`,
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: newCatColor }}
                    />
                    <span>{newCatNameAr || 'اسم التصنيف'}</span>
                  </span>

                  <span className="text-2xs text-slate-500 font-mono">
                    {newCatNameEn ? `(${newCatNameEn})` : ''}
                  </span>
                </div>
              </div>

              <FormSaveBar docked={false} saving={savingCategory && !editingCategory}>
                <button type="submit" disabled={savingCategory}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
                  <Plus className="size-4" aria-hidden="true" />
                  {savingCategory && !editingCategory ? 'جارٍ الحفظ...' : 'إضافة التصنيف'}
                </button>
                <SettingsDiscardButton disabled={savingCategory || !newCategoryDirty} onDiscard={() => void cancelInlineCreation(resetNewCategory)} label="إلغاء إضافة التصنيف" />
              </FormSaveBar>
            </form>

            {/* Presets Quick Insert */}
            <div className="pt-2 border-t border-slate-200">
              <span className="text-2xs font-bold text-slate-500 block mb-1.5">
                تصنيفات مقترحة:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_CATEGORIES.map((preset) => (
                  <button
                    key={preset.nameAr}
                    type="button"
                    onClick={() => {
                      setNewCatNameAr(preset.nameAr);
                      setNewCatNameEn(preset.nameEn);
                      setNewCatSlug(preset.nameEn.toLowerCase().replace(/\s+/g, '-'));
                      setNewCatColor(preset.color);
                      setNewCatDesc(preset.desc);
                    }}
                    className="text-2xs bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-700 px-2 py-1 rounded-lg transition-colors border border-slate-200 flex items-center gap-1.5"
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: preset.color }} />
                    <Plus className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>{preset.nameAr}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Categories List & Management Table (7 cols on lg) */}
          <div className="2xl:col-span-7 space-y-3">
            {/* Search & Stats Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                  aria-label="البحث في التصنيفات"
                  placeholder="ابحث بالاسم أو المعرف..."
                  className="w-full min-h-11 ps-9 pe-11 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500"
                />
                {categorySearch && (
                  <button
                    type="button"
                    onClick={() => setCategorySearch('')}
                    aria-label="مسح البحث"
                    className="absolute end-0 top-1/2 -translate-y-1/2 grid min-h-11 min-w-11 place-items-center text-slate-500 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="text-xs text-slate-500 shrink-0 font-medium">
                {filteredCategories.length} من {categories.length}
              </div>
            </div>

            {/* Category Cards List */}
            <div className="space-y-2.5">
              {filteredCategories.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-500 text-xs">
                  لا توجد تصنيفات مطابقة لـ«{categorySearch}».
                </div>
              ) : (
                filteredCategories.map(({ category: cat, path, depth }) => {
                  const color = cat.colorCode || cat.color || '#2563eb';
                  const siblings = categorySiblings(cat);
                  const position = siblings.findIndex((c) => c.id === cat.id);
                  const countById = newsCountByCategory[cat.id] || 0;
                  const countByName = newsCountByCategory[cat.nameAr] || 0;
                  const totalNews = Math.max(countById, countByName);

                  return (
                    <div
                      key={cat.id}
                      style={{ marginInlineStart: Math.min(depth, 3) * 8 }}
                      className="p-3.5 bg-white hover:bg-slate-50/60 rounded-xl border border-slate-200 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs hover:border-slate-300 group"
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0">
                        {/* Dynamic Color Circle */}
                        <div
                          className="w-8 h-8 rounded-xl shrink-0 flex items-center justify-center font-bold text-white shadow-2xs border"
                          style={{
                            backgroundColor: color,
                            borderColor: `${color}60`,
                          }}
                        >
                          <Tag className="w-4 h-4 text-white" />
                        </div>

                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <strong className="text-slate-800 text-xs sm:text-sm font-bold">
                              {cat.nameAr}
                            </strong>
                            {cat.nameEn && (
                              <span className="text-2xs text-slate-500 font-mono" dir="ltr">
                                {cat.nameEn}
                              </span>
                            )}
                            <span
                              dir="ltr"
                              className="text-2xs font-mono px-1.5 py-0.5 rounded font-bold border"
                              style={{
                                backgroundColor: `${color}15`,
                                color: color,
                                borderColor: `${color}30`,
                              }}
                            >
                              {color}
                            </span>
                          </div>

                          {depth > 0 && <p className="text-2xs text-slate-600 break-words">{path}</p>}
                          {cat.description ? (
                            <p className="text-2xs text-slate-500 line-clamp-1">{cat.description}</p>
                          ) : (
                            <p className="text-2xs text-slate-500 font-mono">slug: {cat.slug || cat.id}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                        {/* News count badge */}
                        <span
                          className="text-2xs font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200"
                          title="عدد الأخبار المرتبطة بهذا التصنيف"
                        >
                          {countLabel(totalNews, { ...AR.news, zero: 'لا أخبار' })}
                        </span>

                        {!categories.some(row => row.parentId === cat.id || row.mergedIntoId === cat.id) &&
                          <details className="min-w-0 text-xs">
                            <summary className="cursor-pointer py-2 text-blue-800">{cat.mergedIntoId ? 'مدمج مع ' + categories.find(row => row.id === cat.mergedIntoId)?.nameAr : 'دمج التصنيف'}</summary>
                            {!cat.mergedIntoId && <select className="min-h-11 max-w-full rounded border" aria-label={'دمج ' + cat.nameAr + ' مع'} value={mergeTargets[cat.id] ?? ''}
                              onChange={event => setMergeTargets({ ...mergeTargets, [cat.id]: event.target.value })}>
                              <option value="">اختر التصنيف المستقبِل</option>
                              {categoryEntries.filter(row => row.category.id !== cat.id && !row.category.mergedIntoId).map(row =>
                                <option key={row.category.id} value={row.category.id}>{row.path}</option>)}
                            </select>}
                            <button type="button" className="min-h-11 px-2 font-bold text-blue-800 disabled:opacity-50"
                              disabled={savingCategory || !cat.mergedIntoId && !mergeTargets[cat.id]} onClick={() => void reviewMerge(cat)}>
                              {cat.mergedIntoId ? 'تراجع عن الدمج' : 'مراجعة الدمج'}
                            </button>
                          </details>}
                        {/* Action Buttons */}
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={reordering || position <= 0}
                            onClick={() => void moveCategory(cat, -1)}
                            className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
                            aria-label={`نقل تصنيف ${cat.nameAr} إلى الأعلى`}
                            title="نقل إلى الأعلى"
                          >
                            <ChevronUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={reordering || position < 0 || position >= siblings.length - 1}
                            onClick={() => void moveCategory(cat, 1)}
                            className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
                            aria-label={`نقل تصنيف ${cat.nameAr} إلى الأسفل`}
                            title="نقل إلى الأسفل"
                          >
                            <ChevronDown className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={`تعديل تصنيف ${cat.nameAr}`}
                            onClick={() => handleStartEdit(cat)}
                            className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors"
                            title="تعديل بيانات ولون التصنيف"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            aria-label={`حذف تصنيف ${cat.nameAr}`}
                            onClick={() => {
                              if (categories.some(category => category.parentId === cat.id)) {
                                notify({ type: 'warning', message: CATEGORY_HAS_CHILDREN });
                                return;
                              }
                              const inUse = (newsList || []).filter((n) => n.categoryId === cat.id).length;
                              if (inUse > 0) {
                                notify({ type: 'warning', message: `لا يمكن حذف تصنيف (${cat.nameAr}) لأنه مرتبط بـ${countLabel(inUse, AR.item)}. انقل المواد إلى تصنيف آخر أولاً.` });
                                return;
                              }
                              setCategoryToDelete(cat);
                            }}
                            className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                            title="حذف هذا التصنيف"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      )}

      {section === 'sources' && (
        <div className="max-w-4xl space-y-4">
        {RbacService.hasPermission(currentSettingsUser, 'system.settings') && ['SUPER_ADMIN', 'ADMIN'].includes(currentSettingsUser?.role || '') && <>
          <TelegramSourceBotSettings />
          <XSourceSettings />
        </>}
        {/* News Sources Manager */}
        <div className={panelCls}>
          <div className="border-b border-slate-100 pb-2">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-blue-600" aria-hidden="true" />
              <span>المصادر المعتمدة</span>
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">الوكالات والمراسلون والجهات التي تُنسب إليها المواد. اضبط لكل مصدر طريقة الرصد المناسبة: خلاصة، صفحة ويب، تقارير ReliefWeb أو قناة مدعومة.</p>
          </div>

          <SourceCatalogue disabled={addingSource || newSourceDirty} onPrepare={entry => {
            setCatalogueSource(entry);
            setNewSourceName(entry.name);
            setNewSourceType('جهة رسمية');
            document.getElementById('new-source-name-input')?.focus();
          }} />
          <form onSubmit={handleAddSource} className="space-y-2" aria-busy={addingSource}>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <div className="relative">
                <label htmlFor="new-source-name-input" className="sr-only">اسم الوكالة أو المصدر</label>
                <input
                  id="new-source-name-input"
                  type="text"
                  required
                  value={newSourceName}
                  onChange={(e) => { setNewSourceName(e.target.value); if (!e.target.value.trim()) setCatalogueSource(null); }}
                  placeholder="اسم الوكالة / المصدر..."
                  className="w-full min-h-11 ps-3 pe-11 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {newSourceName && (
                  <button
                    type="button"
                    onClick={() => { setNewSourceName(''); setCatalogueSource(null); }}
                    className="absolute end-0 top-1/2 -translate-y-1/2 grid min-h-11 min-w-11 place-items-center text-slate-500 hover:text-slate-600"
                    aria-label="مسح اسم المصدر"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="relative">
                <label htmlFor="new-source-type-input" className="sr-only">نوع المصدر</label>
                <input
                  id="new-source-type-input"
                  type="text"
                  list="source-type-suggestions"
                  value={newSourceType}
                  onChange={(e) => setNewSourceType(e.target.value)}
                  placeholder="نوع المصدر..."
                  className="w-full min-h-11 ps-3 pe-11 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {newSourceType && (
                  <button
                    type="button"
                    onClick={() => setNewSourceType('')}
                    className="absolute end-0 top-1/2 -translate-y-1/2 grid min-h-11 min-w-11 place-items-center text-slate-500 hover:text-slate-600"
                    aria-label="مسح نوع المصدر"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div>
                <label htmlFor="new-source-reliability-input" className="sr-only">موثوقية المصدر من 1 إلى 5</label>
                <select
                  id="new-source-reliability-input"
                  value={newSourceReliability}
                  onChange={(e) => setNewSourceReliability(Number(e.target.value))}
                  title="موثوقية المصدر"
                  className="w-full min-h-11 sm:min-h-0 px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  {RELIABILITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>موثوقية {o.label}</option>)}
                </select>
              </div>
              <button
                type="submit"
                disabled={addingSource}
                className="min-h-11 sm:min-h-0 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold disabled:opacity-50"
              >
                {addingSource ? 'جارٍ الإضافة...' : 'إضافة مصدر'}
              </button>
              <SettingsDiscardButton disabled={addingSource || !newSourceDirty} onDiscard={() => void cancelInlineCreation(resetNewSource)} label="إلغاء إضافة المصدر" />
            </div>
            {catalogueSource && <p className="text-xs text-slate-600">سيُحفظ رابط الصفحة دون تشغيل المتابعة: <bdi dir="ltr" className="break-all">{catalogueSource.url}</bdi></p>}
            <datalist id="source-type-suggestions">
              {SOURCE_TYPE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
            </datalist>
            <div className="flex flex-wrap gap-1">
              {['وكالة رويترز', 'وكالة فرانس برس', 'واس السعودية', 'بلومبرغ نيوز', 'مراسل ميداني'].map((srcPreset) => (
                <button
                  key={srcPreset}
                  type="button"
                  onClick={() => {
                    setCatalogueSource(null);
                    setNewSourceName(srcPreset);
                    setNewSourceType(srcPreset.includes('وكالة') ? 'وكالة أنباء عالمية' : 'مراسل خاص');
                  }}
                  className="inline-flex items-center gap-1 min-h-8 text-2xs bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 px-2 rounded-lg transition-colors"
                >
                  <Plus className="w-3 h-3" aria-hidden="true" />
                  {srcPreset}
                </button>
              ))}
            </div>
          </form>

          <div className="space-y-2">
            {sources.map((src) => (
              <div key={src.id} id={`source-row-${src.id}`} className={`p-2.5 bg-slate-50 rounded-lg border text-xs scroll-mt-24 ${focusSourceId === src.id ? 'border-blue-600 ring-2 ring-blue-500' : 'border-slate-200'}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <strong className="text-slate-800 block break-words">{src.name}</strong>
                  <span className="text-2xs text-slate-500">{sourceTypeLabel(src.type)}</span>
                  {src.feedUrl && (
                    <span className={`block text-2xs font-bold ${src.feedEnabled ? 'text-emerald-700' : 'text-slate-500'}`}>
                      {monitoringLabel(src)}
                      {src.feedEnabled && <FeedStatusLabel feed={feedChecks.get(src.id)} />}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 sm:gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleStartEditSource(src)}
                    className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg"
                    title="تعديل اسم المصدر ونوعه وموثوقيته"
                    aria-label={`تعديل المصدر ${src.name}`}
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-expanded={feedEditingId === src.id}
                    onClick={() => setFeedEditingId(feedEditingId === src.id ? null : src.id)}
                    className={`min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center rounded-lg hover:bg-blue-50 ${feedEditingId === src.id ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:text-blue-700'}`}
                    title="إعداد متابعة القنوات والصفحات وخلاصات RSS"
                    aria-label={`إعداد متابعة المصدر ${src.name} · RSS والقنوات`}
                  >
                    <Rss className="w-4 h-4" />
                  </button>
                  <span className="text-2xs text-slate-600 font-bold tabular-nums whitespace-nowrap">
                    موثوقية <span dir="ltr">{src.reliabilityScore}/5</span>
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      const inUse = (newsList || []).filter((n) => n.sourceId === src.id).length;
                      if (inUse > 0) {
                        notify({ type: 'warning', message: `لا يمكن حذف المصدر (${src.name}) لأنه مرتبط بـ ${inUse} مادة إخبارية.` });
                        return;
                      }
                      if ((await confirmDialog(`حذف المصدر (${src.name}) نهائياً؟`))) onDeleteSource(src.id);
                    }}
                    className="min-h-11 min-w-11 lg:min-h-9 lg:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-lg"
                    aria-label={`حذف المصدر ${src.name}`}
                    title="حذف المصدر"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              {feedEditingId === src.id && (
                <SourceFeedEditor source={src} onSave={onSaveSource} onClose={() => setFeedEditingId(null)} />
              )}
              </div>
            ))}
          </div>
        </div>

        </div>
      )}

      {section === 'datetime' && (
        <section className={panelCls}>
          <h3 className="text-sm font-bold text-slate-800 border-b border-slate-100 pb-2 flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-blue-600" />
            <span>التاريخ والوقت للمحطة</span>
          </h3>
          <StationDateTimeSettings canEdit={RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings')} />
        </section>
      )}

      {section === 'data' && <DataLifecycleSettingsPanel backupMsg={backupMsg} onExport={handleExportBackup} onImport={handleImportBackup} />}

      </div>
      </SettingsFormGuardContext.Provider>
      </div>

      {/* MODAL: EDIT CATEGORY */}
      {editingCategory && (
        <FormPage
          isOpen={true}
          onClose={() => { if (savingCategory) return false; setEditingCategory(null); }}
          title={`تعديل التصنيف: ${editingCategory.nameAr}`}
          subtitle="تعديل اسم التصنيف ولونه وموقعه ضمن التصنيفات"
          maxWidth="lg"
        >
          <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
            <div>
              <label htmlFor="edit-cat-name-ar-input" className="block font-bold text-slate-700 mb-1">
                اسم التصنيف بالعربية <span className="text-rose-700" aria-hidden="true">*</span>
              </label>
              <input
                id="edit-cat-name-ar-input"
                type="text"
                required
                value={editNameAr}
                onChange={(e) => setEditNameAr(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-bold text-slate-800"
              />
            </div>

            <div>
              <label htmlFor="edit-cat-parent" className="block font-bold text-slate-700 mb-1">التصنيف الرئيسي</label>
              <select id="edit-cat-parent" value={editParentId} onChange={(e) => setEditParentId(e.target.value)} className="w-full min-h-11 px-3 py-2 border border-slate-300 rounded-xl bg-white">
                <option value="">بدون تصنيف رئيسي</option>
                {categoryEntries.filter(({ category }) => !editingBranch?.has(category.id)).map(({ category, path }) => <option key={category.id} value={category.id}>{path}</option>)}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-cat-name-en-input" className="block font-bold text-slate-700 mb-1">الاسم بالإنجليزية</label>
                <input
                  id="edit-cat-name-en-input"
                  type="text"
                  value={editNameEn}
                  onChange={(e) => setEditNameEn(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-mono"
                  dir="ltr"
                  autoCapitalize="none"
                  spellCheck="false"
                />
              </div>
              <div>
                <label htmlFor="edit-cat-slug-input" className="block font-bold text-slate-700 mb-1">المعرف (Slug)</label>
                <input
                  id="edit-cat-slug-input"
                  type="text"
                  value={editSlug}
                  onChange={(e) => setEditSlug(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 font-mono"
                  dir="ltr"
                  autoCapitalize="none"
                  spellCheck="false"
                />
              </div>
            </div>

            {/* Edit Color & Palette */}
            <div>
              <label htmlFor="edit-cat-color-picker" className="block font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                <span>تخصيص اللون</span>
                <span className="font-mono text-2xs text-slate-500">{editColor}</span>
              </label>
              <div className="flex items-center gap-2 mb-2">
                <input
                  id="edit-cat-color-picker"
                  type="color"
                  value={editColor}
                  onChange={(e) => setEditColor(e.target.value)}
                  className="w-10 h-10 p-0.5 border border-slate-300 rounded-xl cursor-pointer shrink-0 bg-white"
                />
                <input
                  id="edit-cat-color-hex"
                  type="text"
                  value={editColor}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditColor(val.startsWith('#') ? val : `#${val}`);
                  }}
                  placeholder="#2563eb"
                  pattern="^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$"
                  maxLength={7}
                  dir="ltr"
                  className="w-24 px-2.5 py-2 border border-slate-300 rounded-xl text-xs font-mono font-bold bg-white focus:ring-2 focus:ring-blue-500 uppercase"
                  title="رمز اللون بنظام Hex"
                />
                <span className="text-2xs text-slate-500">
                  انقر لاختيار لون دقيق أو اكتب كود Hex أو اختر من النماذج أدناه:
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 p-2 bg-slate-50 rounded-xl border border-slate-200">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    onClick={() => setEditColor(c.hex)}
                    title={c.name}
                    className={`w-6 h-6 rounded-lg transition-transform ${
                      editColor.toLowerCase() === c.hex.toLowerCase()
                        ? 'ring-2 ring-offset-2 ring-slate-800 scale-110'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            </div>

            {/* Description */}
            <div>
              <label htmlFor="edit-cat-desc-input" className="block font-bold text-slate-700 mb-1">الوصف ونطاق التغطية</label>
              <textarea
                id="edit-cat-desc-input"
                rows={2}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-blue-500 resize-none"
              />
            </div>

            {/* Live Preview */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
              <span className="text-2xs font-bold text-slate-500 block uppercase">
                معاينة الشارة بعد التعديل:
              </span>
              <span
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold border"
                style={{
                  backgroundColor: `${editColor}15`,
                  color: editColor,
                  borderColor: `${editColor}35`,
                }}
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: editColor }} />
                <span>{editNameAr || 'اسم التصنيف'}</span>
              </span>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingCategory(null)}
                className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl text-xs font-bold transition-colors"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingCategory}
                className="min-h-11 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{savingCategory ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}</span>
              </button>
            </div>
          </form>
        </FormPage>
      )}

      {/* EDIT SOURCE */}
      {editingSource && (
        <FormPage
          isOpen={true}
          onClose={() => { if (savingSource) return false; setEditingSource(null); }}
          title={`تعديل المصدر: ${editingSource.name}`}
          subtitle="يتحدث الاسم الجديد في الأخبار ومواد الوكالات المرتبطة بالمصدر"
          maxWidth="md"
        >
          <form onSubmit={handleSaveSourceEdit} className="space-y-4 text-sm" aria-busy={savingSource}>
            <fieldset disabled={savingSource} className="space-y-4">
              <div>
                <label htmlFor="edit-source-name-input" className="block font-bold text-slate-700 mb-1">
                  اسم المصدر <span className="text-red-600">*</span>
                </label>
                <input
                  id="edit-source-name-input"
                  type="text"
                  required
                  maxLength={120}
                  value={editSourceName}
                  onChange={(e) => { setEditSourceName(e.target.value); setSourceError(null); }}
                  aria-invalid={!!sourceError}
                  aria-describedby={sourceError ? 'edit-source-error' : undefined}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label htmlFor="edit-source-type-input" className="block font-bold text-slate-700 mb-1">نوع المصدر</label>
                <input
                  id="edit-source-type-input"
                  type="text"
                  list="source-type-suggestions-edit"
                  maxLength={80}
                  value={editSourceType}
                  onChange={(e) => setEditSourceType(e.target.value)}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
                <datalist id="source-type-suggestions-edit">
                  {SOURCE_TYPE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
                </datalist>
              </div>
              <div>
                <label htmlFor="edit-source-reliability-input" className="block font-bold text-slate-700 mb-1">الموثوقية (من 1 إلى 5)</label>
                <select
                  id="edit-source-reliability-input"
                  value={editSourceReliability}
                  onChange={(e) => setEditSourceReliability(Number(e.target.value))}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  {RELIABILITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            </fieldset>
            {sourceError && <p id="edit-source-error" role="alert" className="text-rose-700 font-bold">{sourceError}</p>}
            <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-200">
              <button
                type="button"
                disabled={savingSource}
                onClick={() => setEditingSource(null)}
                className="min-h-11 px-4 text-slate-700 hover:bg-slate-100 rounded-lg font-bold disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingSource}
                className="min-h-11 px-5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{savingSource ? 'جارٍ الحفظ...' : sourceError ? 'إعادة محاولة الحفظ' : 'حفظ المصدر'}</span>
              </button>
            </div>
          </form>
        </FormPage>
      )}

      {/* CONFIRM DELETE CATEGORY DIALOG */}
      {categoryToDelete && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setCategoryToDelete(null)}
          onConfirm={handleConfirmDelete}
          title={`تأكيد حذف التصنيف (${categoryToDelete.nameAr})`}
          message={
            `حذف تصنيف (${categoryToDelete.nameAr})؟ لا يمكن استرجاعه إلا بإعادة إنشائه.`
          }
          confirmLabel="نعم، حذف التصنيف"
          cancelLabel="تراجع"
          isDestructive={true}
        />
      )}

    </div>
  );
};
function FeedStatusLabel({ feed }: { feed?: WireFeedStatus }) {
  if (!feed) return <span className="block text-slate-500">لا توجد قراءة متاحة</span>;
  const state = feedActivity(feed);
  const time = (at: string) => new Date(at).toLocaleString('ar');
  return <span className={`block ${state === 'offline' ? 'text-rose-700' : state === 'silent' ? 'text-amber-800' : 'text-slate-600'}`}>
    {state === 'offline' ? 'تعذّر الاتصال' : state === 'silent' ? 'متصل بلا جديد منذ يوم أو أكثر' : 'متصل'}
    {' · آخر فحص ' + time(feed.checkedAt)}{feed.lastContentAt ? ' · آخر مادة ' + time(feed.lastContentAt) : ' · لم تصل مادة بعد'}
  </span>;
}
