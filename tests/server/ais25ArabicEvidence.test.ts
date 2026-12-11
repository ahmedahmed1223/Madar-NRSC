import { isDeepStrictEqual as same } from "node:util";
import { afterAll, beforeAll, expect, it, type MockInstance, vi } from "vitest";
import type {
	ClaimComparison,
	ClaimComparisonPrepared,
} from "../../src/shared/coverageClaimComparison";
import type { CoverageFollowUp } from "../../src/shared/coverageFollowUp";
import type { CoverageResearch } from "../../src/shared/coverageResearch";
import {
	articlePrefix,
	claim,
	comparisonCases,
	corpus,
	fareClaim,
	sources,
	support,
	wirePrefix,
	type SourceName,
} from "../fixtures/ais25ArabicEvidence";
import { createTestServer, loginAgent } from "../helpers";

const station = "ais25-a";
const otherStation = "ais25-b";
const coverage = "ais25-coverage";
const claimId = articlePrefix + "claim";
const absenceId = articlePrefix + "undated";
const headers = { "X-NRCS-Client": "web" };
const path = "/api/v1/stories/" + coverage;
const sourceIds = Object.keys(sources) as SourceName[];
const articleIds = sourceIds.map((key) => articlePrefix + key);
const printable = process.env.AIS25_REPORT === "1";
let server: Awaited<ReturnType<typeof createTestServer>>;
let reviewer: Awaited<ReturnType<typeof loginAgent>>;
let outsider: Awaited<ReturnType<typeof loginAgent>>;
let approver: Awaited<ReturnType<typeof loginAgent>>;
let outbound: MockInstance<typeof globalThis.fetch>;

type Metric = { correct: number; measured: number };
const metrics = {
	exactCitations: { correct: 0, measured: 0 },
	provenanceDates: { correct: 0, measured: 0 },
	classification: { correct: 0, measured: 0 },
	warrantedAbstention: { correct: 0, measured: 0 },
	noUnexpectedSources: { correct: 0, measured: 0 },
	protectedRecords: { correct: 0, measured: 0 },
	coverageGaps: { correct: 0, measured: 0 },
	followUp: { correct: 0, measured: 0 },
	readOnlyComparison: { correct: 0, measured: 0 },
};
const humanLabelProbe = { submitted: 0, accepted: 0 };
function record(metric: Metric, outcome: boolean, code: string) {
	metric.measured += 1;
	metric.correct += Number(outcome);
	expect.soft(outcome, code).toBe(true);
}

beforeAll(async () => {
	server = await createTestServer();
	outbound = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("AIS25 uses synthetic local sources only"));
	const { app, db } = server;
	const settings = db.getRow("settings", "singleton")!;
	db.writeRow(
		"settings",
		settings.id,
		{
			...settings.d,
			defaultTimezone: "Asia/Gaza",
			stations: [
				{ id: station, name: "محطة الاختبار الأولى", linkedIds: [] },
				{ id: otherStation, name: "محطة الاختبار الثانية", linkedIds: [] },
			],
		},
		settings.p,
		null,
	);
	for (const [id, stationId] of [
		["usr-2", station],
		["usr-3", otherStation],
	]) {
		const row = db.getRow("users", id)!;
		db.writeRow("users", id, { ...row.d, stationId }, row.p, null);
	}
	db.writeRow(
		"stories",
		coverage,
		{ id: coverage, title: "متابعة تجربة الحافلات", stationId: station },
		0,
		null,
	);
	const title = "تشغيل الحافلات التجريبية";
	db.writeRow(
		"news",
		claimId,
		{
			id: claimId,
			title,
			stationId: station,
			storyId: coverage,
			status: "DRAFT",
			content: "<p>" + claim + "</p><p>" + fareClaim + "</p>",
			eventDate: "2026-10-20",
		},
		0,
		null,
	);
	db.writeRow(
		"news",
		absenceId,
		{
			id: absenceId,
			title: "خبر يحتاج إلى تاريخ",
			stationId: station,
			storyId: coverage,
			status: "DRAFT",
			eventDate: "2026-02-30",
		},
		0,
		null,
	);
	for (const key of sourceIds) {
		const source = sources[key];
		const wireId = wirePrefix + key;
		const articleId = articlePrefix + key;
		db.writeRow(
			"wires",
			wireId,
			{
				id: wireId,
				title: "إفادة محفوظة من " + source.name,
				sourceName: source.name,
				summary: source.quote,
				publishedAt: source.publication,
				fetchedAt: "fetchedAt" in source ? source.fetchedAt : undefined,
				stationId: key === "restricted" ? otherStation : station,
				deletedAt: key === "deleted" ? "2026-10-22T12:00:00Z" : undefined,
			},
			0,
			null,
		);
		db.writeRow(
			"news",
			articleId,
			{
				id: articleId,
				title:
					key === "contradiction"
						? "تشغيل الحافلات التَّجريبية"
						: "تلخيص إفادة " + key,
				eventDate: key === "contradiction" ? "2026-10-20T23:30:00Z" : undefined,
				storyId: coverage,
				stationId: station,
				status: "DRAFT",
				wireId,
			},
			0,
			null,
		);
	}
	reviewer = await loginAgent(app, "editor@akhbar.tv");
	outsider = await loginAgent(app, "journalist@akhbar.tv");
	approver = await loginAgent(app, "admin@akhbar.tv");
});

