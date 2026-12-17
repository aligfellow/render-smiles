/**
 * Reaction analysis: parse atom-mapped reaction SMILES, identify the reaction
 * center (broken / formed / changed bonds), and produce per-component highlight
 * data suitable for RDKit.js `get_svg_with_highlights`.
 *
 * Pure TypeScript. The only external dependency is an RDKit.js instance passed
 * in for bond-connectivity extraction; all other logic is unit-testable without
 * loading the WebAssembly module.
 */

// ─── Types ───────────────────────────────────────────────────────────────

export interface ParsedAtom {
	/** Index of this atom in RDKit's atom ordering (== SMILES order). */
	idx: number;
	/** Atom map number as declared in the SMILES `[X:N]` token. 0 = unmapped. */
	mapNum: number;
	/** Atomic number (e.g., 6 for C). May be 0 for query atoms. */
	atomicNum: number;
	/** Formal charge. */
	charge: number;
	/**
	 * Total hydrogen count as computed by RDKit (implicit + explicit-in-brackets).
	 * RDKit's CommonChem consolidates both into the `impHs` field, so this
	 * matches what RDChiral/ASKCOS-style templates want.
	 */
	numHs: number;
	/**
	 * Aromatic flag inferred from the source SMILES token (lowercase = aromatic).
	 * We track this at atom granularity because RDKit's JSON payload doesn't
	 * always mark aromaticity on bonds (kekulization varies), whereas the
	 * SMILES token case is deterministic.
	 */
	aromatic: boolean;
}

export interface ParsedBond {
	beginIdx: number;
	endIdx: number;
	/** Bond order: 1, 2, 3. Aromatic bonds are surfaced as 1 with isAromatic=true unless kekulized. */
	order: number;
	isAromatic: boolean;
}

export interface ParsedComponent {
	smiles: string;
	atoms: ParsedAtom[];
	bonds: ParsedBond[];
	/**
	 * True when RDKit couldn't parse this SMILES fragment (e.g. an invented
	 * agent formula like `[H2SO4]`). Renderers should draw a text-only
	 * placeholder rather than a molecule for these. Analysis passes should
	 * treat them as contributing zero atoms.
	 */
	unparseable?: boolean;
}

export interface ParsedReaction {
	reactants: ParsedComponent[];
	agents: ParsedComponent[];
	products: ParsedComponent[];
}

export type ReactionParseError = { error: string };

export type BondChangeKind = 'broken' | 'formed' | 'changed';

export interface BondChange {
	/** Sorted ascending (mapA < mapB). */
	mapA: number;
	mapB: number;
	kind: BondChangeKind;
	/** Order in the reactant side (present for 'broken' and 'changed'). */
	beforeOrder?: number;
	/** Order in the product side (present for 'formed' and 'changed'). */
	afterOrder?: number;
	/**
	 * True when one endpoint is unmapped (mapB === 0). Indicates a bond to a
	 * leaving / arriving group whose atoms aren't tracked across sides.
	 * When true, `kind` is either 'broken' (lost on reactant side) or 'formed'
	 * (gained on product side).
	 */
	external?: boolean;
	/**
	 * True when *both* endpoints are mapped but neither appears on the other
	 * side of the reaction — i.e., the bond is entirely internal to a
	 * leaving group (or an arriving group). These are bookkeeping noise
	 * from a chemist's point of view: a Boc removal breaks *one* N–C bond;
	 * the six bonds within the Boc itself aren't "broken by the mechanism",
	 * the leaving group just departs intact. Consumers reporting a
	 * chemically meaningful count should filter with `!internal`.
	 */
	internal?: boolean;
	/**
	 * True when the analyzer detected this bond change is a mapping
	 * artifact (paired broken+formed swap around structurally equivalent
	 * atoms — see `detectSymmetricSwaps`) rather than real chemistry.
	 * Excluded from counts, highlights, routing, and template extraction.
	 * Surfaced separately via `ReactionCenter.mappingIssues`.
	 */
	masked?: boolean;
}

export type RgbColor = [number, number, number];

/** Highlight payload for a single component, sized for RDKit's draw options. */
export interface ComponentHighlight {
	atomIdxs: number[];
	bondIdxs: number[];
	atomColorMap: Record<number, RgbColor>;
	bondColorMap: Record<number, RgbColor>;
}

export interface ReactionCenter {
	/**
	 * Atoms that participate in a chemically meaningful bond change —
	 * i.e., atoms in `commonMapNums` (present on both sides) that are an
	 * endpoint of at least one non-internal bond change, or whose formal
	 * charge changed. These are the "real" reaction centers that drive
	 * template extraction's radius expansion and get full RDChiral
	 * `[atom;H;D;+q]` constraints.
	 */
	reactingAtomMapNums: Set<number>;
	/**
	 * Atoms whose map number appears on only *one* side of the reaction —
	 * i.e., atoms of leaving groups (present in reactants but not in
	 * products) or arriving groups (products but not reactants). These
	 * atoms render bare (no map, no constraints) in RDChiral-style
	 * templates and attach flat to the subgraph (no radius expansion from
	 * them). Highlighting still colors them so chemists can see the whole
	 * departing / arriving fragment.
	 */
	leavingGroupMapNums: Set<number>;
	bondChanges: BondChange[];
	/** One entry per reactant component, in original order. */
	reactantHighlights: ComponentHighlight[];
	/** One entry per product component, in original order. */
	productHighlights: ComponentHighlight[];
	/**
	 * Non-empty when the input atom mapping has quality problems. Two kinds:
	 *   • `elementMismatch` — the same map number labels different elements on
	 *     the two sides (chemically impossible; the mapping is broken).
	 *   • `symmetricSwap` — a pair of "broken"+"formed" bond changes was
	 *     detected in which two structurally equivalent atoms simply swapped
	 *     their bonding partners (typical of aromatic rings with symmetric
	 *     atoms whose map numbers were assigned independently per side). We
	 *     mask the swap out of the reaction center so the template reflects
	 *     real chemistry, but surface the issue so the user knows the input
	 *     mapping is ambiguous and could be re-computed.
	 */
	mappingIssues: MappingIssue[];
}

