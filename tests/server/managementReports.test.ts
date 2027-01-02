import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { createTestServer, loginAgent } from '../helpers';
import { managementPath, type ManagementResult } from '../../src/shared/managementReports';
import { reportPageReader } from '../../src/server/managementScope';
import { managementOutput } from '../../src/components/reports/managementOutput';
import { renderDocx } from '../../src/services/documents/renderDocx';
import { renderHtml } from '../../src/services/documents/renderHtml';
import { spreadsheetZip } from '../../src/shared/spreadsheetWorkbook';

async function fixture() {
  const server = await createTestServer();
  const { db } = server;
  const curr = db.getRow('settings', 'singleton')!;
  db.writeRow(
    'settings',
    curr.id,
    {
      ...curr.d,
      defaultTimezone: 'Asia/Beirut',
      stations: [
        { id: 'b', name: 'بيروت' },
        { id: 'i', name: 'إسطنبول' },
        { id: 'g', name: 'غزة' },
        { id: 'p', name: 'نقطة فرعية', kind: 'field', parentStationId: 'b' },
      ],
      departments: [
        { id: 'hr', name: 'المتابعة', stationIds: ['b', 'i'] },
        { id: 'edit', name: 'التحرير' },
        { id: 'cut', name: 'المونتاج' },
      ],
    },
    curr.p,
    null,
  );
  const user = db.listCollection('users').find((r) => r.d.email === 'journalist@akhbar.tv')!;
  const actor = {
    ...user.d,
    stationId: 'i',
    departmentId: 'hr',
    role: 'EDITOR',
    customPermissions: [
      'reports.export',
      'workload.view_all',
      'reports.view_admin',
      'workLog.export',
      'workLog.view',
      'workLog.manage',
      'users.view',
      'tasks.view',
      '!reports.templates',
    ],
  };
  db.writeRow('users', user.id, actor, user.p, null);
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const supervisor = await loginAgent(server.app, 'journalist@akhbar.tv');
  const post = (path: string, payload: object, agent = admin) =>
    agent.post(path).set('X-NRCS-Client', 'web').send(payload);
  const query = (args: object, agent = admin) =>
    post(
      managementPath + '/query',
      {
        source: 'production',
        from: '2024-10-01',
        to: '2024-10-31',
        employee: '',
        stations: ['b', 'b', 'i'],
        employeeStations: [],
        department: '',
        unit: '',
        group: 'department',
        metric: '',
        compare: false,
        page: 1,
        ...args,
      },
      agent,
    );
  return { ...server, actor, supervisor, admin, post, query };
}
const stamp = '2024-10-05T08:00:00.000Z',
  later = '2024-10-05T08:30:00.000Z';
