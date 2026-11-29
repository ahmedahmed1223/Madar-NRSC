import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/services/api", () => ({
	apiService: {
		savePushSubscription: vi.fn(),
		removePushSubscription: vi.fn(),
	},
}));
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});
function browser(register: any, ready: any) {
	vi.stubGlobal("window", {
		isSecureContext: true,
		PushManager: class {},
		Notification: class {},
	});
	vi.stubGlobal("navigator", { serviceWorker: { register, ready } });
}
describe("push activation", () => {
	it("retries registration after a transient failure", async () => {
		const reg = { active: {} };
		const register = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue(reg);
		browser(register, Promise.resolve(reg));
		const { registerServiceWorker } = await import("../../src/services/push");
		await expect(registerServiceWorker()).rejects.toThrow("offline");
		await expect(registerServiceWorker()).resolves.toBe(reg);
		expect(register).toHaveBeenCalledTimes(2);
	});
	it("keeps the offline service worker available when push is unsupported", async () => {
		const reg = { active: {} };
		const register = vi.fn().mockResolvedValue(reg);
		browser(register, Promise.resolve(reg));
		vi.stubGlobal("window", { isSecureContext: true });
		const { registerServiceWorker, currentPushSubscription } = await import(
			"../../src/services/push"
		);
		await expect(registerServiceWorker()).resolves.toBe(reg);
		await expect(currentPushSubscription()).resolves.toBeNull();
	});
	it("waits for activation before using the push manager", async () => {
		const getSubscription = vi.fn().mockResolvedValue(null);
		const active = { active: {}, pushManager: { getSubscription } };
		browser(
			vi.fn().mockResolvedValue({ active: null }),
			Promise.resolve(active),
		);
		const { currentPushSubscription } = await import("../../src/services/push");
		await expect(currentPushSubscription()).resolves.toBeNull();
		expect(getSubscription).toHaveBeenCalledOnce();
	});
	it("keeps the browser subscription until the server confirms disabling it", async () => {
		const unsubscribe = vi.fn().mockResolvedValue(true);
		const reg = {
			active: {},
			pushManager: {
				getSubscription: async () => ({
					endpoint: "https://push.test/sub",
					unsubscribe,
				}),
			},
		};
		browser(vi.fn().mockResolvedValue(reg), Promise.resolve(reg));
		const { apiService } = await import("../../src/services/api");
		vi.mocked(apiService.removePushSubscription).mockRejectedValueOnce(
			new Error("offline"),
		);
		const { disablePush } = await import("../../src/services/push");
		await expect(disablePush()).rejects.toThrow("offline");
		expect(unsubscribe).not.toHaveBeenCalled();
		vi.mocked(apiService.removePushSubscription).mockResolvedValueOnce(
			undefined,
		);
		await disablePush();
		expect(unsubscribe).toHaveBeenCalledOnce();
	});
});
