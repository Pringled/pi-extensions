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
	/** Runs the step once for each of these, or for each item in the list that the step with this name ends with */
	each?: string | string[];
	/** How many of those run at the same time */
	max?: number;
	/** Whether another step runs for each item in this one's report */
	lists?: boolean;
}

export interface Result {
	id: string;
	text: string;
	failed: boolean;
}
/** Starts an agent, from a copy of a session when it gets one */
type Start = (step: Step, name: string, prompt: string, session?: string) => Promise<Result>;

const AT_ONCE = 4;
const MAX_ITEMS = 50;

const LIST = `Another agent runs for each item you list. End with that list, one item per line starting with "- ", with nothing after it. If there's nothing to list, end with a line that only says NONE.`;

/** The items of the list a report ends with, or undefined when it doesn't end with one */
function listed(report: string): string[] | undefined {
	const lines = report.trim().split("\n").filter((line) => line.trim() && !/^\s*```\w*\s*$/.test(line));
	if (/^\W*NONE\W*$/.test(lines.at(-1) ?? "")) return [];
	const items: string[] = [];
	for (let item; (item = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(lines.pop() ?? "")?.[1]); ) items.unshift(item.trim().replace(/^`([^`]+)`$/, "$1"));
	return items.length ? items : undefined;
}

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
		const { name, model, context, tools, skills, check, pause, worktree, each, max, ...rest } = typeof entry === "string" ? { name: entry } : (entry ?? {});
		if (typeof name !== "string" || !name || name === "fork") throw new Error(`a step needs a name, other than "fork"`);
		if (Object.keys(rest).length) throw new Error(`step ${name} has an unknown setting: ${Object.keys(rest).join(", ")}`);
		const file = found.has(name) ? undefined : agentFile(name);
		const prompt = found.get(name)?.trim() || file?.prompt;
		if (!prompt) throw new Error(`step ${name} needs a "# ${name}" section with its prompt, or an agent with that name`);

		const from = context ?? file?.context;
		if (from && from !== "fork" && !steps.has(from)) throw new Error(`step ${name} continues from ${from}, which isn't a step before it`);
		if (steps.get(from)?.each) throw new Error(`step ${name} can't continue from ${from}, which runs more than once`);

		if (check !== undefined && typeof check !== "string") throw new Error(`step ${name} needs a command for check`);
		if (max !== undefined && (!Number.isInteger(max) || max < 1 || !each)) throw new Error(`step ${name} needs a number of agents for max, and each to go with it`);
		if (each !== undefined && !Array.isArray(each)) {
			const source = steps.get(each);
			if (!source) throw new Error(`step ${name} runs for each item of ${each}, which isn't a step before it`);
			if (source.each) throw new Error(`step ${name} can't run for each item of ${each}, which gives more than one report`);
			source.lists = true;
		}
		return {
			name,
			prompt: shared ? `${shared}\n\n${prompt}` : prompt,
			model: model ?? file?.model,
			context: from,
			tools: nameList(tools ?? file?.tools),
			skills: nameList(skills ?? file?.skills),
			check: check ?? file?.check,
			pause,
			worktree: worktree ?? file?.worktree,
			each: Array.isArray(each) ? each.map(String) : each,
			max,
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
	/** The item it ran for, shortened */
	item?: string;
	/** How many reports there were when it started, which its session holds */
	before: number;
}
/** Where a run stopped, to continue from there */
export interface Progress {
	finished: string[];
	reports: Report[];
}
const titled = ({ name, item }: Report) => (item ? `${name} (${item})` : name);
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n");
const quote = (reports: Report[]) => join(...reports.map((report) => `${report.said === "pi" ? "The agent that works with the user checked the reports so far and says the following. It can be wrong, so check its claims about the code before you rely on them" : report.said ? "The user read the reports so far and says" : `Report from the ${titled(report)} step${report.failed ? ", which failed" : ""}`}:\n\n${report.text}`));

/** Runs the steps in order. Each gets the reports of the steps before it, and a step that fails or has pause ends the run. */
export async function runSteps(groups: Step[][], start: Start, progress?: Progress) {
	const reports = [...(progress?.reports ?? [])];
	const finished = [...(progress?.finished ?? [])];
	const notes: string[] = [];
	let last = reports.filter((report) => !report.said).slice(-1);

	/** What a step starts with: a session to continue from, and the reports which that doesn't hold yet */
	const given = (step: Step) => {
		const from = reports.find((report) => !report.said && report.name === step.context);
		return { before: reports.length, session: from?.id, fresh: from ? reports.slice(from.before).filter((report) => report !== from) : [...reports] };
	};

	const runEach = async (step: Step) => {
		const { before, session, fresh } = given(step);
		const source = reports.find((report) => report.name === step.each);
		const items = Array.isArray(step.each) ? step.each : listed(source!.text);
		const wrong = !items ? `${step.each} didn't end with a list` : items.length > MAX_ITEMS ? `${step.each ?? "each"} has ${items.length} items, and ${MAX_ITEMS} is the most` : undefined;
		if (wrong) return { failed: true, done: [{ id: "", name: step.name, text: `It didn't start: ${wrong}.`, failed: true, before }] };
		// Without the report the items come from, or each agent would see them all and do them all
		const context = quote(fresh.filter((report) => report !== source));
		const done: Report[] = [];
		let next = 0;
		const work = async () => {
			for (let i = next++; i < items!.length; i = next++) {
				const item = items![i];
				const name = `${step.name} ${i + 1}/${items!.length}`;
				const prompt = step.prompt.includes("$ITEM") ? step.prompt.replaceAll("$ITEM", () => item) : join(step.prompt, item);
				done[i] = { ...(await start(step, name, join(prompt, context), session)), name, item: item.length > 80 ? `${item.slice(0, 80)}…` : item, before };
			}
		};
		await Promise.all(Array.from({ length: Math.min(step.max ?? AT_ONCE, items!.length) }, work));
		// One agent that fails doesn't waste the work of the others
		const broken = done.filter((report) => report.failed).length;
		const failed = broken > 0 && broken === done.length;
		if (broken && !failed) notes.push(`${broken} of the ${done.length} ${step.name} agents failed.`);
		return { failed, done };
	};

	const runOne = async (step: Step) => {
		const { before, session, fresh } = given(step);
		const result = await start(step, step.name, join(step.prompt, quote(fresh), step.lists ? LIST : undefined), session);
		return { failed: result.failed, done: [{ ...result, name: step.name, before }] };
	};

	// An agent without steps runs as one step without a name
	const heading = (report: Report) => (report.name ? `**${titled(report)}**${report.failed ? " (failed)" : ""}` : undefined);
	const result = (shown: Report[], state: "done" | "failed" | "paused", failures: Report[] = []) => ({
		text: join(...(shown.length === 1 && state !== "failed" ? [shown[0].text] : shown.map((report) => join(heading(report), report.text))), ...notes),
		state,
		sessions: [...reports, ...failures].filter(({ id }) => id).map(({ name, id }) => ({ name, id })),
		progress: { finished, reports },
	});
	for (const group of groups) {
		const steps = group.filter((step) => !finished.includes(step.name));
		if (!steps.length) continue;
		const ran = await Promise.all(steps.map(async (step) => ({ step, ...(await (step.each ? runEach(step) : runOne(step))) })));
		const failures = ran.filter(({ failed }) => failed).flatMap(({ done }) => done);
		// A step that failed runs again when the user continues, so it doesn't count as finished
		const good = ran.filter(({ failed }) => !failed);
		finished.push(...good.map(({ step }) => step.name));
		reports.push(...good.flatMap(({ done }) => done));
		// A run that fails shows every report, so the work done before that isn't lost
		if (failures.length) return result([...reports, ...failures], "failed", failures);
		// Nothing ran when a list was empty, and then the report before it is still the last
		const done = good.flatMap(({ done }) => done);
		if (done.length) last = done;
		if (group.some((step) => step.pause)) return result(last, "paused");
	}
	return result(last, "done");
}
