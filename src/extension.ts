import * as vscode from 'vscode';
import { SmilesHoverProvider } from './hoverProvider';
import { StructurePanelProvider } from './structurePanel';
import { MoleculeRenderer } from './moleculeRenderer';
import { isSelfies, selfiestoSmiles } from './selfiesConverter';

export function activate(context: vscode.ExtensionContext) {
	// Create shared molecule renderer instance for better performance
	const moleculeRenderer = new MoleculeRenderer();

	// Register hover provider for all file types
	const hoverProvider = vscode.languages.registerHoverProvider(
		{ scheme: '*', pattern: '**' },
		new SmilesHoverProvider(moleculeRenderer)
	);

	// Register command to open structure viewer panel
	const openViewerCommand = vscode.commands.registerCommand(
		'smiles-renderer.openStructureViewer',
		() => {
			StructurePanelProvider.createOrShow(context.extensionUri, moleculeRenderer);
		}
	);

	// Register command to add SMILES to viewer
	const addToViewerCommand = vscode.commands.registerCommand(
		'smiles-renderer.addToViewer',
		async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				return;
			}

			// Get the current selection or word at cursor
			let text = editor.document.getText(editor.selection);
			if (!text) {
				const wordRange = editor.document.getWordRangeAtPosition(
					editor.selection.active,
					/[A-Za-z0-9@\[\]\(\)=#\+\-\\\/\.\:\*%>~_]+/
				);
				if (wordRange) {
					text = editor.document.getText(wordRange);
				}
			}

			if (!text) {
				vscode.window.showErrorMessage('No SMILES or SELFIES string selected');
				return;
			}

			// Trim leading/trailing dots (from punctuation or text artifacts)
			if (text.startsWith('.') || text.endsWith('.')) {
				text = text.replace(/^\.+|\.+$/g, '');
				if (text.length === 0) {
					vscode.window.showErrorMessage('No SMILES or SELFIES string selected');
					return;
				}
			}

			// Convert SELFIES to SMILES if needed
			if (isSelfies(text)) {
				const smiles = selfiestoSmiles(text);
				if (!smiles) {
					vscode.window.showErrorMessage('Invalid SELFIES string');
					return;
				}
				text = smiles;
			}

			// Add structure to panel
			StructurePanelProvider.createOrShow(context.extensionUri, moleculeRenderer);
			await StructurePanelProvider.addStructure(text);
		}
	);

	context.subscriptions.push(hoverProvider, openViewerCommand, addToViewerCommand);
}

export function deactivate() {}
