// Pure-logic tests for src/reactionAnalyzer.ts.
// Run: `npm run compile && node test-reaction-analyzer.js`
//
// Covers the RDKit-independent surface: splitReactionSmiles,
// extractAtomMapNumbers, isReactionMapped, and computeReactionCenter over
// hand-crafted ParsedReaction inputs. The parseComponent + parseMappedReaction
// entry points are validated live once Subtask 2 wires them into the renderer.

const {
	splitReactionSmiles,
	extractAtomMapNumbers,
	isReactionMapped,
	computeReactionCenter,
	validateMapping,
	hasHardMappingIssues,
	COLOR_BROKEN,
	COLOR_FORMED,
	COLOR_CHANGED,
} = require('./out/reactionAnalyzer.js');

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, name, detail) {
	if (cond) {
		passed++;
		console.log(`  ✓ ${name}`);
	} else {
		failed++;
		failures.push({ name, detail });
		console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
	}
}

function eq(actual, expected, name) {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	assert(a === e, name, a === e ? '' : `expected ${e}, got ${a}`);
}

function section(name) {
	console.log(`\n── ${name} ──`);
}

// ─── splitReactionSmiles ─────────────────────────────────────────────────

section('splitReactionSmiles');

eq(
	splitReactionSmiles('CCO>>CC=O'),
	{ reactants: ['CCO'], agents: [], products: ['CC=O'] },
	'no agents (>>)',
);

eq(
	splitReactionSmiles('CCO>[O]>CC=O'),
	{ reactants: ['CCO'], agents: ['[O]'], products: ['CC=O'] },
	'single agent',
);

eq(
	splitReactionSmiles('c1ccccc1.[N+](=O)[O-]>OS(=O)(=O)O>c1ccc([N+](=O)[O-])cc1'),
	{
		reactants: ['c1ccccc1', '[N+](=O)[O-]'],
		agents: ['OS(=O)(=O)O'],
		products: ['c1ccc([N+](=O)[O-])cc1'],
	},
	'multi-component reactants + one agent',
);

assert(splitReactionSmiles('CCO') === null, 'no > returns null');
assert(splitReactionSmiles('CCO>CC=O') === null, 'single > returns null');
assert(splitReactionSmiles('CCO>>>CC=O') === null, 'three > returns null');

// ─── extractAtomMapNumbers ───────────────────────────────────────────────

section('extractAtomMapNumbers');

eq(extractAtomMapNumbers('CCO'), [0, 0, 0], 'unmapped organic subset');

eq(extractAtomMapNumbers('[C:1][C:2][O:3]'), [1, 2, 3], 'fully mapped');

eq(
	extractAtomMapNumbers('[O:1]=[C:2][O:3][C:4]'),
	[1, 2, 3, 4],
	'mapped ester with = bond',
);

eq(
	extractAtomMapNumbers('[C:2]=[O:1]'),
	[2, 1],
	'reversed map order preserved (atom order)',
);

eq(
	extractAtomMapNumbers('[NH3+:5][C:6](=O)O'),
	[5, 6, 0, 0],
	'partially mapped with bracket charge + implicit H',
);

eq(
	extractAtomMapNumbers('ClCC[Br]'),
	[0, 0, 0, 0],
	'two-letter organic subset (Cl, Br) counted correctly',
);

eq(
	extractAtomMapNumbers('c1ccc([N+](=O)[O-])cc1'),
	[0, 0, 0, 0, 0, 0, 0, 0, 0],
	'aromatic + charged bracket atoms (9 atoms: 6 aromatic C + N + 2 O)',
);

eq(
	extractAtomMapNumbers('[C:1]1[C:2][C:3][C:4][C:5][C:6]1'),
	[1, 2, 3, 4, 5, 6],
	'ring digits ignored',
);

// ─── isReactionMapped ────────────────────────────────────────────────────

section('isReactionMapped');

