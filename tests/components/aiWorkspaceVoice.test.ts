import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
	AiWorkspaceVoice,
	findLocalVoice,
	hasInstalledLocalRecognition,
	type LocalVoice,
	localeTag,
} from "../../src/components/aiWorkspace/AiWorkspaceVoice";

describe("AiWorkspaceVoice local-only capabilities", () => {
	it("selects only a local voice matching the requested language", () => {
		const voices: LocalVoice[] = [
			{ lang: "ar-SA", localService: false },
			{ lang: "en-US", localService: true },
			{ lang: "ar-EG", localService: true },
		];
		expect(findLocalVoice(voices, "ar")).toBe(voices[2]);
		expect(findLocalVoice(voices, "en")).toBe(voices[1]);
		expect(
			findLocalVoice([{ lang: "ar-SA", localService: false }], "ar"),
		).toBeNull();
	});

	it("checks an installed language pack with local processing required", async () => {
		const available = vi.fn(
			async (_options: { langs: string[]; processLocally: true }) =>
				"available" as const,
		);
		expect(await hasInstalledLocalRecognition({ available }, "ar-SA")).toBe(
			true,
		);
		expect(available).toHaveBeenCalledWith({
			langs: ["ar-SA"],
			processLocally: true,
		});
	});

	it("does not treat downloadable, remote, failed, or unsupported recognition as available", async () => {
		const downloadable = vi.fn(async () => "downloadable" as const);
		const broken = vi.fn(async () => {
			throw new Error("unavailable");
		});
		expect(
			await hasInstalledLocalRecognition({ available: downloadable }, "ar-SA"),
		).toBe(false);
		expect(
			await hasInstalledLocalRecognition({ available: broken }, "ar-SA"),
		).toBe(false);
		expect(await hasInstalledLocalRecognition(undefined, "ar-SA")).toBe(false);
		expect(downloadable).toHaveBeenCalledTimes(1);
	});

	it("uses explicit Arabic and English on-device language tags", () => {
		expect(localeTag()).toBe("ar-SA");
		expect(localeTag("ar")).toBe("ar-SA");
		expect(localeTag("en")).toBe("en-US");
	});

	it("renders nothing when disabled and never adds an automatic microphone control on the server", () => {
		const disabled = renderToStaticMarkup(
			React.createElement(AiWorkspaceVoice, { enabled: false }),
		);
		const server = renderToStaticMarkup(
			React.createElement(AiWorkspaceVoice, { text: "نص محلي" }),
		);
		expect(disabled).toBe("");
		expect(server).not.toContain("بدء الإملاء");
		expect(server).not.toContain("إملاء محلي");
	});
});
