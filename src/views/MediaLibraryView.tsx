import { useQueueFilter } from '../hooks/useQueueFilter';
import { SelectionCheckbox } from '../components/common/SelectionCheckbox';
import { MediaDestinations } from '../components/media/MediaDestinations';
import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { CollectionPager } from '../components/common/CollectionPager';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { inDayRange } from '../services/logFilters';
import { stationTimeZone } from '../shared/dates';
import { confirmDialog } from '../services/dialogs';
import { matchesQuery } from '../shared/search';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { VIDEO_STATUSES, isVideoReady, videoStatusName } from '../shared/production';
import { FormPage } from '../components/common/FormPage';
import { RbacService } from '../services/rbacService';
import { AddMediaToProject } from '../components/media/AddMediaToProject';
import { confirmSaved } from '../services/confirmSave';
import { notify } from '../services/notify';
import { navigateTo } from '../services/uiEvents';
import { useUiStyle } from '../hooks/useUiStyle';
import { AR, countLabel } from '../shared/arabicPlural';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ACCEPTED_UPLOAD_TYPES, UploadedFile, canCorrectUploadFolder, discardMediaUpload, mediaTypeForMime, mediaUploadFolder, readMediaDuration, unsupportedMediaDocument, uploadDestinationFile, uploadMediaFile } from '../services/mediaUpload';
import { UploadPreview } from '../components/media/UploadPreview';
import { storageClient, type ExternalSource, type ImportedFile } from '../services/storageClient';
import { withRequestDeadline } from '../services/http';
import { ExternalFilePicker, availableSources } from '../components/media/ExternalFilePicker';
import { MediaFolderBar, MediaFolderSidebar, useMediaFolders } from '../components/media/MediaFolderBar';
import { useLibraryDrop } from '../components/media/LibraryDrop';
import { LibraryStorageFiles } from '../components/media/LibraryStorageFiles';
import { assignedWorkOnly } from '../shared/assignedWork';
import { ensureLibraryDay, libraryDayFolder, libraryDayPath } from '../services/mediaLibraryDay';
import { MediaSourceFilter, MediaUploadDestination, mediaUploadId, useMediaStorageFilter, useMediaStorageInventory, type UploadDestination } from '../components/media/MediaStorageControls';
import { MediaEditorialPanel } from '../components/media/MediaEditorialPanel';
import { defaultMediaPlace, MediaStorageBadge, NamedMediaDestinationPicker, preferredMediaDestination, StoragePlaceLine, useNamedMediaDestinations } from '../components/media/MediaStoragePlace';
import { MediaQuoteDialog } from '../components/media/MediaQuoteDialog';
import { ExternalLinkPanel } from '../components/common/ExternalLinkPanel';
import { mediaRightsIssue, type MediaTranscriptSegment } from '../shared/mediaEditorial';
import { MEDIA_STORAGE_SERVICES, TARGET_NAMES, type StorageLocations, type StorageStatus } from '../shared/storage';
import { MediaThumbnail } from '../components/media/MediaThumbnail';
import { assetBytes, assetLink, AssetMenu, AssetOptions, byteLabel, CopyMediaLink, copyPreviewPosition, explorerAction, MediaInspector, stringList, useExplorerPreference } from '../components/media/MediaExplorer';
import { stationsOf } from '../shared/stations';
import { departmentsOf } from '../shared/departments';
import { sharedTerminalEnabled } from '../services/sharedTerminal';
import { Columns3, GalleryHorizontal, TableProperties, Star, PanelLeftOpen, Bookmark, UploadCloud, Image as ImageIcon, Video, Music, FileText, Search, SlidersHorizontal, ChevronDown, Tag, Trash2, Eye, X, Copy, Check, Clock, HardDrive, Download, LayoutGrid, List } from 'lucide-react';
import { MediaAsset, MediaType, User } from '../types';

/** Ask the library endpoint for an attachment. Preview and third-party links retain their original URL. */
function downloadHref(value: string | undefined) {
  if (!value) return value;
  return /^\/api\/v1\/media\/files\/[A-Za-z0-9_-]+$/.test(value) ? value + '?download=1' : value;
}

/** The cloud primary is also recorded in the copy queue. Only omit that exact receipt. */
function additionalStorageCopies({ primary, copies }: StorageLocations) {
  if (!primary || primary.account || primary.destination ||
    (primary.provider !== 'dropbox' && primary.provider !== 'gdrive')) return copies;
  const receipt = copies.findIndex(copy => copy.state === 'DONE' &&
    copy.target === primary.provider && copy.path === primary.path);
  return receipt < 0 ? copies : copies.filter((_, index) => index !== receipt);
}

/** A file name that may wrap after «_», «-» and «.» (long names otherwise break mid-word). */
const breakable = (name = '') =>
  name.split(/(?<=[_.-])/).map((part, i) => (
    <React.Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </React.Fragment>
  ));
import { Badge } from '../components/common/Badge';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { FilterTabs } from '../components/common/FilterTabs';
import { Modal } from '../components/common/Modal';

interface MediaLibraryViewProps {
  mediaAssets: MediaAsset[];
  currentUser: User;
  /** Resolves false when the item was not saved (the upload page then stays open with what was typed). */
  onUploadMedia: (asset: Partial<MediaAsset>) => void | boolean | Promise<boolean | void>;
  onDeleteMedia: (id: string, quiet?: boolean) => Promise<boolean>;
  /** Library item to open (from an address such as /media/<id>, e.g. a file attached to an assignment). */
  focusId?: string | null;
  onClearFocus?: () => void;
  trashLink?: React.ReactNode;
}

const MEDIA_TYPE_NAMES: Record<MediaType, string> = { IMAGE: 'صورة', VIDEO: 'فيديو', AUDIO: 'صوت', DOCUMENT: 'وثيقة', PDF: 'وثيقة PDF' };
const MEDIA_FILTERS = [
  { id: 'ALL', label: 'الكل' },
  { id: 'IMAGE', label: 'الصور' },
  { id: 'VIDEO', label: 'الفيديو' },
  { id: 'AUDIO', label: 'الصوتيات' },
  { id: 'DOCUMENT', label: 'الوثائق' },
] as const;
type MediaFilter = (typeof MEDIA_FILTERS)[number]['id'];
type MediaOrder = 'library' | 'newest' | 'oldest' | 'name' | 'size' | 'duration';