assert(isReactionMapped('[C:2]=[O:1]>>[C:2][OH:1]') === true, 'aldehyde reduction (mapped)');
assert(
	isReactionMapped('[O:1]=[C:2][O:3][C:4]>>[O:1]=[C:2][OH].[OH:3][C:4]') === true,
	'ester hydrolysis (mapped, multi-product)',
);
assert(isReactionMapped('CCO>>CC=O') === false, 'plain SMILES rejected');
assert(isReactionMapped('CCO') === false, 'non-reaction rejected');
assert(
	isReactionMapped('[C:1]CO>>CCO') === false,
	'only one shared mapped atom rejected',
);

// ─── computeReactionCenter ──────────────────────────────────────────────

section('computeReactionCenter — aldehyde reduction');
// [C:2]=[O:1]  >>  [C:2][OH:1]
// One bond changes order 2 -> 1 between mapped atoms {1, 2}.
{
	const parsed = {
		reactants: [
			{
				smiles: '[C:2]=[O:1]',
				atoms: [
					{ idx: 0, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 1, atomicNum: 8, charge: 0 },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false }],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[C:2][OH:1]',
				atoms: [
					{ idx: 0, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 1, atomicNum: 8, charge: 0 },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
	};

	const rc = computeReactionCenter(parsed);
	eq(rc.bondChanges.length, 1, 'exactly one bond change');
	eq(rc.bondChanges[0].kind, 'changed', 'kind = changed');
	eq(rc.bondChanges[0].mapA, 1, 'mapA sorted ascending');
	eq(rc.bondChanges[0].mapB, 2, 'mapB');
	eq(rc.bondChanges[0].beforeOrder, 2, 'beforeOrder');
	eq(rc.bondChanges[0].afterOrder, 1, 'afterOrder');
	eq([...rc.reactingAtomMapNums].sort(), [1, 2], 'reacting atom maps');

	// Reactant side: bond 0 highlighted with CHANGED color; both atoms highlighted red.
	const rH = rc.reactantHighlights[0];
	eq(rH.atomIdxs.sort(), [0, 1], 'reactant atomIdxs');
	eq(rH.bondIdxs, [0], 'reactant bondIdxs');
	eq(rH.bondColorMap[0], COLOR_CHANGED, 'reactant bond color = CHANGED');
	eq(rH.atomColorMap[0], COLOR_BROKEN, 'reactant atom color = BROKEN (red)');

	// Product side: bond 0 highlighted CHANGED; both atoms highlighted green.
	const pH = rc.productHighlights[0];
	eq(pH.bondIdxs, [0], 'product bondIdxs');
	eq(pH.bondColorMap[0], COLOR_CHANGED, 'product bond color = CHANGED');
	eq(pH.atomColorMap[0], COLOR_FORMED, 'product atom color = FORMED (green)');
}

section('computeReactionCenter — ester hydrolysis');
// Reactant  [O:1]=[C:2][O:3][C:4]     bonds: 0=1(2), 1-2(1), 2-3(1)
//                                     mapped bonds: (1,2)=2, (2,3)=1, (3,4)=1
// Product 1 [O:1]=[C:2][OH]            bonds: 0=1(2), 1-2(1); mapped: (1,2)=2
// Product 2 [OH:3][C:4]                bonds: 0-1(1);         mapped: (3,4)=1
// Diff → (2,3) BROKEN, (1,2) unchanged, (3,4) unchanged.
{
	const parsed = {
		reactants: [
			{
				smiles: '[O:1]=[C:2][O:3][C:4]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0 },
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0 },
					{ idx: 3, mapNum: 4, atomicNum: 6, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },
				],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[O:1]=[C:2][OH]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0 },
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 0, atomicNum: 8, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
				],
			},
			{
				smiles: '[OH:3][C:4]',
				atoms: [
					{ idx: 0, mapNum: 3, atomicNum: 8, charge: 0 },
					{ idx: 1, mapNum: 4, atomicNum: 6, charge: 0 },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
	};

	const rc = computeReactionCenter(parsed);
	// With external-connectivity detection: 1 mapped-mapped 'broken' (C:2-O:3)
	// + 1 external 'formed' (C:2 gains a bond to the unmapped OH on product 0)
	// + 1 external 'broken' (C:4 loses a bond that... wait, no — both endpoints
	// of C:4's product bond are mapped in [OH:3][C:4]). Actual expectation:
	// 1 mapped-mapped broken + 1 external formed = 2 changes.
	eq(rc.bondChanges.length, 2, 'two bond changes (1 mapped-mapped broken + 1 external formed)');
	const mainBc = rc.bondChanges.find(bc => !bc.external);
	eq(mainBc.kind, 'broken', 'main change kind = broken');
	eq(mainBc.mapA, 2, 'main mapA = 2');
	eq(mainBc.mapB, 3, 'main mapB = 3');
	eq(mainBc.beforeOrder, 1, 'main beforeOrder = 1');
	eq(mainBc.afterOrder, undefined, 'main afterOrder = undefined');
	const extBc = rc.bondChanges.find(bc => bc.external);
	eq(extBc.kind, 'formed', 'external change on C:2 = formed (new OH on product)');
	eq(extBc.mapA, 2, 'external mapA = 2 (the mapped atom, C:2)');
	eq(extBc.mapB, 0, 'external mapB = 0 (unmapped counterpart)');
	// Reacting atoms now include the atom whose external connectivity changed.
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [2, 3],
		'reacting atom maps = {2,3} (main broken + external formed both involve C:2 and O:3)');

	// Reactant component 0: bond 1 (the C-O being broken) BROKEN, red.
	const rH = rc.reactantHighlights[0];
	eq(rH.bondIdxs, [1], 'reactant bond 1 (the C-O being broken) highlighted');
	eq(rH.bondColorMap[1], COLOR_BROKEN, 'reactant bond color = BROKEN');
	eq(rH.atomIdxs.sort(), [1, 2], 'reactant atoms 1,2 (mapNum 2,3) highlighted');

	// Product 0: bond 1 (C:2-OH) is now highlighted as FORMED via external change.
	const p0 = rc.productHighlights[0];
	const p1 = rc.productHighlights[1];
	eq(p0.bondIdxs, [1], 'product 0 bond 1 (C:2-OH) highlighted as external formed');
	eq(p0.bondColorMap[1], COLOR_FORMED, 'product 0 external bond = FORMED (green)');
	eq(p1.bondIdxs, [], 'product 1 no bond highlights');
	eq(p0.atomIdxs, [1], 'product 0 atom with mapNum 2 highlighted');
	eq(p1.atomIdxs, [0], 'product 1 atom with mapNum 3 highlighted');
}

