import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkspaceAiInsertionReview, workspaceAiInsertionParagraphs, workspaceAiInsertionValue,
} from '../../src/components/editor/WorkspaceAiInsertionReview';

describe('reviewed workspace AI insertion', () => {
  it('splits bounded plain text into selectable paragraphs', () => {
    expect(workspaceAiInsertionParagraphs('فقرة أولى\n\nفقرة ثانية')).toEqual(['فقرة أولى', 'فقرة ثانية']);
    expect(workspaceAiInsertionParagraphs('  \n\n ')).toBeNull();
    expect(workspaceAiInsertionParagraphs('نص'.repeat(12_001))).toBeNull();
    expect(workspaceAiInsertionParagraphs(Array.from({ length: 21 }, (_, i) => `ف${i}`).join('\n\n'))).toBeNull();
  });

  it('appends to the chosen field and safely escapes plain text for rich content', () => {
    expect(workspaceAiInsertionValue('summary', 'مقدمة حالية', ['فقرة جديدة'])).toBe('مقدمة حالية\n\nفقرة جديدة');
    expect(workspaceAiInsertionValue('content', '<p>نص قائم</p>', ['<script>alert(1)</script>'])).toBe(
      '<p>نص قائم</p><p><br></p><p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    );
  });

  it('renders before/after comparison, paragraph choices, target, and explicit apply', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspaceAiInsertionReview, {
      isOpen: true, original: { summary: 'ملخص قائم', content: '<p>متن قائم</p>' }, text: 'مقترح أول\n\nمقترح ثان',
      canApply: () => true, onClose: vi.fn(), onApply: vi.fn(() => true),
    }));
    expect(html).toContain('مقارنة النص قبل وبعد');
    expect(html).toContain('اختيار الفقرة 1');
    expect(html).toContain('اختيار الفقرة 2');
    expect(html).toContain('موضع الإضافة');
    expect(html).toContain('إدراج المحدد في المسودة');
    expect(html).toContain('دون حفظ أو إرسال أو نشر');
  });

  it('blocks apply when the editor lock or current editing scope is unavailable', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspaceAiInsertionReview, {
      isOpen: true, original: { summary: '', content: '' }, text: 'مقترح', canApply: () => false,
      onClose: vi.fn(), onApply: vi.fn(() => false),
    }));
    expect(html).toContain('تعذّر التحقق من قفل التحرير');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>إدراج المحدد في المسودة/);
  });
});
