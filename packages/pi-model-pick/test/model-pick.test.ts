import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, parse } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-model-pick/extensions/model-pick.ts"];
const read = (file: string) => (existsSync(join(getAgentDir(), file)) ? JSON.parse(readFileSync(join(getAgentDir(), file), "utf8")) : {});

test("/pick lists favorites and recents first, filters as you type and switches to the chosen model", async () => {
	const pi = await startPi({ extensions, models: ["alpha", "beta", "gamma", "delta"] });
	const model = (id: string) => pi.faux.getModel(id)!;
	await pi.command("/fav");
	await pi.session.setModel(model("gamma"));

	const picking = pi.command("/pick");
	const picker = await until(() => pi.ui.open?.component);
	const lines = () => plain(picker.render(80)).filter((line) => /^(Favorites|Recent|All|  \w|→)/.test(line)).map((line) => line.trimEnd());
	const names = () => lines().map((line) => line.replace(/ +faux.*/, ""));
	assert.deepEqual(names(), ["Favorites", "  alpha", "Recent", "→ gamma", "All", "  beta", "  delta"]);
	// The provider lines up on every row, and only what a model can't do is shown
	assert.deepEqual(new Set(lines().filter((line) => line.includes("faux")).map((line) => line.indexOf("faux"))).size, 1);
	assert.match(lines()[1], /no thinking$/);
	// Tab adds the selected model to favorites and a second tab removes it, without closing the picker. Favorites are
	// sorted by provider and name, not by when they were added
	picker.handleInput("\t");
	assert.deepEqual(names().slice(0, 3), ["Favorites", "  alpha", "→ gamma"]);
	picker.handleInput("\x1b[B");
	picker.handleInput("\t");
	assert.deepEqual(names().slice(0, 4), ["Favorites", "  alpha", "→ beta", "  gamma"]);
	picker.handleInput("\t");
	picker.handleInput("\x1b[A");
	picker.handleInput("\t");
	assert.deepEqual(names().slice(0, 4), ["Favorites", "  alpha", "Recent", "→ gamma"]);

	for (const key of "del") picker.handleInput(key);
	assert.ok(plain(picker.render(80)).some((line) => line.startsWith("→ delta")));
	picker.handleInput("\r");
	await picking;
	assert.equal(pi.session.model?.id, "delta");
	assert.deepEqual(read("model-picker-state.json"), { favorites: ["faux/alpha"], recents: ["faux/delta", "faux/gamma"], folders: {} });
	await pi.dispose();
});

test("picker columns align for wide model names", async (t) => {
	const pi = await startPi({ extensions, models: ["模型", "text"] });
	t.after(() => pi.dispose());
	const picking = pi.command("/pick");
	const picker = await until(() => pi.ui.open?.component);
	const lines = plain(picker.render(80)).filter((line) => /模型|text/.test(line) && line.includes("faux"));
	assert.equal(lines.length, 2);
	assert.equal(visibleWidth(lines[0].slice(0, lines[0].indexOf("faux"))), visibleWidth(lines[1].slice(0, lines[1].indexOf("faux"))));
	picker.handleInput("\x1b");
	await picking;
});

test("the picker fits a short terminal and keeps the selected model visible", async (t) => {
	const pi = await startPi({ extensions, models: Array.from({ length: 30 }, (_, i) => `model-${String(i).padStart(2, "0")}`) });
	t.after(() => pi.dispose());
	const picking = pi.command("/pick");
	const picker = await until(() => pi.ui.open?.component);
	picker.handleInput("\x1b[A");
	for (const height of [7, 10, 15, 20]) {
		pi.ui.tui.terminal.rows = height;
		const lines = plain(picker.render(80));
		assert.ok(lines.length <= height);
		assert.ok(lines.some((line) => line.startsWith("→ model-29")));
	}
	picker.handleInput("\x1b");
	await picking;
});

test("model changes in one session preserve favorites added in another", async () => {
	rmSync(join(getAgentDir(), "model-picker-state.json"), { force: true });
	const first = await startPi({ extensions, models: ["alpha", "beta"] });
	const second = await startPi({ extensions, models: ["alpha", "beta"] });
	await first.command("/fav");
	await second.session.setModel(second.faux.getModel("beta")!);
	assert.deepEqual(read("model-picker-state.json").favorites, ["faux/alpha"]);
	await first.command("/fav");
	await second.session.setModel(second.faux.getModel("alpha")!);
	await second.command("/fav");
	assert.deepEqual(read("model-picker-state.json").favorites, ["faux/alpha"]);
	await first.dispose();
	await second.dispose();
});

