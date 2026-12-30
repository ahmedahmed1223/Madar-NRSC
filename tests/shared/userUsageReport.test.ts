import { describe, expect, it } from "vitest";
import {
	ALL_USAGE,
	DEFAULT_USAGE_CONFIG,
	summarizeUserUsage,
	type UsageSource,
	type UsageUser,
} from "../../src/shared/userUsageReport";
import { userUsageDocument } from "../../src/services/documents/userUsageDocument";
const user = (
	id: string,
	name: string,
	activityCount: number,
	administrative = false,
): UsageUser => ({
	id,
	name,
	stationId: "gaza",
	departmentId: "edit",
	station: "غزة",
	department: "تحرير",
	enabled: true,
	neverLoggedIn: false,
	loggedIn: true,
	lastLoginInPeriod: "2026-12-03T00:00:00.000Z",
	activeNow: false,
	signedIn: true,
	activityCount,
	activityDays: 1,
	administrative,
});
const data: UsageSource = {
	filters: {
		from: "2026-12-01",
		to: "2026-12-26",
		stationId: ALL_USAGE,
		departmentId: ALL_USAGE,
	},
	generatedAt: "2026-12-26T10:00:00Z",
	currentScope: true,
	zone: "Asia/Gaza",
	stations: [{ id: "gaza", name: "غزة" }],
	departments: [{ id: "edit", name: "تحرير" }],
	loginComplete: true,
	activityComplete: true,
	users: [user("a", "محرر", 4), user("b", "مدير", 100, true)],
};
const work = {
	available: true as const,
	rows: [
		{
			id: "a",
			total: 5,
			counted: 4,
			recorded: 4,
			approved: 1,
			pending: 0,
			returned: 0,
		},
		{
			id: "outside",
			total: 900,
			counted: 900,
			recorded: 900,
			approved: 0,
			pending: 0,
			returned: 0,
		},
	],
};
describe("usage report projection and export", () => {
	it("ranks counted achievements separately and excludes disabled accounts from the login denominator",()=>{
		const scoped={...data,users:[user("a","أحمد",1),user("b","نور",2),{...user("c","متوقف",0),enabled:false},
			{...user("d","بلا دخول",0),loggedIn:false,signedIn:false,neverLoggedIn:true,lastLoginInPeriod:null}]};
		const r=summarizeUserUsage(scoped,{available:true,rows:[
			work.rows[0],{...work.rows[0],id:"b",total:28,counted:1,pending:27},
		]},DEFAULT_USAGE_CONFIG);
		expect(r.counts).toMatchObject({total:4,enabled:3,logged:2,never:1});
		expect(r.loginPercent).toBe(66.7);
		expect(r.workRank.map(row=>row.id)).toEqual(["b","a"]);
		expect(r.countedRank.map(row=>row.id)).toEqual(["a","b"]);
		expect(r.noRecords.map(row=>row.id)).toEqual(["d"]);
	});
	it("restricts totals to the selected accounts, excludes administrators from default rankings, and distinguishes unavailable work", () => {
		const r = summarizeUserUsage(data, work, DEFAULT_USAGE_CONFIG);
		expect(r.counts.total).toBe(2);
		expect(r.workTotals?.total).toBe(5);
		expect(r.activityRank.map((u) => u.name)).toEqual(["محرر"]);
		expect(
			summarizeUserUsage(data, { available: false }, DEFAULT_USAGE_CONFIG)
				.workTotals,
		).toBeNull();
	});
	it("uses the same selected sections and title in document, with limitations intact", () => {
		const doc = userUsageDocument(data, work, {
			...DEFAULT_USAGE_CONFIG,
			title: "تقرير المحطة",
			sections: ["work"],
		});
		expect(doc.title).toBe("تقرير المحطة");
		expect(doc.brand).toBe("madar");
		const serialized = JSON.stringify(doc);
		expect(serialized).toContain("ترتيب سجلات العمل");
		expect(serialized).not.toContain("ترتيب التفاعل مع النظام");
		expect(serialized).not.toContain("outside");
		expect(serialized).toContain("محرر");
		expect(
			userUsageDocument(
				data,
				{ available: false },
				{ ...DEFAULT_USAGE_CONFIG, sections: ["work"] },
			).blocks,
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					t: "paragraph",
					text: expect.stringContaining("غير متاح"),
				}),
			]),
		);
	});
});
