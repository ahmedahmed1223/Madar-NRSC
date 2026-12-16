import { inspectDropboxWrite, matchingDropboxServiceAccount, nativeDropboxTeamMembers, nativeStoragePrefix, publicStorageAccounts, removeStorageAccount, saveStorageAccount, verifyDropboxDestination } from './mediaStorageAccounts';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import type { AuditLog, User } from '../types';
import { buildAuthContext, currentBusinessActor, loadRoles, requirePermission } from './auth';
import { ALL_STORAGE_STATIONS, storageDestinationServesStation, storageOf, usesDatedDestinationFolder } from '../shared/storage';
import { requireModule } from './moduleAccess';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { departmentsOf, departmentStationIds, findDepartmentId, type Department } from '../shared/departments';
import type { NewsroomDatabase } from './db';
import type { ResumableDestination } from './resumableUploads';
import { MEDIA_FILE_URL_PREFIX, receiveUpload, UploadError } from './uploads';
import type { AppConfig } from './config';
import { dropboxCredentials, cloudUploadDayFolder, mediaUploadPersistence, mimeForName } from './storage';
import { createMissingNativeDropboxRoot, inspectNativeFolder } from './nativeMediaDestination';
import { commitManagedMedia, managedPaths, mediaDestinationPlace, relocateManagedPaths } from './managedMediaDestination';
import {
  accessibleDestinations, allMediaDestinations, configuredMediaDestinations, destinationAllowsNewWork, databaseMediaDestinations, linkedMediaAccounts, storeMediaDestinations, changeDestination, isDestinationOperation, repairDriveDestinationRoot, destinationAuditEntity, destinationKinds, destinationBinding, destinationFile, destinationPath, downloadDestination, listDestination, streamDestination,
  prepareDestinationUploadFolder, requireDestination, resolveDestinationUploadStation, replaceUploadDefault, updateDestinationWatch, uploadToDestination, watchedFolders, type DestinationKind, type DestinationRecipient, type MediaDestination,
} from './mediaDestinations';

type Audit = (actor: Pick<User, 'id' | 'fullName' | 'role'>, action: string, entity: string,
  id: string, severity: string, details: string, ip?: string) => void;
const activityName = (folder: string, file: unknown) => [folder, String(file)].filter(Boolean).join('/');

