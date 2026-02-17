declare module '@milicazm/selfies-js' {
    export function encoder(smiles: string, options?: any): string;
    export function decoder(selfies: string, options?: any): string;
}
