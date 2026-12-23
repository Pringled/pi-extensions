import { readFileSync } from "node:fs";

// TypeScript implementation of https://huggingface.co/minishlab/shimmer, a sparse retrieval model for the recall tool
export function loadShimmer(dir: URL) {
	const tokenizer = JSON.parse(readFileSync(new URL("tokenizer.json", dir), "utf8"));
	const config = JSON.parse(readFileSync(new URL("config.json", dir), "utf8"));
	const buffer = readFileSync(new URL("model.safetensors", dir));
	const headerLength = Number(buffer.readBigUInt64LE(0));
	const header = JSON.parse(buffer.subarray(8, 8 + headerLength).toString());
	const tensor = <T>(name: string, Type: new (b: ArrayBuffer) => T) => {
		const [from, to] = header[name].data_offsets;
		return new Type(buffer.buffer.slice(buffer.byteOffset + 8 + headerLength + from, buffer.byteOffset + 8 + headerLength + to) as ArrayBuffer);
	};
	const indptr = Array.from(tensor("embeddings.indptr", BigInt64Array), Number);
	const indices = tensor("embeddings.indices", Int32Array);
	const data = tensor("embeddings.data", Float32Array);
	const vocab = new Map<string, number>(Object.entries(tokenizer.model.vocab));
	const unknown = vocab.get(tokenizer.model.unk_token);
	// Each token's own code value, which weighs it in queries and in a document's length
	const own = new Float32Array(indptr.length - 1);
	for (let row = 0; row < own.length; row++) for (let k = indptr[row]; k < indptr[row + 1]; k++) if (indices[k] === row) own[row] = data[k];
	const { max_length: maxLength = Infinity, k1, length_exponent: lengthExponent, norm_coefficient: normCoefficient } = config;

	const isPunctuation = (c: string) => {
		const o = c.codePointAt(0)!;
		return (o >= 33 && o <= 47) || (o >= 58 && o <= 64) || (o >= 91 && o <= 96) || (o >= 123 && o <= 126) || /\p{P}/u.test(c);
	};
	const isCjk = (o: number) =>
		(o >= 0x4e00 && o <= 0x9fff) || (o >= 0x3400 && o <= 0x4dbf) || (o >= 0x20000 && o <= 0x2ceaf) || (o >= 0xf900 && o <= 0xfaff) || (o >= 0x2f800 && o <= 0x2fa1f);
	// BERT's normalizer, pre-tokenizer and WordPiece, leaving out unknown words
	function tokenize(text: string) {
		let clean = "";
		for (const c of text) {
			const o = c.codePointAt(0)!;
			if (o === 0 || o === 0xfffd || (/[\p{Cc}\p{Cf}]/u.test(c) && !/[\t\n\r]/.test(c))) continue;
			clean += /\s/.test(c) ? " " : isCjk(o) ? ` ${c} ` : c;
		}
		const ids: number[] = [];
		for (const piece of clean.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "").split(" ")) {
			const words: string[] = [];
			let word = "";
			for (const c of piece) {
				if (!isPunctuation(c)) word += c;
				else {
					if (word) words.push(word);
					words.push(c);
					word = "";
				}
			}
			if (word) words.push(word);
			for (const w of words) {
				const chars = [...w];
				const out: number[] = [];
				let start = 0;
				while (chars.length <= 100 && start < chars.length) {
					let end = chars.length;
					let id: number | undefined;
					for (; end > start; end--) if ((id = vocab.get((start ? "##" : "") + chars.slice(start, end).join(""))) !== undefined) break;
					if (end === start) break;
					out.push(id!);
					start = end;
				}
				ids.push(...(start === chars.length && chars.length <= 100 ? out : [unknown!]));
				if (ids.length >= maxLength) break;
			}
			if (ids.length >= maxLength) break;
		}
		return ids.slice(0, maxLength).filter((id) => id !== unknown);
	}
	const counts = (text: string) => {
		const m = new Map<number, number>();
		for (const id of tokenize(text)) m.set(id, (m.get(id) ?? 0) + 1);
		return m;
	};
	// The codes by column, so a query only looks at the tokens whose codes reach its own tokens
	const byColumn = new Map<number, [number, number][]>();
	for (let row = 0; row < own.length; row++)
		for (let k = indptr[row]; k < indptr[row + 1]; k++) {
			const list = byColumn.get(indices[k]) ?? [];
			list.push([row, data[k]]);
			byColumn.set(indices[k], list);
		}
	return {
		// A document as its distinct tokens, their counts and its length norm, which is all scoring needs and far smaller
		// than its full sparse vector
		document(text: string) {
			const c = counts(text);
			let length = 0;
			for (const [id, count] of c) length += count * own[id];
			return { ids: Int32Array.from(c.keys()), counts: Float32Array.from(c.values()), norm: Math.max(length, 1) ** -lengthExponent };
		},
		query(text: string) {
			const out = new Map<number, number>();
			for (const [id, count] of counts(text)) if (own[id] > 0) out.set(id, Math.sqrt(count) * own[id] ** normCoefficient);
			return out;
		},
		// The documents' scores for a query, the dot product of their vectors
		scores(query: Map<number, number>, documents: { ids: Int32Array; counts: Float32Array; norm: number }[]) {
			// For each token whose code reaches a query token: which query tokens, and how much
			const reach = new Map<number, [number, number][]>();
			for (const column of query.keys())
				for (const [row, value] of byColumn.get(column) ?? []) {
					const list = reach.get(row) ?? [];
					list.push([column, value]);
					reach.set(row, list);
				}
			return documents.map((doc) => {
				const sums = new Map<number, number>();
				for (let k = 0; k < doc.ids.length; k++) {
					const hits = reach.get(doc.ids[k]);
					if (hits) for (const [column, value] of hits) sums.set(column, (sums.get(column) ?? 0) + doc.counts[k] * value);
				}
				let score = 0;
				for (const [column, sum] of sums) if (sum > 0) score += query.get(column)! * ((k1 + 1) / (1 + k1 / (sum ** 0.7 * doc.norm)));
				return score;
			});
		},
	};
}
