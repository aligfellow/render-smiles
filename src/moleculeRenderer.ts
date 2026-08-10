import {
	isReactionMapped,
	parseMappedReaction,
	computeReactionCenter,
	ParsedReaction,
	ParsedComponent,
	ReactionCenter,
	ComponentHighlight,
	RgbColor,
} from './reactionAnalyzer';
import { buildTemplateHighlights, mergeComponentHighlights } from './templateExtractor';
import { expandReactingAtoms, ExpandedReactingSet } from './specialGroups';

declare global {
	interface Window {
		initRDKitModule: any;
	}
}

let RDKit: any = null;
let initPromise: Promise<any> | null = null;

/**
 * Test-only: inject a fake RDKit module. Callers must reset by passing `null`.
 * Not exported outside of tests.
 */
export function __setRDKitForTesting(instance: any): void {
	RDKit = instance;
}

/**
 * Initialize RDKit module (loads WebAssembly)
 */
async function initRDKit(): Promise<any> {
	if (RDKit) {
		return RDKit;
	}
	
	if (initPromise) {
		return initPromise;
	}
	
	// Load the RDKit script dynamically
	const RDKitModule: any = await import('@rdkit/rdkit/dist/RDKit_minimal.js');
	
	initPromise = RDKitModule().then((instance: any) => {
		RDKit = instance;
		return instance;
	}).catch((error: any) => {
		throw error;
	});
	
	return initPromise;
}

export class MoleculeRenderer {
	private initialized: boolean = false;

	constructor() {
		// Start initialization immediately
		this.init();
	}

	/**
	 * Test-only: mark initialized without loading WASM. Callers should pair this
	 * with `__setRDKitForTesting(...)`.
	 */
	public __markInitializedForTesting(): void {
		this.initialized = true;
	}

	/**
	 * RDChiral-style reaction-center expansion. Given a parsed reaction and
	 * the set of atom map numbers currently flagged as reacting, run every
	 * special-group SMARTS pattern and promote any group that overlaps a
	 * reacting atom. Used by `rdchiral` template style to prevent
	 * over-generalized templates (e.g. an amide template that omits `=O` or
	 * a Suzuki template that omits the boronic-acid oxygens).
	 *
	 * Returns both the expanded map-number set (for mapped atoms) and
	 * per-component extra seed atom indices (for unmapped atoms like the
	 * OH groups of a boronic acid). If RDKit isn't ready or `seeds` is
	 * empty, returns a copy of `seeds` with empty per-component sets.
	 */
	public async expandReactingAtomsForTemplate(
		parsed: ParsedReaction,
		seeds: ReadonlySet<number>,
	): Promise<ExpandedReactingSet> {
		const empty: ExpandedReactingSet = {
			mapNums: new Set(seeds),
			reactantSeedIdxs: parsed.reactants.map(() => new Set<number>()),
			productSeedIdxs: parsed.products.map(() => new Set<number>()),
		};
		if (!this.initialized) {
			await this.init();
		}
		if (!RDKit || seeds.size === 0) {
			return empty;
		}
		try {
			return expandReactingAtoms(RDKit, parsed, seeds);
		} catch {
			return empty;
		}
	}

	/**
	 * Initialize RDKit (async, called in constructor)
	 */
	private async init(): Promise<void> {
		try {
			await initRDKit();
			this.initialized = true;
		} catch (error) {
			// Initialization failed - will return null on render attempts
		}
	}

	/**
	 * Renders a SMILES string or reaction SMILES to SVG format
	 * @param smiles The SMILES string to render (can be molecule or reaction)
	 * @returns SVG string or null if rendering fails
	 */
	public async renderSmiles(smiles: string): Promise<string | null> {
		// Ensure RDKit is initialized
		if (!this.initialized) {
			await this.init();
		}

		if (!RDKit) {
			return null;
		}

		try {
			// Check if this is a reaction SMILES (contains > or >>)
			if (smiles.includes('>')) {
				return this.renderReaction(smiles);
			}
			
			// Parse SMILES string to molecule
			const mol = RDKit.get_mol(smiles);
			
			if (!mol || !mol.is_valid()) {
				mol?.delete();
				return null;
			}

			// Generate SVG with professional quality settings
			const svg = mol.get_svg_with_highlights(JSON.stringify({
				width: 300,
				height: 250,
				backgroundColour: [1, 1, 1, 1], // White background
				bondLineWidth: 2,
				fixedBondLength: 30,
				addStereoAnnotation: true,
				kekulize: true,
			}));

			// Cleanup
			mol.delete();
			
			return svg || null;
		} catch (error) {
			return null;
		}
	}

