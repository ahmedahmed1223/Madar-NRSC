import { build } from "esbuild";

await build({
	entryPoints: {
		"aq-rehearsal": "scripts/aq-tasks-rehearsal.ts",
		"aq-rehearsal-worker": "scripts/aq-rehearsal/worker.ts",
	},
	bundle: true,
	packages: "external",
	format: "cjs",
	platform: "node",
	outdir: "dist-server/aq-rehearsal",
	outExtension: { ".js": ".cjs" },
});
