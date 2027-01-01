import assert from "node:assert/strict";
import { test } from "node:test";
import { commandNames, listNames } from "../extensions/command-names.ts";
import { shortCommand } from "../extensions/command.ts";

const cwd = "/home/me/project";

for (const [command, short] of [
	["npm test", "npm test"],
	[`cd ${cwd} && npm test`, "npm test"],
	[`cd "${cwd}"; cd . && make`, "make"],
	["cd /home/me/other && make", "cd …/other && make"],
	["cd sub; ls", "cd sub; ls"],
	["echo one\necho two", "echo one"],
]) {
	test(`shortCommand(${JSON.stringify(command)}) is ${JSON.stringify(short)}`, () => {
		assert.equal(shortCommand(command, cwd), short);
	});
}

test("commandNames says what a command runs, without what only sets it up", () => {
	for (const [command, name] of [
		["cd app && PYTHONPATH=src uv run --with pytest python -m pytest -q tests/a.py", "pytest -q tests/a.py"],
		["npx --yes --package=node@22 -- node --test a.test.ts", "node --test a.test.ts"],
		["uv run python - <<'PY'\nfor x in y: print(x)\nPY", "python script"],
		["python <<EOF\nprint(1)\nEOF\ngit -C lib push", "python script and git push"],
		["git add . && git commit -m 'a; b && c' && git push", "git add, git commit and git push"],
		["node a.js; node a.js | tail; gh pr view 1", "a.js ×2 and gh pr view"],
		["a; b; c; d; e", undefined],
		["for f in *; do rm $f; done", undefined],
		["echo done", undefined],
	]) {
		const named = commandNames(command!);
		assert.equal(named && (named.whole ?? listNames(named.names)), name);
	}
});
