// Indigo (EPAM) reaction atom-mapping service.
//
// This module exposes a tiny wrapper around the `indigo-ketcher` WebAssembly
// build. Its only job right now is to turn an *unmapped* reaction SMILES
// into a *mapped* one, so the rest of the extension (reaction center,
// retro-template, highlights) can operate on it.
//
// Design:
//   - Indigo loads lazily on first `mapReaction()` call — never on
//     extension activation. Its WASM binary is ~5 MB, so we don't want to
//     eat that cost until the user actually asks to map something.
//   - A single Promise-cached singleton avoids re-instantiating the WASM
//     module on every call.
//   - Errors are caught and returned in the result object rather than
//     thrown, so the panel / hover can show a friendly message without
//     wrapping every call site in try/catch.
//   - The Emscripten binding uses reference-counted `MapStringString`
//     objects that must be explicitly `.delete()`d — this wrapper is the
//     only place that touches those, so consumers never see them.

/**
 * Minimal shape of the Indigo Emscripten module we depend on. The npm
 * package doesn't ship TypeScript declarations, so we assert just the
 * pieces we call.
 */
interface IndigoModule {
	automap: (
		data: string,
		mode: 'discard' | 'keep' | 'alter' | 'clear',
		outputFormat: string,
		options: IndigoMapStringString
	) => string;
	MapStringString: new () => IndigoMapStringString;
}

interface IndigoMapStringString {
	set(key: string, value: string): void;
	get(key: string): string;
	delete(): void;
}

let indigo: IndigoModule | null = null;
let initPromise: Promise<IndigoModule> | null = null;

/**
 * Test-only: inject a fake Indigo module. Pass `null` to reset.
 */
export function __setIndigoForTesting(instance: IndigoModule | null): void {
	indigo = instance;
	initPromise = null;
}

/**
 * Lazy singleton loader for the Indigo WASM module.
 */
async function initIndigo(): Promise<IndigoModule> {
	if (indigo) {
		return indigo;
	}
	if (initPromise) {
		return initPromise;
	}
	// indigo-ketcher's entrypoint is a CommonJS module exporting a factory
	// function that returns a Promise resolving to the module.
	const factory: any = await import('indigo-ketcher');
	const factoryFn = factory.default ?? factory;
	initPromise = Promise.resolve(factoryFn()).then((instance: IndigoModule) => {
		indigo = instance;
		return instance;
	});
	return initPromise;
}

/** Result of a mapping attempt. `error` is set on failure; `mapped` is set on success. */
export interface MapResult {
	mapped?: string;
	error?: string;
}

/**
 * Compute atom-atom mapping for an unmapped reaction SMILES using Indigo's
 * `automap`. Always returns a MapResult — never throws.
 *
 * `mode` controls what happens to any existing map numbers in the input:
 *   - `'discard'` (default): drop any existing maps, compute fresh
 *   - `'keep'`: preserve existing maps, only fill in the gaps
 *   - `'alter'`: recompute, treating existing maps as hints
 *   - `'clear'`: strip maps and return the reaction unchanged
 */
export async function mapReaction(
	reactionSmiles: string,
	mode: 'discard' | 'keep' | 'alter' | 'clear' = 'discard'
): Promise<MapResult> {
	if (!reactionSmiles || !reactionSmiles.includes('>')) {
		return { error: 'Not a reaction SMILES (missing `>` separator).' };
	}

	let mod: IndigoModule;
	try {
		mod = await initIndigo();
	} catch (err) {
		return { error: `Failed to load Indigo: ${errMessage(err)}` };
	}

	const opts = new mod.MapStringString();
	try {
		const mapped = mod.automap(reactionSmiles, mode, 'smiles', opts);
		if (!mapped || typeof mapped !== 'string') {
			return { error: 'Indigo returned an empty result.' };
		}
		return { mapped };
	} catch (err) {
		return { error: friendlyMapError(errMessage(err)) };
	} finally {
		opts.delete();
	}
}

/**
 * Indigo's automap throws low-level valence/aromaticity errors on substrates
 * its mapper can't handle (e.g. some boronate esters). Surface a message that
 * makes sense in a hover/panel while keeping the raw detail in parentheses.
 */
