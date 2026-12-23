/** One agent of a file with steps */
export interface Step {
	name: string;
	prompt: string;
	model?: string;
	/** "fork" continues from this conversation, an earlier step's name from that step's session */
	context?: string;
	/** The only tools it gets, separated by commas */
	tools?: string;
	/** Whether it works in its own copy of the repo */
	worktree?: boolean;
	/** Runs the step once for each of these, or for each item in the list that the step with this name ends with */
	each?: string | string[];
	/** How many of those run at the same time */
	max?: number;
	/** Whether another step runs for each item in this one's report */
	lists?: boolean;
}
/** Steps that run at the same time, often just one. With rounds, they discuss: each round they see what the others said */
export interface Group {
	steps: Step[];
	rounds?: number;
}

export interface Result {
	id: string;
	text: string;
	failed: boolean;
}
/** Starts an agent, from a copy of a session or carrying on in one */
type Start = (step: Step, name: string, prompt: string, session?: { fork?: string; resume?: string }) => Promise<Result>;

const AT_ONCE = 4;
const MAX_ITEMS = 50;
const MAX_ROUNDS = 10;

const LIST = `Another agent runs for each item you list. End with that list, one item per line starting with "- ", with nothing after it. If there's nothing to list, end with a line that only says NONE.`;

/** The items of the list a report ends with, or undefined when it doesn't end with one */
function listed(report: string): string[] | undefined {
	const lines = report.trim().split("\n").filter((line) => line.trim() && !/^\s*```\w*\s*$/.test(line));
	if (/^\W*NONE\W*$/.test(lines.at(-1) ?? "")) return [];
	const items: string[] = [];
	for (let item; (item = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(lines.pop() ?? "")?.[1]); ) items.unshift(item.trim().replace(/^`([^`]+)`$/, "$1"));
	return items.length ? items : undefined;
}

/** Tools as Pi's --tools wants them, from a list or from text with commas */
export const toolList = (tools: unknown) => (tools === undefined || tools === null ? undefined : [tools].flat().join(",").split(",").map((tool) => tool.trim()).filter(Boolean).join(","));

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
 * Reads the steps in a file's frontmatter. A step's prompt is its "# name" section, or else the agent file with that name.
 */
export function parseSteps(list: unknown, body: string, agentFile: (name: string) => Omit<Step, "name"> | undefined): Group[] {
	if (!Array.isArray(list) || !list.length) throw new Error("steps needs a list of steps");
	const { shared, found } = sections(body);
	const steps = new Map<string, Step>();
	const discussing = new Set<string>();

	const parse = (entry: any): Step => {
		const { name, model, context, tools, worktree, each, max, ...rest } = typeof entry === "string" ? { name: entry } : (entry ?? {});
		if (typeof name !== "string" || !name || name === "fork") throw new Error(`a step needs a name, other than "fork"`);
		if (Object.keys(rest).length) throw new Error(`step ${name} has an unknown setting: ${Object.keys(rest).join(", ")}`);
		const file = found.has(name) ? undefined : agentFile(name);
		const prompt = found.get(name)?.trim() || file?.prompt;
		if (!prompt) throw new Error(`step ${name} needs a "# ${name}" section with its prompt, or an agent with that name`);

		const from = context ?? file?.context;
		if (from && from !== "fork" && !steps.has(from)) throw new Error(`step ${name} continues from ${from}, which isn't a step before it`);
		if (steps.get(from)?.each) throw new Error(`step ${name} can't continue from ${from}, which runs more than once`);

		if (max !== undefined && (!Number.isInteger(max) || max < 1 || !each)) throw new Error(`step ${name} needs a number of agents for max, and each to go with it`);
		if (each !== undefined && !Array.isArray(each)) {
			const source = steps.get(each);
			if (!source) throw new Error(`step ${name} runs for each item of ${each}, which isn't a step before it`);
			if (source.each || discussing.has(each)) throw new Error(`step ${name} can't run for each item of ${each}, which gives more than one report`);
			source.lists = true;
		}
		return {
			name,
			prompt: shared ? `${shared}\n\n${prompt}` : prompt,
			model: model ?? file?.model,
			context: from,
			tools: toolList(tools ?? file?.tools),
			worktree: worktree ?? file?.worktree,
			each: Array.isArray(each) ? each.map(String) : each,
			max,
		};
	};

	const groups = list.map((item): Group => {
		const kind = item?.discuss !== undefined ? "discuss" : item?.parallel !== undefined ? "parallel" : undefined;
		const { [kind ?? ""]: members = [item], rounds, ...rest } = kind ? item : {};
		if (!Array.isArray(members) || !members.length) throw new Error(`${kind} needs a list of steps`);
		if (Object.keys(rest).length || (kind === "parallel" && rounds !== undefined)) throw new Error(`${kind} takes no other settings${kind === "discuss" ? " than rounds" : ""}, set them on its steps`);
		const parsed = members.map(parse);
		if (kind === "discuss") {
			if (parsed.length < 2) throw new Error("discuss needs at least two steps");
			if (rounds !== undefined && !(Number.isInteger(rounds) && rounds >= 1 && rounds <= MAX_ROUNDS)) throw new Error(`rounds needs a number from 1 to ${MAX_ROUNDS}`);
			const odd = parsed.find((step) => step.each || step.worktree);
			if (odd) throw new Error(`step ${odd.name} is in a discussion, where each and worktree don't work`);
			for (const { name } of parsed) discussing.add(name);
		}
		for (const step of parsed) {
			if (steps.has(step.name)) throw new Error(`it has two steps called ${step.name}`);
			steps.set(step.name, step);
		}
		return { steps: parsed, rounds: kind === "discuss" ? (rounds ?? 2) : undefined };
	});
	const unused = [...found.keys()].find((name) => !steps.has(name));
	if (unused) throw new Error(`no step uses its "# ${unused}" section`);
	return groups;
}

interface Report extends Result {
	name: string;
	/** The item it ran for, shortened */
	item?: string;
}
const titled = ({ name, item }: Report) => (item ? `${name} (${item})` : name);
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n");
const quote = (reports: Report[]) => join(...reports.map((report) => `Report from the ${titled(report)} step${report.failed ? ", which failed" : ""}:\n\n${report.text}`));

/** Runs the steps in order. Each gets the reports of the steps before it, and a step that fails ends the run. */
export async function runSteps(groups: Group[], start: Start) {
	// before is how many reports there were when a step started, which its session holds
	const reports: (Report & { before: number })[] = [];
	let last: Report[] = [];
	let failed = false;
	const notes: string[] = [];

	/** What a step starts with: a session to continue from, and the reports which that doesn't hold yet */
	const given = (step: Step) => {
		const from = reports.find((report) => report.name === step.context);
		return { fork: from?.id, fresh: from ? reports.slice(from.before).filter((report) => report !== from) : [...reports] };
	};

	const runEach = async (step: Step): Promise<Report[]> => {
		const { fork, fresh } = given(step);
		const source = reports.find((report) => report.name === step.each);
		const items = Array.isArray(step.each) ? step.each : listed(source!.text);
		const wrong = !items ? `${step.each} didn't end with a list` : items.length > MAX_ITEMS ? `${step.each ?? "each"} has ${items.length} items, and ${MAX_ITEMS} is the most` : undefined;
		if (wrong) {
			failed = true;
			return [{ id: "", name: step.name, text: `It didn't start: ${wrong}.`, failed: true }];
		}
		// Without the report the items come from, or each agent would see them all and do them all
		const context = quote(fresh.filter((report) => report !== source));
		const done: Report[] = [];
		let next = 0;
		const work = async () => {
			for (let i = next++; i < items!.length; i = next++) {
				const item = items![i];
				const name = `${step.name} ${i + 1}/${items!.length}`;
				const prompt = step.prompt.includes("$ITEM") ? step.prompt.replaceAll("$ITEM", () => item) : join(step.prompt, item);
				done[i] = { ...(await start(step, name, join(prompt, context), { fork })), name, item: item.length > 80 ? `${item.slice(0, 80)}…` : item };
			}
		};
		await Promise.all(Array.from({ length: Math.min(step.max ?? AT_ONCE, items!.length) }, work));
		// One agent that fails doesn't waste the work of the others
		const broken = done.filter((report) => report.failed).length;
		if (broken && broken === done.length) failed = true;
		else if (broken) notes.push(`${broken} of the ${done.length} ${step.name} agents failed.`);
		return done;
	};

	const discuss = async (steps: Step[], rounds: number): Promise<Report[]> => {
		let said: Report[] = [];
		for (let round = 1; round <= rounds; round++) {
			const ending = round === rounds ? "This is the last round, so give your final view: what you'd do, and what you still disagree on." : "Answer the others' points. Say so when a better argument changes your mind, but don't agree just to agree, and bring up what everyone has missed so far.";
			said = await Promise.all(
				steps.map(async (step, i) => {
					const others = steps.filter((other) => other !== step).map((other) => other.name).join(", ");
					const { fork, fresh } = given(step);
					const prompt =
						round === 1
							? join(step.prompt, quote(fresh), `You're ${step.name} in a discussion of ${rounds} round${rounds > 1 ? "s" : ""} with ${others}. Everyone answers at the same time, and then reads what the others said. Give your view.`)
							: join(...said.filter((_, other) => other !== i).map((report) => `${report.name} said:\n\n${report.text}`), ending);
					const result = await start(step, `${step.name} ${round}/${rounds}`, prompt, round === 1 ? { fork } : { resume: said[i].id });
					return { ...result, name: step.name };
				}),
			);
			if (said.some((report) => report.failed)) {
				failed = true;
				break;
			}
		}
		return said;
	};

	const runOne = async (step: Step): Promise<Report[]> => {
		const { fork, fresh } = given(step);
		const result = await start(step, step.name, join(step.prompt, quote(fresh), step.lists ? LIST : undefined), { fork });
		if (result.failed) failed = true;
		return [{ ...result, name: step.name }];
	};

	for (const { steps, rounds } of groups) {
		const done = rounds ? await discuss(steps, rounds) : (await Promise.all(steps.map((step) => (step.each ? runEach(step) : runOne(step))))).flat();
		// Nothing ran when a list was empty, and then the report before it is still the last
		if (done.length) last = done;
		reports.push(...done.map((report) => ({ ...report, before: reports.length })));
		if (failed) break;
	}
	const text = last.length === 1 && !failed ? last[0].text : join(...last.map((report) => (report.name ? `**${titled(report)}**${report.failed ? " (failed)" : ""}\n\n${report.text}` : report.text)));
	return { text: join(text, ...notes), failed, sessions: reports.filter(({ id }) => id).map(({ name, id }) => ({ name, id })) };
}
