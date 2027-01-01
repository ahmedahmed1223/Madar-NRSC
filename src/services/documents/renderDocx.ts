import JSZip from "jszip";
import { APP_ICON_URL, APP_NAME } from "../../shared/brand";
import { scriptParts, type DocBlock, type DocSpec } from "./model";

// Only the fixed newsroom document model is supported. Every display value passes
// through escapeText. Neither user-specified XML nor external relationships are used.
const mime =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const office =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escapeText = (text: string) =>
	String(text ?? "")
		.replace(
			/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
			"",
		)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
type Style = {
	size?: number;
	bold?: boolean;
	color?: string;
	mono?: boolean;
	after?: number;
};

function run(text: string, style: Style = {}) {
	const font = style.mono ? "Consolas" : "IBM Plex Sans Arabic";
	const size = 2 * (style.size ?? 11);
	const content = escapeText(text)
		.split(/\r?\n/)
		.map((line) => '<w:t xml:space="preserve">' + line + "</w:t>")
		.join("<w:br/>");
	return (
		'<w:r><w:rPr><w:rFonts w:ascii="' +
		font +
		'" w:hAnsi="' +
		font +
		'" w:cs="' +
		font +
		'"/>' +
		(style.bold ? "<w:b/><w:bCs/>" : "") +
		(style.color ? '<w:color w:val="' + style.color + '"/>' : "") +
		'<w:sz w:val="' +
		size +
		'"/><w:szCs w:val="' +
		size +
		'"/>' +
		(style.mono ? "" : "<w:rtl/>") +
		"</w:rPr>" +
		content +
		"</w:r>"
	);
}

const paragraph = (content: string, props = "<w:bidi/>") =>
	"<w:p><w:pPr>" + props + "</w:pPr>" + content + "</w:p>";
const textLine = (text: string, style: Style = {}) =>
	paragraph(
		run(text, style),
		(style.mono ? "" : "<w:bidi/>") +
			'<w:spacing w:after="' +
			(style.after ?? 60) +
			'"/>' +
			(style.mono ? '<w:jc w:val="center"/>' : ""),
	);
const border = (color: string, size: number) =>
	'<w:pBdr><w:bottom w:val="single" w:color="' +
	color +
	'" w:sz="' +
	size +
	'" w:space="2"/></w:pBdr>';
const cellText = (text: string, style: Style = {}) =>
	textLine(text, { size: 9.5, after: 0, ...style });

function table(
	width: number,
	ratios: number[],
	rows: {
		cells: string[];
		header?: boolean;
		group?: boolean;
		fills?: string[];
	}[],
) {
	if (!rows.length || !ratios.length) return "";
	const widths = ratios.map((value) =>
		Math.max(
			1,
			Math.round(
				(width * (Number.isFinite(value) ? value : 100 / ratios.length)) / 100,
			),
		),
	);
	const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
		.map((side) => "<w:" + side + ' w:val="single" w:color="CBD5E1" w:sz="4"/>')
		.join("");
	const margins = ["top", "left", "bottom", "right"]
		.map(
			(side, i) =>
				"<w:" + side + ' w:type="dxa" w:w="' + (i % 2 ? 80 : 40) + '"/>',
		)
		.join("");
	const grid = widths
		.map((value) => '<w:gridCol w:w="' + value + '"/>')
		.join("");
	const body = rows
		.map(({ cells, header, group, fills }) => {
			const data = cells
				.map((content, i) => {
					const fill = header ? "1E293B" : group ? "E0E7FF" : fills?.[i];
					return (
						'<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="' +
						(group ? width : (widths[i] ?? widths[0])) +
						'"/>' +
						(group ? '<w:gridSpan w:val="' + widths.length + '"/>' : "") +
						(fill
							? '<w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/>'
							: "") +
						"</w:tcPr>" +
						content +
						"</w:tc>"
					);
				})
				.join("");
			return (
				"<w:tr><w:trPr><w:cantSplit/>" +
				(header ? "<w:tblHeader/>" : "") +
				"</w:trPr>" +
				data +
				"</w:tr>"
			);
		})
		.join("");
	return (
		'<w:tbl><w:tblPr><w:bidiVisual/><w:tblW w:type="dxa" w:w="' +
		width +
		'"/><w:tblBorders>' +
		borders +
		'</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
		margins +
		"</w:tblCellMar></w:tblPr><w:tblGrid>" +
		grid +
		"</w:tblGrid>" +
		body +
		"</w:tbl>" +
		textLine("")
	);
}

