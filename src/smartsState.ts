import * as vscode from 'vscode';

/**
 * Holds the currently active SMARTS filter pattern and notifies listeners on change.
 */
export class SmartsState {
	private _pattern: string | null = null;
	private _onDidChangePattern = new vscode.EventEmitter<string | null>();
	public readonly onDidChangePattern = this._onDidChangePattern.event;

	get pattern(): string | null {
		return this._pattern;
	}

	set pattern(value: string | null) {
		this._pattern = value;
		this._onDidChangePattern.fire(value);
	}

	dispose() {
		this._onDidChangePattern.dispose();
	}
}
