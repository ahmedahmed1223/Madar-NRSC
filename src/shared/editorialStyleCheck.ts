import {
  lintStylebook,
  lintStylebookHtml,
  replaceStylebookFinding,
  type StylebookFinding,
  type StylebookRules,
} from './editorialStylebook';

export interface StyleComplianceViolation {
  term: string;
  replacement?: string;
  index: number;
  label: string;
  finding: StylebookFinding;
}

export interface StyleComplianceReport {
  violations: StyleComplianceViolation[];
  compliant: boolean;
  count: number;
}

export function checkEditorialStyleCompliance(
  text: string,
  stylebook?: StylebookRules,
  html = false,
): StyleComplianceReport {
  if (!text.trim() || !stylebook) {
    return { violations: [], compliant: true, count: 0 };
  }
  const findings = html ? lintStylebookHtml(text, stylebook) : lintStylebook(text, stylebook);
  const violations: StyleComplianceViolation[] = findings.map(finding => ({
    term: finding.original,
    ...(finding.replacement ? { replacement: finding.replacement } : {}),
    index: finding.start,
    label: finding.label,
    finding,
  }));
  return {
    violations,
    compliant: violations.length === 0,
    count: violations.length,
  };
}

export function applyStyleReplacements(text: string, stylebook?: StylebookRules, html = false): string {
  if (!text.trim() || !stylebook) return text;
  if (html) {
    let current = text;
    // Apply one finding at a time from scratch so HTML offsets stay exact.
    for (let guard = 0; guard < 100; guard++) {
      const next = lintStylebookHtml(current, stylebook)[0];
      if (!next) break;
      current = next.apply();
    }
    return current;
  }
  const findings = lintStylebook(text, stylebook);
  if (!findings.length) return text;
  let result = text;
  for (let i = findings.length - 1; i >= 0; i--) {
    result = replaceStylebookFinding(result, findings[i]!);
  }
  return result;
}