section('computeReactionCenter — Diels-Alder (formed + changed)');
// Butadiene [C:1]=[C:2][C:3]=[C:4] + ethylene [C:5]=[C:6]
// → cyclohexene [C:1]1[C:2]=[C:3][C:4][C:6][C:5]1
// Mapped bonds:
//   reactants: (1,2)=2, (2,3)=1, (3,4)=2, (5,6)=2
//   products:  (1,2)=1, (2,3)=2, (3,4)=1, (4,6)=1, (1,5)=1, (5,6)=1
// Diff:
//   (1,2)  2→1 changed
//   (2,3)  1→2 changed
//   (3,4)  2→1 changed
//   (5,6)  2→1 changed
//   (4,6)  formed
//   (1,5)  formed
{
	const parsed = {
		reactants: [
			{
				smiles: '[C:1]=[C:2][C:3]=[C:4]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0 },
					{ idx: 3, mapNum: 4, atomicNum: 6, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
					{ beginIdx: 2, endIdx: 3, order: 2, isAromatic: false },
				],
			},
			{
				smiles: '[C:5]=[C:6]',
				atoms: [
					{ idx: 0, mapNum: 5, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 6, atomicNum: 6, charge: 0 },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false }],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[C:1]1[C:2]=[C:3][C:4][C:6][C:5]1',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0 },
					{ idx: 3, mapNum: 4, atomicNum: 6, charge: 0 },
					{ idx: 4, mapNum: 6, atomicNum: 6, charge: 0 },
					{ idx: 5, mapNum: 5, atomicNum: 6, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }, // 1-2 changed
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false }, // 2-3 changed
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false }, // 3-4 changed
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false }, // 4-6 formed
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: false }, // 6-5 changed
					{ beginIdx: 5, endIdx: 0, order: 1, isAromatic: false }, // 5-1 formed (ring closure)
				],
			},
		],
	};

	const rc = computeReactionCenter(parsed);
	const kinds = rc.bondChanges.map(bc => bc.kind).sort();
	eq(kinds, ['changed', 'changed', 'changed', 'changed', 'formed', 'formed'],
		'4 changed + 2 formed');

	// Reacting atom maps should be all 6.
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6],
		'all 6 atoms in reaction center');

	// Reactant component 0 (butadiene): all 3 bonds are CHANGED.
	const rBut = rc.reactantHighlights[0];
	eq(rBut.bondIdxs.sort(), [0, 1, 2], 'butadiene: all 3 bonds highlighted');
	eq(rBut.bondColorMap[0], COLOR_CHANGED, 'butadiene bond 0 CHANGED');
	eq(rBut.bondColorMap[1], COLOR_CHANGED, 'butadiene bond 1 CHANGED');
	eq(rBut.bondColorMap[2], COLOR_CHANGED, 'butadiene bond 2 CHANGED');

	// Reactant component 1 (ethylene): 1 bond, CHANGED.
	const rEth = rc.reactantHighlights[1];
	eq(rEth.bondIdxs, [0], 'ethylene bond 0 highlighted');
	eq(rEth.bondColorMap[0], COLOR_CHANGED, 'ethylene bond CHANGED');

	// Product: 4 CHANGED (indices 0,1,2,4) + 2 FORMED (indices 3,5).
	const pRing = rc.productHighlights[0];
	eq(pRing.bondIdxs.sort((a, b) => a - b), [0, 1, 2, 3, 4, 5],
		'cyclohexene: all 6 ring bonds highlighted');
	eq(pRing.bondColorMap[3], COLOR_FORMED, 'ring bond 3 (4-6) FORMED');
	eq(pRing.bondColorMap[5], COLOR_FORMED, 'ring bond 5 (5-1) FORMED');
	eq(pRing.bondColorMap[0], COLOR_CHANGED, 'ring bond 0 (1-2) CHANGED');
	eq(pRing.bondColorMap[4], COLOR_CHANGED, 'ring bond 4 (6-5) CHANGED');
}

