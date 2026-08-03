# SMILES / SELFIES Renderer

A Visual Studio Code extension that renders SMILES (Simplified Molecular Input Line Entry System) and SELFIES (SELF-referencIng Embedded Strings) as molecular structure diagrams on hover.

Powered by **RDKit.js** for visualization and **@milicazm/selfies-js** for SELFIES support - industry-standard tools for professional-quality molecular representations.

## Features

- **Hover to visualize**: Hover over any SMILES or SELFIES string to see the molecular structure
- **SELFIES Support**: Full support for SELFIES notation, the 100% valid molecular representation
- **Structure Viewer Panel**: Collect and compare multiple structures in a persistent side panel with physicochemical properties
- **Molecular Properties**: View MW, LogP, HBD, HBA, Rotatable Bonds, and TPSA for each molecule
- **Interactive Actions**: Copy SMILES to clipboard or save structures as SVG files
- **Molecule support**: Renders organic molecules, inorganic compounds, ions, stereochemistry, and multi-component systems (salts)
- **Reaction support**: Displays complete reaction schemes with reactants, reagents, and products
- **Mapped-reaction analysis**: For atom-mapped reactions, highlights broken (🔴), formed (🟢), and order-changed (🟠) bonds and reports a chemist-facing summary
- **Automatic atom mapping**: Unmapped reactions are mapped on the fly using the Indigo toolkit
- **Retrosynthesis templates**: Extract SMARTS retro-templates from mapped reactions in a compact `simple` style or a library-compatible `rdchiral` style (ASKCOS / AiZynthFinder)
- **Simple SMARTS support**: Displays SMARTS pattern for reaction; due to rdkit.js limitations may not be able to display complex SMARTS
- **Professional quality**: Publication-ready chemical structures with standardized scaling
- **Works everywhere**: Supports all file types in VS Code

## Usage

### Hover Preview

Simply hover your cursor over a SMILES or SELFIES string in any file to see its structure. For SELFIES, the tooltip will show both the SELFIES notation and the corresponding SMILES.

### Structure Viewer Panel

Build a collection of molecular structures for comparison and review with integrated property calculations:

1. **Open the Structure Viewer**:
   - Press `Cmd+Shift+P` (Mac) / `Ctrl+Shift+P` (Windows/Linux)
   - Type "SMILES: Open Structure Viewer"
   - Or use the keyboard shortcut: `Cmd+Option+V` (Mac) / `Ctrl+Alt+V` (Windows/Linux)

2. **Add structures**:
   - Place cursor on or near a SMILES or SELFIES string
   - Press `Cmd+Option+V` (Mac) / `Ctrl+Alt+V` (Windows/Linux)
   - Or use Command Palette: "SMILES: Add to Structure Viewer"

3. **View molecular properties**:
   Each structure card displays calculated physicochemical properties:
   - **MW**: Molecular Weight (g/mol)
   - **LogP**: Partition coefficient (lipophilicity)
   - **HBD**: Hydrogen Bond Donors
   - **HBA**: Hydrogen Bond Acceptors
   - **RotB**: Rotatable Bonds
   - **TPSA**: Topological Polar Surface Area (Ų)

4. **Interact with structures**:
   - Click **Copy** to copy the SMILES to clipboard
   - Click **SVG** to save the structure as an SVG file
   - Click **×** to remove individual structures
   - Click **Clear All** to remove all structures
   - Click **Export All** to save all SMILES to a text file

The panel displays structures in a responsive grid layout with SMILES labels and properties. Duplicate SMILES are automatically prevented.

### Mapped Reactions & Retro-Templates

When you hover over or add a reaction SMILES with atom-map numbers (e.g. `[C:1]...>>...[C:1]...`), the extension analyzes the reaction center and shows:

- **Colored highlights** on the reactant and product structures:
  - 🔴 **Red** — bonds broken from reactant → product
  - 🟢 **Green** — bonds formed
  - 🟠 **Orange** — bonds whose order changed (e.g. single → double)
- **Reaction center summary** — a chemist-facing count of broken / formed / changed bonds. Bonds that live entirely inside a departing leaving group (e.g. the six internal bonds of a Boc group during Boc deprotection) are correctly excluded from the count.
- **Mapping validation** — if two atoms share a map number but have different elements, the analyzer flags it.
- **Retro-template** — a SMARTS retrosynthesis template extracted from the reaction, with a "Show template highlight" toggle on each reaction card.

If your reaction is **unmapped**, the extension will automatically atom-map it using the Indigo toolkit (best-of-N over reactant orderings, scored by chemically meaningful bond changes).

**Example** — Boc deprotection reports `🔴 1 broken` (the N–C anchor), even though seven mapped bonds technically disappear when the whole Boc fragment departs.

## Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `smilesRenderer.retroTemplateRadius` | number (0–3) | `1` | Radius in bonds around each reacting atom to include in the retro-template. Larger values capture more context; `0` emits only the reacting atoms themselves. |
| `smilesRenderer.templateStyle` | `"simple"` \| `"rdchiral"` | `"simple"` | `simple` emits element + map number (`[C:1]`). `rdchiral` emits full atom-environment SMARTS (`[C;H0;D3;+0:1]`) matching the format used by RDChiral, ASKCOS, and AiZynthFinder retrosynthesis template libraries. |
| `smilesRenderer.canonicalizeTemplate` | boolean | `false` | Renumber retro-template map numbers canonically (1, 2, 3, …) in the order atoms first appear. Useful for building or matching against a template library. When off, map numbers are inherited from the source reaction — better for tracing template atoms back to the original mapped SMILES. |

### Example SMILES Strings

