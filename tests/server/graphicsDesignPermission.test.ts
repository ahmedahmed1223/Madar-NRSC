import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { seedDatabase } from '../../src/server/seed';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';

const design = 'media.graphics_design';
const upload = 'media.upload';
const drafts = '/api/v1/graphics-studio/drafts';

it('separates authoring, upload and approval without disabling approved library access', async () => {
  const { db, app, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  try {
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const userId = (await editor.get('/api/v1/auth/me')).body.user.id;
    const grant = (...customPermissions: string[]) => {
      const row = db.getRow('users', userId)!;
      db.writeRow('users', userId, { ...row.d, stationId: 'gaza', departmentId: 'news', customPermissions }, row.p, null);
    };
    const save = (revision: number) => editor.put(drafts + '/new-title').set('X-NRCS-Client', 'web').send({
      revision, source: JSON.stringify({ id: 'title', name: 'شارة', mainCompositionId: 'main', compositions: [{ id: 'main', layers: [] }] }),
    });
    grant('media.view', design, '!' + upload, '!media.graphics_approve');
    await save(0).expect(200);
    await editor.get(drafts + '/review-queue').expect(403);
    grant('media.view', upload, '!' + design);
    await editor.get(drafts + '/library').expect(200);
    await editor.get(drafts).expect(403);
    await save(1).expect(403);
    await editor.post(drafts + '/new-title/manage').set('X-NRCS-Client', 'web').send({ action: 'duplicate', revision: 1 }).expect(403);
    grant('!media.view', design);
    await editor.get(drafts + '/library').expect(403);
    await save(1).expect(403);
    grant('media.view', design, 'work.assigned_only', '!tasks.create_assign', '!cards.manage');
    await save(1).expect(403);
    grant('media.view', design, '!' + upload);
    await editor.get(drafts + '/new-title').expect(200).expect(res => expect(res.body.revision).toBe(1));
  } finally {
    close();
  }
});

it('carries existing author access and denials over once at role, department and account scopes', async () => {
  for (const role of DEFAULT_ROLE_DEFINITIONS) {
    expect(role.permissions.includes(design)).toBe(role.permissions.includes(upload));
  }
  const { db, config, close } = await createTestServer();
  try {
    const settings = db.getRow('settings', 'singleton')!;
    const departments = [
      { id: 'editing', name: 'تحرير', permissionOverrides: ['!' + upload] },
      { id: 'montage', name: 'مونتاج', permissionOverrides: [upload, '!' + design] },
      { id: 'reading', name: 'متابعة', permissionOverrides: ['media.view'] },
    ];
    db.writeRow('settings', settings.id, { ...settings.d, departments }, settings.p, null);
    const user = db.getRow('users', 'usr-2')!;
    db.writeRow('users', user.id, { ...user.d, customPermissions: ['!' + upload] }, user.p, null);
    const role = db.listCollection('roles').find(row => row.d.roleCode === 'EDITOR')!;
    const setRole = (permissions: string[]) => db.writeRow('roles', role.id, { ...role.d, permissions }, role.p, null);
    setRole([upload]);
    db.setMeta('graphics_design_permissions_v1', '0');
    await seedDatabase(db, config);
    expect(db.getRow('roles', role.id)!.d.permissions).toEqual([upload, design]);
    expect(db.getRow('users', user.id)!.d.customPermissions).toEqual(['!' + upload, '!' + design]);
    expect(db.getRow('settings', settings.id)!.d.departments).toEqual([
      { ...departments[0], permissionOverrides: ['!' + upload, '!' + design] }, departments[1], departments[2],
    ]);
    setRole([upload]);
    await seedDatabase(db, config);
    expect(db.getRow('roles', role.id)!.d.permissions).toEqual([upload]);
  } finally {
    close();
  }
});
