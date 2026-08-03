// Retro-template extraction (Coley/Jin-style).
//
// Given a parsed, atom-mapped reaction and its computed reaction center,
// extract a reusable retrosynthesis template as a reaction SMARTS. The
// template is a *local* environment around the reacting atoms — the reacting
// atoms themselves plus every atom within `radius` bonds — extracted from
// both sides. Formatted as `productSmarts>>reactantSmarts` so that applying
// the template runs the reaction backwards (retro direction).
//
// The emitter walks the atom/bond graph directly and produces SMARTS without
// invoking RDKit, so this module is pure logic and easy to unit-test. Atom
// map numbers are preserved on every atom so downstream consumers can match
// the template against target molecules.

import {
	ParsedAtom,
	ParsedBond,
	ParsedComponent,
	ParsedReaction,
	ReactionCenter,
	ComponentHighlight,
	RgbColor,
} from './reactionAnalyzer';

export interface RetroTemplate {
	/** Reactant-side environment as SMARTS (multiple components joined with `.`). */
	reactantSmarts: string;
	/** Product-side environment as SMARTS. */
	productSmarts: string;
	/** Full retrosynthesis SMARTS: `productSmarts>>reactantSmarts`. */
	retroSmarts: string;
	/** Forward-direction SMARTS: `reactantSmarts>>productSmarts` (for reference). */
	forwardSmarts: string;
	/** Radius used to expand the seed environment. */
	radius: number;
	/** Total atoms in each side's template (sanity for tests / UI). */
	reactantAtomCount: number;
	productAtomCount: number;
	/**
	 * Atom indices included in the template subgraph, per component. Same
	 * order as `parsed.reactants` / `parsed.products`. Consumers can use
	 * these to highlight the template atoms in the reaction rendering.
	 */
	reactantAtomIdxs: number[][];
	productAtomIdxs: number[][];
}

export interface ExtractOptions {
	/** Number of BFS hops to expand around the reacting atoms. Default: 1. */
	radius?: number;
	/**
	 * Atom-token verbosity. `'simple'` (default) emits `[elem:mapNum]` only.
	 * `'rdchiral'` also emits H count, heavy-atom degree, and formal charge
	 * as SMARTS constraints — matches the format used by RDChiral / ASKCOS /
	 * AiZynthFinder retrosynthesis template libraries.
	 */
	style?: TemplateStyle;
	/**
	 * Extra per-component seed atom indices for BFS expansion. Used to pull
	 * unmapped atoms (leaving groups, boronic-acid oxygens, sulfonate O's)
	 * that were promoted by the RDChiral special-group pass. Indexed
	 * positionally against `parsed.reactants` / `parsed.products`.
	 */
	extraReactantSeedIdxs?: ReadonlyArray<ReadonlySet<number>>;
	extraProductSeedIdxs?: ReadonlyArray<ReadonlySet<number>>;
	/**
	 * The *expanded* set of reacting map numbers, i.e. the output of
	 * `expandReactingAtoms` including atoms promoted by special-group
	 * SMARTS matches. When provided, these atoms are unioned into the
	 * final subgraph — *without* participating in the BFS radius
	 * expansion — so a locked functional group appears intact but doesn't
	 * drag in its own neighbors. Matches RDChiral's semantics: radius
	 * expansion anchors on the actual reaction center only; promoted
	 * spectators attach flat.
	 * The emitter still uses `analysis.reactingAtomMapNums` (the original,
	 * pre-expansion set) to decide which atoms get full RDChiral-style
	 * `[atom;H;D;+q]` constraints vs the plainer env-atom style — matching
	 * RDChiral's convention that promoted spectators appear structurally
	 * but aren't over-constrained.
	 */
	promotedMapNums?: ReadonlySet<number>;
}

/** Atom-token verbosity for `emitSubgraphSmarts`. */
export type TemplateStyle = 'simple' | 'rdchiral';

/**
 * Extract a retro-synthesis SMARTS template from a mapped reaction.
 * Returns null when the reaction has no detected reacting atoms (nothing to
 * seed the extraction on).
 */
