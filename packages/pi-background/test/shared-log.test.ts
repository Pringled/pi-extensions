import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../test/harness.mts";
import { bgRun, text } from "./helpers.mts";

test("two sessions in one process keep separate background job logs", async (t) => {
	const parent = await bgRun("sh scripts/parent.sh", ["ok", "ok"]);
	t.after(() => parent.dispose());
	writeFileSync(join(parent.cwd, "scripts/parent.sh"), "echo PARENT\nsleep 3\n");
	await parent.session.prompt("go");
	await new Promise((resolve) => setTimeout(resolve, 500));

	const child = await bgRun("echo CHILD", ["ok", "ok"]);
	t.after(() => child.dispose());
	await child.session.prompt("go");

	const childReport = await until(() => child.session.messages.find((m: any) => m.customType === "background-job"));
	assert.match(text(childReport), /Last lines:\nCHILD$/);
	const parentReport = await until(() => parent.session.messages.find((m: any) => m.customType === "background-job"));
	assert.match(text(parentReport), /Last lines:\nPARENT$/);
});
