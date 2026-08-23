# Change Log

All notable changes to the "smiles-renderer" extension will be documented in this file.

## [0.1.0] - 2026-08-15

### Added
- **Atom-Mapped Reaction Analysis**: Detect and visualize reaction centers in mapped reaction SMILES
  - Colored highlights in reactant and product panels: 🔴 broken bonds (red), 🟢 formed bonds (green), 🟠 order-changed bonds (orange)
  - Chemically meaningful bond-change summary in hover (e.g., "🔴 1 broken · 🟢 2 formed") that ignores bookkeeping bonds inside intact leaving/arriving groups, so Boc-style deprotections report a single anchor bond rather than an inflated count
  - Mapping-consistency validation with clear messages when atom-map numbers link atoms of different elements, or when a degenerate mapping reuses one map number for multiple atoms on the same side
  - Element-aware detection of substitutions where a mapped atom swaps an unmapped neighbor of the same bond order but different element (e.g. tosylate displacement C–OTs → C–N)
  - Symmetric-atom mapping-ambiguity detection: when equivalent ring atoms have their map numbers swapped between sides (a common artifact of auto-mapping), the analyzer masks the phantom bond changes and surfaces an "ambiguous atom mapping" note instead of reporting a bogus reaction center
  - Automatic atom-map assignment for unmapped reactions via the Indigo toolkit (best-of-N over reactant orderings)
- **Retrosynthesis Template Extraction**: Generate SMARTS retro-templates directly from mapped reactions
  - Two output styles: `simple` (readable, element + map number) and `rdchiral` (RDChiral/ASKCOS/AiZynthFinder-compatible atom-environment constraints)
  - Configurable radius (0–3 bonds) around each reaction center; radius expansion anchors only on truly-reacting atoms (RDChiral-compatible), so promoted / special-group atoms don't over-grow the template
  - Automatic promotion of special reactive groups (carbonyls, sulfonyls, phosphoryls, halogens, …) so cleaved anchors and leaving fragments are captured intact
  - Optional canonical renumbering of template map numbers for library building and matching
- **SMARTS Filter Support for Reactions**: The SMARTS substructure filter now applies to reactions in addition to molecules
  - Per-side match on reactant / agent / product fragments
  - Matched atoms and bonds are drawn with a **purple halo** directly in the reaction SVG (works on both mapped and unmapped reactions)
  - Hover and viewer badges show which side(s) match (e.g. `✓ reactant + product`)
  - Match/no-match card styling applies uniformly across molecules and reactions
- **Structure Viewer — Reaction Cards**: Reaction summary, per-side highlighted structures, and an inline retro-template preview with a toggleable template-only highlight. Reaction cards span the full panel width so long reaction schemes aren't squeezed into narrow grid columns.
- **New Settings**:
  - `smilesRenderer.retroTemplateRadius` (number, 0–3, default 1)
  - `smilesRenderer.templateStyle` (`simple` | `rdchiral`, default `rdchiral`)
  - `smilesRenderer.canonicalizeTemplate` (boolean, default true)
- **Friendlier mapping-failure message** when Indigo cannot auto-map a reaction (e.g. certain boronate esters), with a hint to supply a pre-mapped SMILES.

### Technical
- Added dependency: `indigo-ketcher` v1.45.1 for automatic atom-atom mapping (Indigo `automap`)
- New modules: `reactionAnalyzer`, `templateExtractor`, `indigoService`, `specialGroups`, `smartsState`
- `ReactionCenter` exposes `reactingAtomMapNums` (chemically real centers, atoms on both sides) and `leavingGroupMapNums` (atoms only on one side); `BondChange` carries an optional `internal` flag for leaving-group-internal bookkeeping bonds that consumers filter when reporting counts
- Retro-template emitter uses three-way atom classification (strict-reacting, promoted, unmapped) with leaving-group map-number stripping so canonical templates cleanly represent library-ready patterns
- Test suite: 262 unit tests across 5 CJS suites (analyzer, template extractor, mapped-reaction render, special groups, indigo service). All passing.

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
