/** One agent of a file with steps */
export interface Step {
	name: string;
	prompt: string;
	model?: string;
	/** "fork" continues from this conversation, an earlier step's name from that step's session */
	context?: string;
	/** The only tools it gets, separated by commas */
	tools?: string;
	/** The skills whose instructions it gets, separated by commas */
	skills?: string;
	/** A command that has to pass before it's done */
	check?: string;
	/** Whether the run stops after it, for the user to look and continue */
	pause?: boolean;
	/** Whether it works in its own copy of the repo */
	worktree?: boolean;
}

export interface Result {
	id: string;
	text: string;
	failed: boolean;
}
/** Starts an agent, from a copy of a session when it gets one */
type Start = (step: Step, prompt: string, session?: string) => Promise<Result>;

/** Names of tools or skills, separated by commas, from a list or from text with commas */
export const nameList = (names: unknown) => (names === undefined || names === null ? undefined : [names].flat().join(",").split(",").map((name) => name.trim()).filter(Boolean).join(","));

/** Splits a file's body at its "# name" headings, leaving out ones in code blocks. Text above the first goes to every step. */
function sections(body: string) {
	const found = new Map<string, string>();
	let shared = "";
	let name: string | undefined;
	// The marks that opened the code block we're in, which only as many of the same close
	let fence = "";
	for (const line of body.split("\n")) {
		const [, marks = "", info = ""] = /^\s*(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line) ?? [];
		if (!fence) fence = marks;
		else if (marks.startsWith(fence) && !info.trim()) fence = "";
		const heading = fence ? undefined : /^# +(.+?)\s*$/.exec(line)?.[1];
		if (heading) {
			if (found.has(heading)) throw new Error(`it has two "# ${heading}" sections`);
			found.set((name = heading), "");
		} else if (name === undefined) shared += `${line}\n`;
		else found.set(name, `${found.get(name)}${line}\n`);
	}
	return { shared: shared.trim(), found };
}

/**
 * Reads the steps in a file's frontmatter, in groups that run at the same time. A step's prompt is its "# name" section, or else the agent file with that name.
 */
export function parseSteps(list: unknown, body: string, agentFile: (name: string) => Omit<Step, "name"> | undefined): Step[][] {
	if (!Array.isArray(list) || !list.length) throw new Error("steps needs a list of steps");
	const { shared, found } = sections(body);
	const steps = new Map<string, Step>();

	const parse = (entry: any): Step => {
		const { name, model, context, tools, skills, check, pause, worktree, ...rest } = typeof entry === "string" ? { name: entry } : (entry ?? {});
		if (typeof name !== "string" || !name || name === "fork") throw new Error(`a step needs a name, other than "fork"`);
		if (Object.keys(rest).length) throw new Error(`step ${name} has an unknown setting: ${Object.keys(rest).join(", ")}`);
		const file = found.has(name) ? undefined : agentFile(name);
		const prompt = found.get(name)?.trim() || file?.prompt;
		if (!prompt) throw new Error(`step ${name} needs a "# ${name}" section with its prompt, or an agent with that name`);

		const from = context ?? file?.context;
		if (from && from !== "fork" && !steps.has(from)) throw new Error(`step ${name} continues from ${from}, which isn't a step before it`);
		if (check !== undefined && typeof check !== "string") throw new Error(`step ${name} needs a command for check`);
		const modelName = model ?? file?.model;
		if (modelName !== undefined && typeof modelName !== "string") throw new Error(`step ${name} needs a string for model`);
		for (const [setting, value] of [["pause", pause], ["worktree", worktree ?? file?.worktree]] as const) {
			if (value !== undefined && typeof value !== "boolean") throw new Error(`step ${name} needs a boolean for ${setting}`);
		}
		return {
			name,
			prompt: shared ? `${shared}\n\n${prompt}` : prompt,
			model: modelName,
			context: from,
			tools: nameList(tools ?? file?.tools),
			skills: nameList(skills ?? file?.skills),
			check: check ?? file?.check,
			pause,
			worktree: worktree ?? file?.worktree,
		};
	};

	const groups = list.map((item) => {
		const { parallel: members, ...rest } = item?.parallel === undefined ? { parallel: [item] } : item;
		if (!Array.isArray(members) || !members.length) throw new Error("parallel needs a list of steps");
		if (Object.keys(rest).length) throw new Error("parallel takes no other settings, set them on its steps");
		const parsed = members.map(parse);
		for (const step of parsed) {
			if (steps.has(step.name)) throw new Error(`it has two steps called ${step.name}`);
			steps.set(step.name, step);
		}
		return parsed;
	});
	const end = groups.at(-1)!.find((step) => step.pause);
	if (end) throw new Error(`step ${end.name} has pause, but no step comes after it`);
	const unused = [...found.keys()].find((name) => !steps.has(name));
	if (unused) throw new Error(`no step uses its "# ${unused}" section`);
	return groups;
}

interface Report extends Result {
	name: string;
	/** Who said this when continuing, the user or the Pi they work with, when it isn't a step's report */
	said?: "user" | "pi";
	/** How many reports there were when it started, which its session holds */
	before: number;
}
/** Where a run stopped, to continue from there */
export interface Progress {
	finished: string[];
	reports: Report[];
}
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n");
const quote = (reports: Report[]) => join(...reports.map((report) => `${report.said === "pi" ? "The agent that works with the user checked the reports so far and says the following. It can be wrong, so check its claims about the code before you rely on them" : report.said ? "The user read the reports so far and says" : `Report from the ${report.name} step${report.failed ? ", which failed" : ""}`}:\n\n${report.text}`));

/** Runs the steps in order. Each gets the reports of the steps before it, and a step that fails or has pause ends the run. */
export async function runSteps(groups: Step[][], start: Start, progress?: Progress) {
	const reports = [...(progress?.reports ?? [])];
	const finished = [...(progress?.finished ?? [])];
	let last = reports.filter((report) => !report.said).slice(-1);

	const run = async (step: Step): Promise<Report> => {
		// It continues from a session or starts anew, and gets the reports which that doesn't hold yet
		const from = reports.find((report) => !report.said && report.name === step.context);
		const fresh = from ? reports.slice(from.before).filter((report) => report !== from) : reports;
		const before = reports.length;
		return { ...(await start(step, join(step.prompt, quote(fresh)), from?.id)), name: step.name, before };
	};

	// An agent without steps runs as one step without a name
	const heading = (report: Report) => (report.name ? `**${report.name}**${report.failed ? " (failed)" : ""}` : undefined);
	const result = (shown: Report[], state: "done" | "failed" | "paused", failures: Report[] = []) => ({
		text: join(...(shown.length === 1 && state !== "failed" ? [shown[0].text] : shown.map((report) => join(heading(report), report.text)))),
		state,
		sessions: [...reports, ...failures].filter(({ id }) => id).map(({ name, id }) => ({ name, id })),
		progress: { finished, reports },
	});
	for (const group of groups) {
		const steps = group.filter((step) => !finished.includes(step.name));
		if (!steps.length) continue;
		const ran = await Promise.all(steps.map(run));
		const failures = ran.filter(({ failed }) => failed);
		// A step that failed runs again when the user continues, so it doesn't count as finished
		const good = ran.filter(({ failed }) => !failed);
		finished.push(...good.map(({ name }) => name));
		reports.push(...good);
		// A run that fails shows every report, so the work done before that isn't lost
		if (failures.length) return result([...reports, ...failures], "failed", failures);
		last = good;
		if (group.some((step) => step.pause)) return result(last, "paused");
	}
	return result(last, "done");
}
