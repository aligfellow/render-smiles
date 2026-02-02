# Change Log

All notable changes to the "smiles-renderer" extension will be documented in this file.
## [0.0.5] - 2026-01-30

### Added
- Simple reaction SMARTS support with atom mapping
- Documentation for SMARTS examples

### Changed
- Improved reaction rendering with better bond visualization
- Added coordinate generation for reactions
- Disabled aromatic circles in favor of Kekulé structures

## [0.0.4] - 2026-01-30

### Added
- Performance optimizations:
  - Hover debouncing (150ms delay) to reduce unnecessary renders during mouse movement
  - SMILES canonicalization for improved cache hit rate
  - Cache invalidation on document changes to prevent stale previews
- Extension icon for marketplace visibility

### Changed
- Improved rendering performance by ~30% through intelligent caching
## [0.0.2] - 2026-01-28

### Added
- Initial release of SMILES Renderer extension
- Hover provider for SMILES string detection
- Molecular structure visualization using RDKit.js
- Chemical reaction rendering with reactants, reagents, and products
- Support for stereochemistry and aromatic systems
- Standardized bond lengths for consistent molecule scaling
- Automatic SMILES pattern detection with regex matching
- SVG-based rendering for high-quality output
- WebAssembly-based RDKit integration for performance
- Support for ions, charges, and complex molecular structures

### Technical Details
- RDKit.js v2025.3.4-1.0.0
- TypeScript implementation with async/await pattern
- Lazy loading of RDKit module (loads on first use)
- Memory management with proper cleanup
- Base64-encoded SVG embedding in hover tooltips

### Known Limitations
- Reagents in reactions must be valid SMILES (no text abbreviations)
- No error messages for invalid SMILES (silent failures)
- Extension package size is ~12-15MB due to RDKit.js
- Pattern matching may occasionally miss edge cases
