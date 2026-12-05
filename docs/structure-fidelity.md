# Required 2D structure fidelity

**NEVER switch the default to explicit C and H labels.** Draw ordinary carbon
skeletons as bond lines. A methyl substituent is a line ending. Preserve labels
required to distinguish atoms, annotated carbons, heteroatom hydrogens and
separately drawn H atoms. Preserve the underlying editable molecule. The
3D label policy is independent.

Every one of the 723 source regions in Structures.zip must independently reach
**at least 99.95% unrounded** on the native editor canvas, rasterized SVG and PNG.
All 2,169 observations are required. No average, display rounding or skipped
case can rescue a failure. Reopening the editable graph must also pass.
Keep GPT-SEE 0.2.0 and the approved fixed scale, dimensions, edge ink, ownership
and mask rules. Never resize, crop, tile or substitute a render to make a case
pass. UI selection and placement overlays are outside the artwork.

## Evidence check

Use `python scripts/check_structure_fidelity.py INVENTORY EVIDENCE --inventory-sha256 EXPECTED_INVENTORY_DIGEST --build-sha256 EXACT_EXE_DIGEST`
with an independently pinned original inventory and separately verified local
receipts. Keep these files private. This command checks coverage and integer
arithmetic only. It does not score images, authenticate files named by receipt
hashes, or authorize release. Missing evidence blocks acceptance. A style test
or a successful build cannot establish image fidelity.

The inventory supplies a `cases` array with distinct `case_id` and
`source_sha256` fields. The evidence object supplies `build_sha256`,
`comparator_sha256` and a `cases` object keyed by exactly those IDs.
Each case repeats its source digest and supplies separately verified
`reference_graph`, `editable_readback`, `input_decode`,
`reference_bounds_and_edge_ink`, `region_ownership` and `fixed_scale` records.
Each needs `passed` set to true and a `receipt_sha256`. Each case's `surfaces`
object needs `app-canvas`, `svg-export` and `png-export`. Each surface binds
`build_sha256`, `capture_sha256`, `comparison_sha256` and the frozen
comparator's integer `matched` and `union` counts. Verify the underlying
receipts against the exact source, executable and comparator before relying
on the arithmetic. Do not carry scores across builds.
