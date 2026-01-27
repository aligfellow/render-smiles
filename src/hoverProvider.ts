import * as vscode from 'vscode';
import { MoleculeRenderer } from './moleculeRenderer';

export class SmilesHoverProvider implements vscode.HoverProvider {
	private moleculeRenderer: MoleculeRenderer;

	constructor() {
		this.moleculeRenderer = new MoleculeRenderer();
	}

	public async provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken
	): Promise<vscode.Hover | null> {
		// Get the full line and extract SMILES from it
		const line = document.lineAt(position.line);
		const lineText = line.text;
		
		// First try the standard word range detection (includes > for reactions)
		let wordRange = document.getWordRangeAtPosition(position, /[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>]+/);
		
		// If that doesn't work, try to find SMILES string manually on the line
		if (!wordRange) {
			// Find SMILES pattern that might be at the cursor position (includes > for reactions)
			const smilesRegex = /[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>]+/g;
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

		const word = document.getText(wordRange);
		
		// Basic SMILES pattern detection
		if (!this.looksLikeSmiles(word)) {
			return null;
		}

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
			markdown.appendMarkdown(`**SMILES**: \`${word}\`\n\n`);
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
