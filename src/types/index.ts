/**
 * Types & Data Models for Broadcast Newsroom & Program Production System
 */

import type { BookingStatus, ContactLogEntry, EpisodeBrief, EpisodeTopic, ProgramTemplate, QuestionKind, ReportBrief, SegmentGuest } from '../shared/episodePlan';
import type { WorkflowDelegations, WorkflowRoles } from '../shared/workflowTracks';
import type { AiReviewFields } from '../shared/aiHumanReview';

export type UserRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'EDITOR'
  | 'JOURNALIST'
  | 'PRODUCER'
  | 'PRESENTER'
  | 'REPORTER'
  | 'MEDIA'
  | 'CREW'
  | 'SUPPORT_SERVICES'
  | 'VIEWER'
  | 'MAIN_STATION_MANAGER'
  | 'GENERAL_MANAGER'
  | 'STATION_MANAGER'
  | 'DIRECTOR'
  | 'PREPARER'
  | 'MONTAGE'
  | 'QUALITY'
  | 'MONITOR'
  | 'REPORTS_EDITOR';


export interface User {
  id: string;
  fullName: string;
  fullNameEn?: string;
  email: string;
  phone?: string;
  role: UserRole;
  customRoleId?: string;
  /** Explicit production roles by track. An omitted or null policy preserves legacy access. */
  workflowRoles?: WorkflowRoles | null;
  /** Time-limited production permissions, independent of editorial approval. */
  workflowDelegations?: WorkflowDelegations;
  avatarUrl: string;
  jobTitle: string;
  /** Display name of the department (kept in sync with departmentId). */
  department: string;
  /** Structured department id (see shared/departments). */
  departmentId?: string;
  /** Station (bureau) the colleague works at (see shared/stations). */
  stationId?: string;
  /** General manager: the stations this person follows (union of their scopes; see shared/stations). */
  managedStationIds?: string[];
  /** General manager: station groups (regions) this person follows. */
  managedGroupIds?: string[];
  /** Null/absent inherits the usual station reach; otherwise this is a restrictive per-account ceiling. */
  stationScopeIds?: string[] | null;
  /** Air commands only. Null inherits the existing rights, an empty list forbids all outputs. */
  cgAirStationIds?: string[] | null;
  staffId?: string;
  bio?: string;
  lastLogin?: string;
  twoFactorEnabled?: boolean;
  customPermissions?: string[];
  isActive: boolean;
  createdAt: string;
  deletedAt?: string | null;
}

export interface Permission {
  code: string;
  nameAr: string;
  category: string;
}

export type NewsPriority = 'CRITICAL' | 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW' | 'MEDIUM';

export type NewsStatus =
  | 'DRAFT'
  | 'IN_PROGRESS'
  | 'UNDER_REVIEW'
  | 'NEEDS_REVISION'
  | 'APPROVED'
  | 'SCHEDULED'
  | 'PUBLISHED'
  | 'ARCHIVED'
  | 'REJECTED'
  | 'UNPUBLISHED';

export interface Category {
  id: string;
  /** Reversible alias. Historical records keep their original source ID and name. */
  mergedIntoId?: string | null;
  nameAr: string;
  parentId?: string | null;
  nameEn?: string;
  slug?: string;
  color?: string;
  colorCode?: string;
  orderIndex?: number;
  description?: string;
}

export type SourceType =
  | 'REPORTER'
  | 'NEWS_AGENCY'
  | 'OFFICIAL_STATEMENT'
  | 'INTERVIEW'
  | 'SOCIAL_MEDIA'
  | 'SPECIAL_SOURCE'
  | 'OTHER'
  | (string & {});

export interface NewsSource {
  id: string;
  name: string;
  type: SourceType;
  reliabilityScore: number; // 1 to 5
  contactInfo?: string;
  notes?: string;
  /** RSS/Atom feed polled by the server into the wire desk. */
  feedUrl?: string;
  feedEnabled?: boolean;
  monitorTransport?: 'feed' | 'web' | 'telegram' | 'x' | 'whatsapp' | 'reliefweb';
  /** Approved public application identifier for the ReliefWeb API (not an access token). */
  reliefWebAppName?: string;
  webWatchMode?: 'page' | 'links';
  /** Non-numeric page edits accumulate until this number of changed blocks. */
  webWatchMinBlocks?: number;
  channelOwner?: 'organization' | 'public';
  monitorRule?: { recipient: 'user' | 'department'; id: string; keywords?: string[]; urgentOnly?: boolean } | null;
}

