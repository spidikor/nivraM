# Editing a selection

Focus the drawing in Select mode. Ctrl+A selects every atom and bond, including
disconnected components. Ctrl+C copies the selected atoms and every bond between
them. A bond-only selection copies the endpoints of those bonds. An empty
selection copies nothing. The Edit menu also provides Select all, Copy and Paste.

Ctrl+V inserts a selected, editable fragment. Each paste gets fresh identifiers
and a single undo step. Point at the desired center before pasting. The editor
centers the combined bounds of all copied atom positions there, keeping the
spacing, zoom and pan. Edit → Paste uses the last pointer position on the canvas.
Moving the pointer during a clipboard prompt does not change the destination.
Repeated pastes at the same point overlap. Drag a selected atom to move the
new copy, or undo. Use Fit if part of a copy extends beyond the visible area.

Without a known canvas position, an empty drawing keeps the source coordinates.
Otherwise the editor places the copy beside the drawing and fits the view.
If the local chemistry engine rejects or changes the proposed graph, the
insertion fails before commit.
Text fields keep their usual shortcuts. Pasting an image uses PNG review.

## Clipboard contract

The plain-text payload is the graph-only subset of the existing `nivram/1`
project format. Its two keys are `schema` and `graph`. The limit is 1 MiB of
UTF-8 text, with the normal project limits of 512 atoms and 1,024 bonds on the
result. Validation checks JSON keys, graph fields, identifiers, endpoints and
stereo reference neighbors before insertion. Atom order, bond order and
reference order are significant. A cut can remove a tetrahedral or double-bond
annotation. The copy notice reports affected stereo, and the editor never
chooses a replacement ligand. The reusable fragment shelf still requires whole
components.

**Copy as MOL** uses local V3000 export and reimport. It writes the clipboard
only if the graph matches after identifier remapping and default-field
normalization. Even a change to a fixed hydrogen flag or coordinate precision
can prevent that copy. Use ordinary Copy for the full graph. Paste also accepts
supported 2D MOL text through the local import path. The receiving editor checks
the resulting insertion against its current document revision.

The menu uses the browser clipboard permission. If permission is denied,
focus the drawing and use the keyboard shortcut to supply the clipboard event.
