/** One agent of a file with steps */
export interface Step {
	name: string;
	prompt: string;
	model?: string;
	/** "fork" continues from this conversation, an earlier step's name from that step's session */
	context?: string;
}

export interface Result {
	id: string;
	text: string;
	failed: boolean;
}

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
 * Reads the steps in a file's frontmatter, as groups that run at the same time, often of just one step.
 * A step's prompt is its "# name" section, or else the agent file with that name.
 */
export function parseSteps(list: unknown, body: string, agentFile: (name: string) => Omit<Step, "name"> | undefined): Step[][] {
	if (!Array.isArray(list) || !list.length) throw new Error("steps needs a list of steps");
	const { shared, found } = sections(body);
	const names = new Set<string>();
	const groups = list.map((item) => {
		const group = item?.parallel ?? [item];
		if (!Array.isArray(group) || !group.length) throw new Error("parallel needs a list of steps");
		if (item?.parallel && Object.keys(item).length > 1) throw new Error("parallel takes no other settings, set them on its steps");
		const steps = group.map((entry): Step => {
			const { name, model, context, ...rest } = typeof entry === "string" ? { name: entry } : (entry ?? {});
			if (typeof name !== "string" || !name || name === "fork") throw new Error(`a step needs a name, other than "fork"`);
			if (Object.keys(rest).length) throw new Error(`step ${name} has an unknown setting: ${Object.keys(rest).join(", ")}`);
			const file = found.has(name) ? undefined : agentFile(name);
			const prompt = found.get(name)?.trim() || file?.prompt;
			if (!prompt) throw new Error(`step ${name} needs a "# ${name}" section with its prompt, or an agent with that name`);
			const from = context ?? file?.context;
			if (from && from !== "fork" && !names.has(from)) throw new Error(`step ${name} continues from ${from}, which isn't a step before it`);
			return { name, prompt: shared ? `${shared}\n\n${prompt}` : prompt, model: model ?? file?.model, context: from };
		});
		for (const { name } of steps) {
			if (names.has(name)) throw new Error(`it has two steps called ${name}`);
			names.add(name);
		}
		return steps;
	});
	const unused = [...found.keys()].find((name) => !names.has(name));
	if (unused) throw new Error(`no step uses its "# ${unused}" section`);
	return groups;
}

/** Runs the steps in order. Each gets the reports of the steps before it, and a step that fails ends the run. */
export async function runSteps(groups: Step[][], start: (step: Step, reports: string, session?: string) => Promise<Result>) {
	// A step's session holds the reports from before it started, so one that continues from it isn't given those again
	const reports: (Result & { name: string; before: number })[] = [];
	let last: typeof reports = [];
	for (const group of groups) {
		last = await Promise.all(
			group.map(async (step) => {
				const from = reports.find((report) => report.name === step.context);
				const fresh = from ? reports.slice(from.before).filter((report) => report !== from) : reports;
				const result = await start(step, fresh.map((report) => `Report from the ${report.name} step:\n\n${report.text}`).join("\n\n"), from?.id);
				return { name: step.name, ...result, before: reports.length };
			}),
		);
		reports.push(...last);
		if (last.some((report) => report.failed)) break;
	}
	const failed = last.some((report) => report.failed);
	const text = last.length === 1 && !failed ? last[0].text : last.map((report) => (report.name ? `**${report.name}**${report.failed ? " (failed)" : ""}\n\n${report.text}` : report.text)).join("\n\n");
	return { text, failed, sessions: reports.map(({ name, id }) => ({ name, id })) };
}
