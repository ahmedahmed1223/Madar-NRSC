import { expect, it } from "vitest";
import { assistantSourceInstant } from "../../src/shared/assistantSourceTime";

it("preserves the exact offset/millisecond source instant without inferring unknown timestamps", () => {
	expect(assistantSourceInstant("2026-12-08T00:01:02.125+02:00")).toBe(
		"2026-12-07T22:01:02.125Z",
	);
	expect(assistantSourceInstant("2026-12-08T00:01:02Z")).toBe(
		"2026-12-08T00:01:02.000Z",
	);
	for (const unavailable of [
		undefined,
		"2026-12-08",
		"2026-12-08T00:01:02",
		"2026-02-30T00:01:02Z",
		"2026-12-08T24:00:00Z",
		"2026-12-08T00:01:02Z fake",
		"وقت مجهول",
	]) {
		expect(assistantSourceInstant(unavailable)).toBeUndefined();
	}
});