export type MappingIssue = ElementMismatchIssue | DuplicateMapNumIssue | SymmetricSwapIssue;

export interface ElementMismatchIssue {
	kind: 'elementMismatch';
	mapNum: number;
	/** Atomic-number → element-symbol on each side (differ, hence the issue). */
	reactantSymbol: string;
	productSymbol: string;
	reactantAtomicNum: number;
	productAtomicNum: number;
}

export interface DuplicateMapNumIssue {
	kind: 'duplicateMapNum';
	mapNum: number;
	/** Side on which the map number is reused across multiple atoms. */
	side: 'reactant' | 'product';
}

export interface SymmetricSwapIssue {
	kind: 'symmetricSwap';
	/** All map numbers involved in the detected swap(s). */
	mapNums: number[];
}

/**
 * A "hard" mapping issue means the mapping is chemically inconsistent
 * (same map number labels different elements). In that case downstream
 * analysis and template extraction should be skipped. "Soft" issues (e.g.
 * `symmetricSwap`) are informational — the analyzer already compensated
 * for them, so callers should still surface the warning but proceed.
 */
export function hasHardMappingIssues(issues: readonly MappingIssue[]): boolean {
	return issues.some(i => i.kind === 'elementMismatch' || i.kind === 'duplicateMapNum');
}

// ─── Palette (v0.1 defaults; will be overridable via settings later) ─────

export const COLOR_BROKEN: RgbColor = [0.85, 0.20, 0.20];  // red
export const COLOR_FORMED: RgbColor = [0.20, 0.65, 0.30];  // green
export const COLOR_CHANGED: RgbColor = [0.95, 0.60, 0.15]; // orange

// ─── Splitting ───────────────────────────────────────────────────────────

/**
 * Split a reaction SMILES into reactants / agents / products.
 * Reaction SMILES uses exactly two top-level `>` separators:
 *   reactants>agents>products   (agents may be empty for `>>`).
 * Returns null if the input is not a valid reaction SMILES.
 */
export function splitReactionSmiles(
	smiles: string
): { reactants: string[]; agents: string[]; products: string[] } | null {
	// Locate top-level `>` positions. In SMILES, `>` never appears inside `[]`,
	// `()`, or as a bond symbol, so a linear scan is sufficient.
	const gts: number[] = [];
	for (let i = 0; i < smiles.length; i++) {
		if (smiles[i] === '>') {
			gts.push(i);
		}
	}
	if (gts.length !== 2) {
		return null;
	}

	const reactantsStr = smiles.substring(0, gts[0]);
	const agentsStr = smiles.substring(gts[0] + 1, gts[1]);
	const productsStr = smiles.substring(gts[1] + 1);

	return {
		reactants: reactantsStr ? reactantsStr.split('.') : [],
		agents: agentsStr ? agentsStr.split('.') : [],
		products: productsStr ? productsStr.split('.') : [],
	};
}

// ─── Atom-map extraction (deterministic, RDKit-version-independent) ──────

/**
 * Walk a component SMILES and return one map number per atom, in atom order.
 * Atoms are emitted for:
 *   - Bracketed atoms `[…]` — map number is the trailing `:N` inside brackets.
 *   - Organic-subset shortcuts: `B C N O P S F Cl Br I` (upper) and aromatic
 *     `b c n o p s` (lower). These always have map number 0.
 * All other characters (bonds, ring digits, parens, stereo marks, `.`) are
 * skipped. Hydrogens inside brackets are atom modifiers, not separate atoms,
 * which matches RDKit's default atom count.
 */
export function extractAtomMapNumbers(componentSmiles: string): number[] {
	const mapNums: number[] = [];
	let i = 0;
	const len = componentSmiles.length;

	while (i < len) {
		const c = componentSmiles[i];

		if (c === '[') {
			const end = componentSmiles.indexOf(']', i);
			if (end === -1) {
				return mapNums; // Malformed — bail with what we have.
			}
			const inside = componentSmiles.substring(i + 1, end);
			const match = inside.match(/:(\d+)$/);
			mapNums.push(match ? parseInt(match[1], 10) : 0);
			i = end + 1;
			continue;
		}

		// Two-letter organic-subset atoms first.
		if (i + 1 < len) {
			const two = componentSmiles.substring(i, i + 2);
			if (two === 'Cl' || two === 'Br') {
				mapNums.push(0);
				i += 2;
				continue;
			}
		}

		// Single-letter uppercase organic subset.
		if (c === 'B' || c === 'C' || c === 'N' || c === 'O' ||
			c === 'P' || c === 'S' || c === 'F' || c === 'I') {
			mapNums.push(0);
			i += 1;
			continue;
		}

		// Aromatic lowercase organic subset.
		if (c === 'b' || c === 'c' || c === 'n' || c === 'o' ||
			c === 'p' || c === 's') {
			mapNums.push(0);
			i += 1;
			continue;
		}

		// Non-atom character (bond, ring digit, paren, stereo, `.`, `%`, etc.).
		i += 1;
	}

	return mapNums;
}

