# AQ Tasks Phase 1: standalone training intake
This is a separate **opt-in training process**, not part of Madar startup, its application image, or its release. It accepts signed batches into a standalone training store only. It has no supervisor GUI, ordinary work-log import, credentials API, pull endpoint, outbound jobs, or permission mapping against a live employee database. Sending remains disabled until the two operators complete the checklist.

## Build and place
Use a separate non-root OS account and preferably a dedicated training VM or private network namespace. Do not reuse the Madar account, volume, PostgreSQL cluster, deployment service, or secret files. Node and dependencies are those of the repository. Build manually with `node scripts/build-aq-tasks-rehearsal.mjs`, then run the two bundles with their runtime dependencies available in a parent `node_modules`:
```sh
NODE_ENV=training node dist-server/aq-rehearsal/aq-rehearsal.cjs --training-only /secure/private/aq-training.json
```
Only a ready process prints its loopback listener. A rejected invocation exits without publishing a route. It listens on IPv4 loopback only; do not port-forward it directly. If the partner requires network reach, provision a dedicated HTTPS endpoint behind an explicit TLS reverse proxy **in the same network namespace**, restrict it to the training partner by firewall/private tunnel or mTLS and forward only the exact POST path `/internal/v1/external-work/batches`. Reject other paths, plaintext and bodies over 256 KiB. Do not rewrite, decompress, re-encode or log bodies or signature headers. Use conservative rate/connection limits. Avoid any change to a production hostname. Neither proxy nor certificates are created by this repository.

## Private config and dedicated state
Create the config out of the repo, owner-only (0600). Do not send it in chat, commit it, or expose it via a web root. Public issuer key must be the verified Ed25519 SPKI PEM belonging to a **training-only key pair**. The private key never enters Madar. A minimal example after substituting placeholders:
```json
{
  "engine": "sqlite",
  "directory": "/secure/private/madar-aq-training-data",
  "port": 18704,
  "connectionId": "istanbul-rehearsal",
  "stationId": "istanbul-training",
  "keyId": "aq-training-key",
  "publicKey": "<verified Ed25519 SPKI PEM including header and footer>",
  "origin": "https://aq-training.invalid",
  "employees": [{ "aqUserId": 57, "employeeId": "training-editor", "name": "Training Editor" }]
}
```
Use an empty private 0700 directory with the exact final path segment `madar-aq-training-data`; do not use symlinks, any Madar data directory, or a copied production DB. A marker binds the volume to engine, connection, source origin, station, and PG target if present. Keep the volume across restart and key rotation. Once the selected source/origin/station changes, explicitly provision new training storage rather than editing its marker. Stop the listener before changing config. Confirm each one-to-one mapping with both operators; use synthetic staff only. The process creates the one training station and missing synthetic recipients on its own store. It doesn't fetch a roster or create actual Madar accounts. Use an unconfigured external test ID for the pending-mapping check. No historical department field grants authorization.

For native PostgreSQL use `engine: "postgresql"` and a `postgresUrl` secret in the same private config. Use a **dedicated training PostgreSQL cluster** reachable by numeric loopback only, a newly created database and a dedicated LOGIN role with the `madar_aq_training_` prefix for both, and use a password. The app refuses alternate host/schema/query overrides and verifies the connected role has none of superuser, create role, create DB, replication or RLS-bypass grants. Grant that role access to the training database only (no membership in other roles or access to production). It must be able to create and own the fixed `madar_aq_training` schema. Preinstall extensions only if the target environment demands them; do not grant elevation to the service. The native DB worker and receipt resources do not run on the HTTP event loop. SQLite is the default local rehearsal option; hosted-native acceptance is a separate gate.

## Gates before any sending
1. Verify the exact standalone candidate’s SQLite and PostgreSQL tests pass. Run `npm test -- tests/server/aqTasksRehearsalService.test.ts` for the built executable test. The Database compatibility job supplies a disposable local PostgreSQL admin, creates and removes an isolated database and nonprivileged role, and runs the same executable. Never point that fixture at a production or shared service. This is separate from the earlier in-process pilot fixture.
2. Validate the partner HTTPS path with a small synthetic signed batch; ensure unknown key and modified body are refused before a record is stored. Document accepted item, pending employee, rejected invalid metrics with agreed wire semantics. Keep all samples synthetic.
3. Replay the same body after restart with a fresh timestamp/signature and compare the receipt; the same batch identifier with changed body must conflict. Exercise proxy loss after accept with the sender re-signing original bytes. Never translate wire fields at the proxy.
4. Track both operators and stop after the agreed rehearsal window. To roll back: disable sender, disable the specific proxy route, then stop the isolated service and revoke the training key. Preserve training state privately only long enough to reconcile, then dispose of it under the training retention policy. Do not repoint the process or import receipt records into normal Madar.
