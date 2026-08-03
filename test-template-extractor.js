// Pure-logic tests for src/templateExtractor.ts.
// Run: `npm run compile && node test-template-extractor.js`

const {
	extractRetroTemplate,
	emitSubgraphSmarts,
	canonicalizeMapNums,
} = require('./out/templateExtractor.js');

let passed = 0;
let failed = 0;
const failures = [];

function section(name) {
	console.log(`\n── ${name} ──`);
}

function eq(actual, expected, msg) {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	if (a === e) {
		console.log(`  ✓ ${msg}`);
		passed++;
	} else {
		console.log(`  ✗ ${msg}: expected ${e}, got ${a}`);
		failed++;
		failures.push(`${msg}: expected ${e}, got ${a}`);
	}
}

function match(str, re, msg) {
	if (re.test(str)) {
		console.log(`  ✓ ${msg}`);
		passed++;
	} else {
		console.log(`  ✗ ${msg}: /${re.source}/ did not match ${JSON.stringify(str)}`);
		failed++;
		failures.push(`${msg}: /${re.source}/ did not match ${str}`);
	}
}

// ─── emitSubgraphSmarts: single atom ─────────────────────────────────────
section('emitSubgraphSmarts — single mapped atom');
{
	const comp = {
		smiles: '[CH4:1]',
		atoms: [{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false }],
		bonds: [],
	};
	const s = emitSubgraphSmarts(comp, new Set([0]));
	eq(s, '[C:1]', 'single mapped carbon → [C:1]');
}

// ─── emitSubgraphSmarts: two-atom bond ───────────────────────────────────
section('emitSubgraphSmarts — mapped C-N single bond');
{
	const comp = {
		smiles: '[CH3:1][NH2:2]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 7, charge: 0, aromatic: false },
		],
		bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1]));
	eq(s, '[C:1][N:2]', 'C-N single bond → [C:1][N:2]');
}

// ─── emitSubgraphSmarts: double bond ─────────────────────────────────────
section('emitSubgraphSmarts — C=O double bond');
{
	const comp = {
		smiles: '[C:1]=[O:2]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
		],
		bonds: [{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false }],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1]));
	eq(s, '[C:1]=[O:2]', 'C=O double bond → [C:1]=[O:2]');
}

// ─── emitSubgraphSmarts: branch ──────────────────────────────────────────
section('emitSubgraphSmarts — carbonyl with branch');
{
	// Layout: C:1 attached to O:2 (=O) and C:3 (single). Emit from root 0.
	// DFS should emit C:1 first, then the branch (=O:2), then the trunk to C:3.
	const comp = {
		smiles: '[C:1](=[O:2])[C:3]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
			{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0, aromatic: false },
		],
		bonds: [
			{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
			{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
		],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1, 2]));
	eq(s, '[C:1](=[O:2])[C:3]', 'carbonyl with C branch');
}

// ─── emitSubgraphSmarts: aromatic ring (benzene) ─────────────────────────
section('emitSubgraphSmarts — benzene (aromatic ring closure)');
{
	// 6-membered aromatic ring, all atoms aromatic, all bonds aromatic.
	const atoms = [];
	for (let i = 0; i < 6; i++) {
		atoms.push({ idx: i, mapNum: i + 1, atomicNum: 6, charge: 0, aromatic: true });
	}
	const bonds = [];
	for (let i = 0; i < 6; i++) {
		bonds.push({ beginIdx: i, endIdx: (i + 1) % 6, order: 1, isAromatic: true });
	}
	const comp = { smiles: '[c:1]1[c:2][c:3][c:4][c:5][c:6]1', atoms, bonds };
	const s = emitSubgraphSmarts(comp, new Set([0, 1, 2, 3, 4, 5]));
	// Expect one ring closure digit `1` on the two atoms that close the ring
	// (the root 0 and the last visited on the way back, atom 5).
	match(s, /^\[c:1\]1\[c:2\]\[c:3\]\[c:4\]\[c:5\]\[c:6\]1$/,
		'benzene → 6 aromatic atoms with matching ring closure digit');
}

// ─── emitSubgraphSmarts: subgraph (drop non-selected atoms) ─────────────
section('emitSubgraphSmarts — subgraph excludes unselected neighbors');
{
	// Full: C:1 - C:2 - C:3, but we only select {1, 2}.
	// Expected: [C:1][C:2] (the bond to atom 2 is dropped because it isn't selected).
	const comp = {
		smiles: '[C:1][C:2][C:3]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0, aromatic: false },
		],
		bonds: [
			{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
			{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },
		],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1]));
	eq(s, '[C:1][C:2]', 'subgraph drops atom 2 → [C:1][C:2]');
}

