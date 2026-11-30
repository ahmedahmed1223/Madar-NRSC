import { describe, expect, it } from 'vitest';
import {
  bucketTasksForTimeline,
  buildAssigneeLoadMap,
  formatAssigneeOptionLabel,
  savedTaskView,
  saveTaskView,
} from '../../src/services/taskBoard';
import { buildUnifiedWorkItems, orderUnifiedWork } from '../../src/services/unifiedWorkInbox';
import {
  createSavedTaskFilter,
  definitionsEqual,
  loadSavedTaskFilters,
  persistSavedTaskFilters,
  type SavedTaskFilterDefinition,
} from '../../src/services/savedTaskFilters';
import {
  buildPromotionDraftFromTask,
  queueTaskPromotion,
  takeTaskPromotion,
} from '../../src/services/taskPromotion';
import { DEFAULT_STEP_TYPES, type ProductionCard } from '../../src/shared/productionCards';
import type { EditorialTask } from '../../src/types';

// Wednesday 2026-11-18 12:00 UTC
const NOW = Date.parse('2026-11-18T12:00:00Z');
const TZ = 'UTC';

describe('Timeline bucketing (bucketTasksForTimeline)', () => {
  it('groups tasks into OVERDUE, TODAY, TOMORROW, THIS_WEEK, and LATER without marking closed tasks overdue', () => {
    const tasks: Pick<EditorialTask, 'id' | 'title' | 'dueDate' | 'status' | 'priority'>[] = [
      { id: 'overdue-open', title: 'متأخرة مفتوحة', dueDate: '2026-11-17T10:00:00Z', status: 'IN_PROGRESS', priority: 'NORMAL' },
      { id: 'overdue-urgent', title: 'متأخرة عاجلة', dueDate: '2026-11-17T15:00:00Z', status: 'TODO', priority: 'URGENT' },
      { id: 'closed-past', title: 'منجزة أمس', dueDate: '2026-11-17T08:00:00Z', status: 'COMPLETED', priority: 'NORMAL' },
      { id: 'today-1', title: 'اليوم لاحقاً', dueDate: '2026-11-18T18:00:00Z', status: 'TODO', priority: 'NORMAL' },
      { id: 'tomorrow-1', title: 'غداً', dueDate: '2026-11-19T14:00:00Z', status: 'TODO', priority: 'HIGH' },
      { id: 'week-1', title: 'هذا الأسبوع', dueDate: '2026-11-20T14:00:00Z', status: 'TODO', priority: 'NORMAL' },
      { id: 'later-1', title: 'الأسبوع القادم', dueDate: '2026-11-28T14:00:00Z', status: 'TODO', priority: 'NORMAL' },
      { id: 'no-date', title: 'بدون موعد', dueDate: '', status: 'TODO', priority: 'LOW' },
    ];

    const buckets = bucketTasksForTimeline(tasks, NOW, TZ);
    const idsOf = (id: string) => buckets.find((b) => b.id === id)!.tasks.map((t) => t.id);

    expect(idsOf('OVERDUE')).toEqual(['overdue-urgent', 'overdue-open']);
    expect(idsOf('TODAY')).toEqual(['today-1']);
    expect(idsOf('TOMORROW')).toEqual(['tomorrow-1']);
    expect(idsOf('THIS_WEEK')).toEqual(['week-1']);
    expect(idsOf('LATER')).toContain('closed-past');
    expect(idsOf('LATER')).toContain('later-1');
    expect(idsOf('LATER')).toContain('no-date');
  });

  it('persists and restores TIMELINE and UNIFIED task views', () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
      },
    });
    try {
      saveTaskView('TIMELINE');
      expect(savedTaskView()).toBe('TIMELINE');
      saveTaskView('UNIFIED');
      expect(savedTaskView()).toBe('UNIFIED');
      saveTaskView('LIST');
      expect(savedTaskView()).toBe('LIST');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
    }
  });
});

