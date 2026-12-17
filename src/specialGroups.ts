// RDChiral-style "special groups" — functional-group SMARTS patterns that,
// when they overlap a reacting atom, cause the entire group to be treated as
// part of the reaction center.
//
// Why: without this, retro-templates over-generalize. For example an amide
// coupling template that omits the carbonyl `=O` would happily match ether
// synthesis or N-alkylation — the C is the same atom, only the =O
// distinguishes the chemistry.
//
// The list is a curated subset of RDChiral's `special_groups.py`. We keep it
// small and unambiguous so RDKit-Wasm's SMARTS parser handles every entry
// cleanly (recursive SMARTS with `$(...)` are avoided).

import { ParsedComponent, ParsedReaction } from './reactionAnalyzer';

/**
 * SMARTS patterns whose atoms should be promoted to the reaction center
 * when at least one of them is already there. Order matters only for
 * cosmetic reasons — the expander iterates to a fixed point regardless.
 */
export const SPECIAL_GROUP_SMARTS: readonly string[] = Object.freeze([
	// Carbonyl and derivatives (biggest source of over-generalization).
	'[C]=[O]',                    // carbonyl (aldehyde, ketone, acid, ester, amide C=O)
	'[C](=[O])[O,N,S]',           // carbonyl + heteroatom (acid, ester, amide, thioamide)
	'[C](=[O])[Cl,Br,I,F]',       // acyl halide
	'[c]=[O]',                    // aromatic carbonyl (rare, e.g. quinones)
	'[C]=[S]',                    // thiocarbonyl

	// Sulfonyl derivatives.
	'[S](=[O])(=[O])',            // sulfonyl core
	'[S](=[O])(=[O])[Cl,Br,I,F]', // sulfonyl halide
	'[S](=[O])(=[O])[O,N]',       // sulfonate / sulfonamide
	'[S](=[O])',                  // sulfoxide

	// Nitro / nitroso.
	'[N+](=[O])[O-]',             // nitro
	'[N]=[O]',                    // nitroso
	'[N]=[N+]=[N-]',              // azide

	// Boronic-acid derivatives (Suzuki coupling — critical).
	'[B]([O])[O]',                // boronic acid / ester
	'[B]([F])([F])[F]',           // trifluoroborate

	// Phosphorus.
	'[P](=[O])([O])[O]',          // phosphonate / phosphate

	// Multiple bonds worth freezing as functional units.
	'[C]#[N]',                    // nitrile
	'[C]=[N]',                    // imine / hydrazone (C side)
	'[N]#[C]',                    // isonitrile (rare)
	'[C]#[C]',                    // alkyne
	'[C]=[C]',                    // alkene

	// Common leaving-group ensembles.
	'[N]=[O]',                    // (duplicate above but harmless)
	'[O][S](=[O])(=[O])',         // OSO2- (tosylate / mesylate handle)
]) as readonly string[];

/**
 * Minimal RDKit surface we depend on. Kept as a structural interface so
 * tests can pass in a stub without importing the real WASM module.
 */
export interface RDKitLike {
	get_qmol(smarts: string): {
		is_valid(): boolean;
		delete?(): void;
	} | null;
	get_mol(smiles: string): {
		is_valid(): boolean;
		get_substruct_matches(query: any): string;
		delete?(): void;
	} | null;
}

/**
 * Result of the special-group expansion pass.
 *
 * `mapNums` is the expanded set of reacting-atom map numbers — this is what
 * flows back into `analysis.reactingAtomMapNums` and drives the BFS seed
 * discovery in `expandFromSeeds`.
 *
 * `reactantSeedIdxs` / `productSeedIdxs` are per-component sets of extra
 * atom indices that should also be used as BFS seeds. This is how unmapped
 * atoms in matched special groups (e.g. the two OH oxygens of a boronic
 * acid, whose atoms carry no map numbers) still make it into the template.
 */
export interface ExpandedReactingSet {
	mapNums: Set<number>;
	reactantSeedIdxs: Set<number>[];
	productSeedIdxs: Set<number>[];
}

/**
 * Expand `seeds` (map numbers of atoms already flagged as reacting) by
 * running every `SPECIAL_GROUP_SMARTS` pattern against every reactant and
 * product component. For each match that touches at least one seed atom,
 * mapped atoms in that match are added to `mapNums`, and unmapped atoms
 * are added to that component's `seedIdxs` so BFS radius expansion still
 * pulls them into the template. Iterates to a fixed point.
 *
 * Returns fresh sets — the input `seeds` is not mutated. If `seeds` is
 * empty, returns empty sets without invoking RDKit.
 */
