import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SearchableSelect, filterSelectOptions } from '../../src/components/common/SearchableSelect';
import { cardKindOptions } from '../../src/shared/productionCards';

const options = [
  { value: '', label: 'اختر المحطة', fixed: true },
  { value: 'selected', label: 'محطة بيروت' },
  { value: 'match', label: 'المحطَّة الرئيسيّة', keywords: 'Gaza' },
  { value: 'other', label: 'محطة إسطنبول' },
  { value: 'disabled', label: 'محطّة غزّة مؤرشفة', disabled: true },
];

it('searches assignment types and keeps retired kinds in filters and on existing assignments only', () => {
  const kinds = [{ id: 'field', name: 'تَغطية ميدانية' }, { id: 'local', name: 'تغطية محلية', archived: true }];
  const search = (choices: ReturnType<typeof cardKindOptions>) =>
    filterSelectOptions(choices, 'تغطيه', 'NEWS').options.map(option => option.value);
  expect(search(cardKindOptions(kinds))).toEqual(['NEWS', 'field']);
  expect(search(cardKindOptions(kinds, 'local'))).toEqual(['NEWS', 'field', 'local']);
  expect(search(cardKindOptions(kinds, undefined, true))).toEqual(['NEWS', 'field', 'local']);
});

it('keeps fixed and eligible current options while finding authorized selectable Arabic alternatives', () => {
  const result = filterSelectOptions(options, 'الرئيسيه', 'selected');
  expect(result.options.map(item => item.value)).toEqual(['', 'selected', 'match']);
  expect(result.hasMatchingChoice).toBe(true);
  expect(filterSelectOptions(options, 'GAZA', 'selected').options.map(item => item.value)).toEqual(['', 'selected', 'match']);
});

it('reports no selectable matches without creating values or suppressing the authorized current choice', () => {
  expect(filterSelectOptions(options, 'غزة', 'selected')).toEqual({
    options: options.slice(0, 2), hasMatchingChoice: false,
  });
  expect(filterSelectOptions(options, 'غزة', 'unknown-id').options).toEqual(options.slice(0, 1));
  expect(filterSelectOptions(options, '', 'selected').options).toEqual(options);
});

it('renders independent search and native select, with the original id/name/validation and no search in read-only mode', () => {
  const props = { id: 'station', name: 'stationId', required: true, 'aria-invalid': true, label: 'المحطة', value: 'selected', options, onChange: () => {} };
  const html = renderToStaticMarkup(createElement(SearchableSelect, props));
  expect(html).toContain('aria-label="بحث: المحطة"');
  expect(html).toContain('<select id="station" name="stationId" required="" aria-invalid="true"');
  expect(html).toContain('<option value="selected" selected="">');
  expect(html).not.toContain('name="بحث');
  const readOnly = renderToStaticMarkup(createElement(SearchableSelect, { ...props, disabled: true }));
  expect(readOnly).not.toContain('type="search"');
  expect(readOnly).toContain('disabled=""');
});
