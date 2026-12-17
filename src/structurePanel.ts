import * as vscode from 'vscode';
import { MoleculeRenderer } from './moleculeRenderer';
import { SmartsState } from './smartsState';
import { extractRetroTemplate, canonicalizeMapNums } from './templateExtractor';
import { mapReactionBest } from './indigoService';
import { hasHardMappingIssues } from './reactionAnalyzer';

interface Structure {
	smiles: string;
	svg: string;
	timestamp: number;
	/**
	 * The SMILES the user originally added (e.g. what they wrote in their
	 * source file). Populated only when `smiles` has since been rewritten
	 * by an atom-atom mapping pass — otherwise `smiles` IS the original.
	 * Used as the primary display line and for dedup / SVG filenames.
	 */
	originalSmiles?: string;
	/** undefined = SMARTS not active; true/false = match result */
	hasSmartMatch?: boolean;
	/**
	 * Reaction-specific: per-side SMARTS match. Populated only for reactions
	 * when a SMARTS filter is active. `hasSmartMatch` above is the OR of these.
	 */
	reactionSmartsSides?: { reactant: boolean; agent: boolean; product: boolean };
	properties?: {
		molecularWeight: string;
		logP: string;
		hbondDonors: number;
		hbondAcceptors: number;
		rotBonds: number;
		tpsa: string;
	};
	/**
	 * Reaction-specific: summary of bond changes and any mapping issues.
	 * Populated only for reactions when reaction-center rendering is enabled.
	 */
	reactionSummary?: {
		broken: number;
		formed: number;
		changed: number;
		mapped: boolean;
		mappingIssues: Array<
			| { kind: 'elementMismatch'; mapNum: number; reactantSymbol: string; productSymbol: string }
			| { kind: 'duplicateMapNum'; mapNum: number; side: 'reactant' | 'product' }
			| { kind: 'symmetricSwap'; mapNums: number[] }
		>;
	};
	/**
	 * Reaction-specific: whether to draw the reaction-center highlights on
	 * this card. Defaults to true when the structure is added. Molecules
	 * ignore this field.
	 */
	showReactionCenter?: boolean;
	/**
	 * Reaction-specific: whether to wash the retro-template atoms/bonds in
	 * a pink overlay. Defaults to false; only meaningful when a retro
	 * template was actually extracted for this reaction.
	 */
	showTemplateHighlight?: boolean;
	/**
	 * Reaction-specific: extracted retrosynthesis SMARTS template
	 * (product>>reactants) at the user's configured radius. Populated only
	 * when the mapping is clean and a reaction center was detected.
	 */
	retroTemplate?: string;
	/**
	 * Radius used to extract `retroTemplate`. Displayed in the button tooltip.
	 */
	retroTemplateRadius?: number;
}

export class StructurePanelProvider {
	public static currentPanel: StructurePanelProvider | undefined;
	private readonly _panel: vscode.WebviewPanel;
	private readonly _extensionUri: vscode.Uri;
	private _disposables: vscode.Disposable[] = [];
	private _structures: Structure[] = [];
	private _moleculeRenderer: MoleculeRenderer;
	private _smartsState: SmartsState | undefined;

	public static createOrShow(extensionUri: vscode.Uri, moleculeRenderer?: MoleculeRenderer, smartsState?: SmartsState) {
		const column = vscode.window.activeTextEditor
			? vscode.ViewColumn.Beside
			: vscode.ViewColumn.One;

		// If we already have a panel, show it
		if (StructurePanelProvider.currentPanel) {
			StructurePanelProvider.currentPanel._panel.reveal(column);
			return;
		}

		// Otherwise, create a new panel
		const panel = vscode.window.createWebviewPanel(
			'smilesStructureViewer',
			'Structure Viewer',
			column,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [extensionUri]
			}
		);

