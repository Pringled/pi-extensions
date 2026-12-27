import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("every extension that sets widgets keeps the same order above the input", () => {
	const orders = new Map<string, string>();
	// A package with only a theme has no extensions
	for (const file of globSync("packages/*/extensions/*.ts")) {
		const order = /^const WIDGET_ORDER = .*$/m.exec(readFileSync(file, "utf8"));
		if (order) orders.set(file, order[0]);
	}
	assert.equal(orders.size, 8);
	assert.equal(new Set(orders.values()).size, 1, [...orders].map(([file, order]) => `${file}: ${order}`).join("\n"));
});