	/**
	 * Calculate physicochemical properties for a molecule
	 * @param smiles The SMILES string of the molecule
	 * @returns Object with calculated properties or null if calculation fails
	 */
	public async calculateProperties(smiles: string): Promise<any> {
		// Ensure RDKit is initialized
		if (!this.initialized) {
			await this.init();
		}

		if (!RDKit) {
			return null;
		}

		try {
			const mol = RDKit.get_mol(smiles);
			
			if (!mol || !mol.is_valid()) {
				mol?.delete();
				return null;
			}

			// Get descriptor module
			const descriptors = JSON.parse(mol.get_descriptors());

			// Cleanup
			mol.delete();

			return {
				molecularWeight: descriptors.amw?.toFixed(2) || 'N/A',
				logP: descriptors.CrippenClogP?.toFixed(2) || 'N/A',
				hbondDonors: descriptors.NumHBD ?? 0,
				hbondAcceptors: descriptors.NumHBA ?? 0,
				rotBonds: descriptors.NumRotatableBonds ?? 0,
				tpsa: descriptors.tpsa?.toFixed(2) || 'N/A'
			};
		} catch (error) {
			return null;
		}
	}

	/**
	 * Renders a reaction SMILES to SVG format.
	 *
	 * We prefer the same compose path used for mapped reactions (each component
	 * drawn separately, `+` between reactants, `→` between sides) because
	 * RDKit's built-in reaction renderer draws faint dotted "correspondence"
	 * lines that clutter the diagram. If the compose path fails for any reason
	 * we fall back to `get_svg_with_highlights` so the hover never goes blank.
	 *
	 * @param reactionSmiles The reaction SMILES string (reactants>reagents>products or reactants>>products)
	 * @returns SVG string or null if rendering fails
	 */
	private renderReaction(reactionSmiles: string): string | null {
		// First try the composed path — this gives us the same clean layout as
		// mapped reactions, minus any highlights.
		try {
			const parsed = parseMappedReaction(reactionSmiles, RDKit);
			if (!('error' in parsed)) {
				return this.composeReactionSvg(parsed, null, false);
			}
		} catch {
			// fall through to RDKit's built-in renderer
		}

		try {
			const rxn = RDKit.get_rxn(reactionSmiles);

			if (!rxn) {
				return null;
			}

			if (typeof rxn.set_new_coords === 'function') {
				rxn.set_new_coords(true);
			}

			const svg = rxn.get_svg_with_highlights(JSON.stringify({
				width: 800,
				height: 300,
				backgroundColour: [1, 1, 1, 1],
				fixedBondLength: 30,
				bondLineWidth: 2,
				addStereoAnnotation: true,
				annotationFontScale: 0.6,
				kekulize: true,
				aromaticBondsAsCircles: false,
			}));

			rxn.delete();

			return svg || null;
		} catch (error) {
			return null;
		}
	}

