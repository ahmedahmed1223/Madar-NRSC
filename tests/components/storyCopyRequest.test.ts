import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { apiService } from '../../src/services/api';
import type { DeptRequest } from '../../src/shared/production';
import type { User } from '../../src/types';
import { RequestsView } from '../../src/views/RequestsView';

const time = '2026-12-22T08:30:00Z';
const operator: User = {
  id: 'recipient', role: 'MEDIA', departmentId: 'montage', department: 'المونتاج', stationId: 'gaza',
  isActive: true, fullName: 'محرّر المونتاج', email: 'recipient@example.test', avatarUrl: '', jobTitle: 'مونتير', createdAt: time,
};
const copy = { bulletinId: 'bulletin', storyId: 'story', revision: 2 };
const request: DeptRequest = {
  id: 'graphic-copy', type: 'MONTAGE', status: 'ACCEPTED', departmentId: 'montage', stationId: 'gaza',
  title: 'تقرير النشرة', details: 'السطر الأول  (Gaza 12)\n\nالسطر الأخير', priority: 'NORMAL',
  assigneeId: operator.id, assigneeName: operator.fullName, requesterId: 'editor', requesterName: 'محرّر النشرة',
  createdAt: time, updatedAt: time, storyCopy: copy,
};

function renderRequest(changes: Partial<DeptRequest> = {}, actor = operator) {
  vi.spyOn(apiService, 'getCurrentUser').mockReturnValue(actor);
  vi.spyOn(apiService, 'getRequests').mockReturnValue([{ ...request, ...changes }]);
  return renderToStaticMarkup(createElement(RequestsView, {
    currentUser: actor, focusId: request.id, onOpenNews: vi.fn(), onOpenEpisode: vi.fn(),
  }));
}

afterEach(() => vi.restoreAllMocks());

it('shows multiline graphic copy and blocks both delivery paths until the assigned operator confirms the updated revision', () => {
  const html = renderRequest({ storyCopy: { ...copy, acknowledgedRevision: 1 } });
  expect(html).toContain('السطر الأول  (Gaza 12)\n\nالسطر الأخير');
  expect(html).toContain('نسخ نص الجرافيك');
  expect(html).toContain('تأكيد استلام النص المحدّث');
  expect(html).not.toContain('تم الإنجاز');
  expect(html).not.toContain('إرفاق مادة وتسليمها');
});

it('requires claim before delivery of an open story request', () => {
  const html = renderRequest({ status: 'OPEN', assigneeId: undefined, assigneeName: undefined });
  expect(html).toContain('استلام الطلب');
  expect(html).not.toContain('تأكيد استلام النص المحدّث');
  expect(html).not.toContain('تم الإنجاز');
  expect(html).not.toContain('إرفاق مادة وتسليمها');
});

it('retains completion and media delivery once the current copy is acknowledged', () => {
  const html = renderRequest({ storyCopy: { ...copy, acknowledgedRevision: 2 } });
  expect(html).not.toContain('تأكيد استلام النص المحدّث');
  expect(html).toContain('تم الإنجاز');
  expect(html).toContain('إرفاق مادة وتسليمها');
});

it('does not let a supervisor confirm or complete on behalf of the actual recipient', () => {
  const supervisor: User = { ...operator, id: 'chief', role: 'SUPER_ADMIN' };
  expect(renderRequest({}, supervisor)).not.toContain('تأكيد استلام النص المحدّث');
  const html = renderRequest({ storyCopy: { ...copy, acknowledgedRevision: 2 } }, supervisor);
  expect(html).not.toContain('تم الإنجاز');
  expect(html).not.toContain('إرفاق مادة وتسليمها');
  expect(html).toContain('نسخ نص الجرافيك');
});

it('keeps ordinary montage requests independent of graphic revisions', () => {
  const html = renderRequest({ status: 'OPEN', storyCopy: undefined, assigneeId: undefined, assigneeName: undefined });
  expect(html).not.toContain('نسخ نص الجرافيك');
  expect(html).toContain('تم الإنجاز');
  expect(html).toContain('إرفاق مادة وتسليمها');
});

it('keeps other-station managers from claiming the copy or rerouting its fixed destination', () => {
  const supervisor: User = { ...operator, id: 'chief', role: 'SUPER_ADMIN', stationId: 'beirut' };
  const html = renderRequest({ status: 'OPEN', assigneeId: undefined, assigneeName: undefined }, supervisor);
  expect(html).not.toMatch(/<button[^>]*>استلام الطلب<\/button>/);
  expect(html).not.toContain('إعادة إسناد الطلب');
});

it('keeps review available for delivery but does not offer an invalid reopen for a cancelled copy', () => {
  const requester = { ...operator, id: request.requesterId };
  const delivered = renderRequest({ status: 'DONE', storyCopy: { ...copy, acknowledgedRevision: 2 } }, requester);
  expect(delivered).toContain('قبول التسليم');
  expect(delivered).toContain('إعادة فتح');
  expect(delivered).toContain('بانتظار المراجعة');
  expect(renderRequest({ status: 'CANCELLED' }, requester)).not.toContain('إعادة فتح');
});