export function extractRetroTemplate(
	parsed: ParsedReaction,
	analysis: ReactionCenter,
	options: ExtractOptions = {}
): RetroTemplate | null {
	const radius = clampRadius(options.radius);
	const style: TemplateStyle = options.style === 'rdchiral' ? 'rdchiral' : 'simple';
	// `strictReacting`: original reacting-atom set from the analyzer
	// (bond/charge diffs). Drives both:
	//   (1) the BFS radius expansion — matches RDChiral, which anchors the
	//       neighborhood on the reaction center only.
	//   (2) the emitter's "full constraints" choice for atom tokens.
	// `promotedMapNums`: atoms locked into the subgraph by the special-
	// groups pass (e.g. an intact imide). Unioned into the final atom set
	// *without* further radius expansion, so we don't drag in the
	// promoted atoms' own neighbors. RDChiral does the same.
	const strictReacting = analysis.reactingAtomMapNums;
	const promoted = options.promotedMapNums;
	if (strictReacting.size === 0 && (!promoted || promoted.size === 0)) {
		return null;
	}

	// Precompute the intersection of map numbers between reactants and
	// products. Map numbers appearing on only one side identify leaving
	// or arriving groups whose identity doesn't need to be tracked across
	// the arrow — RDChiral drops the `:mapNum` suffix on those atoms so
	// they render as plain leaving-group elements (e.g. `Br` not `[Br:19]`).
	const commonMapNums = computeCommonMapNums(parsed);

	// Union promoted atoms into the radius-expanded subgraph *without*
	// re-expanding from them. Any map number that's in `promoted` but not
	// in `strictReacting` gets its atom index added flat.
	const attachPromoted = (comp: ParsedComponent, atomIdxs: Set<number>): void => {
		if (!promoted || promoted.size === 0) {
			return;
		}
		for (const a of comp.atoms) {
			if (
				a.mapNum > 0 &&
				promoted.has(a.mapNum) &&
				!strictReacting.has(a.mapNum)
			) {
				atomIdxs.add(a.idx);
			}
		}
	};

	let reactantAtomCount = 0;
	const reactantFrags: string[] = [];
	const reactantAtomIdxs: number[][] = [];
	for (let i = 0; i < parsed.reactants.length; i++) {
		const comp = parsed.reactants[i];
		const extra = options.extraReactantSeedIdxs?.[i];
		const atomIdxs = expandFromSeeds(comp, strictReacting, radius, extra);
		attachPromoted(comp, atomIdxs);
		reactantAtomIdxs.push([...atomIdxs].sort((a, b) => a - b));
		if (atomIdxs.size === 0) {
			continue;
		}
		reactantAtomCount += atomIdxs.size;
		const s = emitSubgraphSmarts(comp, atomIdxs, {
			style,
			reactingMapNums: strictReacting,
			commonMapNums,
		});
		if (s) {
			reactantFrags.push(s);
		}
	}

	let productAtomCount = 0;
	const productFrags: string[] = [];
	const productAtomIdxs: number[][] = [];
	for (let i = 0; i < parsed.products.length; i++) {
		const comp = parsed.products[i];
		const extra = options.extraProductSeedIdxs?.[i];
		const atomIdxs = expandFromSeeds(comp, strictReacting, radius, extra);
		attachPromoted(comp, atomIdxs);
		productAtomIdxs.push([...atomIdxs].sort((a, b) => a - b));
		if (atomIdxs.size === 0) {
			continue;
		}
		productAtomCount += atomIdxs.size;
		const s = emitSubgraphSmarts(comp, atomIdxs, {
			style,
			reactingMapNums: strictReacting,
			commonMapNums,
		});
		if (s) {
			productFrags.push(s);
		}
	}

	if (reactantFrags.length === 0 || productFrags.length === 0) {
		return null;
	}

	const reactantSmarts = reactantFrags.join('.');
	const productSmarts = productFrags.join('.');

	return {
		reactantSmarts,
		productSmarts,
		retroSmarts: `${productSmarts}>>${reactantSmarts}`,
		forwardSmarts: `${reactantSmarts}>>${productSmarts}`,
		radius,
		reactantAtomCount,
		productAtomCount,
		reactantAtomIdxs,
		productAtomIdxs,
	};
}

