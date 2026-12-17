// Unit test for src/indigoService.ts using a fake Indigo module.
// Verifies:
//   - mapReaction returns { mapped } on success and passes the correct
//     4-arg signature to Indigo's automap.
//   - The MapStringString options object is created and .delete()'d exactly once.
//   - Errors thrown by automap are caught and returned in { error }.
//   - Non-reaction input (no '>') short-circuits without touching Indigo.
//   - The singleton lazy loader only instantiates the module once across calls.
//
// Run: `npm run compile && node test-indigo-service.js`

const { mapReaction, mapReactionBest, splitReactants, permutations, __setIndigoForTesting } = require('./out/indigoService.js');

let passed = 0;
let failed = 0;

function assert(cond, name, detail) {
	if (cond) {
		passed++;
		console.log(`  ✓ ${name}`);
	} else {
		failed++;
		console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
	}
}

function section(name) {
	console.log(`\n── ${name} ──`);
}

// Build a fresh fake Indigo module for each test; counters live in closure.
function makeFakeIndigo(automapImpl) {
	const state = { mapCallCount: 0, optsCreated: 0, optsDeleted: 0, lastArgs: null };
	const fake = {
		automap: (data, mode, format, opts) => {
			state.mapCallCount++;
			state.lastArgs = { data, mode, format, opts };
			return automapImpl(data, mode, format, opts);
		},
		MapStringString: function () {
			state.optsCreated++;
			return {
				set() {},
				get() { return ''; },
				delete: () => { state.optsDeleted++; }
			};
		},
	};
	return { fake, state };
}

