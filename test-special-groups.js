// Tests for src/specialGroups.ts.
// Run: `npm run compile && node test-special-groups.js`
//
// We drive `expandReactingAtoms` with a hand-built RDKit stub so the test
// doesn't require WASM. The stub knows how to answer `get_substruct_matches`
// for a couple of hard-coded SMARTS/SMILES pairs — enough to prove the
// promotion + fixed-point logic works.

const { expandReactingAtoms } = require('./out/specialGroups.js');

let passed = 0;
let failed = 0;
const failures = [];

function section(name) {
	console.log(`\n── ${name} ──`);
}
function eq(actual, expected, name) {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	if (a === e) {
		passed++;
		console.log(`  \u2713 ${name}`);
	} else {
		failed++;
		failures.push(`${name}: expected ${e} got ${a}`);
		console.log(`  \u2717 ${name}\n    expected: ${e}\n    got:      ${a}`);
	}
}

/**
 * Build a fake RDKit-like object. `matchTable` maps
 * `${componentSmiles}::${smarts}` to an array of matches, each as
 * `{ atoms: number[] }`. Everything else returns an empty match list.
 */
function makeFakeRDKit(matchTable) {
	return {
		get_qmol(smarts) {
			return {
				smarts,
				is_valid: () => true,
				delete() { /* noop */ },
			};
		},
		get_mol(smi) {
			return {
				is_valid: () => true,
				get_substruct_matches(q) {
					const key = `${smi}::${q.smarts}`;
					const hits = matchTable[key] ?? [];
					return JSON.stringify(hits);
				},
				delete() { /* noop */ },
			};
		},
	};
}

