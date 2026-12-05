# Skeletal drawings, hydrogens and radicals

**NEVER change the 2D default to explicit carbon and hydrogen lettering.**
Ordinary bonded carbons are implicit at vertices and line ends, including
terminal methyl groups. Use this convention for the canvas, drawing previews,
SVG and PNG. Keep the 3D viewer's separate label policy intact.

Preserve necessary labels for isolated atoms, heteroatoms, isotopes, formal
charges, atom maps, radicals and separately authored hydrogen atoms. The
renderer counts attached hydrogens without duplicating explicit neighbors.
New atoms retain explicitHs=0 and noImplicit=false. Imported counts and
noImplicit flags survive unchanged. Changing the display must never change
formulae, valence, stereochemistry or editable graph data.

Selected atom now has a separate Unpaired electrons (radicals) field, 0–8.
An incompatible requested count is rejected instead of accepting a sanitized,
different radical state. This guard applies to graph conversion, including edits,
properties and export. Fixed-H imported structures can therefore reject some
charge/bond/radical edits that previously silently recomputed radicals. Import a
structure with the intended hydrogen/radical state in those cases. Existing
transactional application keeps the document unchanged when conversion fails.

This is not a claim of stable electronic configurations, measured chemistry,
synthetic accessibility or force-field coverage. Generated 3D retains its existing
nonradical supported-element limit.

The requested full-element-name picker change is not part of this candidate: its
edit was blocked before execution. The prior picker and keyboard entry are
unchanged. Backend/schema support for the 118 element symbols is unchanged.

Validation: 19 focused chemistry/label tests passed on RDKit 2025.09.4; app module
syntax passed. These tests check computed chemistry and label configuration, not
visual output. Actual font outlines, radical-dot placement, isotope/charge/map
placement, clipping, dense labels and PNG export require trusted Arial rendering
acceptance. No substitute font or font-validation bypass was used. Browser and
Windows acceptance were not run.