/**
 * Companion to `extractAtomMapNumbers`: walks a component SMILES and returns
 * one boolean per atom (aromatic = true when the source token is lowercase).
 * Uses the same token walker so the resulting array lines up 1:1 with atom
 * order (and with `extractAtomMapNumbers` output).
 *
 * We need this because RDKit's `get_json` output may or may not surface
 * bond-level aromaticity depending on kekulization state, but the SMILES
 * token case is deterministic.
 */
export function extractAromaticFlags(componentSmiles: string): boolean[] {
	const flags: boolean[] = [];
	let i = 0;
	const len = componentSmiles.length;

	while (i < len) {
		const c = componentSmiles[i];

		if (c === '[') {
			const end = componentSmiles.indexOf(']', i);
			if (end === -1) {
				return flags;
			}
			const inside = componentSmiles.substring(i + 1, end);
			// Skip a leading isotope digit run, then look at the first alphabetic char.
			let k = 0;
			while (k < inside.length && inside[k] >= '0' && inside[k] <= '9') {
				k++;
			}
			const first = inside[k];
			flags.push(first !== undefined && first === first.toLowerCase() && first >= 'a' && first <= 'z');
			i = end + 1;
			continue;
		}

		if (i + 1 < len) {
			const two = componentSmiles.substring(i, i + 2);
			if (two === 'Cl' || two === 'Br') {
				flags.push(false);
				i += 2;
				continue;
			}
		}

		if (c === 'B' || c === 'C' || c === 'N' || c === 'O' ||
			c === 'P' || c === 'S' || c === 'F' || c === 'I') {
			flags.push(false);
			i += 1;
			continue;
		}

		if (c === 'b' || c === 'c' || c === 'n' || c === 'o' ||
			c === 'p' || c === 's') {
			flags.push(true);
			i += 1;
			continue;
		}

		i += 1;
	}

	return flags;
}

// ─── Mapping predicates ──────────────────────────────────────────────────

/**
 * Cheap check used by the hover provider to decide whether to invoke the
 * mapped-reaction rendering path. Requires at least two shared map numbers
 * between reactants and products.
 */
export function isReactionMapped(smiles: string): boolean {
	const split = splitReactionSmiles(smiles);
	if (!split) {
		return false;
	}

	const collect = (parts: string[]): Set<number> => {
		const s = new Set<number>();
		for (const part of parts) {
			for (const n of extractAtomMapNumbers(part)) {
				if (n > 0) {
					s.add(n);
				}
			}
		}
		return s;
	};

	const reactantMaps = collect(split.reactants);
	const productMaps = collect(split.products);

	if (reactantMaps.size < 2 || productMaps.size < 2) {
		return false;
	}

	let shared = 0;
	for (const n of reactantMaps) {
		if (productMaps.has(n)) {
			shared++;
			if (shared >= 2) {
				return true;
			}
		}
	}
	return false;
}

// ─── Component parsing (RDKit-backed) ────────────────────────────────────

/**
 * Parse a single component SMILES into atoms + bonds, using RDKit for
 * connectivity and the pure map-number extractor above for atom labels.
 *
 * `RDKit` is the initialized RDKit.js module (as returned by `initRDKitModule`).
 */