const values = (data: ManagementResult) => Object.fromEntries(data.metrics.map((m) => [m.id, m.value]));
const ref = (r: ManagementResult) => ({ asOf: r.asOf, fingerprint: r.fingerprint });
it('keeps Aqsa Net, target and historical employee station separate across a transfer and every export representation', async () => {
  const s = await fixture();
  const { db, actor, admin, query, post } = s;
  try {
    const endpoint = managementPath + '/affiliations';
    const settings = db.getRow('settings', 'singleton')!;
    const aqsa = { id: 'aqsa', name: 'Aqsa Net', parentStationId: 'g' };
    db.writeRow('settings', settings.id, { ...settings.d, stations: [...settings.d.stations, aqsa] }, settings.p, null);
    const options = (await admin.get(endpoint).expect(200)).body.data;
    expect(options.stations.filter((x: {id: string}) => x.id === 'aqsa')).toEqual([{ id: 'aqsa', name: 'Aqsa Net' }]);

    // Only synthetic audit rows. The report never contacts a bridge.
    const record = (id: string, timestamp: string, actorDepartmentId?: string) => {
      db.writeRow('auditLogs', id, { id, stationId: 'b', userId: actor.id, userName: 'مشغل تجريبي',
        actionType: 'CG_COMMAND', severity: 'SECURITY', targetEntity: 'CG', targetId: id, timestamp,
        cgHistory: { stationId: 'b', entity: '/urgent/manual', action: 'show', category: 'send', outcome: 'accepted',
          operationId: id, actorStationId: 'i', actorDepartmentId } }, 0, null);
    };
    // October 2024 in Beirut is UTC+3. The next two rows are one second apart.
    record('before', '2024-10-04T20:59:59.000Z', 'hr');
    record('effective', '2024-10-04T21:00:00.000Z', 'hr');
    record('unknown', stamp);
    record('override', '2024-10-06T08:00:00.000Z');
    record('ended', '2024-10-07T08:00:00.000Z', 'hr');
    const filters = { source: 'graphics', group: 'administrative', stations: ['b','b'], employeeStations: ['i'], employee: actor.id };
    const initial: ManagementResult = (await query(filters).expect(200)).body.data;
    expect(initial.ranking).toEqual([{ label: 'غير موثّق', value: 5 }]);
    await post(endpoint, { kind: 'department', id: 'hr', station: 'aqsa', from: '2024-10-05', version: 0 }).expect(200);
    await post(endpoint, { kind: 'department', id: 'cut', station: 'b', from: '2024-10-01', version: 0 }).expect(200);
    await post(endpoint, { kind: 'employee', id: actor.id, station: 'g', from: '2024-10-06', version: 0 }).expect(200);
    await post(endpoint, { kind: 'employee', id: actor.id, station: '', from: '2024-10-07', version: 1 }).expect(200);
    const user = db.getRow('users', actor.id)!;
    db.writeRow('users', actor.id, { ...user.d, stationId: 'g', departmentId: 'cut' }, user.p, null);
    await query({ ...filters, ...ref(initial), output: true }).expect(409);
    const preview: ManagementResult = (await query(filters).expect(200)).body.data;
    expect(preview.rows.map(r => [r.id, r.administrative])).toEqual([
      ['ended', 'Aqsa Net'], ['override', 'غزة'], ['unknown', 'غير موثّق'], ['effective', 'Aqsa Net'], ['before', 'غير موثّق'],
    ]);
    expect(preview.metrics).toEqual(initial.metrics);
    expect(preview.rows.every(r => r.station === 'بيروت' && r.cells[4] === 'إسطنبول' && r.cells.at(-1) === r.administrative)).toBe(true);
    const exported: ManagementResult = (await query({ ...filters, ...ref(preview), output: true }).expect(200)).body.data;
    expect(exported.rows).toEqual(preview.rows);
    expect(exported.ranking).toEqual(preview.ranking);
    const output = managementOutput(exported, { title: 'محطات التشغيل', group: 'administrative', chart: 'bar',
      sections: ['ranking', 'records'], metrics: [], compare: false }, 'تقرير تجريبي');
    expect(output.summary).toContain('• Aqsa Net — 2');
    expect(output.sheets[2].rows.slice(1)).toEqual(preview.rows.map(r => r.cells));
    const doc = { blocks: output.blocks, title: 'محطات التشغيل', fileName: 'stations', orientation: 'landscape' as const };
    const word = await JSZip.loadAsync(await (await renderDocx(doc)).arrayBuffer());
    const sheet = spreadsheetZip(output.sheets);
    const records = await sheet.file('xl/worksheets/sheet3.xml')!.async('string');
    expect(records.match(/Aqsa Net/g)).toHaveLength(2);
    for (const body of [renderHtml(doc), await word.file('word/document.xml')!.async('string')]) {
      expect(body.match(/Aqsa Net/g)).toHaveLength(3); // two records and one ranking
      for (const label of ['محطة البث', 'محطة الموظف وقت الأمر', 'التبعية الإدارية وقت السجل', 'إسطنبول', 'بيروت']) expect(body).toContain(label);
    }
    const usage: ManagementResult = (await query({ source:'usage', group:'administrative', stations:['g'], employee:actor.id }).expect(200)).body.data;
    expect(usage.columns.at(-1)).toBe('التبعية الإدارية الحالية');
    expect(usage.rows).toMatchObject([{station:'غزة', administrative:'بيروت'}]);
  } finally { await s.close(); }
});
it('never substitutes a visible department for a hidden override in scoped work-log exports', async () => {
  const s = await fixture();
  const { db, actor, supervisor, query, post } = s;
  try {
    const endpoint = managementPath + '/affiliations';
    await post(endpoint, { kind: 'department', id: 'hr', station: 'i', from: '2024-10-01', version: 0 }).expect(200);
    await post(endpoint, { kind: 'employee', id: actor.id, station: 'g', from: '2024-10-05', version: 0 }).expect(200);
    for (const date of ['04', '05']) {
      const id = 'scope-' + date;
      db.writeRow('workLogEntries', id, { id, departmentId: 'hr', stationId: 'i', employeeId: actor.id,
        status: 'approved', workDate: '2024-10-' + date, title: id, createdAt: stamp, templateId: 'daily' }, 0, actor.id);
    }
    const rule = { supervisor: actor.id, observerDepartment: 'hr', stations: ['i'], departments: ['hr'],
      sources: ['workLog'], enabled: true, annotate: false, exportable: true };
    const grant = '/api/v1/reports/oversight';
    await post(grant, { ...rule, version: 0 }).expect(200);
    const filters = { source: 'workLog', stations: ['i'], employee: actor.id, group: 'administrative', metric: 'counted' };
    const preview: ManagementResult = (await query(filters, supervisor).expect(200)).body.data;
    expect(preview.rows.map(r => r.administrative)).toEqual(['غير موثّق', 'إسطنبول']);
    const output = { ...filters, ...ref(preview), output: true };
    const exported: ManagementResult = (await query(output, supervisor).expect(200)).body.data;
    expect(exported.rows).toEqual(preview.rows);
    const formats = managementOutput(exported, { title: 'التبعية', group: 'administrative', chart: 'bar',
      sections: ['records', 'ranking'], metrics: [], compare: false }, 'المتابعة');
    expect(JSON.stringify([preview, exported, formats])).not.toContain('غزة');
    expect(formats.summary).toContain('• غير موثّق — 1');
    await post(grant, { ...rule, version: 1, exportable: false }).expect(200);
    await query(output, supervisor).expect(403);
    expect((await query(filters, supervisor).expect(200)).body.data.rows).toEqual(preview.rows);
  } finally { await s.close(); }
});

