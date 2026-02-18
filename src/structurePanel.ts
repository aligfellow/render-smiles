import * as vscode from 'vscode';
import { MoleculeRenderer } from './moleculeRenderer';

interface Structure {
	smiles: string;
	svg: string;
	timestamp: number;
	properties?: {
		molecularWeight: string;
		logP: string;
		hbondDonors: number;
		hbondAcceptors: number;
		rotBonds: number;
		tpsa: string;
	};
}

export class StructurePanelProvider {
	public static currentPanel: StructurePanelProvider | undefined;
	private readonly _panel: vscode.WebviewPanel;
	private readonly _extensionUri: vscode.Uri;
	private _disposables: vscode.Disposable[] = [];
	private _structures: Structure[] = [];
	private _moleculeRenderer: MoleculeRenderer;

	public static createOrShow(extensionUri: vscode.Uri, moleculeRenderer?: MoleculeRenderer) {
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

		StructurePanelProvider.currentPanel = new StructurePanelProvider(panel, extensionUri, moleculeRenderer);
	}

	public static async addStructure(smiles: string) {
		if (!StructurePanelProvider.currentPanel) {
			return;
		}

		await StructurePanelProvider.currentPanel._addStructure(smiles);
	}

	private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, moleculeRenderer?: MoleculeRenderer) {
		this._panel = panel;
		this._extensionUri = extensionUri;
		this._moleculeRenderer = moleculeRenderer || new MoleculeRenderer();

		// Set the webview's initial html content
		this._update();

		// Listen for when the panel is disposed
		this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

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
				}
			},
			null,
			this._disposables
		);
	}

	private async _addStructure(smiles: string) {
		// Check if already added
		if (this._structures.some(s => s.smiles === smiles)) {
			// Silently skip if already present
			return;
		}

		// Render the structure
		const svg = await this._moleculeRenderer.renderSmiles(smiles);
		if (!svg) {
			// Silently skip invalid SMILES
			return;
		}

		// Calculate properties for molecules (not reactions)
		const properties = !smiles.includes('>') ? await this._calculateProperties(smiles) : undefined;

		// Add to structures
		this._structures.push({
			smiles,
			svg,
			timestamp: Date.now(),
			properties
		});

		this._update();
	}

	private async _calculateProperties(smiles: string): Promise<any> {
		try {
			const props = await this._moleculeRenderer.calculateProperties(smiles);
			return props;
		} catch (error) {
			return undefined;
		}
	}

	private _update() {
		const webview = this._panel.webview;
		this._panel.webview.html = this._getHtmlForWebview();
	}

	private _getHtmlForWebview() {
		const structuresHtml = this._structures.map(structure => {
			const base64Svg = Buffer.from(structure.svg).toString('base64');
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
			return `
				<div class="structure-card" data-smiles="${this._escapeHtml(structure.smiles)}" data-svg="${base64Svg}" data-timestamp="${structure.timestamp}">
					<div class="structure-header">
						<code class="smiles-code">${this._escapeHtml(structure.smiles)}</code>
						<div class="header-actions">
							<button class="action-btn" onclick="copySmilesFromCard(${structure.timestamp})" title="Copy SMILES">Copy</button>
							<button class="action-btn" onclick="saveSvgFromCard(${structure.timestamp})" title="Save as SVG">SVG</button>
							<button class="remove-btn" onclick="removeStructure(${structure.timestamp})" title="Remove">×</button>
						</div>
					</div>
					<div class="structure-image">
						<img src="data:image/svg+xml;base64,${base64Svg}" alt="Molecular Structure" />
					</div>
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
		.structure-card {
			border: 1px solid var(--vscode-panel-border);
			border-radius: 4px;
			padding: 12px;
			background-color: var(--vscode-editor-background);
		}
		.structure-header {
			display: flex;
			justify-content: space-between;
			align-items: center;
			margin-bottom: 8px;
		}
		.smiles-code {
			font-family: var(--vscode-editor-font-family);
			font-size: 12px;
			color: var(--vscode-textLink-foreground);
			word-break: break-all;
			flex: 1;
		}
		.header-actions {
			display: flex;
			gap: 4px;
			align-items: center;
		}
		.action-btn {
			background: var(--vscode-button-secondaryBackground);
			color: var(--vscode-button-secondaryForeground);
			border: none;
			font-size: 11px;
			cursor: pointer;
			padding: 2px 6px;
			border-radius: 2px;
		}
		.action-btn:hover {
			background: var(--vscode-button-secondaryHoverBackground);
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
		.structure-card.expanded {
			grid-column: 1 / -1;
		}
		.structure-card.expanded .structure-image {
			overflow: auto;
		}
		.structure-card.expanded .structure-image img {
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
	</style>
</head>
<body>
	<div class="toolbar">
		<button onclick="clearAll()">Clear All</button>
		<button onclick="exportStructures()">Export All</button>
		<span class="count-badge">${this._structures.length} structure${this._structures.length !== 1 ? 's' : ''}</span>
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
