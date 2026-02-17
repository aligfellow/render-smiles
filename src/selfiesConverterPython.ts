import * as child_process from 'child_process';
import * as util from 'util';

const execFile = util.promisify(child_process.execFile);

/**
 * Check if a string appears to be a SELFIES notation
 * SELFIES strings consist of tokens in square brackets like [C][C][O]
 */
export function isSelfies(text: string): boolean {
	// SELFIES must start with [ and contain multiple bracketed tokens
	if (!text.startsWith('[') || !text.includes(']')) {
		return false;
	}
	
	// Check if it matches SELFIES pattern: consecutive [token] blocks
	const selfiesPattern = /^(\[[^\]]+\])+$/;
	return selfiesPattern.test(text);
}

/**
 * Convert SELFIES string to SMILES using Python selfies library
 * @param selfiesStr The SELFIES string to convert
 * @returns SMILES string or null if conversion fails
 */
export async function selfiestoSmiles(selfiesStr: string): Promise<string | null> {
	try {
		// Use Python to decode SELFIES (official library)
		const { stdout } = await execFile('python3', [
			'-c',
			`import selfies as sf; print(sf.decoder('${selfiesStr.replace(/'/g, "\\'")}'), end='')`
		]);
		
		return stdout.trim() || null;
	} catch (error) {
		// Python not available or selfies not installed, return null
		return null;
	}
}

/**
 * Convert SMILES string to SELFIES using Python selfies library
 * @param smilesStr The SMILES string to convert
 * @returns SELFIES string or null if conversion fails
 */
export async function smilesToSelfies(smilesStr: string): Promise<string | null> {
	try {
		const { stdout } = await execFile('python3', [
			'-c',
			`import selfies as sf; print(sf.encoder('${smilesStr.replace(/'/g, "\\'")}'), end='')`
		]);
		
		return stdout.trim() || null;
	} catch (error) {
		return null;
	}
}

/**
 * Check if Python and selfies library are available
 */
export async function checkPythonSelfies(): Promise<boolean> {
	try {
		await execFile('python3', ['-c', 'import selfies']);
		return true;
	} catch (error) {
		return false;
	}
}