it.runIf(process.env.MADAR_REPORT_SCALE === '1')(
  'R-T07 collects 50,001 operations over 401 days, excluding retries across pages',
  async () => {
    const s = await fixture();
    try {
      const id = s.actor.id;
      const start = Date.parse('2023-09-01T10:00:00Z');
      const stamp = new Date(start).toISOString();
      s.db.transaction(() => {
        for (let i = 0; i < 50100; i += 100) {
          const args: string[] = [];
          const batch = Array.from({ length: 100 }, (_, j) => {
            const event = i + j;
            const key = 'action-' + event.toString().padStart(6, '0');
            const n = event % 50001;
            const data = {
              id: key,
              userId: id,
              stationId: 'i',
              departmentId: 'hr',
              action: 'CREATE',
              entityType: 'NEWS',
              timestamp: new Date(start + (n % 401) * 86400000).toISOString(),
              operationId: 'op-' + n,
            };
            args.push(key, JSON.stringify(data), stamp, stamp);
            return "('activityLogs',?,?,1,1,1,0,?,?)";
          });
          // Real indexed table, isolated fixture only. Batched setup is outside the measurement.
          (s.db as any).db
            .prepare(
              'INSERT INTO entities (collection,id,data,position,version,rev,deleted,created_at,updated_at) VALUES ' +
                batch.join(','),
            )
            .run(...args);
        }
      });
      const before = process.memoryUsage().rss,
        t0 = performance.now();
      const filters = { source: 'usage', employee: id, from: '2023-08-31', unit: 'news' };
      const data = (await s.query(filters).expect(200)).body.data;
      console.info(
        'R-T07',
        s.db.engine,
        Math.round(performance.now() - t0),
        'ms RSS delta',
        process.memoryUsage().rss - before,
        'bytes',
      );
      expect(values(data)).toMatchObject({ events: 50001, days: 401 });
      expect(data.partial).toBe(false);
      expect(data.rows).toHaveLength(1);
      s.db.writeRow(
        'activityLogs',
        'later',
        {
          id: 'later',
          userId: id,
          entityType: 'NEWS',
          action: 'CREATE',
          stationId: 'i',
          departmentId: 'hr',
          operationId: 'later',
          timestamp: new Date().toISOString(),
        },
        1,
        null,
      );
      const output = (await s.query({ ...filters, ...ref(data), output: true }).expect(200)).body.data;
      expect(output.metrics).toEqual(data.metrics);
    } finally {
      s.close();
    }
  },
  180000,
);
it('serves all default dashboard sources through the application router', async () => {
  const s = await createTestServer();
  try {
    const agent = await loginAgent(s.app, 'admin@akhbar.tv');
    const { sources, today } = (await agent.get(managementPath + '/options').expect(200)).body.data;
    for (const source of sources) {
      const result = await agent
        .post(managementPath + '/query')
        .set('X-NRCS-Client', 'web')
        .send({
          source,
          from: today,
          to: today,
          employee: '',
          stations: [],
          employeeStations: [],
          department: '',
          unit: '',
          group: 'station',
          metric: '',
          compare: false,
          page: 1,
        });
      expect(result.status, source + JSON.stringify(result.body.error)).toBe(200);
    }
  } finally {
    s.close();
  }
});
it('R-T05 distinguishes repeated airings, a single story in two programmes, missing dates, planned and reviewed material', async () => {
  const s = await fixture();
  try {
    const { db, query, actor } = s;
    const scoped = { stationId: 'b', departmentId: 'edit', title: 'تقرير الميناء' };
    for (const id of ['am', 'pm', 'live']) {
      db.writeRow('bulletins', id, { ...scoped, id }, 0, null);
      const item = { ...scoped, id: 'report', newsId: 'unique' };
      const event = { segmentId: item.id, startedAt: stamp, endedAt: later };
      db.writeRow(
        'onAir',
        id,
        {
          id,
          episodeId: id,
          status: id === 'live' ? 'LIVE' : 'ENDED',
          operatorId: actor.id,
          startedAt: stamp,
          endedAt: later,
          archivedPlan: [
            item,
            { ...item, id: 'break', countsForOutput: false },
            { ...item, id: 'not-aired', newsId: 'other' },
          ],
          log: [
            event,
            event,
            { ...event, segmentId: 'break' },
            ...(id === 'am' ? [{ ...event, startedAt: '2024-10-05T08:10:00.000Z' }] : []),
          ],
        },
        0,
        null,
      );
    }
    for (const [id, start] of [
      ['ready', stamp],
      ['nodate', ''],
      ['before', '2024-09-30T20:59:59Z'],
    ]) {
      db.writeRow(
        'news',
        id,
        {
          ...scoped,
          id,
          authorId: actor.id,
          createdAt: start,
          approvedAt: later,
          qualityCheck: id === 'ready' ? { at: later } : undefined,
          status: 'APPROVED',
        },
        1,
        null,
      );
    }
    const data: ManagementResult = (await query({ compare: true }).expect(200)).body.data;
    expect(values(data)).toMatchObject({
      prepared: 4,
      aired: 2,
      plays: 3,
      unique: 1,
      unplayed: 2,
      produced: 1,
      review: 1,
      approval: 3,
      reviewMedian: 30,
    });
    expect(data.metrics.find((m) => m.id === 'approvalMean')?.note).toContain('العينة 2');
    expect(data.previous?.find((m) => m.id === 'produced')?.value).toBe(1);
    for (const m of data.metrics.filter((m) => !m.unit)) {
      expect(data.rows.filter((r) => r.metrics.includes(m.id))).toHaveLength(m.value!);
    }
    const original = { compare: true, metric: 'plays', ...ref(data) };
    const drill = (await query(original).expect(200)).body.data;
    const output = (await query({ ...original, output: true }).expect(200)).body.data;
    expect(output.rows).toEqual(drill.rows);
    expect(drill.matching).toBe(3);
    const bundle = managementOutput(
      output,
      {
        title: 'تقرير',
        metrics: ['plays'],
        sections: ['metrics', 'records'],
        group: 'actor',
        compare: true,
        chart: 'bar',
      },
      'اختبار',
    );
    expect(bundle.sheets.at(-1)?.rows).toHaveLength(4);
    expect(bundle.summary).toContain('مرات العرض');
    expect(bundle.summary).not.toContain('اعتماد موثّق');
    db.writeRow('news', 'ready', { ...db.getRow('news', 'ready')!.d, title: 'تعديل لاحق' }, 1, null);
    await query({ ...original, output: true }).expect(409);
  } finally {
    s.close();
  }
});
it('keeps work log rows, Excel and the management report in one delegated scope throughout a session', async () => {
  const server = await fixture();
  try {
    const { db, post, query, supervisor, actor } = server;
    const endpoint = '/api/v1/reports/oversight', api = '/api/v1/work-log';
    const person = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
    db.writeRow('users', person.id, { ...person.d, departmentId: 'edit', stationId: 'b' }, person.p, null);
    // One employee has moved. Their current station and department do not define the historical record.
    for (const [id, stationId, departmentId] of [
      ['visible-b','b','edit'], ['visible-i','i','edit'], ['other-g','g','edit'],
      ['other-point','p','edit'], ['other-dept','i','cut'],
    ]) {
      db.writeRow('workLogEntries', id, { id, employeeId:person.id, employeeName:person.d.fullName,
        departmentId, stationId, status:'approved', title:id, workDate:'2024-10-05', createdAt:stamp,
        templateId:'daily', templateSnapshot:{title:'تقرير مناوبة', fields:[{id:'summary',label:'العنوان',kind:'text'}]},
        values:{ summary: id } }, 0, person.id);
    }
    const snapshot = async () => (await supervisor.get('/api/v1/data').expect(200)).body;
    const initial = await snapshot();
    expect(initial.workLogReportDelegated).toBeUndefined();
    const changed = async (prior: typeof initial) => {
      const delta = await supervisor.get('/api/v1/data/changes').query({since:prior.rev,access:prior.access}).expect(200);
      expect(delta.body.reset).toBe(true);
      const next = await snapshot();
      expect(next.access).not.toBe(prior.access);
      return next;
    };
    const grant = { supervisor:actor.id, observerDepartment:'hr', stations:['i','b','b'], departments:['edit'],
      enabled:true, sources:['workLog'], version:0 };
    await post(endpoint, grant).expect(200);
    const granted = await changed(initial);
    expect(granted.workLogReportDelegated).toBe(true);
    const filters = { from:'2024-10-01', to:'2024-10-31' };
    const read = async () => (await supervisor.get(api).query({...filters,includeRows:'0'}).expect(200)).body;
    const excel = () => post(api+'/report/excel',{filters,columns:['title','station']},supervisor);
    const summary = await read();
    const management = (await query({source:'workLog'},supervisor).expect(200)).body.data;
    expect(summary.canReport).toBe(true);
    expect(summary.canExport).toBe(false);
    expect(summary.report.totals.counted).toBe(2);
    expect(values(management).counted).toBe(2);
    const rows = (await supervisor.get(api+'/rows').query({...filters,view:'reports'}).expect(200)).body;
    expect(rows.items.map((row:{entry:{id:string}})=>row.entry.id).sort()).toEqual(['visible-b','visible-i']);
    expect(JSON.stringify([rows,summary])).not.toMatch(/other-(g|point|dept)/);
    await excel().expect(403);
    await post(endpoint,{...grant,version:1,exportable:true}).expect(200);
    const enabled = await changed(granted);
    expect((await read()).canExport).toBe(true);
    const response = await excel().buffer(true).parse((incoming,callback)=>{
      const buffers:Buffer[]=[];
      incoming.on('data',(chunk:Buffer)=>buffers.push(chunk));
      incoming.on('end',()=>callback(null,Buffer.concat(buffers)));
    }).expect(200);
    const book = await JSZip.loadAsync(response.body);
    const detail = await book.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(detail.match(/visible-[bi]/g)?.sort()).toEqual(['visible-b','visible-i']);
    expect(detail).not.toMatch(/other-(g|point|dept)/);
    await post(endpoint,{...grant,version:2,enabled:false}).expect(200);
    expect((await changed(enabled)).workLogReportDelegated).toBe(false);
    await supervisor.get(api+'/rows').query({view:'reports'}).expect(403);
    await excel().expect(403);
    await query({source:'workLog'},supervisor).expect(403);
    expect(db.getRow('users',actor.id)?.d.customPermissions).toEqual(actor.customPermissions);
  } finally { server.close(); }
});
it('R-T06 enforces explicit scope, opt-in notes and exports, retained oversight on suspension, and optimistic presets', async () => {
  const s = await fixture();
  try {
    const { db, supervisor, query, post, actor } = s;
    for (const [i, stationId] of ['b', 'i', 'g', 'p', 'b'].entries()) {
      const id = 'rec' + i;
      db.writeRow(
        'workLogEntries',
        id,
        {
          id,
          employeeId: actor.id,
          stationId,
          departmentId: i === 4 ? 'cut' : 'edit',
          workDate: '2024-10-05',
          createdAt: stamp,
          title: 'record' + i,
          status: 'approved',
          templateId: 'starter-newsroom',
        },
        i,
        null,
      );
    }
    const endpoint = '/api/v1/reports/oversight';
    const grant = {
      supervisor: actor.id,
      observerDepartment: 'hr',
      stations: ['b', 'i', 'b'],
      departments: [],
      sources: ['workLog', 'tasks'],
      version: 0,
      enabled: true,
    };
    await post(endpoint, grant, supervisor).expect(403);
    await post(endpoint, grant).expect(200);
    await post(endpoint, grant).expect(409);
    const filters = { source: 'workLog' };
    const report = (await query(filters, supervisor).expect(200)).body.data;
    expect(values(report).counted).toBe(3);
    expect(report.exportable).toBe(false);
    const note = { row: report.rows[0].id, text: 'متابعة' };
    await query({ ...filters, ...ref(report), annotation: note }, supervisor).expect(403);
    await query({ ...filters, ...ref(report), output: true }, supervisor).expect(403);
    for (const station of ['g', 'p']) await query({ ...filters, stations: [station] }, supervisor).expect(403);
    const narrow = { ...grant, version: 1, departments: ['edit'], exportable: true, annotate: true };
    await post(endpoint, narrow).expect(200);
    const preview = (await query(filters, supervisor).expect(200)).body.data;
    expect(preview.total).toBe(2);
    const annotation = { row: preview.rows[0].id, text: 'متابعة مستقلة' };
    const marked = (await query({ ...filters, ...ref(preview), annotation }, supervisor).expect(200)).body.data;
    expect(marked.annotations[annotation.row]).toBe(annotation.text);
    expect(marked.rows).toEqual(preview.rows);
    const output = (await query({ ...filters, ...ref(preview), output: true }, supervisor).expect(200)).body.data;
    expect(output.rows).toEqual(preview.rows);
    expect(JSON.stringify(output)).not.toMatch(/record[234]/);
    const queued = { ...filters, ...ref(preview), output: true };
    const ticket = (await query({ ...queued, enqueue: true }, supervisor).expect(202)).body;
    const check = { ...queued, job: ticket.id };
    await expect.poll(async () => (await query(check, supervisor)).body.status).toBe('ready');
    expect((await query(check, supervisor).expect(200)).body.data.rows).toEqual(preview.rows);
    await query({ ...check, metric: 'counted' }, supervisor).expect(403);
    await query(check).expect(403);
    const tpl = {
      source: 'workLog',
      title: 'مقارنة شهرية',
      metrics: ['counted'],
      group: 'actor',
      chart: 'line',
      sections: ['records', 'metrics'],
      shared: true,
      version: 0,
      compare: false,
    };
    await post(managementPath + '/templates', tpl, supervisor).expect(403);
    const saved = (await post(managementPath + '/templates', tpl).expect(200)).body.data[0];
    await post(managementPath + '/templates', { ...saved, version: 0 }).expect(409);
    const options = (await supervisor.get(managementPath + '/options?source=workLog').expect(200)).body.data;
    expect(options.templates).toContainEqual(saved);
    expect(options.stations.map((x: { id: string }) => x.id).sort()).toEqual(['b', 'i']);
    db.writeRow('users', actor.id, { ...actor, departmentId: 'cut' }, 0, null);
    await query({ ...filters, ...ref(preview), output: true }, supervisor).expect(403);
    db.writeRow('users', actor.id, actor, 0, null);
    await post(endpoint, { ...narrow, enabled: false, version: 2 }).expect(200);
    await query(check, supervisor).expect(403);
    await query(filters, supervisor).expect(403);
    await query({ ...filters, ...ref(preview), output: true }, supervisor).expect(403);
    expect(
      db.listCollection('auditLogs', { limit: 100 }).some((r) => r.d.actionType === 'REPORT_OVERSIGHT_CHANGED'),
    ).toBe(true);
  } finally {
    s.close();
  }
});
it('R-T07 reads tied positions and every page once and rejects stale or missing fingerprints', async () => {
  const s = await fixture();
  try {
    const { db, query } = s;
    const add = (i: number, at: string) =>
      db.writeRow(
        'news',
        'item-' + i,
        {
          id: 'item-' + i,
          title: 'مادة ' + i,
          stationId: 'b',
          departmentId: 'edit',
          authorId: s.actor.id,
          createdAt: at,
          status: 'DRAFT',
        },
        4,
        null,
      );
    db.transaction(() => {
      for (let i = 0; i < 408; i++) add(i, stamp);
    });
    const partial = reportPageReader(db, 405);
    expect([...partial.read('news')]).toHaveLength(405);
    expect(partial.partial).toBe(true);
    const filters = { unit: 'news' };
    const first = (await query(filters).expect(200)).body.data;
    expect(first.matching).toBe(408);
    const ids = new Set(first.rows.map((r: { id: string }) => r.id));
    add(409, new Date().toISOString());
    await query({ ...filters, page: 2 }).expect(409);
    for (let page = 2; page <= 12; page++) {
      const data = (await query({ ...filters, page, ...ref(first) }).expect(200)).body.data;
      expect(data.matching).toBe(408);
      for (const row of data.rows) ids.add(row.id);
    }
    expect(ids.size).toBe(408);
    const request = { ...filters, output: true, ...ref(first) };
    const { id } = (await query({ ...request, enqueue: true }).expect(202)).body;
    await s.admin
      .delete(managementPath + '/jobs/' + id)
      .set('X-NRCS-Client', 'web')
      .expect(204);
    expect((await query({ ...request, job: id }).expect(200)).body.status).toBe('cancelled');
    const invalid = { ...filters, unit: 'unknown' };
    await query(invalid).expect(400);
  } finally {
    s.close();
  }
}, 90_000);

