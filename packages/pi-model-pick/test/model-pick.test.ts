import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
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

test("a favorite added in another session stays, and the picker fits a short terminal", async () => {
	rmSync(join(getAgentDir(), "model-picker-state.json"), { force: true });
	const models = Array.from({ length: 30 }, (_, i) => `model-${i}`);
	const [first, second] = [await startPi({ extensions, models }), await startPi({ extensions, models })];
	await first.command("/fav");
	await second.session.setModel(second.faux.getModel("model-1")!);
	assert.deepEqual(read("model-picker-state.json").favorites, ["faux/model-0"]);

	second.ui.tui.terminal.rows = 16;
	const picking = second.command("/pick");
	const picker = await until(() => second.ui.open?.component);
	picker.handleInput("\x1b[A"); // up, to the last model
	const lines = plain(picker.render(100));
	assert.ok(lines.length <= 16);
	assert.ok(lines.some((line) => line.startsWith("→ ")));
	picker.handleInput("\x1b");
	await picking;
	for (const pi of [first, second]) await pi.dispose();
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