**Molecules:**
```
CCO                              // Ethanol
c1ccccc1                        // Benzene
CC(=O)O                         // Acetic acid
CC(C)O                          // Isopropanol
OC(=O)[C@@H](O)C                // L-lactic acid (with stereochemistry)
CN1C=NC2=C1C(=O)N(C(=O)N2C)C   // Caffeine
[Na+].[Cl-]                     // Sodium chloride (multi-component)
Cl.NNCCc1ccccc1                 // Salt with organic component
```

**SELFIES Strings:**
```
[C][C][O]                                                                  // Ethanol
[C][Ring1][=C][C][=C][C][=C][Ring1]                                       // Benzene
[C][N][C][=N][C][=C][Ring1][Branch1][C][=Branch1][C][=O][N]...           // Caffeine
[Cl].[N][N][C][C][C][=C][C][=C][C][=C][Ring1][=Branch1]                  // Multi-component (salt)
```

**Reactions:**
```
CCO>[O]>CC=O                                               // Ethanol oxidation
c1ccccc1.[N+](=O)[O-]>OS(=O)(=O)O>c1ccc([N+](=O)[O-])cc1  // Benzene nitration
CC(=O)O.CCO>OS(=O)(=O)O>CC(=O)OCC.O                       // Esterification
[C:2]=[O:1]>>[C:2][OH:1]								  // Aldehyde reduction SMARTS
[O:1]=[C:2][O:3][C:4]>>[O:1]=[C:2][OH].[OH:3][C:4]       // Ester hydrolysis SMARTS
```

**Mapped reactions (produce retro-templates):**
```
[CH3:1][C:2](=[O:3])[OH:4].[CH3:5][OH:6]>>[CH3:1][C:2](=[O:3])[O:6][CH3:5].[OH2:4]   // Esterification
[NH2:1][C:2]([CH3:3])=[O:4]>>[NH3:1].[C:2](=[O:4])([CH3:3])[OH]                       // Amide hydrolysis
```

## Requirements

- Visual Studio Code 1.74.0 or higher
- ~15MB disk space for RDKit.js library

## Supported Features

✅ Organic and inorganic molecules  
✅ SELFIES notation (100% valid molecular representation)  
✅ Aromatic systems with proper representation  
✅ Ionic species and formal charges  
✅ Multi-component systems (salts, mixtures with `.` separator)  
✅ Stereochemistry (cis/trans, R/S configurations)  
✅ Ring systems of any size  
✅ Reaction SMILES (reactants>reagents>products)  
✅ Reaction SMARTS (simple)  
✅ Atom-mapped reaction analysis (reaction-center highlighting, bond-change counts)  
✅ Automatic atom mapping via Indigo for unmapped reactions  
✅ Retrosynthesis template extraction (`simple` and `rdchiral` styles)  
✅ Physicochemical property calculations (MW, LogP, HBD, HBA, RotB, TPSA)  
✅ Export capabilities (Copy SMILES, Save SVG)

**SELFIES Features:**
- Automatic SELFIES detection and conversion to SMILES
- Support for complex polycyclic structures (e.g., caffeine, steroids)
- Multi-component SELFIES with dot notation (e.g., `[Cl].[C][C][O]`)
- Stereochemistry support (backslash notation)
- Compatible with @milicazm/selfies-js v2.0.1

⚠️ **Important**: Reagents in reactions must be valid SMILES structures. Text abbreviations like "NaBH4", "H2SO4", or "ether" are not supported. Use proper SMILES notation instead:
- `H2SO4` → `OS(=O)(=O)O`
- `NaBH4` → `[BH4-].[Na+]`
- For conditions without structure, use: `reactants>>products`

## Technical Details

- **Rendering Engine**: RDKit.js v2025.3.4 (WebAssembly)
- **SELFIES Library**: @milicazm/selfies-js v2.0.1
- **Atom Mapping**: indigo-ketcher v1.45.1 (WebAssembly)
- **Extension Size**: ~15-20MB (includes full RDKit and Indigo modules)
- **Performance**: Lazy loading - RDKit and Indigo initialize only when needed
- **Output Format**: SVG with standardized bond lengths (30px)
- **Property Calculations**: Performed using RDKit molecular descriptors
- **Molecule Display**: 250×200px for molecules, 800×300px for reactions

## Known Limitations

- The extension uses pattern matching to detect SMILES/SELFIES strings
- Invalid SMILES are silently ignored (no error messages)
- Text abbreviations in reaction SMILES are not supported
- Large molecules (>100 atoms) may render slowly on first load
- SELFIES from Python library with underscore syntax (e.g., `[Branch1_2]`) may not work with all features

## Release Notes

### 0.1.0

- **Atom-mapped reaction analysis** with reaction-center highlighting (broken / formed / changed bonds)
- **Automatic atom mapping** for unmapped reactions via Indigo
- **Retrosynthesis template extraction** (`simple` and `rdchiral` styles) with configurable radius
- Correct handling of leaving groups (e.g. Boc removal reports 1 broken bond, not 7)
- 3 new settings: `retroTemplateRadius`, `templateStyle`, `canonicalizeTemplate`
- 246 unit tests across 5 suites

### 0.0.1 (Initial Release)

- SMILES molecule visualization with hover
- Chemical reaction rendering
- RDKit.js integration (WebAssembly)
- Standardized scaling for consistent structures
- Support for stereochemistry and aromatic systems

## License

MIT

## Credits

This extension uses [RDKit.js](https://github.com/rdkit/rdkit-js), the JavaScript/WebAssembly port of RDKit, and [Indigo](https://lifescience.opensource.epam.com/indigo/) (via `indigo-ketcher`) for atom mapping — both industry-standard open-source cheminformatics toolkits.