it('R-T08 scopes report pages before the limit, preserving unassigned and owner-station candidates', async () => {
  const s = await fixture();
  try {
    const { db } = s;
    db.transaction(() => {
      for (let i = 0; i < 410; i++) db.writeRow('news', `other-${i}`, { id: `other-${i}`, stationId: 'g' }, 0, null);
      for (const [id, fields] of Object.entries({
        'explicit': { stationId: 'b', ownerStationId: 'g' },
        'owner': { ownerStationId: 'b' },
        'unassigned': {},
        'empty': { stationId: '', ownerStationId: 'g' },
        'zero': { stationId: 0, ownerStationId: 'g' },
        'false': { stationId: false, ownerStationId: 'g' },
        'null-owner': { stationId: null, ownerStationId: 'b' },
        'foreign-owner': { stationId: null, ownerStationId: 'g' },
        'foreign-explicit': { stationId: 'g', ownerStationId: 'b' },
        'deleted': { stationId: 'b', deletedAt: stamp },
      })) db.writeRow('news', id, { id, ...fields }, 4, null);
    });
    // Imports may keep JSON's decimal spelling for a falsy zero.
    (db as any).db.prepare("INSERT INTO entities (collection,id,data,position,version,rev,deleted,created_at,updated_at) VALUES ('news',?,?,4,1,1,0,?,?)")
      .run('decimal-zero', '{"id":"decimal-zero","stationId":0.0,"ownerStationId":"g"}', stamp, stamp);
    const reader = reportPageReader(db, 30);
    const rows = [...reader.read('news', { candidateStations: ['b'] })];
    expect(rows.map(row => row.id).filter(id => !id.startsWith('nws-')).sort()).toEqual(
      ['decimal-zero', 'empty', 'explicit', 'false', 'null-owner', 'owner', 'unassigned', 'zero']);
    expect(reader.partial).toBe(false);
    db.transaction(() => {
      for (let i=0; i<410; i++) db.writeRow('news', 'matching-'+String(i).padStart(3,'0'), {id:'matching-'+String(i).padStart(3,'0'),stationId:'b'},4,null);
    });
    const scoped = reportPageReader(db, 500);
    const matching = [...scoped.read('news', {candidateStations:['b']})].map(row=>row.id).filter(id=>id.startsWith('matching-'));
    expect(matching).toEqual(Array.from({length:410}, (_,i)=>'matching-'+String(i).padStart(3,'0')));
    expect(scoped.partial).toBe(false);
  } finally { await s.close(); }
});

