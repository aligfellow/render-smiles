import * as vscode from 'vscode';
import { SmilesHoverProvider } from './hoverProvider';
import { StructurePanelProvider } from './structurePanel';
import { MoleculeRenderer } from './moleculeRenderer';
import { SmartsState } from './smartsState';
import { isSelfies, selfiestoSmiles } from './selfiesConverter';

export function activate(context: vscode.ExtensionContext) {
	// Create shared molecule renderer instance for better performance
	const moleculeRenderer = new MoleculeRenderer();

	// Shared SMARTS filter state
	const smartsState = new SmartsState();

	// Status bar item to show the active SMARTS pattern
	const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	statusBarItem.command = 'smiles-renderer.setSmartsFilter';
	statusBarItem.tooltip = 'SMARTS substructure filter (click to change)';

	function updateStatusBar() {
		if (smartsState.pattern) {
			statusBarItem.text = `$(search) SMARTS: ${smartsState.pattern}`;
			statusBarItem.show();
		} else {
			statusBarItem.hide();
		}
	}

	smartsState.onDidChangePattern(updateStatusBar, null, context.subscriptions);
	updateStatusBar();

	// Register hover provider for all file types
	const hoverProvider = vscode.languages.registerHoverProvider(
		{ scheme: '*', pattern: '**' },
		new SmilesHoverProvider(moleculeRenderer, smartsState)
	);

	// Register command to open structure viewer panel
	const openViewerCommand = vscode.commands.registerCommand(
		'smiles-renderer.openStructureViewer',
		() => {
			StructurePanelProvider.createOrShow(context.extensionUri, moleculeRenderer, smartsState);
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
			StructurePanelProvider.createOrShow(context.extensionUri, moleculeRenderer, smartsState);
			await StructurePanelProvider.addStructure(text);
		}
	);

	// Register command to set a SMARTS substructure filter
	const setSmartsCommand = vscode.commands.registerCommand(
		'smiles-renderer.setSmartsFilter',
		async () => {
			const current = smartsState.pattern ?? '';
			const input = await vscode.window.showInputBox({
				title: 'SMARTS Substructure Filter',
				prompt: 'Enter a SMARTS pattern to highlight matching substructures in hover and Structure Viewer (leave empty to clear)',
				value: current,
				placeHolder: 'e.g. c1ccccc1 or [OH] or C(=O)N',
			});

			if (input === undefined) {
				return; // cancelled
			}

			smartsState.pattern = input.trim() || null;

			if (smartsState.pattern) {
				vscode.window.showInformationMessage(`SMARTS filter set: ${smartsState.pattern}`);
			} else {
				vscode.window.showInformationMessage('SMARTS filter cleared');
			}
		}
	);

	context.subscriptions.push(hoverProvider, openViewerCommand, addToViewerCommand, setSmartsCommand, statusBarItem, smartsState);
}

export function deactivate() {}
