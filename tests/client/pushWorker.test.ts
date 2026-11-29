import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
function worker() {
	const handlers: Record<string, (event: any) => void> = {};
	const showNotification = vi.fn().mockResolvedValue(undefined);
	const openWindow = vi.fn().mockResolvedValue(undefined);
	runInNewContext(
		readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"),
		{
			URL,
			self: {
				addEventListener: (name: string, callback: any) => {
					handlers[name] = callback;
				},
				location: { origin: "https://madar.test" },
				registration: { showNotification },
				clients: { matchAll: async () => [], openWindow },
			},
		},
	);
	return { handlers, showNotification, openWindow };
}
describe("notification navigation", () => {
	it.each([
		"//outside.test/path",
		"/\\outside.test/path",
		"https://outside.test/path",
	])("contains an untrusted push path %s", async (url) => {
		const w = worker();
		let pending: Promise<any> | undefined;
		w.handlers.push({
			data: { json: () => ({ url }) },
			waitUntil: (promise: Promise<any>) => {
				pending = promise;
			},
		});
		await pending;
		expect(w.showNotification.mock.calls[0][1].data.url).toBe("/");
	});
	it("opens the exact internal conversation path", async () => {
		const w = worker();
		let pending: Promise<any> | undefined;
		w.handlers.notificationclick({
			notification: { close: vi.fn(), data: { url: "/messages/grp%3Acnv-1" } },
			waitUntil: (promise: Promise<any>) => {
				pending = promise;
			},
		});
		await pending;
		expect(w.openWindow).toHaveBeenCalledWith(
			"https://madar.test/messages/grp%3Acnv-1",
		);
	});
	it("also validates notification clicks from older workers", async () => {
		const w = worker();
		let pending: Promise<any> | undefined;
		w.handlers.notificationclick({
			notification: { close: vi.fn(), data: { url: "//outside.test/path" } },
			waitUntil: (promise: Promise<any>) => {
				pending = promise;
			},
		});
		await pending;
		expect(w.openWindow).toHaveBeenCalledWith("https://madar.test/");
	});
});
