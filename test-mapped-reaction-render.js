// Integration test for MoleculeRenderer.renderMappedReaction using a mocked
// RDKit module. Verifies:
//   - Unmapped reactions fall through to the existing plain reaction renderer.
//   - Mapped reactions produce a composed SVG with the correct component count,
//     `+` separators, `→` arrow, and per-component highlight options passed
//     to the mock's get_svg_with_highlights.
//
// Run: `npm run compile && node test-mapped-reaction-render.js`

const {
	MoleculeRenderer,
	__setRDKitForTesting,
} = require('./out/moleculeRenderer.js');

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

function section(name) {
	console.log(`\n── ${name} ──`);
}

// ─── Mock RDKit ──────────────────────────────────────────────────────────
//
// The mock supports enough of the RDKit.js molecule/reaction API to exercise
// the composition and fallback paths:
//   - RDKit.get_mol(smiles) → { is_valid(), get_json(), get_svg_with_highlights(), delete() }
//   - RDKit.get_rxn(smiles) → { get_svg_with_highlights(), delete() }
//
// get_json() returns a CommonChem-shaped payload built from the SMILES via a
// tiny hand-parser (enough for our unit tests to exercise the analyzer path).

const capturedCalls = [];

function makeMockMol(smiles) {
	// Parse: count atoms + emit simple linear bonds (idx i - i+1) with order 1.
	// This is only used to feed parseComponent → computeReactionCenter with
	// consistent data; the actual chemistry doesn't need to be correct for the
	// composition test.
	const atoms = [];
	const bonds = [];
	let i = 0;
	let atomIdx = 0;
	let prevOrder = 1;

	while (i < smiles.length) {
		const c = smiles[i];
		if (c === '[') {
			const end = smiles.indexOf(']', i);
			if (end === -1) break;
			atoms.push({ z: 6, chg: 0 });
			if (atomIdx > 0) {
				bonds.push({ atoms: [atomIdx - 1, atomIdx], bo: prevOrder });
			}
			atomIdx++;
			prevOrder = 1;
			i = end + 1;
			continue;
		}
		if (c === '=') { prevOrder = 2; i++; continue; }
		if (c === '#') { prevOrder = 3; i++; continue; }
		if ('BCNOPSFI'.includes(c) || 'bcnops'.includes(c)) {
			atoms.push({ z: 6, chg: 0 });
			if (atomIdx > 0) {
				bonds.push({ atoms: [atomIdx - 1, atomIdx], bo: prevOrder });
			}
			atomIdx++;
			prevOrder = 1;
		}
		i++;
	}

	return {
		is_valid: () => atoms.length > 0,
		get_json: () => JSON.stringify({ molecules: [{ atoms, bonds }] }),
		get_svg_with_highlights: (optsJson) => {
			const opts = JSON.parse(optsJson);
			capturedCalls.push({ smiles, opts });
			// Return a minimal RDKit-shaped SVG so nestSvgAt can extract viewBox.
			const w = opts.width ?? 300;
			const h = opts.height ?? 250;
			return `<?xml version='1.0' encoding='iso-8859-1'?>\n<svg version='1.1' xmlns='http://www.w3.org/2000/svg' width='${w}px' height='${h}px' viewBox='0 0 ${w} ${h}'>\n<rect x='0' y='0' width='${w}' height='${h}' fill='white'/>\n<text x='10' y='20'>${smiles}</text>\n</svg>`;
		},
		delete: () => {},
	};
}

const mockRDKit = {
	get_mol: (smiles) => makeMockMol(smiles),
	get_rxn: (smiles) => ({
		set_new_coords: () => {},
		get_svg_with_highlights: () => `<svg width='800' height='300'><text>FALLBACK ${smiles}</text></svg>`,
		delete: () => {},
	}),
	get_qmol: () => null,
};

// ─── Setup ───────────────────────────────────────────────────────────────

__setRDKitForTesting(mockRDKit);
const renderer = new MoleculeRenderer();
renderer.__markInitializedForTesting();

// ─── Tests ───────────────────────────────────────────────────────────────

section('renderMappedReaction — unmapped reaction still uses compose path (no dotted lines)');

