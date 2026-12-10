import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
	loadAqAdminDraft,
	normalizeAqLinkOrigin,
	saveAqAdminDraft,
} from "../../src/server/aqTasksAdminConfig";
import { NewsroomDatabase } from "../../src/server/db";

it("normalizes only a plain HTTPS DNS origin, without guessing or fetching any domain", () => {
	expect(normalizeAqLinkOrigin("HTTPS://News.Example:443/")).toBe(
		"https://news.example",
	);
	expect(normalizeAqLinkOrigin("https://training.example:8443")).toBe(
		"https://training.example:8443",
	);
	expect(normalizeAqLinkOrigin("https://مثال.شبكة")).toMatch(/^https:\/\/xn--/);
	for (const candidate of [
		null,
		"https://localhost",
		"https://127.0.0.1",
		"https://[::1]",
		"http://news.example",
		"https://user@news.example",
		"https://@news.example",
		"https://news.example?",
		"https://news.example#",
		"https://news.example/x",
		"https://news.example/.",
		"https://news.example/%2e",
		"https://news.example//",
		"https://news.example\\",
		"https://news.example\n",
		" https://news.example",
		"https://%6eews.example",
		"https://news.example.",
		"https:///news.example",
	]) {
		expect(normalizeAqLinkOrigin(candidate), String(candidate)).toBeUndefined();
	}
});

function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "madar-aq-settings-"));
	let db = new NewsroomDatabase(dir);
	db.writeRow(
		"settings",
		"singleton",
		{
			stations: [
				{ id: "headquarters", name: "المقر", isMain: true },
				{ id: "istanbul", name: "إسطنبول", linkedIds: [] },
				{ id: "another", name: "جهة أخرى", linkedIds: [] },
			],
		},
		0,
		null,
	);
	const add = (id: string, role: string, stationId: string) => {
		db.writeRow(
			"users",
			id,
			{ id, fullName: id, role, stationId, isActive: true },
			0,
			null,
		);
		db.createSession("session-" + id, id, 60_000, undefined, undefined);
		return { userId: id, sessionId: "session-" + id };
	};
	const admin = add("training-admin", "SUPER_ADMIN", "istanbul");
	const other = add("another-admin", "SUPER_ADMIN", "another");
	const viewer = add("training-editor", "JOURNALIST", "istanbul");
	return {
		db,
		admin,
		other,
		viewer,
		reopen: () => {
			db.close();
			db = new NewsroomDatabase(dir);
			return db;
		},
		close: () => {
			db.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
const create = {
	revision: 0,
	stationId: "istanbul",
	connectionId: "aq-istanbul",
	origin: "https://aq-training.example/",
};

it("persists only a revisioned draft and transaction audit after restart; never touches a receipt or runtime flag", () => {
	const f = fixture();
	try {
		expect(loadAqAdminDraft(f.db, f.admin, "istanbul")).toBeNull();
		f.db.setMeta("aq-tasks.phase1.fixture", "inert-trusted-receipt-fixture");
		const initial = saveAqAdminDraft(f.db, f.admin, create);
		expect(initial).toMatchObject({
			state: "draft",
			...create,
			origin: "https://aq-training.example",
			revision: 1,
		});
		const unrelated = f.db.listMetadataWithPrefix("aq-tasks.phase1.");
		const after = f.reopen();
		expect(loadAqAdminDraft(after, f.admin, "istanbul")).toEqual(initial);
		expect(() => saveAqAdminDraft(after, f.admin, create)).toThrow(
			"aq_config_conflict",
		);
		const changed = saveAqAdminDraft(after, f.admin, {
			...create,
			revision: 1,
			origin: "https://new.example",
		});
		expect(changed).toMatchObject({
			revision: 2,
			state: "draft",
			origin: "https://new.example",
		});
		expect(
			saveAqAdminDraft(after, f.admin, {
				...create,
				revision: 2,
				origin: "https://new.example/",
			}),
		).toEqual(changed);
		for (const forbidden of [
			{ ...create, revision: 2, connectionId: "replacement" },
			{ ...create, revision: 2, origin: "https://new.example", enabled: true },
			{
				...create,
				revision: 2,
				origin: "https://new.example",
				publicKey: "irrelevant",
			},
		])
			expect(() => saveAqAdminDraft(after, f.admin, forbidden)).toThrow();
		expect(after.listMetadataWithPrefix("aq-tasks.phase1.")).toEqual(unrelated);
		expect(after.listCollection("workLogEntries")).toEqual([]);
		const audit = after.listCollection("auditLogs");
		expect(audit).toHaveLength(2);
		expect(
			audit.every(
				(entry) =>
					entry.d.userId === f.admin.userId &&
					entry.d.targetId === create.stationId,
			),
		).toBe(true);
		expect(JSON.stringify(audit)).not.toContain("https://");
	} finally {
		f.close();
	}
});

it("denies unauthorized station, ordinary employee, spoofed session and revoked principal before returning revision state", () => {
	const f = fixture();
	try {
		const initial = saveAqAdminDraft(f.db, f.admin, create);
		for (const actor of [
			f.other,
			f.viewer,
			{ ...f.admin, sessionId: f.other.sessionId },
		]) {
			expect(() => loadAqAdminDraft(f.db, actor, "istanbul")).toThrow(
				"aq_config_forbidden",
			);
			expect(() =>
				saveAqAdminDraft(f.db, actor, { ...create, revision: 1 }),
			).toThrow("aq_config_forbidden");
		}
		expect(loadAqAdminDraft(f.db, f.other, "another")).toBeNull();
		expect(() =>
			saveAqAdminDraft(f.db, f.other, {
				...create,
				stationId: "another",
				revision: 0,
			}),
		).toThrow("aq_config_forbidden");
		const user = f.db.getRow("users", f.admin.userId)!;
		f.db.writeRow(
			"users",
			f.admin.userId,
			{ ...user.d, role: "JOURNALIST" },
			0,
			null,
		);
		expect(() =>
			saveAqAdminDraft(f.db, f.admin, { ...create, revision: 1 }),
		).toThrow("aq_config_forbidden");
		expect(f.db.listCollection("auditLogs")).toHaveLength(1);
		expect(initial.revision).toBe(1);
	} finally {
		f.close();
	}
});

it("rolls back a draft creation if the audit insert fails", () => {
	const f = fixture();
	try {
		const write = f.db.writeRow.bind(f.db);
		const stop = vi.spyOn(f.db, "writeRow").mockImplementation((...args) => {
			if (args[0] === "auditLogs") throw new Error("synthetic audit failure");
			return write(...args);
		});
		expect(() => saveAqAdminDraft(f.db, f.admin, create)).toThrow(
			"synthetic audit failure",
		);
		stop.mockRestore();
		expect(loadAqAdminDraft(f.db, f.admin, "istanbul")).toBeNull();
		expect(f.db.listCollection("auditLogs")).toEqual([]);
		expect(saveAqAdminDraft(f.db, f.admin, create).revision).toBe(1);
	} finally {
		f.close();
	}
});
