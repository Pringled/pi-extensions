import { basename } from "node:path";

// Quoted text, escapes and substitutions, which can hold anything that looks like the end of a command
const QUOTED = String.raw`'[^']*'|"(?:\\[^]|[^"\\])*"|\\[^]|\$\([^()]*\)`;
const WORDS = new RegExp(String.raw`(?:${QUOTED}|[^\s'"\\])+`, "g");
const SEPARATOR = new RegExp(String.raw`(${QUOTED})|&&|\|\||;|\n`, "g");
const HEREDOC = /(<<-?\s*(["']?)(\w+)\2[^\n]*)\n(?:[^]*?\n)??\s*\3(?=\n|$)/g;
// Shell syntax around other commands, which one name can't stand for
const SYNTAX = /^(?:for|while|until|if|case|select|function|do|done|then|else|fi|[({[!].*)$/;
const SETUP = new Set(["cd", "export", "set", "source", ".", "echo", "printf", "true", ":", "sleep", "exit"]);
const RUNNER_VALUES = /^(?:--(?:with|with-requirements|python|group|extra|project|package|directory|env-file|from|only-group)|-[pcC])$/;
// Programs whose next word says what they do
const SUBCOMMANDS = new Set(["git", "gh", "npm", "pnpm", "yarn", "bun", "cargo", "go", "docker", "kubectl", "gcloud", "uv", "make", "just", "brew", "ruff", "pre-commit", "terraform", "helm", "mvn", "gradle"]);

/** A command's words without what only sets it up, such as variables or "uv run --with pytest". */
function bareWords(words: string[]): string[] {
	let rest = words;
	const skipFlags = () => {
		while (rest[0]?.startsWith("-")) rest = rest.slice(RUNNER_VALUES.test(rest[0]) ? 2 : 1);
	};
	for (let before = -1; before !== rest.length; ) {
		before = rest.length;
		while (/^\w+=/.test(rest[0] ?? "")) rest = rest.slice(1);
		if (/^(?:time|nohup|env|command)$/.test(rest[0] ?? "")) rest = rest.slice(1);
		if (rest[0] === "timeout") {
			rest = rest.slice(1);
			skipFlags();
			rest = rest.slice(1);
		}
		if ((rest[0] === "uv" && rest[1] === "run") || rest[0] === "uvx" || rest[0] === "npx") {
			rest = rest.slice(rest[0] === "uv" ? 2 : 1);
			skipFlags();
		}
		if (/^python3?$/.test(rest[0] ?? "") && rest[1] === "-m") rest = rest.slice(2);
	}
	return rest;
}

const SCRIPT = /^(?:python|node|ruby|perl|bash|sh|zsh)(?:3(?:\.\d+)?)?$/;
const isInline = (words: string[]) => SCRIPT.test(words[0]) && words.some((word, i) => i > 0 && /^(?:-c|-e|<<.*)$/.test(word));
const inlineName = (words: string[]) => `${/^[a-z]+/.exec(words[0])![0].replace(/^(?:ba|z)?sh$/, "shell")} script`;

/**
 * What a shell command runs, without what only sets it up: the whole of a lone command, or the names of chained ones.
 * Undefined for loops and other syntax that can't be named, so the caller can show it as it is.
 */
export function commandNames(command: string): { whole?: string; names: string[] } | undefined {
	const parts: string[] = [];
	let from = 0;
	const text = command.trim().replace(HEREDOC, "$1").replace(/\\\n\s*/g, " ").replace(/^\s*#.*$/gm, "");
	for (const match of text.matchAll(SEPARATOR)) {
		if (match[1] !== undefined) continue;
		parts.push(text.slice(from, match.index));
		from = match.index + match[0].length;
	}
	parts.push(text.slice(from));

	const commands: string[][] = [];
	for (const part of parts) {
		const words = bareWords(part.match(WORDS) ?? []);
		if (!words.length || SETUP.has(words[0])) continue;
		if (SYNTAX.test(words[0]) || !/^[\w.+~/@-]+$/.test(words[0])) return undefined;
		commands.push(words);
	}
	if (!commands.length) return undefined;
	const names = commands.map((words) => {
		if (isInline(words)) return inlineName(words);
		const program = basename(words[0]);
		const pipe = words.indexOf("|");
		const args = words.slice(1, pipe < 0 ? undefined : pipe);
		if (SCRIPT.test(program)) {
			const file = args.find((arg) => !arg.startsWith("-"));
			return args.includes("--test") || !file ? [program, ...args.slice(0, 1)].join(" ") : basename(file);
		}
		if (!SUBCOMMANDS.has(program)) return program;
		const named = args.filter((arg, i) => /^[a-z][\w:-]*$/.test(arg) && !/^-[a-zA-Z]$/.test(args[i - 1] ?? ""));
		return [program, ...named.slice(0, /^(?:gh|gcloud)$/.test(program) || named[0] === "run" ? 2 : 1)].join(" ");
	});
	return { whole: commands.length === 1 ? (isInline(commands[0]) ? names[0] : commands[0].join(" ")) : undefined, names };
}

/** "git status, git diff ×2 and rg", or undefined when there are too many to read at a glance. */
export function listNames(names: string[]): string | undefined {
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	const list = [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
	const text = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
	return list.length > 4 || text.length > 60 ? undefined : text;
}
