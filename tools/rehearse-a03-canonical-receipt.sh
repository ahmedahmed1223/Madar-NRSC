#!/usr/bin/env bash
# Owned SCRAM-enforced local PostgreSQL fixture. Never accepts a connection URL.
set -Eeuo pipefail
: "${PG19_BIN:?}" "${PG19_SHARE:?}" "${PG19_LIB:?}" "${A03_DISK_ROOT:?}"
R=$(realpath "$A03_DISK_ROOT")
case "$(stat -f -c %T "$R")" in tmpfs|ramfs) echo "Use disk-backed scratch" >&2; exit 2;; esac
W=$(mktemp -d "$R/a03pg.XXXXXX")
chmod 700 "$W"
clean=(env -i PATH="$PATH" HOME="$HOME" LD_LIBRARY_PATH="$PG19_LIB" TMPDIR="$W")
trap '"${clean[@]}" "$PG19_BIN/pg_ctl" -D "$W/db" -m fast stop >/dev/null 2>&1 || true' EXIT
(umask 077; node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex")+"\n")' > "$W/secret")
"${clean[@]}" "$PG19_BIN/initdb" -D "$W/db" -L "$PG19_SHARE" -U a03_witness --no-locale --encoding=UTF8 --pwfile="$W/secret" --auth=scram-sha-256 >"$W/init.log"
"${clean[@]}" "$PG19_BIN/pg_ctl" -D "$W/db" -l "$W/pg.log" -o "-h 127.0.0.1 -k '' -p 56603" -w start
echo "Evidence root: $W"
"${clean[@]}" MADAR_A03_OWNED_ROOT="$W" node_modules/.bin/vitest run --maxWorkers 1 tests/server/taskAutomationCanonicalReceipt.test.ts | tee "$W/proof.log"
