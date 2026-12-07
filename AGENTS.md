# AGENTS.md

## Scope

These instructions apply to the nivraM repository. nivraM is a local small-molecule editor. The Windows desktop app uses pywebview/WebView2; Python and RDKit handle chemistry, while the web UI handles editing and display. This repository contains development source, not a qualified installer.

Before editing, check the branch, HEAD, worktree status and any more specific repository instructions. Preserve unrelated changes. Start with [README.md](README.md) and [the requirement matrix](docs/requirement-matrix.json). Historical test counts and delivery records do not qualify the current revision.

## Where to look

| Area | Starting points |
| --- | --- |
| Chemistry, scenes and loopback API | `nivram/chemistry.py`, `nivram/scene.py`, `nivram/server.py` |
| Editing, project validation and SVG | `public/app.mjs`, `public/modules/edit-commands.mjs`, `public/modules/document.mjs` |
| Native bridge, WebView policy and project storage | `nivram/desktop.py`, `nivram/native_bridge.py`, `nivram/webview_policy.py`, `nivram/persistence.py`, `nivram/conditional_save.py` |
| 3D and clipboard | [3D PNG](THREE_D_PNG.md), [3D display](docs/three-d-display.md), [structure clipboard](docs/structure-clipboard.md) |
| Windows setup and distribution | [Windows source setup](docs/WINDOWS-SOURCE-SETUP.md), [signed RDKit build](docs/SIGNED-RDKIT-BUILD.md), [public source scope](docs/PUBLIC-SOURCE.md) |

## Invariants

- **Keep 2D skeletal by default.** Ordinary carbons are represented by bond lines; a methyl group is a line ending. Preserve chemically necessary labels and separately drawn hydrogen atoms. The 3D label policy is independent. View, selection and appearance changes must not silently rewrite the graph or its coordinates.
- **Preserve the editable molecule.** Keep supported atom and bond annotations, including formal charge, isotopes, radicals, atom maps, explicit hydrogens and stereochemistry. Preserve explicitly unknown stereo where represented; never assign a configuration by guesswork. Reject unsupported content rather than quietly flattening it. Distinguish submitted coordinates, generated geometry, rendered appearance and analytical results.
- **Keep edits and saves transactional.** Preserve undo/redo and existing project readability. Bind async results to the initiating document revision or generation. Cancelled, stale, invalid or failed operations must not alter the live document or claim a successful save. Preserve native destination selection, conflict checks, verified backups and recovery. Never silently fall back to an ordinary overwrite.
- **Keep authority and disclosure narrow.** Treat imported, pasted, provider-returned and worker-returned data as untrusted. Preserve loopback checks, WebView2 policy, the exact native bridge allowlist, parser and worker limits, and user-controlled destinations. Core editing must not contact external providers. PubChem requires review and consent for one exact request. Use synthetic fixtures and offline stubs. Resource limits are not a filesystem or network sandbox. See [import containment](docs/import-containment.md) and [PubChem lookup](docs/optional-pubchem.md).
- **Keep the full fidelity gate intact.** Follow the [2D fidelity specification](docs/structure-fidelity.md): all 723 regions on all three required surfaces, 2,169 observations at no less than **99.95% unrounded** each, plus editable readback. No averaging, skipped cases, rescaling or substitute surfaces. Label any subset as a pilot. The checker verifies evidence shape, coverage and arithmetic; it does not score images or authenticate receipts. Do not transfer results between builds.

## Verification and delivery

- Follow the pinned setup docs. The Windows development setup documents x64 CPython 3.12.14, the signed RDKit adaptation, the Windows dependency lock and WebView2. Do not silently substitute dependencies or fetch optional runtimes.
- Start with tests relevant to the change. The README documents `python -m unittest discover -s tests` and `node --test tests/document.test.mjs tests/cleanup.test.mjs tests/profiles.test.mjs`. Add regression coverage at the affected boundary when changing behavior. Documentation-only changes normally need readback, path and link checks, and diff review, not a build.
- Report what actually ran. Separate Python/JS tests, real browser checks, visible native WebView2 checks, frozen executable checks and installed-app checks. Include failures, skips and unverified surfaces. Bind release evidence to the exact source SHA, executable or installer hash, platform and runtime.
- Keep private structures, reference material, personal paths, credentials, logs, recovery data, and private receipts out of commits and fixtures. Do not add bundled wheels, Java binaries, model weights, fonts, installers or generated artifacts as incidental changes. Preserve third-party notices and redistribution boundaries.
- Keep changes within the requested scope. Do not stage, commit, push, change PR state or alter security settings without authorization. Use the private reporting process in [SECURITY.md](SECURITY.md) for unpatched findings; do not include their details in public issues, commits or PRs.