export function parseComponent(
	componentSmiles: string,
	RDKit: any
): ParsedComponent | ReactionParseError {
	const mol = RDKit.get_mol(componentSmiles);
	if (!mol || !mol.is_valid()) {
		mol?.delete?.();
		return { error: `Invalid component SMILES: ${componentSmiles}` };
	}

	try {
		const jsonStr = mol.get_json();
		let parsed: any;
		try {
			parsed = JSON.parse(jsonStr);
		} catch {
			return { error: `Could not parse RDKit JSON for: ${componentSmiles}` };
		}

		const molecule = parsed?.molecules?.[0];
		if (!molecule) {
			return { error: `Missing molecule payload for: ${componentSmiles}` };
		}

		const atomsRaw: any[] = Array.isArray(molecule.atoms) ? molecule.atoms : [];
		const bondsRaw: any[] = Array.isArray(molecule.bonds) ? molecule.bonds : [];

		// RDKit's CommonChem JSON stores aromaticity in an extension block
		// (aromaticAtoms / aromaticBonds are index arrays). This is more
		// reliable than parsing SMILES tokens because it handles kekulized
		// input (e.g. `C1=CC=CC=C1` → RDKit still perceives benzene as aromatic).
		const rdkitExt = Array.isArray(molecule.extensions)
			? molecule.extensions.find((e: any) => e?.name === 'rdkitRepresentation')
			: undefined;
		const aromaticAtomSet = new Set<number>(Array.isArray(rdkitExt?.aromaticAtoms) ? rdkitExt.aromaticAtoms : []);
		const aromaticBondSet = new Set<number>(Array.isArray(rdkitExt?.aromaticBonds) ? rdkitExt.aromaticBonds : []);

		// Map numbers from SMILES; length should match RDKit's atom count. If it
		// doesn't (very rare — e.g. an implicit H was made explicit), pad/truncate
		// defensively so we don't crash the whole analyzer.
		const mapNums = extractAtomMapNumbers(componentSmiles);
		while (mapNums.length < atomsRaw.length) {
			mapNums.push(0);
		}
		mapNums.length = atomsRaw.length;

		// Fallback aromatic flags parsed from the SMILES tokens themselves —
		// only used when RDKit's extension didn't report aromaticity for that
		// atom (belt and suspenders).
		const aromaticFallback = extractAromaticFlags(componentSmiles);
		while (aromaticFallback.length < atomsRaw.length) {
			aromaticFallback.push(false);
		}
		aromaticFallback.length = atomsRaw.length;

		const atoms: ParsedAtom[] = atomsRaw.map((a, idx) => ({
			idx,
			mapNum: mapNums[idx] ?? 0,
			// CommonChem uses implicit defaults: `z` is omitted for carbon (Z=6).
			atomicNum: typeof a.z === 'number' ? a.z : 6,
			charge: typeof a.chg === 'number' ? a.chg : 0,
			// CommonChem consolidates explicit H (from bracket atoms like `[nH]`)
			// into `impHs` after parsing, so this is the total H count.
			numHs: typeof a.impHs === 'number' ? a.impHs : 0,
			aromatic: aromaticAtomSet.has(idx) || aromaticFallback[idx] === true,
		}));

		const bonds: ParsedBond[] = bondsRaw
			.map((b: any, bondIdx: number): ParsedBond | null => {
				if (!Array.isArray(b.atoms) || b.atoms.length < 2) {
					return null;
				}
				return {
					beginIdx: b.atoms[0],
					endIdx: b.atoms[1],
					order: typeof b.bo === 'number' ? b.bo : 1,
					isAromatic: aromaticBondSet.has(bondIdx),
				};
			})
			.filter((x): x is ParsedBond => x !== null);

		return { smiles: componentSmiles, atoms, bonds };
	} finally {
		mol.delete?.();
	}
}

/**
 * Parse a full reaction SMILES into reactant / agent / product components.
 * Returns { error } if the input is not a reaction or any component fails to parse.
 */
export function parseMappedReaction(
	smiles: string,
	RDKit: any
): ParsedReaction | ReactionParseError {
	const split = splitReactionSmiles(smiles);
	if (!split) {
		return { error: 'Not a reaction SMILES (expected exactly two `>` separators).' };
	}

	// Lenient side parser: if a single component fails (e.g. an invented
	// agent formula like `[H2SO4]`), we keep an unparseable placeholder
	// rather than aborting the whole reaction. This keeps the composed
	// renderer usable even when the input has a bad piece — dropping to
	// RDKit's built-in reaction drawer (with its dotted correspondence
	// lines) is worse than showing the salvageable components.
	const parseSide = (parts: string[]): ParsedComponent[] => {
		const out: ParsedComponent[] = [];
		for (const part of parts) {
			if (!part) {
				continue;
			}
			const parsed = parseComponent(part, RDKit);
			if ('error' in parsed) {
				out.push({ smiles: part, atoms: [], bonds: [], unparseable: true });
			} else {
				out.push(parsed);
			}
		}
		return out;
	};

	const reactants = parseSide(split.reactants);
	const agents = parseSide(split.agents);
	const products = parseSide(split.products);

	// Require at least one parseable atom on each of reactant and product
	// sides — otherwise the reaction is just noise and the caller should
	// fall back to a plain error path.
	const hasReactantAtoms = reactants.some(c => c.atoms.length > 0);
	const hasProductAtoms = products.some(c => c.atoms.length > 0);
	if (!hasReactantAtoms && !hasProductAtoms) {
		return { error: 'Reaction has no parseable components on either side.' };
	}

	return { reactants, agents, products };
}

// ─── Reaction center computation ─────────────────────────────────────────

/** Minimal Z→symbol map covering the elements we normally see in organic SMILES. */
const Z_TO_SYMBOL: Record<number, string> = {
	1: 'H', 5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F',
	14: 'Si', 15: 'P', 16: 'S', 17: 'Cl',
	33: 'As', 34: 'Se', 35: 'Br', 53: 'I',
};

function zSymbol(z: number): string {
	return Z_TO_SYMBOL[z] ?? `Z${z}`;
}

/**
 * Verify that every atom-map number labels the *same element* on both sides.
 * A well-formed reaction mapping is a bijection between reactant and product
 * atoms; reusing the same map number for atoms of different elements (e.g.
 * `I:1` on the reactant side and `Br:1` on the product side) is chemically
 * impossible and usually indicates a bug in whatever produced the mapping.
 * We also flag a map number reused across *multiple atoms on the same side*
 * (breaks the bijection — e.g. a degenerate automap that assigns one map
 * number to two product oxygens), which otherwise silently corrupts the
 * bond diff.
 *
 * Returns one issue per offending map number.
 */
