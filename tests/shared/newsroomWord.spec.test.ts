import { expect, it, vi } from "vitest";
import JSZip from "jszip";
import { renderDocx } from "../../src/services/documents/renderDocx";

it("retains an offline RTL Word package with headers, cues, controls and internal image links", async () => {
	const request = vi.fn(
		async () => new Response(new Uint8Array([137, 80, 78, 71])),
	);
	vi.stubGlobal("fetch", request);
	try {
		const file = await renderDocx({
			title: "أخبار <اليوم> & \u0001الآن",
			organization: "المحطة",
			subtitle: "التفاصيل",
			fileName: "اختبار",
			brand: "madar",
			footerNote: "نسخة داخلية",
			orientation: "landscape",
			blocks: [
				{ t: "heading", text: "المناوبة" },
				{ t: "list", ordered: true, items: ["أول", "ثان"] },
				{ t: "paragraph", text: "سطر 1\nسطر 2", bold: true },
				{ t: "pagebreak" },
				{
					t: "table",
					head: ["الفقرة", "مدتها"],
					rows: [
						{ kind: "group", cells: ["الفاصل"] },
						{ cells: ["خبر", "01:23"] },
					],
					mono: [1],
				},
				{ t: "script", text: "أهلا [لقطة] بكم" },
				{ t: "meta", rows: [["المسؤول", "المحرر"]] },
				{
					t: "metrics",
					items: [{ value: "5", label: "عواجل", note: "هذا اليوم" }],
				},
			],
		});
		expect(file.type).toBe(
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		);
		const zip = await JSZip.loadAsync(await file.arrayBuffer(), {
			checkCRC32: true,
		});
		const read = (name: string) => zip.file(name)!.async("string");
		const xml = await read("word/document.xml");
		for (const token of [
			"&lt;اليوم&gt; &amp;",
			"المناوبة",
			"01:23",
			"<w:bidi",
			"<w:bidiVisual",
			'<w:gridSpan w:val="2"',
			"<w:tblHeader",
			'<w:br w:type="page"',
			"[لقطة]",
			"المحرر",
			"هذا اليوم",
			"<w:drawing",
			'w:orient="landscape"',
		])
			expect(xml.includes(token), token).toBe(true);
		expect(xml.includes("\u0001")).toBe(false);
		const header = await read(
			Object.keys(zip.files).find((k) => /^word\/header\d*\.xml$/.test(k))!,
		);
		const footer = await read(
			Object.keys(zip.files).find((k) => /^word\/footer\d*\.xml$/.test(k))!,
		);
		expect(header).toContain("المحطة");
		for (const token of ["PAGE", "NUMPAGES", "نسخة داخلية"])
			expect(footer).toContain(token);
		const rels = await read("word/_rels/document.xml.rels");
		expect(rels).not.toContain('TargetMode="External"');
		expect(rels).toContain("relationships/image");
		expect(request).toHaveBeenCalledTimes(1);
		expect(request).toHaveBeenCalledWith("/icon-192.png");
	} finally {
		vi.unstubAllGlobals();
	}
});