section('computeReactionCenter — unmapped bond ignored');
// Reactant CCO (no maps), Product CC=O (no maps).
// Since no atoms are mapped, no changes should be detected.
{
	const parsed = {
		reactants: [
			{
				smiles: 'CCO',
				atoms: [
					{ idx: 0, mapNum: 0, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 0, atomicNum: 8, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
				],
			},
		],
		agents: [],
		products: [
			{
				smiles: 'CC=O',
				atoms: [
					{ idx: 0, mapNum: 0, atomicNum: 6, charge: 0 },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0 },
					{ idx: 2, mapNum: 0, atomicNum: 8, charge: 0 },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
				],
			},
		],
	};

	const rc = computeReactionCenter(parsed);
	eq(rc.bondChanges.length, 0, 'no bond changes when nothing is mapped');
	eq(rc.reactingAtomMapNums.size, 0, 'no reacting atoms');
}

section('computeReactionCenter — charge change flags reacting atom');
// Reactant [N:1] neutral, Product [N+:1] with a formed bond elsewhere.
{
	const parsed = {
		reactants: [
			{
				smiles: '[N:1]',
				atoms: [{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0 }],
				bonds: [],
			},
			{
				smiles: '[C:2]',
				atoms: [{ idx: 0, mapNum: 2, atomicNum: 6, charge: 0 }],
				bonds: [],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[N+:1][C:2]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 7, charge: 1 },
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
	};

	const rc = computeReactionCenter(parsed);
	// One formed bond (1,2).
	eq(rc.bondChanges.length, 1, 'one formed bond');
	eq(rc.bondChanges[0].kind, 'formed', 'kind = formed');
	// Reacting atom set includes both mapped atoms (via the formed bond) and
	// mapNum 1 also has a charge change (which is already covered).
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [1, 2],
		'both mapped atoms in reaction center');
}

