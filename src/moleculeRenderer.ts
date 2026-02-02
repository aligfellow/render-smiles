declare global {
	interface Window {
		initRDKitModule: any;
	}
}

let RDKit: any = null;
let initPromise: Promise<any> | null = null;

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
				width: 250,
				height: 200,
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
	 * Renders a reaction SMILES to SVG format
	 * @param reactionSmiles The reaction SMILES string (reactants>reagents>products or reactants>>products)
	 * @returns SVG string or null if rendering fails
	 */
	private renderReaction(reactionSmiles: string): string | null {
		try {
			// Use RDKit's built-in reaction rendering
			const rxn = RDKit.get_rxn(reactionSmiles);
			
			if (!rxn) {
				return null;
			}

			// Try to generate 2D coordinates for the reaction if method exists
			if (typeof rxn.set_new_coords === 'function') {
				rxn.set_new_coords(true);
			}

			// Generate SVG with controlled scaling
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

			// Cleanup
			rxn.delete();
			
			return svg || null;
		} catch (error) {
			return null;
		}
	}
}