// ─── emitSubgraphSmarts: disconnected fragments ─────────────────────────
section('emitSubgraphSmarts — disconnected fragments joined by dot');
{
	// C:1 - C:2   .   C:3 (two disconnected pieces)
	const comp = {
		smiles: '[C:1][C:2].[C:3]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0, aromatic: false },
			{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0, aromatic: false },
		],
		bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1, 2]));
	eq(s, '[C:1][C:2].[C:3]', 'two components → joined by `.`');
}

// ─── emitSubgraphSmarts: charge preservation ─────────────────────────────
section('emitSubgraphSmarts — formal charge tokens');
{
	const comp = {
		smiles: '[NH3+:1].[Cl-:2]',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 7, charge: 1, aromatic: false },
			{ idx: 1, mapNum: 2, atomicNum: 17, charge: -1, aromatic: false },
		],
		bonds: [],
	};
	const s = emitSubgraphSmarts(comp, new Set([0, 1]));
	eq(s, '[N+:1].[Cl-:2]', 'charges preserved on both atoms');
}

// ─── extractRetroTemplate: amide coupling at radius 0 ────────────────────
section('extractRetroTemplate — amide coupling, radius 0');
{
	// Simplified amide coupling. Only the reacting atoms; no environment.
	// Reactant 1: [C:1](=[O:2])[OH:3]  (carboxylic acid)
	// Reactant 2: [NH2:4]C              (amine, C:5 unmapped in this synthetic case)
	// Product:    [C:1](=[O:2])[NH:4]C
	// Reaction center detected by the analyzer: C:1 gains N:4, loses O:3 → seeds {1, 3, 4}.
	const parsed = {
		reactants: [
			{
				smiles: '[C:1](=[O:2])[OH:3]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
					{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
				],
			},
			{
				smiles: '[NH2:4]C',
				atoms: [
					{ idx: 0, mapNum: 4, atomicNum: 7, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0, aromatic: false },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[C:1](=[O:2])[NH:4]C',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
					{ idx: 2, mapNum: 4, atomicNum: 7, charge: 0, aromatic: false },
					{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },
				],
			},
		],
	};

	const analysis = {
		reactingAtomMapNums: new Set([1, 3, 4]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};

	const tmpl = extractRetroTemplate(parsed, analysis, { radius: 0 });
	if (!tmpl) {
		failed++;
		failures.push('extractRetroTemplate returned null');
		console.log('  ✗ extractRetroTemplate returned null');
	} else {
		// Radius 0 = just the reacting atoms themselves. C:1 has no bonds to
		// other reacting atoms on either side because O:2 (not a seed) sits
		// between them. So we expect isolated fragments.
		//   Reactant 1 seeds: {1, 3} → C:1 and O:3 have a direct bond → [C:1][O]
		//     (O:3 is a leaving group — absent from the product side — so its
		//      map number is stripped, matching RDChiral convention.)
		//   Reactant 2 seeds: {4}    → just [N:4]
		//   Product seeds: {1, 4} in product → C:1 and N:4 directly bonded → [C:1][N:4]
		eq(tmpl.radius, 0, 'radius stored');
		eq(tmpl.reactantSmarts, '[C:1][O].[N:4]', 'reactant SMARTS (radius 0)');
		eq(tmpl.productSmarts, '[C:1][N:4]', 'product SMARTS (radius 0)');
		eq(tmpl.retroSmarts, '[C:1][N:4]>>[C:1][O].[N:4]', 'retro SMARTS = product>>reactant');
		eq(tmpl.forwardSmarts, '[C:1][O].[N:4]>>[C:1][N:4]', 'forward SMARTS = reactant>>product');
	}
}

// ─── extractRetroTemplate: amide coupling at radius 1 ────────────────────
section('extractRetroTemplate — amide coupling, radius 1');
{
	const parsed = {
		reactants: [
			{
				smiles: '[C:1](=[O:2])[OH:3]',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
					{ idx: 2, mapNum: 3, atomicNum: 8, charge: 0, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
				],
			},
			{
				smiles: '[NH2:4]C',
				atoms: [
					{ idx: 0, mapNum: 4, atomicNum: 7, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0, aromatic: false },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[C:1](=[O:2])[NH:4]C',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
					{ idx: 1, mapNum: 2, atomicNum: 8, charge: 0, aromatic: false },
					{ idx: 2, mapNum: 4, atomicNum: 7, charge: 0, aromatic: false },
					{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },
					{ beginIdx: 0, endIdx: 2, order: 1, isAromatic: false },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },
				],
			},
		],
	};
	const analysis = {
		reactingAtomMapNums: new Set([1, 3, 4]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};

	const tmpl = extractRetroTemplate(parsed, analysis, { radius: 1 });
	// Radius 1 pulls in neighbors:
	//   Reactant 1: seeds {C:1, O:3}, +1 hop → also O:2 (from C:1) → 3 atoms
	//     → [C:1](=[O:2])[O]   (O:3 is a leaving group — map stripped)
	//   Reactant 2: seeds {N:4}, +1 hop → also the unmapped C → 2 atoms
	//     → [N:4][C]
	//   Product: seeds {C:1, N:4}, +1 hop → also O:2 and unmapped C → 4 atoms
	//     → [C:1](=[O:2])[N:4][C]
	eq(tmpl.reactantSmarts, '[C:1](=[O:2])[O].[N:4][C]', 'radius-1 reactant SMARTS');
	eq(tmpl.productSmarts, '[C:1](=[O:2])[N:4][C]', 'radius-1 product SMARTS');
	eq(tmpl.reactantAtomCount, 5, 'reactant atom count = 3 + 2');
	eq(tmpl.productAtomCount, 4, 'product atom count = 4');
}

// ─── extractRetroTemplate: radius clamping ───────────────────────────────
section('extractRetroTemplate — radius clamping');
{
	const parsed = {
		reactants: [{
			smiles: '[C:1][N:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
				{ idx: 1, mapNum: 2, atomicNum: 7, charge: 0, aromatic: false },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
		agents: [],
		products: [{
			smiles: '[C:1][N:2]',
			atoms: [
				{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false },
				{ idx: 1, mapNum: 2, atomicNum: 7, charge: 0, aromatic: false },
			],
			bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
		}],
	};
	const analysis = {
		reactingAtomMapNums: new Set([1]),
		bondChanges: [], reactantHighlights: [], productHighlights: [], mappingIssues: [],
	};

	eq(extractRetroTemplate(parsed, analysis, { radius: -5 }).radius, 0, 'negative radius clamped to 0');
	eq(extractRetroTemplate(parsed, analysis, { radius: 99 }).radius, 3, 'huge radius clamped to 3');
	eq(extractRetroTemplate(parsed, analysis, { radius: 2.7 }).radius, 2, 'fractional radius floored');
	eq(extractRetroTemplate(parsed, analysis).radius, 1, 'default radius = 1');
}

// ─── extractRetroTemplate: empty reacting set returns null ───────────────
section('extractRetroTemplate — no reacting atoms returns null');
{
	const parsed = {
		reactants: [{
			smiles: '[C:1]',
			atoms: [{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false }],
			bonds: [],
		}],
		agents: [],
		products: [{
			smiles: '[C:1]',
			atoms: [{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, aromatic: false }],
			bonds: [],
		}],
	};
	const analysis = {
		reactingAtomMapNums: new Set(),
		bondChanges: [], reactantHighlights: [], productHighlights: [], mappingIssues: [],
	};
	eq(extractRetroTemplate(parsed, analysis), null, 'no seeds → template = null');
}

// ─── canonicalizeMapNums ─────────────────────────────────────────────────
section('canonicalizeMapNums');
{
	const input = '[O:3]=[C:2]([N:11][c:12])[C:4]>>[O][C:2]([C:4])=[O:3].[N:11][c:12]';
	const expected = '[O:1]=[C:2]([N:3][c:4])[C:5]>>[O][C:2]([C:5])=[O:1].[N:3][c:4]';
	eq(canonicalizeMapNums(input), expected, 'renumbers left-to-right, preserves references');

	// Same reaction with different source numbering canonicalizes to the same string.
	const input2 = '[O:99]=[C:5]([N:8][c:14])[C:22]>>[O][C:5]([C:22])=[O:99].[N:8][c:14]';
	eq(canonicalizeMapNums(input2), expected, 'equivalent templates hash identically');

	// No map numbers → unchanged.
	eq(canonicalizeMapNums('CCO>>CC=O'), 'CCO>>CC=O', 'no map numbers = no-op');

	// Wildcard atoms without maps mixed with mapped atoms.
	eq(
		canonicalizeMapNums('[*][C:7][C:9][*]'),
		'[*][C:1][C:2][*]',
		'wildcards without maps stay put'
	);

	// Idempotent: canonicalizing an already-canonical string is a no-op.
	const canon = canonicalizeMapNums(input);
	eq(canonicalizeMapNums(canon), canon, 'idempotent');
}

// ─── extractRetroTemplate: RDChiral style ─────────────────────────────────
section('extractRetroTemplate — RDChiral style, amide coupling');
{
	// Same shape as the earlier amide-coupling fixture but with `numHs` and
	// enough environment for a chemistry-realistic template. We use radius 0
	// so the assertions can lock in the exact atom-token format.
	//   Reactant 1: CC(=O)O with maps → [CH3:5][C:1](=[O:2])[OH:3]
	//   Reactant 2: CN with map      → [NH2:4][CH3:6]
	//   Product:    CC(=O)NC          → [CH3:5][C:1](=[O:2])[NH:4][CH3:6]
	// Reaction center: C:1 gains N:4 and loses O:3 → seeds {1, 3, 4}.
	const parsed = {
		reactants: [
			{
				smiles: '[CH3:5][C:1](=[O:2])[OH:3]',
				atoms: [
					{ idx: 0, mapNum: 5, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
					{ idx: 1, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
					{ idx: 2, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
					{ idx: 3, mapNum: 3, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
				],
			},
			{
				smiles: '[NH2:4][CH3:6]',
				atoms: [
					{ idx: 0, mapNum: 4, atomicNum: 7, charge: 0, numHs: 2, aromatic: false },
					{ idx: 1, mapNum: 6, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
				],
				bonds: [{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false }],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[CH3:5][C:1](=[O:2])[NH:4][CH3:6]',
				atoms: [
					{ idx: 0, mapNum: 5, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
					{ idx: 1, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
					{ idx: 2, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
					{ idx: 3, mapNum: 4, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
					{ idx: 4, mapNum: 6, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },
				],
			},
		],
	};
	const analysis = {
		reactingAtomMapNums: new Set([1, 3, 4]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};

	// Simple style unchanged.
	const simple = extractRetroTemplate(parsed, analysis, { radius: 0 });
	eq(simple.productSmarts, '[C:1][N:4]', 'simple product SMARTS (baseline)');

	// RDChiral style: element (with fused H when H≥1) ; D<deg> ; +<chg> : mapNum.
	// Degrees are heavy-atom degrees in the full component:
	//   Reactant C:1 has 3 heavy neighbors (Me, =O, OH) → D3.
	//   Reactant O:3 has 1 heavy neighbor (C:1)         → D1, H1 (OH → fused).
	//   Reactant N:4 has 1 heavy neighbor (Me)          → D1, H2 (NH2 → fused).
	//   Product  C:1 has 3 heavy neighbors (Me, =O, N)  → D3.
	//   Product  N:4 has 2 heavy neighbors (C:1, Me)    → D2, H1 (NH → fused).
	const rd = extractRetroTemplate(parsed, analysis, { radius: 0, style: 'rdchiral' });
	if (!rd) {
		failures.push('rdchiral extraction returned null');
		failed++;
	} else {
		eq(
			rd.reactantSmarts,
			'[C;H0;D3;+0:1]O.[NH2;D1;+0:4]',
			'rdchiral reactant SMARTS'
		);
		eq(
			rd.productSmarts,
			'[C;H0;D3;+0:1][NH;D2;+0:4]',
			'rdchiral product SMARTS'
		);
		eq(
			rd.retroSmarts,
			'[C;H0;D3;+0:1][NH;D2;+0:4]>>[C;H0;D3;+0:1]O.[NH2;D1;+0:4]',
			'rdchiral retro SMARTS = product>>reactant'
		);
	}

	// Default style should be 'simple'.
	const dflt = extractRetroTemplate(parsed, analysis, { radius: 0 });
	eq(dflt.retroSmarts, simple.retroSmarts, 'default style = simple');

	// Aromatic atoms retain lowercase symbol in rdchiral mode.
	const aromatic = {
		reactants: [
			{
				smiles: '[c:1]1ccccc1',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 4, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 5, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: true },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: true },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: true },
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: true },
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },
					{ beginIdx: 0, endIdx: 5, order: 1, isAromatic: true },
				],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[c:1]1ccccc1',
				atoms: [
					{ idx: 0, mapNum: 1, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 1, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 4, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 5, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: true },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: true },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: true },
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: true },
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },
					{ beginIdx: 0, endIdx: 5, order: 1, isAromatic: true },
				],
			},
		],
	};
	const aromaticAnalysis = {
		reactingAtomMapNums: new Set([1]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};
	const arRd = extractRetroTemplate(aromatic, aromaticAnalysis, { radius: 0, style: 'rdchiral' });
	eq(arRd.productSmarts, '[cH;D2;+0:1]', 'aromatic C retains lowercase in rdchiral');
}

// ─── extractRetroTemplate: RDChiral environment + leaving-group rules ────
section('extractRetroTemplate — RDChiral environment + leaving-group tokens');
{
	// Amide coupling with an unmapped methyl on the acid side (leaving group
	// atom that never gets mapped) and a mapped-but-non-reacting alpha C
	// (environment atom pulled in by radius). Verifies:
	//   - reacting-center atoms (mapNum ∈ seeds)   → full [X;H;D;+q:map]
	//   - environment atoms (mapNum ∉ seeds)      → simple [X:map]
	//   - unmapped atoms                          → bare [X]
	//
	// Reactant 1 (acid): [CH3][C:1](=[O:2])[O:3]  — CH3 (unmapped), C:1 rxn, O:2 env, O:3 rxn
	//   Note: for the test we set the alpha-CH3 unmapped (mapNum=0) so it acts as a leaving-position atom.
	// Reactant 2 (amine): [NH2:4][c:5]1ccccc1     — N:4 rxn, aryl-C:5 env
	// Product: [CH3][C:1](=[O:2])[NH:4][c:5]1ccccc1
	// Reacting seeds (analyzer): C:1 forms N:4, breaks O:3 → {1, 3, 4}.
	//   O:2 and c:5 remain in the template as environment atoms at radius 1.
	const parsed = {
		reactants: [
			{
				smiles: '[CH3][C:1](=[O:2])[O:3]',
				atoms: [
					{ idx: 0, mapNum: 0, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
					{ idx: 1, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
					{ idx: 2, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
					{ idx: 3, mapNum: 3, atomicNum: 8, charge: 0, numHs: 1, aromatic: false },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
				],
			},
			{
				smiles: '[NH2:4][c:5]1ccccc1',
				atoms: [
					{ idx: 0, mapNum: 4, atomicNum: 7, charge: 0, numHs: 2, aromatic: false },
					{ idx: 1, mapNum: 5, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },
					{ idx: 2, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 3, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 4, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 5, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 6, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: true },
					{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: true },
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: true },
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },
					{ beginIdx: 5, endIdx: 6, order: 1, isAromatic: true },
					{ beginIdx: 1, endIdx: 6, order: 1, isAromatic: true },
				],
			},
		],
		agents: [],
		products: [
			{
				smiles: '[CH3][C:1](=[O:2])[NH:4][c:5]1ccccc1',
				atoms: [
					{ idx: 0, mapNum: 0, atomicNum: 6, charge: 0, numHs: 3, aromatic: false },
					{ idx: 1, mapNum: 1, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },
					{ idx: 2, mapNum: 2, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },
					{ idx: 3, mapNum: 4, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },
					{ idx: 4, mapNum: 5, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },
					{ idx: 5, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 6, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 7, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 8, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
					{ idx: 9, mapNum: 0, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },
				],
				bonds: [
					{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },
					{ beginIdx: 1, endIdx: 2, order: 2, isAromatic: false },
					{ beginIdx: 1, endIdx: 3, order: 1, isAromatic: false },
					{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },
					{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },
					{ beginIdx: 5, endIdx: 6, order: 1, isAromatic: true },
					{ beginIdx: 6, endIdx: 7, order: 1, isAromatic: true },
					{ beginIdx: 7, endIdx: 8, order: 1, isAromatic: true },
					{ beginIdx: 8, endIdx: 9, order: 1, isAromatic: true },
					{ beginIdx: 4, endIdx: 9, order: 1, isAromatic: true },
				],
			},
		],
	};
	const analysis = {
		reactingAtomMapNums: new Set([1, 3, 4]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};

	// Radius 1 pulls in one shell of neighbors around each seed. On the
	// reactant side that grabs: unmapped CH3 (bonded to C:1), O:2 (bonded to
	// C:1), c:5 (bonded to N:4). On the product side: same shape plus the
	// new N:4-c:5 bond.
	const rd = extractRetroTemplate(parsed, analysis, { radius: 1, style: 'rdchiral' });
	if (!rd) {
		failures.push('rdchiral env test: extraction returned null');
		failed++;
	} else {
		// Reactant side — expect:
		//   bare [C] for the unmapped Me, full constraints on C:1,O:3, simple
		//   [O:2] for the environment carbonyl O, then a separate fragment
		//   for the amine: full [N:4], simple [c:5].
		eq(
			rd.reactantSmarts,
			'C[C;H0;D3;+0:1](=[O:2])O.[NH2;D1;+0:4][c:5]',
			'reactant: bare C for unmapped, bare O for leaving group, [O:2] for env, full for rxn atoms'
		);
		// Product side — same rules; c:5 is env, N:4 is rxn, C:1 is rxn.
		eq(
			rd.productSmarts,
			'C[C;H0;D3;+0:1](=[O:2])[NH;D2;+0:4][c:5]',
			'product: bare C leaving group, [O:2]/[c:5] env, full for rxn atoms'
		);
	}

	// Same reaction in `simple` mode is unaffected by the new logic — every
	// mapped atom gets `[elem:mapNum]`, every unmapped atom gets `[elem]`.
	const sm = extractRetroTemplate(parsed, analysis, { radius: 1, style: 'simple' });
	eq(
		sm.reactantSmarts,
		'[C][C:1](=[O:2])[O].[N:4][c:5]',
		'simple mode: leaving-group O:3 still strips its map (bracketed unmapped [O])'
	);
}

// ─── extractRetroTemplate: SN2 imide + amine (real reaction) ─────────────
section('extractRetroTemplate — SN2: bromo-succinimide + indoline (real rxn)');
{
	// Real reaction that motivated the RDChiral parity work:
	//   [O:1]=[C:2]1[CH2:3][CH2:4][CH:5]([Br:19])[C:16](=[O:17])[NH:18]1  (bromo-glutarimide)
	// + [NH:6]1[CH2:7][CH2:8][c:9]2[cH:10][c:11]([Br:12])[cH:13][cH:14][c:15]21  (bromo-indoline)
	// → [O:1]=[C:2]1[CH2:3][CH2:4][CH:5]([N:6]2[CH2:7][CH2:8][c:9]3[cH:10]
	//     [c:11]([Br:12])[cH:13][cH:14][c:15]32)[C:16](=[O:17])[NH:18]1
	//
	// Reacting atoms (analyzer): C:5, N:6, Br:19 — C:5 loses Br:19, gains N:6.
	// Special-group promotion (imide `C(=O)N` on the succinimide, touches C:5)
	// locks {16, 17, 18} into the reactant seeds.
	//
	// This test proves three RDChiral invariants at once:
	//   (a) The leaving group Br:19 (only on reactant side) renders bare `Br`
	//       with no map number and no [X;H;D;+q] constraints.
	//   (b) The promoted imide spectators (C:16, O:17, N:18) render as
	//       simple `[elem:map]` — they're structurally in the template but
	//       are NOT reaction centers, so no full constraints.
	//   (c) The actual reacting atom C:5 renders with full `[CH;D3;+0:5]`
	//       constraints (rdchiral style).

	// Reactant 1: bromo-glutarimide. Atoms 0..8 mapped 1,2,3,4,5,19,16,17,18.
	const r1 = {
		smiles: '[O:1]=[C:2]1[CH2:3][CH2:4][CH:5]([Br:19])[C:16](=[O:17])[NH:18]1',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },  // O:1
			{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },  // C:2
			{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:3
			{ idx: 3, mapNum: 4, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:4
			{ idx: 4, mapNum: 5, atomicNum: 6, charge: 0, numHs: 1, aromatic: false },  // C:5
			{ idx: 5, mapNum: 19, atomicNum: 35, charge: 0, numHs: 0, aromatic: false }, // Br:19
			{ idx: 6, mapNum: 16, atomicNum: 6, charge: 0, numHs: 0, aromatic: false }, // C:16
			{ idx: 7, mapNum: 17, atomicNum: 8, charge: 0, numHs: 0, aromatic: false }, // O:17
			{ idx: 8, mapNum: 18, atomicNum: 7, charge: 0, numHs: 1, aromatic: false }, // N:18
		],
		bonds: [
			{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },  // O:1=C:2
			{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },  // C:2-C:3
			{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },  // C:3-C:4
			{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },  // C:4-C:5
			{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: false },  // C:5-Br:19
			{ beginIdx: 4, endIdx: 6, order: 1, isAromatic: false },  // C:5-C:16
			{ beginIdx: 6, endIdx: 7, order: 2, isAromatic: false },  // C:16=O:17
			{ beginIdx: 6, endIdx: 8, order: 1, isAromatic: false },  // C:16-N:18
			{ beginIdx: 8, endIdx: 1, order: 1, isAromatic: false },  // N:18-C:2 (ring closure)
		],
	};

	// Reactant 2: indoline. Atoms 0..9 mapped 6,7,8,9,10,11,12,13,14,15.
	const r2 = {
		smiles: '[NH:6]1[CH2:7][CH2:8][c:9]2[cH:10][c:11]([Br:12])[cH:13][cH:14][c:15]21',
		atoms: [
			{ idx: 0, mapNum: 6, atomicNum: 7, charge: 0, numHs: 1, aromatic: false },  // N:6
			{ idx: 1, mapNum: 7, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:7
			{ idx: 2, mapNum: 8, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:8
			{ idx: 3, mapNum: 9, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },   // c:9
			{ idx: 4, mapNum: 10, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },  // c:10
			{ idx: 5, mapNum: 11, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },  // c:11
			{ idx: 6, mapNum: 12, atomicNum: 35, charge: 0, numHs: 0, aromatic: false }, // Br:12
			{ idx: 7, mapNum: 13, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },  // c:13
			{ idx: 8, mapNum: 14, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },  // c:14
			{ idx: 9, mapNum: 15, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },  // c:15
		],
		bonds: [
			{ beginIdx: 0, endIdx: 1, order: 1, isAromatic: false },  // N:6-C:7
			{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },  // C:7-C:8
			{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },  // C:8-c:9
			{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: true },   // c:9-c:10
			{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: true },   // c:10-c:11
			{ beginIdx: 5, endIdx: 6, order: 1, isAromatic: false },  // c:11-Br:12
			{ beginIdx: 5, endIdx: 7, order: 1, isAromatic: true },   // c:11-c:13
			{ beginIdx: 7, endIdx: 8, order: 1, isAromatic: true },   // c:13-c:14
			{ beginIdx: 8, endIdx: 9, order: 1, isAromatic: true },   // c:14-c:15
			{ beginIdx: 9, endIdx: 3, order: 1, isAromatic: true },   // c:15-c:9 (ring 2 closure)
			{ beginIdx: 9, endIdx: 0, order: 1, isAromatic: false },  // c:15-N:6 (ring 1 closure)
		],
	};

	// Product: fused SN2 adduct. Same atom set minus Br:19, plus the new
	// C:5-N:6 bond.
	const p = {
		smiles: '[O:1]=[C:2]1[CH2:3][CH2:4][CH:5]([N:6]2[CH2:7][CH2:8][c:9]3[cH:10][c:11]([Br:12])[cH:13][cH:14][c:15]32)[C:16](=[O:17])[NH:18]1',
		atoms: [
			{ idx: 0, mapNum: 1, atomicNum: 8, charge: 0, numHs: 0, aromatic: false },  // O:1
			{ idx: 1, mapNum: 2, atomicNum: 6, charge: 0, numHs: 0, aromatic: false },  // C:2
			{ idx: 2, mapNum: 3, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:3
			{ idx: 3, mapNum: 4, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:4
			{ idx: 4, mapNum: 5, atomicNum: 6, charge: 0, numHs: 1, aromatic: false },  // C:5
			{ idx: 5, mapNum: 6, atomicNum: 7, charge: 0, numHs: 0, aromatic: false },  // N:6 (now tertiary)
			{ idx: 6, mapNum: 7, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:7
			{ idx: 7, mapNum: 8, atomicNum: 6, charge: 0, numHs: 2, aromatic: false },  // C:8
			{ idx: 8, mapNum: 9, atomicNum: 6, charge: 0, numHs: 0, aromatic: true },   // c:9
			{ idx: 9, mapNum: 10, atomicNum: 6, charge: 0, numHs: 1, aromatic: true },  // c:10
			{ idx: 10, mapNum: 11, atomicNum: 6, charge: 0, numHs: 0, aromatic: true }, // c:11
			{ idx: 11, mapNum: 12, atomicNum: 35, charge: 0, numHs: 0, aromatic: false }, // Br:12
			{ idx: 12, mapNum: 13, atomicNum: 6, charge: 0, numHs: 1, aromatic: true }, // c:13
			{ idx: 13, mapNum: 14, atomicNum: 6, charge: 0, numHs: 1, aromatic: true }, // c:14
			{ idx: 14, mapNum: 15, atomicNum: 6, charge: 0, numHs: 0, aromatic: true }, // c:15
			{ idx: 15, mapNum: 16, atomicNum: 6, charge: 0, numHs: 0, aromatic: false }, // C:16
			{ idx: 16, mapNum: 17, atomicNum: 8, charge: 0, numHs: 0, aromatic: false }, // O:17
			{ idx: 17, mapNum: 18, atomicNum: 7, charge: 0, numHs: 1, aromatic: false }, // N:18
		],
		bonds: [
			{ beginIdx: 0, endIdx: 1, order: 2, isAromatic: false },    // O:1=C:2
			{ beginIdx: 1, endIdx: 2, order: 1, isAromatic: false },    // C:2-C:3
			{ beginIdx: 2, endIdx: 3, order: 1, isAromatic: false },    // C:3-C:4
			{ beginIdx: 3, endIdx: 4, order: 1, isAromatic: false },    // C:4-C:5
			{ beginIdx: 4, endIdx: 5, order: 1, isAromatic: false },    // C:5-N:6 (NEW BOND)
			{ beginIdx: 5, endIdx: 6, order: 1, isAromatic: false },    // N:6-C:7
			{ beginIdx: 6, endIdx: 7, order: 1, isAromatic: false },    // C:7-C:8
			{ beginIdx: 7, endIdx: 8, order: 1, isAromatic: false },    // C:8-c:9
			{ beginIdx: 8, endIdx: 9, order: 1, isAromatic: true },     // c:9-c:10
			{ beginIdx: 9, endIdx: 10, order: 1, isAromatic: true },    // c:10-c:11
			{ beginIdx: 10, endIdx: 11, order: 1, isAromatic: false },  // c:11-Br:12
			{ beginIdx: 10, endIdx: 12, order: 1, isAromatic: true },   // c:11-c:13
			{ beginIdx: 12, endIdx: 13, order: 1, isAromatic: true },   // c:13-c:14
			{ beginIdx: 13, endIdx: 14, order: 1, isAromatic: true },   // c:14-c:15
			{ beginIdx: 14, endIdx: 8, order: 1, isAromatic: true },    // c:15-c:9 (ring 3 closure)
			{ beginIdx: 14, endIdx: 5, order: 1, isAromatic: false },   // c:15-N:6 (ring 2 closure)
			{ beginIdx: 4, endIdx: 15, order: 1, isAromatic: false },   // C:5-C:16
			{ beginIdx: 15, endIdx: 16, order: 2, isAromatic: false },  // C:16=O:17
			{ beginIdx: 15, endIdx: 17, order: 1, isAromatic: false },  // C:16-N:18
			{ beginIdx: 17, endIdx: 1, order: 1, isAromatic: false },   // N:18-C:2 (ring 1 closure)
		],
	};

	const parsed = { reactants: [r1, r2], agents: [], products: [p] };
	const analysis = {
		reactingAtomMapNums: new Set([5, 6, 19]),
		bondChanges: [],
		reactantHighlights: [],
		productHighlights: [],
		mappingIssues: [],
	};
	// Simulates the special-groups pass having locked the imide onto the
	// reactant-1 seeds.
	const promotedMapNums = new Set([5, 6, 19, 16, 17, 18]);

	const rd = extractRetroTemplate(parsed, analysis, {
		radius: 1,
		style: 'rdchiral',
		promotedMapNums,
	});
	if (!rd) {
		failures.push('SN2 imide test: extraction returned null');
		failed++;
	} else {
		// (a) Leaving-group Br:19 is stripped: bare `Br`, no `[Br:19]`, no
		// full constraints like `[Br;D1;+0:19]`.
		const hasBareBr = /(^|[^\[])Br([^a-z]|$)/.test(rd.reactantSmarts);
		eq(hasBareBr, true, '(a) leaving-group Br:19 renders bare in reactant SMARTS');
		eq(rd.reactantSmarts.includes(':19'), false, '(a) map number :19 stripped from leaving group');
		eq(rd.reactantSmarts.includes('[Br;'), false, '(a) no RDChiral constraints on leaving Br');

		// The other Br (Br:12) is on the aryl ring far from the reaction
		// center, so radius 1 doesn't reach it. Just check it doesn't
		// accidentally leak in with wrong form.
		eq(rd.reactantSmarts.includes('[Br;'), false, '(a-cx) no full-constraint Br anywhere on reactant side');

		// (b) Promoted imide spectators — structurally locked in but NOT
		// reaction centers — render as simple `[elem:map]`.
		eq(rd.reactantSmarts.includes('[C:16]'), true, '(b) C:16 promoted spectator → simple [C:16]');
		eq(rd.reactantSmarts.includes('[O:17]'), true, '(b) O:17 promoted spectator → simple [O:17]');
		eq(rd.reactantSmarts.includes('[N:18]'), true, '(b) N:18 promoted spectator → simple [N:18]');
		// And they must NOT get RDChiral full constraints.
		eq(rd.reactantSmarts.includes('[C;H0;D3;+0:16]'), false, '(b) C:16 NOT over-constrained');
		eq(rd.reactantSmarts.includes('[O;H0;D1;+0:17]'), false, '(b) O:17 NOT over-constrained');
		eq(rd.reactantSmarts.includes('[NH;D2;+0:18]'), false, '(b) N:18 NOT over-constrained');

		// (b-parity) Promoted atoms do NOT further expand radius. RDChiral
		// anchors the radius-1 neighborhood on the *original* reacting
		// atoms only. The other imide α-C (C:2, on the far side of N:18
		// in the succinimide ring) would be pulled in if we expanded from
		// promoted atoms — but RDChiral doesn't, and neither do we.
		eq(rd.reactantSmarts.includes(':2]'), false, '(b-parity) C:2 (neighbor of promoted N:18) NOT pulled in');

		// (c) Actual reaction center C:5 gets full RDChiral constraints on
		// both sides. Degree on reactant side (within radius-1 subgraph) is
		// 3: bonds to C:4, Br:19, C:16.
		eq(rd.reactantSmarts.includes('[CH;D3;+0:5]'), true, '(c) C:5 in reactant → [CH;D3;+0:5]');
		// Product side: C:5 bonds to C:4, N:6, C:16 → also degree 3.
		eq(rd.productSmarts.includes('[CH;D3;+0:5]'), true, '(c) C:5 in product → [CH;D3;+0:5]');
		// N:6 is a reaction center too. On the reactant side (indoline NH)
		// it's bonded to C:7 and c:15 (ring 1 closure) within radius 1 →
		// degree 2, H=1.
		eq(rd.reactantSmarts.includes('[NH;D2;+0:6]'), true, '(c) N:6 in reactant → [NH;D2;+0:6]');
		// On the product side N:6 is tertiary: bonded to C:5, C:7, c:15 → degree 3, H=0.
		eq(rd.productSmarts.includes('[N;H0;D3;+0:6]'), true, '(c) N:6 in product → [N;H0;D3;+0:6]');
	}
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