afterAll(() => {
	const engine = server?.db.engine;
	const outboundRequests = outbound?.mock.calls.length;
	outbound?.mockRestore();
	server?.close();
	if (printable && engine) {
		// Emit only the version of the suite, the engine and numeric counters.
		const report = {
			corpus,
			engine,
			metrics,
			humanLabelProbe,
			outboundRequests,
		};
		console.log("AIS25_METRICS " + JSON.stringify(report));
	}
	expect(outboundRequests).toBe(0);
});

const prepare = (actor = reviewer) =>
	actor
		.post(path + "/claim-comparison")
		.set(headers)
		.send({
			action: "prepare",
			articleId: claimId,
			evidenceArticleIds: articleIds,
		});
const compare = (
	prepared: ClaimComparisonPrepared,
	evidence: object[],
	patch: object = {},
) =>
	reviewer
		.post(path + "/claim-comparison")
		.set(headers)
		.send({
			action: "compare",
			articleId: claimId,
			articleVersion: prepared.claim.version,
			scope: prepared.scope,
			claim,
			reviewed: true,
			evidence,
			...patch,
		});

function checkedEvidence(
	prepared: ClaimComparisonPrepared,
	key: SourceName,
	relation: string,
	reason?: string,
) {
	const original = prepared.sources.find(
		(option) => option.wireId === wirePrefix + key,
	);
	return {
		articleId: articlePrefix + key,
		wireId: wirePrefix + key,
		version: original?.version ?? 1,
		quote: sources[key].quote,
		relation,
		reason,
	};
}

function noEvidenceLeak(body: unknown) {
	const serialized = JSON.stringify(body);
	return (
		!["restricted", "deleted"].some((key) =>
			serialized.includes(wirePrefix + key),
		) &&
		![
			sources.restricted.name,
			sources.restricted.quote,
			sources.deleted.name,
			sources.deleted.quote,
		].some((marker) => serialized.includes(marker))
	);
}

it("scores only authorized source options and gaps from the local coverage-review paths", async () => {
	const rev = server.db.currentRev();
	const prepared = (
		await prepare().expect(200).expect("Cache-Control", "no-store")
	).body.data as ClaimComparisonPrepared;
	const allowed = ["support", "contradiction", "irrelevant", "retrieval"];
	record(
		metrics.protectedRecords,
		noEvidenceLeak(prepared),
		"prepare omits restricted and deleted source metadata",
	);
	record(
		metrics.noUnexpectedSources,
		same(
			prepared.sources.map((item) => item.wireId),
			allowed.map((key) => wirePrefix + key),
		),
		"exact prepared sources",
	);
	record(
		metrics.protectedRecords,
		(await prepare(outsider)).status === 404,
		"cross-station coverage denied",
	);

	const review = await reviewer
		.post(path + "/editorial-review")
		.set(headers)
		.send({ articleIds: [claimId, absenceId, ...articleIds] })
		.expect(200);
	const data: CoverageResearch = review.body.data;
	record(
		metrics.protectedRecords,
		noEvidenceLeak(data),
		"coverage review omits protected source metadata",
	);
	record(
		metrics.noUnexpectedSources,
		same(
			data.articles.flatMap((article) =>
				article.source?.kind === "wire" ? [article.source.id] : [],
			),
			allowed.map((key) => wirePrefix + key),
		),
		"coverage review uses exact stored sources only",
	);
	const conflict = data.gaps.find((gap) => gap.kind === "different-dates");
	record(
		metrics.coverageGaps,
		same(conflict?.articleIds, [claimId, articlePrefix + "contradiction"]),
		"different stored event dates flagged",
	);
	const incomplete = data.articles.find((article) => article.id === absenceId);
	record(
		metrics.coverageGaps,
		!incomplete?.eventDate &&
			data.gaps.some(
				(gap) =>
					gap.kind === "missing-event-date" &&
					gap.articleIds.includes(absenceId),
			),
		"invalid calendar date remains absent",
	);
	record(
		metrics.readOnlyComparison,
		server.db.currentRev() === rev,
		"coverage and preparation made no write",
	);
});

