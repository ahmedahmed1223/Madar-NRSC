import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HrEmpty } from '../../src/components/hr/hrUi';

describe('HR contextual empty states',()=>{
  it('explains missing data rather than inventing a zero or unauthorized action',()=>{
    const html=renderToStaticMarkup(createElement(HrEmpty,{title:'الرصيد غير مهيأ',children:'راجع سياسة الإجازات.'}));
    expect(html).toContain('الرصيد غير مهيأ');
    expect(html).toContain('راجع سياسة الإجازات.');
    expect(html).not.toContain('<button');
  });
  it('renders only the explicit navigation action supplied by the authorized parent',()=>{
    const html=renderToStaticMarkup(createElement(HrEmpty,{title:'لا توجد سجلات',action:createElement('button',{type:'button'},'عرض سياسة الإجازات'),children:'اختر فترة أخرى.'}));
    expect(html).toContain('عرض سياسة الإجازات');
    expect(html).toContain('اختر فترة أخرى.');
    expect(html).not.toContain('حفظ');
  });
});