// ─── External-connectivity: Boc-style deprotection ───────────────────────
// The mapped atom (N:1) loses a bond to an unmapped substituent (leaving
// group). Our original algorithm (mapped-mapped bond diff) missed this because
// the leaving atoms aren't tracked. The external-connectivity check flags it.
section('computeReactionCenter — external change: protecting-group removal');
{
	// Simplified proxy for Boc deprotection: reactant N:1 has 2 bonds — one to
	// C:2 (mapped, retained) and one to an unmapped C (the Boc group). Product
	// N:1 has only the bond to C:2, plus a new bond to an unmapped H.
	const parsed = {
		reactants: [{
			smiles: '[NH:1]([C:2])C',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0 }, // unmapped Boc carbon
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }, // N:1–C:2
				{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false }, // N:1–C_unmapped
			],
		}],
		agents: [],
		products: [{
			smiles: '[NH2:1][C:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }, // N:1–C:2
			],
		}],
	};

	const rc = computeReactionCenter(parsed);
	// Exactly one external change: N:1 lost 1 bond to unmapped → 'broken' external.
	eq(rc.bondChanges.length, 1, 'one external change detected');
	const bc = rc.bondChanges[0];
	eq(bc.external, true, 'change is external');
	eq(bc.kind, 'broken', 'kind = broken (bond lost on reactant side)');
	eq(bc.mapA, 1, 'mapA = 1 (N)');
	eq(bc.mapB, 0, 'mapB = 0 (unmapped counterpart)');
	eq(bc.beforeOrder, 1, 'beforeOrder = 1');
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [1],
		'N:1 flagged as reacting');

	// Reactant highlight: the N:1–unmapped-C bond (bondIdx 1) should be red.
	const rH = rc.reactantHighlights[0];
	eq(rH.bondIdxs.sort(), [1], 'reactant bond 1 (to Boc carbon) highlighted');
	eq(rH.bondColorMap[1], COLOR_BROKEN, 'reactant external bond = BROKEN color');
	eq(rH.atomIdxs, [0], 'reactant N atom highlighted');

	// Product side: no external formed bonds → no bond highlights, just the atom.
	const pH = rc.productHighlights[0];
	eq(pH.bondIdxs, [], 'product side: no external bond changes');
	eq(pH.atomIdxs, [0], 'product N atom highlighted');
}