test("invalid saved entries don't break startup or discard valid picker state", async (t) => {
	const path = join(getAgentDir(), "model-picker-state.json");
	const previous = existsSync(path) ? readFileSync(path) : undefined;
	t.after(() => previous ? writeFileSync(path, previous) : rmSync(path, { force: true }));
	writeFileSync(path, JSON.stringify({ favorites: ["faux/alpha", null], recents: ["faux/alpha", 42], folders: { [getAgentDir()]: 42, "/valid": "faux/alpha" } }));
	const pi = await startPi({ extensions, models: ["alpha", "beta"], settings: { modelPick: { folders: [getAgentDir()] } } });
	await pi.session.setModel(pi.faux.getModel("beta")!);
	assert.deepEqual(read("model-picker-state.json"), { favorites: ["faux/alpha"], recents: ["faux/beta", "faux/alpha"], folders: { [getAgentDir()]: "faux/beta", "/valid": "faux/alpha" } });
	await pi.dispose();
});

test("a failed state write leaves the previous favorites intact", async (t) => {
	const path = join(getAgentDir(), "model-picker-state.json");
	const original = JSON.stringify({ favorites: ["faux/alpha"], recents: [], folders: {} });
	writeFileSync(path, original);
	const pi = await startPi({ extensions, models: ["alpha", "beta"] });
	t.after(() => pi.dispose());
	const write = fs.writeFileSync;
	t.mock.method(fs, "writeFileSync", ((file: any, ...args: any[]) => {
		if (typeof file === "string" && (file === path || file.startsWith(`${path}.`))) {
			write(file, "{");
			throw new Error("disk full");
		}
		return (write as any)(file, ...args);
	}) as typeof fs.writeFileSync);
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	await pi.session.setModel(pi.faux.getModel("beta")!);
	assert.equal(readFileSync(path, "utf8"), original);
	assert.equal(existsSync(`${path}.${process.pid}.tmp`), false);
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /couldn't save/i);
});

test("model switching still works when picker state cannot be saved", async (t) => {
	const path = join(getAgentDir(), "model-picker-state.json");
	rmSync(path, { force: true, recursive: true });
	mkdirSync(path);
	t.after(() => rmSync(path, { force: true, recursive: true }));
	const pi = await startPi({ extensions, models: ["alpha", "beta"] });
	await pi.session.setModel(pi.faux.getModel("beta")!);
	assert.equal(pi.session.model?.id, "beta");
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /couldn't save/i);
	await pi.command("/fav");
	assert.equal(pi.ui.notes.at(-1)?.type, "warning");
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /couldn't save/i);
	const picking = pi.command("/pick");
	const picker = await until(() => pi.ui.open?.component);
	picker.handleInput("\t");
	assert.equal(pi.ui.notes.at(-1)?.type, "warning");
	assert.ok(!plain(picker.render(80)).some((line) => line === "Favorites"));
	picker.handleInput("\x1b");
	await picking;
	await pi.dispose();
});

test("the model picked last becomes the default for new sessions, unless rememberLast is off", async () => {
	for (const rememberLast of [true, false]) {
		rmSync(join(getAgentDir(), "settings.json"), { force: true });
		const pi = await startPi({ extensions, models: ["alpha", "beta"], settings: { modelPick: { rememberLast } } });
		await pi.session.setModel(pi.faux.getModel("beta")!);
		assert.equal(read("settings.json").defaultModel, rememberLast ? "beta" : undefined);
		await pi.dispose();
	}
});

test("the filesystem root remembers the model for projects beneath it", async () => {
	const root = parse(getAgentDir()).root;
	const pi = await startPi({ extensions, models: ["alpha", "beta"], settings: { modelPick: { folders: [root] } } });
	await pi.session.setModel(pi.faux.getModel("beta")!);
	assert.equal(read("model-picker-state.json").folders[root], "faux/beta");
	await pi.dispose();
});

test("a listed folder remembers its own last model for new sessions under it, apart from the default elsewhere", async () => {
	rmSync(join(getAgentDir(), "settings.json"), { force: true });
	const models = ["alpha", "beta", "gamma"];
	// Every test project lives under the agent dir
	const inside = { modelPick: { folders: [getAgentDir()] } };
	const outside = { modelPick: { folders: [join(getAgentDir(), "elsewhere")] } };
	let pi = await startPi({ extensions, models, settings: inside });
	await pi.session.setModel(pi.faux.getModel("beta")!);
	assert.equal(read("settings.json").defaultModel, undefined);
	await pi.dispose();
	pi = await startPi({ extensions, models, settings: outside });
	assert.equal(pi.session.model?.id, "alpha");
	await pi.session.setModel(pi.faux.getModel("gamma")!);
	assert.equal(read("settings.json").defaultModel, "gamma");
	await pi.dispose();
	pi = await startPi({ extensions, models, settings: inside });
	await until(() => pi.session.model?.id === "beta");
	await pi.dispose();
});