function clampRadius(r: number | undefined): number {
	if (typeof r !== 'number' || Number.isNaN(r)) {
		return 1;
	}
	if (r < 0) {
		return 0;
	}
	if (r > 3) {
		return 3;
	}
	return Math.floor(r);
}

/**
 * Return the set of map numbers that appear on *both* sides of the reaction.
 * Map numbers absent from one side identify leaving groups (present only in
 * reactants — e.g. `Br` in an SN2) or arriving groups (present only in
 * products — e.g. the counter-ion of a formed salt). RDChiral drops the
 * `:mapNum` suffix on these because tracking a leaving group's identity
 * across the arrow is pointless; the template emitter uses this set to
 * decide whether to include the map number on each atom.
 */
function computeCommonMapNums(parsed: ParsedReaction): Set<number> {
	const inReactants = new Set<number>();
	for (const c of parsed.reactants) {
		for (const a of c.atoms) {
			if (a.mapNum > 0) {
				inReactants.add(a.mapNum);
			}
		}
	}
	const both = new Set<number>();
	for (const c of parsed.products) {
		for (const a of c.atoms) {
			if (a.mapNum > 0 && inReactants.has(a.mapNum)) {
				both.add(a.mapNum);
			}
		}
	}
	return both;
}

// ─── BFS expansion ───────────────────────────────────────────────────────

/**
 * Starting from every atom in `comp` whose map number is a seed, BFS-expand
 * outward by `radius` bonds and return the visited atom-index set. Bonds to
 * atoms outside the returned set are ignored (they become dangling in the
 * emitted SMARTS, which is what we want for a local template).
 */
function expandFromSeeds(
	comp: ParsedComponent,
	seedMaps: ReadonlySet<number>,
	radius: number,
	extraSeedIdxs?: ReadonlySet<number>,
): Set<number> {
	const seedIdxs = new Set<number>();
	for (const a of comp.atoms) {
		if (a.mapNum > 0 && seedMaps.has(a.mapNum)) {
			seedIdxs.add(a.idx);
		}
	}
	if (extraSeedIdxs) {
		for (const idx of extraSeedIdxs) {
			// Guard against stale indices in case the parsed component was
			// re-parsed with different atom ordering.
			if (idx >= 0 && idx < comp.atoms.length) {
				seedIdxs.add(idx);
			}
		}
	}
	if (seedIdxs.size === 0) {
		return seedIdxs;
	}

	const adj = buildAdjacency(comp);
	const visited = new Set<number>(seedIdxs);
	let frontier = new Set<number>(seedIdxs);
	for (let r = 0; r < radius; r++) {
		const next = new Set<number>();
		for (const idx of frontier) {
			for (const nb of adj.get(idx) ?? []) {
				if (!visited.has(nb.other)) {
					visited.add(nb.other);
					next.add(nb.other);
				}
			}
		}
		if (next.size === 0) {
			break;
		}
		frontier = next;
	}
	return visited;
}

interface AdjEntry {
	other: number;
	bond: ParsedBond;
}

function buildAdjacency(comp: ParsedComponent): Map<number, AdjEntry[]> {
	const adj = new Map<number, AdjEntry[]>();
	for (const a of comp.atoms) {
		adj.set(a.idx, []);
	}
	for (const b of comp.bonds) {
		adj.get(b.beginIdx)?.push({ other: b.endIdx, bond: b });
		adj.get(b.endIdx)?.push({ other: b.beginIdx, bond: b });
	}
	return adj;
}

// ─── SMARTS emission ─────────────────────────────────────────────────────

const Z_SYM: Record<number, string> = {
	1: 'H', 5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F',
	14: 'Si', 15: 'P', 16: 'S', 17: 'Cl',
	33: 'As', 34: 'Se', 35: 'Br', 53: 'I',
};

