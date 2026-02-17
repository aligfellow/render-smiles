# Change Log

All notable changes to the "smiles-renderer" extension will be documented in this file.

## [0.0.7] - 2026-02-16

### Fixed
- **Keyboard Shortcut**: Changed to Cmd+Option+V (Mac) / Ctrl+Alt+V (Windows/Linux) to avoid conflicts with system shortcuts
- **Structure Viewer**: Fixed issue where Cmd shortcut wouldn't open the viewer panel automatically

## [0.0.6] - 2026-02-16

### Added
- **SELFIES Support**: Full support for SELFIES (SELF-referencIng Embedded Strings) notation
  - Automatic SELFIES detection in hover tooltips and Structure Viewer
  - Conversion to SMILES for visualization using @milicazm/selfies-js v2.0.1
  - Multi-component SELFIES with dot notation (e.g., `[Cl].[C][C][O]`)
  - Stereochemistry support with backslash normalization
  - Dual notation display in hover (shows both SELFIES and SMILES)
  
- **Physicochemical Properties**: Automated property calculations for all molecules
  - Molecular Weight (MW) in g/mol
  - Partition Coefficient (LogP) for lipophilicity
  - Hydrogen Bond Donors (HBD)
  - Hydrogen Bond Acceptors (HBA)
  - Rotatable Bonds (RotB)
  - Topological Polar Surface Area (TPSA) in Ų
  - Properties displayed on each structure card in the Structure Viewer
  
- **Interactive Actions**: New action buttons for each structure card
  - **Copy SMILES**: Copy molecular SMILES to clipboard with one click
  - **Save as SVG**: Export individual structures as SVG files with file picker dialog
  - Individual **Remove** (×) button for each structure
  
- **Multi-Component Molecule Support**: Full support for salts and mixtures with dot notation (e.g., `[Na+].[Cl-]`, `Cl.NNCCc1ccccc1`)

- **Structure Viewer Enhancements**:
  - Keyboard shortcut (Cmd+Option+V on Mac / Ctrl+Alt+V on Windows/Linux) to add SMILES/SELFIES from cursor position
  - Grid layout for viewing multiple structures with properties
  - "Clear All" button to remove all structures at once
  - "Export All" button to save all SMILES to a text file
  - Visual badge showing structure count in panel title

### Changed
- **Optimized property calculations**: Using RDKit molecular descriptors API with proper field mappings
- **Improved SMILES/SELFIES detection**: Enhanced regex patterns to support brackets, stereochemistry, and special characters
- **Better error handling**: Silent failures for invalid inputs to maintain smooth user experience


### Technical
- Added dependency: @milicazm/selfies-js v2.0.1
- Added StructurePanelProvider with webview-based UI
- Implemented duplicate detection (no duplicate SMILES in viewer)
- Content Security Policy for webview security
- Retains panel state when hidden
- Shared MoleculeRenderer instance for improved performance
- Property calculation using `get_descriptors()` from RDKit.js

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