/** Fields prefilled into a new story (e.g. from an agency wire). */
export interface NewsDraftSeed {
  wireId?: string;
  /** Planning-diary entry the story is written for. */
  diaryId?: string;
  storyId?: string;
  categoryId?: string;
  locationName?: string;
  title: string;
  summary: string;
  content: string;
  sourceId?: string;
  internalNotes: string;
}

/** An item fetched by the server from an agency feed (read-only for clients). */
export interface WireItem {
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
  /** Plain text supplied by the feed, or the text of a manual observation. */
  summary: string;
  feedTextKind?: 'content' | 'summary';
  feedTextTruncated?: boolean;
  link?: string;
  categories: string[];
  publishedAt: string;
  fetchedAt: string;
  /** Marked urgent/flash by the agency (detected at ingest). */
  flash?: boolean;
  /** «رصد يدوي»: a TV / social / web observation entered by the monitoring desk (sourceId 'manual'). */
  manual?: boolean;
  /** Directory source selected for a manual observation. null is unlinked, absent on legacy rows. */
  observedSourceId?: string | null;
  /** Where a manual observation was seen (channel, platform). */
  medium?: 'TV' | 'SOCIAL' | 'WEB' | 'OTHER';
  createdById?: string;
  createdByName?: string;
  /** «تمت المتابعة», per colleague. */
  handled?: { userId: string; userName: string; at: string }[];
  updatedAt?: string;
  deletedAt?: string | null;
}