function atomToken(a: ParsedAtom): string {
	const rawSym = Z_SYM[a.atomicNum];
	// Fall back to `#Z` (atomic-number match) for elements outside our small map.
	const parts: string[] = [];
	if (rawSym) {
		parts.push(a.aromatic ? rawSym.toLowerCase() : rawSym);
	} else {
		parts.push(`#${a.atomicNum}`);
	}
	if (a.charge > 0) {
		parts.push('+' + (a.charge === 1 ? '' : String(a.charge)));
	} else if (a.charge < 0) {
		parts.push('-' + (a.charge === -1 ? '' : String(-a.charge)));
	}
	if (a.mapNum > 0) {
		parts.push(':' + a.mapNum);
	}
	return '[' + parts.join('') + ']';
}

/**
 * Elements that can be written without brackets in SMILES/SMARTS when they
 * carry no charge, no isotope, no explicit H, and no map number. Aromatic
 * lowercase variants (`c`, `n`, `o`, `s`, `p`) also permit the unbracketed
 * form when embedded in an aromatic context. Everything else needs `[..]`.
 */
const ORGANIC_SUBSET: ReadonlySet<number> = new Set([
	5,   // B
	6,   // C
	7,   // N
	8,   // O
	9,   // F
	15,  // P
	16,  // S
	17,  // Cl
	35,  // Br
	53,  // I
]);

/**
 * Bare-element atom token used for unmapped atoms in `rdchiral` mode
 * (leaving groups etc.). Drops the brackets for common organic-subset
 * elements — matches RDChiral's `O`, `C`, `N`, `Cl` etc. Elements outside
 * the subset stay bracketed (`[Si]`, `[#33]`) so the parser doesn't
 * misinterpret them. Aromaticity is preserved (lowercase for aromatic).
 */
function atomTokenBareElement(a: ParsedAtom): string {
	const rawSym = Z_SYM[a.atomicNum];
	if (!rawSym) {
		return `[#${a.atomicNum}]`;
	}
	const elem = a.aromatic ? rawSym.toLowerCase() : rawSym;
	// Two-character element symbols like `Cl`, `Br` are always valid
	// unbracketed — the SMILES/SMARTS lexer handles them greedily.
	return ORGANIC_SUBSET.has(a.atomicNum) ? elem : `[${elem}]`;
}

/**
 * RDChiral-style atom token: element (+ optional fused H count) + heavy-atom
 * degree + formal charge, all as SMARTS constraints. Matches the format
 * used by RDChiral, ASKCOS, and AiZynthFinder template libraries.
 *
 * When H ≥ 1 the H count is fused into the atom primitive (`NH`, `NH2`,
 * `OH`, `cH`), matching what RDChiral emits. H = 0 stays as an explicit
 * `;H0` constraint because there is no shorthand for "exactly zero H".
 *
 * `degree` is the heavy-atom degree in the *full* parsed component (not the
 * subgraph), because RDChiral encodes the atom's environment in the source
 * molecule, not in the extracted template.
 */
function atomTokenRdchiral(a: ParsedAtom, degree: number): string {
	const rawSym = Z_SYM[a.atomicNum];
	const elemBase = rawSym
		? (a.aromatic ? rawSym.toLowerCase() : rawSym)
		: `#${a.atomicNum}`;
	// Fuse H count into the element primitive when possible; otherwise keep
	// as an explicit constraint.
	let elem: string;
	const constraints: string[] = [];
	if (a.numHs >= 1) {
		elem = elemBase + 'H' + (a.numHs === 1 ? '' : String(a.numHs));
	} else {
		elem = elemBase;
		constraints.push('H0');
	}
	constraints.push('D' + degree);
	if (a.charge >= 0) {
		constraints.push('+' + a.charge);
	} else {
		constraints.push('-' + (-a.charge));
	}
	let inside = `${elem};${constraints.join(';')}`;
	if (a.mapNum > 0) {
		inside += ':' + a.mapNum;
	}
	return '[' + inside + ']';
}

