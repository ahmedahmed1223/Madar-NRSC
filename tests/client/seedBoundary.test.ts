import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";
import { expect, it } from "vitest";

/** Follow runtime local imports, including lazy import(), so compatibility shims cannot hide a seed dependency. */
function clientModules(entries: string[]) {
	const visited = new Set<string>();
	const walk = (file: string) => {
		const absolute = path.resolve(file);
		if (visited.has(absolute)) return;
		visited.add(absolute);
		const source = transformSync(readFileSync(absolute, "utf8"), {
			loader: absolute.endsWith("x") ? "tsx" : "ts",
			format: "esm",
		}).code;
		const load = (specifier: string) => {
			if (!specifier.startsWith(".")) return;
			const base = path.resolve(path.dirname(absolute), specifier);
			const target = [
				base + ".ts",
				base + ".tsx",
				base + ".js",
				base + ".jsx",
				path.join(base, "index.ts"),
				path.join(base, "index.tsx"),
			].find(existsSync);
			if (target) walk(target);
		};
		const imports =
			/(?:import|export)\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']|import\(["']([^"']+)["']\)/g;
		for (const match of source.matchAll(imports)) load(match[1] || match[2]);
	};
	entries.forEach(walk);
	return [...visited].map((file) => file.replaceAll("\\", "/"));
}

it("keeps server-only seed fixtures out of both browser entry-point import graphs", () => {
	const modules = clientModules(["src/main.tsx", "src/offlineAir/main.tsx"]);
	expect(modules.length).toBeGreaterThan(50);
	expect(
		modules.filter((file) =>
			/\/server\/seeds\/|\/services\/(mockData|demoBulletins|demoPlanning)\.ts$/.test(
				file,
			),
		),
	).toEqual([]);
});
