import { expect, it, vi } from "vitest";
import { observeWorkspaceAssistantInvalidation } from "../../src/services/workspaceAssistant";

it("keeps only static help on a confirmed ordinary delta, never facts or unverified access", () => {
	let receive!: Parameters<Parameters<typeof observeWorkspaceAssistantInvalidation>[0]>[0];
	const invalidate=vi.fn();
	let guide=true;
	observeWorkspaceAssistantInvalidation(handler=>{receive=handler;return ()=>{};},invalidate,()=>guide);
	receive({type:'server-revision',sameAccess:true});
	expect(invalidate).not.toHaveBeenCalled();
	receive({type:'server-revision',sameAccess:false});
	receive({type:'server-revision'});
	receive({type:'sync-status',pending:0,online:false,browserOnline:false});
	guide=false;
	receive({type:'server-revision',sameAccess:true});
	expect(invalidate).toHaveBeenCalledTimes(4);
});

it("invalidates shown and in-flight assistant facts on changes, lost connection or workspace swaps only", () => {
	let listener: Parameters<
		Parameters<typeof observeWorkspaceAssistantInvalidation>[0]
	>[0];
	const unsub = vi.fn();
	const invalidate = vi.fn();
	const stop = observeWorkspaceAssistantInvalidation((callback) => {
		listener = callback;
		return unsub;
	}, invalidate);
	listener!({
		type: "sync-status",
		pending: 0,
		online: true,
		browserOnline: true,
	});
	listener!({ type: "data-changed", collections: ["tasks"], remote: false });
	expect(invalidate).not.toHaveBeenCalled();
	listener!({ type: "server-revision" });
	listener!({
		type: "sync-status",
		pending: 0,
		online: false,
		browserOnline: true,
	});
	listener!({
		type: "sync-status",
		pending: 0,
		online: false,
		browserOnline: false,
	});
	listener!({ type: "storage-warning", message: "different workspace" });
	expect(invalidate).toHaveBeenCalledTimes(4);
	stop();
	expect(unsub).toHaveBeenCalledOnce();
});

it("declines a response from another database and a delayed result after the account switches", async () => {
	const { askWorkspaceAssistant } = await import(
		"../../src/services/workspaceAssistant"
	);
	const { authClient } = await import("../../src/services/authClient");
	const { dataStore } = await import("../../src/services/dataStore");
	const session = vi
		.spyOn(authClient, "getSession")
		.mockReturnValue({ user: { id: "reader" } } as ReturnType<
			typeof authClient.getSession
		>);
	vi.spyOn(dataStore, "workspaceDatabase").mockReturnValue("current-db");
	vi.spyOn(dataStore, "syncState").mockReturnValue({
		pending: 0,
		online: true,
		browserOnline: true,
		retryAt: null,
	});
	const result = (dbId: string) =>
		Response.json({
			scope: { userId: "reader", dbId },
			data: { kind: "unsupported" },
		});
	const fetch = vi
		.fn()
		.mockImplementationOnce(async () => result("other-db"))
		.mockImplementationOnce(async () => {
			session.mockReturnValue({ user: { id: "another" } } as ReturnType<
				typeof authClient.getSession
			>);
			return result("current-db");
		});
	vi.stubGlobal("fetch", fetch);
	try {
		const request = () =>
			askWorkspaceAssistant("مهامي اليوم", {}, new AbortController().signal);
		await expect(request()).rejects.toMatchObject({
			code: "ASSISTANT_SCOPE_CHANGED",
		});
		await expect(request()).rejects.toMatchObject({
			code: "ASSISTANT_SCOPE_CHANGED",
		});
		const headers = fetch.mock.calls[0]?.[1]?.headers as Headers;
		expect(headers.get("X-NRCS-Assistant-Actor")).toBe("reader");
		expect(headers.get("X-NRCS-Assistant-Database")).toBe("current-db");
	} finally {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	}
});