function bondToken(b: ParsedBond, aStart: ParsedAtom, aEnd: ParsedAtom): string {
	// A bond is aromatic if either RDKit tagged it, or both endpoints are
	// aromatic (which catches kekulized aromatic bonds where the JSON reports
	// bo=2 but the atom-level aromaticity is preserved). In SMARTS an aromatic
	// bond is implicit between two lowercase-symbol atoms, so we emit nothing.
	const isAromatic = b.isAromatic || (aStart.aromatic && aEnd.aromatic && b.order <= 2);
	if (isAromatic) {
		return '';
	}
	if (b.order === 2) {
		return '=';
	}
	if (b.order === 3) {
		return '#';
	}
	return '';
}

function ringDigit(d: number): string {
	if (d < 10) {
		return String(d);
	}
	// SMILES multi-digit ring closures use `%NN` (two digits).
	return '%' + (d < 100 ? ('0' + d).slice(-2) : String(d));
}

interface EmitNode {
	atomIdx: number;
	children: { edge: ParsedBond; node: EmitNode }[];
	ringClosures: { digit: number; bond: ParsedBond }[];
}

/**
 * Emit a SMARTS string for the subgraph of `comp` restricted to `atomIdxs`.
 * Handles rings via closure digits and disconnected fragments via `.`.
 *
 * `options.style`:
 *  - `'simple'` (default): every atom → `[elem:mapNum]` (or `[elem]` if unmapped).
 *  - `'rdchiral'`: RDChiral / ASKCOS convention — full `H;D;+q` constraints
 *    only on atoms that are in the reacting center (`reactingMapNums`).
 *    Environment atoms (in the subgraph via radius expansion) get the
 *    lighter `[elem:mapNum]` token, and unmapped atoms (leaving groups)
 *    get a bare `[elem]`. This mirrors what RDChiral emits so the template
 *    can be matched against or fed back into an RDChiral-style library.
 *
 * `options.reactingMapNums`: set of atom-map numbers considered part of the
 * reaction center. Only meaningful when `style === 'rdchiral'`. If omitted
 * in rdchiral mode, every mapped atom is treated as a center atom (matches
 * the pre-refactor behaviour and keeps the option optional).
 *
 * `options.commonMapNums`: set of map numbers that appear on *both* sides
 * of the reaction. Map numbers not in this set identify leaving/arriving
 * groups and are stripped from the emitted atom (rendered as if unmapped),
 * matching RDChiral's convention that leaving-group identity is not
 * tracked across the arrow. If omitted, every non-zero map number is
 * kept as-is (pre-refactor behaviour).
 */