it('limits personal and explicit station collection reads to matching historical records', async () => {
  const s = await fixture();
  try {
    const { db } = s;
    db.writeRow('tasks', 'stored-b', { id: 'stored-b', stationId: 'b' }, 5, null);
    db.writeRow('tasks', 'stored-g', { id: 'stored-g', stationId: 'g' }, 4, null);
    db.writeRow('tasks', 'stored-in-trash', { id: 'stored-in-trash', stationId: 'b', deletedAt: stamp }, 6, null);
    db.writeRow('tasks', 'stored-missing', { id: 'stored-missing', ownerStationId: 'b' }, 3, null);
    db.writeRow('workLogEntries', 'mine-historical', { id: 'mine-historical', employeeId: 'mine', stationId: 'b', departmentId: 'edit' }, 4, null);
    db.writeRow('workLogEntries', 'mine-current', { id: 'mine-current', employeeId: 'mine', stationId: 'g', departmentId: 'cut' }, 4, null);
    db.writeRow('workLogEntries', 'other', { id: 'other', employeeId: 'other', stationId: 'b', departmentId: 'edit' }, 4, null);
    expect(db.listCollection('tasks', { stationId: 'b' }).map(row => row.id).filter(id => id.startsWith('stored-'))).toEqual(['stored-b', 'stored-in-trash']);
    expect(db.listCollection('workLogEntries', { employeeId: 'mine' }).map(row => row.id)).toEqual(['mine-current', 'mine-historical']);
  } finally { await s.close(); }
});