function blockXml(block: DocBlock, width: number): string {
	switch (block.t) {
		case "heading":
			return paragraph(
				run(block.text, { size: 13, bold: true }),
				"<w:keepNext/>" +
					border("0F172A", 12) +
					'<w:bidi/><w:spacing w:before="240" w:after="80"/>',
			);
		case "paragraph":
			return textLine(block.text, {
				bold: block.bold,
				color: block.muted ? "64748B" : undefined,
			});
		case "list":
			return block.items
				.map((text, i) =>
					textLine((block.ordered ? i + 1 + ". " : "• ") + text),
				)
				.join("");
		case "pagebreak":
			return paragraph('<w:r><w:br w:type="page"/></w:r>');
		case "script":
			return paragraph(
				scriptParts(block.text)
					.map((part) =>
						run(part.text, {
							size: part.cue ? 12 : 20,
							bold: part.cue,
							color: part.cue ? "1D4ED8" : undefined,
						}),
					)
					.join(""),
				'<w:bidi/><w:spacing w:line="480" w:after="200"/>',
			);
		case "metrics": {
			const rows = [];
			for (let i = 0; i < block.items.length; i += 4)
				rows.push({
					cells: Array.from({ length: 4 }, (_, col) => {
						const item = block.items[i + col];
						if (!item) return cellText("");
						return (
							textLine(item.value, { size: 21, bold: true, color: "1D4ED8" }) +
							textLine(item.label, { size: 10, bold: true }) +
							(item.note
								? textLine(item.note, { size: 9, color: "475569" })
								: "")
						);
					}),
				});
			return table(width, [25, 25, 25, 25], rows);
		}
		case "meta": {
			const rows = [];
			for (let i = 0; i < block.rows.length; i += 2) {
				const cells = [block.rows[i], block.rows[i + 1] ?? ["", ""]].flatMap(
					([label, value]) => [
						cellText(label, { bold: true }),
						cellText(value),
					],
				);
				rows.push({ cells, fills: ["F1F5F9", "", "F1F5F9", ""] });
			}
			return table(width, [16, 34, 16, 34], rows);
		}
		case "table": {
			const cols = block.head.length;
			const ratios =
				block.widths?.length === cols
					? block.widths
					: Array(cols).fill(100 / cols);
			const rows = block.rows.length
				? block.rows.map((row) =>
						row.kind === "group"
							? { cells: [cellText(row.cells[0], { bold: true })], group: true }
							: {
									cells: row.cells.map((v, i) =>
										cellText(v, {
											mono: block.mono?.includes(i),
											bold: row.kind === "strong",
											color: row.kind === "muted" ? "94A3B8" : undefined,
										}),
									),
								},
					)
				: [{ cells: [cellText("—", { color: "94A3B8" })], group: true }];
			return table(width, ratios, [
				{
					header: true,
					cells: block.head.map((title) =>
						cellText(title, { bold: true, color: "FFFFFF" }),
					),
				},
				...rows,
			]);
		}
	}
}

const logo =
	'<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
	'<wp:extent cx="323850" cy="323850"/><wp:docPr id="1" name="Madar"/>' +
	'<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
	'<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Madar"/><pic:cNvPicPr/></pic:nvPicPr>' +
	'<pic:blipFill><a:blip r:embed="logo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
	'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="323850" cy="323850"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
	"</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>";
const relation = (id: string, type: string, target: string) =>
	'<Relationship Id="' +
	id +
	'" Type="' +
	office +
	"/" +
	type +
	'" Target="' +
	target +
	'"/>';