const root = '/api/v1/storage/destinations';
const reviewSecret = randomBytes(32);
const editVersion = (item: MediaDestination) => createHash('sha256').update(JSON.stringify(item)).digest('hex');
// Keep stored paths relative while accepting Dropbox's displayed syntax.
const dropboxDestinationPath = (input: unknown) => destinationPath(typeof input === 'string' ? input.trim().replace(/^\//, '') : input);
const editableDestinationFields = new Set(['version', 'label', 'writable', 'excludedStationIds', 'excludedRoleIds', 'uploadBase']);
const departmentAtStation = (departments: readonly Department[], id: string | undefined, station: string | undefined) => {
  const department = departments.find(item => item.id === id && !item.archived);
  if (!department || !station) return false;
  return departmentStationIds(department, departments)?.includes(station) ?? true;
};

export function destinationDownloadUrl(id: string, folder: string, name: string) {
  return root + '/' + encodeURIComponent(id) + '/download?' + new URLSearchParams({ folder, name });
}

function automaticUploadFolder(db: NewsroomDatabase, req: Request, d: MediaDestination, parent: string, explicitDate = false) {
  const stationId = resolveDestinationUploadStation(db, req.auth!, d);
  if (!stationId) throw new UploadError(403, 'لا توجد محطة متاحة للرفع إلى هذه الوجهة.');
  const base = [d.root, parent].filter(Boolean).join('/');
  const day = cloudUploadDayFolder(db, base, stationId);
  // A selected folder can already be a day created by an earlier upload.
  // Never silently reroute an explicit selection to a sibling or nest days.
  const selectedDay = explicitDate && base.match(/(?:^|\/)(\d{4}\/(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01]))$/)?.[1];
  if (selectedDay && !day.endsWith(selectedDay)) {
    throw new UploadError(409, 'المجلد المختار ليوم آخر. اختر المجلد الأب أو ألغِ التنظيم بالتاريخ.', 'UPLOAD_FOLDER_INVALID');
  }
  return { day: selectedDay ? '' : day, stationId };
}

export function destinationUploadHooks(db: NewsroomDatabase, audit: Audit) {
  const authorizedDestination = (choice: ResumableDestination, req: Request) => {
    const actor = req.auth;
    const auth = actor && currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId });
    if (!auth) throw new UploadError(401, 'جلسة الرفع غير متاحة');
    const destination = requireDestination(db, auth, choice.id, true);
    if (destinationBinding(destination) !== choice.binding) {
      throw new UploadError(409, 'تغيّرت وجهة الرفع. ابدأ رفع الملف إلى الوجهة الجديدة.');
    }
    if (choice.stationId !== undefined && resolveDestinationUploadStation(db, auth, destination) !== choice.stationId) {
      throw new UploadError(409, 'تغيّرت محطة الرفع. ابدأ رفع الملف إلى وجهة المحطة الحالية.');
    }
    return { destination, auth };
  };
  return {
    choose(req: Request): ResumableDestination | undefined {
      const choice = req.body?.destination;
      if (choice === undefined) return undefined;
      const d = requireDestination(db, req.auth!, choice?.id, true);
      const binding = destinationBinding(d);
      if (choice.binding !== undefined && choice.binding !== binding) throw new UploadError(409, 'تغيّرت وجهة التخزين بعد اختيارها. راجع إعدادها قبل الرفع.');
      const requestedFolder = destinationPath(choice?.folder);
      const libraryUpload = req.body.clientUploadId || req.body.registerInLibrary === true || req.body.registerInLibrary === 'catalog';
      const datedSubfolder = !req.body.clientUploadId && usesDatedDestinationFolder(d.provider, '') && choice.organizeByDate === true;
      if (!libraryUpload || (!datedSubfolder && !usesDatedDestinationFolder(d.provider, requestedFolder))) return { id: d.id, folder: requestedFolder, binding };
      // Preserve the selected base in the upload stage. A later settings change must
      // affect only new transfers and must not change the binding of existing files.
      const uploadBase = requestedFolder || d.uploadBase || '';
      const { day, stationId } = automaticUploadFolder(db, req, d, uploadBase, datedSubfolder);
      if (!day) return { id: d.id, binding, folder: uploadBase, stationId };
      const folder = destinationPath([uploadBase, day].filter(Boolean).join('/'));
      return { id: d.id, binding, requestedFolder, folder, stationId, ...(uploadBase && { uploadBase }) };
    },
    authorize: authorizedDestination,
    async complete(choice: ResumableDestination, req: Request, record: import('./db').UploadRecord, localFile: string, registerInLibrary: boolean) {
      let { destination: d, auth } = authorizedDestination(choice, req);
      if (choice.requestedFolder !== undefined && choice.folder && usesDatedDestinationFolder(d.provider, '')) {
        const parent = choice.uploadBase ?? choice.requestedFolder;
        if (parent && !choice.folder.startsWith(parent + '/')) throw new UploadError(409, 'تغيّر مسار الرفع. اختر المجلد من جديد.');
        const scope = parent ? { ...d, root: [d.root, parent].filter(Boolean).join('/') } : d;
        try {
          await prepareDestinationUploadFolder(scope, parent ? choice.folder.slice(parent.length + 1) : choice.folder, db);
        } catch (error) {
          if (d.provider !== 'dropbox' || !(error instanceof UploadError) || ![400, 404, 409].includes(error.status)) throw error;
          throw new UploadError(error.status, 'تعذّر تجهيز مجلدات التاريخ. ' + error.message +
            ' اختر مجلدًا موجودًا يسمح بالكتابة، ثم حدّد إن أردت تنظيمه بالتاريخ.', 'STORAGE_FOLDER_PREPARE_FAILED');
        }
        ({ destination: d, auth } = authorizedDestination(choice, req));
      }
      const name = await (registerInLibrary ? commitManagedMedia(db, d, choice.folder, localFile, record)
        : uploadToDestination(d, choice.folder, localFile, record.originalName, db));
      audit(auth.user, 'STORAGE_FILE_UPLOAD', destinationAuditEntity, d.id, 'INFO', activityName(choice.folder, name), req.ip);
      const stationId = choice.stationId ?? (d.stationId === ALL_STORAGE_STATIONS ? auth.user.stationId : d.stationId);
      return { stationId, url: destinationDownloadUrl(d.id, choice.folder, name), name, location: mediaDestinationPlace(db, d, choice.folder, name) };
    },
  };
}