	/**
	 * Renders a SMILES string with substructure atoms/bonds highlighted based on a SMARTS query.
	 * All matching occurrences are highlighted. Falls back to normal rendering if SMARTS is invalid.
	 * @param smiles The SMILES string to render
	 * @param smarts The SMARTS pattern to match and highlight
	 * @returns Object with the SVG string and whether at least one match was found
	 */
	public async renderSmilesWithHighlight(smiles: string, smarts: string): Promise<{ svg: string | null; hasMatch: boolean }> {
		if (!this.initialized) {
			await this.init();
		}

		if (!RDKit) {
			return { svg: null, hasMatch: false };
		}

		try {
			const mol = RDKit.get_mol(smiles);
			if (!mol || !mol.is_valid()) {
				mol?.delete();
				return { svg: null, hasMatch: false };
			}

			const baseDrawOpts = {
				width: 300,
				height: 250,
				backgroundColour: [1, 1, 1, 1],
				bondLineWidth: 2,
				fixedBondLength: 30,
				addStereoAnnotation: true,
				kekulize: true,
			};

			// Validate the SMARTS query
			let query: any = null;
			try {
				query = RDKit.get_qmol(smarts);
			} catch (_) { /* invalid SMARTS */ }

			if (!query || !query.is_valid()) {
				query?.delete();
				const svg = mol.get_svg_with_highlights(JSON.stringify(baseDrawOpts));
				mol.delete();
				return { svg: svg || null, hasMatch: false };
			}

			// Collect all matching atoms and bonds across all occurrences
			let hasMatch = false;
			const drawOpts: any = { ...baseDrawOpts };

			try {
				const matchStr = mol.get_substruct_matches(query);
				const matches: Array<{ atoms: number[]; bonds: number[] }> = JSON.parse(matchStr);

				if (Array.isArray(matches) && matches.length > 0) {
					hasMatch = true;
					const allAtoms = new Set<number>();
					const allBonds = new Set<number>();
					for (const m of matches) {
						(m.atoms || []).forEach((a: number) => allAtoms.add(a));
						(m.bonds || []).forEach((b: number) => allBonds.add(b));
					}
					drawOpts.atoms = Array.from(allAtoms);
					drawOpts.bonds = Array.from(allBonds);
					drawOpts.highlightColour = MoleculeRenderer.SMARTS_HL_COLOR;
				}
			} catch (_) {
				// get_substruct_matches not available or parse error — try singular form
				try {
					const matchStr = mol.get_substruct_match(query);
					const match: { atoms?: number[]; bonds?: number[] } = JSON.parse(matchStr);
					if (match.atoms && match.atoms.length > 0) {
						hasMatch = true;
						drawOpts.atoms = match.atoms;
						drawOpts.bonds = match.bonds || [];
						drawOpts.highlightColour = MoleculeRenderer.SMARTS_HL_COLOR;
					}
				} catch (_2) { /* no match info */ }
			}

			query.delete();
			const svg = mol.get_svg_with_highlights(JSON.stringify(drawOpts));
			mol.delete();

			return { svg: svg || null, hasMatch };
		} catch (error) {
			return { svg: null, hasMatch: false };
		}
	}

	/**
	 * Runs a SMARTS query against each side of a reaction SMILES and returns
	 * per-side match flags. A reaction "matches" the SMARTS if any fragment on
	 * that side does. Atom-map numbers on the reaction do not interfere with
	 * matching — they're just labels on the mol.
	 *
	 * @param reactionSmiles Reaction SMILES of the form `A>B>C` or `A>>C`.
	 * @param smarts         SMARTS query to test.
	 */
	public async matchSmartsAgainstReaction(
		reactionSmiles: string,
		smarts: string,
	): Promise<{
		reactantMatch: boolean;
		agentMatch: boolean;
		productMatch: boolean;
		hasMatch: boolean;
		smartsValid: boolean;
	}> {
		const empty = {
			reactantMatch: false,
			agentMatch: false,
			productMatch: false,
			hasMatch: false,
			smartsValid: false,
		};
		if (!this.initialized) { await this.init(); }
		if (!RDKit) { return empty; }

		const parts = reactionSmiles.split('>');
		if (parts.length !== 3) { return empty; }
		const [rSide, aSide, pSide] = parts;

		let query: any = null;
		try {
			query = RDKit.get_qmol(smarts);
		} catch (_) { /* invalid SMARTS */ }
		if (!query || !query.is_valid()) {
			query?.delete();
			return empty;
		}

		const matchesAnyFragment = (side: string): boolean => {
			if (!side) { return false; }
			for (const frag of side.split('.')) {
				if (!frag) { continue; }
				let mol: any = null;
				try {
					mol = RDKit.get_mol(frag);
					if (!mol || !mol.is_valid()) { continue; }
					const matchStr = mol.get_substruct_match(query);
					const match = matchStr ? JSON.parse(matchStr) : null;
					if (match && Array.isArray(match.atoms) && match.atoms.length > 0) {
						return true;
					}
				} catch (_) { /* skip bad fragment */ } finally {
					mol?.delete();
				}
			}
			return false;
		};

		const reactantMatch = matchesAnyFragment(rSide);
		const agentMatch = matchesAnyFragment(aSide);
		const productMatch = matchesAnyFragment(pSide);
		query.delete();
		return {
			reactantMatch,
			agentMatch,
			productMatch,
			hasMatch: reactantMatch || agentMatch || productMatch,
			smartsValid: true,
		};
	}