export function validateMapping(parsed: ParsedReaction): MappingIssue[] {
	const reactantSide = new Map<number, number>(); // mapNum → atomicNum
	const productSide = new Map<number, number>();
	const reactantCounts = new Map<number, number>(); // mapNum → occurrences
	const productCounts = new Map<number, number>();
	const record = (
		comps: ParsedComponent[],
		into: Map<number, number>,
		counts: Map<number, number>,
	) => {
		for (const comp of comps) {
			for (const atom of comp.atoms) {
				if (atom.mapNum > 0) {
					into.set(atom.mapNum, atom.atomicNum);
					counts.set(atom.mapNum, (counts.get(atom.mapNum) ?? 0) + 1);
				}
			}
		}
	};
	record(parsed.reactants, reactantSide, reactantCounts);
	record(parsed.products, productSide, productCounts);

	const issues: Array<ElementMismatchIssue | DuplicateMapNumIssue> = [];
	for (const [mapNum, count] of reactantCounts) {
		if (count > 1) {
			issues.push({ kind: 'duplicateMapNum', mapNum, side: 'reactant' });
		}
	}
	for (const [mapNum, count] of productCounts) {
		if (count > 1) {
			issues.push({ kind: 'duplicateMapNum', mapNum, side: 'product' });
		}
	}
	for (const [mapNum, rZ] of reactantSide) {
		const pZ = productSide.get(mapNum);
		if (pZ !== undefined && rZ !== pZ) {
			issues.push({
				kind: 'elementMismatch',
				mapNum,
				reactantAtomicNum: rZ,
				productAtomicNum: pZ,
				reactantSymbol: zSymbol(rZ),
				productSymbol: zSymbol(pZ),
			});
		}
	}
	return issues.sort((a, b) => a.mapNum - b.mapNum);
}

interface BondRef {
	componentIdx: number;
	bondIdx: number;
	order: number;
	isAromatic: boolean;
}

/**
 * Two mapped bonds are considered "the same" (no change) if either their
 * numeric orders match, OR both are flagged aromatic. The second case is
 * important because RDKit kekulizes aromatic rings when it serializes to
 * CommonChem JSON, and the same aromatic ring can pick up a different
 * kekulé pattern on the two sides — e.g. an unsubstituted phenyl might come
 * out as `c1=c-c=c-c=c1` in the reactant and `c1-c=c-c=c-c=1` when the
 * ring is embedded in a biphenyl product. Both are chemically aromatic
 * (bo=1.5), so we shouldn't flag every ring bond as "order changed".
 */
function bondOrderEquivalent(a: BondRef, b: BondRef): boolean {
	if (a.isAromatic && b.isAromatic) {
		return true;
	}
	return a.order === b.order;
}

/**
 * Detect pairs of broken+formed mapped-mapped bond changes that represent
 * a "swap" of equivalent atoms — e.g. an aromatic ring in which two `cH`
 * carbons were assigned each other's map numbers on the product side.
 *
 * A swap pair is: one broken bond and one formed bond that share exactly
 * one atom-map (the "pivot"), whose two other endpoints are structurally
 * equivalent (same element, aromaticity, H-count, charge) on their
 * respective sides, whose bond orders match, AND whose three atoms all
 * live in the *same reactant component*. The same-component guard is what
 * limits masking to genuine intra-ring symmetry ambiguities (pyrazole's
 * two `cH` carbons swapping) and rejects cross-fragment mismappings — e.g.
 * a Suzuki coupling where two look-alike phenyl rings on *different*
 * molecules get their identities swapped, which is a real (wrong) mapping
 * we must not silently paper over.
 *
 * Returns a single `symmetricSwap` issue listing every map number involved,
 * or `null` if no swaps were detected.
 */
function detectSymmetricSwaps(
	parsed: ParsedReaction,
	bondChanges: BondChange[],
): SymmetricSwapIssue | null {
	const rAtoms = new Map<number, ParsedAtom>();
	const pAtoms = new Map<number, ParsedAtom>();
	const rComponent = new Map<number, number>(); // reactant mapNum → componentIdx
	const fill = (comps: ParsedComponent[], into: Map<number, ParsedAtom>) => {
		for (const comp of comps) {
			for (const atom of comp.atoms) {
				if (atom.mapNum > 0) {
					into.set(atom.mapNum, atom);
				}
			}
		}
	};
	fill(parsed.reactants, rAtoms);
	fill(parsed.products, pAtoms);
	parsed.reactants.forEach((comp, componentIdx) => {
		for (const atom of comp.atoms) {
			if (atom.mapNum > 0) {
				rComponent.set(atom.mapNum, componentIdx);
			}
		}
	});

	const equivalent = (a: ParsedAtom, b: ParsedAtom): boolean =>
		a.atomicNum === b.atomicNum &&
		a.aromatic === b.aromatic &&
		a.numHs === b.numHs &&
		a.charge === b.charge;

	const byAtom = new Map<number, BondChange[]>();
	for (const bc of bondChanges) {
		if (bc.internal || bc.external || bc.masked) {
			continue;
		}
		for (const m of [bc.mapA, bc.mapB]) {
			let list = byAtom.get(m);
			if (!list) {
				list = [];
				byAtom.set(m, list);
			}
			list.push(bc);
		}
	}

	const involved = new Set<number>();
	let anyMasked = false;

	for (const [pivot, list] of byAtom) {
		for (const bBond of list) {
			if (bBond.kind !== 'broken' || bBond.masked) {
				continue;
			}
			const otherB = bBond.mapA === pivot ? bBond.mapB : bBond.mapA;
			for (const fBond of list) {
				if (fBond.kind !== 'formed' || fBond.masked) {
					continue;
				}
				const otherF = fBond.mapA === pivot ? fBond.mapB : fBond.mapA;
				if (otherB === otherF) {
					continue;
				}
				const rOther = rAtoms.get(otherB);
				const pOther = pAtoms.get(otherF);
				if (!rOther || !pOther || !equivalent(rOther, pOther)) {
					continue;
				}
				if ((bBond.beforeOrder ?? 0) !== (fBond.afterOrder ?? 0)) {
					continue;
				}
				// Genuine symmetry ambiguity is intra-component: all three
				// atoms must belong to the same reactant molecule. Cross-
				// fragment "swaps" are real mismappings, not ring symmetry.
				const cPivot = rComponent.get(pivot);
				const cOtherB = rComponent.get(otherB);
				const cOtherF = rComponent.get(otherF);
				if (
					cPivot === undefined ||
					cPivot !== cOtherB ||
					cPivot !== cOtherF
				) {
					continue;
				}
				bBond.masked = true;
				fBond.masked = true;
				anyMasked = true;
				involved.add(pivot);
				involved.add(otherB);
				involved.add(otherF);
				break;
			}
		}
	}

	if (!anyMasked) {
		return null;
	}
	return {
		kind: 'symmetricSwap',
		mapNums: [...involved].sort((a, b) => a - b),
	};
}