function friendlyMapError(raw: string): string {
	return `Indigo could not auto-map this reaction. Its mapper can't handle certain groups (e.g. some boronate esters). Provide a pre-mapped reaction SMILES (with [atom:n] labels) to analyze it. (Indigo: ${raw})`;
}

function errMessage(err: unknown): string {
	if (err && typeof err === 'object' && 'message' in err) {
		return String((err as { message: unknown }).message);
	}
	return String(err);
}

/**
 * Split "R.R.R>...>P.P.P" into its reactant components plus the rest of the
 * reaction (arrow + agents + products). `.` only ever separates disjoint
 * molecules at the top level in SMILES — it never nests inside `()` or `[]`
 * — so a plain split is safe here.
 */
export function splitReactants(smiles: string): { reactants: string[]; rest: string } {
	const idx = smiles.indexOf('>');
	if (idx <= 0) {
		return { reactants: [smiles], rest: '' };
	}
	return {
		reactants: smiles.slice(0, idx).split('.'),
		rest: smiles.slice(idx),
	};
}

/**
 * Enumerate permutations of `arr`, stopping once `cap` permutations have
 * been produced. For 2 elements this returns the two orderings; for larger
 * arrays it yields lexicographic prefixes until the cap is hit.
 */
export function permutations<T>(arr: T[], cap: number): T[][] {
	if (arr.length <= 1) {
		return [arr.slice()];
	}
	if (arr.length === 2) {
		return [
			[arr[0], arr[1]],
			[arr[1], arr[0]],
		];
	}
	const results: T[][] = [];
	const helper = (curr: T[], remaining: T[]): void => {
		if (results.length >= cap) {
			return;
		}
		if (remaining.length === 0) {
			results.push(curr);
			return;
		}
		for (let i = 0; i < remaining.length && results.length < cap; i++) {
			helper(
				[...curr, remaining[i]],
				[...remaining.slice(0, i), ...remaining.slice(i + 1)]
			);
		}
	};
	helper([], arr);
	return results;
}

/**
 * Best-of-N mapping: run Indigo's automap on up to `cap` reactant
 * orderings, score each mapped result with the caller-supplied `score`
 * function (typically "number of bond changes — smaller is better"), and
 * return the minimum-scoring candidate.
 *
 * This works around a specific Indigo limitation: its automap is
 * sensitive to the order of disjoint components. When a reaction contains
 * two structurally-similar fragments (e.g. two phenyl rings in a Suzuki
 * coupling), Indigo may swap their identities depending on which comes
 * first — producing bogus "broken" bonds inside preserved substructures.
 * Trying multiple orderings and picking the one with the fewest bond
 * changes usually reveals the chemically correct assignment.
 *
 * Scoring is delegated to the caller so this module stays decoupled from
 * RDKit / the reaction analyzer. A score of `null` (from `score`) is
 * treated as "worst possible" so failing candidates fall to the back.
 */
export async function mapReactionBest(
	smiles: string,
	score: (mappedSmiles: string) => Promise<number | null>,
	options: {
		mode?: 'discard' | 'keep' | 'alter' | 'clear';
		cap?: number;
	} = {}
): Promise<MapResult> {
	const mode = options.mode ?? 'discard';
	const cap = options.cap ?? 6;

	const { reactants, rest } = splitReactants(smiles);

	// Nothing to permute → fall back to the single-shot path.
	if (reactants.length <= 1) {
		return mapReaction(smiles, mode);
	}

	const perms = permutations(reactants, cap);
	const candidates: { mapped: string; score: number }[] = [];
	let lastError: string | undefined;

	for (const perm of perms) {
		const permSmiles = perm.join('.') + rest;
		const result = await mapReaction(permSmiles, mode);
		if (!result.mapped) {
			lastError = result.error;
			continue;
		}
		let s: number;
		try {
			const scored = await score(result.mapped);
			s = scored ?? Number.MAX_SAFE_INTEGER;
		} catch {
			s = Number.MAX_SAFE_INTEGER;
		}
		candidates.push({ mapped: result.mapped, score: s });
	}

	if (candidates.length === 0) {
		return { error: lastError ?? 'Indigo could not auto-map this reaction.' };
	}

	// Stable pick: lowest score, first-encountered wins ties (i.e. the
	// caller's original reactant order is preferred when scores match).
	candidates.sort((a, b) => a.score - b.score);
	return { mapped: candidates[0].mapped };
}
