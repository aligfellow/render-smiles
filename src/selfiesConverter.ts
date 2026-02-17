import { encoder, decoder } from '@milicazm/selfies-js';

/**
 * Check if a string appears to be a SELFIES notation
 * SELFIES strings consist of tokens in square brackets like [C][C][O]
 */
export function isSelfies(text: string): boolean {
	// SELFIES must start with [ and contain multiple bracketed tokens
	// Minimum valid SELFIES is something like [C] or [N]
	if (!text.startsWith('[') || !text.includes(']')) {
		return false;
	}
	
	// Check if it matches SELFIES pattern: consecutive [token] blocks
	// SELFIES tokens can contain letters, numbers, special chars including backslashes
	// Support multi-component SELFIES with dots (e.g., salts: [Cl].[C][C])
	// Allow any characters inside brackets except closing bracket
	const selfiesPattern = /^(\[[^\]]+\])+(\.(\[[^\]]+\])+)*$/;
	return selfiesPattern.test(text);
}

/**
 * Convert SELFIES string to SMILES
 * @param selfiesStr The SELFIES string to convert
 * @returns SMILES string or null if conversion fails
 */
export function selfiestoSmiles(selfiesStr: string): string | null {
	// Normalize escaped backslashes: convert \\ to \ for stereochemistry tokens
	// When SELFIES strings are in text files, backslashes are escaped as \\
	// but the decoder expects single backslashes
	const normalizedSelfies = selfiesStr.replace(/\\\\/g, '\\');
	
	try {
		const smiles = decoder(normalizedSelfies);
		return smiles || null;
	} catch (error: any) {
		return null;
	}
}

/**
 * Convert SMILES string to SELFIES
 * @param smilesStr The SMILES string to convert
 * @returns SELFIES string or null if conversion fails
 */
export function smilesToSelfies(smilesStr: string): string | null {
	try {
		const selfiesStr = encoder(smilesStr);
		return selfiesStr || null;
	} catch (error) {
		return null;
	}
}