/**
 * Set of map numbers that appear on *both* the reactant and product sides.
 * Endpoints not in this set belong to leaving groups (present only in
 * reactants) or arriving groups (present only in products).
 */
function computeCommonMapNumSet(parsed: ParsedReaction): Set<number> {
	const reactantMaps = new Set<number>();
	for (const comp of parsed.reactants) {
		for (const atom of comp.atoms) {
			if (atom.mapNum > 0) {
				reactantMaps.add(atom.mapNum);
			}
		}
	}
	const common = new Set<number>();
	for (const comp of parsed.products) {
		for (const atom of comp.atoms) {
			if (atom.mapNum > 0 && reactantMaps.has(atom.mapNum)) {
				common.add(atom.mapNum);
			}
		}
	}
	return common;
}

/**
 * Build an index of mapped-both-endpoints bonds keyed by `"minMap,maxMap"`.
 */
function indexMappedBonds(components: ParsedComponent[]): Map<string, BondRef[]> {
	const byKey = new Map<string, BondRef[]>();
	components.forEach((comp, componentIdx) => {
		comp.bonds.forEach((bond, bondIdx) => {
			const mapA = comp.atoms[bond.beginIdx]?.mapNum ?? 0;
			const mapB = comp.atoms[bond.endIdx]?.mapNum ?? 0;
			if (mapA === 0 || mapB === 0) {
				return;
			}
			const [minM, maxM] = mapA < mapB ? [mapA, mapB] : [mapB, mapA];
			const key = `${minM},${maxM}`;
			let arr = byKey.get(key);
			if (!arr) {
				arr = [];
				byKey.set(key, arr);
			}
			// Fall back to "endpoints both aromatic" when the JSON didn't tag
			// the bond itself (belt & suspenders for kekulized input).
			const aStart = comp.atoms[bond.beginIdx];
			const aEnd = comp.atoms[bond.endIdx];
			const isAromatic = bond.isAromatic
				|| (aStart?.aromatic === true && aEnd?.aromatic === true && bond.order <= 2);
			arr.push({ componentIdx, bondIdx, order: bond.order, isAromatic });
		});
	});
	return byKey;
}

/**
 * Compute the reaction center: bond changes and per-component highlight arrays
 * ready to feed into RDKit.js `get_svg_with_highlights`.
 */