describe('Unified Work Inbox (buildUnifiedWorkItems)', () => {
  const sampleTasks: EditorialTask[] = [
    {
      id: 't-mine',
      title: 'تجهيز تقرير الميدان',
      status: 'IN_PROGRESS',
      priority: 'URGENT',
      assigneeId: 'u1',
      dueDate: '2026-11-18T14:00:00Z',
    } as EditorialTask,
    {
      id: 't-other',
      title: 'مهمة زميل آخر',
      status: 'TODO',
      priority: 'URGENT',
      assigneeId: 'u2',
      dueDate: '2026-11-18T13:00:00Z',
    } as EditorialTask,
  ];
  const sampleCards: ProductionCard[] = [
    {
      id: 'c1',
      title: 'تغطية القمة',
      kind: 'OPERATIONS',
      priority: 'NORMAL',
      status: 'OPEN',
      steps: [
        { id: 's1', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'u1', dueAt: '2026-11-18T15:00:00Z' },
        { id: 's2', type: 'montage', status: 'TODO', complexity: 1, departmentId: 'dept-1', dueAt: '2026-11-18T16:00:00Z' },
      ],
    },
  ];
  const sampleRequests: Parameters<typeof buildUnifiedWorkItems>[0]['requests'] = [
    { id: 'r1', title: 'طلب جرافيك عاجل', type: 'GRAPHICS', status: 'OPEN', priority: 'URGENT', assigneeId: 'u1',
      departmentId: 'graphics', requesterId: 'u2', requesterName: 'صاحب الطلب', dueAt: '2026-11-18T11:00:00Z',
      createdAt: '2026-11-18T08:00:00Z', updatedAt: '2026-11-18T09:00:00Z' },
  ];
  const samplePersonal = [
    { id: 'p1', ownerId: 'u1', title: 'مراجعة قائمة الملاحظات', notes: '', dueAt: null, reminderAt: null, reminderSentFor: null, completed: false, createdAt: '2026-11-18T08:00:00Z', updatedAt: '2026-11-18T08:00:00Z' },
  ];

  it('strictly omits disabled modules', () => {
    const onlyTasks = buildUnifiedWorkItems({
      userId: 'u1',
      departmentId: 'dept-1',
      now: NOW,
      enabledModules: { tasks: true, assignments: false, requests: false, personalTasks: false },
      tasks: sampleTasks,
      cards: sampleCards,
      stepTypes: DEFAULT_STEP_TYPES,
      canClaimStepFn: () => true,
      requests: sampleRequests,
      personalTasks: samplePersonal,
    });
    expect(onlyTasks.map((i) => i.source)).toEqual(['TASK']);
    expect(onlyTasks.map((i) => i.id)).toEqual(['t-mine']);
  });

  it('combines all enabled modules and ranks urgent/overdue ahead of normal/claimable items', () => {
    const all = buildUnifiedWorkItems({
      userId: 'u1',
      departmentId: 'dept-1',
      now: NOW,
      enabledModules: { tasks: true, assignments: true, requests: true, personalTasks: true },
      tasks: sampleTasks,
      cards: sampleCards,
      stepTypes: DEFAULT_STEP_TYPES,
      canClaimStepFn: (step) => step.id === 's2',
      requests: sampleRequests,
      personalTasks: samplePersonal,
    });
    expect(all.find(item => item.source === 'REQUEST')).toMatchObject({ status: 'TODO', priority: 'URGENT', assigneeId: 'u1' });
    expect(orderUnifiedWork(all, 'DUE').map(item => item.key)).toEqual(['request:r1', 'task:t-mine', 'card:c1:s1', 'card:c1:s2', 'personal:p1']);
    expect(all.map((i) => i.key)).toEqual([
      'request:r1', // urgent + overdue
      'task:t-mine', // urgent
      'card:c1:s1', // normal with deadline
      'personal:p1', // normal without deadline
      'card:c1:s2', // claimable last
    ]);
  });

  it('respects assignedOnly by excluding requests, personalTasks, and claimable card steps', () => {
    const restricted = buildUnifiedWorkItems({
      userId: 'u1',
      departmentId: 'dept-1',
      now: NOW,
      assignedOnly: true,
      enabledModules: { tasks: true, assignments: true, requests: true, personalTasks: true },
      tasks: sampleTasks,
      cards: sampleCards,
      stepTypes: DEFAULT_STEP_TYPES,
      canClaimStepFn: () => true,
      requests: sampleRequests,
      personalTasks: samplePersonal,
    });
    expect(restricted.map((i) => i.key)).toEqual(['task:t-mine', 'card:c1:s1']);
  });
});

