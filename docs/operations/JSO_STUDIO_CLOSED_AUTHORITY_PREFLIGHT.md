# JSO Studio closed authority preflight

Local acceptance only. Browser coordination stays off and is not advertised. This startup mode exposes only the existing Core authorization readback, for one explicitly bound, existing unlinked synthetic matter. It does not issue invitations, submit Work, decide schedules, or stand in for authenticated order-access binding.

- Set `JSO_STUDIO_AUTHORITY_MODE=closed`, `HOST=127.0.0.1`, and an unused port. Incomplete configuration rejects startup. Existing G3 checks still apply.
- Set `JSO_STUDIO_AUTHORITY_DB` to the absolute path of the preseeded isolated coordination DB, mounted read-only. Set `JSO_STUDIO_AUTHORITY_KEY_FILE` to the absolute, read-only scoped callback key file, and `JSO_STUDIO_AUTHORITY_MATTER` to the single synthetic request UUID. No Work submission credential is used by this JSO lane.
- Local same-host probe: use host networking for the isolated JSO container, no published container ports, and confirm the actual socket is IPv4 loopback only. Verify both /internal/studio-coordination and /internal/core/studio-coordination path families are refused by the reverse proxy, not forwarded. Existing callback rejects absent/wrong keys, non-loopback peers, browser Origin and proxy headers.
- To roll back the local test, stop the named test JSO and reverse proxy; return to the previous tag with these four JSO_STUDIO_AUTHORITY settings absent. No migration or data restore is needed for the read-only coordination DB. Do not use this note to replace or reconfigure a live container.
