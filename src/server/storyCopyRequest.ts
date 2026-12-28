import { isApprover } from '../shared/bulletins';
import type { CollectionName } from '../shared/collections';
import { departmentMemberStation, departmentsOf } from '../shared/departments';
import { activeStoryRequest, requestTypeOf, type DeptRequest } from '../shared/production';
import { requestDepartments, requestRecipientMatches } from '../shared/requestDestinations';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { stationsOf } from '../shared/stations';
import { stationInAccountScope } from './accountStationScope';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { SyncReject } from './syncStampers';

// Allow only the request envelope. Editorial fields, script, private notes and other
// origins have no place in the recipient's copy, even if submitted by a custom client.
const copyFields = new Set([
  'id', 'type', 'departmentId', 'stationId', 'title', 'details', 'storyCopy', 'priority', 'status',
  'requesterId', 'requesterName', 'requesterDepartmentId', 'assigneeId', 'assigneeName', 'addressedToId',
  'addressedToName', 'dueAt', 'proposedDueAt', 'proposedById', 'createdAt', 'updatedAt', 'history', 'deletedAt',
  'resultMediaId', 'resolution', 'reviewAccepted', 'reviewedAt', 'reviewedById', 'reviewNote',
]);

/** Called inside the regular sync write transaction, after the shared request validation. */
export function checkStoryCopyRequest(db: NewsroomDatabase, auth: AuthContext, before: DeptRequest | null, after: DeptRequest) {
  const copy = after.storyCopy;
  if (!copy || Object.keys(after).some(key => !copyFields.has(key))) throw new SyncReject('INVALID', 'بيانات طلب القصة غير صالحة');
  const sending = !before || before.details !== after.details;
  const taking = before?.status === 'OPEN' && after.status === 'ACCEPTED';
  const reopening = before?.status === 'DONE' && after.status === 'ACCEPTED';
  const station = after.stationId;
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const desk = departments.find(d => d.id === after.departmentId);
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const unavailable = 'القصة أو محطة تنفيذ الطلب غير متاحة ضمن صلاحياتك';

  if (!station || !desk || !stationInAccountScope(auth.user, station, settings)) throw new SyncReject('FORBIDDEN', unavailable);
  if (taking && departmentMemberStation(auth.user.stationId, desk, departments) !== station) {
    throw new SyncReject('FORBIDDEN', 'استلام طلب القصة لموظف في محطة التنفيذ');
  }
  // A saved edit is not a delivery. Operators may act on the last sent revision
  // without access to the bulletin, even while the newsroom prepares a new draft.
  if (sending) {
    const bulletin = lookup('bulletins', copy.bulletinId);
    const story = lookup('bulletinStories', copy.storyId);
    const actor = { id: auth.user.id, canApprove: auth.can('bulletins.approve'), canEdit: auth.can('bulletins.edit'), role: auth.user.role };
    if (!auth.can('requests.create') || !canOpenScreen('requests', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN') ||
        auth.user.stationId !== station || !moduleAllowed(auth, 'bulletins', station) ||
        !bulletin || bulletin.deletedAt || bulletin.id !== copy.bulletinId || (bulletin.stationId ?? bulletin.ownerStationId) !== station ||
        (bulletin.ownerStationId && bulletin.ownerStationId !== station) ||
        !story || story.deletedAt || story.id !== copy.storyId || story.bulletinId !== bulletin.id ||
        (story.stationId && story.stationId !== station) || (story.ownerStationId && story.ownerStationId !== station) ||
        !canRead(auth, 'bulletins', bulletin, lookup) || !canRead(auth, 'bulletinStories', story, lookup) ||
        !(actor.canEdit || isApprover(bulletin, actor))) throw new SyncReject('FORBIDDEN', unavailable);
    if (story.montageGraphicText !== after.details) throw new SyncReject('INVALID', 'تغيّر نص القصة. احفظ النسخة المطلوبة ثم أعد إرسالها');
    if (!requestDepartments(requestTypeOf(after.type)!, station, departments, stationsOf(settings)).some(d => d.id === desk.id)) {
      throw new SyncReject('INVALID', 'قسم التنفيذ لم يعد متاحًا لهذا الاختصاص في المحطة');
    }
    const recipientId = after.assigneeId || after.addressedToId;
    if (recipientId) {
      const user = lookup('users', recipientId);
      if (!user || !requestRecipientMatches(user, desk.id, station, departments, settings) ||
          departmentMemberStation(user.stationId, desk, departments) !== station ||
          !canRead(buildAuthContext(db, user, 'request-recipient'), 'requests', after, lookup)) {
        throw new SyncReject('INVALID', 'المستلم غير متاح في قسم التنفيذ ومحطة القصة');
      }
    }
  }
  // The same transaction that reads the active requests also writes the new row.
  if ((!before || reopening) && db.listCollection('requests').some(({ d }) =>
    d.id !== after.id && activeStoryRequest(d, copy.storyId, after.type))) {
    throw new SyncReject('INVALID', 'للقصة طلب قائم لهذا الاختصاص. افتح الطلب لإرسال التحديث.');
  }
}
