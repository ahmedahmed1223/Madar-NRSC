#!/usr/bin/env bash
# Run at exact patched checkout; supply known local PostgreSQL 19 bin/share/lib.
set -Eeuo pipefail
: "${PG19_BIN:?}" "${PG19_SHARE:?}" "${PG19_LIB:?}" "${MADAR_G03_DISK_ROOT:?}"
test -x "$PG19_BIN/initdb"; test -x "$PG19_BIN/pg_ctl"
MADAR_G03_DISK_ROOT="$(realpath "$MADAR_G03_DISK_ROOT")"; export MADAR_G03_DISK_ROOT
case "$(stat -f -c %T "$MADAR_G03_DISK_ROOT")" in tmpfs|ramfs) echo "Use disk-backed scratch" >&2; exit 2;; esac
D=$(mktemp -d "$MADAR_G03_DISK_ROOT/madar-g03-domain.XXXXXX")
export TMPDIR="$D" LD_LIBRARY_PATH="$PG19_LIB${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
(umask 077; node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))' >"$D/.owner")
export MADAR_G03_OWNER_NONCE="$(cat "$D/.owner")" MADAR_G03_CLUSTER_DIR="$D/db"
"$PG19_BIN/initdb" -D "$D/db" -L "$PG19_SHARE" --no-locale --encoding=UTF8 --auth=trust >"$D/init.log"
"$PG19_BIN/pg_ctl" -D "$D/db" -l "$D/pg.log" -o "-k '' -h 127.0.0.1 -p 56549" start
trap '"$PG19_BIN/pg_ctl" -D "$D/db" -m fast stop >/dev/null' EXIT
echo "Local synthetic evidence: $D"
MADAR_G03_DOMAIN_URL=postgresql://agent@127.0.0.1:56549/postgres node_modules/.bin/vitest run --silent=false tests/server/g03AssignedDomain.test.ts | tee "$D/proof.log"