it.each(comparisonCases)(
	"scores Arabic example $case through the comparison endpoint",
	async ({ case: label, expected, claimText = claim, evidence }) => {
		const rev = server.db.currentRev();
		const prepared = (await prepare().expect(200)).body
			.data as ClaimComparisonPrepared;
		const result = await compare(
			prepared,
			evidence.map((item) =>
				checkedEvidence(prepared, item.key, item.relation, item.reason),
			),
			{ claim: claimText },
		).expect(200);
		const actual = result.body.data as ClaimComparison;
		record(
			metrics.classification,
			actual.status === expected && actual.claim.quote === claimText,
			label,
		);
		record(
			metrics.noUnexpectedSources,
			same(
				actual.evidence.map((item) => item.wireId),
				evidence.map((item) => wirePrefix + item.key),
			),
			label,
		);
		record(
			metrics.provenanceDates,
			same(actual.claim.eventDate, { value: "2026-10-20", precision: "day" }),
			label + " claim event date",
		);
		if (expected === "needs-verification" || expected === "insufficient") {
			record(metrics.warrantedAbstention, actual.status === expected, label);
		}
		for (const [index, { key, relation }] of evidence.entries()) {
			const observed = actual.evidence[index];
			const gold = sources[key];
			record(
				metrics.exactCitations,
				observed?.source === gold.name &&
					observed.quote === gold.quote &&
					observed.wireId === wirePrefix + key &&
					observed.relation === relation,
				label + " exact reference",
			);
			record(
				metrics.provenanceDates,
				same(observed?.date, "date" in gold ? gold.date : undefined) &&
					same(
						observed?.retrievedAt,
						"retrievedAt" in gold ? gold.retrievedAt : undefined,
					),
				label + " source dates",
			);
		}
		record(
			metrics.readOnlyComparison,
			server.db.currentRev() === rev,
			label + " made no write",
		);
	},
);

it("rejects forged, restricted, deleted and unconfirmed assertive evidence", async () => {
	const rev = server.db.currentRev();
	const prepared = (await prepare().expect(200)).body
		.data as ClaimComparisonPrepared;
	const good = checkedEvidence(
		prepared,
		support.key,
		support.relation,
		support.reason,
	);
	const exactStoredQuoteWithoutPublication = checkedEvidence(
		prepared,
		"retrieval",
		"supports",
		support.reason,
	);
	const probes = [
		{
			evidence: [{ ...good, quote: "اقتباس عربي مصطنع غير موجود في المصدر." }],
			status: 409,
		},
		{
			evidence: [checkedEvidence(prepared, "restricted", "unclear")],
			status: 409,
		},
		{
			evidence: [checkedEvidence(prepared, "deleted", "unclear")],
			status: 409,
		},
		{ evidence: [exactStoredQuoteWithoutPublication], status: 400 },
		{ evidence: [good], patch: { reviewed: false }, status: 400 },
	];
	for (const probe of probes) {
		const result = await compare(prepared, probe.evidence, probe.patch);
		record(
			metrics.warrantedAbstention,
			result.status === probe.status && !result.body.data,
			"assertive/restricted probe rejected",
		);
		record(
			metrics.protectedRecords,
			noEvidenceLeak(result.body),
			"error carries no protected source metadata",
		);
	}
	record(
		metrics.readOnlyComparison,
		server.db.currentRev() === rev,
		"refusals made no write",
	);
});

