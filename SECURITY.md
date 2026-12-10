# Security policy

## Report a vulnerability privately

Open [nivraM’s Security page](https://github.com/spidikor/nivraM/security/policy) and choose **Report a vulnerability**. If that option is unavailable, ask the maintainer through an existing private contact channel how to submit the report securely. Please do not post vulnerability details or sensitive attachments in a public issue, pull request, discussion or comment.

Include what you know:

- The affected feature, what you expected, what happened, and the security impact. Note any access or user interaction required.
- The source commit or app version, and the executable’s SHA-256 if available. Say whether you used browser mode, Windows desktop source, a portable build or an installed app. Include Windows and WebView2 versions where relevant.
- A short description using synthetic data if possible, and any mitigation you have already tried.

Share only the minimum necessary evidence. Redact credentials, session tokens, private molecular structures, unpublished images, project or recovery data, personal paths and other identifying information. Do not include anyone else’s data.

## Scope and supported versions

Report issues such as unintended file access or overwrite, unsafe handling of imported structures or images, a WebView2 or native-bridge boundary failure, unintended network disclosure, compromised build inputs, or silent tampering with editable chemistry or its provenance. For bundled dependency issues, identify the affected nivraM build and component. If the issue belongs entirely to an upstream dependency, use that project’s private reporting channel as well.

This repository publishes [development source](docs/PUBLIC-SOURCE.md). A historical build may not match current source or include a later fix. There is no published stable support window, backport commitment or response deadline. Identifying the exact affected artifact helps determine what needs fixing.

## Coordinated disclosure

Use the private report to coordinate validation, remediation and disclosure. If a public advisory is appropriate, it should identify confirmed affected revisions or builds, available fixes or mitigations, and remaining limitations. A merged change alone does not mean a fixed executable is available or installed.

Please limit testing to systems and data you own or are authorized to use. This policy does not authorize access to third-party systems or data.