async function run() {
	section('Successful mapping');
	{
		const { fake, state } = makeFakeIndigo(() =>
			'[CH3:1][C:2](=[O:3])[OH:4].[CH3:5][NH2:6]>>[CH3:1][C:2](=[O:3])[NH:6][CH3:5]'
		);
		__setIndigoForTesting(fake);
		const result = await mapReaction('CC(=O)O.CN>>CC(=O)NC');
		assert(!!result.mapped, 'returns mapped SMILES');
		assert(!result.error, 'no error field on success');
		assert(state.mapCallCount === 1, 'automap called exactly once');
		assert(state.lastArgs && state.lastArgs.mode === 'discard', 'default mode is discard');
		assert(state.lastArgs && state.lastArgs.format === 'smiles', 'output format is smiles');
		assert(state.optsCreated === 1 && state.optsDeleted === 1, 'options created & deleted 1:1');
		__setIndigoForTesting(null);
	}

	section('Explicit mode override');
	{
		const { fake, state } = makeFakeIndigo(() => 'CC>>CC');
		__setIndigoForTesting(fake);
		await mapReaction('CC>>CC', 'keep');
		assert(state.lastArgs.mode === 'keep', 'mode "keep" forwarded to automap');
		__setIndigoForTesting(null);
	}

	section('Error handling: automap throws');
	{
		const { fake, state } = makeFakeIndigo(() => { throw new Error('boom'); });
		__setIndigoForTesting(fake);
		const result = await mapReaction('CC(=O)O.CN>>CC(=O)NC');
		assert(!result.mapped, 'no mapped field on failure');
		assert(result.error && result.error.includes('boom'), 'error message includes underlying reason');
		assert(state.optsCreated === 1 && state.optsDeleted === 1, 'options still cleaned up on throw');
		__setIndigoForTesting(null);
	}

	section('Error handling: empty result');
	{
		const { fake } = makeFakeIndigo(() => '');
		__setIndigoForTesting(fake);
		const result = await mapReaction('CC>>CC');
		assert(!result.mapped, 'no mapped field on empty result');
		assert(result.error && /empty/i.test(result.error), 'error mentions empty');
		__setIndigoForTesting(null);
	}

	section('Non-reaction input short-circuits');
	{
		const { fake, state } = makeFakeIndigo(() => 'should-not-be-called');
		__setIndigoForTesting(fake);
		const result = await mapReaction('CCO');
		assert(!!result.error && /missing/i.test(result.error), 'rejects non-reaction SMILES');
		assert(state.mapCallCount === 0, 'automap not invoked for non-reaction input');
		__setIndigoForTesting(null);
	}

	section('Empty input');
	{
		const { fake, state } = makeFakeIndigo(() => 'x');
		__setIndigoForTesting(fake);
		const result = await mapReaction('');
		assert(!!result.error, 'empty input returns error');
		assert(state.mapCallCount === 0, 'automap not invoked for empty input');
		__setIndigoForTesting(null);
	}

	section('Singleton: fake module reused across calls');
	{
		const { fake, state } = makeFakeIndigo(() => 'CC>>CC');
		__setIndigoForTesting(fake);
		await mapReaction('CC>>CC');
		await mapReaction('CC>>CC');
		await mapReaction('CC>>CC');
		assert(state.mapCallCount === 3, 'three calls hit the same module');
		assert(state.optsCreated === 3, 'each call creates its own options object');
		assert(state.optsDeleted === 3, 'each options object is cleaned up');
		__setIndigoForTesting(null);
	}

	section('splitReactants');
	{
		const a = splitReactants('CC(=O)O.CN>>CC(=O)NC');
		assert(a.reactants.length === 2 && a.reactants[0] === 'CC(=O)O' && a.reactants[1] === 'CN', 'splits reactants on top-level `.`');
		assert(a.rest === '>>CC(=O)NC', 'keeps arrow + products in rest');
		const b = splitReactants('CCO>>CC=O');
		assert(b.reactants.length === 1 && b.reactants[0] === 'CCO', 'single reactant → single element');
		assert(b.rest === '>>CC=O', 'rest keeps `>>P`');
		const c = splitReactants('CC.CN.CO>C(=O)>CCONCN');
		assert(c.reactants.length === 3, '3-reactant split');
		assert(c.rest === '>C(=O)>CCONCN', 'agent + product survive in rest');
		const d = splitReactants('CCO');
		assert(d.reactants.length === 1 && d.rest === '', 'non-reaction: no split');
	}

	section('permutations');
	{
		const p2 = permutations(['A', 'B'], 6);
		assert(p2.length === 2, '2 elements → 2 perms');
		assert(p2[0].join('') === 'AB' && p2[1].join('') === 'BA', 'both orderings present');
		const p3 = permutations(['A', 'B', 'C'], 6);
		assert(p3.length === 6, '3 elements → 6 perms');
		const p3capped = permutations(['A', 'B', 'C'], 3);
		assert(p3capped.length === 3, 'cap limits perm count');
		const p1 = permutations(['A'], 6);
		assert(p1.length === 1 && p1[0][0] === 'A', 'single element passes through');
	}

	section('mapReactionBest: picks lowest-score candidate');
	{
		// Fake automap returns different strings depending on reactant order.
		// The scorer prefers the reversed-order result.
		const { fake, state } = makeFakeIndigo((data) => {
			// Return a distinctive string so the scorer can differentiate.
			return `mapped[${data}]`;
		});
		__setIndigoForTesting(fake);
		let scoreCalls = 0;
		const score = async (mapped) => {
			scoreCalls++;
			// Prefer "B.A" ordering (score 2) over "A.B" (score 5)
			return mapped === 'mapped[B.A>>P]' ? 2 : 5;
		};
		const result = await mapReactionBest('A.B>>P', score);
		assert(result.mapped === 'mapped[B.A>>P]', 'picks the reversed-order mapping');
		assert(state.mapCallCount === 2, 'automap called once per permutation');
		assert(scoreCalls === 2, 'scorer invoked once per successful candidate');
		__setIndigoForTesting(null);
	}

	section('mapReactionBest: falls back to single call for 1 reactant');
	{
		const { fake, state } = makeFakeIndigo(() => 'onlyone');
		__setIndigoForTesting(fake);
		let scoreCalls = 0;
		await mapReactionBest('CC>>CC', async () => { scoreCalls++; return 0; });
		assert(state.mapCallCount === 1, 'single-reactant reaction → 1 automap call');
		assert(scoreCalls === 0, 'scorer not invoked when no permutation needed');
		__setIndigoForTesting(null);
	}

	section('mapReactionBest: tolerates individual permutation failures');
	{
		let call = 0;
		const { fake } = makeFakeIndigo(() => {
			call++;
			if (call === 1) throw new Error('first perm failed');
			return 'ok';
		});
		__setIndigoForTesting(fake);
		const result = await mapReactionBest('A.B>>P', async () => 1);
		assert(result.mapped === 'ok', 'falls back to successful candidate');
		__setIndigoForTesting(null);
	}

	section('mapReactionBest: returns error when all candidates fail');
	{
		const { fake } = makeFakeIndigo(() => { throw new Error('nope'); });
		__setIndigoForTesting(fake);
		const result = await mapReactionBest('A.B>>P', async () => 0);
		assert(!result.mapped && !!result.error, 'error surfaced when nothing mapped');
		__setIndigoForTesting(null);
	}

	section('mapReactionBest: null score treated as worst');
	{
		const { fake } = makeFakeIndigo((data) => `m[${data}]`);
		__setIndigoForTesting(fake);
		const result = await mapReactionBest('A.B>>P', async (mapped) => {
			// First permutation returns null (unscorable), second returns a real number.
			return mapped === 'm[A.B>>P]' ? null : 3;
		});
		assert(result.mapped === 'm[B.A>>P]', 'null-scoring candidate loses to numeric one');
		__setIndigoForTesting(null);
	}

	console.log(`\n${passed} passed, ${failed} failed`);
	if (failed > 0) {
		process.exit(1);
	}
}

run().catch((err) => {
	console.error('Test runner crashed:', err);
	process.exit(1);
});