const relationships = (xml: string) =>
	'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
	xml +
	"</Relationships>";

export async function renderDocx(doc: DocSpec): Promise<Blob> {
	const zip = new JSZip();
	const part = (path: string, content: string) =>
		zip.file(path, declaration + content);
	const ns = ' xmlns:w="' + w + '" xmlns:r="' + office + '"';
	const branded = doc.brand === "madar";
	if (branded) {
		const response = await fetch(APP_ICON_URL);
		if (!response.ok) throw new Error("تعذر تحميل هوية مدار");
		zip.file("word/media/logo.png", await response.arrayBuffer());
	}
	const types = ["document", "header", "footer"]
		.map(
			(name) =>
				'<Override PartName="/word/' +
				name +
				'.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
				(name === "document" ? "document.main" : name) +
				'+xml"/>',
		)
		.join("");
	part(
		"[Content_Types].xml",
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
			'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
			'<Default Extension="png" ContentType="image/png"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
			types +
			"</Types>",
	);
	part(
		"_rels/.rels",
		relationships(
			relation("doc", "officeDocument", "word/document.xml") +
				'<Relationship Id="meta" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
		),
	);
	part(
		"docProps/core.xml",
		'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' +
			escapeText(doc.title) +
			"</dc:title><dc:creator>" +
			escapeText(doc.organization || "Madar NRCS") +
			"</dc:creator></cp:coreProperties>",
	);
	part(
		"word/_rels/document.xml.rels",
		relationships(
			relation("head", "header", "header.xml") +
				relation("foot", "footer", "footer.xml") +
				(branded ? relation("logo", "image", "media/logo.png") : ""),
		),
	);
	const muted = { size: 9, color: "475569" };
	part(
		"word/header.xml",
		"<w:hdr" +
			ns +
			">" +
			paragraph(
				run(
					(doc.organization ? doc.organization + " — " : "") + doc.title,
					muted,
				),
				border("CBD5E1", 4) + "<w:bidi/>",
			) +
			"</w:hdr>",
	);
	const pageField = (name: string) =>
		'<w:fldSimple w:instr="' + name + '">' + run("1", muted) + "</w:fldSimple>";
	part(
		"word/footer.xml",
		"<w:ftr" +
			ns +
			">" +
			paragraph(
				run("صفحة ", muted) +
					pageField("PAGE") +
					run(" من ", muted) +
					pageField("NUMPAGES"),
			) +
			(doc.footerNote
				? textLine(doc.footerNote, { size: 8, color: "94A3B8", after: 0 })
				: "") +
			"</w:ftr>",
	);
	const landscape = doc.orientation === "landscape";
	const [width, height] = landscape ? [16838, 11906] : [11906, 16838];
	const properties =
		'<w:sectPr><w:headerReference w:type="default" r:id="head"/><w:footerReference w:type="default" r:id="foot"/>' +
		'<w:pgSz w:w="' +
		width +
		'" w:h="' +
		height +
		'" w:orient="' +
		(landscape ? "landscape" : "portrait") +
		'"/>' +
		'<w:pgMar w:top="1000" w:right="700" w:bottom="900" w:left="700" w:header="450" w:footer="450" w:gutter="0"/></w:sectPr>';
	const body =
		(branded
			? paragraph(
					logo +
						run("  " + APP_NAME + " | تقرير إداري داخلي", {
							bold: true,
							color: "1D4ED8",
						}),
				)
			: "") +
		textLine(doc.title, { bold: true, size: 18, after: 20 }) +
		(doc.subtitle
			? textLine(doc.subtitle, { size: 10, color: "475569", after: 160 })
			: "") +
		doc.blocks.map((block) => blockXml(block, width - 1400)).join("");
	part(
		"word/document.xml",
		"<w:document" +
			ns +
			"><w:body>" +
			body +
			properties +
			"</w:body></w:document>",
	);
	return zip.generateAsync({
		type: "blob",
		mimeType: mime,
		compression: "DEFLATE",
	});
}