it('keeps automatic deliveries independent of task ownership and later employee transfers across reports and exports', async () => {
  const s = await fixture();
  const { db, actor, query, post } = s;
  try {
    const endpoint = managementPath + '/affiliations';
    for (const [id, station] of [['edit', 'b'], ['hr', 'i'], ['cut', 'g']]) {
      await post(endpoint, { kind: 'department', id, station, from: '2024-10-01', version: 0 }).expect(200);
    }
    db.writeRow('tasks', 'shared', {
      id: 'shared', title: 'مهمة لقسم آخر', stationId: 'i', departmentId: 'edit', assigneeId: actor.id,
      status: 'COMPLETED', createdAt: stamp, completedAt: later,
    }, 0, null);
    // Legacy approval with no surviving step. The canonical work-log reader may
    // reconstruct the scope from today's member record, not historical evidence.
    db.writeRow('productionCards', 'old', {
      id: 'old', title: 'تكليف سابق', stationId: 'i', steps: [], log: [
        { stepId: 'film', delivery: 'FINAL', byId: actor.id, stationId: 'i', at: stamp },
        { stepId: 'film', kind: 'STEP', fromStatus: 'IN_REVIEW', toStatus: 'DONE', at: later },
      ],
    }, 0, null);
    db.writeRow('workLogCompletions', 'legacy', {
      id: 'legacy', employeeId: actor.id, stationId: 'i', stepId: 'film', completedAt: later,
      source: { kind: 'productionCard', id: 'old' },
    }, 0, null);
    const check = async (expected: string) => {
      for (const [source, unit, count] of [['tasks', 'tasks', 1], ['workLog', 'automatic', 2], ['production', 'achievements', 2]] as const) {
        const filters = { source, unit, group: 'administrative', employee: actor.id };
        const preview: ManagementResult = (await query(filters).expect(200)).body.data;
        expect(preview.rows, source).toHaveLength(count);
        expect(preview.ranking, source).toEqual([{ label: expected, value: count }]);
        const output = (await query({ ...filters, ...ref(preview), output: true }).expect(200)).body.data;
        expect(output.rows).toEqual(preview.rows);
        expect(preview.rows.every(r => r.cells.at(-1) === expected)).toBe(true);
      }
    };
    await check('غير موثّق');
    const member = db.getRow('users', actor.id)!;
    db.writeRow('users', member.id, { ...member.d, departmentId: 'cut' }, member.p, null);
    await check('غير موثّق');
    await post(endpoint, { kind: 'employee', id: actor.id, station: 'b', from: '2024-10-05', version: 0 }).expect(200);
    await check('بيروت');
  } finally { await s.close(); }
});