function mediaOrder(order: Exclude<MediaOrder, 'library'>, a: MediaAsset, b: MediaAsset): number {
  if (order === 'size') return (assetBytes(b) ?? -1) - (assetBytes(a) ?? -1);
  if (order === 'duration') return (b.durationSeconds ?? -1) - (a.durationSeconds ?? -1);
  if (order === 'name') return (a.title || a.fileName).localeCompare(b.title || b.fileName, 'ar', { numeric: true });
  return Number(!a.createdAt) - Number(!b.createdAt) ||
    (order === 'oldest' ? 1 : -1) * (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
}
const mediaFilterType = (asset: MediaAsset) => asset.mediaType === 'PDF' ? 'DOCUMENT' : asset.mediaType;

const TAG_SUGGESTIONS = [
  'أخبار_عاجلة',
  'تقرير_ميداني',
  'مؤتمر_صحفي',
  'استوديو_وتحليل',
  'اقتصاد_وأسواق',
  'حوار_خاص',
  'أرشيف_وثائقي',
];

const DURATION_PRESETS = [
  { label: '30 ثانية', value: 30 },
  { label: 'دقيقة (60ث)', value: 60 },
  { label: 'دقيقتان (120ث)', value: 120 },
  { label: '3 دقائق (180ث)', value: 180 },
  { label: '5 دقائق (300ث)', value: 300 },
  { label: '10 دقائق (600ث)', value: 600 },
];

const viewModes = ['grid', 'list', 'details', 'gallery'] as const;
type ExplorerView = (typeof viewModes)[number];
const detailFields = { size: 'الحجم', date: 'تاريخ الرفع', person: 'الرافع', duration: 'المدة' };
type ExtraFilters = { station: string; department: string; person: string; minSize: string; maxSize: string; minDuration: string; maxDuration: string };
const noExtras: ExtraFilters = { station: '', department: '', person: '', minSize: '', maxSize: '', minDuration: '', maxDuration: '' };
const inRange = (value: number | undefined, low: string, high: string, scale = 1) =>
  (!low && !high) || (value != null && (!low || value >= Number(low) * scale) && (!high || value <= Number(high) * scale));

export const MediaLibraryView: React.FC<MediaLibraryViewProps> = ({
  mediaAssets = [],
  currentUser,
  onUploadMedia,
  onDeleteMedia,
  focusId,
  onClearFocus,
  trashLink,
}) => {
  const { isClassic } = useUiStyle();
  const storageFocus = useMemo(() => {
    if (!focusId?.startsWith('storage/')) return undefined;
    const [, id, folder = ''] = focusId.split('/');
    try { return { id, folder: decodeURIComponent(folder) }; }
    catch { return undefined; }
  }, [focusId]);
  const [destinationsOpen, setDestinationsOpen] = useState(false);
  const closeDestinations = () => { setDestinationsOpen(false); if (storageFocus) onClearFocus?.(); };
  const canUpload = RbacService.hasPermission(currentUser, 'media.upload');
  // How many stories/segments use each item (computed once per render).
  const usageMap = new Map<string, number>();
  apiService.getNews().forEach((n) => (n.mediaIds || []).forEach((id) => usageMap.set(id, (usageMap.get(id) || 0) + 1)));
  apiService.getEpisodes().forEach((e) => (e.rundown || []).forEach((seg) => (seg.mediaIds || []).forEach((id) => usageMap.set(id, (usageMap.get(id) || 0) + 1))));
  apiService.getBulletinStories().forEach((s) => { if (s.clipMediaId) usageMap.set(s.clipMediaId, (usageMap.get(s.clipMediaId) || 0) + 1); });
  const usageCount = (id: string) => usageMap.get(id) || 0;
  // Same rule as the server: media.delete, or the owner with upload rights.
  const canDeleteAsset = (a: MediaAsset) =>
    (!a.privateMessageMedia || a.ownerId === currentUser.id) &&
    (RbacService.hasPermission(currentUser, 'media.delete') || (canUpload && [a.ownerId, a.uploadedById].includes(currentUser.id)));
  const [selectedType, setSelectedType] = useState<MediaFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploadedFrom, setUploadedFrom] = useState('');
  const [uploadedTo, setUploadedTo] = useState('');
  const [order, setOrder] = useState<MediaOrder>('library');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const advancedFiltersId = useId();
  const sourceFilter = useMediaStorageFilter(mediaAssets);
  const hasDateOrOrder = Boolean(uploadedFrom || uploadedTo) || order !== 'library';
  const scopeKey = 'madar.media.explorer:' + JSON.stringify([dataStore.workspaceDatabase(currentUser.id), currentUser.id, currentUser.stationId]);
  const [extras, setExtras] = useState(noExtras);
  const [favorites, saveFavorites] = useExplorerPreference<string[]>(scopeKey + ':stars', [], stringList);
  const [queries, saveQueries] = useExplorerPreference<string[]>(scopeKey + ':queries', [], stringList);
  const [columns, setColumns] = useExplorerPreference<string[]>(scopeKey + ':columns', Object.keys(detailFields), stringList);
  const [tile, setTile] = useExplorerPreference<number>(scopeKey + ':size', 244,
    (value): value is number => typeof value === 'number' && value >= 212 && value <= 392);
  const [onlyStars, setOnlyStars] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; trigger: HTMLElement }>();
  const closeMenu = React.useCallback(() => setMenu(undefined), []);
  const [inspectId, inspect] = useState('');
  const [presentation, setPresentation] = useQueueFilter<ExplorerView>(currentUser.id, 'media', 'view', 'grid', viewModes);
  const listView = presentation !== 'grid';
  const details = presentation === 'details';
  const advancedFilterCount = Number(sourceFilter.source !== 'all') + Number(order !== 'library') + Number(Boolean(uploadedFrom || uploadedTo)) + Object.values(extras).filter(Boolean).length;
  const favoriteIds = new Set(favorites);
  const toggleStar = (id: string) => saveFavorites(favoriteIds.has(id) ? favorites.filter(item => item !== id) : [...favorites, id]);
  const uploaders = new Map(apiService.getUsers().map(person => [person.id, person]));
  const people = new Map<string, string>();
  const departments = new Set<string>();
  const stations = new Set<string>();
  for (const asset of mediaAssets) {
    const id = asset.uploadedById || asset.ownerId;
    if (!id || people.has(id)) continue;
    const person = uploaders.get(id);
    people.set(id, asset.uploadedByName || asset.ownerName || person?.fullName || 'غير محدد');
    if (person?.stationId) stations.add(person.stationId);
    if (person?.departmentId) departments.add(person.departmentId);
  }
  const matchesExtras = (asset: MediaAsset) => {
    const uploader = asset.uploadedById || asset.ownerId || '';
    const person = uploaders.get(uploader);
    return (!extras.station || person?.stationId === extras.station)
      && (!extras.department || person?.departmentId === extras.department)
      && (!extras.person || uploader === extras.person)
      && inRange(assetBytes(asset), extras.minSize, extras.maxSize, 1024 ** 2)
      && inRange(asset.durationSeconds, extras.minDuration, extras.maxDuration)
      && (!onlyStars || favoriteIds.has(asset.id));
  };
  const folders = useMediaFolders(currentUser, mediaAssets, canUpload, searchQuery, onlyStars, a => {
    if (!matchesExtras(a) || !inDayRange(a.createdAt, uploadedFrom, uploadedTo) || !sourceFilter.accepts(a) || (selectedType !== 'ALL' && mediaFilterType(a) !== selectedType)) return false;
    if (searchQuery.trim()) {
      return matchesQuery(searchQuery, a.title, a.fileName, a.originalName, a.description, a.tags || []);
    }
    return true;
  });
  // A held touch selects a card; a scrolling gesture or a normal tap keeps its usual behavior.
  const mediaPressRef = React.useRef<{ id: string; pointerId: number; x: number; y: number; timer: number } | null>(null);
  const suppressMediaClick = React.useRef<{ id: string; until: number } | null>(null);
  const cancelMediaPress = React.useCallback(() => {
    if (mediaPressRef.current) window.clearTimeout(mediaPressRef.current.timer);
    mediaPressRef.current = null;
  }, []);
  useEffect(() => cancelMediaPress, [cancelMediaPress]);
  const startMediaPress = (event: React.PointerEvent<HTMLElement>, id: string) => {
    suppressMediaClick.current = null;
    if (event.pointerType !== 'touch' || !event.isPrimary || folders.moving || deletingSelection) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea') && !target.closest('[data-media-press-target]')) return;
    cancelMediaPress();
    const timer = window.setTimeout(() => {
      if (!folders.selecting) folders.toggleSelectionMode();
      folders.setSelected(previous => new Set([...previous, id]));
      suppressMediaClick.current = { id, until: Infinity };
      mediaPressRef.current = null;
    }, 500);
    mediaPressRef.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, timer };
  };
  const finishMediaPress = (id: string) => {
    cancelMediaPress();
    if (suppressMediaClick.current?.id === id) suppressMediaClick.current.until = Date.now() + 800;
  };
  const moveMediaPress = (event: React.PointerEvent<HTMLElement>) => {
    const press = mediaPressRef.current;
    if (press?.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelMediaPress();
  };
  const batch = useLibraryDrop({ user: currentUser, canUpload, canOrganize: folders.canFileByDate,
    folder: folders.folder, label: folders.destinationName(folders.folder?.id ?? null) });
  const dayKey = 'madar.media.day:' + JSON.stringify([dataStore.workspaceDatabase(currentUser.id), currentUser.id, currentUser.stationId]);
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) || 'UTC';
  const [today, setToday] = useState(() => libraryDayPath(zone));
  const [dayEnabled, setDayEnabled] = useState(false);
  const [transferDay, setTransferDay] = useState('');
  const useDay = dayEnabled && folders.canFileByDate;
  const todayId = libraryDayFolder(folders.folders, currentUser.stationId ?? null, today);
  useEffect(() => {
    const refreshDay = () => setToday(libraryDayPath(zone));
    refreshDay();
    const timer = window.setInterval(refreshDay, 30_000);
    window.addEventListener('focus', refreshDay);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refreshDay); };
  }, [zone]);
  const [destination, setDestination] = useState<UploadDestination>('default');
  const [namedDestination, setNamedDestination] = useState<{ id?: string; folder: string }>({ folder: '' });
  const [confirmedStorage, setConfirmedStorage] = useState<StorageLocations>();
  const [dropboxOpen, setDropboxOpen] = useState(false);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<MediaAsset | null>(() =>
    focusId && !focusId.startsWith('folder:') && !focusId.startsWith('storage/') && !/^review:(\d{1,6}):(.+)$/.test(focusId)
      ? mediaAssets.find((a) => a.id === focusId) || null
      : null,
  );
  const [previewFailure, setPreviewFailure] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const quickPlayer = () => explorerRef.current?.querySelector<HTMLMediaElement>('[data-media-inspector] :is(video, audio)') ?? null;
  const openDetails = (asset: MediaAsset) => {
    quickPlayer()?.pause();
    setPreviewAsset(asset);
  };
  const closePreview = () => {
    if (previewAsset && previewAsset.id === inspected?.id) copyPreviewPosition(previewPlayer.current, quickPlayer());
    setPreviewAsset(null);
    setPreviewFailure('');
    if (focusId && !focusId.startsWith('folder:') && !focusId.startsWith('storage/')) onClearFocus?.();
  };
  const canOpenProjects = RbacService.canOpenScreen(currentUser, 'media-projects');
  const [quote, setQuote] = useState<{ asset: MediaAsset; segment: MediaTranscriptSegment }>();
  const canQuote = (RbacService.hasPermission(currentUser, 'news.create') && RbacService.canOpenScreen(currentUser, 'news')) ||
    (RbacService.hasPermission(currentUser, 'requests.create') && RbacService.canOpenScreen(currentUser, 'requests'));
  useEffect(() => {
    setPreviewAsset(previous => previous ? mediaAssets.find(asset => asset.id === previous.id) || null : null);
  }, [mediaAssets]);
  const previewPlayer = useRef<HTMLMediaElement | null>(null);

  const reviewCue = /^review:(\d{1,6}):(.+)$/.exec(focusId || '');
  const reviewSecond = reviewCue && reviewCue[2] === previewAsset?.id ? Number(reviewCue[1]) : undefined;
  const seekReview = (element: HTMLMediaElement) => {
    if (reviewSecond !== undefined && reviewSecond < element.duration) element.currentTime = reviewSecond;
    else if (reviewSecond === undefined && previewAsset && previewAsset.id === inspected?.id) copyPreviewPosition(quickPlayer(), element);
  };
  useEffect(() => {
    if (reviewCue) {
      let cancelled = false;
      const id = reviewCue[2];
      void dataStore.loadReferences('media', [id]).then(rows => {
        if (cancelled) return;
        const asset = rows.some(row => row.id === id && !row.d.deletedAt) && apiService.getMedia().find(item => item.id === id);
        if (asset) setPreviewAsset(asset);
        else notify({ type: 'warning', message: 'نسخة التسليم غير متاحة.' });
      }).catch(() => { if (!cancelled) notify({ type: 'warning', message: 'تعذّر تحميل نسخة التسليم.' }); });
      return () => { cancelled = true; };
    }
    if (!focusId || focusId.startsWith('folder:') || focusId.startsWith('storage/')) return;
    if (mediaAssets.some(asset => asset.id === focusId)) return;
    let cancelled = false;
    void dataStore.loadReferences('media', [focusId]).then(rows => {
      if (cancelled) return;
      const item = rows.some(row => row.id === focusId && !row.d.deletedAt) && apiService.getMedia().find(row => row.id === focusId);
      if (item) setPreviewAsset(item);
      else notify({ type: 'warning', message: 'المادة غير متاحة أو خارج نطاق صلاحياتك.' });
    }).catch(() => { if (!cancelled) notify({ type: 'warning', message: 'تعذّر فتح رابط المادة. تحقّق من اتصالك.' }); });
    return () => { cancelled = true; };
    // Resolve a linked record once on navigation, even outside the current page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  useEffect(() => {
    if (!focusId) return;
    if (focusId.startsWith('folder:')) {
      folders.open(focusId.slice(7));
      setSearchQuery('');
      return;
    }
    const asset = mediaAssets.find((a) => a.id === focusId);
    if (asset) setPreviewAsset(asset);
    // Only when another item is asked for, not on every library change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  // Upload modal fields
  const [manualTitle, setManualTitle] = useState<{ text: string; review: boolean } | null>(null);
  const [mediaType, setMediaType] = useState<MediaType>('IMAGE');
  const [externalUrl, setExternalUrl] = useState('');
  const [durationSeconds, setDurationSeconds] = useState(0);
  // Where files can also be kept (Dropbox, Google Drive, the station's shared folder).
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [keepInShare, setKeepInShare] = useState(true);
  const [showExternal, setShowExternal] = useState(false);
  const [locations, setLocations] = useState<{ id: string; data?: StorageLocations; failed?: boolean } | null>(null);
  const canConfigureStorage = RbacService.hasPermission(currentUser, 'system.settings') &&
    RbacService.hasPermission(currentUser, 'system.storage_destinations_manage');
  const storageOptions = useNamedMediaDestinations(isUploadModalOpen);
  const namedDestinations = storageOptions?.choices ?? [];
  const destinationId = namedDestination.id ?? preferredMediaDestination(namedDestinations)?.id ?? '';
  const selectedStorageDestination = namedDestinations.find(item => item.id === destinationId);
  const uploadFolder = mediaUploadFolder(namedDestination.folder.trim());
  const unavailableDestination = Boolean(destinationId && (!selectedStorageDestination || uploadFolder === undefined));
  useEffect(() => {
    let active = true;
    storageClient.status().then((st) => active && setStorage(st)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const externalSources = availableSources(storage);
  const shareOffered = !!storage?.share.enabled && storage.share.mode !== 'none' && storage.isLocal;
  const previewUrl = previewAsset?.fileUrl || previewAsset?.url || '';
  const previewUploadId = previewAsset ? mediaUploadId(previewAsset) : undefined;
  const previewLocations = locations?.id === previewUploadId ? locations : null;
  const previewKey = (previewAsset?.id ?? '') + ':' + previewUrl + ':' + previewAttempt;
  useEffect(() => {
    if (!previewUploadId) return;
    const controller = new AbortController();
    let pending = false;
    const refreshLocations = async () => {
      if (pending || controller.signal.aborted || document.hidden || !navigator.onLine) return;
      pending = true;
      try {
        const data = await withRequestDeadline(30_000, signal => storageClient.locations(previewUploadId, signal), controller.signal);
        if (!controller.signal.aborted) setLocations({ id: previewUploadId, data });
      } catch {
        if (!controller.signal.aborted) setLocations({ id: previewUploadId, failed: true });
      } finally { pending = false; }
    };
    void refreshLocations();
    const timer = window.setInterval(refreshLocations, 15_000);
    document.addEventListener('visibilitychange', refreshLocations);
    window.addEventListener('online', refreshLocations);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshLocations);
      window.removeEventListener('online', refreshLocations);
    };
  }, [previewUploadId]);
  const shareAddress = (relative?: string) => {
    const root = storage?.share.displayPath || '';
    if (!relative) return '';
    return root ? `${root.replace(/[\\/]+$/, '')}\\${relative.split('/').join('\\')}` : relative;
  };
  const canApproveVideo = RbacService.hasPermission(currentUser, 'news.approve') || RbacService.hasPermission(currentUser, 'media.delete');
  const [tagsInput, setTagsInput] = useState('');
  const [description, setDescription] = useState('');
  const [uploaded, setUploaded] = useState<(UploadedFile & { source?: ExternalSource | 'smb' | 'ftp' }) | null>(null);
  const uploadedId = uploaded?.id;
  // File-derived values always belong to the same selection, even on replacement.
  const title = manualTitle?.text ?? uploaded?.originalName.replace(/\.[^.]+$/, '') ?? '';
  const fileUrl = uploaded?.url ?? externalUrl;
  const reviewTitle = !!uploaded && manualTitle?.review;
  const attachFile = (file: NonNullable<typeof uploaded>) => {
    setUploaded(file);
    setExternalUrl('');
    setMediaType(mediaTypeForMime(file.mimeType));
    setManualTitle(current => current?.text.trim() ? { ...current, review: true } : null);
  };
  useEffect(() => {
    if (!uploadedId) return;
    const controller = new AbortController();
    void storageClient.locations(uploadedId, controller.signal)
      .then(data => { if (!controller.signal.aborted) setConfirmedStorage(data); }).catch(() => {});
    return () => controller.abort();
  }, [uploadedId]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const [canRelocateUpload, setCanRelocateUpload] = useState(false);
  const [cloudDayOverride, setCloudDayOverride] = useState<boolean>();
  const dateCapableFolder = !!uploadFolder && (selectedStorageDestination?.provider === 'dropbox' || selectedStorageDestination?.provider === 'gdrive');
  const organizeByDate = dateCapableFolder && (cloudDayOverride ?? useDay);
  const activeUpload = useRef<ReturnType<typeof uploadMediaFile> | null>(null);
  const uploadSelection = useRef(0);
  const [savingUpload, setSavingUpload] = useState(false);

  // Editing an item's metadata from its preview.
  const [editTitle, setEditTitle] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  useEffect(() => {
    setEditTitle(previewAsset?.title || '');
    setEditTags((previewAsset?.tags || []).join('، '));
    setEditDescription(previewAsset?.description || '');
    // Reset only when another item is opened, not after each save of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewAsset?.id]);
  const splitTags = (text: string) => text.split(/[,،]+/).map((t) => t.trim()).filter(Boolean);
  const editDirty = !!previewAsset && (
    editTitle.trim() !== (previewAsset.title || '') ||
    editDescription.trim() !== (previewAsset.description || '') ||
    splitTags(editTags).join('|') !== (previewAsset.tags || []).join('|'));

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!previewAsset || savingEdit) return;
    const nextTitle = editTitle.trim();
    if (!nextTitle) {
      notify({ type: 'error', message: 'عنوان المادة مطلوب' });
      return;
    }
    setSavingEdit(true);
    try {
      const previousTitle = previewAsset.title || previewAsset.fileName;
      if (nextTitle !== (previewAsset.title || '') && !await confirmDialog({
        title: 'إعادة تسمية مادة الوسائط',
        message: 'تغيير اسم «' + previousTitle + '» إلى «' + nextTitle + '»؟',
        confirmLabel: 'تأكيد إعادة التسمية',
      })) return;
      const tags = splitTags(editTags);
      const updated = apiService.updateMedia(previewAsset.id, {
        title: nextTitle,
        description: editDescription.trim(),
        tags: tags.length > 0 ? tags : ['عام'],
      });
      setPreviewAsset(updated as MediaAsset);
      setEditTags((updated.tags || []).join('، '));
      await confirmSaved('media', previewAsset.id, 'حُفظت بيانات المادة');
    } catch (err: any) {
      notify({ type: 'error', title: 'تعذر حفظ بيانات المادة', message: err?.message || 'حدث خطأ' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleOpenUpload = (imported?: ImportedFile, source?: ExternalSource | 'smb' | 'ftp', todayShortcut = false) => {
    let preferDay = false;
    try { preferDay = localStorage.getItem(dayKey) === '1'; } catch { /* Preferences are optional. */ }
    setDayEnabled(todayShortcut || preferDay);
    setToday(libraryDayPath(zone));
    setTransferDay('');
    setManualTitle(null);
    setMediaType('IMAGE');
    setExternalUrl('');
    setDurationSeconds(0);
    setDestination('default');
    setNamedDestination({ folder: '' });
    setConfirmedStorage(undefined);
    setKeepInShare(apiService.getSettings().storage?.share?.copyByDefault ?? true);
    setShowExternal(false);
    setTagsInput('');
    setDescription('');
    setUploaded(null);
    setUploadProgress(null);
    setUploadError(null);
    setRetryFile(null);
    setCanRelocateUpload(false);
    setCloudDayOverride(undefined);
    setIsUploadModalOpen(true);
    if (imported) attachFile({ ...imported, source });
  };

  const detachFile = () => {
    uploadSelection.current++;
    setUploaded(null);
    setConfirmedStorage(undefined);
    setTransferDay('');
    setDurationSeconds(0);
    setUploadError(null);
  };

  const closeUpload = () => {
    if (savingUpload) return;
    uploadSelection.current++;
    activeUpload.current?.abort();
    activeUpload.current = null;
    if (retryFile) void discardMediaUpload(retryFile);
    setRetryFile(null);
    setUploadProgress(null);
    setIsUploadModalOpen(false);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file || savingUpload || activeUpload.current || !storageOptions || unavailableDestination) return;
    const documentError = unsupportedMediaDocument(file);
    if (documentError) { setUploadError(documentError); return; }
    if (retryFile !== file || canRelocateUpload) setTransferDay(libraryDayPath(zone));
    if (retryFile && retryFile !== file) void discardMediaUpload(retryFile);
    setRetryFile(file);
    setCanRelocateUpload(false);
    setUploadError(null);
    setShowExternal(false);
    setUploaded(null);
    setConfirmedStorage(undefined);
    setUploadProgress(0);
    const selection = ++uploadSelection.current;
    setDurationSeconds(0);
    const controller = new AbortController();
    const task = selectedStorageDestination ? {
      promise: uploadDestinationFile(file, { id: selectedStorageDestination.id, binding: selectedStorageDestination.binding, folder: uploadFolder ?? '',
        ...(organizeByDate && { organizeByDate: true }) },
        currentUser.id, controller.signal, setUploadProgress, true),
      abort: () => controller.abort(),
    } : uploadMediaFile(file, setUploadProgress, { keepInSharedFolder: destination !== 'local' && shareOffered && keepInShare,
      cloudTargets: destination === 'default' ? undefined : destination === 'local' ? [] : [destination] });
    activeUpload.current = task;
    try {
      // The real length of a clip, read while it uploads.
      void readMediaDuration(file).then(seconds => { if (seconds && selection === uploadSelection.current) setDurationSeconds(seconds); });
      const result = await task.promise;
      if (activeUpload.current !== task) return;
      attachFile(result);
      setRetryFile(null);
    } catch (err: any) {
      if (activeUpload.current === task) {
        uploadSelection.current++;
        setDurationSeconds(0);
        setUploadError(err?.message || 'فشل رفع الملف');
        setCanRelocateUpload(canCorrectUploadFolder(err));
      }
    } finally {
      if (activeUpload.current === task) {
        activeUpload.current = null;
        setUploadProgress(null);
      }
    }
  };

  const handleAddTag = (tag: string) => {
    const existing = tagsInput
      .split(/[,،]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!existing.includes(tag)) {
      setTagsInput(existing.length > 0 ? `${tagsInput}، ${tag}` : tag);
    }
  };

  const handleSaveUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || savingUpload || activeUpload.current) return;

    const tags = tagsInput
      .split(/[,،]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    if (!fileUrl.trim()) {
      setUploadError('اختر ملفاً للرفع أو أدخل رابطاً خارجياً');
      return;
    }

    setSavingUpload(true);
    try {
      const folderId = useDay
        ? await ensureLibraryDay(transferDay || libraryDayPath(zone), currentUser, () => apiService.getCurrentUser())
        : folders.folder?.id ?? null;
      const saved = await onUploadMedia({
        title: title.trim(),
        mediaType,
        fileUrl: fileUrl.trim(),
        url: fileUrl.trim(),
        fileName: uploaded?.originalName || fileUrl.trim().split('/').pop()?.split('?')[0] || title.trim(),
        originalName: uploaded?.originalName,
        mimeType: uploaded?.mimeType,
        fileSize: uploaded?.sizeBytes,
        fileSizeBytes: uploaded?.sizeBytes,
        durationSeconds: (mediaType === 'VIDEO' || mediaType === 'AUDIO') && Number(durationSeconds) > 0 ? Number(durationSeconds) : undefined,
        uploadedById: currentUser.id,
        folderId,
        uploadedByName: currentUser.fullName,
        description: description.trim(),
        tags: tags.length > 0 ? tags : ['عام'],
      });
      // Close only once the item is saved; a refusal keeps everything typed on the page.
      if (saved !== false) {
        if (folders.canFileByDate) {
          try { localStorage.setItem(dayKey, useDay ? '1' : '0'); } catch { /* Saved on the server. */ }
        }
        if (useDay) {
          resetFilters();
          folders.open(folderId);
        }
        setIsUploadModalOpen(false);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'تعذر حفظ المادة');
    } finally {
      setSavingUpload(false);
    }
  };

  const filteredAssets = order === 'library' ? folders.results : [...folders.results].sort((a, b) => mediaOrder(order, a, b));
  const assetPage = useIncremental(filteredAssets, 48, `${searchQuery}|${selectedType}|${sourceFilter.source}|${folders.folder?.id ?? ''}|${folders.searchEverywhere}|${uploadedFrom}|${uploadedTo}|${order}|${onlyStars}|${JSON.stringify(extras)}`);
  const [deletingSelection, setDeletingSelection] = useState(false);
  const [trashResults, setTrashResults] = useState<{ id: string; label: string; result: 'done' | 'blocked' | 'failed' }[]>([]);
  const visibleSelectable = assetPage.visible;
  const picked = filteredAssets.filter(asset => folders.selected.has(asset.id));
  const validSelection = picked.filter(asset => assetBytes(asset) != null);
  const target = menu && assetPage.visible.find(asset => asset.id === menu.id);
  const inspectorIndex = assetPage.visible.findIndex(asset => asset.id === inspectId);
  const activeIndex = inspectorIndex < 0 && presentation === 'gallery' ? 0 : inspectorIndex;
  const inspected = assetPage.visible[activeIndex];
  const moveInspector = (delta: number) => {
    const next = assetPage.visible[activeIndex + delta];
    if (next) inspect(next.id);
  };
  const hideInspector = () => { inspect(''); if (presentation === 'gallery') setPresentation('list'); };
  const quickLook = (id: string) => {
    inspect(id);
    requestAnimationFrame(() => {
      const panel = explorerRef.current?.querySelector('aside');
      if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: 'nearest' });
    });
  };
  const explorerRef = useRef<HTMLDivElement>(null);
  const clearFolderQuery = () => { setSearchQuery(''); setOnlyStars(false); inspect(''); };
  const filterOptions = [
    ['person', 'رافع الملف', [...people.entries()].map(([id, name]) => ({ id, name }))],
    ['station', 'محطة الرافع', stationsOf(apiService.getSettings()).filter(x => stations.has(x.id))],
    ['department', 'قسم الرافع', departmentsOf(apiService.getSettings()).filter(x => departments.has(x.id))],
  ] as const;
  const saveQuery = () => {
    const value = searchQuery.trim();
    saveQueries(queries.includes(value) ? queries.filter(x => x !== value) : [value, ...queries].slice(0, 20));
  };
  const visibleSelected = visibleSelectable.filter(asset => folders.selected.has(asset.id)).length;
  const selectedForTrash = picked.filter(asset =>
    !asset.privateMessageMedia && canDeleteAsset(asset) && !usageCount(asset.id));
  const toggleVisibleSelection = (checked: boolean) => folders.setSelected(previous => {
    const next = new Set(previous);
    for (const asset of visibleSelectable) {
      if (checked) next.add(asset.id);
      else next.delete(asset.id);
    }
    return next;
  });
  const trashSelected = async (retryId?: string) => {
    if (deletingSelection || folders.moving || !selectedForTrash.length) return;
    const targets = selectedForTrash.filter(asset => !retryId || asset.id === retryId);
    if (!targets.length) return;
    setDeletingSelection(true);
    try {
      if (!await confirmDialog({ title: 'نقل الوسائط المحددة إلى السلة',
        message: 'نقل ' + targets.length + ' من المواد غير المرتبطة بالأخبار أو النشرات أو الحلقات إلى سلة الوسائط؟',
        confirmLabel: 'نقل إلى السلة', danger: true, focusCancel: true })) return;
      const confirmed: string[] = [];
      for (const asset of targets) {
        try {
          if (await onDeleteMedia(asset.id, true)) confirmed.push(asset.id);
        } catch { /* Keep the failed item selected for individual retry. */ }
      }
      const moved = new Set(confirmed);
      const attempted = new Set(targets.map(item => item.id));
      const results = filteredAssets.filter(asset => folders.selected.has(asset.id) && (!retryId || retryId === asset.id))
        .map(asset => ({ id: asset.id, label: asset.title || asset.fileName,
          result: moved.has(asset.id) ? 'done' as const : attempted.has(asset.id) ? 'failed' as const : 'blocked' as const }));
      setTrashResults(previous => retryId ? previous.map(item => item.id === retryId ? results[0] : item) : results);
      folders.setSelected(current => new Set([...current].filter(id => !moved.has(id))));
      notify({ type: confirmed.length === targets.length ? 'success' : 'warning',
        message: 'تأكّد نقل ' + confirmed.length + ' من أصل ' + targets.length + ' إلى سلة الوسائط.' });
    } finally { setDeletingSelection(false); }
  };
  const visibleStorage = useMediaStorageInventory(assetPage.visible, sourceFilter.source === 'all');
  const typeCounts = { ALL: mediaAssets.length, IMAGE: 0, VIDEO: 0, AUDIO: 0, DOCUMENT: 0 };
  for (const asset of mediaAssets) typeCounts[mediaFilterType(asset)]++;
  const resetFilters = () => {
    setExtras(noExtras); setOnlyStars(false); setSearchQuery(''); setSelectedType('ALL'); sourceFilter.setSource('all');
    setUploadedFrom(''); setUploadedTo(''); setOrder('library');
  };
  const hasMoreMedia = searchQuery.trim()
    ? dataStore.collectionSearchHasMore('media', searchQuery.trim())
    : dataStore.collectionHasMore('media');

  const getMediaIcon = (type: MediaType) => {
    switch (type) {
      case 'IMAGE':
        return <ImageIcon className="w-5 h-5 text-emerald-500" />;
      case 'VIDEO':
        return <Video className="w-5 h-5 text-blue-500" />;
      case 'AUDIO':
        return <Music className="w-5 h-5 text-purple-500" />;
      case 'DOCUMENT':
      default:
        return <FileText className="w-5 h-5 text-amber-500" />;
    }
  };

  return (
    <div data-midone-workspace="media" className="space-y-4" {...batch.handlers}>
      <header className="workspace-heading">
        {isClassic ? (
          <h1 className="text-xl font-bold text-slate-900">مكتبة الوسائط</h1>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">مكتبة الوسائط</h1>
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-2xs font-bold bg-blue-50 text-blue-700 border border-blue-200/70 tabular-nums">
              {countLabel(mediaAssets.length, AR.item)}
            </span>
          </div>
        )}
        <div role="group" aria-label="إجراءات مكتبة الوسائط" className="workspace-actions flex min-w-0 flex-wrap items-center gap-2">
        {!isClassic && trashLink}
        {canUpload && (
          <button type="button" onClick={() => handleOpenUpload()}
            className={isClassic
              ? 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700'
              : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white shadow-2xs hover:bg-blue-700 transition-colors'}>
            <UploadCloud className="size-4 shrink-0" aria-hidden="true" />
            رفع مادة وسائط جديدة
          </button>
        )}
        <button type="button" onClick={() => setDestinationsOpen(true)} className={isClassic
          ? 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50'
          : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-800 shadow-2xs hover:bg-slate-50 transition-colors'}>
          <HardDrive className="size-4 shrink-0 text-slate-500" aria-hidden="true" /> مجلدات التخزين
        </button>
        {externalSources.includes('dropbox') && <button type="button" onClick={() => setDropboxOpen(true)} className={isClassic
          ? 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50'
          : 'min-h-11 sm:min-h-10 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-800 shadow-2xs hover:bg-slate-50 transition-colors'}>تصفّح Dropbox</button>}
        {canUpload && <ExternalLinkPanel kind="upload" className="min-w-0" />}
        </div>
      </header>

      {RbacService.hasPermission(currentUser, 'media.view') && !assignedWorkOnly(p => RbacService.hasPermission(currentUser, p)) &&
        <LibraryStorageFiles key={dayKey} userId={currentUser.id} stationId={currentUser.stationId} />}

      <div className="flex min-w-0 items-start gap-3">
      <MediaFolderSidebar model={folders} clearSearch={clearFolderQuery} />
      <div className="min-w-0 flex-1 space-y-3">
      <div role="group" aria-label="تصفية مكتبة الوسائط" data-midone-media-filter className={isClassic
        ? '@container grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4'
        : 'midone-panel @container grid min-w-0 gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs'}>
        {isClassic ? (
          <>
            <div className="grid min-w-0 gap-3 @4xl:grid-cols-[minmax(0,1fr)_auto] @4xl:items-center">
              <div className="relative min-w-0">
                <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="media-search-input"
                  type="search"
                  aria-label="البحث في مكتبة الوسائط"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="ابحث في الملفات والوسوم…"
                  autoComplete="off"
                  spellCheck="false"
                  className="w-full min-h-11 ps-10 pe-12 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-500 [&::-webkit-search-cancel-button]:hidden"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute end-0 inset-y-0 w-11 inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900"
                    aria-label="مسح البحث"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <FilterTabs<MediaFilter>
                label="نوع الوسائط"
                active={selectedType}
                onChange={setSelectedType}
                className="min-w-0 [&_[role=tab]]:min-h-11"
                tabs={MEDIA_FILTERS.map((tab) => ({ ...tab, count: typeCounts[tab.id] }))}
              />
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" aria-expanded={showAdvancedFilters} aria-controls={advancedFiltersId}
                onClick={() => setShowAdvancedFilters(open => !open)}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">
                <SlidersHorizontal className="size-4 shrink-0" aria-hidden="true" />
                الفلاتر والترتيب
                {advancedFilterCount > 0 && <span className="rounded bg-blue-100 px-1.5 text-blue-900 tabular-nums">{advancedFilterCount}</span>}
                <ChevronDown className={'size-4 shrink-0' + (showAdvancedFilters ? ' rotate-180' : '')} aria-hidden="true" />
              </button>
              {!!searchQuery.trim() && <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-700">
                <input type="checkbox" checked={folders.searchEverywhere} onChange={event => folders.setSearchEverywhere(event.target.checked)} /> البحث في كل المجلدات
              </label>}
            </div>
          </>
        ) : (
          <>
            <div className="midone-media-filter-tools grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:flex-wrap">
              <div className="relative col-span-full min-w-0 sm:flex-[1_1_15rem]">
                <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="media-search-input"
                  type="search"
                  aria-label="البحث في مكتبة الوسائط"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="ابحث في الملفات والوسوم…"
                  autoComplete="off"
                  spellCheck="false"
                  className="w-full min-h-11 sm:min-h-10 ps-10 pe-11 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-sm text-slate-800 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-500 [&::-webkit-search-cancel-button]:hidden transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute end-0 inset-y-0 w-11 inline-flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900"
                    aria-label="مسح البحث"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <FilterTabs<MediaFilter>
                label="نوع الوسائط"
                active={selectedType}
                onChange={setSelectedType}
                className="min-w-0 max-w-full max-sm:[&_label>span]:sr-only sm:flex-initial"
                tabs={MEDIA_FILTERS.map((tab) => ({ ...tab, count: typeCounts[tab.id] }))}
              />

              <button type="button" aria-expanded={showAdvancedFilters} aria-controls={advancedFiltersId}
                onClick={() => setShowAdvancedFilters(open => !open)}
                className="inline-flex min-h-11 lg:pointer-fine:min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-slate-100 px-2 text-xs font-bold text-slate-700 transition-colors aria-expanded:border-blue-600 aria-expanded:text-blue-800">
                <SlidersHorizontal className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
                الفلاتر والترتيب
                {advancedFilterCount > 0 && <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-2xs text-blue-900 tabular-nums">{advancedFilterCount}</span>}
                <ChevronDown className={'size-4 shrink-0 text-slate-500' + (showAdvancedFilters ? ' rotate-180' : '')} aria-hidden="true" />
              </button>
            </div>

            {!!searchQuery.trim() && (
              <div className="flex items-center gap-2 pt-0.5">
                <label className="inline-flex min-h-11 sm:min-h-9 items-center gap-2 text-xs font-semibold text-slate-700">
                  <input type="checkbox" checked={folders.searchEverywhere} onChange={event => folders.setSearchEverywhere(event.target.checked)} /> البحث في كل المجلدات
                </label>
              </div>
            )}
          </>
        )}
        {!sharedTerminalEnabled() && (!!searchQuery.trim() || queries.length > 0) && <div className="flex flex-wrap items-center gap-1 text-xs">
          {searchQuery.trim() && <button type="button" className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 font-bold text-blue-800 hover:bg-blue-50"
            aria-pressed={queries.includes(searchQuery.trim())} onClick={saveQuery}>
            <Bookmark size={15} />{queries.includes(searchQuery.trim()) ? 'إزالة البحث المحفوظ' : 'حفظ البحث على الجهاز'}</button>}
          {queries.length > 0 && <select aria-label="عمليات البحث المحفوظة" className="min-h-10 max-w-full rounded-lg border border-slate-200 bg-white px-2" value="" onChange={e => setSearchQuery(e.target.value)}>
            <option value="" disabled>عمليات البحث المحفوظة</option>{queries.map(q => <option key={q}>{q}</option>)}
          </select>}
        </div>}
        <div id={advancedFiltersId} hidden={!showAdvancedFilters}>
          <div className="grid min-w-0 gap-3 border-t border-slate-200 pt-3 @lg:grid-cols-2 lg:@2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)] lg:@2xl:items-end">
            <MediaSourceFilter value={sourceFilter.source} onChange={sourceFilter.setSource} />
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700">ترتيب المواد
              <select value={order} onChange={event => setOrder(event.target.value as MediaOrder)}
                className={isClassic ? 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm' : 'min-h-11 rounded-xl border border-slate-200 bg-white ps-3 pe-8 text-sm'}>
                <option value="library">ترتيب المكتبة</option><option value="newest">آخر المرفوعات</option>
                <option value="oldest">الأقدم رفعًا</option><option value="name">اسم المادة</option>
                <option value="size">الأكبر حجمًا</option><option value="duration">الأطول مدة</option>
              </select>
            </label>
            <div className="min-w-0 @lg:col-span-full lg:@2xl:col-span-1">
              <QueueDateRange label="تاريخ الرفع" from={uploadedFrom} to={uploadedTo}
                onFrom={setUploadedFrom} onTo={setUploadedTo} />
            </div>
          </div>
          <div className="mt-3 grid gap-3 text-xs font-semibold text-slate-700 @lg:grid-cols-2 @4xl:grid-cols-3">
            {filterOptions.map(([id, label, options]) => <label key={id} className="grid min-w-0 gap-1">{label}
              <select value={extras[id]} onChange={event => setExtras({ ...extras, [id]: event.target.value })}
                className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2">
                <option value="">الكل</option>{options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>)}
            {([['الحجم (MB)', 'minSize', 'maxSize'], ['المدة بالثواني', 'minDuration', 'maxDuration']] as const).map(([label, from, to]) =>
              <fieldset key={label} className="flex min-w-0 gap-1"><legend className="mb-1">{label}</legend>
                {[from, to].map(key => <input key={key} type="number" min="0" step="any" value={extras[key]} placeholder={key === from ? 'من' : 'إلى'}
                  aria-label={label + (key === from ? ' من' : ' إلى')} className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2"
                  onChange={event => setExtras({ ...extras, [key]: event.target.value })} />)}
              </fieldset>)}
          </div>
          {Object.values(extras).some(Boolean) && <button type="button" className="min-h-11 px-2 text-sm font-semibold text-blue-800" onClick={() => setExtras(noExtras)}>مسح فلاتر الرافع والحجم والمدة</button>}
          {hasDateOrOrder && <button type="button"
            className="mt-2 min-h-11 rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
            onClick={() => { setUploadedFrom(''); setUploadedTo(''); setOrder('library'); }}>إعادة ضبط الفترة والترتيب</button>}
        </div>
        {hasMoreMedia && hasDateOrOrder && <p className="text-xs text-slate-700">
          تُحدَّث النتيجة عند تحميل المزيد من المواد.
        </p>}
        {sourceFilter.loading && filteredAssets.length > 0 && <p role="status" className="text-sm text-slate-600">جارٍ التحقق من أماكن التخزين…</p>}
        {sourceFilter.error && <div className="flex items-center gap-2 text-sm"><p role="alert" className="text-rose-800">{sourceFilter.error}</p><button type="button" onClick={sourceFilter.retry} className="min-h-11 rounded-lg px-2 font-bold text-blue-800">إعادة المحاولة</button></div>}
      </div>

      <MediaFolderBar model={folders} clearSearch={clearFolderQuery} selectionBusy={deletingSelection}
        today={{ path: today, id: todayId, activate: () => {
          if (todayId) { resetFilters(); folders.open(todayId); }
          else handleOpenUpload(undefined, undefined, true);
        } }} />
      {batch.strip}

      <div data-midone-media-toolbar className={isClassic ? 'flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3' : 'flex flex-wrap items-center justify-between gap-2'}>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-lg font-bold text-slate-900">المواد</h2>
          {filteredAssets.length > 0 && <p className={isClassic ? 'text-sm text-slate-600' : 'text-xs font-medium text-slate-500 tabular-nums'}>
          {assetPage.remaining > 0
            ? 'عرض ' + assetPage.visible.length + ' من ' + filteredAssets.length
            : 'المواد المطابقة' + (hasMoreMedia ? ' المحمّلة' : '') + ': ' + filteredAssets.length}
          </p>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
        {presentation === 'grid' && <input type="range" min={212} max={392} step={4} value={tile} title="حجم المصغرات" aria-label="حجم المصغرات"
          className="h-10 w-24 accent-blue-700" onChange={e => setTile(e.currentTarget.valueAsNumber)} onDoubleClick={() => setTile(244)} />}
        <button type="button" className={explorerAction} title="الملفات المفضلة في كل المجلدات" aria-label="الملفات المفضلة" aria-pressed={onlyStars}
          onClick={() => setOnlyStars(!onlyStars)}><Star size={17} fill={onlyStars ? 'currentColor' : 'none'} /></button>
        <div data-media-layout role="group" aria-label="طريقة عرض المواد" className={isClassic ? 'flex rounded-lg border border-slate-200 bg-white p-0.5' : 'inline-flex gap-1 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1'}>
          {([
            ['grid', 'عرض الصور المصغّرة', LayoutGrid], ['list', 'عرض القائمة', List],
            ['details', 'جدول التفاصيل', TableProperties], ['gallery', 'معرض المعاينة', GalleryHorizontal],
          ] as const).map(([id, label, Icon]) => <button key={id} type="button" aria-label={label} title={label}
            aria-pressed={presentation === id} onClick={() => { inspect(inspected?.id ?? ''); setPresentation(id); }}
            className={isClassic
              ? 'grid size-11 place-items-center rounded-md text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:bg-blue-100 aria-pressed:text-blue-900'
              : 'grid size-11 sm:size-9 place-items-center rounded-lg text-slate-700 hover:bg-white focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:bg-blue-600 aria-pressed:text-white aria-pressed:shadow-2xs'}>
            <Icon size={18} aria-hidden="true" />
          </button>)}
        </div>
      </div>
      </div>
      {details && <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
        <span className="inline-flex items-center gap-1 font-bold"><Columns3 size={15} />أعمدة التفاصيل</span>
        {Object.entries(detailFields).map(([key, label]) => <label key={key} className="inline-flex min-h-10 items-center gap-1">
          <input type="checkbox" checked={columns.includes(key)} onChange={() => setColumns(columns.includes(key) ? columns.filter(field => field !== key) : [...columns, key])} />{label}</label>)}
      </div>}
      {onlyStars && <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-50 px-3 text-sm text-blue-800" onClick={() => setOnlyStars(false)}>
        المفضلة من كل المجلدات <X size={15} aria-label="مسح الفلتر" /></button>}
      {folders.selecting && <div role="group" aria-label="إجراءات الوسائط المحددة"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1 sm:static">
        <SelectionCheckbox label="تحديد المواد المعروضة" showLabel checked={visibleSelected > 0 && visibleSelected === visibleSelectable.length}
          mixed={visibleSelected > 0 && visibleSelected < visibleSelectable.length} disabled={!visibleSelectable.length || deletingSelection || folders.moving}
          onChange={toggleVisibleSelection} />
        {folders.selected.size > 0 && <button type="button" onClick={() => folders.setSelected(new Set())} disabled={deletingSelection || folders.moving}
          className="min-h-11 rounded-lg px-2 text-sm font-semibold hover:bg-slate-50">إلغاء التحديد</button>}
        {picked.length > 0 && <>
          <CopyMediaLink withText label="نسخ روابط المحدد" links={picked.map(asset => assetLink(asset.id))}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-blue-800 hover:bg-blue-50" />
          <span className="text-xs tabular-nums">{picked.length} محددة ضمن النتائج {validSelection.length === picked.length &&
            <bdi>· {byteLabel(picked.reduce((sum, item) => sum + (assetBytes(item) || 0), 0))}</bdi>}</span>
        </>}
        <button type="button" disabled={deletingSelection || folders.moving || !selectedForTrash.length} onClick={() => void trashSelected()}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
          <Trash2 size={16} aria-hidden /> نقل المحدد إلى السلة{selectedForTrash.length ? ' (' + selectedForTrash.length + ')' : ''}
        </button>
        {picked.length > selectedForTrash.length && <p className="text-xs text-slate-700">يتاح الحذف الجماعي للمواد المطابقة للفلاتر وغير المرتبطة بسجلات إنتاج.</p>}
      </div>}
      {trashResults.length > 0 && <section className="rounded-lg border p-3 text-sm" aria-label="نتائج النقل إلى السلة">
        <button type="button" className="min-h-11 font-bold" onClick={() => setTrashResults([])}>إغلاق نتائج النقل</button>
        <ul className="max-h-56 overflow-y-auto">{trashResults.map(row => <li key={row.id} className="break-words">
          {row.label} · {row.result === 'done' ? 'نُقلت إلى السلة' : row.result === 'blocked' ? 'محمية أو مرتبطة بسجل إنتاج' : 'لم يتأكد النقل'}
          {row.result === 'failed' && <button type="button" className="min-h-11 px-2 font-bold text-blue-700"
            disabled={deletingSelection || folders.moving || !selectedForTrash.some(asset => asset.id === row.id)}
            onClick={() => void trashSelected(row.id)}>إعادة محاولة نقل {row.label}</button>}
        </li>)}</ul>
      </section>}
      <div ref={explorerRef} className="@container/explorer min-w-0" onKeyDown={event => {
        if (!inspected || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest('input, select, textarea, video, audio, form, [contenteditable]')) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); moveInspector(event.key === 'ArrowLeft' ? 1 : -1); }
        if (event.key === 'Escape') hideInspector();
      }}>
      <div className={inspected ? 'grid min-w-0 items-start gap-3 @4xl/explorer:grid-cols-[minmax(0,1fr)_minmax(18rem,39%)]' : ''}>
      {inspected && <div className="min-w-0 @4xl/explorer:sticky @4xl/explorer:top-2 @4xl/explorer:col-start-2 @4xl/explorer:row-start-1">
        <MediaInspector asset={inspected} index={activeIndex} total={assetPage.visible.length}
          step={moveInspector} close={hideInspector} open={() => openDetails(inspected)}>
          <MediaStorageBadge location={sourceFilter.location(inspected) ?? visibleStorage.location(inspected)}
            external={!mediaUploadId(inspected) && /^https?:\/\//i.test(inspected.fileUrl || inspected.url || '')} />
          {usageCount(inspected.id) > 0 && <p className="text-xs text-slate-700">مستخدمة في {usageCount(inspected.id)} من سجلات الإنتاج</p>}
          {canOpenProjects && (inspected.fileUrl || inspected.url) && ['VIDEO', 'AUDIO'].includes(inspected.mediaType) &&
            <AddMediaToProject key={inspected.id} source={{ source: 'library', mediaId: inspected.id }} durationSeconds={inspected.durationSeconds} />}
        </MediaInspector>
      </div>}
      <div aria-label="مواد مكتبة الوسائط" role="region" data-media-view={presentation}
        style={listView ? undefined : { gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,' + tile + 'px),1fr))' }}
        className={listView
          ? '@container min-w-0 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white'
          : 'grid min-w-0 gap-3'}>
        {details && <div className="hidden items-center gap-2 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 @4xl:flex">
          <span className="flex-1">المادة</span>
          {Object.entries(detailFields).filter(([key]) => columns.includes(key)).map(([key, label]) =>
            <span key={key} className={key === 'date' || key === 'person' ? 'w-24' : 'w-16'}>{label}</span>)}
          <span className="w-48">الإجراءات</span>
        </div>}
        {assetPage.visible.map((asset) => (
          <article
            key={asset.id}
            data-inspected={asset.id === inspected?.id || undefined}
            onPointerDown={event => startMediaPress(event, asset.id)}
            onPointerMove={moveMediaPress}
            onPointerUp={() => finishMediaPress(asset.id)}
            onPointerCancel={() => finishMediaPress(asset.id)}
            onPointerLeave={() => finishMediaPress(asset.id)}
            onClickCapture={event => {
              const held = suppressMediaClick.current;
              if (held?.id === asset.id && held.until >= Date.now()) {
                event.preventDefault(); event.stopPropagation(); suppressMediaClick.current = null;
              }
            }}
            onContextMenu={event => {
              if (mediaPressRef.current?.id === asset.id || (suppressMediaClick.current?.id === asset.id && suppressMediaClick.current.until >= Date.now())) { event.preventDefault(); return; }
              const trigger = event.currentTarget.querySelector<HTMLElement>('[data-asset-options]');
              if (!trigger || (event.target as HTMLElement).closest('a')) return;
              event.preventDefault();
              setMenu({ id: asset.id, x: event.clientX, y: event.clientY, trigger });
            }}
            draggable={!deletingSelection && folders.mayMove(asset)}
            onDragStart={event => {
              if (!folders.mayMove(asset)) { event.preventDefault(); return; }
              const ids = folders.selected.has(asset.id) ? folders.pickable.map(row => row.id) : [asset.id];
              event.dataTransfer.setData('application/x-madar-media-ids', JSON.stringify(ids));
              event.dataTransfer.effectAllowed = 'move';
            }}
            className={'data-[inspected=true]:bg-blue-50 data-[inspected=true]:ring-1 data-[inspected=true]:ring-inset data-[inspected=true]:ring-blue-300 ' + (listView
              ? 'grid min-w-0 grid-cols-[4.25rem_minmax(0,1fr)] items-center gap-x-2 px-2 py-2 @xl:px-3'
              : 'flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition-colors hover:border-blue-300')}
          >
            {folders.selecting && <div className="col-span-full flex items-center gap-1 border-b border-slate-200 px-2 text-xs font-semibold">
              <SelectionCheckbox label={'تحديد ' + (asset.title || asset.fileName)} checked={folders.selected.has(asset.id)}
                onChange={() => folders.toggle(asset.id)} disabled={deletingSelection || folders.moving} />
              <span aria-hidden="true">تحديد</span>
            </div>}
            <button type="button" data-media-press-target aria-label={'معاينة سريعة · ' + (asset.title || asset.fileName)}
              title="معاينة سريعة · Space" aria-pressed={asset.id === inspected?.id}
              onClick={() => asset.id === inspected?.id && presentation !== 'gallery' ? hideInspector() : quickLook(asset.id)}
              className={'theme-fixed relative flex aspect-video items-center justify-center overflow-hidden bg-slate-900 ' + (listView ? 'rounded-md' : '')}>
              <MediaThumbnail asset={asset} className="h-full w-full object-cover" icon={getMediaIcon(asset.mediaType)} />
              {!listView && <div className="absolute start-2 top-2">
                <Badge variant="default" size="sm">
                  {MEDIA_TYPE_NAMES[asset.mediaType] || 'وثيقة'}
                </Badge>
              </div>}

              {!listView && Boolean(asset.durationSeconds) && (
                <div className="absolute bottom-2 end-2 bg-slate-950/80 text-white text-2xs font-mono px-2 py-0.5 rounded-md flex items-center gap-1 backdrop-blur-xs">
                  <Clock className="w-3 h-3 text-slate-500" />
                  {Math.floor((asset.durationSeconds ?? 0) / 60)}:
                  {((asset.durationSeconds ?? 0) % 60).toString().padStart(2, '0')}
                </div>
              )}
            </button>

            {/* Content info */}
            <div className={listView ? 'grid min-w-0 gap-1 @2xl:flex @2xl:items-center @2xl:gap-2' : 'flex flex-1 flex-col justify-between gap-2 p-3'}>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold leading-snug">
                  <button
                    type="button"
                    onClick={event => {
                      event.currentTarget.focus({ preventScroll: true });
                      openDetails(asset);
                    }}
                    onKeyDown={event => { if (event.key === ' ') { event.preventDefault(); quickLook(asset.id); } }}
                    data-media-press-target
                    aria-keyshortcuts="Space"
                    aria-label={`معاينة المادة: ${asset.title || asset.fileName}`}
                    title="معاينة المادة"
                    className="w-full min-h-11 flex items-center justify-between gap-2 text-start rounded-lg text-slate-800 hover:text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    <span dir="auto" className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{asset.title || breakable(asset.fileName)}</span>
                    <Eye className="w-5 h-5 shrink-0 text-blue-700" aria-hidden="true" />
                  </button>
                </h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  {listView && <span className="text-xs text-slate-700">{MEDIA_TYPE_NAMES[asset.mediaType] || 'وثيقة'}</span>}
                  {listView && Boolean(asset.durationSeconds) && <bdi className="text-xs tabular-nums text-slate-700">
                    {Math.floor((asset.durationSeconds ?? 0) / 60)}:{((asset.durationSeconds ?? 0) % 60).toString().padStart(2, '0')}
                  </bdi>}
                  <MediaStorageBadge location={sourceFilter.location(asset) ?? visibleStorage.location(asset)}
                    external={!mediaUploadId(asset) && /^https?:\/\//i.test(asset.fileUrl || asset.url || '')} />
                  {!(asset.fileUrl || asset.url) ? <span className="text-xs text-slate-600">تفاصيل فقط</span>
                    : !['IMAGE', 'VIDEO', 'AUDIO'].includes(asset.mediaType) && <span className="text-xs text-slate-600">متاح للتنزيل</span>}
                </div>
                {mediaRightsIssue(asset) && <p className="mt-1 text-2xs font-bold text-amber-800">{mediaRightsIssue(asset)}</p>}
                {(asset.mediaType === 'VIDEO' || usageCount(asset.id) > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-2xs font-bold">
                    {asset.mediaType === 'VIDEO' && (
                      <span className={`px-1.5 py-0.5 rounded-md ${isVideoReady(asset.videoStatus) ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>
                        {videoStatusName(asset.videoStatus)}
                      </span>
                    )}
                    {usageCount(asset.id) > 0 && <span className="px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700">مستخدمة في {usageCount(asset.id)}</span>}
                  </div>
                )}
                {!listView && asset.tags && asset.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {asset.tags.map((tg) => (
                      <button
                        type="button"
                        key={tg}
                        onClick={() => setSearchQuery(tg)}
                        title={`تصفية بالوسم #${tg}`}
                        className="max-w-full text-2xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-slate-900 px-2 py-0.5 rounded-md [overflow-wrap:anywhere]"
                      >
                        #{tg}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {details && <div className="flex min-w-0 flex-wrap gap-2 text-xs text-slate-600 @4xl:contents">
                {columns.includes('size') && <bdi className="tabular-nums @4xl:w-16" title="الحجم">{byteLabel(assetBytes(asset))}</bdi>}
                {columns.includes('date') && <bdi className="@4xl:w-24" title="تاريخ الرفع">{asset.createdAt && Number.isFinite(Date.parse(asset.createdAt)) ? new Date(asset.createdAt).toLocaleDateString('ar-EG', { timeZone: zone }) : '—'}</bdi>}
                {columns.includes('person') && <span className="truncate @4xl:w-24" title={asset.uploadedByName}>{asset.uploadedByName || asset.ownerName || 'النظام'}</span>}
                {columns.includes('duration') && <bdi className="tabular-nums @4xl:w-16" title="المدة">{asset.durationSeconds ? Math.floor(asset.durationSeconds / 60) + ':' + Math.floor(asset.durationSeconds % 60).toString().padStart(2, '0') : '—'}</bdi>}
              </div>}
              {!details && !listView && <span className="truncate text-xs text-slate-600">{asset.uploadedByName || asset.ownerName || 'النظام'}</span>}
              <div className={'flex min-w-0 flex-wrap items-center text-xs text-slate-600 ' + (listView ? 'justify-end @4xl:w-48' : 'justify-between border-t border-slate-100 pt-1')}>
                  <AssetOptions name={asset.title || asset.fileName} favorite={favoriteIds.has(asset.id)} toggle={() => toggleStar(asset.id)}
                    expanded={menu?.id === asset.id}
                    open={trigger => {
                      const rect = trigger.getBoundingClientRect();
                      setMenu(menu?.id === asset.id ? undefined : { id: asset.id, x: rect.right, y: rect.bottom, trigger });
                    }} />
                  <CopyMediaLink label={'نسخ الرابط · ' + (asset.title || asset.fileName)} links={[assetLink(asset.id)]} />
                  {(asset.fileUrl || asset.url) && (
                    <a
                      href={downloadHref(asset.fileUrl || asset.url)}
                      download={asset.originalName || asset.fileName || true}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={explorerAction}
                      title="تنزيل الملف"
                      aria-label={`تنزيل ${asset.title || asset.fileName}`}
                    >
                      <Download className="w-4 h-4" />
                    </a>
                  )}
                  {canDeleteAsset(asset) && (
                  <button
                    type="button"
                    onClick={async () => {
                      const name = asset.title || asset.fileName;
                      const message = asset.privateMessageMedia
                        ? `إزالة مرجع المرفق «${name}» من مكتبة الوسائط؟ يبقى الملف في الرسالة.`
                        : `نقل «${name}» إلى سلة المحذوفات؟ يمكنك استعادة المادة وملفها ما دامت في السلة.`;
                      const action = asset.privateMessageMedia ? 'إزالة مرجع المرفق' : 'نقل إلى سلة المحذوفات';
                      if (await confirmDialog({ title: action, message, confirmLabel: action, danger: true })) onDeleteMedia(asset.id);
                    }}
                    className={explorerAction + " hover:bg-rose-50 hover:text-rose-700"}
                    title={asset.privateMessageMedia ? 'إزالة مرجع المرفق' : 'نقل إلى سلة المحذوفات'}
                    aria-label={`${asset.privateMessageMedia ? 'إزالة مرجع المرفق' : 'نقل إلى سلة المحذوفات'}: ${asset.title || asset.fileName}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  )}
              </div>
            </div>
          </article>
        ))}

        {filteredAssets.length === 0 && sourceFilter.loading && !sourceFilter.error && (
          <SkeletonRows showLabel className="col-span-full" label="جارٍ التحقق من أماكن التخزين…" variant="cards" />
        )}
        {filteredAssets.length === 0 && !sourceFilter.loading && !sourceFilter.error && (
          <div className="col-span-full py-16 flex flex-col items-center justify-center text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            <HardDrive className="w-10 h-10 mb-3 text-slate-400" aria-hidden="true" />
            <p role="status" className="font-semibold text-sm">{mediaAssets.length === 0 ? 'المكتبة فارغة.' : 'لا مواد تطابق الفلاتر الحالية.'}</p>
            {mediaAssets.length > 0 ? (
              <button type="button" onClick={resetFilters} className="min-h-11 px-3 text-sm font-semibold text-blue-700 hover:underline">مسح الفلاتر</button>
            ) : canUpload && <p className="text-xs text-slate-500 mt-1">ارفع ملفاً من «رفع مادة وسائط جديدة».</p>}
          </div>
        )}
      </div>
      </div>
      </div>
      {menu && target && <AssetMenu anchor={menu} onClose={closeMenu}>
        <button type="button" onClick={() => { closeMenu(); quickLook(target.id); }}><PanelLeftOpen size={16} />معاينة سريعة</button>
        <button type="button" onClick={() => { closeMenu(); openDetails(target); }}><Eye size={16} />التفاصيل والتحرير</button>
        <button type="button" onClick={() => { toggleStar(target.id); closeMenu(); }}><Star size={16} />{favoriteIds.has(target.id) ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}</button>
        <CopyMediaLink label="نسخ رابط المادة" links={[assetLink(target.id)]} className="text-start" withText />
        {(target.fileUrl || target.url) && <a href={downloadHref(target.fileUrl || target.url)} download={target.originalName || target.fileName || true}
          target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center gap-2 rounded-lg px-3 hover:bg-slate-100"><Download size={16} />تنزيل الملف</a>}
      </AssetMenu>}
      <ShowMore remaining={assetPage.remaining} onMore={assetPage.showMore} onAll={assetPage.showAll} noun="مادة" />
      <CollectionPager collection="media" query={searchQuery} noun="المواد" />

      </div>
      </div>

      {(destinationsOpen || storageFocus) && <MediaDestinations key={focusId || 'destinations'} initial={storageFocus} userId={currentUser.id} onClose={closeDestinations}
        isAdmin={canConfigureStorage}
        canManage={RbacService.hasPermission(currentUser, 'media.delete')}
        onConfigure={canConfigureStorage ? () => {
          closeDestinations();
          navigateTo.emit('/settings/storage');
        } : undefined}
        onImport={canUpload ? (file, provider) => { closeDestinations(); handleOpenUpload(file, provider); } : undefined} />}

      <Modal isOpen={dropboxOpen} onClose={() => setDropboxOpen(false)} title="تصفّح Dropbox">
        <ExternalFilePicker sources={['dropbox']} onPicked={canUpload ? file => {
          setDropboxOpen(false);
          handleOpenUpload(file, 'dropbox');
        } : undefined} />
      </Modal>

      {/* Upload Modal */}
      <FormPage
        isOpen={isUploadModalOpen}
        onClose={closeUpload}
        title="رفع وتسجيل مادة وسائط جديدة"
        subtitle="أرشفة الصور، التقارير المرئية، والمقاطع الصوتية في بنك الوسائط المركزي"
        maxWidth="lg"
      >
        <form onSubmit={handleSaveUpload} className="space-y-4">
          {folders.canFileByDate && <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 pb-2">
            <label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
              <input type="checkbox" aria-label="الحفظ في مجلد اليوم" checked={useDay}
                disabled={savingUpload || uploadProgress !== null || (!!retryFile && !canRelocateUpload)}
                onChange={e => {
                  if (retryFile && dateCapableFolder && cloudDayOverride === undefined) void discardMediaUpload(retryFile);
                  setDayEnabled(e.target.checked);
                }} />
              الحفظ في مجلد اليوم
              {useDay && <bdi dir="ltr" data-testid="library-date-path" className="ms-auto text-blue-800 tabular-nums">{transferDay || today}</bdi>}
            </label>
            <p className="text-xs leading-5 text-slate-600" role="status">
              {useDay ? <>من جذر مكتبة المحطة حسب توقيت <bdi>{zone}</bdi>. نتذكر اختيارك على هذا الجهاز بعد الحفظ.</>
                : <>داخل المكتبة · <bdi className="break-words">{folders.destinationName(folders.folder?.id ?? null)}</bdi></>}
              {uploaded && ' تغيير مجلد المكتبة لا ينقل الملف المرفوع.'}
            </p>
          </div>}
          {!uploaded && <NamedMediaDestinationPicker choices={namedDestinations}
            id={destinationId} folder={namedDestination.folder} onChange={(id, folder) => {
              if (canRelocateUpload && retryFile) void discardMediaUpload(retryFile);
              if (id !== destinationId || !mediaUploadFolder(folder.trim())) setCloudDayOverride(undefined);
              setNamedDestination({ id, folder });
            }}
            disabled={uploadProgress !== null || (!!retryFile && !canRelocateUpload)}
            loading={!storageOptions} failed={storageOptions?.failed}
            primary={destination === 'local' ? { provider: 'local' } : defaultMediaPlace(storage)} />}
          {!uploaded && dateCapableFolder &&
            <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={organizeByDate} disabled={uploadProgress !== null || (!!retryFile && !canRelocateUpload)}
                onChange={event => {
                  if (retryFile) void discardMediaUpload(retryFile);
                  setCloudDayOverride(event.target.checked);
                }} />
              تنظيم الرفع داخل هذا المجلد حسب المحطة والسنة والشهر واليوم على {selectedStorageDestination?.provider === 'dropbox' ? 'Dropbox' : 'Google Drive'}
            </label>}
          {!uploaded && !destinationId && <MediaUploadDestination value={destination} onChange={setDestination} status={storage}
            disabled={uploadProgress !== null || !!retryFile} share={keepInShare} onShare={setKeepInShare} />}
          {/* File upload */}
          <div className="p-3 bg-blue-50/50 rounded-xl border border-blue-100 space-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input id="media-file-input" type="file" aria-describedby="media-file-types"
                accept={ACCEPTED_UPLOAD_TYPES.join(',')}
                disabled={savingUpload || !storageOptions || uploadProgress !== null || !!retryFile || unavailableDestination}
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  void handleFileSelected(file);
                }} className="peer sr-only" />
              <label htmlFor="media-file-input" className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-600 peer-disabled:cursor-default peer-disabled:opacity-60">
                <UploadCloud size={16} aria-hidden="true" /> {uploaded ? 'استبدال الملف' : 'اختر ملفًا من الجهاز'}
              </label>
              {uploaded && <button type="button" onClick={detachFile} disabled={savingUpload}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-slate-700 hover:bg-white disabled:opacity-50">
                <X size={16} aria-hidden="true" /> إزالة الملف من النموذج
              </button>}
              <span id="media-file-types" className="text-xs text-slate-700">صور وفيديو وصوت، ووثائق PDF فقط</span>
            </div>
            {uploadProgress !== null && (
              <div className="space-y-1">
                <div className="w-full h-2 bg-blue-100 rounded-full overflow-hidden" role="progressbar" aria-label="تقدم رفع الملف" aria-valuemin={0} aria-valuemax={100} aria-valuenow={uploadProgress}>
                  <div className="h-full bg-blue-600 transition-all" style={{ width: `${uploadProgress}%` }} />
                </div>
                <button type="button" className="min-h-11 text-sm font-semibold text-blue-700 hover:underline" onClick={() => activeUpload.current?.abort()}>إيقاف الرفع</button>
              </div>
            )}
            {uploaded && (
              <div role="status" className="space-y-1 text-xs text-slate-700">
                <p className="font-semibold text-emerald-700">اكتمل نقل الملف. أكمل البيانات واحفظ المادة.</p>
                <p className="break-words">{uploaded.source && `أُضيف الملف من ${MEDIA_STORAGE_SERVICES[uploaded.source]} — `}
                  <bdi className="break-all">{uploaded.originalName}</bdi> · <bdi dir="ltr">{byteLabel(uploaded.sizeBytes)}</bdi></p>
              </div>
            )}
            {uploaded && (uploaded.storageLocation || confirmedStorage?.primary) && (
              <p className="text-xs text-slate-800">مكان الحفظ الفعلي · <StoragePlaceLine place={(uploaded.storageLocation || confirmedStorage?.primary)!} /></p>
            )}
            {uploadError && <p role="alert" className="text-sm text-rose-800 font-semibold">{uploadError}</p>}
            {canRelocateUpload && retryFile && <p role="status" className="text-sm text-slate-700">
              احتفظنا بالملف <bdi className="break-all">{retryFile.name}</bdi> في هذه النافذة. اختر مجلدًا يسمح بالتعديل ثم أعد المحاولة.
            </p>}
            {uploadError && retryFile && <button type="button" disabled={unavailableDestination}
              className="min-h-11 px-3 bg-white border border-blue-300 rounded-lg text-sm font-bold text-blue-700 hover:bg-blue-50 disabled:opacity-50"
              onClick={() => void handleFileSelected(retryFile)}>إعادة محاولة رفع الملف</button>}
            {uploadError && retryFile && <button type="button" className="min-h-11 px-3 text-sm font-semibold text-slate-700" onClick={() => {
              void discardMediaUpload(retryFile);
              setRetryFile(null);
              setTransferDay('');
              setCanRelocateUpload(false);
              setUploadError(null);
            }}>إلغاء المحاولة</button>}
            {externalSources.length > 0 && !uploaded && !retryFile && (
              <button type="button" onClick={() => setShowExternal((v) => !v)} aria-expanded={showExternal} className="min-h-10 text-xs font-bold text-blue-700 underline">
                {showExternal ? 'إخفاء' : `أو أضف ملفاً موجوداً في ${externalSources.map((x) => TARGET_NAMES[x]).join(' أو ')}`}
              </button>
            )}
            {showExternal && !uploaded && !retryFile && (
              <ExternalFilePicker
                sources={externalSources}
                onPicked={(file, source) => {
                  attachFile({ ...file, source });
                  setShowExternal(false);
                }}
              />
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="media-title-input" className="block text-xs font-bold text-slate-700">عنوان المادة أو الملف *</label>
              {title && (
                <button
                  type="button"
                  onClick={() => setManualTitle({ text: '', review: false })}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="media-title-input"
              type="text"
              required
              value={title}
              aria-describedby={reviewTitle ? 'media-title-review' : undefined}
              onChange={(e) => setManualTitle({ text: e.target.value, review: false })}
              placeholder="مثال: لقطات من المؤتمر الصحفي الاقتصادي"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
            {reviewTitle && <p id="media-title-review" role="status" className="mt-1 text-xs text-slate-700">
              احتفظنا بعنوانك. راجع ملاءمته للملف المحدد.
              <button type="button" onClick={() => setManualTitle(null)} className="min-h-11 px-2 font-semibold text-blue-800 underline">استخدام اسم الملف</button>
            </p>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="media-type-select" className="block text-xs font-bold text-slate-700 mb-1">نوع الوسيط</label>
              <select
                id="media-type-select"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as MediaType)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              >
                <option value="IMAGE">صورة فوتوغرافية (JPG/PNG)</option>
                <option value="VIDEO">مقطع فيديو للبث (MP4)</option>
                <option value="AUDIO">ملف صوتي / مكالمة (MP3/WAV)</option>
                <option value="DOCUMENT">وثيقة صحفية / بيان (PDF)</option>
              </select>
            </div>

            <div>
              <label htmlFor="media-duration-input" className="block text-xs font-bold text-slate-700 mb-1">المدة (للفيديو والصوت)</label>
              <input
                id="media-duration-input"
                type="number"
                inputMode="numeric"
                min="0"
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                disabled={mediaType !== 'VIDEO' && mediaType !== 'AUDIO'}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-mono text-center focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all disabled:bg-slate-100 disabled:text-slate-400"
              />
              {(mediaType === 'VIDEO' || mediaType === 'AUDIO') && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {DURATION_PRESETS.map((dp) => (
                    <button
                      key={dp.value}
                      type="button"
                      onClick={() => setDurationSeconds(dp.value)}
                      className="text-2xs bg-slate-100 hover:bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded"
                    >
                      {dp.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="media-url-input" className="block text-xs font-bold text-slate-700">{uploaded ? 'رابط الملف المحدد' : 'أو رابط ملف خارجي (URL)'}</label>
              {!uploaded && externalUrl && (
                <button
                  type="button"
                  onClick={() => setExternalUrl('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="media-url-input"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              spellCheck="false"
              value={fileUrl}
              readOnly={!!uploaded}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-left focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 font-mono transition-all"
              dir="ltr"
            />
            {fileUrl.trim() && (mediaType === 'IMAGE' || mediaType === 'VIDEO' || mediaType === 'AUDIO') && (
              <UploadPreview key={JSON.stringify([mediaType, uploaded?.url, fileUrl.trim()])}
                kind={mediaType} url={fileUrl.trim()} transferred={!!uploaded} />
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="media-tags-input" className="block text-xs font-bold text-slate-700">الوسوم والكلمات الدلالية (مفصولة بفواصل)</label>
              {tagsInput && (
                <button
                  type="button"
                  onClick={() => setTagsInput('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="media-tags-input"
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="أخبار، اقتصاد، مباشر..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
            <div className="mt-1.5 flex flex-wrap gap-1">
              <span className="text-2xs text-slate-500 flex items-center gap-0.5">
                <Tag className="w-3 h-3 text-slate-500" />
                اقتراحات:
              </span>
              {TAG_SUGGESTIONS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleAddTag(tag)}
                  className="text-2xs bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-blue-700 px-1.5 py-0.5 rounded transition-colors"
                >
                  +{tag}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="media-desc-textarea" className="block text-xs font-bold text-slate-700">وصف المادة وسياق الاستخدام التحريري</label>
              {description && (
                <button
                  type="button"
                  onClick={() => setDescription('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <textarea
              id="media-desc-textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="ملاحظات حول حقوق الملكية، المصدر الأصلي، أو البرامج المستهدفة..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={closeUpload}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={savingUpload || uploadProgress !== null}
              className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-60"
            >
              {savingUpload ? 'جارٍ الحفظ...' : 'حفظ في مكتبة مدار'}
            </button>
          </div>
        </form>
      </FormPage>

      {/* Preview Modal */}
      {previewAsset && (
        <Modal
          isOpen={true}
          onClose={closePreview}
          title={`معاينة المادة: ${previewAsset.title || previewAsset.fileName}`}
          maxWidth="6xl"
        >
          <div className="@container">
          <div className="grid min-w-0 items-start gap-4 @3xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-3 @3xl:sticky @3xl:top-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
              <span>{MEDIA_TYPE_NAMES[previewAsset.mediaType] || previewAsset.mediaType}</span>
              <MediaStorageBadge location={previewLocations?.data ?? sourceFilter.location(previewAsset) ?? visibleStorage.location(previewAsset)}
                external={!previewUploadId && /^https?:\/\//i.test(previewUrl)} />
            </div>
            {!previewUrl ? <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              بيانات المادة متاحة. لا يوجد ملف للمعاينة.
            </p> : previewAsset.mediaType === 'IMAGE' ? (
              <img
                key={previewKey}
                src={previewUrl}
                onError={() => setPreviewFailure(previewKey)}
                alt={previewAsset.title || previewAsset.fileName}
                className="theme-fixed w-full max-h-96 object-contain rounded-xl bg-slate-950"
              />
            ) : previewAsset.mediaType === 'VIDEO' ? (
              <video
                onLoadedMetadata={event => seekReview(event.currentTarget)}
                ref={element => { previewPlayer.current = element; }}
                key={previewKey}
                src={previewUrl}
                onError={() => setPreviewFailure(previewKey)}
                controls
                preload="metadata"
                aria-label={`تشغيل الفيديو: ${previewAsset.title || previewAsset.fileName}`}
                className="theme-fixed w-full max-h-96 rounded-xl bg-slate-950"
              >
                المتصفح لا يدعم تشغيل هذا الفيديو؛ استخدم رابط التنزيل.
              </video>
            ) : previewAsset.mediaType === 'AUDIO' ? (
              <div className="theme-fixed p-6 bg-slate-900 rounded-xl text-center text-white space-y-3">
                <Music className="w-10 h-10 mx-auto text-purple-400" aria-hidden="true" />
                <p className="text-xs font-mono">{previewAsset.fileName}</p>
                <audio
                  onLoadedMetadata={event => seekReview(event.currentTarget)}
                  ref={element => { previewPlayer.current = element; }}
                  key={previewKey}
                  src={previewUrl}
                  onError={() => setPreviewFailure(previewKey)}
                  controls
                  preload="metadata"
                  aria-label={`تشغيل الصوت: ${previewAsset.title || previewAsset.fileName}`}
                  className="w-full"
                >
                  المتصفح لا يدعم تشغيل هذا الملف الصوتي؛ استخدم رابط التنزيل.
                </audio>
              </div>
            ) : (
              <div className="theme-fixed p-8 bg-slate-900 rounded-xl text-center text-white space-y-2">
                <FileText className="w-12 h-12 mx-auto text-amber-400" aria-hidden="true" />
                <p className="text-xs font-mono">{previewAsset.fileName}</p>
                <p className="text-sm">يمكنك تنزيل الملف لعرضه خارج مدار.</p>
              </div>
            )}

            {previewUrl && previewFailure === previewKey && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p role="status" className="flex-1 text-sm text-amber-900">تعذّر تحميل المعاينة. يمكنك المحاولة مجددًا أو تنزيل الملف من التفاصيل.</p>
              <button type="button" className="min-h-11 rounded-lg border border-amber-300 px-3 text-sm font-semibold text-amber-900"
                onClick={() => setPreviewAttempt(attempt => attempt + 1)}>إعادة تحميل المعاينة</button>
            </div>}

            {canOpenProjects && previewUrl && (previewAsset.mediaType === 'VIDEO' || previewAsset.mediaType === 'AUDIO') &&
              <AddMediaToProject key={'project:' + previewAsset.id} source={{ source: 'library', mediaId: previewAsset.id }} durationSeconds={previewAsset.durationSeconds} />}

            </div>
            <div className="min-w-0 space-y-3">
            <MediaEditorialPanel key={'editorial:' + previewAsset.id} asset={previewAsset} player={previewPlayer} canEdit={canUpload} canManageRights={canApproveVideo}
              onQuote={canQuote ? segment => setQuote({ asset: previewAsset, segment }) : undefined}
              onSave={async patch => {
                const current = apiService.getMedia().find(asset => asset.id === previewAsset.id);
                if (!current) throw new Error('المادة لم تعد متاحة في المكتبة.');
                const field = patch.editRanges ? 'editRanges' : 'rights';
                if (JSON.stringify(current[field] ?? null) !== JSON.stringify(previewAsset[field] ?? null)) {
                  setPreviewAsset(current);
                  throw new Error('تغيّرت بيانات المادة لدى زميل. راجع النسخة المحدّثة ثم أعد الحفظ.');
                }
                apiService.updateMedia(previewAsset.id, patch);
                const saved = await confirmSaved('media', previewAsset.id, 'حُفظت بيانات المادة');
                const latest = apiService.getMedia().find(asset => asset.id === previewAsset.id);
                if (latest) setPreviewAsset(previous => previous?.id === latest.id ? latest : previous);
                return saved;
              }} />

            {canUpload && (
              <form onSubmit={handleSaveDetails} className="p-3 rounded-xl border border-slate-200 space-y-3" aria-label="بيانات المادة">
                <div>
                  <label htmlFor="media-edit-title" className="block text-xs font-bold text-slate-700 mb-1">العنوان *</label>
                  <input
                    id="media-edit-title"
                    type="text"
                    required
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="media-edit-tags" className="block text-xs font-bold text-slate-700 mb-1">الوسوم (افصل بينها بفاصلة)</label>
                  <input
                    id="media-edit-tags"
                    type="text"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                    className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="media-edit-desc" className="block text-xs font-bold text-slate-700 mb-1">الوصف</label>
                  <textarea
                    id="media-edit-desc"
                    rows={2}
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!editDirty || savingEdit}
                    className="min-h-11 px-4 text-xs font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}
                  </button>
                </div>
              </form>
            )}

            <div className="midone-media-meta p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2">
              {!canUpload && previewAsset.description && (
                <p className="text-slate-700 pb-2 border-b border-slate-200">{previewAsset.description}</p>
              )}
              {previewAsset.id.startsWith('field-upl-') && previewAsset.relatedEntityId &&
                (previewAsset.relatedEntityType === 'NEWS' || previewAsset.relatedEntityType === 'TASK') && <button type="button"
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50"
                  onClick={() => navigateTo.emit((previewAsset.relatedEntityType === 'NEWS' ? '/news/' : '/tasks/') + encodeURIComponent(previewAsset.relatedEntityId!))}>
                  <FileText size={16} aria-hidden="true" />
                  {previewAsset.relatedEntityType === 'NEWS' ? 'فتح الخبر المرتبط' : 'فتح التكليف المرتبط'}
                </button>}
              <div className="flex justify-between">
                <span className="text-slate-500">اسم الملف:</span>
                <span className="font-mono text-slate-700 break-all" dir="auto">{previewAsset.fileName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">النوع:</span>
                <span className="font-semibold text-slate-800">{MEDIA_TYPE_NAMES[previewAsset.mediaType] || previewAsset.mediaType}</span>
              </div>
              {previewAsset.mediaType === 'VIDEO' && (
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="preview-video-status" className="text-slate-500">حالة الفيديو:</label>
                  {canUpload ? (
                    <select
                      id="preview-video-status"
                      value={previewAsset.videoStatus || 'RAW'}
                      onChange={(e) => {
                        const updated = apiService.updateMedia(previewAsset.id, {
                          videoStatus: e.target.value as any,
                          ...(e.target.value === 'EDITING' && !previewAsset.editorId ? { editorId: currentUser.id, editorName: currentUser.fullName } : {}),
                        });
                        setPreviewAsset(updated as any);
                      }}
                      className="text-xs px-2 py-1 border border-slate-300 rounded-lg bg-white"
                    >
                      {VIDEO_STATUSES.map((v) => (
                        <option key={v.id} value={v.id} disabled={v.id === 'APPROVED' && !canApproveVideo && previewAsset.videoStatus !== 'APPROVED'}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="font-semibold text-slate-800">{videoStatusName(previewAsset.videoStatus)}</span>
                  )}
                </div>
              )}
              {previewAsset.editorName && (
                <div className="flex justify-between">
                  <span className="text-slate-500">المونتير:</span>
                  <span className="font-semibold text-slate-800">{previewAsset.editorName}</span>
                </div>
              )}
              <div className="pt-1 border-t border-slate-200">
                <span className="text-slate-500 block mb-1">مستخدمة في:</span>
                {apiService.getMediaUsage(previewAsset.id).length === 0 ? (
                  <span className="text-slate-500">غير مرتبطة بأي خبر أو فقرة بعد</span>
                ) : (
                  <ul className="space-y-1">
                    {apiService.getMediaUsage(previewAsset.id).map((u) => (
                      <li key={`${u.kind}:${u.id}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewAsset(null);
                            navigateTo.emit(u.kind === 'news' ? `/news/${encodeURIComponent(u.id)}` : `/episodes/${encodeURIComponent(u.id)}`);
                          }}
                          className="text-start text-blue-700 hover:underline"
                        >
                          {u.kind === 'news' ? 'خبر' : 'فقرة'}: <strong>{u.title}</strong>
                          {u.episodeTitle ? ` (${u.episodeTitle})` : ''}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">أُضيف بواسطة</span>
                <span className="font-semibold text-slate-800">{previewAsset.uploadedByName || 'النظام'}</span>
              </div>
              {previewUploadId && (
                <div className="pt-1 border-t border-slate-200 space-y-1">
                  <span className="text-slate-500 block">أماكن حفظ الملف</span>
                  {previewLocations?.failed ? (
                    <p className="text-slate-600">تعذر قراءة أماكن حفظ الملف.</p>
                  ) : previewLocations?.data ? (
                    <ul className="space-y-1">
                      {previewLocations.data.primary && <li className="text-slate-700">
                        الحفظ الأساسي · <StoragePlaceLine place={previewLocations.data.primary} />
                      </li>}
                      {previewLocations.data.primary?.provider !== 'local' && <li className="text-slate-700">
                        {previewLocations.data.local ? 'خادم مدار · نسخة متاحة' : 'خادم مدار · لا توجد نسخة'}
                      </li>}
                      {!previewLocations.data.primary && !previewLocations.data.local && !previewLocations.data.copies.length &&
                        <li className="text-slate-600">مكان الحفظ الخارجي غير متاح لهذا الحساب.</li>}
                      {additionalStorageCopies(previewLocations.data).map((c) => (
                        <li key={c.target} className="flex flex-wrap items-center gap-2 text-slate-700">
                          <span className={`px-1.5 py-0.5 rounded-md text-2xs font-bold ${c.state === 'DONE' ? 'bg-emerald-50 text-emerald-800' : c.state === 'FAILED' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-900'}`}>
                            {TARGET_NAMES[c.target]} · {c.state === 'DONE' ? 'نسخة مسجّلة' : c.state === 'FAILED' ? 'تعذّر النسخ' : 'بانتظار النسخ'}
                          </span>
                          {c.target === 'share' && c.state === 'DONE' && c.path && (
                            <button type="button" onClick={() => navigator.clipboard.writeText(shareAddress(c.path))} className="min-h-9 px-2 rounded-md border border-slate-300 text-2xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1">
                              <Copy className="w-3 h-3" aria-hidden="true" /> {storage?.share.displayPath ? 'نسخ المسار في الشبكة' : 'نسخ المسار النسبي'}
                            </button>
                          )}
                          {c.target === 'dropbox' && c.path && <span className="text-2xs text-slate-500 break-all" dir="auto">{c.path}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-slate-600">جارٍ قراءة أماكن الحفظ…</p>}
                </div>
              )}
              {!previewUploadId && /^https?:\/\//i.test(previewUrl) && (
                <p className="pt-1 border-t border-slate-200 text-slate-700">مصدر الملف · رابط خارجي</p>
              )}
              {previewAsset.durationSeconds && (
                <div className="flex justify-between">
                  <span className="text-slate-500">المدة:</span>
                  <span className="font-mono text-slate-700 font-bold">
                    {Math.floor(previewAsset.durationSeconds / 60)}:
                    {(previewAsset.durationSeconds % 60).toString().padStart(2, '0')} دقيقة
                  </span>
                </div>
              )}
              {previewAsset.tags && previewAsset.tags.length > 0 && (
                <div className="flex items-center gap-1 pt-1 border-t border-slate-200">
                  <span className="text-slate-500">الوسوم:</span>
                  <div className="flex flex-wrap gap-1">
                    {previewAsset.tags.map((t) => (
                      <span key={t} className="text-2xs bg-slate-200 px-2 py-0.5 rounded-md text-slate-700">
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
              {(previewAsset.fileUrl || previewAsset.url) && (
                <a
                  href={downloadHref(previewAsset.fileUrl || previewAsset.url)}
                  download={previewAsset.originalName || previewAsset.fileName || true}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 min-h-11 px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 rounded-lg border border-slate-200"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  تنزيل الملف
                </a>
              )}
              <CopyMediaLink links={[assetLink(previewAsset.id)]} label="نسخ رابط الملف" withText
                className="flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-100" />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canDeleteAsset(previewAsset) && (
                  <button
                    type="button"
                    onClick={async () => {
                      const name = previewAsset.title || previewAsset.fileName;
                      const message = previewAsset.privateMessageMedia
                        ? `إزالة مرجع المرفق «${name}» من مكتبة الوسائط؟ يبقى الملف في الرسالة.`
                        : `نقل «${name}» إلى سلة المحذوفات؟ يمكنك استعادة المادة وملفها ما دامت في السلة.`;
                      const action = previewAsset.privateMessageMedia ? 'إزالة مرجع المرفق' : 'نقل إلى سلة المحذوفات';
                      if (!(await confirmDialog({ title: action, message, confirmLabel: action, danger: true }))) return;
                      const id = previewAsset.id;
                      closePreview();
                      onDeleteMedia(id);
                    }}
                    className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-3 py-1.5 text-xs font-bold border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 rounded-xl"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    حذف
                  </button>
                )}
                <button
                  type="button"
                  onClick={closePreview}
                  className="min-h-11 sm:min-h-10 px-4 py-1.5 text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-xl"
                >
                  إغلاق
                </button>
              </div>
            </div>
            </div>
          </div>
          </div>
        </Modal>
      )}
      {quote && <MediaQuoteDialog asset={quote.asset} segment={quote.segment} user={currentUser} onClose={() => setQuote(undefined)} />}
    </div>
  );
};
