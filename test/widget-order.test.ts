import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("every extension that sets widgets keeps the same order above the input", () => {
	const orders = new Map<string, string>();
	for (const pkg of readdirSync("packages")) {
		for (const file of readdirSync(`packages/${pkg}/extensions`)) {
			const order = /^const WIDGET_ORDER = .*$/m.exec(readFileSync(`packages/${pkg}/extensions/${file}`, "utf8"));
			if (order) orders.set(`${pkg}/${file}`, order[0]);
		}
	}
	assert.equal(orders.size, 8);
	assert.equal(new Set(orders.values()).size, 1, [...orders].map(([file, order]) => `${file}: ${order}`).join("\n"));
});
