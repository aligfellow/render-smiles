import * as vscode from 'vscode';
import { MoleculeRenderer } from './moleculeRenderer';
import { SmartsState } from './smartsState';
import { isSelfies, selfiestoSmiles } from './selfiesConverter';
import { extractRetroTemplate, canonicalizeMapNums } from './templateExtractor';
import { hasHardMappingIssues } from './reactionAnalyzer';

export class SmilesHoverProvider implements vscode.HoverProvider {
	private moleculeRenderer: MoleculeRenderer;
	private smartsState: SmartsState | undefined;
	private lastHoverTime: number = 0;
	private readonly DEBOUNCE_MS = 150;

	constructor(moleculeRenderer?: MoleculeRenderer, smartsState?: SmartsState) {
		this.moleculeRenderer = moleculeRenderer || new MoleculeRenderer();
		this.smartsState = smartsState;
	}

	public async provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken
	): Promise<vscode.Hover | null> {
		// Get the full line and extract SMILES from it
		const line = document.lineAt(position.line);
		const lineText = line.text;
		
		// First try the standard word range detection (includes > for reactions and SELFIES brackets)
		let wordRange = document.getWordRangeAtPosition(position, /[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>_]+/);
		
		// If that doesn't work, try to find SMILES/SELFIES string manually on the line
		if (!wordRange) {
			// Find SMILES/SELFIES pattern that might be at the cursor position
			const smilesRegex = /[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>_]+/g;
			let match;
			while ((match = smilesRegex.exec(lineText)) !== null) {
				const start = match.index;
				const end = start + match[0].length;
				if (position.character >= start && position.character <= end) {
					wordRange = new vscode.Range(
						new vscode.Position(position.line, start),
						new vscode.Position(position.line, end)
					);
					break;
				}
			}
		}
		
		if (!wordRange) {
			return null;
		}

		let word = document.getText(wordRange);
		let originalWord = word;
		let isSelfiesNotation = false;
		
		// Check if this will fail from a '.' at the start or end of the word.
		// If so, trim the '.' and continue.
		if (word.startsWith('.') || word.endsWith('.')) {
			word = word.replace(/^\.+|\.+$/g, '');
			if (word.length === 0) {
				return null;
			}
		}

		// Check if it's SELFIES and convert to SMILES
		if (isSelfies(word)) {
			const smiles = selfiestoSmiles(word);
			if (!smiles) {
				return null;
			}
			word = smiles;
			isSelfiesNotation = true;
		} else if (!this.looksLikeSmiles(word)) {
			// If not SELFIES and doesn't look like SMILES, skip
			return null;
		}

		// Debouncing: prevent rapid re-renders during mouse movement
		const now = Date.now();
		if (now - this.lastHoverTime < this.DEBOUNCE_MS) {
			return null;
		}
		this.lastHoverTime = now;

		try {
			const activeSmarts = this.smartsState?.pattern ?? null;
			const isReaction = word.includes('>');
			let svgData: string | null;
			let hasMatch: boolean | undefined;
			let reactionSmartsSides: { reactant: boolean; agent: boolean; product: boolean } | null = null;
			let reactionAnalysis: import('./reactionAnalyzer').ReactionCenter | null = null;
			let reactionParsed: import('./reactionAnalyzer').ParsedReaction | null = null;
			let reactionMapped = false;

			if (isReaction) {
				const result = await this.moleculeRenderer.renderMappedReaction(word, {
					smartsHighlight: activeSmarts,
				});
				svgData = result.svg;
				reactionAnalysis = result.analysis;
				reactionParsed = result.parsed;
				reactionMapped = result.isMapped;
				if (activeSmarts) {
					const m = await this.moleculeRenderer.matchSmartsAgainstReaction(word, activeSmarts);
					if (m.smartsValid) {
						reactionSmartsSides = { reactant: m.reactantMatch, agent: m.agentMatch, product: m.productMatch };
						hasMatch = m.hasMatch;
					}
				}
			} else if (activeSmarts) {
				const result = await this.moleculeRenderer.renderSmilesWithHighlight(word, activeSmarts);
				svgData = result.svg;
				hasMatch = result.hasMatch;
			} else {
				svgData = await this.moleculeRenderer.renderSmiles(word);
			}

			if (!svgData) {
				return null;
			}

			// Create markdown with embedded SVG
			const markdown = new vscode.MarkdownString();
			markdown.isTrusted = true;
			markdown.supportHtml = true;
			
			// Embed SVG as base64 data URL
			const base64Svg = Buffer.from(svgData).toString('base64');
			if (isSelfiesNotation) {
				markdown.appendMarkdown(`**SELFIES**: \`${originalWord}\`\n\n`);
				markdown.appendMarkdown(`**SMILES**: \`${word}\`\n\n`);
			} else {
				markdown.appendMarkdown(`**SMILES**: \`${word}\`\n\n`);
			}
			if (activeSmarts !== null && !isReaction && hasMatch !== undefined) {
				const matchLabel = hasMatch ? '✓ Match' : '✗ No match';
				markdown.appendMarkdown(`**SMARTS** \`${activeSmarts}\`: ${matchLabel}\n\n`);
			}
			if (activeSmarts !== null && isReaction && reactionSmartsSides) {
				const hits: string[] = [];
				if (reactionSmartsSides.reactant) { hits.push('reactant'); }
				if (reactionSmartsSides.agent) { hits.push('agent'); }
				if (reactionSmartsSides.product) { hits.push('product'); }
				const matchLabel = hits.length > 0 ? `✓ ${hits.join(' + ')}` : '✗ No match';
				markdown.appendMarkdown(`**SMARTS** \`${activeSmarts}\`: ${matchLabel}\n\n`);
			}
			if (isReaction) {
				if (reactionMapped && reactionAnalysis) {
					const counts = { broken: 0, formed: 0, changed: 0 };
					for (const bc of reactionAnalysis.bondChanges) {
						// Skip bookkeeping bonds entirely within a departing/arriving
						// leaving group — chemists count the anchor bond, not the
						// internal skeleton of the fragment (e.g., Boc's 6 internal
						// bonds are not what a synthesist means by "broken").
							if (bc.internal || bc.masked) { continue; }
						counts[bc.kind]++;
					}
					const parts: string[] = [];
					if (counts.broken > 0) {
						parts.push(`🔴 ${counts.broken} broken`);
					}
					if (counts.formed > 0) {
						parts.push(`🟢 ${counts.formed} formed`);
					}
					if (counts.changed > 0) {
						parts.push(`🟠 ${counts.changed} changed`);
					}
					const summary = parts.length > 0 ? parts.join(' · ') : 'no bond changes detected';
					markdown.appendMarkdown(`**Reaction center**: ${summary}\n\n`);

					if (reactionAnalysis.mappingIssues.length > 0) {
						const mismatches = reactionAnalysis.mappingIssues.filter(
							(i): i is import('./reactionAnalyzer').ElementMismatchIssue =>
								i.kind === 'elementMismatch'
						);
						const duplicates = reactionAnalysis.mappingIssues.filter(
							(i): i is import('./reactionAnalyzer').DuplicateMapNumIssue =>
								i.kind === 'duplicateMapNum'
						);
						const soft = reactionAnalysis.mappingIssues.filter(
							(i): i is import('./reactionAnalyzer').SymmetricSwapIssue =>
								i.kind === 'symmetricSwap'
						);
						if (mismatches.length > 0) {
							const details = mismatches
								.map(i => `\`:${i.mapNum}\` = ${i.reactantSymbol}→${i.productSymbol}`)
								.join(', ');
							markdown.appendMarkdown(
								`⚠️ **Invalid atom mapping**: ${details}. ` +
								`The same map number labels different elements on the two sides, ` +
								`so the reaction center above is likely wrong.\n\n`
							);
						}
						if (duplicates.length > 0) {
							const details = [...new Set(duplicates.map(i => i.mapNum))]
								.sort((a, b) => a - b)
								.map(n => `\`:${n}\``)
								.join(', ');
							markdown.appendMarkdown(
								`⚠️ **Invalid atom mapping**: map number(s) ${details} label ` +
								`more than one atom on the same side. The mapping isn't a valid ` +
								`one-to-one correspondence, so the reaction center above is unreliable.\n\n`
							);
						}
						if (soft.length > 0) {
							const mapNums = [...new Set(soft.flatMap(i => i.mapNums))]
								.sort((a, b) => a - b)
								.map(n => `\`:${n}\``)
								.join(', ');
							markdown.appendMarkdown(
								`ℹ️ **Ambiguous atom mapping**: symmetric ring atoms ${mapNums} ` +
								`appear to have swapped map numbers between sides. The reaction ` +
								`center has been adjusted; re-mapping may give a cleaner template.\n\n`
							);
						}
					}

					// Retro-template extraction (only meaningful when a reaction
					// center was actually detected). The radius is user-configurable.
					if (
						reactionParsed &&
						(reactionAnalysis.reactingAtomMapNums.size > 0 ||
							reactionAnalysis.leavingGroupMapNums.size > 0) &&
						!hasHardMappingIssues(reactionAnalysis.mappingIssues)
					) {
						const config = vscode.workspace.getConfiguration('smilesRenderer');
						const radius = config.get<number>('retroTemplateRadius', 1);
						const canonicalize = config.get<boolean>('canonicalizeTemplate', true);
						const style = config.get<'simple' | 'rdchiral'>('templateStyle', 'rdchiral');
						const analysis = reactionAnalysis;
						let promotedMapNums: Set<number> | undefined;
						let extraReactantSeedIdxs: Set<number>[] | undefined;
						let extraProductSeedIdxs: Set<number>[] | undefined;
						if (style === 'rdchiral') {
							const expanded = await this.moleculeRenderer.expandReactingAtomsForTemplate(
								reactionParsed,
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
						const tmpl = extractRetroTemplate(reactionParsed, analysis, {
							radius,
							style,
							promotedMapNums,
							extraReactantSeedIdxs,
							extraProductSeedIdxs,
						});
						if (tmpl) {
							const smarts = canonicalize ? canonicalizeMapNums(tmpl.retroSmarts) : tmpl.retroSmarts;
							markdown.appendMarkdown(
								`**Retro-template** (r=${tmpl.radius}): \`${smarts}\`\n\n`
							);
						}
					}
				} else {
					markdown.appendMarkdown(
						`_Atom mapping required for reaction-center analysis (e.g. \`[C:1]=[O:2]>>[C:1][OH:2]\`)_\n\n`
					);
				}
			}
			markdown.appendMarkdown(`![Molecular Structure](data:image/svg+xml;base64,${base64Svg})`);

			return new vscode.Hover(markdown, wordRange);
		} catch (error) {
			// If rendering fails, the string is probably not a valid SMILES
			return null;
		}
	}

	private looksLikeSmiles(text: string): boolean {
		// Basic heuristic: contains common SMILES elements and syntax
		const smilesPattern = /^[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>]+$/;
		
		// Minimum length check
		if (text.length < 1) {
			return false;
		}
		
		// Should match SMILES pattern
		if (!smilesPattern.test(text)) {
			return false;
		}

		// Should contain at least one letter (element symbol)
		if (!/[A-Za-z]/.test(text)) {
			return false;
		}

		return true;
	}
}
