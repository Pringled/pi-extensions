import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const KINDS: Record<string, string> = {
	png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image",
	html: "page", htm: "page", pdf: "PDF", csv: "table", tsv: "table", xlsx: "table",
	md: "text", ipynb: "notebook", docx: "document", pptx: "slides", mp4: "video",
};
const SKIP_DIRS = new Set(["node_modules", "venv", "env", "__pycache__", "site-packages", "dist", "build", "target", "vendor", "coverage", "htmlcov", "playwright-report", "test-results"]);
// Documents of the project itself, not something made to look at
const SKIP_FILES = /^(readme|changelog|contributing|license|agents|claude|skill|todo)\b/i;
const MAX_DEPTH = 5;
// Keeps a look around quick in a very large folder
const MAX_ENTRIES = 20_000;
const MAX_IN_FOLDER = 2000;
const PATHS = process.platform === "win32" ? /(?:\(*\b[a-z]:)?[\p{L}\p{N}_@.+/~\\()\-]+/giu : /(?:[\p{L}\p{N}_@.+/~()\-]|\\ )+/gu;
// These can have spaces
const QUOTED = /(?<=")[^"\n]+(?=")|(?<=')[^'\n]+(?=')/g;

export type Found = { path: string; at: number; size: number };

export const kindOf = (path: string) => KINDS[extname(path).slice(1).toLowerCase()];
export const isArtifact = (path: string) => Boolean(kindOf(path)) && !(kindOf(path) === "text" && SKIP_FILES.test(basename(path)));
/** In a hidden folder, such as an agent's notes, or in one with other people's files. */
const inSkipped = (path: string) => path.split(/[\\/]/).slice(0, -1).some((part) => SKIP_DIRS.has(part) || /^\.\w/.test(part));

/** A file of its own, told apart from a changed one and found again after a move. */
export const mark = (file: Found) => `${file.at}:${file.size}`;

export function look(path: string): Found | undefined {
	try {
		const stat = statSync(path);
		return stat.isFile() && stat.size > 0 ? { path, at: stat.mtimeMs, size: stat.size } : undefined;
	} catch {
		return undefined;
	}
}

/** The one name of a folder that can also be reached through a link, such as /tmp on macOS. */
export function realFolder(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

function absolute(path: string, cwd: string): string {
	const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(cwd, path);
	return join(realFolder(dirname(full)), basename(full));
}

// On Windows, the path to another drive is a whole path
const isOutside = (path: string) => /^\.\.([\\/]|$)/.test(path) || isAbsolute(path);

/** Markdown in a temporary folder outside the project is mostly a draft, such as the text of a pull request. */
const isDraft = (path: string, cwd: string) =>
	kindOf(path) === "text" && isOutside(relative(realFolder(cwd), path)) && [tmpdir(), "/tmp"].some((folder) => !isOutside(relative(realFolder(folder), path)));

/** The file at a path that Pi wrote, if it's one to look at. */
export function written(path: string, cwd: string): Found | undefined {
	const full = absolute(path, cwd);
	const inside = relative(realFolder(cwd), full);
	return isArtifact(full) && !isDraft(full, cwd) && !inSkipped(isOutside(inside) ? full : inside) ? look(full) : undefined;
}

/** All files to look at in this folder and the ones below. */
function filesIn(root: string): Found[] {
	const found: Found[] = [];
	// The home folder and the ones above it hold everything, and macOS asks for permission to read parts of it
	if (!isOutside(relative(root, realFolder(homedir())))) return found;
	let entries = 0;
	let level = [root];
	for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
		const next: string[] = [];
		for (const dir of level) {
			let list;
			try {
				list = readdirSync(dir, { withFileTypes: true });
			} catch {
				continue;
			}
			// Another project inside this one, such as a clone, or a Python environment under any name
			if (dir !== root && list.some((entry) => entry.name === ".git" || entry.name === "pyvenv.cfg")) continue;
			for (const entry of list.slice(0, MAX_IN_FOLDER)) {
				if (++entries > MAX_ENTRIES) return found;
				if (entry.isDirectory()) {
					if (!entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)) next.push(join(dir, entry.name));
				} else if (isArtifact(entry.name)) {
					const file = look(join(dir, entry.name));
					if (file) found.push(file);
				}
			}
		}
		level = next;
	}
	return found;
}

/** What was made since then: changed files in the project, and ones elsewhere that a command names. */
export function madeSince(cwd: string, since: number, text: string, moved: Set<string>): Found[] {
	const found = new Map(filesIn(realFolder(cwd)).map((file) => [file.path, file]));
	// A path in a command or its output may be outside the project
	const start = text.slice(0, 100_000);
	const paths = (start.match(PATHS) ?? []).map((word) => process.platform === "win32" ? word : word.replace(/\\ /g, " "));
	for (const word of new Set([...paths, ...(start.match(QUOTED) ?? [])])) {
		const name = word.replace(/\.+$/, "");
		const unwrapped = name.replace(/^\(+|\)+$/g, "");
		for (const candidate of unwrapped === name ? [name] : [name, unwrapped]) {
			if (!isArtifact(candidate) || inSkipped(candidate)) continue;
			const file = look(absolute(candidate, cwd));
			if (file && !isDraft(file.path, cwd)) {
				found.set(file.path, file);
				break;
			}
		}
	}
	return [...found.values()].filter((file) => file.at >= since || moved.has(mark(file)));
}

/** The repository a folder is in, which can be another one than the project's. */
function repository(folder: string): string | undefined {
	if (existsSync(join(folder, ".git"))) return folder;
	return dirname(folder) === folder ? undefined : repository(dirname(folder));
}

/** Leaves out files that git tracks: a checkout or an edit changes those too, and they belong to the project. */
export async function untracked<File extends Found>(pi: ExtensionAPI, files: File[]): Promise<File[]> {
	const tracked = new Set<string>();
	const tops = new Map(files.map((file) => [file, repository(dirname(file.path))]));
	for (const top of new Set(tops.values())) {
		if (!top) continue;
		const own = files.filter((file) => tops.get(file) === top);
		// Asks by extension, since a checkout can change more files than fit on a command line
		const types = new Set(own.map((file) => `:(icase)*${extname(file.path)}`));
		const { code, stdout } = await pi.exec("git", ["ls-files", "-z", "--", ...types], { cwd: top, timeout: 5000 });
		if (!code) for (const path of stdout.split("\0")) tracked.add(join(top, path));
	}
	return files.filter((file) => !tracked.has(file.path));
}
