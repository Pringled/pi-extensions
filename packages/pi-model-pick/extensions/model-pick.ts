import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Container, fuzzyFilter, getKeybindings, Input, Key, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const STATE_PATH = join(getAgentDir(), "model-picker-state.json");
const MAX_RECENTS = 8;
const MAX_VISIBLE_ROWS = 14;

interface PickerState {
	favorites: string[]; // "provider/id"
	recents: string[]; // "provider/id", most recent first
	folders: Record<string, string>; // the last model picked under each folder in "modelPick": { "folders": [...] }
}

function loadState(): PickerState {
	try {
		const raw = JSON.parse(readFileSync(STATE_PATH, "utf-8"));
		const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
		return {
			favorites: strings(raw.favorites),
			recents: strings(raw.recents),
			folders: raw.folders && typeof raw.folders === "object" && !Array.isArray(raw.folders) ? Object.fromEntries(Object.entries(raw.folders).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {},
		};
	} catch {
		return { favorites: [], recents: [], folders: {} };
	}
}

function saveState(state: PickerState): boolean {
	const tmp = `${STATE_PATH}.${process.pid}.tmp`;
	try {
		mkdirSync(dirname(STATE_PATH), { recursive: true });
		writeFileSync(tmp, JSON.stringify(state, null, 2));
		renameSync(tmp, STATE_PATH);
		return true;
	} catch {
		try { rmSync(tmp, { force: true }); } catch {}
		return false;
	}
}

function key(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

function formatContextWindow(n: number | undefined): string {
	if (!n) return "";
	if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
	if (n >= 1000) return `${Math.round(n / 1000)}k`;
	return String(n);
}

// Most models think and read images, so only what one can't do is shown
function missingTags(m: Model<Api>): string {
	const tags: string[] = [];
	if (!m.reasoning) tags.push("no thinking");
	if (!m.input?.includes("image")) tags.push("no vision");
	return tags.join(", ");
}

const label = (m: Model<Api>) => (m.name && m.name !== m.id ? m.name : m.id);
// Long names are cut, so one doesn't push the other columns far right
const MAX_NAME = 32;

interface Row {
	header?: string;
	model?: Model<Api>;
}

export default function (pi: ExtensionAPI) {
	let state = loadState();

	// The model picked last becomes the default for new sessions, unless "modelPick": { "rememberLast": false } is in
	// Pi's settings.json; Pi itself only saves a default on ctrl+s in /model
	const settings = () => (pi.getSettings() as { modelPick?: { rememberLast?: boolean; folders?: unknown } }).modelPick;
	const rememberLast = () => settings()?.rememberLast !== false;
	// Folders such as ~/code/personal each remember their own last model, for new sessions started anywhere under them; the
	// deepest listed folder that holds the cwd counts
	const folderOf = (cwd: string) => {
		const listed = Array.isArray(settings()?.folders) ? (settings()!.folders as unknown[]).filter((f): f is string => typeof f === "string") : [];
		const holding = listed.map((f) => resolve(f.replace(/^~(?=$|[\\/])/, homedir()))).filter((f) => cwd === f || cwd.startsWith(f.endsWith(sep) ? f : f + sep));
		return holding.sort((a, b) => b.length - a.length)[0];
	};

	pi.on("session_start", async (event, ctx) => {
		state = loadState();
		// Only a new, empty session, not one resumed with its own model or a model given with --model
		const folder = folderOf(ctx.cwd);
		const remembered = folder && state.folders[folder];
		if (!remembered || !rememberLast() || (event.reason !== "startup" && event.reason !== "new")) return;
		if (ctx.sessionManager.getBranch().some((entry) => entry.type === "message") || process.argv.some((arg) => arg === "--model" || arg === "-m" || arg === "--provider")) return;
		const [provider, ...id] = remembered.split("/");
		const model = ctx.modelRegistry.find(provider, id.join("/"));
		if (model && (!ctx.model || key(ctx.model) !== remembered)) await pi.setModel(model);
	});

	pi.on("model_select", async (event, ctx) => {
		state = loadState();
		const k = key(event.model);
		state.recents = [k, ...state.recents.filter((r) => r !== k)].slice(0, MAX_RECENTS);
		// Every switch counts (/pick, /model, ctrl+p), except a resumed session bringing back its own model
		const remember = event.source !== "restore" && rememberLast();
		const folder = remember ? folderOf(ctx.cwd) : undefined;
		if (folder) state.folders[folder] = k;
		if (!saveState(state) && ctx.hasUI) ctx.ui.notify("Couldn't save model picker state.", "warning");
		if (!remember || folder) return;
		try {
			const settings = SettingsManager.create(ctx.cwd);
			settings.setDefaultModelAndProvider(event.model.provider, event.model.id);
			await settings.flush();
		} catch {
			// Not being able to save the default never gets in the way of switching models
		}
	});

	// Returns whether the model is now a favorite
	function toggleFavorite(k: string): boolean | undefined {
		state = loadState();
		const added = !state.favorites.includes(k);
		state.favorites = added ? [...state.favorites, k] : state.favorites.filter((f) => f !== k);
		if (saveState(state)) return added;
		state = loadState();
		return undefined;
	}

	function buildRows(available: Model<Api>[], query: string): Row[] {
		const byKey = new Map(available.map((m) => [key(m), m]));
		const favSet = new Set(state.favorites);
		const recentSet = new Set(state.recents);

		// By provider, then name, so models from one provider sit together
		const favorites = state.favorites
			.map((k) => byKey.get(k))
			.filter((m): m is Model<Api> => !!m)
			.sort((a, b) => a.provider.localeCompare(b.provider) || label(a).localeCompare(label(b)));
		const recents = state.recents
			.map((k) => byKey.get(k))
			.filter((m): m is Model<Api> => !!m && !favSet.has(key(m)));
		const rest = available
			.filter((m) => !favSet.has(key(m)) && !recentSet.has(key(m)))
			.sort((a, b) => key(a).localeCompare(key(b)));

		const rows: Row[] = [];
		for (const [title, models] of [["Favorites", favorites], ["Recent", recents], ["All", rest]] as const) {
			const matches = query ? fuzzyFilter(models, query, (m) => `${m.name ?? ""} ${m.id} ${m.provider}`) : models;
			if (matches.length === 0) continue;
			// An empty line above every section but the first
			if (rows.length) rows.push({});
			rows.push({ header: title });
			for (const m of matches) rows.push({ model: m });
		}
		return rows;
	}

	async function showPicker(ctx: ExtensionContext) {
		state = loadState();
		const available = ctx.modelRegistry.getAvailable();
		if (available.length === 0) {
			ctx.ui.notify("No available models found.", "warning");
			return;
		}

		let query = "";
		let rows: Row[] = [];
		let selectedKey: string | undefined = ctx.model ? key(ctx.model) : undefined;

		function modelRows(): Row[] {
			return rows.filter((r) => !!r.model);
		}

		function moveSelection(dir: 1 | -1) {
			const models = modelRows();
			if (models.length === 0) return;
			const curPos = models.findIndex((r) => key(r.model as Model<Api>) === selectedKey);
			const nextPos = curPos < 0 ? 0 : (curPos + dir + models.length) % models.length;
			selectedKey = key(models[nextPos].model as Model<Api>);
		}

		// Keeps the selection when it still matches, otherwise moves it to the first model
		function rebuild() {
			rows = buildRows(available, query);
			if (!rows.some((r) => r.model && key(r.model) === selectedKey)) {
				const first = rows.find((r) => r.model);
				selectedKey = first?.model ? key(first.model) : undefined;
			}
		}
		rebuild();

		let redraw = () => {};
		const result = await ctx.ui.custom<Model<Api> | null>((tui, theme, _kb, done) => {
			redraw = () => tui.requestRender();
			const searchInput = new Input({ prompt: `${theme.fg("accent", "❯")} ` });
			searchInput.focused = true;
			const listContainer = new Container();
			const compact = () => tui.terminal.rows < 16;
			const visibleRows = () => Math.max(1, Math.min(MAX_VISIBLE_ROWS, tui.terminal.rows - (compact() ? 6 : 10)));

			function renderList(width: number) {
				listContainer.clear();

				const curIdx = rows.findIndex((r) => r.model && key(r.model) === selectedKey);
				const limit = visibleRows();
				let startIndex = Math.max(0, Math.min(curIdx - Math.floor(limit / 2), rows.length - limit));
				// The search already has an empty line under it
				if (rows[startIndex] && !rows[startIndex].model && !rows[startIndex].header) startIndex++;
				const endIndex = Math.min(startIndex + limit, rows.length);

				// Columns line up across all listed models, not only the visible ones, so they don't shift while scrolling
				const listed = modelRows().map((r) => r.model as Model<Api>);
				const nameWidth = Math.min(MAX_NAME, Math.max(0, ...listed.map((m) => visibleWidth(label(m)))));
				const providerWidth = Math.max(0, ...listed.map((m) => visibleWidth(m.provider)));
				const contextWidth = Math.max(0, ...listed.map((m) => formatContextWindow(m.contextWindow).length));

				if (rows.length === 0) {
					listContainer.addChild(new Text(theme.fg("muted", "  No matching models"), 0, 0));
				}

				const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));
				for (let i = startIndex; i < endIndex; i++) {
					const row = rows[i];
					if (!row.model) {
						listContainer.addChild(row.header ? new Text(theme.fg("text", theme.bold(row.header)), 0, 0) : new Spacer(1));
						continue;
					}

					const m = row.model;
					const isSelected = key(m) === selectedKey;
					const isActive = ctx.model ? key(m) === key(ctx.model) : false;

					const prefix = isSelected ? theme.fg("accent", "→ ") : "  ";
					const name = pad(truncateToWidth(label(m), nameWidth, "…"), nameWidth);
					const meta = theme.fg("muted", `  ${pad(m.provider, providerWidth)}  ${formatContextWindow(m.contextWindow).padStart(contextWidth)}`);
					const check = isActive ? theme.fg("success", " ✓") : "  ";
					const tags = missingTags(m) ? theme.fg("muted", `  ${missingTags(m)}`) : "";

					const plain = `${prefix}${name}${meta}${check}${tags}`;
					const line = truncateToWidth(plain, Math.max(1, width - 2), "");
					// The highlighted row is filled to the right edge
					listContainer.addChild(new Text(isSelected ? theme.bg("selectedBg", line + " ".repeat(Math.max(0, width - visibleWidth(line)))) : line, 0, 0));
				}

				if (rows.length > limit) {
					const total = modelRows().length;
					const pos = modelRows().findIndex((r) => key(r.model as Model<Api>) === selectedKey) + 1;
					listContainer.addChild(new Text(theme.fg("dim", `  (${pos}/${total})`), 0, 0));
				}
			}

			return {
				render(width: number) {
					renderList(width);
					const border = theme.fg("accent", "─".repeat(Math.max(1, width)));
					const container = new Container();
					container.addChild(new Text(border, 0, 0));
					if (!compact()) container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("accent", theme.bold("Select model")), 0, 0));
					if (!compact()) container.addChild(new Spacer(1));
					container.addChild(searchInput);
					if (!compact()) container.addChild(new Spacer(1));
					container.addChild(listContainer);
					if (!compact()) container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", "type to search · ↑↓ navigate · tab favorite · enter select · esc cancel"), 0, 0));
					container.addChild(new Text(border, 0, 0));
					return container.render(width);
				},
				invalidate() {
					listContainer.invalidate();
				},
				handleInput(data: string) {
					const kb = getKeybindings();
					if (kb.matches(data, "tui.select.up")) {
						moveSelection(-1);
						return;
					}
					if (kb.matches(data, "tui.select.down")) {
						moveSelection(1);
						return;
					}
					if (kb.matches(data, "tui.select.confirm")) {
						const m = rows.find((r) => r.model && key(r.model) === selectedKey)?.model;
						done(m ?? null);
						return;
					}
					if (kb.matches(data, "tui.select.cancel")) {
						done(null);
						return;
					}
					if (kb.matches(data, "tui.input.tab")) {
						if (!selectedKey) return;
						if (toggleFavorite(selectedKey) === undefined) ctx.ui.notify("Couldn't save model picker state.", "warning");
						rebuild();
						tui.requestRender();
						return;
					}
					searchInput.handleInput(data);
					const nextQuery = searchInput.getValue();
					if (nextQuery !== query) {
						query = nextQuery;
						rebuild();
					}
				},
			};
		});

		if (!result) return;

		const success = await pi.setModel(result);
		// The footer shows the model but only redraws on the next render
		redraw();
		if (!success) {
			ctx.ui.notify(`No API key configured for ${key(result)}`, "error");
		}
	}

	pi.registerCommand("pick", {
		description: "Pick a model (favorites and recents shown first)",
		handler: (_args, ctx) => showPicker(ctx),
	});

	pi.registerCommand("fav", {
		description: "Toggle the current model as a favorite in /pick",
		handler: async (_args, ctx) => {
			if (!ctx.model) {
				ctx.ui.notify("No active model", "warning");
				return;
			}
			const k = key(ctx.model);
			const added = toggleFavorite(k);
			ctx.ui.notify(added === undefined ? "Couldn't save model picker state." : added ? `Added ${k} to favorites` : `Removed ${k} from favorites`, added === undefined ? "warning" : "info");
		},
	});

	pi.registerShortcut(Key.ctrlShift("m"), {
		description: "Open model picker (favorites/recent first)",
		handler: (ctx) => showPicker(ctx),
	});
}
