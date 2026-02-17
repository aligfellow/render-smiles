import * as vscode from 'vscode';
import { MoleculeRenderer } from './moleculeRenderer';
import { isSelfies, selfiestoSmiles } from './selfiesConverter';

export class SmilesHoverProvider implements vscode.HoverProvider {
	private moleculeRenderer: MoleculeRenderer;
	private lastHoverTime: number = 0;
	private readonly DEBOUNCE_MS = 150;

	constructor(moleculeRenderer?: MoleculeRenderer) {
		this.moleculeRenderer = moleculeRenderer || new MoleculeRenderer();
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
			const svgData = await this.moleculeRenderer.renderSmiles(word);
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
			markdown.appendMarkdown(`![Molecular Structure](data:image/svg+xml;base64,${base64Svg})`);;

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