it('dates administrative grouping independently of physical station, authoritative scopes and exports', async () => {
  const s = await fixture();
  const { db, actor, supervisor, admin, query, post } = s;
  try {
    const endpoint = managementPath + '/affiliations';
    const scope = { source: 'workLog', group: 'administrative', employee: actor.id, metric: 'counted' };
    const user = { kind: 'employee', id: actor.id, station: 'b', from: '2024-10-05', version: 0 };
    const department = { kind: 'department', id: 'hr', station: 'i', from: '2024-10-03', version: 0 };
    const initial = db.getRow('users', actor.id)!;
    for (const date of ['01', '03', '05', '07']) {
      const id = 'dated-' + date;
      db.writeRow('workLogEntries', id, { id, departmentId: 'hr', stationId: 'i', employeeId: actor.id,
        status: 'approved', workDate: '2024-10-' + date, title: id, createdAt: stamp, templateId: 'daily' }, 0, actor.id);
    }
    await supervisor.get(endpoint).expect(403);
    await post(endpoint, user, supervisor).expect(403);
    await post(endpoint, { ...user, station: 'missing' }).expect(400);
    await post(endpoint, { ...user, from: '2024-02-31' }).expect(400);
    const unknown = (await query(scope).expect(200)).body.data;
    expect(unknown.ranking).toEqual([{ label: 'غير موثّق', value: 4 }]);
    await post(endpoint, department).expect(200);
    await post(endpoint, user).expect(200);
    await post(endpoint, user).expect(409);
    await post(endpoint, { ...user, from: '2024-10-07', station: '', version: 1 }).expect(200);
    expect(db.getRow('users', actor.id)).toEqual(initial);
    const edited = (await admin.get(endpoint + '/employee/' + actor.id).expect(200)).body.data;
    expect(edited.history).toHaveLength(2);
    const current: ManagementResult = (await query(scope).expect(200)).body.data;
    expect(current.columns.at(-1)).toContain('التبعية الإدارية');
    expect(current.rows.map(r => r.administrative)).toEqual(['إسطنبول','بيروت','إسطنبول','غير موثّق']);
    expect(current.rows.every(r => r.station === 'إسطنبول' && r.cells.at(-1) === r.administrative)).toBe(true);
    expect(current.ranking[0]).toEqual({ label: 'إسطنبول', value: 2 });
    const output = (await query({ ...scope, ...ref(current), output: true }).expect(200)).body.data;
    expect(output.rows).toEqual(current.rows);
    expect(output.metrics).toEqual(unknown.metrics);
    const exported = managementOutput(output, { title:'التبعية', group:'administrative', chart:'bar',
      sections:['ranking','records'], metrics:[], compare:false }, 'المحطات');
    expect(exported.sheets[1].rows[0][0]).toBe('التبعية الإدارية');
    expect(exported.sheets[2].rows.slice(1)).toEqual(current.rows.map(r => r.cells));
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: settings.d.stations.map((station: {id: string}) =>
      station.id === 'b' ? { ...station, name: 'تسمية جديدة' } : station) }, settings.p, null);
    const afterRename = (await query(scope).expect(200)).body.data;
    expect(afterRename.rows).toEqual(current.rows);
    await post(endpoint, { ...user, from: '2024-10-07', station: 'g', version: 2 }).expect(200);
    await query({ ...scope, ...ref(current), output: true }).expect(409);
    const rule = { supervisor: actor.id, version: 0, observerDepartment: 'hr', stations: ['i'], departments: ['hr'],
      sources: ['workLog'], enabled: true, annotate: false, exportable: false };
    await post('/api/v1/reports/oversight', rule).expect(200);
    const limited = (await query({ ...scope, stations: ['i'] }, supervisor).expect(200)).body.data;
    expect(limited.rows).toHaveLength(4);
    expect(JSON.stringify(limited)).not.toMatch(/بيروت|غزة/);
    await query({ ...scope, stations: ['i'], ...ref(limited), output: true }, supervisor).expect(403);
    expect(db.listCollection('auditLogs', {limit: 100}).some(r => r.d.actionType === 'ADMINISTRATIVE_AFFILIATION_CHANGED')).toBe(true);
  } finally { s.close(); }
});