describe('Assignee on-duty and open-load indicators', () => {
  it('computes on-duty status and open tasks + open card steps per user', () => {
    const tasks = [
      { assigneeId: 'u1', status: 'IN_PROGRESS' as const },
      { assigneeId: 'u1', status: 'COMPLETED' as const },
      { assigneeId: 'u2', status: 'TODO' as const },
    ];
    const cards: Pick<ProductionCard, 'status' | 'steps'>[] = [
      {
        status: 'OPEN',
        steps: [
          { id: 's1', type: 'edit', status: 'TODO', complexity: 1, assigneeId: 'u1' },
          { id: 's2', type: 'edit', status: 'DONE', complexity: 1, assigneeId: 'u1' },
        ],
      },
    ];
    // MORNING shift is 06:00-14:00 local
    const roster = [{ id: 'r1', userId: 'u1', userName: 'أحمد محمود', departmentId: 'editorial', date: '2026-11-18', shift: 'MORNING' as const }];
    const localMidday = new Date(2026, 10, 18, 10, 0, 0).getTime();
    const map = buildAssigneeLoadMap(tasks, cards, roster, localMidday);

    expect(map.get('u1')).toEqual({ onDuty: true, rostered: true, openTasks: 1, openCardSteps: 1, totalOpen: 2 });
    expect(map.get('u2')).toEqual({ onDuty: false, rostered: false, openTasks: 1, openCardSteps: 0, totalOpen: 1 });

    expect(formatAssigneeOptionLabel({ id: 'u1', fullName: 'أحمد محمود', jobTitle: 'مصور' }, map.get('u1'))).toBe(
      'أحمد محمود — مصور · على الدوام · 2 قيد العمل',
    );
    expect(formatAssigneeOptionLabel({ id: 'u3', fullName: 'سارة علي', jobTitle: 'محررة' }, map.get('u3'))).toBe(
      'سارة علي — محررة · الدوام غير محدد · بلا عمل مفتوح',
    );
  });
});

describe('SavedTaskFilters persistence', () => {
  it('persists and isolates saved task filter views per user', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const def: SavedTaskFilterDefinition = {
      selectedStatus: 'IN_PROGRESS',
      priorityFilter: 'URGENT',
      categoryFilter: 'field',
      period: 'TODAY',
      overdueOnly: true,
      mineOnly: true,
    };
    const view = createSavedTaskFilter('مهامي العاجلة اليوم', def);
    expect(persistSavedTaskFilters('u1', [view], mockStorage)).toBe(true);
    expect(loadSavedTaskFilters('u1', mockStorage)).toHaveLength(1);
    expect(loadSavedTaskFilters('u2', mockStorage)).toEqual([]);
    expect(definitionsEqual(loadSavedTaskFilters('u1', mockStorage)[0].definition, def)).toBe(true);
  });
});

describe('Task-to-Card promotion handoff', () => {
  it('builds a promotion draft with links and hands it off once per user', () => {
    const draft = buildPromotionDraftFromTask({
      id: 'tsk-42',
      title: 'تغطية المؤتمر الاقتصادي',
      description: 'تغطية ميدانية شاملة',
      deliveryNote: 'المقابلة الأولى جاهزة',
      dueDate: '2026-11-20T16:00:00Z',
      priority: 'URGENT',
      deliverables: [
        { id: 'd1', kind: 'link', name: 'مجلد اللقطات', url: 'https://example.com/clips' },
      ],
    });
    expect(draft).toMatchObject({
      sourceTaskId: 'tsk-42',
      title: 'تغطية المؤتمر الاقتصادي',
      priority: 'URGENT',
      kind: 'OPERATIONS',
      dueAt: '2026-11-20T16:00:00Z',
      links: [{ label: 'مجلد اللقطات', url: 'https://example.com/clips' }],
    });
    expect(draft.brief).toContain('تغطية ميدانية شاملة');
    expect(draft.brief).toContain('المقابلة الأولى جاهزة');

    queueTaskPromotion('u1', draft);
    expect(takeTaskPromotion('u2')).toBeUndefined();
    expect(takeTaskPromotion('u1')).toEqual(draft);
    expect(takeTaskPromotion('u1')).toBeUndefined();
  });
});