// ─── External-connectivity: nucleophile addition (gain a bond) ───────────
section('computeReactionCenter — external change: substituent gained');
{
	// Mirror of the Boc test: N:1 in reactant has only bond to C:2. In product
	// it also has a new bond to an unmapped substituent → 'formed' external.
	const parsed = {
		reactants: [{
			smiles: '[NH2:1][C:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
		agents: [],
		products: [{
			smiles: '[NH:1]([C:2])C',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
			],
		}],
	};

	const rc = computeReactionCenter(parsed);
	eq(rc.bondChanges.length, 1, 'one external formed change');
	const bc = rc.bondChanges[0];
	eq(bc.external, true, 'external flag set');
	eq(bc.kind, 'formed', 'kind = formed');
	eq(bc.mapA, 1, 'mapA = 1');
	eq(bc.mapB, 0, 'mapB = 0');
	eq(bc.afterOrder, 1, 'afterOrder = 1');

	// Product side gets the green highlight on the new bond.
	const pH = rc.productHighlights[0];
	eq(pH.bondIdxs.sort(), [1], 'product bond 1 (new substituent) highlighted');
	eq(pH.bondColorMap[1], COLOR_FORMED, 'product external bond = FORMED color');
}

// ─── computeReactionCenter — leaving-group internal bond noise ─────────
// The analyzer's per-bond diff can over-count "broken" bonds when an
// entire multi-atom leaving group departs: every bond *within* the
// leaving group is technically absent from the product side, so a naive
// counter reports N bonds broken when chemically only ONE bond was
// broken (the anchor that connected the leaving group to the rest).
//
// Under the split classification:
//   - `reactingAtomMapNums`: only atoms common to both sides
//   - `leavingGroupMapNums`: atoms in the leaving/arriving fragment
//   - `bondChanges[i].internal === true`: the bond is entirely inside
//     the leaving group (bookkeeping noise, not chemically real)
//
// Test fixture: Boc-like removal. `[N:1]-C(=O)-O-C(C)(C)C` in reactant,
// just `[NH:1]` in product. 7 mapped bonds disappear:
//   1. N:1 — C:2       ← ANCHOR (real chemistry: 1 broken bond)
//   2. C:2 = O:3       ← internal
//   3. C:2 — O:4       ← internal
//   4. O:4 — C:5       ← internal
//   5. C:5 — C:6       ← internal
//   6. C:5 — C:7       ← internal
//   7. C:5 — C:8       ← internal
section('computeReactionCenter — Boc-style leaving group ≠ 7 broken bonds');
{
	const parsed = {
		reactants: [
			{
				smiles: '[N:1]([H])([C:2](=[O:3])[O:4][C:5]([CH3:6])([CH3:7])[CH3:8])',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0, numHs: 0, aromatic: false }, // N:1
					{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0, numHs: 0, aromatic: false }, // C:2
					{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0, numHs: 0, aromatic: false }, // O:3
					{ idx: 3, mapNum: 4, atomicNum: 8, charge: 0, numHs: 0, aromatic: false }, // O:4
					{ idx: 4, mapNum: 5, atomicNum: 6, charge: 0, numHs: 0, aromatic: false }, // C:5
					{ idx: 5, mapNum: 6, atomicNum: 6, charge: 0, numHs: 3, aromatic: false }, // C:6
					{ idx: 6, mapNum: 7, atomicNum: 6, charge: 0, numHs: 3, aromatic: false }, // C:7
					{ idx: 7, mapNum: 8, atomicNum: 6, charge: 0, numHs: 3, aromatic: false }, // C:8
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }, // N:1 — C:2  (anchor)
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false }, // C:2 = O:3  (internal)
					{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false }, // C:2 — O:4  (internal)
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false }, // O:4 — C:5  (internal)
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: false }, // C:5 — C:6  (internal)
					{ beginIdx: 4, endIdx: 6, order: 1, isAromatic: false }, // C:5 — C:7  (internal)
					{ beginIdx: 4, endIdx: 7, order: 1, isAromatic: false }, // C:5 — C:8  (internal)
				],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[NH:1]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
				],
				bonds: [],
			},
		],
	};

	const rc = computeReactionCenter(parsed);

	// (1) Total bond-change records (including internal ones) is still 7.
	eq(rc.bondChanges.length, 7, 'raw bondChanges.length = 7 (all mapped-mapped diffs)');

	// (2) But only 1 is chemically meaningful (not internal).
	const chemBonds = rc.bondChanges.filter(bc => !bc.internal);
	eq(chemBonds.length, 1, 'chemically meaningful count = 1 (only the N—C anchor)');
	eq(chemBonds[0].mapA, 1, 'anchor bond involves N:1');
	eq(chemBonds[0].mapB, 2, 'anchor bond involves C:2');
	eq(chemBonds[0].kind, 'broken', 'anchor bond is broken');

	// (3) The other 6 are marked internal.
	const internalBonds = rc.bondChanges.filter(bc => bc.internal);
	eq(internalBonds.length, 6, 'internal bond count = 6');
	eq(
		internalBonds.every(bc => bc.kind === 'broken'),
		true,
		'all internal bonds are broken (leaving-group departure)'
	);

	// (4) Split classification of atoms.
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [1],
		'reactingAtomMapNums = {N:1} — only the atom common to both sides');
	eq([...rc.leavingGroupMapNums].sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8],
		'leavingGroupMapNums = {C:2, O:3, O:4, C:5, C:6, C:7, C:8} — the whole Boc');

	// (5) Highlighting still colors ALL leaving-group atoms — chemists want
	// to see the whole departing fragment, not just the anchor.
	const rH = rc.reactantHighlights[0];
	eq(
		rH.atomIdxs.slice().sort((a, b) => a - b),
		[0, 1, 2, 3, 4, 5, 6, 7],
		'reactant highlights color all 8 atoms (N + Boc)'
	);
}


