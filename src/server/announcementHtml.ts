import sanitize from "sanitize-html";

/** Parse on the server; allow editorial markup, never scripts, controls or active embeds. */
export function sanitizeAnnouncementHtml(value: string): string {
	return sanitize(value, {
		allowedTags: [
			"p",
			"br",
			"strong",
			"b",
			"em",
			"i",
			"u",
			"s",
			"h2",
			"h3",
			"h4",
			"blockquote",
			"ul",
			"ol",
			"li",
			"a",
			"img",
			"figure",
			"figcaption",
			"hr",
			"table",
			"thead",
			"tbody",
			"tr",
			"th",
			"td",
			"span",
		],
		allowedAttributes: {
			"*": ["dir"],
			a: ["href", "title", "target", "rel"],
			img: ["src", "alt", "width", "height", "loading", "referrerpolicy"],
			td: ["colspan", "rowspan"],
			th: ["colspan", "rowspan", "scope"],
		},
		allowedSchemes: ["http", "https", "mailto"],
		allowedSchemesByTag: { img: ["https", "http"] },
		allowProtocolRelative: false,
		transformTags: {
			a: (_tag, attributes) => ({
				tagName: "a",
				attribs: {
					...attributes,
					rel: "noopener noreferrer",
					target: "_blank",
				},
			}),
			img: (_tag, attributes) => ({
				tagName: "img",
				attribs: {
					...attributes,
					loading: "lazy",
					referrerpolicy: "no-referrer",
				},
			}),
		},
	});
}

export function announcementText(html: string): string {
	return sanitize(html, {
		allowedTags: [],
		allowedAttributes: {},
		textFilter: (text) => text,
	})
		.replace(/&nbsp;|&#160;/gi, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.trim();
}
