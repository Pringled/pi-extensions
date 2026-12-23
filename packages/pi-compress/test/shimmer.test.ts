import assert from "node:assert/strict";
import { test } from "node:test";
import { loadShimmer } from "../extensions/shimmer.ts";

test("scores match model2vec's for the same model", () => {
	const shimmer = loadShimmer(new URL("../shimmer/", import.meta.url));
	const docs = [
		"The staging build took 47.1 seconds before the cache change.",
		"Run ID 12345678901 finished; the déploy landed on staging, see ISSUE-75.",
		"Use alex@example.com for uploads and keep staging on the small-machine-pool. 日本語のテキスト",
	].map((text) => shimmer.document(text));
	// From model2vec 0.12 (SparseStaticModel.from_pretrained("minishlab/shimmer"), encode_query @ encode_document.T)
	for (const [query, expected] of [
		["staging deploy timing", [1.09967, 1.82678, 0.99588]],
		["which ticket ISSUE", [0, 0.32475, 0]],
		["account for staging uploads", [1.09967, 1.03874, 1.71108]],
	] as const)
		assert.deepEqual(shimmer.scores(shimmer.query(query), docs).map((s) => Math.round(s * 1e5) / 1e5), expected, query);
});
