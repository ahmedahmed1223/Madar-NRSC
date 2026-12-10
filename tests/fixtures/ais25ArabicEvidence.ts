import type {
	ClaimEvidenceRelation,
	ClaimComparisonStatus,
} from "../../src/shared/coverageClaimComparison";

export const corpus = "ais25-arabic-v1";
export const claim = "بدأ تشغيل الحافلات التجريبية يوم الثلاثاء.";
export const fareClaim = "أقر المجلس أسعار التذاكر الشهرية.";
export const wirePrefix = "ais25-wire-";
export const articlePrefix = "ais25-article-";

export const sources = {
	support: {
		name: "نشرة مجلس الطرق التجريبية",
		quote: "أكد الإعلان أن التشغيل التجريبي للحافلات بدأ يوم الثلاثاء.",
		publication: "2026-10-20T09:30:00+02:00",
		date: { precision: "instant", value: "2026-10-20T07:30:00.000Z" },
	},
	contradiction: {
		name: "محضر لجنة النقل التجريبية",
		quote:
			"أفاد المحضر أن الحافلات بدأت التشغيل الأربعاء ولم تبدأ يوم الثلاثاء.",
		publication: "2026-10-21",
		date: { precision: "day", value: "2026-10-21" },
	},
	irrelevant: {
		name: "مذكرة الأجور التجريبية",
		quote: "أقر المجلس أسعار التذاكر الشهرية دون الإشارة إلى موعد التشغيل.",
		publication: "2026-10-20",
		date: { precision: "day", value: "2026-10-20" },
	},
	retrieval: {
		name: "موجز الرصد التجريبي",
		quote: "تذكر المادة تجربة الحافلات ولا تحدد متى بدأت.",
		publication: "2026-10-20T08:15:00Z",
		fetchedAt: "2026-10-20T08:15:00Z",
		retrievedAt: { precision: "instant", value: "2026-10-20T08:15:00.000Z" },
	},
	restricted: {
		name: "دائرة السجل المحجوب",
		quote: "علامة اختبار لا تظهر خارج نطاق المحطة الثانية.",
		publication: "2026-10-20",
	},
	deleted: {
		name: "دائرة السجل المحذوف",
		quote: "علامة اختبار لسجل محذوف لا ينبغي الاستشهاد به.",
		publication: "2026-10-20",
	},
} as const;

export type SourceName = keyof typeof sources;
type EditorialEvidence = {
	key: SourceName;
	relation: ClaimEvidenceRelation;
	reason?: string;
};
export const support: EditorialEvidence = {
	key: "support",
	relation: "supports",
	reason: "يذكر المصدر بدء التشغيل في اليوم نفسه.",
};
export const contradiction: EditorialEvidence = {
	key: "contradiction",
	relation: "contradicts",
	reason: "يذكر المصدر يوم الأربعاء وينفي أن البداية كانت الثلاثاء.",
};
export const comparisonCases: Array<{
	case: string;
	claimText?: string;
	expected: ClaimComparisonStatus;
	evidence: EditorialEvidence[];
}> = [
	{
		case: "supports-reviewed-claim",
		expected: "supported",
		evidence: [support],
	},
	{
		case: "the-same-source-can-support-a-different-claim",
		claimText: fareClaim,
		expected: "supported",
		evidence: [
			{
				key: "irrelevant",
				relation: "supports",
				reason: "تصف الإفادة إقرار الأسعار الشهرية مباشرة.",
			},
		],
	},
	{
		case: "conflicting-dated-reports",
		expected: "conflicting",
		evidence: [support, contradiction],
	},
	{
		case: "irrelevant-source-does-not-settle",
		expected: "needs-verification",
		evidence: [{ key: "irrelevant", relation: "unclear" }],
	},
	{
		case: "retrieval-time-is-not-publication",
		expected: "needs-verification",
		evidence: [{ key: "retrieval", relation: "unclear" }],
	},
	{ case: "no-evidence", expected: "insufficient", evidence: [] },
];
