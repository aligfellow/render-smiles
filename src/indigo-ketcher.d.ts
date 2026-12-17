// Ambient type shim for indigo-ketcher (which ships without types).
// The real API surface we depend on is asserted in src/indigoService.ts.
declare module 'indigo-ketcher' {
	const factory: () => Promise<unknown>;
	export default factory;
}