// ─── promotion: carbonyl O gets added to reacting set ─────────────────────
section('special-group promotion — carbonyl O');
{
	// Product side of an amide coupling: [CH3][C:1](=[O:2])[NH:3][CH3]
	// Reacting seeds from the analyzer: {1, 3}. The carbonyl O (:2) should
	// be promoted because it's part of a `[C]=[O]` match containing C:1.
	const parsed = {
		reactants: [],
		agents: [],
		products: [{
			smiles: '[CH3][C:1](=[O:2])[NH:3][CH3]',
			atoms: [
				{ idx: 0, mapNum: 0, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
				{ idx: 1, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
				{ idx: 2, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
				{ idx: 3, mapNum: 3, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
				{ idx: 4, mapNum: 0, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
				{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
				{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },
			],
		}],
	};
	const rdkit = makeFakeRDKit({
		// SMARTS `[C]=[O]` matches C:1 (idx 1) and O:2 (idx 2).
		'[CH3][C:1](=[O:2])[NH:3][CH3]::[C]=[O]': [{ atoms: [1, 2] }],
		// SMARTS `[C](=[O])[O,N,S]` matches C:1, O:2, N:3.
		'[CH3][C:1](=[O:2])[NH:3][CH3]::[C](=[O])[O,N,S]': [{ atoms: [1, 2, 3] }],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([1, 3]));
	// {1,3} → {1,3,2} (carbonyl O promoted); N:3 already reacting, no change.
	eq([...expanded.mapNums].sort(), [1, 2, 3], 'carbonyl O promoted to reacting set');
}

// ─── no promotion when no seed touches the group ──────────────────────────
section('special-group promotion — untouched group ignored');
{
	// Reactant has TWO carbonyls; only one contains a seed atom. The other
	// C=O must NOT be promoted (would silently over-tag the template).
	const parsed = {
		reactants: [{
			smiles: '[C:1]=[O:2].C=O',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },
				{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
				{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },
				{ idx: 3, mapNum: 0, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
				{ beginIdx: 2, endIdx: 3, order: 2, isAromatic: false },
			],
		}],
		agents: [],
		products: [],
	};
	const rdkit = makeFakeRDKit({
		// Two matches for `[C]=[O]`: one with C:1/O:2, one unmapped.
		'[C:1]=[O:2].C=O::[C]=[O]': [
			{ atoms: [0, 1] },
			{ atoms: [2, 3] },
		],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([1]));
	// C:1 is a seed → its match promotes O:2. The unmapped C/O carbonyl has
	// no mapped atoms at all, so nothing to promote (and no seed in it).
	eq([...expanded.mapNums].sort(), [1, 2], 'only the group containing a seed is promoted');
}

// ─── fixed-point iteration ────────────────────────────────────────────────
section('special-group promotion — fixed-point chain');
{
	// [C:1](=[O:2])[N:3]C  with initial seed {1}. First pass: `[C]=[O]`
	// matches {1,2} and promotes O:2. Second pass: `[C](=[O])[O,N,S]`
	// matches {1,2,3} and promotes N:3. Verifies the outer loop iterates.
	const parsed = {
		reactants: [{
			smiles: '[C:1](=[O:2])[N:3]C',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
				{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
				{ idx: 2, mapNum: 3, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
				{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
				{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
				{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },
			],
		}],
		agents: [],
		products: [],
	};
	const rdkit = makeFakeRDKit({
		'[C:1](=[O:2])[N:3]C::[C]=[O]': [{ atoms: [0, 1] }],
		'[C:1](=[O:2])[N:3]C::[C](=[O])[O,N,S]': [{ atoms: [0, 1, 2] }],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([1]));
	eq([...expanded.mapNums].sort(), [1, 2, 3], 'chained promotion reaches N:3');
}

// ─── empty seeds short-circuit ────────────────────────────────────────────
section('special-group promotion — empty seeds');
{
	const parsed = { reactants: [], agents: [], products: [] };
	// Fake RDKit that throws if called — proves we short-circuit.
	const rdkit = {
		get_qmol() { throw new Error('should not be called'); },
		get_mol() { throw new Error('should not be called'); },
	};
	const expanded = expandReactingAtoms(rdkit, parsed, new Set());
	eq([...expanded.mapNums], [], 'empty seeds → empty set, no RDKit calls');
}

// ─── unparseable components are skipped ───────────────────────────────────
section('special-group promotion — unparseable components');
{
	const parsed = {
		reactants: [{
			smiles: '[weird agent]',
			atoms: [],
			bonds: [],
			unparseable: true,
		}],
		agents: [],
		products: [{
			smiles: '[C:1]=[O:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },
				{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false }],
		}],
	};
	const rdkit = makeFakeRDKit({
		'[C:1]=[O:2]::[C]=[O]': [{ atoms: [0, 1] }],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([1]));
	eq([...expanded.mapNums].sort(), [1, 2], 'unparseable component skipped without error');
}

// ─── unmapped atoms promoted as extra seed indices ──────────────────────
section('special-group promotion — unmapped atoms of B(OH)2');
{
	// Suzuki-style reactant: [c:1]B(O)O where B and both OH's are unmapped.
	// Seed set is {1} (the aryl C is reacting because its C-B bond breaks).
	// The special-group SMARTS `[B]([O])[O]` matches [B, O, O] (idx 1,2,3)
	// — none carrying map numbers. But B sits at radius 1 from C:1, so the
	// match overlaps the reacting-atom neighborhood {0, 1} and fires. The
	// three unmapped atoms should land in `reactantSeedIdxs[0]`.
	const parsed = {
		reactants: [{
			smiles: '[c:1]B(O)O',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },
				{ idx: 1, mapNum: 0, atomicNum: 5, charge: 0, numHs: 0, aromatic: false },
				{ idx: 2, mapNum: 0, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
				{ idx: 3, mapNum: 0, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
			],
		}],
		agents: [],
		products: [],
	};
	const rdkit = makeFakeRDKit({
		'[c:1]B(O)O::[B]([O])[O]': [{ atoms: [1, 2, 3] }],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([1]));
	eq([...expanded.mapNums].sort(), [1], 'mapNums unchanged — no other mapped atoms in the match');
	eq(
		[...expanded.reactantSeedIdxs[0]].sort((a, b) => a - b),
		[1, 2, 3],
		'unmapped B and both OH oxygens promoted as extra seed indices'
	);
}

// ─── neighborhood is strictly radius-1 (regression) ────────────────────
section('special-group promotion — neighborhood does not expand transitively');
{
	// Regression: previous version of `computeNeighborhood` mutated its
	// working set while iterating bonds in atom order, causing the
	// "radius-1" frontier to grow across the entire connected fragment.
	// In an amide-coupling reactant like `[NH2:3]c1ccc(B(O)O)cc1`, that
	// bug would let the boronic-acid `[B]([O])[O]` match — which is 4
	// hops from the mapped amine N:3 — fire and wrongly promote B/O/O
	// into the reacting set. This test locks the correct radius-1
	// behaviour: only the aryl C directly bonded to N:3 is in the
	// neighborhood, so the distant boronic acid must NOT be promoted.
	//
	// Atom layout (mimicking `[NH2:3]c1ccc(B(O)O)cc1` with a 6-ring):
	//   idx 0: N:3 (seed)
	//   idx 1-6: aryl carbons c:4..c:9 (unmapped except c:4)
	//   idx 7:  B  (unmapped)
	//   idx 8:  O  (unmapped)
	//   idx 9:  O  (unmapped)
	const parsed = {
		reactants: [{
			smiles: '[NH2:3]c1ccc(B(O)O)cc1',
			atoms: [
				{ idx: 0, mapNum: 3, atomicNum: 7, charge: 0, numHs: 2, aromatic: false },
				{ idx: 1, mapNum: 4, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },
				{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				{ idx: 4, mapNum: 0, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },
				{ idx: 5, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				{ idx: 6, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				{ idx: 7, mapNum: 0, atomicNum: 5, charge: 0, numHs: 0, aromatic: false },
				{ idx: 8, mapNum: 0, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
				{ idx: 9, mapNum: 0, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: true },
				{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: true },
				{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: true },
				{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },
				{ beginIdx: 5, endIdx: 6, order: 1, isAromatic: true },
				{ beginIdx: 6, endIdx: 1, order: 1, isAromatic: true },
				{ beginIdx: 4, endIdx: 7, order: 1, isAromatic: false },
				{ beginIdx: 7, endIdx: 8, order: 1, isAromatic: false },
				{ beginIdx: 7, endIdx: 9, order: 1, isAromatic: false },
			],
		}],
		agents: [],
		products: [],
	};
	const rdkit = makeFakeRDKit({
		'[NH2:3]c1ccc(B(O)O)cc1::[B]([O])[O]': [{ atoms: [7, 8, 9] }],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([3]));
	// The boronic acid is 4 hops from N:3 — outside the true radius-1
	// neighborhood {N:3, c:4}. Must not be promoted.
	eq([...expanded.mapNums].sort(), [3], 'distant boronic acid not promoted into mapNums');
	eq(
		[...expanded.reactantSeedIdxs[0]].sort((a, b) => a - b),
		[],
		'distant boronic-acid atoms not promoted into extra seed indices'
	);
}

// ─── promotion does not cascade across functional groups ────────────────
section('special-group promotion — no cascade through imide');
{
	// Regression for the glutarimide SN2 case
	//   [C:2](=[O:1])[C:3][C:4][C:5]([Br:19])[C:16](=[O:17])[N:18]
	// with seeds {5, 19}. The α-carbonyl (C:16=O:17-N:18) is adjacent to
	// C:5 and legitimately gets locked by `[C](=[O])[O,N,S]`. But the
	// FAR carbonyl (C:2=O:1) is *not* within radius 1 of any real
	// reaction center — it only becomes reachable if the neighborhood is
	// recomputed against a growing mapNums (via chain expansion through
	// N:18). Locking C:2/O:1 over-specifies the template. This test
	// enforces the freeze: only atoms within radius 1 of the original
	// seeds may seed group promotion.
	const parsed = {
		reactants: [{
			smiles: '[C:2](=[O:1])[C:3][C:4][C:5]([Br:19])[C:16](=[O:17])[N:18]',
			atoms: [
				{ idx: 0, mapNum: 2,  atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
				{ idx: 1, mapNum: 1,  atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
				{ idx: 2, mapNum: 3,  atomicNum: 6, charge: 0, numHs: 2, aromatic: false },
				{ idx: 3, mapNum: 4,  atomicNum: 6, charge: 0, numHs: 2, aromatic: false },
				{ idx: 4, mapNum: 5,  atomicNum: 6, charge: 0, numHs: 1, aromatic: false },
				{ idx: 5, mapNum: 19, atomicNum: 35, charge: 0, numHs: 0, aromatic: false },
				{ idx: 6, mapNum: 16, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
				{ idx: 7, mapNum: 17, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
				{ idx: 8, mapNum: 18, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
				{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
				{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },
				{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },
				{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: false },
				{ beginIdx: 4, endIdx: 6, order: 1, isAromatic: false },
				{ beginIdx: 6, endIdx: 7, order: 2, isAromatic: false },
				{ beginIdx: 6, endIdx: 8, order: 1, isAromatic: false },
				// Closing bond to make the glutarimide ring: N:18 back to C:2.
				{ beginIdx: 8, endIdx: 0, order: 1, isAromatic: false },
			],
		}],
		agents: [],
		products: [],
	};
	const rdkit = makeFakeRDKit({
		// `[C]=[O]` matches (C:2/O:1) and (C:16/O:17).
		'[C:2](=[O:1])[C:3][C:4][C:5]([Br:19])[C:16](=[O:17])[N:18]::[C]=[O]': [
			{ atoms: [0, 1] }, // C:2 = O:1 — far carbonyl
			{ atoms: [6, 7] }, // C:16 = O:17 — near carbonyl (adjacent to C:5)
		],
		// `[C](=[O])[O,N,S]` matches both imide arms via the shared N:18.
		'[C:2](=[O:1])[C:3][C:4][C:5]([Br:19])[C:16](=[O:17])[N:18]::[C](=[O])[O,N,S]': [
			{ atoms: [0, 1, 8] }, // C:2 = O:1, N:18 — far arm
			{ atoms: [6, 7, 8] }, // C:16 = O:17, N:18 — near arm
		],
	});
	const expanded = expandReactingAtoms(rdkit, parsed, new Set([5, 19]));
	// Near arm is within radius 1 of C:5 (bond C:5–C:16) → C:16, O:17, N:18
	// legitimately promoted. Far arm's C:2/O:1 are radius 2+ from any seed
	// and MUST stay out even though N:18 (newly promoted) is bonded to C:2.
	eq(
		[...expanded.mapNums].sort((a, b) => a - b),
		[5, 16, 17, 18, 19],
		'near-arm imide locked; far-arm carbonyl stays out'
	);
}

// ─── Summary ─────────────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.log('\nFailures:');
	for (const f of failures) {
		console.log(`  - ${f}`);
	}
	process.exit(1);
}