	/** Soft lavender halo shared by the molecule and reaction SMARTS overlays. */
	private static readonly SMARTS_HL_COLOR: [number, number, number] = [0.72, 0.58, 0.92];

	/**
	 * Per-component SMARTS highlights for one side of a reaction. Returns an
	 * empty highlight for components that don't match or fail to parse, so
	 * indices in the returned array line up with the input array.
	 */
	private buildSmartsHighlights(
		components: ParsedComponent[],
		smarts: string,
	): ComponentHighlight[] {
		const out: ComponentHighlight[] = components.map(() => ({
			atomIdxs: [], bondIdxs: [], atomColorMap: {}, bondColorMap: {},
		}));
		if (!RDKit) { return out; }
		let query: any = null;
		try {
			query = RDKit.get_qmol(smarts);
		} catch (_) { /* invalid */ }
		if (!query || !query.is_valid()) {
			query?.delete();
			return out;
		}
		const color = MoleculeRenderer.SMARTS_HL_COLOR;
		for (let i = 0; i < components.length; i++) {
			const comp = components[i];
			if (comp.unparseable) { continue; }
			const smilesForMatch = comp.smiles.replace(/:\d+\]/g, ']');
			let mol: any = null;
			try {
				mol = RDKit.get_mol(smilesForMatch);
				if (!mol || !mol.is_valid()) { continue; }
				const atomSet = new Set<number>();
				const bondSet = new Set<number>();
				let matches: Array<{ atoms?: number[]; bonds?: number[] }> = [];
				try {
					matches = JSON.parse(mol.get_substruct_matches(query));
				} catch (_) {
					try {
						const one = JSON.parse(mol.get_substruct_match(query));
						if (one && Array.isArray(one.atoms) && one.atoms.length > 0) {
							matches = [one];
						}
					} catch (_2) { /* no match */ }
				}
				for (const m of matches) {
					(m.atoms || []).forEach(a => atomSet.add(a));
					(m.bonds || []).forEach(b => bondSet.add(b));
				}
				if (atomSet.size === 0 && bondSet.size === 0) { continue; }
				const atomColorMap: Record<number, RgbColor> = {};
				const bondColorMap: Record<number, RgbColor> = {};
				atomSet.forEach(a => { atomColorMap[a] = color; });
				bondSet.forEach(b => { bondColorMap[b] = color; });
				out[i] = {
					atomIdxs: [...atomSet].sort((a, b) => a - b),
					bondIdxs: [...bondSet].sort((a, b) => a - b),
					atomColorMap,
					bondColorMap,
				};
			} catch (_) { /* skip */ } finally {
				mol?.delete();
			}
		}
		query.delete();
		return out;
	}

	// ─── Mapped reaction rendering (reaction center highlighting) ────────

	/**
	 * Renders a mapped reaction SMILES with the reaction center highlighted:
	 * broken bonds in red, formed bonds in green, order-changed bonds in orange.
	 * Each component is drawn as its own SVG (using the same
	 * get_svg_with_highlights code path as the SMARTS filter) and composed
	 * side-by-side with `+` and `→` glyphs.
	 *
	 * Behavior:
	 *   - If the reaction is not atom-mapped, falls back to the plain reaction
	 *     renderer and returns { isMapped: false, analysis: null }.
	 *   - If parsing fails (invalid component SMILES etc.), also falls back.
	 *   - Agents are omitted from the composed diagram in v0.1; the analyzer
	 *     still returns them, and the Reaction Inspector panel will surface them.
	 *   - `options.showHighlights` (default true): when false, the composed
	 *     layout is drawn without any bond/atom highlight colors — but the
	 *     analysis (and the reactant/product/`+`/`→` layout) is still returned.
	 *     Used by the side panel to toggle the reaction-center overlay off
	 *     without swapping the whole rendering back to RDKit's built-in
	 *     reaction drawer (which looks different).
	 */
	public async renderMappedReaction(
		reactionSmiles: string,
		options: {
			showHighlights?: boolean;
			templateHighlight?: import('./templateExtractor').RetroTemplate | null;
			smartsHighlight?: string | null;
		} = {}
	): Promise<{
		svg: string | null;
		analysis: ReactionCenter | null;
		parsed: ParsedReaction | null;
		isMapped: boolean;
	}> {
		const showHighlights = options.showHighlights ?? true;
		const templateHighlight = options.templateHighlight ?? null;
		const smartsHighlight = options.smartsHighlight ?? null;

		if (!this.initialized) {
			await this.init();
		}
		if (!RDKit) {
			return { svg: null, analysis: null, parsed: null, isMapped: false };
		}

		if (!isReactionMapped(reactionSmiles)) {
			// Even for unmapped reactions we can still parse and lay them out
			// via the composed path — so SMARTS highlighting still works.
			const parsedUnmapped = parseMappedReaction(reactionSmiles, RDKit);
			if (!('error' in parsedUnmapped)) {
				try {
					const svg = this.composeReactionSvg(parsedUnmapped, null, false, null, smartsHighlight);
					return { svg, analysis: null, parsed: null, isMapped: false };
				} catch { /* fall through */ }
			}
			const svg = this.renderReaction(reactionSmiles);
			return { svg, analysis: null, parsed: null, isMapped: false };
		}

		const parsed = parseMappedReaction(reactionSmiles, RDKit);
		if ('error' in parsed) {
			const svg = this.renderReaction(reactionSmiles);
			return { svg, analysis: null, parsed: null, isMapped: false };
		}

		try {
			const analysis = computeReactionCenter(parsed);
			const svg = this.composeReactionSvg(parsed, analysis, showHighlights, templateHighlight, smartsHighlight);
			return { svg, analysis, parsed, isMapped: true };
		} catch (error) {
			// Composition failed — fall back to plain reaction rendering rather
			// than dropping the hover entirely.
			const svg = this.renderReaction(reactionSmiles);
			return { svg, analysis: null, parsed: null, isMapped: false };
		}
	}

	/**
	 * Compose per-component SVGs into a single reaction SVG using nested
	 * `<svg>` elements. Preserves each child's own viewBox — no transform math
	 * required. When `showHighlights` is false the same composition is
	 * produced but each component is drawn without bond/atom highlight colors.
	 */
	private composeReactionSvg(
		parsed: ParsedReaction,
		analysis: ReactionCenter | null,
		showHighlights: boolean = true,
		templateHighlight: import('./templateExtractor').RetroTemplate | null = null,
		smartsHighlight: string | null = null,
	): string {
		const COMP_W = 220;
		const COMP_H = 180;
		const SEP_W = 30;    // width reserved for a `+` glyph
		const ARROW_W = 60;  // baseline width reserved for the reaction arrow
		const AGENT_W = 90;  // width of each agent tile stacked above the arrow
		const AGENT_H = 40;  // height of each agent tile

		const centerReactantHl = showHighlights && analysis ? analysis.reactantHighlights : undefined;
		const centerProductHl = showHighlights && analysis ? analysis.productHighlights : undefined;

		// Optional template wash (soft pink) — layered *below* the reaction
		// center so the center colors still stand out on top.
		let templateReactantHl: ComponentHighlight[] | undefined;
		let templateProductHl: ComponentHighlight[] | undefined;
		if (templateHighlight) {
			const th = buildTemplateHighlights(parsed, templateHighlight);
			templateReactantHl = th.reactantHighlights;
			templateProductHl = th.productHighlights;
		}

		// Optional SMARTS overlay (purple) — layered *between* the template
		// and the reaction center, so a match that coincides with a
		// reacting bond still renders in the reaction-center colour.
		let smartsReactantHl: ComponentHighlight[] | undefined;
		let smartsProductHl: ComponentHighlight[] | undefined;
		if (smartsHighlight) {
			smartsReactantHl = this.buildSmartsHighlights(parsed.reactants, smartsHighlight);
			smartsProductHl = this.buildSmartsHighlights(parsed.products, smartsHighlight);
		}

		const reactantHl = (templateReactantHl || smartsReactantHl || centerReactantHl)
			? mergeComponentHighlights([templateReactantHl, smartsReactantHl, centerReactantHl])
			: undefined;
		const productHl = (templateProductHl || smartsProductHl || centerProductHl)
			? mergeComponentHighlights([templateProductHl, smartsProductHl, centerProductHl])
			: undefined;

		const renderSide = (
			comps: ParsedComponent[],
			highlights: ComponentHighlight[] | undefined
		) => comps.map((c, i) => {
			if (c.unparseable) {
				return null;
			}
			return this.renderComponentWithHighlight(c.smiles, highlights?.[i], COMP_W, COMP_H);
		});

		const reactantSvgs = renderSide(parsed.reactants, reactantHl);
		const productSvgs = renderSide(parsed.products, productHl);

		const parts: string[] = [];
		let x = 0;
		const yMid = COMP_H / 2;

		const escapeXml = (s: string) =>
			s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

		const emitPlaceholder = (label: string) => {
			// Truncate very long SMILES so they don't overflow the tile.
			const shown = label.length > 20 ? label.slice(0, 18) + '…' : label;
			parts.push(
				`<rect x="${x}" y="${(COMP_H - 40) / 2}" width="${COMP_W}" height="40" ` +
				`fill="#fff7e6" stroke="#e0a800" stroke-dasharray="4 3" rx="4"/>` +
				`<text x="${x + COMP_W / 2}" y="${yMid + 5}" font-size="13" ` +
				`text-anchor="middle" font-family="monospace" fill="#8a6d3b">` +
				`${escapeXml(shown)}</text>`
			);
		};

		const emitPlus = () => {
			parts.push(
				`<text x="${x + SEP_W / 2}" y="${yMid + 8}" font-size="24" text-anchor="middle" font-family="sans-serif" fill="#333">+</text>`
			);
			x += SEP_W;
		};

		const emitComponent = (
			svg: string | null,
			i: number,
			arr: (string | null)[],
			comp: ParsedComponent
		) => {
			if (comp.unparseable) {
				emitPlaceholder(comp.smiles);
			} else if (svg) {
				parts.push(nestSvgAt(svg, x, 0, COMP_W, COMP_H));
			} else {
				// Rendering failed even though parsing succeeded — leave a
				// neutral slot so the diagram doesn't collapse.
				parts.push(
					`<rect x="${x}" y="0" width="${COMP_W}" height="${COMP_H}" fill="#f5f5f5" stroke="#ccc"/>`
				);
			}
			x += COMP_W;
			if (i < arr.length - 1) {
				emitPlus();
			}
		};

		reactantSvgs.forEach((svg, i, arr) => emitComponent(svg, i, arr, parsed.reactants[i]));

		// Arrow with optional agents stacked above it. When we have agents we
		// widen the arrow slot so long formulas fit.
		const agents = parsed.agents;
		const arrowSlotW = agents.length > 0 ? Math.max(ARROW_W, AGENT_W + 20) : ARROW_W;
		const arrowCenterX = x + arrowSlotW / 2;

		if (agents.length > 0) {
			// Stack the agent labels immediately above the arrow line, one per row.
			const totalAgentsH = agents.length * AGENT_H;
			let ay = yMid - totalAgentsH - 4;
			for (const agent of agents) {
				const label = agent.smiles.length > 14
					? agent.smiles.slice(0, 12) + '…'
					: agent.smiles;
				parts.push(
					`<rect x="${arrowCenterX - AGENT_W / 2}" y="${ay}" width="${AGENT_W}" height="${AGENT_H - 6}" ` +
					`fill="#eef4ff" stroke="#4a6fa5" rx="4"/>` +
					`<text x="${arrowCenterX}" y="${ay + (AGENT_H - 6) / 2 + 5}" font-size="12" ` +
					`text-anchor="middle" font-family="monospace" fill="#2c3e50" ` +
					`title="${escapeXml(agent.smiles)}">${escapeXml(label)}</text>`
				);
				ay += AGENT_H;
			}
		}

		// The reaction arrow itself.
		parts.push(
			`<line x1="${x + 6}" y1="${yMid}" x2="${x + arrowSlotW - 10}" y2="${yMid}" ` +
			`stroke="#333" stroke-width="1.5"/>` +
			`<polygon points="${x + arrowSlotW - 10},${yMid - 5} ${x + arrowSlotW},${yMid} ${x + arrowSlotW - 10},${yMid + 5}" ` +
			`fill="#333"/>`
		);
		x += arrowSlotW;

		productSvgs.forEach((svg, i, arr) => emitComponent(svg, i, arr, parsed.products[i]));

		const totalW = x;
		const totalH = COMP_H;

		return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">
<rect width="100%" height="100%" fill="white"/>
${parts.join('\n')}
</svg>`;
	}

	/**
	 * Render a single component SMILES with optional per-atom / per-bond color
	 * highlights. Uses the same RDKit draw-options schema as the SMARTS
	 * filter, extended with `highlightAtomColors` / `highlightBondColors`.
	 *
	 * We strip atom-map numbers (`:N`) from the SMILES before handing it to
	 * RDKit, because RDKit renders those as visible atom labels by default
	 * — which turns any mapped-reaction drawing into a wall of `C:1`, `N:2`
	 * text. Stripping preserves atom order (removing `:N` inside brackets
	 * doesn't change the atom sequence), so the highlight indices computed by
	 * the analyzer still line up.
	 */
	private renderComponentWithHighlight(
		smiles: string,
		highlight: ComponentHighlight | undefined,
		width: number,
		height: number
	): string | null {
		if (!RDKit) {
			return null;
		}

		const smilesForRender = smiles.replace(/:\d+\]/g, ']');
		const mol = RDKit.get_mol(smilesForRender);
		if (!mol || !mol.is_valid()) {
			mol?.delete();
			return null;
		}

		try {
			const drawOpts: any = {
				width,
				height,
				backgroundColour: [1, 1, 1, 1],
				bondLineWidth: 2,
				fixedBondLength: 25,
				kekulize: true,
				addStereoAnnotation: false,
				// Beefier halos so highlights actually pop.
				highlightRadius: 0.45,
				highlightBondWidthMultiplier: 20,
				fillHighlights: true,
				continuousHighlight: true,
			};

			if (highlight && (highlight.atomIdxs.length > 0 || highlight.bondIdxs.length > 0)) {
				drawOpts.atoms = highlight.atomIdxs;
				drawOpts.bonds = highlight.bondIdxs;

				// RDKit.js expects string-keyed color maps in JSON.
				const atomColors: Record<string, [number, number, number]> = {};
				for (const [idx, color] of Object.entries(highlight.atomColorMap)) {
					atomColors[idx] = color;
				}
				const bondColors: Record<string, [number, number, number]> = {};
				for (const [idx, color] of Object.entries(highlight.bondColorMap)) {
					bondColors[idx] = color;
				}
				drawOpts.highlightAtomColors = atomColors;
				drawOpts.highlightBondColors = bondColors;
			}

			const svg = mol.get_svg_with_highlights(JSON.stringify(drawOpts));
			return svg || null;
		} finally {
			mol.delete();
		}
	}
}

// ─── SVG composition helper ────────────────────────────────────────────────

/**
 * Wrap a raw RDKit SVG in a nested `<svg>` positioned at (x, y).
 * Preserves the child's viewBox so its internal coordinate system is untouched.
 */
function nestSvgAt(rawSvg: string, x: number, y: number, width: number, height: number): string {
	const viewBoxMatch = rawSvg.match(/viewBox\s*=\s*['"]([^'"]+)['"]/);
	const viewBox = viewBoxMatch ? viewBoxMatch[1] : `0 0 ${width} ${height}`;

	// Extract the content between the outermost <svg …> and </svg>.
	const innerMatch = rawSvg.match(/<svg\b[^>]*>([\s\S]*)<\/svg>\s*$/);
	const inner = innerMatch ? innerMatch[1] : '';

	return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${viewBox}">${inner}</svg>`;
}