export function expandReactingAtoms(
	rdkit: RDKitLike,
	parsed: ParsedReaction,
	seeds: ReadonlySet<number>,
): ExpandedReactingSet {
	const mapNums = new Set<number>(seeds);
	const reactantSeedIdxs: Set<number>[] = parsed.reactants.map(() => new Set<number>());
	const productSeedIdxs: Set<number>[] = parsed.products.map(() => new Set<number>());
	if (mapNums.size === 0) {
		return { mapNums, reactantSeedIdxs, productSeedIdxs };
	}

	// Pre-parse every SMARTS once so we don't repeat the work per component.
	const queries: { smarts: string; qmol: any }[] = [];
	for (const smarts of SPECIAL_GROUP_SMARTS) {
		try {
			const q = rdkit.get_qmol(smarts);
			if (q && q.is_valid()) {
				queries.push({ smarts, qmol: q });
			} else {
				q?.delete?.();
			}
		} catch {
			// Skip patterns the current RDKit build can't parse.
		}
	}

	interface SideRef {
		comp: ParsedComponent;
		seedIdxs: Set<number>;
	}
	const sides: SideRef[] = [
		...parsed.reactants.map((comp, i) => ({ comp, seedIdxs: reactantSeedIdxs[i] })),
		...parsed.products.map((comp, i) => ({ comp, seedIdxs: productSeedIdxs[i] })),
	];

	// Precompute per-component radius-1 neighborhood of the reacting atoms.
	// A special-group match qualifies for promotion if it overlaps this
	// neighborhood, which correctly picks up groups anchored on unmapped
	// atoms adjacent to a reacting atom (e.g. the `B(O)O` on a boronic
	// acid — the B itself carries no map number but sits one hop from the
	// mapped aryl carbon whose C-B bond changes).
	//
	// CRITICAL: this is computed exactly once from the *initial* seeds,
	// not recomputed each iteration. Recomputing against a growing
	// `mapNums` causes cascading promotion through connected functional
	// groups — e.g. locking C:5 next to an imide carbonyl would also
	// lock the far carbonyl of the same imide via chain promotion,
	// producing over-specified templates. RDChiral's semantics: a group
	// is "locked" iff it overlaps the reaction center's radius-1
	// neighborhood, full stop.
	function computeNeighborhood(comp: ParsedComponent): Set<number> {
		const anchors = new Set<number>();
		for (const a of comp.atoms) {
			if (a.mapNum > 0 && seeds.has(a.mapNum)) {
				anchors.add(a.idx);
			}
		}
		const n = new Set<number>(anchors);
		if (anchors.size === 0) {
			return n;
		}
		// Exactly one hop out from the anchor set. We must NOT read from `n`
		// while adding to it, otherwise the frontier expands transitively
		// across the whole connected fragment (bonds are iterated in atom
		// order, so newly-added atoms would trigger further expansion in
		// the same loop). Snapshot the anchor set first.
		for (const b of comp.bonds) {
			if (anchors.has(b.beginIdx)) {
				n.add(b.endIdx);
			}
			if (anchors.has(b.endIdx)) {
				n.add(b.beginIdx);
			}
		}
		return n;
	}

	// Freeze per-component neighborhoods based on the *initial* seed set.
	const neighborhoods: Set<number>[] = sides.map(({ comp }) => computeNeighborhood(comp));

	try {
		// Iterate to a fixed point over promotion of *unmapped* atoms into
		// per-component seedIdxs (the mapped-atom `mapNums` set converges
		// in one pass because the neighborhood is frozen). Bounded loop as
		// belt-and-suspenders.
		let changed = true;
		let guard = 0;
		while (changed && guard < 32) {
			changed = false;
			guard++;
			for (let sideIdx = 0; sideIdx < sides.length; sideIdx++) {
				const { comp, seedIdxs } = sides[sideIdx];
				if (comp.unparseable) {
					continue;
				}
				const neighborhood = neighborhoods[sideIdx];
				let mol: any = null;
				try {
					mol = rdkit.get_mol(comp.smiles);
					if (!mol || !mol.is_valid()) {
						continue;
					}
					for (const { qmol } of queries) {
						let matchStr: string;
						try {
							matchStr = mol.get_substruct_matches(qmol);
						} catch {
							continue;
						}
						let matches: Array<{ atoms?: number[] }> = [];
						try {
							matches = JSON.parse(matchStr);
						} catch {
							continue;
						}
						if (!Array.isArray(matches)) {
							continue;
						}
						for (const m of matches) {
							const atomIdxs = Array.isArray(m?.atoms) ? m.atoms : [];
							// Match qualifies if any of its atoms sits inside the
							// radius-1 neighborhood of a reacting atom, or has
							// already been promoted via a previous pass.
							let touchesReacting = false;
							for (const idx of atomIdxs) {
								if (neighborhood.has(idx) || seedIdxs.has(idx)) {
									touchesReacting = true;
									break;
								}
							}
							if (!touchesReacting) {
								continue;
							}
							for (const idx of atomIdxs) {
								const atom = comp.atoms[idx];
								if (!atom) {
									continue;
								}
								if (atom.mapNum > 0) {
									if (!mapNums.has(atom.mapNum)) {
										mapNums.add(atom.mapNum);
										changed = true;
									}
								} else {
									if (!seedIdxs.has(idx)) {
										seedIdxs.add(idx);
										changed = true;
									}
								}
							}
						}
					}
				} finally {
					mol?.delete?.();
				}
			}
		}
	} finally {
		for (const { qmol } of queries) {
			qmol?.delete?.();
		}
	}

	return { mapNums, reactantSeedIdxs, productSeedIdxs };
}
