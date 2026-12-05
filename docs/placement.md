# Placing bonds and rings

Choose Bond or Ring with a click. Hold the button for 450 ms or focus it and press Down to choose the type. Arrow keys, Home and End move through choices. Enter or Space chooses, Escape dismisses. Switching tools keeps the last choice during this session.

Point at an atom to see the proposed addition in gray. With Bond active, click to extend to carbon using the displayed order, or type 1, 2 or 3 for a single addition without changing the button. Over an existing bond those numbers still edit its order. Away from an eligible anchor they still select a bond type. Drag to specify an endpoint or connect existing atoms. Shift retains free-angle drawing during a drag.

With Ring active, an atom shares one vertex and a bond shares its endpoints and order. Empty space places the original free template. Hold Shift to inspect the alternative while pointing. The keyboard drawing panel retains its explicit fusion side. An obstructed requested side is rejected.

## Geometry

The drawing uses upward-positive graph Y and downward-positive display Y. Clockwise on screen subtracts from the mathematical graph angle. A new edge normally measures 1.5 graph units. Fusion inherits the anchor edge length.

Count distinct rays to neighbors, independent of bond multiplicity. Angular order starts at the first incident edge in stable graph order. Test cyclic gaps including the wraparound. Among clear placements prefer the widest usable gap, then clearance, resolving equal choices clockwise or in reverse with Shift. A unique symmetric midpoint stays fixed. Center an attached polygon's full interior sector in the gap. A lone existing bond extends straight for automatic carbon placement. With no incident bond, use the first nondegenerate graph edge as the reference for an automatic 30-degree turn. Equally clear choices turn clockwise by default and counterclockwise with Shift. Without an edge the reference is the positive graph X axis. Isolated ring anchors keep the original template orientation.

For a ring on one existing bond, continue from the neighbor through the anchor and turn the first ring edge 60 degrees clockwise. Walk back across the continuation to form the polygon. The other edge lies 48 degrees counterclockwise for a pentagon and 60 for a hexagon. Shift mirrors this construction. Evaluate the actual outline on both sides of a fused edge. A tie favors the right side viewed from the stored first endpoint toward the second.

Clearance checks apply to new geometry. Reject unintended intersections, enclosed existing atoms, new atom centers closer than 0.32 edge lengths to another atom, and unrelated atom-to-segment distances below 0.16 edge lengths. These conservative drawing clearances are independent of zoom. The existing chemical validation still decides whether an edit can commit.

## Preview and history

The preview uses temporary identifiers and a separate cancellable local render check. It never becomes part of a document, clipboard fragment, export or history snapshot. A click resolves the same geometry through the normal validated edit transaction. A failed operation leaves the accepted drawing intact. Each successful placement is one undo step.