(async () => {
	{
		capturedCalls.length = 0;
		const result = await renderer.renderMappedReaction('CCO>>CC=O');
		assert(result.isMapped === false, 'isMapped = false');
		assert(result.analysis === null, 'analysis = null');
		// The compose path draws each component separately. Two components
		// (one reactant + one product) → two per-component draws.
		assert(capturedCalls.length === 2,
			'exactly 2 component draws (compose path used)',
			`got ${capturedCalls.length}`);
		// No highlight arrays should be present for unmapped reactions.
		for (const call of capturedCalls) {
			assert(!Array.isArray(call.opts.atoms) || call.opts.atoms.length === 0,
				`component draw has no atom highlights (smiles=${call.smiles})`);
			assert(!Array.isArray(call.opts.bonds) || call.opts.bonds.length === 0,
				`component draw has no bond highlights (smiles=${call.smiles})`);
		}
		assert(typeof result.svg === 'string' && !result.svg.includes('FALLBACK'),
			'svg does not use RDKit built-in reaction renderer',
			`got: ${(result.svg || '').substring(0, 80)}`);
	}

	section('renderMappedReaction — aldehyde reduction (single reactant, single product)');
	{
		capturedCalls.length = 0;
		const result = await renderer.renderMappedReaction('[C:2]=[O:1]>>[C:2][OH:1]');
		assert(result.isMapped === true, 'isMapped = true');
		assert(result.analysis !== null, 'analysis present');
		assert(result.analysis.bondChanges.length === 1, 'one bond change detected');
		assert(result.analysis.bondChanges[0].kind === 'changed', 'kind = changed');

		// Two components drawn (one reactant + one product).
		assert(capturedCalls.length === 2,
			'exactly 2 component draws',
			`got ${capturedCalls.length}`);

		// Each draw should include per-atom / per-bond color maps (highlights).
		for (const call of capturedCalls) {
			assert(Array.isArray(call.opts.atoms) && call.opts.atoms.length > 0,
				`component draw includes atoms highlight (smiles=${call.smiles})`);
			assert(Array.isArray(call.opts.bonds) && call.opts.bonds.length === 1,
				`component draw highlights 1 bond (smiles=${call.smiles})`);
			assert(typeof call.opts.highlightAtomColors === 'object',
				`highlightAtomColors dict present (smiles=${call.smiles})`);
			assert(typeof call.opts.highlightBondColors === 'object',
				`highlightBondColors dict present (smiles=${call.smiles})`);
		}

		// The composed SVG should have exactly one arrow and no `+` (single-component sides).
		const svg = result.svg;
		assert(svg && /<polygon[^>]*fill="#333"/.test(svg), 'composed SVG contains reaction arrow');
		assert(svg && !svg.includes('>+<'), 'no dangling + between single components');

		// Two nested <svg> elements (one per component) + outer wrapper = 3 total.
		const nestedCount = (svg.match(/<svg\b/g) || []).length;
		assert(nestedCount === 3, `expected 3 <svg> tags (1 outer + 2 nested), got ${nestedCount}`);

		// Outer SVG should be sized correctly: 220 (r) + 60 (arrow) + 220 (p) = 500 wide, 180 tall.
		assert(svg.includes('width="500"'), 'outer width = 500');
		assert(svg.includes('height="180"'), 'outer height = 180');
	}

	section('renderMappedReaction — ester hydrolysis (1 reactant, 2 products)');
	{
		capturedCalls.length = 0;
		const result = await renderer.renderMappedReaction(
			'[O:1]=[C:2][O:3][C:4]>>[O:1]=[C:2][OH].[OH:3][C:4]'
		);
		assert(result.isMapped === true, 'isMapped = true');
		// 1 mapped-mapped 'broken' + 1 external 'formed' (C:2 gains bond to unmapped OH).
		assert(result.analysis.bondChanges.length === 2, 'two bond changes (broken + external formed)');
		const mainChange = result.analysis.bondChanges.find(bc => !bc.external);
		assert(mainChange.kind === 'broken', 'main change kind = broken');

		// 3 components total: 1 reactant + 2 products.
		assert(capturedCalls.length === 3, `3 component draws, got ${capturedCalls.length}`);

		const svg = result.svg;
		// Expect one `+` (between the two products) and one `→`.
		const plusCount = (svg.match(/>\+</g) || []).length;
		assert(plusCount === 1, `exactly 1 "+" separator, got ${plusCount}`);
		const arrowCount = (svg.match(/<polygon[^>]*fill="#333"/g) || []).length;
		assert(arrowCount === 1, `exactly 1 arrow, got ${arrowCount}`);

		// Width: 220 (r) + 60 (arrow) + 220 + 30 + 220 (products) = 750.
		assert(svg.includes('width="750"'),
			'outer width = 750 (1 reactant + arrow + 2 products with separator)');
	}

	section('renderMappedReaction — Diels-Alder (2 reactants → 1 product)');
	{
		capturedCalls.length = 0;
		const result = await renderer.renderMappedReaction(
			'[C:1]=[C:2][C:3]=[C:4].[C:5]=[C:6]>>[C:1]1[C:2]=[C:3][C:4][C:6][C:5]1'
		);
		assert(result.isMapped === true, 'isMapped = true');
		// NOTE: the mock's linear-bond parser doesn't emit ring-closure bonds,
		// so the cyclohexene product is missing 1 bond → 4 changed + 1 formed = 5.
		// The analyzer test (test-reaction-analyzer.js) covers the true 6-change
		// case with a hand-crafted ParsedReaction.
		assert(result.analysis.bondChanges.length === 5,
			`5 bond changes with mock (ring closure not synthesized), got ${result.analysis.bondChanges.length}`);

		assert(capturedCalls.length === 3, `3 component draws, got ${capturedCalls.length}`);

		const svg = result.svg;
		const plusCount = (svg.match(/>\+</g) || []).length;
		assert(plusCount === 1, `one "+" between the 2 reactants, got ${plusCount}`);
		// Width: 220 + 30 + 220 (reactants) + 60 (arrow) + 220 (product) = 750.
		assert(svg.includes('width="750"'), 'outer width = 750');
	}

	// ─── Summary ─────────────────────────────────────────────────────────

	console.log(`\n${passed} passed, ${failed} failed`);
	if (failed > 0) {
		console.log('\nFailures:');
		for (const f of failures) {
			console.log(`  - ${f.name}: ${f.detail}`);
		}
		process.exit(1);
	}
})();