export function computeReactionCenter(parsed: ParsedReaction): ReactionCenter {
	const reactantIdx = indexMappedBonds(parsed.reactants);
	const productIdx = indexMappedBonds(parsed.products);

	// `commonMapNums`: map numbers present on *both* sides. Endpoints not
	// in this set belong to leaving/arriving groups. We use the split to:
	//   (1) classify bond diffs as "chemically meaningful" (at least one
	//       endpoint common) vs "leaving-group internal" (neither common).
	//   (2) route atoms to `reactingAtomMapNums` (drives template centers)
	//       vs `leavingGroupMapNums` (attaches flat, renders bare).
	const commonMapNums = computeCommonMapNumSet(parsed);

	const bondChanges: BondChange[] = [];
	const reactingAtomMapNums = new Set<number>();
	const leavingGroupMapNums = new Set<number>();

	// Route a bond-change endpoint into either reacting or leaving-group
	// based on whether its map number appears on both sides.
	const routeEndpoint = (mapNum: number): void => {
		if (commonMapNums.has(mapNum)) {
			reactingAtomMapNums.add(mapNum);
		} else {
			leavingGroupMapNums.add(mapNum);
		}
	};

	const allKeys = new Set<string>();
	for (const k of reactantIdx.keys()) {
		allKeys.add(k);
	}
	for (const k of productIdx.keys()) {
		allKeys.add(k);
	}

	for (const key of allKeys) {
		const [minStr, maxStr] = key.split(',');
		const mapA = parseInt(minStr, 10);
		const mapB = parseInt(maxStr, 10);
		const r = reactantIdx.get(key);
		const p = productIdx.get(key);

		// A mapped-mapped bond diff is "internal" (bookkeeping-only) when
		// *both* endpoints are missing from the other side — i.e., the
		// bond is wholly inside a leaving or arriving group.
		const internal =
			!commonMapNums.has(mapA) && !commonMapNums.has(mapB);

		if (r && !p) {
			bondChanges.push({
				mapA, mapB, kind: 'broken',
				beforeOrder: r[0].order,
				...(internal ? { internal: true } : {}),
			});
		} else if (!r && p) {
			bondChanges.push({
				mapA, mapB, kind: 'formed',
				afterOrder: p[0].order,
				...(internal ? { internal: true } : {}),
			});
		} else if (r && p && !bondOrderEquivalent(r[0], p[0])) {
			// A 'changed' order between two atoms both present on both sides
			// is never internal (both endpoints are by definition common).
			bondChanges.push({
				mapA, mapB, kind: 'changed',
				beforeOrder: r[0].order, afterOrder: p[0].order,
			});
		}
	}

	// Symmetric-swap detection: some datasets assign map numbers
	// independently on each side of the arrow, which can produce paired
	// broken+formed bond changes around aromatic rings with equivalent
	// atoms (e.g. pyrazole's two `cH` carbons swap their bonding to the
	// two ring nitrogens). Those aren't real chemistry — mask them as
	// `internal` and surface a mapping issue so the caller can warn.
	const swapIssue = detectSymmetricSwaps(parsed, bondChanges);

	// Route non-external bond-change endpoints into either reacting or
	// leaving-group. Masked swap artifacts contribute nothing (they were
	// never real). Genuine leaving-group internal bonds still route their
	// non-common endpoints to `leavingGroupMapNums` so the whole departing
	// fragment gets flagged for highlighting.
	for (const bc of bondChanges) {
		if (bc.external || bc.masked) {
			continue;
		}
		if (bc.internal) {
			if (!commonMapNums.has(bc.mapA)) {
				leavingGroupMapNums.add(bc.mapA);
			}
			if (!commonMapNums.has(bc.mapB)) {
				leavingGroupMapNums.add(bc.mapB);
			}
			continue;
		}
		routeEndpoint(bc.mapA);
		routeEndpoint(bc.mapB);
	}

	// Also flag atoms whose formal charge changed between sides.
	const chargeByMap = new Map<number, { r?: number; p?: number }>();
	const record = (comps: ParsedComponent[], side: 'r' | 'p') => {
		for (const comp of comps) {
			for (const atom of comp.atoms) {
				if (atom.mapNum <= 0) {
					continue;
				}
				const entry = chargeByMap.get(atom.mapNum) ?? {};
				entry[side] = atom.charge;
				chargeByMap.set(atom.mapNum, entry);
			}
		}
	};
	record(parsed.reactants, 'r');
	record(parsed.products, 'p');
	for (const [mapNum, chg] of chargeByMap) {
		if (chg.r !== undefined && chg.p !== undefined && chg.r !== chg.p) {
			reactingAtomMapNums.add(mapNum);
		}
	}

	// ── External-connectivity changes (leaving / arriving groups) ────────
	// For each mapped atom, compare the multiset of bond orders to *unmapped*
	// neighbors between the reactant and product sides. Any imbalance means the
	// atom's substituent pattern changed — this catches deprotections,
	// nucleophile additions, hydrolyses, etc., where the departing/arriving
	// atoms aren't tracked with map numbers.
	interface ExternalBondRef {
		componentIdx: number;
		bondIdx: number;
		order: number;
		/** Atomic number of the *unmapped* neighbor this bond points to. */
		neighborAtomicNum: number;
	}
	const collectExternalBonds = (
		components: ParsedComponent[]
	): Map<number, ExternalBondRef[]> => {
		const byMap = new Map<number, ExternalBondRef[]>();
		components.forEach((comp, componentIdx) => {
			comp.bonds.forEach((bond, bondIdx) => {
				const m1 = comp.atoms[bond.beginIdx]?.mapNum ?? 0;
				const m2 = comp.atoms[bond.endIdx]?.mapNum ?? 0;
				let mappedNum = 0;
				let neighborAtomicNum = 0;
				if (m1 > 0 && m2 === 0) {
					mappedNum = m1;
					neighborAtomicNum = comp.atoms[bond.endIdx]?.atomicNum ?? 0;
				} else if (m2 > 0 && m1 === 0) {
					mappedNum = m2;
					neighborAtomicNum = comp.atoms[bond.beginIdx]?.atomicNum ?? 0;
				}
				if (mappedNum === 0) {
					return;
				}
				let arr = byMap.get(mappedNum);
				if (!arr) {
					arr = [];
					byMap.set(mappedNum, arr);
				}
				arr.push({ componentIdx, bondIdx, order: bond.order, neighborAtomicNum });
			});
		});
		return byMap;
	};

	const reactantExternal = collectExternalBonds(parsed.reactants);
	const productExternal = collectExternalBonds(parsed.products);

	// Per-mapped-atom lists of external bonds to highlight on each side.
	const externalHighlightsReactant = new Map<
		number,
		{ componentIdx: number; bondIdx: number }[]
	>();
	const externalHighlightsProduct = new Map<
		number,
		{ componentIdx: number; bondIdx: number }[]
	>();

	const allMappedWithExternal = new Set<number>();
	for (const k of reactantExternal.keys()) {
		allMappedWithExternal.add(k);
	}
	for (const k of productExternal.keys()) {
		allMappedWithExternal.add(k);
	}

	for (const mapNum of allMappedWithExternal) {
		const rBonds = reactantExternal.get(mapNum) ?? [];
		const pBonds = productExternal.get(mapNum) ?? [];
		// Compare the multiset of (bondOrder, neighborElement) pairs, not just
		// bond orders: an SN2-style substitution (e.g. C–OTs → C–N) keeps the
		// same order but swaps the neighbor's element, which is real chemistry.
		const rKeys = rBonds.map(b => `${b.order}:${b.neighborAtomicNum}`).sort();
		const pKeys = pBonds.map(b => `${b.order}:${b.neighborAtomicNum}`).sort();

		if (rKeys.length === pKeys.length &&
			rKeys.every((k, i) => k === pKeys[i])) {
			continue; // No external change for this atom.
		}

		routeEndpoint(mapNum);

		// Multiset diff on (order, element) keys. Whatever remains on the
		// reactant side is "broken" (bonds lost) and whatever remains on the
		// product side is "formed" (bonds gained).
		const rRemaining = [...rKeys];
		const pRemaining = [...pKeys];
		// Remove matching keys (multiset intersection).
		for (const k of [...rRemaining]) {
			const pIdx = pRemaining.indexOf(k);
			if (pIdx !== -1) {
				pRemaining.splice(pIdx, 1);
				rRemaining.splice(rRemaining.indexOf(k), 1);
			}
		}
		// Record a BondChange entry per unmatched bond.
		for (const k of rRemaining) {
			bondChanges.push({
				mapA: mapNum, mapB: 0, kind: 'broken',
				beforeOrder: parseInt(k.split(':')[0], 10), external: true,
			});
		}
		for (const k of pRemaining) {
			bondChanges.push({
				mapA: mapNum, mapB: 0, kind: 'formed',
				afterOrder: parseInt(k.split(':')[0], 10), external: true,
			});
		}

		// Highlight *all* external bonds of this atom on each side (we can't
		// distinguish which specific unmapped bond changed when orders match).
		for (const b of rBonds) {
			let arr = externalHighlightsReactant.get(mapNum);
			if (!arr) {
				arr = [];
				externalHighlightsReactant.set(mapNum, arr);
			}
			arr.push({ componentIdx: b.componentIdx, bondIdx: b.bondIdx });
		}
		for (const b of pBonds) {
			let arr = externalHighlightsProduct.get(mapNum);
			if (!arr) {
				arr = [];
				externalHighlightsProduct.set(mapNum, arr);
			}
			arr.push({ componentIdx: b.componentIdx, bondIdx: b.bondIdx });
		}
	}

	// Per-side highlight arrays.
	const changesByKey = new Map<string, BondChange>();
	for (const bc of bondChanges) {
		if (bc.external || bc.masked) {
			continue;
		}
		changesByKey.set(`${bc.mapA},${bc.mapB}`, bc);
	}

	const buildSide = (
		comps: ParsedComponent[],
		side: 'reactant' | 'product'
	): ComponentHighlight[] => {
		const atomColorForSide: RgbColor = side === 'reactant' ? COLOR_BROKEN : COLOR_FORMED;
		const bondColorForSide: RgbColor = side === 'reactant' ? COLOR_BROKEN : COLOR_FORMED;
		const externalHighlights = side === 'reactant' ? externalHighlightsReactant : externalHighlightsProduct;

		return comps.map((comp, componentIdx): ComponentHighlight => {
			const atomIdxs: number[] = [];
			const bondIdxs: number[] = [];
			const atomColorMap: Record<number, RgbColor> = {};
			const bondColorMap: Record<number, RgbColor> = {};

			for (const atom of comp.atoms) {
				if (
					atom.mapNum > 0 &&
					(reactingAtomMapNums.has(atom.mapNum) ||
						leavingGroupMapNums.has(atom.mapNum))
				) {
					atomIdxs.push(atom.idx);
					atomColorMap[atom.idx] = atomColorForSide;
				}
			}

			comp.bonds.forEach((bond, bondIdx) => {
				const mapA = comp.atoms[bond.beginIdx]?.mapNum ?? 0;
				const mapB = comp.atoms[bond.endIdx]?.mapNum ?? 0;
				if (mapA === 0 || mapB === 0) {
					return;
				}
				const [minM, maxM] = mapA < mapB ? [mapA, mapB] : [mapB, mapA];
				const change = changesByKey.get(`${minM},${maxM}`);
				if (!change) {
					return;
				}

				if (change.kind === 'broken' && side === 'reactant') {
					bondIdxs.push(bondIdx);
					bondColorMap[bondIdx] = COLOR_BROKEN;
				} else if (change.kind === 'formed' && side === 'product') {
					bondIdxs.push(bondIdx);
					bondColorMap[bondIdx] = COLOR_FORMED;
				} else if (change.kind === 'changed') {
					bondIdxs.push(bondIdx);
					bondColorMap[bondIdx] = COLOR_CHANGED;
				}
			});

			// Overlay external (mapped-to-unmapped) bond highlights for this side.
			for (const [, refs] of externalHighlights) {
				for (const ref of refs) {
					if (ref.componentIdx !== componentIdx) {
						continue;
					}
					if (!bondIdxs.includes(ref.bondIdx)) {
						bondIdxs.push(ref.bondIdx);
					}
					bondColorMap[ref.bondIdx] = bondColorForSide;
				}
			}

			return { atomIdxs, bondIdxs, atomColorMap, bondColorMap };
		});
	};

	return {
		reactingAtomMapNums,
		leavingGroupMapNums,
		bondChanges,
		reactantHighlights: buildSide(parsed.reactants, 'reactant'),
		productHighlights: buildSide(parsed.products, 'product'),
		mappingIssues: swapIssue
			? [...validateMapping(parsed), swapIssue]
			: validateMapping(parsed),
	};
}
