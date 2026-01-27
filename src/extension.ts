import * as vscode from 'vscode';
import { SmilesHoverProvider } from './hoverProvider';

export function activate(context: vscode.ExtensionContext) {
	console.log('SMILES Renderer extension is now active');

	// Register hover provider for all file types
	const hoverProvider = vscode.languages.registerHoverProvider(
		{ scheme: '*', pattern: '**' },
		new SmilesHoverProvider()
	);

	context.subscriptions.push(hoverProvider);
}

export function deactivate() {}