// From a real user-reported reaction: [I:1]…>>…[Br:1]…
// This is chemically impossible — atom-map numbers must map same-element atoms.
section('validateMapping — same map number, different element');
{
	const parsed = {
		reactants: [{
			smiles: '[I:1][CH3:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 53, charge: 0 }, // Iodine!
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
		agents: [],
		products: [{
			smiles: '[Br:1][CH3:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 35, charge: 0 }, // Bromine, different element!
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
	};

	const issues = validateMapping(parsed);
	eq(issues.length, 1, 'one mapping issue detected');
	eq(issues[0].mapNum, 1, 'issue on map number 1');
	eq(issues[0].reactantSymbol, 'I', 'reactant element = I');
	eq(issues[0].productSymbol, 'Br', 'product element = Br');
	eq(issues[0].reactantAtomicNum, 53, 'reactant Z = 53');
	eq(issues[0].productAtomicNum, 35, 'product Z = 35');

	// computeReactionCenter should expose the same via mappingIssues.
	const rc = computeReactionCenter(parsed);
	eq(rc.mappingIssues.length, 1, 'reactionCenter.mappingIssues length = 1');
	eq(rc.mappingIssues[0].mapNum, 1, 'reactionCenter.mappingIssues[0].mapNum = 1');
}

// ─── validateMapping: well-formed mapping produces no issues ─────────────
section('validateMapping — consistent mapping is clean');
{
	const parsed = {
		reactants: [{
			smiles: '[CH3:1][C:2](=[O:3])[OH:4]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0 },
				{ idx: 3, mapNum: 4, atomicNum: 8, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
				{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
			],
		}],
		agents: [],
		products: [{
			smiles: '[CH3:1][C:2](=[O:3])[OH:4]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0 },
				{ idx: 3, mapNum: 4, atomicNum: 8, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
				{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
			],
		}],
	};
	eq(validateMapping(parsed), [], 'no issues on well-formed mapping');
}

// ─── computeReactionCenter — symmetric ring-atom swap is masked ─────────
// Two equivalent aromatic CH atoms (c1, c2) swap their bonding to two
// equivalent aromatic N atoms (n3, n4) across the arrow. This mimics the
// pyrazole-N-alkylation mismap where the analyzer used to flag all four
// ring atoms as reacting; the swap detector should mask those artifacts
// and record a `symmetricSwap` mapping issue instead.
section('computeReactionCenter — symmetric ring swap masked');
{
	const arH = (idx, mapNum, atomicNum) => ({
		idx, mapNum, atomicNum, charge: 0, numHs: atomicNum === 6 ? 1 : 0, aromatic: true,
	});
	const parsed = {
		reactants: [{
			smiles: 'r',
			atoms: [arH(0, 1, 6), arH(1, 2, 6), arH(2, 3, 7), arH(3, 4, 7)],
			bonds: [
				{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: true }, // c1-n3
				{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: true }, // c2-n4
			],
		}],
		agents: [],
		products: [{
			smiles: 'p',
			atoms: [arH(0, 1, 6), arH(1, 2, 6), arH(2, 3, 7), arH(3, 4, 7)],
			bonds: [
				{ beginIdx: 0, endIdx: 3, order: 1, isAromatic: true }, // c1-n4
				{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: true }, // c2-n3
			],
		}],
	};
	const rc = computeReactionCenter(parsed);
	const meaningful = rc.bondChanges.filter(bc => !bc.internal && !bc.masked);
	eq(meaningful.length, 0, 'no chemically meaningful bond changes after swap masking');
	eq([...rc.reactingAtomMapNums].sort((a, b) => a - b), [], 'reactingAtomMapNums empty');
	eq([...rc.leavingGroupMapNums].sort((a, b) => a - b), [], 'leavingGroupMapNums empty');
	assert(rc.mappingIssues.length === 1, 'exactly one mapping issue');
	assert(rc.mappingIssues[0].kind === 'symmetricSwap', 'issue kind = symmetricSwap');
	eq(rc.mappingIssues[0].mapNums.sort((a, b) => a - b), [1, 2, 3, 4],
		'all four ring atoms flagged in swap');
}

// ─── computeReactionCenter — cross-fragment swap is NOT masked ──────────
// Two look-alike aromatic carbons on *different* reactant molecules get
// their bonds to a shared pivot swapped — the Suzuki-coupling mismap where
// Indigo confuses two equivalent phenyl rings. Unlike an intra-ring
// symmetry ambiguity, this is a genuine (wrong) mapping and must NOT be
// silently masked: the same-component guard keeps both bond changes real
// so best-of-N scoring can reject the bad mapping.
section('computeReactionCenter — cross-fragment swap not masked');
{
	const ar = (idx, mapNum, numHs) => ({
		idx, mapNum, atomicNum: 6, charge: 0, numHs, aromatic: true,
	});
	const parsed = {
		// Component A holds pivot c1 and c2; component B holds the look-alike
		// c3 on a separate molecule. Product rewires c1: loses c2, gains c3.
		reactants: [
			{
				smiles: 'A',
				atoms: [ar(0, 1, 0), ar(1, 2, 1)],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: true }], // c1-c2
			},
			{
				smiles: 'B',
				atoms: [ar(0, 3, 1)],
				bonds: [],
			},
		],
		agents: [],
		products: [{
			smiles: 'p',
			atoms: [ar(0, 1, 0), ar(1, 2, 1), ar(2, 3, 1)],
			bonds: [{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: true }], // c1-c3
		}],
	};
	const rc = computeReactionCenter(parsed);
	const masked = rc.bondChanges.filter(bc => bc.masked);
	eq(masked.length, 0, 'no bonds masked across fragments');
	eq(rc.mappingIssues.length, 0, 'no symmetricSwap issue reported');
	const meaningful = rc.bondChanges.filter(bc => !bc.internal && !bc.masked);
	eq(meaningful.length, 2, 'both broken + formed bonds remain meaningful');
}

// ─── computeReactionCenter — external substitution: same order, new element ─
// SN2-style displacement (e.g. C–OTs → C–N): the reacting carbon keeps one
// external single bond on both sides, but the neighbor's *element* changes
// from O to N. Comparing only bond orders would miss this; the element-aware
// diff must report a broken (to O) + formed (to N) pair.
section('computeReactionCenter — external substitution flips neighbor element');
{
	const parsed = {
		reactants: [{
			smiles: '[C:1]O',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
				{ idx: 1, mapNum: 0, atomicNum: 8, charge: 0 },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
		agents: [],
		products: [{
			smiles: '[C:1]N',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0 },
				{ idx: 1, mapNum: 0, atomicNum: 7, charge: 0 },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
	};

	const rc = computeReactionCenter(parsed);
	assert(rc.reactingAtomMapNums.has(1), 'carbon 1 flagged as reacting');
	const broken = rc.bondChanges.filter(bc => bc.external && bc.kind === 'broken');
	const formed = rc.bondChanges.filter(bc => bc.external && bc.kind === 'formed');
	eq(broken.length, 1, 'one external broken bond (C–O lost)');
	eq(formed.length, 1, 'one external formed bond (C–N gained)');
}

// ─── validateMapping — duplicate map number on one side is a hard issue ─
// A degenerate automap that assigns the same map number to two atoms on the
// same side breaks the bijection. Detect it and treat it as hard so template
// extraction is skipped and the user is warned.
section('validateMapping — duplicate map number flagged as hard');
{
	const parsed = {
		reactants: [{
			smiles: '[O:1]=[C:2][C:3]=O',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0 },
				{ idx: 3, mapNum: 0, atomicNum: 8, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
				{ beginIdx: 2, endIdx: 3, order: 2, isAromatic: false },
			],
		}],
		agents: [],
		// Product reuses map number 1 for two different oxygens (degenerate).
		products: [{
			smiles: '[O:1][C:2][C:3]=[O:1]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0 },
				{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0 },
				{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0 },
				{ idx: 3, mapNum: 1, atomicNum: 8, charge: 0 },
			],
			bonds: [
				{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
				{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
				{ beginIdx: 2, endIdx: 3, order: 2, isAromatic: false },
			],
		}],
	};

	const issues = validateMapping(parsed);
	const dup = issues.filter(i => i.kind === 'duplicateMapNum');
	eq(dup.length, 1, 'one duplicateMapNum issue');
	eq(dup[0].mapNum, 1, 'duplicate is map number 1');
	eq(dup[0].side, 'product', 'duplicate is on product side');
	assert(hasHardMappingIssues(issues), 'duplicate map number is a hard issue');
}

// ─── Summary ─────────────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.log('\nFailures:');
	for (const f of failures) {
		console.log(`  - ${f.name}: ${f.detail}`);
	}
	process.exit(1);
}