		StructurePanelProvider.currentPanel = new StructurePanelProvider(panel, extensionUri, moleculeRenderer, smartsState);
	}

	public static async addStructure(smiles: string) {
		if (!StructurePanelProvider.currentPanel) {
			return;
		}

		await StructurePanelProvider.currentPanel._addStructure(smiles);
	}

	private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, moleculeRenderer?: MoleculeRenderer, smartsState?: SmartsState) {
		this._panel = panel;
		this._extensionUri = extensionUri;
		this._moleculeRenderer = moleculeRenderer || new MoleculeRenderer();
		this._smartsState = smartsState;

		// Set the webview's initial html content
		this._update();

		// Listen for when the panel is disposed
		this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

		// Re-render all structures whenever the SMARTS pattern changes
		if (smartsState) {
			smartsState.onDidChangePattern(() => {
				this._rerenderForSmarts();
			}, null, this._disposables);
		}

		// Handle messages from the webview
		this._panel.webview.onDidReceiveMessage(
			message => {
				switch (message.command) {
					case 'clear':
						this._structures = [];
						this._update();
						break;
					case 'remove':
						this._structures = this._structures.filter(s => s.timestamp !== message.timestamp);
						this._update();
						break;
					case 'export':
						this._exportStructures();
						break;
					case 'copy':
						vscode.env.clipboard.writeText(message.smiles);
						vscode.window.showInformationMessage('SMILES copied to clipboard');
						break;
					case 'saveSvg':
						this._saveSvg(message.smiles, message.svg);
						break;
					case 'clearSmarts':
						if (this._smartsState) {
							this._smartsState.pattern = null;
						}
						break;
					case 'applySmarts': {
						if (this._smartsState) {
							const trimmed = String(message.pattern ?? '').trim();
							this._smartsState.pattern = trimmed || null;
						}
						break;
					}
					case 'setSmarts':
						this._promptForSmarts();
						break;
					case 'toggleReactionCenter': {
						const target = this._structures.find(s => s.timestamp === message.timestamp);
						if (target && target.smiles.includes('>')) {
							target.showReactionCenter = !!message.enabled;
							this._rerenderOneReaction(target.timestamp);
						}
						break;
					}
					case 'copyRetroTemplate': {
						const target = this._structures.find(s => s.timestamp === message.timestamp);
						if (target?.retroTemplate) {
							vscode.env.clipboard.writeText(target.retroTemplate);
							vscode.window.showInformationMessage(
								`Retro-template copied (r=${target.retroTemplateRadius ?? '?'})`
							);
						}
						break;
					}
					case 'toggleTemplateHighlight': {
						const target = this._structures.find(s => s.timestamp === message.timestamp);
						if (target && target.smiles.includes('>') && target.retroTemplate) {
							target.showTemplateHighlight = !!message.enabled;
							this._rerenderOneReaction(target.timestamp);
						}
						break;
					}
					case 'mapAtoms': {
						// Fire and forget — the handler manages its own progress UI
						// and error toasts, so we don't need to await it here.
						this._mapAtomsForReaction(message.timestamp);
						break;
					}
				}
			},
			null,
			this._disposables
		);
	}

	private async _addStructure(smiles: string) {
		// Check if already added — compare against the original SMILES so
		// that pasting the same source string twice doesn't create a
		// duplicate card even after one of them has been atom-mapped.
		if (this._structures.some(s => (s.originalSmiles ?? s.smiles) === smiles)) {
			// Silently skip if already present
			return;
		}

		// Render the structure — with highlights if a SMARTS pattern is active,
		// or with reaction-center highlights for reactions when the toggle is on.
		const activeSmarts = this._smartsState?.pattern ?? null;
		const isReaction = smiles.includes('>');
		let svg: string | null;
		let hasSmartMatch: boolean | undefined;
		let reactionSmartsSides: Structure['reactionSmartsSides'];
		let reactionSummary: Structure['reactionSummary'];
		let retroTemplate: string | undefined;
		let retroTemplateRadius: number | undefined;
		// New reactions start with the highlight overlay on.
		const showReactionCenter = isReaction ? true : undefined;

		if (isReaction) {
			const result = await this._moleculeRenderer.renderMappedReaction(smiles, {
				showHighlights: true,
				smartsHighlight: activeSmarts,
			});
			svg = result.svg;
			reactionSummary = this._buildReactionSummary(result);

			if (activeSmarts) {
				const m = await this._moleculeRenderer.matchSmartsAgainstReaction(smiles, activeSmarts);
				if (m.smartsValid) {
					reactionSmartsSides = { reactant: m.reactantMatch, agent: m.agentMatch, product: m.productMatch };
					hasSmartMatch = m.hasMatch;
				}
			}

			// Extract a retro-template only when we have a clean mapping AND
			// something actually reacted — matching the hover behaviour.
			if (
				result.parsed &&
				result.analysis &&
				(result.analysis.reactingAtomMapNums.size > 0 ||
					result.analysis.leavingGroupMapNums.size > 0) &&
				!hasHardMappingIssues(result.analysis.mappingIssues)
			) {
				const config = vscode.workspace.getConfiguration('smilesRenderer');
				const radius = config.get<number>('retroTemplateRadius', 1);
				const canonicalize = config.get<boolean>('canonicalizeTemplate', true);
				const style = config.get<'simple' | 'rdchiral'>('templateStyle', 'rdchiral');
				// In rdchiral mode, expand the reacting set via special-group
				// SMARTS so functional groups around the center are locked in.
				// `analysis.reactingAtomMapNums` stays as the ORIGINAL center
				// (used by the emitter to decide full-constraint atoms); the
				// expanded set — plus any leaving-group atoms detected by the
				// analyzer — flows through `promotedMapNums` (attaches flat,
				// no radius expansion from those atoms).
				const analysis = result.analysis;
				let promotedMapNums: Set<number> | undefined;
				let extraReactantSeedIdxs: Set<number>[] | undefined;
				let extraProductSeedIdxs: Set<number>[] | undefined;
				if (style === 'rdchiral') {
					const expanded = await this._moleculeRenderer.expandReactingAtomsForTemplate(
						result.parsed,
						analysis.reactingAtomMapNums,
					);
					promotedMapNums = new Set<number>(expanded.mapNums);
					for (const m of analysis.leavingGroupMapNums) {
						promotedMapNums.add(m);
					}
					extraReactantSeedIdxs = expanded.reactantSeedIdxs;
					extraProductSeedIdxs = expanded.productSeedIdxs;
				} else if (analysis.leavingGroupMapNums.size > 0) {
					// Even in simple mode, leaving-group atoms need to be
					// attached to the subgraph so the template captures the
					// full departing/arriving fragment.
					promotedMapNums = new Set<number>(analysis.reactingAtomMapNums);
					for (const m of analysis.leavingGroupMapNums) {
						promotedMapNums.add(m);
					}
				}
				const tmpl = extractRetroTemplate(result.parsed, analysis, {
					radius,
					style,
					promotedMapNums,
					extraReactantSeedIdxs,
					extraProductSeedIdxs,
				});
				if (tmpl) {
					retroTemplate = canonicalize ? canonicalizeMapNums(tmpl.retroSmarts) : tmpl.retroSmarts;
					retroTemplateRadius = tmpl.radius;
				}
			}
		} else if (activeSmarts) {
			const result = await this._moleculeRenderer.renderSmilesWithHighlight(smiles, activeSmarts);
			svg = result.svg;
			hasSmartMatch = result.hasMatch;
		} else {
			svg = await this._moleculeRenderer.renderSmiles(smiles);
		}

		if (!svg) {
			// Silently skip invalid SMILES
			return;
		}

		// Calculate properties for molecules (not reactions)
		const properties = !isReaction ? await this._calculateProperties(smiles) : undefined;

		// Add to structures
		this._structures.push({
			smiles,
			svg,
			timestamp: Date.now(),
			hasSmartMatch,
			reactionSmartsSides,
			properties,
			reactionSummary,
			showReactionCenter,
			// Template highlight starts off; user opts in per card.
			showTemplateHighlight: isReaction && retroTemplate ? false : undefined,
			retroTemplate,
			retroTemplateRadius,
		});

		this._update();
	}

	private _buildReactionSummary(
		result: { analysis: import('./reactionAnalyzer').ReactionCenter | null; isMapped: boolean }
	): Structure['reactionSummary'] {
		if (!result.isMapped || !result.analysis) {
			return { broken: 0, formed: 0, changed: 0, mapped: false, mappingIssues: [] };
		}
		const counts = { broken: 0, formed: 0, changed: 0 };
		for (const bc of result.analysis.bondChanges) {
			// Skip bonds that live entirely inside a leaving group — they are
			// bookkeeping artefacts of the fragment departing intact, not
			// chemically meaningful bond changes.
			if (bc.internal || bc.masked) { continue; }
			counts[bc.kind]++;
		}
		return {
			broken: counts.broken,
			formed: counts.formed,
			changed: counts.changed,
			mapped: true,
			mappingIssues: result.analysis.mappingIssues.map(i => {
				if (i.kind === 'elementMismatch') {
					return {
						kind: 'elementMismatch' as const,
						mapNum: i.mapNum,
						reactantSymbol: i.reactantSymbol,
						productSymbol: i.productSymbol,
					};
				}
				if (i.kind === 'duplicateMapNum') {
					return {
						kind: 'duplicateMapNum' as const,
						mapNum: i.mapNum,
						side: i.side,
					};
				}
				return { kind: 'symmetricSwap' as const, mapNums: [...i.mapNums] };
			}),
		};
	}

	private async _calculateProperties(smiles: string): Promise<any> {
		try {
			const props = await this._moleculeRenderer.calculateProperties(smiles);
			return props;
		} catch (error) {
			return undefined;
		}
	}

	/**
	 * Re-render every structure with the current SMARTS pattern (or without, if cleared).
	 * Called automatically when the SMARTS pattern changes.
	 */
	private async _rerenderForSmarts(): Promise<void> {
		const smarts = this._smartsState?.pattern ?? null;

		await Promise.all(this._structures.map(async structure => {
			if (structure.smiles.includes('>')) {
				if (smarts) {
					const m = await this._moleculeRenderer.matchSmartsAgainstReaction(structure.smiles, smarts);
					if (m.smartsValid) {
						structure.reactionSmartsSides = { reactant: m.reactantMatch, agent: m.agentMatch, product: m.productMatch };
						structure.hasSmartMatch = m.hasMatch;
					} else {
						structure.reactionSmartsSides = undefined;
						structure.hasSmartMatch = undefined;
					}
				} else {
					structure.reactionSmartsSides = undefined;
					structure.hasSmartMatch = undefined;
				}
				const rerender = await this._moleculeRenderer.renderMappedReaction(
					structure.smiles,
					{
						showHighlights: structure.showReactionCenter ?? true,
						smartsHighlight: smarts,
					}
				);
				if (rerender.svg) {
					structure.svg = rerender.svg;
				}
				return;
			}

			if (smarts) {
				const result = await this._moleculeRenderer.renderSmilesWithHighlight(structure.smiles, smarts);
				if (result.svg) {
					structure.svg = result.svg;
				}
				structure.hasSmartMatch = result.hasMatch;
			} else {
				const svg = await this._moleculeRenderer.renderSmiles(structure.smiles);
				if (svg) {
					structure.svg = svg;
				}
				structure.hasSmartMatch = undefined;
			}
		}));

		this._update();
	}

	/**
	 * Re-render a single reaction structure (identified by timestamp) with
	 * its current `showReactionCenter` flag. Called when the user toggles the
	 * per-card checkbox.
	 */
	private async _rerenderOneReaction(timestamp: number): Promise<void> {
		const structure = this._structures.find(s => s.timestamp === timestamp);
		if (!structure || !structure.smiles.includes('>')) {
			return;
		}
		// Re-extract the template so highlighting reflects the current setting.
		// This also lets us pick up radius changes without re-adding the card.
		const showTemplate = structure.showTemplateHighlight ?? false;
		let templateHighlight: import('./templateExtractor').RetroTemplate | null = null;
		if (showTemplate) {
			// We need the full ParsedReaction + ReactionCenter to run extraction.
			// The renderer computes both internally — we do a quick preflight
			// render (without highlights) purely to grab `parsed` + `analysis`,
			// then re-render with the template overlay. This costs one extra
			// parse but keeps the template code path in one place.
			const preflight = await this._moleculeRenderer.renderMappedReaction(
				structure.smiles,
				{ showHighlights: false }
			);
			if (preflight.parsed && preflight.analysis && !hasHardMappingIssues(preflight.analysis.mappingIssues)) {
				const config = vscode.workspace.getConfiguration('smilesRenderer');
				const radius = config.get<number>('retroTemplateRadius', 1);
				const style = config.get<'simple' | 'rdchiral'>('templateStyle', 'rdchiral');
				const analysis = preflight.analysis;
				let promotedMapNums: Set<number> | undefined;
				let extraReactantSeedIdxs: Set<number>[] | undefined;
				let extraProductSeedIdxs: Set<number>[] | undefined;
				if (style === 'rdchiral') {
					const expanded = await this._moleculeRenderer.expandReactingAtomsForTemplate(
						preflight.parsed,
						analysis.reactingAtomMapNums,
					);
					promotedMapNums = new Set<number>(expanded.mapNums);
					for (const m of analysis.leavingGroupMapNums) {
						promotedMapNums.add(m);
					}
					extraReactantSeedIdxs = expanded.reactantSeedIdxs;
					extraProductSeedIdxs = expanded.productSeedIdxs;
				} else if (analysis.leavingGroupMapNums.size > 0) {
					promotedMapNums = new Set<number>(analysis.reactingAtomMapNums);
					for (const m of analysis.leavingGroupMapNums) {
						promotedMapNums.add(m);
					}
				}
				templateHighlight = extractRetroTemplate(preflight.parsed, analysis, {
					radius,
					style,
					promotedMapNums,
					extraReactantSeedIdxs,
					extraProductSeedIdxs,
				});
			}
		}
		const activeSmartsForRerender = this._smartsState?.pattern ?? null;
		const result = await this._moleculeRenderer.renderMappedReaction(
			structure.smiles,
			{
				showHighlights: structure.showReactionCenter ?? true,
				templateHighlight,
				smartsHighlight: activeSmartsForRerender,
			}
		);
		if (result.svg) {
			structure.svg = result.svg;
		}
		structure.reactionSummary = this._buildReactionSummary(result);
		this._update();
	}

	/**
	 * Compute an atom-atom mapping for the given (currently unmapped) reaction
	 * card using Indigo, then replace the card's SMILES with the mapped
	 * version and re-run reaction-center + retro-template extraction so the
	 * highlights, summary, and Retro button all pick up the new mapping.
	 *
	 * Shows a progress notification while Indigo works (first call also
	 * loads the ~5 MB WASM module), and an error toast on failure.
	 */
	private async _mapAtomsForReaction(timestamp: number): Promise<void> {
		const structure = this._structures.find(s => s.timestamp === timestamp);
		if (!structure || !structure.smiles.includes('>')) {
			return;
		}

		const mapResult = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Mapping atoms with Indigo…',
				cancellable: false,
			},
			// Best-of-N over reactant orderings. Indigo's automap is
			// order-sensitive; permuting reactants and picking the mapping
			// with the fewest bond changes works around cases where two
			// structurally-similar fragments (e.g. two phenyl rings in a
			// Suzuki coupling) get their identities swapped.
			() => mapReactionBest(structure.smiles, async (mappedSmiles) => {
				const preview = await this._moleculeRenderer.renderMappedReaction(
					mappedSmiles,
					{ showHighlights: false }
				);
				// Score by chemically meaningful bond changes only; a mapping
				// that departs a large leaving group intact would otherwise be
				// unfairly penalised by all the bookkeeping internal bonds.
				// Masked swap artifacts DO count here on purpose: a mapping
				// that needs swap-unwinding is more suspect than one that
				// doesn't, so counting those changes lets best-of-N prefer the
				// cleaner mapping (e.g. picking the correct pairing of two
				// look-alike rings in a Suzuki coupling).
				return preview.analysis
					? preview.analysis.bondChanges.filter(bc => !bc.internal).length
					: null;
			})
		);

		if (mapResult.error || !mapResult.mapped) {
			vscode.window.showErrorMessage(
				`Atom mapping failed: ${mapResult.error ?? 'unknown error'}`
			);
			return;
		}

		// Swap in the mapped SMILES and reset per-card overlay toggles to
		// sensible defaults for a freshly mapped reaction. Preserve the
		// original SMILES (only on the first mapping — subsequent re-maps
		// keep pointing back to what the user actually wrote).
		if (structure.originalSmiles === undefined) {
			structure.originalSmiles = structure.smiles;
		}
		structure.smiles = mapResult.mapped;
		structure.showReactionCenter = true;
		structure.showTemplateHighlight = false;
		structure.retroTemplate = undefined;
		structure.retroTemplateRadius = undefined;

		const activeSmartsForMap = this._smartsState?.pattern ?? null;
		const render = await this._moleculeRenderer.renderMappedReaction(
			structure.smiles,
			{ showHighlights: true, smartsHighlight: activeSmartsForMap }
		);
		if (render.svg) {
			structure.svg = render.svg;
		}
		structure.reactionSummary = this._buildReactionSummary(render);

		// Re-extract retro-template if the mapping is clean and something
		// actually reacted — same rule as `_addStructure`.
		if (
			render.parsed &&
			render.analysis &&
			(render.analysis.reactingAtomMapNums.size > 0 ||
				render.analysis.leavingGroupMapNums.size > 0) &&
			!hasHardMappingIssues(render.analysis.mappingIssues)
		) {
			const config = vscode.workspace.getConfiguration('smilesRenderer');
			const radius = config.get<number>('retroTemplateRadius', 1);
			const canonicalize = config.get<boolean>('canonicalizeTemplate', true);
			const style = config.get<'simple' | 'rdchiral'>('templateStyle', 'rdchiral');
			const analysis = render.analysis;
			let promotedMapNums: Set<number> | undefined;
			let extraReactantSeedIdxs: Set<number>[] | undefined;
			let extraProductSeedIdxs: Set<number>[] | undefined;
			if (style === 'rdchiral') {
				const expanded = await this._moleculeRenderer.expandReactingAtomsForTemplate(
					render.parsed,
					analysis.reactingAtomMapNums,
				);
				promotedMapNums = new Set<number>(expanded.mapNums);
				for (const m of analysis.leavingGroupMapNums) {
					promotedMapNums.add(m);
				}
				extraReactantSeedIdxs = expanded.reactantSeedIdxs;
				extraProductSeedIdxs = expanded.productSeedIdxs;
			} else if (analysis.leavingGroupMapNums.size > 0) {
				promotedMapNums = new Set<number>(analysis.reactingAtomMapNums);
				for (const m of analysis.leavingGroupMapNums) {
					promotedMapNums.add(m);
				}
			}
			const tmpl = extractRetroTemplate(render.parsed, analysis, {
				radius,
				style,
				promotedMapNums,
				extraReactantSeedIdxs,
				extraProductSeedIdxs,
			});
			if (tmpl) {
				structure.retroTemplate = canonicalize ? canonicalizeMapNums(tmpl.retroSmarts) : tmpl.retroSmarts;
				structure.retroTemplateRadius = tmpl.radius;
			}
		}

		this._update();
	}

	private _update() {
		const webview = this._panel.webview;
		this._panel.webview.html = this._getHtmlForWebview();
	}

	private _getHtmlForWebview() {
		const activeSmarts = this._smartsState?.pattern ?? null;
		const matchCount = activeSmarts
			? this._structures.filter(s => s.hasSmartMatch === true).length
			: 0;

		const structuresHtml = this._structures.map(structure => {
			const base64Svg = Buffer.from(structure.svg).toString('base64');
			const isReaction = structure.smiles.includes('>');

			// Primary display SMILES is what the user originally added; the
			// currently-rendered `smiles` (which may be a mapped rewrite)
			// gets shown as a small secondary line if it differs.
			const displaySmiles = structure.originalSmiles ?? structure.smiles;
			const mappedSmiles = structure.originalSmiles ? structure.smiles : null;

			// Match badge — shown when a SMARTS pattern is active. For
			// reactions, the label lists which sides matched.
			let smartsBadgeHtml = '';
			if (activeSmarts !== null) {
				if (isReaction && structure.reactionSmartsSides) {
					const s = structure.reactionSmartsSides;
					const hits: string[] = [];
					if (s.reactant) { hits.push('reactant'); }
					if (s.agent) { hits.push('agent'); }
					if (s.product) { hits.push('product'); }
					if (hits.length > 0) {
						smartsBadgeHtml = `<span class="match-badge match" title="Matches SMARTS on: ${hits.join(', ')}">✓ ${hits.join(' + ')}</span>`;
					} else {
						smartsBadgeHtml = `<span class="match-badge no-match" title="No side matches SMARTS pattern">✗ No match</span>`;
					}
				} else if (!isReaction) {
					smartsBadgeHtml = `<span class="match-badge ${structure.hasSmartMatch ? 'match' : 'no-match'}" title="${structure.hasSmartMatch ? 'Matches SMARTS pattern' : 'Does not match SMARTS pattern'}">${structure.hasSmartMatch ? '✓ Match' : '✗ No match'}</span>`;
				}
			}

			// Per-reaction toggle for the reaction-center highlights. Only
			// meaningful once a mapping exists — before that there's nothing
			// to highlight.
			const isMappedReaction = isReaction && structure.reactionSummary?.mapped === true;
			const showRxn = structure.showReactionCenter ?? true;
			const rxnToggleHtml = isMappedReaction
				? `<label class="card-toggle" title="Highlight broken / formed / changed bonds"><input type="checkbox" ${showRxn ? 'checked' : ''} onchange="toggleReactionCenter(${structure.timestamp}, this.checked)" />Show reaction center</label>`
				: '';

			// Per-reaction toggle for the retro-template pink wash. Only
			// meaningful when a template was actually extracted.
			const showTpl = structure.showTemplateHighlight ?? false;
			const tplToggleHtml = isReaction && structure.retroTemplate
				? `<label class="card-toggle" title="Wash the retro-template atoms/bonds in pink"><input type="checkbox" ${showTpl ? 'checked' : ''} onchange="toggleTemplateHighlight(${structure.timestamp}, this.checked)" />Highlight template</label>`
				: '';

			// Per-reaction retro-template copy button (only when a template
			// was successfully extracted).
			const retroBtnHtml = structure.retroTemplate
				? `<button class="action-btn" onclick="copyRetroTemplate(${structure.timestamp})" title="Copy retro-template (product&gt;&gt;reactants) at radius ${structure.retroTemplateRadius}">Retro</button>`
				: '';

			// "Map atoms" button — only for reactions that came in without an
			// atom-atom mapping. Clicking it runs Indigo's automap in the
			// background and rewrites the card with the mapped SMILES.
			const isUnmapped = isReaction && structure.reactionSummary && !structure.reactionSummary.mapped;
			const mapBtnHtml = isUnmapped
				? `<button class="action-btn map-atoms-btn" onclick="mapAtoms(${structure.timestamp})" title="Compute atom-atom mapping with Indigo">Map atoms</button>`
				: '';

			// Reaction-center summary line (only for reactions when we have an analysis)
			let reactionSummaryHtml = '';
			if (isReaction && structure.reactionSummary) {
				if (structure.reactionSummary.mapped) {
					const parts: string[] = [];
					if (structure.reactionSummary.broken > 0) parts.push(`🔴 ${structure.reactionSummary.broken} broken`);
					if (structure.reactionSummary.formed > 0) parts.push(`🟢 ${structure.reactionSummary.formed} formed`);
					if (structure.reactionSummary.changed > 0) parts.push(`🟠 ${structure.reactionSummary.changed} changed`);
					const summary = parts.length > 0 ? parts.join(' · ') : 'no bond changes detected';
					reactionSummaryHtml = `<div class="reaction-summary"><strong>Reaction center:</strong> ${summary}</div>`;

					if (structure.reactionSummary.mappingIssues.length > 0) {
						const mismatches = structure.reactionSummary.mappingIssues
							.filter((i): i is Extract<typeof i, { kind: 'elementMismatch' }> => i.kind === 'elementMismatch');
						const duplicates = structure.reactionSummary.mappingIssues
							.filter((i): i is Extract<typeof i, { kind: 'duplicateMapNum' }> => i.kind === 'duplicateMapNum');
						const soft = structure.reactionSummary.mappingIssues
							.filter((i): i is Extract<typeof i, { kind: 'symmetricSwap' }> => i.kind === 'symmetricSwap');
						if (mismatches.length > 0) {
							const details = mismatches
								.map(i => `<code>:${i.mapNum}</code> = ${i.reactantSymbol}→${i.productSymbol}`)
								.join(', ');
							reactionSummaryHtml += `<div class="mapping-warning">⚠️ <strong>Invalid atom mapping</strong>: ${details}. The same map number labels different elements on the two sides — the reaction center above is likely wrong.</div>`;
						}
						if (duplicates.length > 0) {
							const details = [...new Set(duplicates.map(i => i.mapNum))]
								.sort((a, b) => a - b)
								.map(n => `<code>:${n}</code>`)
								.join(', ');
							reactionSummaryHtml += `<div class="mapping-warning">⚠️ <strong>Invalid atom mapping</strong>: map number(s) ${details} label more than one atom on the same side. The mapping isn't a valid one-to-one correspondence — the reaction center above is unreliable.</div>`;
						}
						if (soft.length > 0) {
							const mapNums = [...new Set(soft.flatMap(i => i.mapNums))]
								.sort((a, b) => a - b)
								.map(n => `<code>:${n}</code>`)
								.join(', ');
							reactionSummaryHtml += `<div class="mapping-info">ℹ️ <strong>Ambiguous atom mapping</strong>: symmetric ring atoms ${mapNums} appear to have swapped map numbers between sides. The reaction center has been adjusted; re-mapping may give a cleaner template.</div>`;
						}
					}
				} else {
					reactionSummaryHtml = `<div class="reaction-summary hint"><em>Atom mapping required for reaction-center analysis (e.g. <code>[C:1]=[O:2]>>[C:1][OH:2]</code>)</em></div>`;
				}
			}

			const propertiesHtml = structure.properties ? `
				<div class="properties">
					<div class="property-row">
						<span class="property-label">MW:</span>
						<span class="property-value">${structure.properties.molecularWeight}</span>
						<span class="property-label">LogP:</span>
						<span class="property-value">${structure.properties.logP}</span>
					</div>
					<div class="property-row">
						<span class="property-label">HBD:</span>
						<span class="property-value">${structure.properties.hbondDonors}</span>
						<span class="property-label">HBA:</span>
						<span class="property-value">${structure.properties.hbondAcceptors}</span>
						<span class="property-label">RotB:</span>
						<span class="property-value">${structure.properties.rotBonds}</span>
					</div>
					<div class="property-row">
						<span class="property-label">TPSA:</span>
						<span class="property-value">${structure.properties.tpsa} Ų</span>
					</div>
				</div>
			` : '';

			const cardClass = activeSmarts !== null
				? (structure.hasSmartMatch ? 'structure-card match' : 'structure-card no-match')
				: 'structure-card';
			// Reactions are horizontally long — let them span the full grid
			// width so their renders never get squeezed into a narrow column.
			const cardClassFull = isReaction ? `${cardClass} reaction-card` : cardClass;

			return `
				<div class="${cardClassFull}" data-smiles="${this._escapeHtml(displaySmiles)}"${mappedSmiles ? ` data-mapped-smiles="${this._escapeHtml(mappedSmiles)}"` : ''} data-svg="${base64Svg}" data-timestamp="${structure.timestamp}">
					<div class="structure-header">
						<div class="smiles-stack">
							<code class="smiles-code">${this._escapeHtml(displaySmiles)}</code>
							${mappedSmiles ? `<code class="smiles-code-mapped" title="Mapped by Indigo — click to copy" onclick="copyMappedFromCard(${structure.timestamp})">mapped: ${this._escapeHtml(mappedSmiles)}</code>` : ''}
							${structure.retroTemplate ? `<code class="smiles-code-template" title="Retro-template at radius ${structure.retroTemplateRadius} — click to copy" onclick="copyRetroTemplate(${structure.timestamp})">template (r=${structure.retroTemplateRadius}): ${this._escapeHtml(structure.retroTemplate)}</code>` : ''}
						</div>
						<div class="header-actions">
							${smartsBadgeHtml}
							${rxnToggleHtml}
							${tplToggleHtml}
							<button class="action-btn" onclick="copySmilesFromCard(${structure.timestamp})" title="Copy SMILES">Copy</button>
							<button class="action-btn" onclick="saveSvgFromCard(${structure.timestamp})" title="Save as SVG">SVG</button>
							${mapBtnHtml}
							${retroBtnHtml}
							<button class="remove-btn" onclick="removeStructure(${structure.timestamp})" title="Remove">×</button>
						</div>
					</div>
					<div class="structure-image">
						<img src="data:image/svg+xml;base64,${base64Svg}" alt="Molecular Structure" />
					</div>
					${reactionSummaryHtml}
					${propertiesHtml}
				</div>
			`;
		}).join('');

		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${this._panel.webview.cspSource}; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
	<title>Structure Viewer</title>
	<style>
		body {
			padding: 16px;
			background-color: var(--vscode-editor-background);
			color: var(--vscode-editor-foreground);
			font-family: var(--vscode-font-family);
		}
		.toolbar {
			display: flex;
			gap: 8px;
			margin-bottom: 16px;
			padding-bottom: 12px;
			border-bottom: 1px solid var(--vscode-panel-border);
		}
		.toolbar button {
			background-color: var(--vscode-button-background);
			color: var(--vscode-button-foreground);
			border: none;
			padding: 6px 12px;
			cursor: pointer;
			border-radius: 2px;
			font-size: 13px;
		}
		.toolbar button:hover {
			background-color: var(--vscode-button-hoverBackground);
		}
		.structures-grid {
			display: grid;
			grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
			gap: 16px;
		}
		.reaction-card,
		.structure-card.expanded {
			grid-column: 1 / -1;
		}
		.structure-card {
			border: 1px solid var(--vscode-panel-border);
			border-radius: 4px;
			padding: 12px;
			background-color: var(--vscode-editor-background);
		}
		.structure-header {
			display: flex;
			justify-content: space-between;
			align-items: flex-start;
			gap: 8px;
			margin-bottom: 8px;
		}
		.smiles-code {
			font-family: var(--vscode-editor-font-family);
			font-size: 12px;
			color: var(--vscode-textLink-foreground);
			word-break: break-all;
			flex: 1;
		}
		.smiles-stack {
			display: flex;
			flex-direction: column;
			gap: 2px;
			flex: 1;
			min-width: 0;
		}
		.smiles-code-mapped {
			font-family: var(--vscode-editor-font-family);
			font-size: 10.5px;
			color: var(--vscode-descriptionForeground);
			opacity: 0.75;
			word-break: break-all;
			cursor: pointer;
			user-select: text;
		}
		.smiles-code-mapped:hover {
			opacity: 1;
			color: var(--vscode-textLink-foreground);
		}
		.smiles-code-template {
			/* Same size as smiles-code-mapped but tinted pink to visually
			   link the text to the template highlight color used on the
			   rendered structure. */
			font-family: var(--vscode-editor-font-family);
			font-size: 10.5px;
			color: #c0629a;
			opacity: 0.85;
			word-break: break-all;
			cursor: pointer;
			user-select: text;
		}
		.smiles-code-template:hover {
			opacity: 1;
			color: #a04478;
		}
		.header-actions {
			display: flex;
			flex-direction: column;
			gap: 4px;
			align-items: stretch;
			flex-shrink: 0;
			min-width: 130px;
		}
		.header-actions .remove-btn {
			align-self: flex-end;
		}
		.action-btn {
			background: var(--vscode-button-background);
			color: var(--vscode-button-foreground);
			border: 1px solid var(--vscode-button-border, transparent);
			font-size: 11px;
			font-weight: 500;
			cursor: pointer;
			padding: 3px 8px;
			border-radius: 3px;
		}
		.action-btn:hover {
			background: var(--vscode-button-hoverBackground);
		}
		.map-atoms-btn {
			/* Subtle accent so the primary action for unmapped reactions
			   stands out from the generic Copy / SVG buttons. */
			border-color: var(--vscode-focusBorder, var(--vscode-button-border, transparent));
		}
		.remove-btn {
			background: none;
			border: none;
			color: var(--vscode-errorForeground);
			font-size: 20px;
			cursor: pointer;
			padding: 0 8px;
			line-height: 1;
		}
		.remove-btn:hover {
			opacity: 0.7;
		}
		.structure-image {
			display: flex;
			justify-content: center;
			align-items: center;
			background-color: var(--vscode-editor-background);
			border-radius: 2px;
			padding: 8px;
			cursor: pointer;
		}
		.structure-image img {
			max-width: 100%;
			height: auto;
		}
		.structure-card.expanded .structure-image {
			/* Centered flex items can overflow past the start of the scroll area. */
			display: block;
			overflow: auto;
		}
		.structure-card.expanded .structure-image img {
			min-width: 100%;
			max-width: none;
		}
		.properties {
			margin-top: 8px;
			padding-top: 8px;
			border-top: 1px solid var(--vscode-panel-border);
			font-size: 11px;
		}
		.property-row {
			display: flex;
			gap: 8px;
			margin-bottom: 4px;
			align-items: center;
		}
		.property-label {
			color: var(--vscode-descriptionForeground);
			font-weight: 500;
		}
		.property-value {
			color: var(--vscode-editor-foreground);
			font-family: var(--vscode-editor-font-family);
		}
		.empty-state {
			text-align: center;
			padding: 48px 16px;
			color: var(--vscode-descriptionForeground);
		}
		.count-badge {
			font-size: 12px;
			color: var(--vscode-descriptionForeground);
			margin-left: auto;
		}
		/* SMARTS highlighting */
		.smarts-bar {
			display: flex;
			align-items: center;
			gap: 8px;
			padding: 6px 10px;
			margin-bottom: 12px;
			background: var(--vscode-editorInfo-background, color-mix(in srgb, var(--vscode-editor-background) 80%, #0088ff));
			border: 1px solid var(--vscode-editorInfo-border, #0088ff44);
			border-radius: 4px;
			font-size: 12px;
			flex-wrap: wrap;
		}
		.smarts-label {
			font-weight: 600;
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}
		.smarts-input {
			flex: 1;
			min-width: 160px;
			font-family: var(--vscode-editor-font-family);
			font-size: 12px;
			color: var(--vscode-input-foreground);
			background: var(--vscode-input-background);
			border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
			padding: 3px 6px;
			border-radius: 3px;
		}
		.smarts-input:focus {
			outline: 1px solid var(--vscode-focusBorder);
			outline-offset: -1px;
		}
		.smarts-apply-btn {
			background: var(--vscode-button-background);
			color: var(--vscode-button-foreground);
			border: none;
			font-size: 11px;
			cursor: pointer;
			padding: 3px 10px;
			border-radius: 2px;
			white-space: nowrap;
		}
		.smarts-apply-btn:hover {
			background: var(--vscode-button-hoverBackground);
		}
		.smarts-match-count {
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}
		.smarts-clear-btn {
			background: none;
			border: 1px solid var(--vscode-panel-border);
			color: var(--vscode-editor-foreground);
			font-size: 11px;
			cursor: pointer;
			padding: 2px 8px;
			border-radius: 2px;
			white-space: nowrap;
		}
		.smarts-clear-btn:disabled {
			opacity: 0.4;
			cursor: not-allowed;
		}
		.smarts-clear-btn:hover:not(:disabled) {
			background: var(--vscode-list-hoverBackground);
		}
		.match-badge {
			font-size: 11px;
			font-weight: 600;
			padding: 2px 7px;
			border-radius: 10px;
			white-space: nowrap;
		}
		.match-badge.match {
			background: #1a7f3c22;
			color: #1a7f3c;
			border: 1px solid #1a7f3c44;
		}
		.match-badge.no-match {
			background: #8888881a;
			color: var(--vscode-descriptionForeground);
			border: 1px solid #88888833;
		}
		.structure-card.match {
			border-color: #1a7f3c66;
		}
		.structure-card.no-match {
			opacity: 0.6;
		}
		.card-toggle {
			display: inline-flex;
			align-items: center;
			gap: 4px;
			font-size: 11px;
			color: var(--vscode-descriptionForeground);
			cursor: pointer;
			padding: 2px 6px;
			border: 1px solid var(--vscode-panel-border);
			border-radius: 3px;
			user-select: none;
			white-space: nowrap;
		}
		.card-toggle input[type="checkbox"] {
			margin: 0;
			cursor: pointer;
		}
		.reaction-summary {
			margin-top: 8px;
			padding: 6px 10px;
			font-size: 12px;
			background: var(--vscode-textBlockQuote-background, rgba(127, 127, 127, 0.08));
			border-left: 3px solid var(--vscode-textBlockQuote-border, #888);
			border-radius: 2px;
		}
		.reaction-summary.hint {
			font-size: 11px;
			color: var(--vscode-descriptionForeground);
			border-left-color: var(--vscode-descriptionForeground);
		}
		.reaction-summary code {
			font-family: var(--vscode-editor-font-family);
			font-size: 11px;
		}
		.mapping-warning {
			margin-top: 6px;
			padding: 6px 10px;
			font-size: 11px;
			background: #d1470022;
			border-left: 3px solid #d14700;
			border-radius: 2px;
			color: var(--vscode-editor-foreground);
			line-height: 1.4;
		}
		.mapping-warning code {
			font-family: var(--vscode-editor-font-family);
			background: rgba(255, 255, 255, 0.08);
			padding: 0 4px;
			border-radius: 2px;
		}
		.mapping-info {
			margin-top: 6px;
			padding: 6px 10px;
			font-size: 11px;
			background: #3b82f622;
			border-left: 3px solid #3b82f6;
			border-radius: 2px;
			color: var(--vscode-editor-foreground);
			line-height: 1.4;
		}
		.mapping-info code {
			font-family: var(--vscode-editor-font-family);
			background: rgba(255, 255, 255, 0.08);
			padding: 0 4px;
			border-radius: 2px;
		}
	</style>
</head>
<body>
	<div class="toolbar">
		<button onclick="clearAll()">Clear All</button>
		<button onclick="exportStructures()">Export All</button>
		<span class="count-badge">${this._structures.length} structure${this._structures.length !== 1 ? 's' : ''}</span>
	</div>
	<div class="smarts-bar">
		<span class="smarts-label">SMARTS:</span>
		<input
			id="smartsInput"
			class="smarts-input"
			type="text"
			value="${activeSmarts ? this._escapeHtml(activeSmarts) : ''}"
			placeholder="e.g. C(=O)N or [OH] or c1ccccc1"
			onkeydown="if (event.key === 'Enter') { event.preventDefault(); applySmarts(); }"
		/>
		<button class="smarts-apply-btn" onclick="applySmarts()">Apply</button>
		<button class="smarts-clear-btn" onclick="clearSmarts()" ${activeSmarts ? '' : 'disabled'}>Clear</button>
		${activeSmarts ? `<span class="smarts-match-count">${matchCount} / ${this._structures.length} match</span>` : ''}
	</div>
	
	${this._structures.length === 0 
		? '<div class="empty-state">No structures added yet.<br/>Click on a SMILES string and press cmd + m to add it here.</div>'
		: `<div class="structures-grid">${structuresHtml}</div>`
	}

	<script>
		const vscode = acquireVsCodeApi();

		function clearAll() {
			vscode.postMessage({ command: 'clear' });
		}

		function removeStructure(timestamp) {
			vscode.postMessage({ command: 'remove', timestamp });
		}

		function exportStructures() {
			vscode.postMessage({ command: 'export' });
		}

		function copySmilesFromCard(timestamp) {
			const card = document.querySelector(\`.structure-card[data-timestamp="\${timestamp}"]\`);
			if (card) {
				const smiles = card.dataset.smiles;
				vscode.postMessage({ command: 'copy', smiles });
			}
		}

		function copyMappedFromCard(timestamp) {
			const card = document.querySelector(\`.structure-card[data-timestamp="\${timestamp}"]\`);
			if (card && card.dataset.mappedSmiles) {
				vscode.postMessage({ command: 'copy', smiles: card.dataset.mappedSmiles });
			}
		}

		function saveSvgFromCard(timestamp) {
			const card = document.querySelector(\`.structure-card[data-timestamp="\${timestamp}"]\`);
			if (card) {
				const smiles = card.dataset.smiles;
				const svg = card.dataset.svg;
				vscode.postMessage({ command: 'saveSvg', smiles, svg });
			}
		}

		document.addEventListener('click', function(e) {
			var target = e.target;
			if (!target) { return; }
			var imageDiv = target.closest('.structure-image');
			if (!imageDiv) { return; }
			var card = imageDiv.closest('.structure-card');
			if (card) { card.classList.toggle('expanded'); }
		});

		function setSmarts() {
			vscode.postMessage({ command: 'setSmarts' });
		}

		function applySmarts() {
			const input = document.getElementById('smartsInput');
			const pattern = input ? input.value : '';
			vscode.postMessage({ command: 'applySmarts', pattern });
		}

		function clearSmarts() {
			const input = document.getElementById('smartsInput');
			if (input) { input.value = ''; }
			vscode.postMessage({ command: 'clearSmarts' });
		}

		function toggleReactionCenter(timestamp, enabled) {
			vscode.postMessage({ command: 'toggleReactionCenter', timestamp, enabled });
		}

		function copyRetroTemplate(timestamp) {
			vscode.postMessage({ command: 'copyRetroTemplate', timestamp });
		}

		function toggleTemplateHighlight(timestamp, enabled) {
			vscode.postMessage({ command: 'toggleTemplateHighlight', timestamp, enabled });
		}

		function mapAtoms(timestamp) {
			vscode.postMessage({ command: 'mapAtoms', timestamp });
		}
	</script>
</body>
</html>`;
	}

	private _escapeHtml(text: string): string {
		return text
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#039;');
	}

	private async _promptForSmarts(): Promise<void> {
		const current = this._smartsState?.pattern ?? '';
		const input = await vscode.window.showInputBox({
			title: 'SMARTS Substructure Filter',
			prompt: 'Enter a SMARTS pattern to highlight matching substructures (leave empty to clear)',
			value: current,
			placeHolder: 'e.g. c1ccccc1 or [OH] or C(=O)N',
		});

		if (input === undefined) {
			// User cancelled
			return;
		}

		if (this._smartsState) {
			this._smartsState.pattern = input.trim() || null;
		}
	}

	private async _exportStructures() {
		if (this._structures.length === 0) {
			vscode.window.showInformationMessage('No structures to export');
			return;
		}

		const content = this._structures.map(s => s.smiles).join('\n');
		const doc = await vscode.workspace.openTextDocument({
			content,
			language: 'plaintext'
		});
		await vscode.window.showTextDocument(doc);
	}

	private async _saveSvg(smiles: string, base64Svg: string) {
		// Create a safe filename from SMILES (limit length and remove invalid chars)
		const safeSmiles = smiles.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 50);
		const defaultFilename = `structure_${safeSmiles}.svg`;

		const uri = await vscode.window.showSaveDialog({
			defaultUri: vscode.Uri.file(defaultFilename),
			filters: {
				'SVG Images': ['svg']
			}
		});

		if (uri) {
			const svgContent = Buffer.from(base64Svg, 'base64').toString('utf-8');
			await vscode.workspace.fs.writeFile(uri, Buffer.from(svgContent, 'utf-8'));
			vscode.window.showInformationMessage(`SVG saved to ${uri.fsPath}`);
		}
	}

	public dispose() {
		StructurePanelProvider.currentPanel = undefined;

		// Clean up our resources
		this._panel.dispose();

		while (this._disposables.length) {
			const disposable = this._disposables.pop();
			if (disposable) {
				disposable.dispose();
			}
		}
	}
}