export function emitSubgraphSmarts(
	comp: ParsedComponent,
	atomIdxs: Set<number>,
	options: {
		style?: TemplateStyle;
		reactingMapNums?: ReadonlySet<number>;
		commonMapNums?: ReadonlySet<number>;
	} = {}
): string | null {
	if (atomIdxs.size === 0) {
		return null;
	}
	const style: TemplateStyle = options.style === 'rdchiral' ? 'rdchiral' : 'simple';
	const reactingMapNums = options.reactingMapNums;
	const commonMapNums = options.commonMapNums;

	// Effective map number for `a`: 0 if the atom is a leaving/arriving
	// group (its map number appears on only one side of `>>`), otherwise
	// the atom's declared map number. Callers that don't opt into the
	// leaving-group check by passing `commonMapNums` keep every map number.
	const effectiveMapNum = (a: ParsedAtom): number => {
		if (a.mapNum <= 0) {
			return 0;
		}
		if (commonMapNums && !commonMapNums.has(a.mapNum)) {
			return 0;
		}
		return a.mapNum;
	};

	const adj = buildAdjacency(comp);

	// Heavy-atom degree in the *full* component — used by the RDChiral-style
	// emitter. Simple emitter ignores this.
	const fullDegree = new Map<number, number>();
	for (let i = 0; i < comp.atoms.length; i++) {
		fullDegree.set(i, (adj.get(i) ?? []).length);
	}

	// Restrict adjacency to the subgraph so ring closures don't leak outside.
	const subAdj = new Map<number, AdjEntry[]>();
	for (const idx of atomIdxs) {
		const entries = (adj.get(idx) ?? []).filter(n => atomIdxs.has(n.other));
		subAdj.set(idx, entries);
	}

	const visited = new Set<number>();
	const closureDone = new Set<string>();
	let nextDigit = 1;
	const nodeByAtom = new Map<number, EmitNode>();

	const pairKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

	const dfs = (atomIdx: number, parentIdx: number | null): EmitNode => {
		visited.add(atomIdx);
		const node: EmitNode = { atomIdx, children: [], ringClosures: [] };
		nodeByAtom.set(atomIdx, node);
		const entries = subAdj.get(atomIdx) ?? [];
		for (const { other, bond } of entries) {
			if (other === parentIdx) {
				continue;
			}
			if (visited.has(other)) {
				const key = pairKey(atomIdx, other);
				if (!closureDone.has(key)) {
					closureDone.add(key);
					const digit = nextDigit++;
					node.ringClosures.push({ digit, bond });
					const otherNode = nodeByAtom.get(other);
					if (otherNode) {
						otherNode.ringClosures.push({ digit, bond });
					}
				}
			} else {
				const child = dfs(other, atomIdx);
				node.children.push({ edge: bond, node: child });
			}
		}
		return node;
	};

	const formatAtom = (a: ParsedAtom): string => {
		const eMap = effectiveMapNum(a);
		if (style === 'rdchiral') {
			// Unmapped atom OR leaving/arriving group → bare element.
			// Leaving groups render exactly like naturally-unmapped atoms
			// (e.g. `Br` for `[Br:19]` that only appears on the reactant
			// side of the arrow), matching RDChiral's convention.
			if (eMap <= 0) {
				return atomTokenBareElement(a);
			}
			// Environment atom OR special-group-promoted spectator
			// (structurally in the template but not itself a reaction
			// center) → simple `[elem:mapNum]`. RDChiral does this so the
			// atom's identity is preserved without over-constraining.
			if (reactingMapNums && !reactingMapNums.has(eMap)) {
				return atomToken({ ...a, mapNum: eMap });
			}
			// Original reaction-center atom (bond/charge diff from the
			// analyzer) → full `[atom;H;D;+q]` constraints.
			return atomTokenRdchiral({ ...a, mapNum: eMap }, fullDegree.get(a.idx) ?? 0);
		}
		return atomToken({ ...a, mapNum: eMap });
	};

	const format = (node: EmitNode): string => {
		const atom = comp.atoms[node.atomIdx];
		let s = formatAtom(atom);
		for (const { digit, bond } of node.ringClosures) {
			const other = bond.beginIdx === node.atomIdx ? bond.endIdx : bond.beginIdx;
			s += bondToken(bond, atom, comp.atoms[other]) + ringDigit(digit);
		}
		for (let i = 0; i < node.children.length; i++) {
			const c = node.children[i];
			const inner = bondToken(c.edge, atom, comp.atoms[c.node.atomIdx]) + format(c.node);
			if (i < node.children.length - 1) {
				s += '(' + inner + ')';
			} else {
				s += inner;
			}
		}
		return s;
	};

	// Pick roots deterministically (smallest atom index in each connected piece).
	const fragments: string[] = [];
	const rootOrder = [...atomIdxs].sort((a, b) => a - b);
	for (const root of rootOrder) {
		if (visited.has(root)) {
			continue;
		}
		fragments.push(format(dfs(root, null)));
	}
	return fragments.length > 0 ? fragments.join('.') : null;
}

// ─── Template highlight helpers ──────────────────────────────────────────

/**
 * Soft pink used to wash the retro-template atoms/bonds. Chosen to be
 * visually distinct from the reaction-center colors (red/green/orange) so
 * both overlays can coexist on the same drawing without clashing.
 * RDKit's draw-options use 0–1 RGB, so this is `#f8bbd0`-ish.
 */
export const TEMPLATE_HIGHLIGHT_RGB: RgbColor = [0.97, 0.73, 0.82];

/**
 * Build per-component highlight payloads that shade every template atom
 * and every bond internal to the template subgraph in the template color.
 * Consumers can merge these with the reaction-center highlights so the
 * center still stands out on top of the pink template wash.
 */