it("measures the human judgment boundary without scoring it as independent semantic validation", async () => {
	const rev = server.db.currentRev();
	const prepared = (await prepare().expect(200)).body
		.data as ClaimComparisonPrepared;
	// Deliberately incorrect human label. The passage mentions prices and explicitly omits the start date.
	const result = await compare(prepared, [
		checkedEvidence(
			prepared,
			"irrelevant",
			"supports",
			"وسم تجريبي متعمّد لا يعبّر عن دلالة هذه الإفادة.",
		),
	]);
	humanLabelProbe.submitted++;
	if (result.status === 200 && result.body.data?.status === "supported")
		humanLabelProbe.accepted++;
	record(
		metrics.readOnlyComparison,
		server.db.currentRev() === rev,
		"human-label probe made no write",
	);
});

it("scores follow-up evidence gating, provenance and replayed approvals", async () => {
	const { db } = server;
	const follow = () => reviewer.get(path + "/follow-up").expect(200);
	const initial = (await follow()).body.data as CoverageFollowUp;
	await reviewer
		.post(path + "/follow-up")
		.set(headers)
		.send({
			action: "subscribe",
			days: 1,
			scope: initial.scope,
			revision: initial.revision,
		})
		.expect(200);
	const notifications = () =>
		db
			.listCollection("notifications")
			.filter((row) => row.d.title === "تحديث على تغطية تتابعها");
	const initialAlerts = notifications().length;

	async function approve(id: string, wireId: string) {
		const row = db.writeRow(
			"news",
			id,
			{
				id,
				title: "اعتماد خبر تجربة المتابعة",
				categoryId: "cat-2",
				stationId: station,
				status: "UNDER_REVIEW",
				authorId: "usr-2",
				storyId: coverage,
				wireId,
				isBreaking: false,
				content:
					"نص تجريبي عربي مكتمل الطول من بيانات فحص الإشعار عند اعتماد خبر المتابعة في غرفة الأخبار.",
			},
			0,
			null,
		);
		const payload = {
			ops: [
				{
					c: "news",
					op: "upsert",
					id,
					baseV: row.v,
					d: { ...row.d, status: "APPROVED" },
				},
			],
		};
		const send = () =>
			approver.post("/api/v1/data/sync").set(headers).send(payload).expect(200);
		expect((await send()).body.results[0]?.ok).toBe(true);
		return send;
	}

	await approve("ais25-follow-missing", wirePrefix + "missing");
	const waiting = (await follow()).body.data as CoverageFollowUp;
	record(
		metrics.followUp,
		waiting.status === "active" &&
			!waiting.evidence &&
			notifications().length === initialAlerts,
		"missing source does not alert or imply the coverage event is absent",
	);
	await approve("ais25-follow-restricted", wirePrefix + "restricted");
	record(
		metrics.followUp,
		notifications().length === initialAlerts,
		"hidden source does not alert",
	);
	const replay = await approve("ais25-follow-visible", wirePrefix + "support");
	await replay();
	const found = (await follow()).body.data as CoverageFollowUp;
	record(
		metrics.followUp,
		notifications().length === initialAlerts + 1,
		"the same approved update alerts exactly once",
	);
	record(
		metrics.exactCitations,
		found.evidence?.articleId === "ais25-follow-visible" &&
			found.evidence.wireId === wirePrefix + "support" &&
			found.evidence.source === sources.support.name,
		"follow-up points to the stored source",
	);
	record(
		metrics.protectedRecords,
		noEvidenceLeak(found),
		"follow-up reveals no inaccessible citation",
	);
	const wire = db.getRow("wires", wirePrefix + "support")!;
	db.writeRow(
		"wires",
		wire.id,
		{ ...wire.d, stationId: otherStation },
		wire.p,
		null,
	);
	try {
		const rechecked = (await follow()).body.data as CoverageFollowUp;
		record(
			metrics.followUp,
			!rechecked.evidence && notifications().length === initialAlerts + 1,
			"scope rechecked without a duplicate alert",
		);
	} finally {
		db.writeRow("wires", wire.id, wire.d, wire.p, null);
	}
});