export function mediaDestinationRouter(db: NewsroomDatabase, config: AppConfig, audit: Audit) {
  const router = Router();
  router.use(requirePermission('media.view'), requireModule('media'), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', (req, res) => {
    const auth = req.auth!;
    const { stationId } = auth.user;
    const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
    const departmentId = findDepartmentId(auth.user, departments);
    const activeDepartment = departmentAtStation(departments, departmentId, stationId);
    res.json({ data: accessibleDestinations(db, auth).map(d => {
      const writable = d.writable === true && auth.can('media.upload') && destinationAllowsNewWork(db, auth, d);
      const recommended = writable && d.stationId === stationId && (
        d.uploadDefault === 'station' || (d.uploadDefault === 'department' && activeDepartment && d.uploadDepartmentId === departmentId)
      ) ? d.uploadDefault : undefined;
      return {
        id: d.id, label: d.label, provider: d.provider, stationId: d.stationId,
        account: mediaDestinationPlace(db, d).account, root: d.root, binding: destinationBinding(d), writable, recommended,
        ...(d.uploadBase && { uploadBase: d.uploadBase }),
        ...(d.remote.startsWith(nativeStoragePrefix) && { canTrashFolders: true }),
        ...(writable && d.provider === 'dropbox' && d.remote.startsWith(nativeStoragePrefix) &&
          auth.can('system.settings') && auth.can('system.storage_destinations_manage') && mayManageScope(req, d.stationId) &&
          { canCheckWrite: true }),
        ...(d.provider === 'gdrive' && d.root && writable && mayManageScope(req, d.stationId) &&
          auth.can('system.settings') && auth.can('system.storage_destinations_manage') && { canRepairRoot: true }),
        ...(auth.can('system.settings') && {
          excludedStationIds: d.excludedStationIds, excludedRoleIds: d.excludedRoleIds,
        }),
      };
    }) });
  });
  const manage = Router();
  manage.use(requirePermission('system.settings'), requirePermission('system.storage_destinations_manage'));
  const allowedStations = (req: Request) => {
    const settings = db.getRow('settings', 'singleton')?.d;
    const stations = stationsOf(settings);
    const scope = stationScope(stations, req.auth!.user, stationGroupsOf(settings));
    return stations.filter(station => scope.has(station.id) && req.auth!.moduleAllowed('media', station.id));
  };
  const mayManageAllStations = (req: Request) => {
    if (req.auth!.user.role === 'SUPER_ADMIN') return true;
    const stations = stationsOf(db.getRow('settings', 'singleton')?.d);
    return stations.length > 0 && allowedStations(req).length === stations.length;
  };
  const mayManageScope = (req: Request, stationId: string) => stationId === ALL_STORAGE_STATIONS
    ? mayManageAllStations(req) : allowedStations(req).some(station => station.id === stationId);
  const checkedUploadDefault = (req: Request, stationId: string, writable: boolean): Pick<MediaDestination, 'uploadDefault' | 'uploadDepartmentId'> => {
    const { uploadDefault, uploadDepartmentId } = req.body ?? {};
    if (uploadDefault == null && uploadDepartmentId == null) return {};
    if (uploadDefault !== 'station' && uploadDefault !== 'department') {
      throw new UploadError(400, 'اختر نوع وجهة الرفع الافتراضية');
    }
    if (!writable || stationId === ALL_STORAGE_STATIONS) {
      throw new UploadError(400, 'تعيين وجهة افتراضية يتطلب اختيار محطة محددة والسماح بالرفع');
    }
    if (uploadDefault === 'department') {
      if (typeof uploadDepartmentId !== 'string' || !departmentAtStation(departmentsOf(db.getRow('settings', 'singleton')?.d), uploadDepartmentId, stationId)) {
        throw new UploadError(400, 'اختر قسمًا نشطًا يتبع المحطة المحددة');
      }
      return { uploadDefault, uploadDepartmentId };
    }
    if (uploadDepartmentId != null) throw new UploadError(400, 'أزل القسم قبل اعتماد الوجهة للمحطة');
    return { uploadDefault };
  };
  const checkedExclusions = (value: unknown, ids: Set<string>) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 200 || value.some(id => typeof id !== 'string' || !ids.has(id))) {
      throw new UploadError(400, 'اختر محطات وأدوارًا معرّفة في النظام للاستثناء');
    }
    return [...new Set(value as string[])];
  };
  const getCandidate = async (req: Request): Promise<MediaDestination> => {
    const { label, remote, stationId, writable } = req.body ?? {};
    if (typeof label !== 'string' || !label.trim() || label.length > 100 || typeof writable !== 'boolean' || typeof stationId !== 'string') {
      throw new UploadError(400, 'أدخل اسم الوجهة وحدد نطاق المحطات');
    }
    if (!mayManageScope(req, stationId)) throw new UploadError(403, 'نطاق المحطات غير متاح لحسابك');
    const stations = stationsOf(db.getRow('settings', 'singleton')?.d);
    const excludedStationIds = checkedExclusions(req.body?.excludedStationIds, new Set(stations.map(station => station.id)));
    const excludedRoleIds = checkedExclusions(req.body?.excludedRoleIds, new Set(loadRoles(db).map(role => role.id)));
    if (stationId !== ALL_STORAGE_STATIONS && excludedStationIds.length) {
      throw new UploadError(400, 'استثناء محطات متاح عند اختيار كل المحطات');
    }
    if (stationId === ALL_STORAGE_STATIONS && stations.length === excludedStationIds.length) {
      throw new UploadError(400, 'أبقِ محطة واحدة على الأقل ضمن النطاق');
    }
    const uploadRouting = checkedUploadDefault(req, stationId, writable);
    const account = typeof remote === 'string' && remote.startsWith(nativeStoragePrefix)
      ? publicStorageAccounts(db).find(item => item.remote === remote)
      : (await linkedMediaAccounts()).find(item => item.remote === remote);
    if (!account) throw new UploadError(400, 'اختر حساب تخزين معرّفًا على الخادم');
    const root = account.provider === 'dropbox' ? dropboxDestinationPath(req.body?.root ?? '') : destinationPath(req.body?.root ?? '');
    if (account.provider === 'smb' && !root) throw new UploadError(400, 'اكتب اسم مشاركة SMB في مسار المجلد');
    return { remote: account.remote, provider: account.provider, id: 'dest-' + randomUUID(), label: label.trim(), stationId, root, writable, ...uploadRouting,
      ...(excludedStationIds.length && { excludedStationIds }), ...(excludedRoleIds.length && { excludedRoleIds }) };
  };

  manage.get('/', async (req, res) => {
    const stations = allowedStations(req);
    const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
    const uploadDepartments = departments.flatMap(department => {
      const stationIds = stations.filter(station => departmentAtStation(departments, department.id, station.id)).map(station => station.id);
      return stationIds.length ? [{ id: department.id, name: department.name, stationIds }] : [];
    });
    const configured = configuredMediaDestinations();
    const configuredIds = new Set(configured.map(item => item.id));
    const scoped = (rows: MediaDestination[], managed: boolean) => rows
      .filter(item => item.stationId === ALL_STORAGE_STATIONS ? mayManageAllStations(req) : stations.some(station => station.id === item.stationId))
      .map(row => {
        const { editRevision: _editRevision, ...item } = row;
        return { ...item, managed, ...(managed && { editVersion: editVersion(row) }),
          ...(managed && item.provider === 'dropbox' && item.remote.startsWith(nativeStoragePrefix) && { canSetUploadBase: true }) };
      });
    let accountsError: string | undefined;
    const accounts = await linkedMediaAccounts().catch(() => {
      accountsError = 'تعذّر قراءة الحسابات من الخادم. تحقق من توفر rclone وملف الإعدادات.';
      return [];
    });
    res.json({ data: {
      accounts: [...publicStorageAccounts(db), ...accounts.filter(account => !account.remote.startsWith(nativeStoragePrefix))], accountsError, stations: stations.map(({ id, name }) => ({ id, name })),
      allStations: mayManageAllStations(req),
      exclusionStations: stationsOf(db.getRow('settings', 'singleton')?.d).map(({ id, name }) => ({ id, name })),
      roles: loadRoles(db).map(({ id, nameAr }) => ({ id, name: nameAr })),
      uploadDepartments,
      destinations: [...scoped(configured, false), ...scoped(databaseMediaDestinations(db).filter(row => !configuredIds.has(row.id)), true)],
    } });
  });
  manage.use('/accounts', (req, _res, next) => {
    if (!mayManageAllStations(req)) throw new UploadError(403, 'تتطلب إدارة حسابات التخزين المشتركة صلاحية كل المحطات');
    next();
  });
  const saveAccount = async (req: Request) => {
    if (!db.hasStoredSecretsEncryption()) throw new UploadError(409, 'اضبط مفتاح تشفير أسرار الخادم قبل حفظ حسابات التخزين');
    const account = await saveStorageAccount(db, req.body ?? {}, typeof req.params.remote === 'string' ? req.params.remote : undefined);
    audit(req.auth!.user, 'STORAGE_ACCOUNT_SAVED', destinationAuditEntity, account.remote, 'SECURITY', account.provider, req.ip);
    return account;
  };
  manage.post('/accounts', async (req, res) => {
    res.status(201).json({ data: await saveAccount(req) });
  });
  manage.post('/accounts/dropbox/members', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ data: await nativeDropboxTeamMembers(db, req.body ?? {}) });
  });
  manage.put('/accounts/:remote', async (req, res) => {
    res.json({ data: await saveAccount(req) });
  });
  manage.delete('/accounts/:remote', (req, res) => {
    const remote = String(req.params.remote);
    removeStorageAccount(db, remote, () => [...configuredMediaDestinations(), ...databaseMediaDestinations(db)].some(item => item.remote === remote));
    audit(req.auth!.user, 'STORAGE_ACCOUNT_REMOVED', destinationAuditEntity, remote, 'SECURITY', 'فصل حساب التخزين', req.ip);
    res.json({ data: true });
  });
  manage.post('/dropbox-service-root', async (req, res) => {
    const remote = req.body?.remote;
    if (typeof remote !== 'string' || !remote.startsWith(nativeStoragePrefix)) throw new UploadError(400, 'اختر حساب Dropbox مضافًا في مدار.');
    const connection = dropboxCredentials(db);
    if (!connection) throw new UploadError(409, 'اربط Dropbox أولًا في تبويب «اتصال الخدمات».');
    await matchingDropboxServiceAccount(db, remote, connection.creds);
    const configuredRoot = dropboxDestinationPath(storageOf(db.getRow('settings', 'singleton')?.d).dropbox.rootPath);
    res.set('Cache-Control', 'no-store');
    res.json({ data: { root: '/' + configuredRoot } });
  });
  manage.post('/test', async (req, res) => {
    const candidate = await getCandidate(req);
    const check = req.body?.check ?? 'read';
    if (check !== 'read' && check !== 'write') throw new UploadError(400, 'نوع فحص الوجهة غير صالح');
    const nativeDropbox = candidate.provider === 'dropbox' && candidate.remote.startsWith(nativeStoragePrefix);
    if (check === 'write' && !nativeDropbox) throw new UploadError(400, 'فحص الكتابة متاح لحسابات Dropbox المضافة من مدار');
    const entries = await listDestination(candidate, '', db);
    const access = nativeDropbox ? await verifyDropboxDestination(db, candidate.remote, candidate.root, check, entries) : {};
    res.json({ data: { entries: entries.length, ...access } });
  });
  manage.post('/', async (req, res) => {
    const candidate = await getCandidate(req);
    const binding = destinationBinding(candidate);
    if (allMediaDestinations(db).some(item => destinationBinding(item) === binding)) {
      throw new UploadError(409, 'هذا الحساب والمجلد مربوطان بهذا النطاق بالفعل');
    }
    if (req.body?.createMissingRoot === true) {
      if (!candidate.writable || !candidate.root) throw new UploadError(400, 'يتطلب الإنشاء مسار مجلد محددًا ووجهة تسمح بالكتابة.');
      if (candidate.provider === 'gdrive') await repairDriveDestinationRoot(candidate, db);
      else if (candidate.provider === 'dropbox' && candidate.remote.startsWith(nativeStoragePrefix)) {
        await createMissingNativeDropboxRoot(db, candidate);
      } else throw new UploadError(400, 'إنشاء المجلد متاح لوجهات Drive وحسابات Dropbox المضافة في مدار.');
    }
    await listDestination(candidate, '', db);
    if (!mayManageScope(req, candidate.stationId)) {
      throw new UploadError(403, 'المحطة غير متاحة لحسابك');
    }
    db.transaction(() => {
      if (candidate.remote.startsWith(nativeStoragePrefix)) {
        db.lockMeta('storage.destinations.accounts', '[]');
        if (!publicStorageAccounts(db).some(account => account.remote === candidate.remote)) throw new UploadError(409, 'حساب التخزين غير متاح');
      }
      storeMediaDestinations(db, rows => {
        if ([...configuredMediaDestinations(), ...rows].some(item => destinationBinding(item) === binding)) {
          throw new UploadError(409, 'هذا الحساب والمجلد مربوطان بهذا النطاق بالفعل');
        }
        return replaceUploadDefault([...rows, candidate], candidate);
      });
    });
    audit(req.auth!.user, 'STORAGE_DESTINATION_ADDED', destinationAuditEntity, candidate.id, 'INFO', candidate.label, req.ip);
    res.status(201).json({ data: { id: candidate.id } });
  });
  manage.put('/:id/upload-default', (req, res) => {
    if (!req.body || !Object.hasOwn(req.body, 'uploadDefault')) throw new UploadError(400, 'اختر نوع وجهة الرفع الافتراضية أو أزل التعيين');
    const id = String(req.params.id);
    storeMediaDestinations(db, rows => {
      const item = rows.find(row => row.id === id && mayManageScope(req, row.stationId));
      if (!item) throw new UploadError(404, 'وجهة التخزين غير متاحة للتعديل');
      const defaults = checkedUploadDefault(req, item.stationId, item.writable === true);
      return replaceUploadDefault(rows, { ...item, uploadDefault: defaults.uploadDefault, uploadDepartmentId: defaults.uploadDepartmentId });
    });
    audit(req.auth!.user, 'STORAGE_UPLOAD_DEFAULT_CHANGED', destinationAuditEntity, id, 'INFO', 'تحديث وجهة الرفع الافتراضية', req.ip);
    res.json({ data: true });
  });
  manage.put('/:id', async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !editableDestinationFields.has(key)) ||
        typeof body.version !== 'string' || !/^[0-9a-f]{64}$/.test(body.version) ||
        typeof body.label !== 'string' || !body.label.trim() || body.label.length > 100 ||
        typeof body.writable !== 'boolean') {
      throw new UploadError(400, 'بيانات تعديل وجهة التخزين غير صالحة');
    }
    const id = String(req.params.id);
    const uploadBase = Object.hasOwn(body, 'uploadBase') ? dropboxDestinationPath(body.uploadBase) : undefined;
    if (uploadBase !== undefined) {
      const item = requireDestination(db, req.auth!, id);
      if (!mayManageScope(req, item.stationId) || configuredMediaDestinations().some(row => row.id === id)) {
        throw new UploadError(404, 'وجهة التخزين غير متاحة للتعديل');
      }
      if (item.provider !== 'dropbox' || !item.remote.startsWith(nativeStoragePrefix)) throw new UploadError(400, 'اختر وجهة Dropbox المضافة من مدار.');
      if (editVersion(item) !== body.version) throw new UploadError(409, 'تغيّرت إعدادات الوجهة. حدّث القائمة قبل إعادة التعديل.');
      if (uploadBase) {
        const folder = destinationPath([item.root, uploadBase].filter(Boolean).join('/'));
        await verifyDropboxDestination(db, item.remote, folder, 'write', []);
      }
    }
    let version: string | undefined;
    let changes: string[] = [];
    storeMediaDestinations(db, rows => {
      const item = rows.find(row => row.id === id && mayManageScope(req, row.stationId));
      if (!item || configuredMediaDestinations().some(row => row.id === id)) {
        throw new UploadError(404, 'وجهة التخزين غير متاحة للتعديل');
      }
      if (editVersion(item) !== body.version) {
        throw new UploadError(409, 'تغيّرت إعدادات الوجهة. حدّث القائمة قبل إعادة التعديل.');
      }
      const stationIds = new Set(stationsOf(db.getRow('settings', 'singleton')?.d).map(station => station.id));
      const excludedStationIds = Object.hasOwn(body, 'excludedStationIds')
        ? checkedExclusions(body.excludedStationIds, stationIds) : item.excludedStationIds;
      const excludedRoleIds = Object.hasOwn(body, 'excludedRoleIds')
        ? checkedExclusions(body.excludedRoleIds, new Set(loadRoles(db).map(role => role.id))) : item.excludedRoleIds;
      if (item.stationId !== ALL_STORAGE_STATIONS && excludedStationIds?.length) {
        throw new UploadError(400, 'استثناء محطات متاح عند اختيار كل المحطات');
      }
      if (item.stationId === ALL_STORAGE_STATIONS && stationIds.size > 0 &&
          [...stationIds].every(station => excludedStationIds?.includes(station))) {
        throw new UploadError(400, 'أبقِ محطة واحدة على الأقل ضمن النطاق');
      }
      const next = { ...item, label: body.label.trim(), writable: body.writable,
        uploadBase: uploadBase === undefined ? item.uploadBase : uploadBase || undefined,
        excludedStationIds: excludedStationIds?.length ? excludedStationIds : undefined,
        excludedRoleIds: excludedRoleIds?.length ? excludedRoleIds : undefined,
        uploadDefault: body.writable ? item.uploadDefault : undefined,
        uploadDepartmentId: body.writable ? item.uploadDepartmentId : undefined,
      };
      const sameIds = (a?: readonly string[], b?: readonly string[]) =>
        (a?.length ?? 0) === (b?.length ?? 0) && (!a?.length || a.every(value => b?.includes(value)));
      changes = [
        ...(next.label !== item.label ? ['اسم العرض'] : []),
        ...(next.uploadBase !== item.uploadBase ? ['مجلد الرفع الافتراضي'] : []),
        ...(next.writable !== (item.writable === true) ? [next.writable ? 'السماح بالرفع' : 'تحويل إلى القراءة فقط'] : []),
        ...(!sameIds(next.excludedStationIds, item.excludedStationIds) ? ['استثناءات المحطات'] : []),
        ...(!sameIds(next.excludedRoleIds, item.excludedRoleIds) ? ['استثناءات الأدوار'] : []),
        ...(next.uploadDefault !== item.uploadDefault ? ['إلغاء التعيين الافتراضي للرفع'] : []),
      ];
      if (!changes.length) {
        version = editVersion(item);
        return rows;
      }
      next.editRevision = randomUUID();
      version = editVersion(next);
      return rows.map(row => row.id === id ? next : row);
    });
    if (changes.length) {
      audit(req.auth!.user, 'STORAGE_DESTINATION_UPDATED', destinationAuditEntity, id, 'SECURITY', changes.join('، '), req.ip);
    }
    res.json({ data: { editVersion: version } });
  });
  manage.delete('/:id', (req, res) => {
    const item = databaseMediaDestinations(db).find(d => d.id === req.params.id && mayManageScope(req, d.stationId));
    if (!item) throw new UploadError(404, 'الوجهة غير متاحة للإزالة من الإعدادات');
    storeMediaDestinations(db, rows => rows.filter(row => row.id !== item.id));
    audit(req.auth!.user, 'STORAGE_DESTINATION_REMOVED', destinationAuditEntity, item.id, 'WARNING', item.label, req.ip);
    res.json({ data: true });
  });
  router.use('/configuration', manage);

  router.get('/:id', async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const folder = destinationPath(req.query.folder ?? '');
    const entries = await listDestination(d, folder, db);
    res.json({ data: { entries, watches: watchedFolders(db, req.auth!.user.id, d.id) } });
  });
  router.post('/:id/check-write', requirePermission('system.settings'), requirePermission('system.storage_destinations_manage'), async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id, true);
    if (!mayManageScope(req, d.stationId)) throw new UploadError(403, 'نطاق المحطات غير متاح لحسابك');
    if (d.provider !== 'dropbox' || !d.remote.startsWith(nativeStoragePrefix)) throw new UploadError(400, 'اختر حساب Dropbox مرتبطًا من مدار.');
    const folder = destinationPath(req.body?.folder ?? '');
    const parent = folder || d.uploadBase || '';
    const explicitDate = req.body?.organizeByDate === true;
    const day = !folder || explicitDate ? automaticUploadFolder(db, req, d, parent, explicitDate).day : '';
    res.json({ data: await inspectDropboxWrite(db, d.remote, [d.root, parent].filter(Boolean).join('/'), day) });
  });
  router.get('/:id/activity', requirePermission('system.settings'), (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const rows = db.listAuditEntriesForTarget(destinationAuditEntity, d.id, 200)
      .map(row => row.d as AuditLog).map(row => ({ id: row.id, employee: row.userName, action: row.actionType, file: row.details, at: row.timestamp }));
    res.json({ data: rows });
  });
  router.get('/:id/download', async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const folder = destinationPath(req.query.folder ?? '');
    await downloadDestination(d, folder, req.query.name, res, db);
    if (req.method === 'GET') audit(req.auth!.user, 'STORAGE_FILE_DOWNLOAD', destinationAuditEntity, d.id, 'INFO', activityName(folder, req.query.name), req.ip);
  });
  router.post('/:id/import', requirePermission('media.upload'), async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    if (!destinationAllowsNewWork(db, req.auth!, d)) throw new UploadError(403, 'إضافة مواد جديدة متوقفة في هذه المحطة');
    const folder = destinationPath(req.body?.folder);
    const entry = await destinationFile(d, folder, req.body?.name, db);
    const mimeType = mimeForName(entry.name);
    if (!mimeType) throw new UploadError(415, 'نوع الملف غير مدعوم في المكتبة');
    const stream = Object.assign(streamDestination(d, folder, entry, db), {
      headers: { 'content-type': mimeType, 'content-length': String(entry.size), 'x-file-name': encodeURIComponent(entry.name) },
    });
    const record = await receiveUpload(stream, db, config.dataDir, config.mediaMaxUploadBytes, req.auth!.user.id, {
      persistence: mediaUploadPersistence(db, config),
    }).catch(error => {
      stream.destroy();
      throw error;
    });
    audit(req.auth!.user, 'STORAGE_FILE_IMPORT', destinationAuditEntity, d.id, 'INFO', activityName(folder, entry.name), req.ip);
    res.status(201).json({ data: {
      id: record.id, url: MEDIA_FILE_URL_PREFIX + record.id, mimeType: record.mimeType,
      sizeBytes: record.sizeBytes, originalName: record.originalName,
    } });
  });
  router.post('/:id/repair-root', requirePermission('system.settings'), requirePermission('system.storage_destinations_manage'), async (req, res) => {
    const destination = requireDestination(db, req.auth!, req.params.id, true);
    if (!mayManageScope(req, destination.stationId)) throw new UploadError(403, 'نطاق المحطات غير متاح لحسابك');
    await repairDriveDestinationRoot(destination, db);
    audit(req.auth!.user, 'STORAGE_FOLDER_CREATED', destinationAuditEntity, destination.id, 'INFO', destination.root, req.ip);
    res.json({ data: true });
  });
  router.post('/:id/entry', async (req, res) => {
    const actor = req.auth!;
    const destination = requireDestination(db, actor, req.params.id, true);
    const { operation, name, nextName, nextFolder, folder } = req.body ?? {};
    if (!isDestinationOperation(operation)) throw new UploadError(400, 'إجراء المجلد غير صالح');
    if (operation !== 'mkdir' && !actor.can('media.delete')) throw new UploadError(403, 'صلاحية إدارة ملفات الوجهة مطلوبة');
    const parent = destinationPath(folder);
    const removing = operation.startsWith('delete-') || operation === 'remove-empty-folder';
    const relocation = operation.startsWith('move-') || operation.startsWith('rename-');
    const isFolder = operation.endsWith('-folder');
    const linked = (removing || relocation) && typeof name === 'string' && !name.includes('/')
      ? managedPaths(db, destination, activityName(parent, name), isFolder) : [];
    if (removing && linked.length) {
      throw new UploadError(409, 'الملف أو المجلد مرتبط بمادة في المكتبة. راجع المادة في المكتبة قبل إزالة أصلها.');
    }
    if (operation === 'delete-folder') {
      if (!destination.remote.startsWith(nativeStoragePrefix) || !destinationPath(name) || name.includes('/')) {
        throw new UploadError(400, 'اختر مجلدًا يدعم حذف المحتويات.');
      }
      const preview = req.body.preview === true;
      const stale = () => new UploadError(409, 'تغيّر المجلد أو انتهت صلاحية المراجعة. أعد معاينة المحتويات قبل الحذف.');
      const expiresAt = preview ? Date.now() + 120000 : req.body.expiresAt;
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw stale();
      const inspected = await inspectNativeFolder(db, destination, parent, name);
      const live = currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId });
      if (!live?.can('media.delete')) throw new UploadError(403, 'لم تعد صلاحية حذف المجلد متاحة.');
      const current = requireDestination(db, live, destination.id, true);
      const sourcePath = activityName(parent, name);
      if (editVersion(current) !== editVersion(destination) || managedPaths(db, current, sourcePath, true).length || expiresAt <= Date.now()) throw stale();
      const review = createHmac('sha256', reviewSecret).update(JSON.stringify([
        actor.sessionId, actor.user.id, editVersion(current), sourcePath, inspected.fingerprint, expiresAt,
      ])).digest('hex');
      if (preview) {
        res.json({ data: { files: inspected.files, folders: inspected.folders, bytes: inspected.bytes, review, expiresAt } });
        return;
      }
      if (req.body.review !== review) throw stale();
      await inspected.remove();
      audit(live.user, 'STORAGE_FOLDER_REMOVED', destinationAuditEntity, destination.id, 'WARNING', sourcePath, req.ip);
      res.json({ data: true });
      return;
    }
    if (relocation && linked.some(item => item.reference.id !== destination.id)) {
      throw new UploadError(409, 'توجد مادة في المكتبة مرتبطة بمسار عبر وجهة تخزين أخرى. راجع وجهة المادة في المكتبة.');
    }
    const { sourcePath, targetPath } = await changeDestination(destination, parent, operation, name, nextName, nextFolder, db);
    if (targetPath && relocation && linked.length) relocateManagedPaths(db, linked, sourcePath, targetPath);
    const action = operation === 'mkdir' ? 'STORAGE_FOLDER_CREATED'
      : removing ? (isFolder ? 'STORAGE_FOLDER_REMOVED' : 'STORAGE_FILE_DELETED')
        : operation.startsWith('copy-') ? 'STORAGE_ENTRY_COPIED'
          : operation.startsWith('rename-') ? (isFolder ? 'STORAGE_FOLDER_RENAMED' : 'STORAGE_FILE_RENAMED')
            : isFolder ? 'STORAGE_FOLDER_MOVED' : 'STORAGE_FILE_MOVED';
    audit(actor.user, action, destinationAuditEntity, destination.id, removing ? 'WARNING' : 'INFO',
      targetPath ? sourcePath + ' → ' + targetPath : sourcePath, req.ip);
    res.json({ data: true });
  });
  router.put('/:id/watch', async (req, res) => {
    const auth = req.auth!;
    const d = requireDestination(db, auth, req.params.id);
    const { folder, enabled, recipient, kind } = req.body ?? {};
    if (typeof enabled !== 'boolean') throw new UploadError(400, 'حالة المتابعة غير صالحة');
    if (kind !== undefined && !destinationKinds.includes(kind as DestinationKind)) {
      throw new UploadError(400, 'نوع الملفات المطلوب متابعته غير صالح');
    }
    let target: DestinationRecipient | undefined;
    if (recipient !== undefined && enabled) {
      if (!auth.can('system.settings')) throw new UploadError(403, 'تحتاج إلى صلاحية إدارة النظام لتوجيه التنبيه');
      if (!['user', 'department'].includes(recipient?.type) || typeof recipient?.id !== 'string' || !recipient.id || recipient.id.length > 120) {
        throw new UploadError(400, 'حدد موظفًا أو قسمًا صالحًا');
      }
      if (recipient.type === 'user') {
        const user = db.getRow('users', recipient.id)?.d;
        if (!user || user.isActive === false || user.deletedAt ||
            !accessibleDestinations(db, buildAuthContext(db, user, 'storage-watch')).some(item => item.id === d.id)) {
          throw new UploadError(400, 'الموظف لا يستطيع الوصول إلى هذه الوجهة');
        }
      } else {
        const department = departmentsOf(db.getRow('settings', 'singleton')?.d)
          .find(item => !item.archived && item.id === recipient.id);
        if (!department || (department.stationIds?.length && !department.stationIds.some(id => storageDestinationServesStation(d, id)))) {
          throw new UploadError(400, 'القسم غير متاح في محطة هذه الوجهة');
        }
      }
      target = { type: recipient.type, id: recipient.id };
    }
    const { keywords, includeUpdates, catalog } = req.body ?? {};
    if (keywords !== undefined && (!Array.isArray(keywords) || keywords.length > 20 ||
      keywords.some(word => typeof word !== 'string' || !word.trim() || word.length > 80))) {
      throw new UploadError(400, 'حدد حتى 20 كلمة مفتاحية، بحد أقصى 80 حرفًا لكل كلمة');
    }
    if (includeUpdates !== undefined && typeof includeUpdates !== 'boolean') throw new UploadError(400, 'خيار متابعة النسخ المحدّثة غير صالح');
    if (catalog !== undefined && typeof catalog !== 'boolean') throw new UploadError(400, 'خيار الإضافة للمكتبة غير صالح');
    if (catalog && !(auth.can('system.settings') && auth.can('media.upload') && destinationAllowsNewWork(db, auth, d))) throw new UploadError(403, 'إضافة مواد المجلد تلقائيًا تتطلب صلاحيات الإعداد والرفع');
    await updateDestinationWatch(db, d, auth.user.id, destinationPath(folder), enabled, target, kind as DestinationKind | undefined, keywords, includeUpdates, catalog);
    res.json({ data: true });
  });
  router.use((error: unknown, _req: Request, res: import('express').Response, next: import('express').NextFunction) => {
    if (!(error instanceof UploadError) || res.headersSent) { next(error); return; }
    res.status(error.status).json({ error: error.message, ...(error.code && { code: error.code }) });
  });
  return router;
}