// New Type: Story (representing the overarching event or coverage)
export interface Story {
  id: string;
  title: string;
  description: string;
  slug: string;
  categoryId: string;
  categoryName?: string;
  priority: NewsPriority;
  status: 'ACTIVE' | 'RESOLVED' | 'ARCHIVED';
  keywords: string[];
  locationName?: string;
  stationId?: string;
  startedAt: string;
  endedAt?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface NewsWorkflowLog {
  id: string;
  newsId: string;
  /** Creation has no previous status. */
  fromStatus?: NewsStatus;
  toStatus: NewsStatus;
  changedBy: {
    id: string;
    name: string;
    role: UserRole;
  };
  comment?: string;
  timestamp: string;
  /**
   * Creation or review bookkeeping that does not change an existing status.
   */
  action?: 'CREATED' | 'QUALITY_PASSED' | 'REVIEW_CLAIMED' | 'REVIEW_RELEASED' | 'BREAKING_REQUESTED' | 'DESK_ASSIGNED' | 'DESK_RECEIVED';
}

export type BoundStaticOgrafUsage = import('zod').infer<typeof import('../shared/ografEditorialFields').boundStaticOgrafSchema>;

export interface NewsItem extends AiReviewFields {
  approvedOgrafUsage?: BoundStaticOgrafUsage | null;
  ografInstances?: import('../shared/ografInstances').OgrafInstance[];
  editorialFlagId?: string;
  messageOrigin?: import('../shared/messageActions').MessageActionOrigin;
  id: string;
  storyId?: string; // Optional link to a parent Story
  stationId?: string;
  title: string;
  shortTitle: string;
  slug: string;
  content: string;
  summary: string;
  mainImageUrl: string;
  digitalPackage?: import('../shared/digitalPublishing').DigitalPublishingPackage;
  /** First playable clip (kept for screens that show one video); the full list is `videos`. */
  videoUrl?: string;
  /** Video clips in playout order: links, library items, or written locations. */
  videos?: import('../shared/newsVideos').NewsVideo[];
  mediaTimeline?: import('../shared/newsMediaTimeline').NewsMediaCue[];
  sourceId: string;
  sourceName?: string;
  /** Agency wire item this story was written from. */
  wireId?: string;
  /** Planning-diary entry this story covers. */
  diaryId?: string;
  /** Library items attached to the story (images, video, audio, documents). */
  mediaIds?: string[];
  categoryId: string;
  categoryName?: string;
  authorId: string;
  authorName?: string;
  editorId?: string;
  editorName?: string;
  approvedById?: string;
  approvedByName?: string;
  approvedAt?: string;
  publishedById?: string;
  publishedByName?: string;
  priority: NewsPriority;
  status: NewsStatus;
  keywords: string[];
  locationName: string;
  eventDate: string;
  publishDate?: string;
  scheduledDate?: string;
  /** Received under embargo: may not be published or aired before this time. */
  embargoUntil?: string;
  embargoNote?: string;
  isBreaking: boolean;
  breakingUntil?: string;
  internalNotes?: string;
  workflowLogs: NewsWorkflowLog[];
  /** «اجتازت التدقيق»: a quality reviewer passed this text (no publishing authority). See shared/newsWorkflow. */
  qualityCheck?: import('../shared/newsWorkflow').NewsQualityCheck;
  /** «أراجعها الآن»: the reviewer working on the story, so two reviewers do not take the same item. */
  reviewClaim?: import('../shared/newsWorkflow').NewsReviewClaim;
  /** Sent from the field as breaking; going on air stays the editors' decision (news.breaking_push). */
  breakingRequest?: import('../shared/newsWorkflow').NewsBreakingRequest;
  /** In-app alerts committed with the request. Undefined for older, unverified requests. */
  deskAlertCount?: number;
  /** Server-stamped digest of the first short dispatch, retained across desk edits. */
  fieldDispatchFingerprint?: string;
  deskAssignment?: import('../shared/newsWorkflow').NewsReviewClaim;
  deskReceipt?: import('../shared/newsWorkflow').NewsReviewClaim;
  revisionFollowup?: import('../shared/newsApproval').RevisionFollowup;
  urgentApprovalReason?: string;
  viewsCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

// Media Metadata sidecar concept
export interface MediaMetadata {
  id: string;
  assetId: string;
  type: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
  title: string;
  description?: string;
  caption?: string;
  credit?: string;
  copyright?: string;
  author?: string;
  sourceId?: string;
  date?: string;
  location?: string;
  tags: string[];
  durationSeconds?: number;
  resolution?: string;
  aspectRatio?: string;
  codec?: string;
  fps?: number;
}

export interface BreakingNews {
  id: string;
  newsId?: string;
  title: string;
  priority: 'CRITICAL' | 'HIGH' | 'NORMAL';
  isActive: boolean;
  startedAt: string;
  expiresAt: string;
  createdBy: string;
}

export interface ProgramType {
  preparationTemplate?: string;
  id: string;
  nameAr: string;
  name?: string;
  description?: string;
}

export interface Program {
  id: string;
  stationId?: string;
  name: string;
  shortName: string;
  description: string;
  coverImageUrl: string;
  typeId: string;
  typeName?: string;
  /** Editorial classification. Actual transmission dates use episodes and the broadcast schedule. */
  broadcastCadence?: import('../shared/programClassification').ProgramCadence;
  isExclusive?: boolean;
  presenterAssignment?: import('../shared/programAssignments').ProgramAssignment;
  producerAssignment?: import('../shared/programAssignments').ProgramAssignment;
  studioAssignment?: import('../shared/programAssignments').ProgramAssignment;
  presenterId: string;
  presenterName?: string;
  producerId: string;
  producerName?: string;
  teamMembers: string[];
  broadcastDays: string[]; // e.g. ['Sunday', 'Tuesday', 'Thursday']
  broadcastTime: string;   // e.g. '20:00'
  durationMinutes: number; // e.g. 50
  channelName: string;
  studioName: string;
  status: 'ACTIVE' | 'HIATUS' | 'ARCHIVED';
  notes?: string;
  episodesCount?: number;
  /** Fixed structure new episodes can start from. */
  template?: ProgramTemplate;
  createdAt: string;
  deletedAt?: string | null;
}

export type EpisodeStatus =
  | 'PLANNING'
  | 'IN_PREPARATION'
  | 'PREPARING'
  | 'READY'
  | 'RECORDING'
  | 'RECORDED'
  | 'EDITING'
  | 'READY_FOR_BROADCAST'
  | 'ON_AIR'
  | 'BROADCASTED'
  | 'ARCHIVED'
  | 'CANCELLED';

export type RundownSegmentType =
  | 'INTRO'
  | 'REPORT'
  | 'LIVE_INTERVIEW'
  | 'NEWS_ITEM'
  | 'BREAK'
  | 'OUTRO'
  | 'DISCUSSION';

export interface RundownSegment {
  approvedOgraf?: import('../shared/ografStory').ApprovedOgrafReference | null;
  approvedOgrafUsage?: BoundStaticOgrafUsage | null;
  ografInstances?: import('../shared/ografInstances').OgrafInstance[];
  id: string;
  episodeId: string;
  editorialFlagId?: string;
  orderIndex: number;
  orderNumber?: number;
  title: string;
  segmentType: RundownSegmentType;
  startTimeOffset: string; // '00:00:00'
  durationSeconds: number; // e.g. 180 (3 min)
  plannedDurationFormatted?: string;
  endTimeOffset: string;   // '00:03:00'
  presenterName?: string;
  guestId?: string;
  guestName?: string;
  scriptText: string;
  knowledgeRefs?: import('../shared/editorialKnowledge').KnowledgeLink[];
  script?: string;
  videoAssetUrl?: string;
  /** Library items used by the segment (the edited package, stills, audio). */
  mediaIds?: string[];
  newsId?: string;
  newsTitle?: string;
  notes?: string;
  isCompleted?: boolean;
  /** The episode topic (محور) this segment belongs to. */
  topicId?: string;
  /** Everyone speaking in the segment; guestId/guestName mirror the main guest. */
  guests?: SegmentGuest[];
  /** Brief for a filmed report: who films it, where, what is needed. */
  report?: ReportBrief;
}

export interface EpisodeQuestion {
  aiAssisted?: boolean;
  id: string;
  episodeId: string;
  topicName: string;
  questionText: string;
  orderIndex: number;
  /** @deprecated Read compatibility for historical snapshots and older clients. */
  assignedToName?: string;
  notes?: string;
  isAsked: boolean;
  segmentId?: string;
  guestId?: string;
  kind?: QuestionKind;
  /** For follow-up questions: the question they follow. */
  parentId?: string;
}

export interface EpisodeGuest {
  id?: string;
  guestId: string;
  guestName: string;
  fullName?: string;
  guestAvatar?: string;
  avatarUrl?: string;
  organization?: string;
  jobTitle?: string;
  specialty?: string;
  connectionType: 'STUDIO' | 'SATELLITE' | 'ZOOM_SKYPE' | 'PHONE';
  segmentTopic: string;
  arrivalStatus: 'CONFIRMED' | 'PENDING' | 'ARRIVED';
  orderIndex?: number;
  notes?: string;
  bookingStatus?: BookingStatus;
  bookingChangedAt?: string;
  backupGuestId?: string;
  backupGuestName?: string;
  contactLog?: ContactLogEntry[];
  contactOwnerId?: string;
  technicalCheckAt?: string;
  technicalCheckStatus?: 'NOT_REQUIRED' | 'PENDING' | 'PASSED' | 'FAILED';
  technicalCheckNote?: string;
  /** Lower-third lines for the graphics desk. */
  cgName?: string;
  cgTitle?: string;
  /** What the producer wants to get from this guest. */
  briefPoints?: string;
  phone?: string;
}

export interface Episode extends AiReviewFields {
  introAiAssisted?: boolean;
  id: string;
  studioOverride?: { reason: string; userId: string; userName: string; at: string; date: string; startTime: string; studioName: string };
  stationId?: string;
  programId: string;
  editorialFlagId?: string;
  programName?: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  description: string;
  recordingDate?: string;
  broadcastDate: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  plannedDurationMinutes?: number;
  presenterId?: string;
  presenterName?: string;
  producerId?: string;
  producerName?: string;
  directorName?: string;
  studioName: string;
  studioId?: string;
  introScript?: string;
  discussionTopics?: string[];
  directorNotes?: string;
  presenterNotes?: string;
  status: EpisodeStatus;
  guests?: (Guest | EpisodeGuest)[];
  questions?: EpisodeQuestion[];
  rundown?: RundownSegment[];
  rundownSegments?: RundownSegment[];
  linkedNewsIds?: string[];
  attachments?: MediaFile[];
  brief?: EpisodeBrief;
  topics?: EpisodeTopic[];
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
}

export interface Guest {
  id: string;
  languages?: string;
  timeZone?: string;
  availableFrom?: string;
  availableUntil?: string;
  fullName: string;
  avatarUrl: string;
  organization: string;
  jobTitle: string;
  specialty: string;
  phone: string;
  email: string;
  notes?: string;
  totalAppearances: number;
  lastAppearanceDate?: string;
  appearanceHistory?: {
    episodeId: string;
    episodeTitle: string;
    programName: string;
    date: string;
  }[];
  createdAt: string;
  deletedAt?: string | null;
  // Compatibility fields when rendered in episode context
  guestId?: string;
  guestName?: string;
  guestAvatar?: string;
  connectionType?: 'STUDIO' | 'SATELLITE' | 'ZOOM_SKYPE' | 'PHONE';
  segmentTopic?: string;
  arrivalStatus?: 'CONFIRMED' | 'PENDING' | 'ARRIVED';
}

export type { TaskDeliverable, WorkContextSnapshot } from '../shared/workContext';

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'BLOCKED' | 'DONE' | 'COMPLETED' | 'CANCELLED';
export type TaskPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'URGENT' | 'NORMAL';

export interface EditorialTask {
  estimateMinutes?: number;
  blockerOwnerId?: string;
  blockerReviewAt?: string;
  cgOrigin?: 'cgBulletin' | 'cgDaily';
  cgTitleEdited?: true;
  cgEvidence?: { date: string; area?: 'urgent' | 'ticker' | 'bulletin'; urgentIds: string[]; tickerPublished: boolean; manual: boolean };
  recurrence?: import('../shared/taskScheduling').TaskRecurrence;
  dependsOnTaskIds?: string[];
  recurrenceSourceId?: string;
  id: string;
  title: string;
  description?: string;
  assigneeId?: string;
  assigneeName?: string;
  /** @deprecated Read compatibility for historical snapshots and older clients. */
  assignedToId?: string;
  assignedToName?: string;
  assigneeAvatar?: string;
  creatorId?: string;
  creatorName?: string;
  createdById?: string;
  createdByName?: string;
  priority: TaskPriority | NewsPriority;
  status: TaskStatus;
  startDate?: string;
  dueDate?: string;
  reminderOptions?: import('../shared/workReminders').WorkReminderOptions;
  relatedEntityType?: 'NEWS' | 'EPISODE' | 'PROGRAM' | 'GENERAL' | 'BULLETIN' | 'BULLETIN_STORY' | 'MESSAGE' | 'CARD' | 'REQUEST' | 'DIARY' | 'BOOKING';
  relatedEntityId?: string;
  relatedEntityTitle?: string;
  relatedSegmentId?: string;
  productionDuty?: import('../shared/productionDuties').ProductionDuty;
  contextSnapshot?: import('../shared/workContext').WorkContextSnapshot;
  deliverables?: import('../shared/workContext').TaskDeliverable[];
  notes?: string;
  createdAt?: string;
  /** Stamped by the server when the task is finished. */
  completedAt?: string;
  blockedReason?: string;
  categoryId?: string;
  departmentId?: string;
  stationId?: string;
  checklist?: import('../shared/taskCustomization').TaskChecklistItem[];
  deliveryNote?: string;
  customFieldValues?: Record<string, import('../shared/taskCustomization').TaskCustomFieldValue>;
  execution?: import('../shared/taskWorkflow').TaskExecution;
  statusHistory?: import('../shared/taskWorkflow').TaskStatusRecord[];
  editHistory?: import('../shared/taskEdits').TaskEditRecord[];
  /** Optional write-only reason for the current audited change; never retained on the task. */
  historyReason?: string;
}

export type MediaType = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'PDF';

export interface MediaFile {
  id: string;
  folderId?: string | null;
  fileName: string;
  originalName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  fileSize?: number;
  url?: string;
  fileUrl?: string;
  title?: string;
  durationSeconds?: number;
  mediaType: MediaType;
  ownerId?: string;
  ownerName?: string;
  uploadedById?: string;
  uploadedByName?: string;
  tags: string[];
  description?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  /** Video workflow: RAW -> EDITING -> READY -> APPROVED (see shared/production). */
  videoStatus?: 'RAW' | 'EDITING' | 'READY' | 'APPROVED';
  /** Montage editor handling the video. */
  editorId?: string;
  editorName?: string;
  createdAt?: string;
  rights?: import('../shared/mediaEditorial').MediaRights | null;
  broadcastUse?: import('../shared/mediaEditorial').MediaBroadcastUse;
  editRanges?: import('../shared/mediaEditorial').MediaEditRange[];
  transcript?: import('../shared/mediaEditorial').MediaTranscript;
  autoTranscriptionJob?: import('../shared/mediaEditorial').AutoTranscriptionJob;
  privateMessageMedia?: import('../shared/messageActions').PrivateMessageMedia;
  deletedAt?: string | null;
}

export type { MediaFolder } from '../shared/mediaFolders';

export type MediaAsset = MediaFile & {
  title?: string;
  fileUrl?: string;
  fileSize?: number;
  durationSeconds?: number;
  uploadedById?: string;
  uploadedByName?: string;
};

export interface AppNotification {
  /** Server-issued workflow reference. Resolution is distinct from a recipient's acknowledgement. */
  actionKind?: 'story-review' | 'story-rework' | 'card-review' | 'card-rework' | 'task-completed';
  actionStepId?: string;
  resolvedAt?: string;
  resolution?: string;
  acknowledgedAt?: string;
  id: string;
  userId: string;
  title: string;
  message: string;
  type: 'TASK_ASSIGNED' | 'BULLETIN_SOURCE_CORRECTION' | 'TASK' | 'NEWS_REVIEW' | 'NEWS_APPROVED' | 'NEWS_REJECTED' | 'EPISODE_SCHEDULE' | 'BREAKING_NEWS' | 'SYSTEM';
  /** Delivery category (see shared/notifications) — decides e-mail/push per colleague. */
  category?: string;
  urgent?: boolean;
  linkUrl?: string;
  isRead: boolean;
  createdAt: string;
}

export interface ActivityLog {
  id: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  userAvatar?: string;
  action: string;
  entityType: string;
  entityId: string;
  entityTitle: string;
  summaryAr: string;
  timestamp: string;
}

export interface AuditLog {
  id: string;
  userId: string;
  userName: string;
  userRole?: UserRole;
  action?: string;
  actionType?: 'LOGIN' | 'LOGOUT' | 'PASSWORD_CHANGE' | 'ROLE_CHANGE' | 'PUBLISH' | 'UNPUBLISH' | 'DELETE' | 'SETTINGS_UPDATE' | string;
  targetEntity?: string;
  entityType?: string;
  targetId?: string;
  severity?: 'INFO' | 'WARNING' | 'SECURITY' | string;
  details: string;
  ipAddress?: string;
  stationId?: string;
  /** Snapshot for historical activity scopes. stationId on CG records is the output destination. */
  actorStationId?: string;
  actorDepartmentId?: string;
  cgHistory?: import('../shared/cgHistory').CgHistoryStamp;
  timestamp?: string;
  createdAt?: string;
}

export interface StationEditorialDefaults extends Partial<Record<import('../shared/editorialReadiness').ReadinessKey, import('../shared/editorialReadiness').ReadinessProfile>> {
  editorialLockMode?: 'strict' | 'warn';
  newsApprovalPolicy?: 'direct' | 'quality' | 'independent';
  urgentApprovalException?: boolean;
  defaultSegmentDurationSeconds?: number;
  defaultNewsPriority?: NewsPriority;
  breakingDurationHours?: number;
  /** Zero permits field reporters to enter an unrestricted line. */
  fieldBreakingLineLimit?: number;
  wireSourceMinimum?: number;
  wireWindowMinutes?: number;
  deskDutyPolicy?: 'auto' | 'required' | 'all';
  deskBackupMinutes?: number;
  deskChiefMinutes?: number;
  bulletinReminderMinutes?: number;
  deskBackupId?: string;
  deskChiefId?: string;
  editorAssistantEnabled?: boolean;
}

export interface SystemSettings extends StationEditorialDefaults {
  /** Only explicitly overridden values. Missing values follow the organization. */
  editorialByStation?: Record<string, StationEditorialDefaults>;
  editorialAssistance?: import('../shared/editorialAssistance').EditorialAssistance;
  bulletinKinds?: import('../shared/bulletins').BulletinTypeSettings['bulletinKinds'];
  bulletinStoryKinds?: import('../shared/bulletins').BulletinTypeSettings['bulletinStoryKinds'];
  bulletinStoryFields?: import('../shared/bulletins').BulletinTypeSettings['bulletinStoryFields'];
  bulletinStoryFlags?: import('../shared/bulletins').BulletinTypeSettings['bulletinStoryFlags'];
  bulletinStoryLabels?: import('../shared/bulletins').BulletinTypeSettings['bulletinStoryLabels'];
  bulletinStoryCodes?: import('../shared/bulletins').BulletinTypeSettings['bulletinStoryCodes'];
  bulletinGraphicLabels?: import('../shared/bulletins').BulletinTypeSettings['bulletinGraphicLabels'];
  bulletinGraphicFields?: import('../shared/bulletins').BulletinTypeSettings['bulletinGraphicFields'];
  bulletinGraphicFieldTypes?: import('../shared/bulletins').BulletinTypeSettings['bulletinGraphicFieldTypes'];
  bulletinGraphicOrder?: string[];
  bulletinGraphicDeleted?: string[];
  bulletinGraphicArchivedBases?: import('../shared/bulletins').GraphicKind[];
  bulletinGraphicKinds?: import('../shared/bulletins').BulletinTypeSettings['bulletinGraphicKinds'];
  colorPalette?: import('../shared/appearancePalette').ColorPalette;
  uiStyle?: import('../shared/uiStyle').LegacyUiStyle;
  uiStyleExtension?: import('../shared/uiStyle').OrganizationUiStyleStorage['uiStyleExtension'];
  moduleAccess?: import('../shared/moduleAccess').ModuleAccessSettings;
  editorialPublishing?: import('../shared/editorialStylebook').EditorialPublishingSettings;
  taskWorkflow?: import('../shared/taskWorkflow').TaskWorkflowRules;
  taskCategories?: import('../shared/taskCustomization').TaskCategoryDef[];
  taskTemplates?: import('../shared/taskCustomization').TaskTemplateDef[];
  taskCustomFields?: import('../shared/taskCustomization').TaskCustomFieldDef[];
  cardKinds?: import('../shared/taskCustomization').CustomCardKindDef[];
  /** The administrator's quick setup: steps confirmed and when it was finished (see shared/setup). */
  setup?: import('../shared/setup').SetupState;
  /** Dropbox and the station's shared folder (see shared/storage). */
  storage?: import('../shared/storage').StorageSettings;
  trashRetentionDays?: import('../shared/trash').TrashRetentionDays;
  messageChangeMinutes?: number;
  contributorDropLinkDailyLimit?: number;
  contributorDropLinkExpiryHours?: number;
  onAirDisplayMode?: 'OPERATIONAL' | 'TEXT';
  studioDisplayMode?: 'OPERATIONAL' | 'TEXT';
  allowOfflineScriptEdits?: boolean;
  organizationName: string;
  organizationNameEn: string;
  logoUrl: string;
  defaultTimezone: string;
  defaultLanguage: string;
  primaryChannelName: string;
  autoSaveIntervalSeconds: number;
  allowGuestProposals: boolean;
  enableAuditLog: boolean;
  newsTemplates?: { id: string; name: string; body: string }[];
  /** Stations sharing this newsroom: main station, branches and their links (see shared/stations). */
  stations?: import('../shared/stations').Station[];
  /** Removed stations, kept by name for the history of finished work (written by the server). */
  stationsArchive?: import('../shared/stations').ArchivedStation[];
  /** Groups of stations (regions) a general manager can follow (see shared/stations). */
  stationGroups?: import('../shared/stations').StationGroup[];
  /** Administrative departments: names, sub-units, heads and stations (see shared/departments). */
  departments?: import('../shared/departments').Department[];
  /** Kinds of production-card steps and their weights (see shared/productionCards). */
  cardStepTypes?: import('../shared/productionCards').StepType[];
  /** Station-wide date/time conventions (see shared/dateFormat). */
  dateTime?: Partial<import('../shared/dateFormat').DateTimeSettings>;
}

export interface DbTableInfo {
  name: string;
  rowCount: number;
  columns: string[];
}

export interface DbStats {
  engine: string;
  filePath: string;
  fileSizeBytes: number;
  fileSizeFormatted: string;
  totalTables: number;
  totalRows: number;
  tables: DbTableInfo[];
  lastSyncAt: string;
  isHealthy: boolean;
}

export interface SqlQueryResult {
  columns: string[];
  values: (string | number | boolean | null)[][];
  rowCount: number;
  executionTimeMs: number;
  error?: string;
}

export interface DbBackupFileInfo {
  fileName: string;
  sizeBytes: number;
  sizeFormatted: string;
  createdAt: string;
}