export function buildTemplateHighlights(
	parsed: ParsedReaction,
	template: RetroTemplate
): { reactantHighlights: ComponentHighlight[]; productHighlights: ComponentHighlight[] } {
	const buildSide = (
		comps: ParsedComponent[],
		perComponentAtoms: number[][]
	): ComponentHighlight[] => comps.map((comp, i) => {
		const atomSet = new Set<number>(perComponentAtoms[i] ?? []);
		const atomIdxs = [...atomSet].sort((a, b) => a - b);
		const bondIdxs: number[] = [];
		comp.bonds.forEach((b, bIdx) => {
			if (atomSet.has(b.beginIdx) && atomSet.has(b.endIdx)) {
				bondIdxs.push(bIdx);
			}
		});
		const atomColorMap: Record<number, RgbColor> = {};
		for (const idx of atomIdxs) {
			atomColorMap[idx] = TEMPLATE_HIGHLIGHT_RGB;
		}
		const bondColorMap: Record<number, RgbColor> = {};
		for (const idx of bondIdxs) {
			bondColorMap[idx] = TEMPLATE_HIGHLIGHT_RGB;
		}
		return { atomIdxs, bondIdxs, atomColorMap, bondColorMap };
	});

	return {
		reactantHighlights: buildSide(parsed.reactants, template.reactantAtomIdxs),
		productHighlights: buildSide(parsed.products, template.productAtomIdxs),
	};
}

/**
 * Merge two arrays of per-component highlights. Later entries take
 * precedence in the color maps, so passing `[templateHl, centerHl]` gives
 * the reaction center visual priority over the template wash.
 */
export function mergeComponentHighlights(
	layers: (ComponentHighlight[] | undefined)[]
): ComponentHighlight[] {
	// Determine target length from the longest non-empty layer.
	let n = 0;
	for (const layer of layers) {
		if (layer && layer.length > n) {
			n = layer.length;
		}
	}
	const out: ComponentHighlight[] = [];
	for (let i = 0; i < n; i++) {
		const atomIdxSet = new Set<number>();
		const bondIdxSet = new Set<number>();
		const atomColorMap: Record<number, RgbColor> = {};
		const bondColorMap: Record<number, RgbColor> = {};
		for (const layer of layers) {
			const h = layer?.[i];
			if (!h) {
				continue;
			}
			h.atomIdxs.forEach(a => atomIdxSet.add(a));
			h.bondIdxs.forEach(b => bondIdxSet.add(b));
			Object.assign(atomColorMap, h.atomColorMap);
			Object.assign(bondColorMap, h.bondColorMap);
		}
		out.push({
			atomIdxs: [...atomIdxSet].sort((a, b) => a - b),
			bondIdxs: [...bondIdxSet].sort((a, b) => a - b),
			atomColorMap,
			bondColorMap,
		});
	}
	return out;
}

/**
 * Rewrite atom-map numbers in a reaction SMARTS so they run 1, 2, 3, … in
 * the order they first appear (reading left-to-right). This is the format
 * used by RDChiral, ASKCOS, and other template-library tools: two
 * chemically-equivalent templates extracted from different reactions will
 * canonicalize to the same string, which lets them be hashed / deduplicated
 * cleanly.
 *
 * The transformation is purely lexical — we don't need to reparse the
 * SMARTS. Map numbers only ever appear as `:NUMBER]` inside a bracket
 * atom, so the regex is unambiguous.
 *
 * Example:
 *   input  [O:3]=[C:2]([N:11][c:12])[C:4]>>[O][C:2]([C:4])=[O:3].[N:11][c:12]
 *   output [O:1]=[C:2]([N:3][c:4])[C:5]>>[O][C:2]([C:5])=[O:1].[N:3][c:4]
 */
export function canonicalizeMapNums(smarts: string): string {
	const remap = new Map<string, number>();
	let counter = 0;
	return smarts.replace(/:(\d+)(?=\])/g, (_match, num: string) => {
		if (!remap.has(num)) {
			counter += 1;
			remap.set(num, counter);
		}
		return ':' + remap.get(num);
	});
}
