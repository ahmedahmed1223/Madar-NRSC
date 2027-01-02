#!/usr/bin/env bash
set -euo pipefail

: "${RELEASE_VERSION:?Set the version from the candidate tag}"
image="madar-nrcs:$RELEASE_VERSION"
name="madar-smoke-${GITHUB_RUN_ID:-$$}"
fixture="$(mktemp -d)"
export MADAR_IMAGE="$image"
export MADAR_ENV_FILE="$fixture/app.env"
export MADAR_BIND_PORT=0
export MADAR_POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export MADAR_POSTGRES_ADMIN_PASSWORD="$(openssl rand -hex 24)"
credentials="$fixture/cookies"
project="$name-pg"
compose_files=(-f docker-compose.yml -f docker-compose.postgres.yml)

compose() {
  docker compose --project-name "$project" --env-file "$MADAR_ENV_FILE" "${compose_files[@]}" "$@"
}

cleanup() {
  compose_files=(-f docker-compose.yml -f docker-compose.postgres.yml)
  if [[ -f "$fixture/rollback-restore.yml" ]]; then
    compose_files+=(-f "$fixture/rollback-restore.yml")
  fi
  project="$name-pg" compose down --volumes >/dev/null 2>&1 || true
  compose_files=(-f docker-compose.yml)
  project="$name-sqlite" compose down --volumes >/dev/null 2>&1 || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT

cat > "$MADAR_ENV_FILE" <<'EOF'
ADMIN_EMAIL=container-check@example.com
ADMIN_PASSWORD=InitialContainer2026
COOKIE_SECURE=false
SEED_DEMO_DATA=false
WIRE_POLL_MINUTES=0
BACKUP_INTERVAL_HOURS=0
EOF

if [[ "${MADAR_REHEARSE_ROLLBACK:-0}" == 1 ]]; then
  # Load the reviewed artifact before building since a development branch can
  # still have the same package version.
  pinned_tag=""
  pinned_sha=""
  pinned_commit=""
  if [[ "$RELEASE_VERSION" == 10.11.1 ]]; then
    pinned_tag="v10.11.0"
    pinned_commit="44da9ee71c4e29609794801841894a17b1893588"
  elif [[ "$RELEASE_VERSION" == 10.11.0 ]]; then
    pinned_tag="v10.10.1"
    pinned_commit="d07137a7e01ef984df1a31286b43017390d7704c"
  elif [[ "$RELEASE_VERSION" == 10.10.1 ]]; then
    pinned_tag="v10.9.0"
    pinned_commit="b0031a70bf343bade20bdb3bc6a32d34ff0512c9"
  elif [[ "$RELEASE_VERSION" == 10.10.0 ]]; then
    # Require the published 10.9 predecessor to match the reviewed live source.
    pinned_tag="v10.9.0"
    pinned_commit="b0031a70bf343bade20bdb3bc6a32d34ff0512c9"
  elif [[ "$RELEASE_VERSION" == 10.9.0 ]]; then
    # Rebuild the exact published stable 10.8.1 source for the isolated rehearsal.
    pinned_tag="v10.8.1"
    pinned_commit="1af9a1736df66d6e054ad9ede053d37e6bd966b1"
  elif [[ "$RELEASE_VERSION" == 10.8.1 ]]; then
    # Previous live web source; rebuild its exact tag in isolated CI only.
    pinned_tag="v10.8.0"
    pinned_commit="2eee9a0d46d7c648d70f776f8de5a825808f3030"
  elif [[ "$RELEASE_VERSION" == 10.8.0 ]]; then
    pinned_tag="v10.7.0"
    pinned_commit="1024e6c8a811f2ee85720e32a128213fb451b41e"
  elif [[ "$RELEASE_VERSION" == 10.7.0 ]]; then
    pinned_tag="v10.6.1"
    pinned_commit="1e20a9d75fceff3a3326cc3f9f1d0f940a383cc9"
  elif [[ "$RELEASE_VERSION" == 10.6.1 ]]; then
    pinned_tag="v10.6.0"
    pinned_commit="4a1c78adcb9cf538693211f7c8efd5b1481cddfd"
  elif [[ "$RELEASE_VERSION" == 10.6.0 ]]; then
    pinned_tag="v10.5.0"
    pinned_commit="9fcc00264414c59d5cc312c90488d58b41202672"
  elif [[ "$RELEASE_VERSION" == 10.5.0 ]]; then
    pinned_tag="v10.4.0"
    pinned_commit="76ecc9c833734baccf9736d71a37fbff657ae1d3"
  elif [[ "$RELEASE_VERSION" == 10.4.0 ]]; then
    pinned_tag="v10.3.1"
    pinned_commit="fc7452d1000477f08003e95a7fa25232861ffafc"
  elif [[ "$RELEASE_VERSION" == 10.3.1 ]]; then
    pinned_tag="v10.3.0"
    pinned_commit="b17cb9f945a144a99a7b846ad150b881cc4ea426"
  elif [[ "$RELEASE_VERSION" == 10.3.0 ]]; then
    pinned_tag="v10.2.0"
    pinned_commit="5a7daa4a939c40363a20dfc7772fe031162dc0f3"
  elif [[ "$RELEASE_VERSION" == 10.2.0 ]]; then
    pinned_tag="v10.1.2"
    pinned_commit="526ca248d19d1ce069da2ef309e1f9bf3c22258a"
  elif [[ "$RELEASE_VERSION" == 10.1.2 ]]; then
    pinned_tag="v10.1.1"
    pinned_commit="d2f0a7a7ffaaeff3e25b064c669ed8dcf59a6002"
  elif [[ "$RELEASE_VERSION" == 10.1.1 ]]; then
    pinned_tag="v10.1.0"
    pinned_commit="878b1c013515569ecacc6c8d686ca69a5dbcc709"
  elif [[ "$RELEASE_VERSION" == 10.1.0 ]]; then
    pinned_tag="v10.0.0"
    pinned_commit="43a14fea9b700f0ceece8e31b99c64b633cff7ad"
  elif [[ "$RELEASE_VERSION" == 10.0.0 ]]; then
    pinned_tag="v9.8.0"
    pinned_commit="196f682d16e99a7bac3a74a911950305927a573c"
  elif [[ "$RELEASE_VERSION" == 9.8.0 ]]; then
    pinned_tag="v9.7.0"
    pinned_commit="84fe683b9eb8418fcd675250c22bbbf76e4b3e19"
  elif [[ "$RELEASE_VERSION" == 9.7.0 ]]; then
    # Rebuild the exact published 9.6 source; do not use the mutable 9.7 branch.
    pinned_tag="v9.6.0"
    pinned_commit="05a8eff7b8b26ad03d29d58730ef0de09b66efec"
  elif [[ "$RELEASE_VERSION" == 9.6.0 ]]; then
    # Rebuild the exact published 9.5 source in the disposable compatibility project.
    pinned_tag="v9.5.0"
    pinned_commit="285e793b09c55ec9d46a5ede9b0b8c4158746450"
  elif [[ "$RELEASE_VERSION" == 9.5.0 ]]; then
    # Rehearse against the exact tagged 9.4 source, not a mutable branch or production backup.
    pinned_tag="v9.4.0"
    pinned_commit="3e3f775b40cc94572249c5be58b5fd59cea90499"
  elif [[ "$RELEASE_VERSION" == 9.4.0 ]]; then
    # v9.3.2 has no public container asset; pin its reviewed source for the
    # disposable upgrade/rollback rehearsal rather than treating it as production backup.
    pinned_tag="v9.3.2"
    pinned_commit="53ecb7ca5a7430e2490eb69454ed9ad9bd28e0bd"
  elif [[ "$RELEASE_VERSION" == 9.3.2 ]]; then
    pinned_tag="v9.3.1"
    pinned_commit="7ca13c20583f0c9828be155c4e91a09e5a5539d4"
  elif [[ "$RELEASE_VERSION" == 9.3.0 || "$RELEASE_VERSION" == 9.3.1 ]]; then
    pinned_tag="v9.2.1"
    pinned_commit="23642ee5773a0c69efe7094045eabf9e4511b24c"
  elif [[ "$RELEASE_VERSION" == 9.2.1 ]]; then
    pinned_tag="v9.2.0"
    pinned_commit="4525008ef307f2f2c12d35a1c8681d6f064be470"
  elif [[ "$RELEASE_VERSION" == 9.2.0 ]]; then
    pinned_tag="v9.1.0"
    pinned_commit="0f732d2459f80f05aabdfa6bddb986e7e03a1223"
  elif [[ "$RELEASE_VERSION" == 9.1.0 ]]; then
    # Rebuild the exact v9.0.0 source for the disposable compatibility test.
    pinned_tag="v9.0.0"
    pinned_commit="5cf43ee6fede2e5600dbbd872b14bb4d204c0158"
  elif [[ "$RELEASE_VERSION" == 9.0.0 ]]; then
    # Verify downgrade against the exact predecessor on a disposable data copy.
    pinned_tag="v8.9.0"
    pinned_commit="4f79fbbeea8f7fd560e537c238cdb8d08eee4cb5"
  elif [[ "$RELEASE_VERSION" == 8.9.0 ]]; then
    # v8.8.0 has no published image asset. Rebuild its exact released source
    # for CI compatibility; this is not the running production image.
    pinned_tag="v8.8.0"
    pinned_commit="2cea432ba0adfdf3cbbd3125ef6b4457d5c42c2b"
  elif [[ "$RELEASE_VERSION" == 8.0.* || "$RELEASE_VERSION" == 8.1.* || "$RELEASE_VERSION" == 8.2.* || "$RELEASE_VERSION" == 8.3.0 || "$RELEASE_VERSION" == 8.4.0 || "$RELEASE_VERSION" == 8.5.0 || "$RELEASE_VERSION" == 8.5.1 || "$RELEASE_VERSION" == 8.6.0 || "$RELEASE_VERSION" == 8.7.0 || "$RELEASE_VERSION" == 8.7.1 || "$RELEASE_VERSION" == 8.8.0 ]]; then
    # The 8.x releases have no newer published container asset. Keep the last checksum-pinned image.
    pinned_tag="v7.11.0"
    pinned_sha="c3adc2db138ce700ed0249d99ea94e523f3719f93165206f667ed5155d190f23"
  elif [[ "$RELEASE_VERSION" == 7.12.* ]]; then
    # Latest published release with container archive (v7.11.0 built from 8215aa1a; v7.11.1 has no release asset).
    pinned_tag="v7.11.0"
    pinned_sha="c3adc2db138ce700ed0249d99ea94e523f3719f93165206f667ed5155d190f23"
  elif [[ "$RELEASE_VERSION" == 7.11.0 ]]; then
    # Published v7.10.0 container built from 05bb93bc.
    pinned_tag="v7.10.0"
    pinned_sha="2d569b6ca01f90dbd0391e9bb83018a3ebe5b5ada3c3d681aad21067940b64ac"
  elif [[ "$RELEASE_VERSION" == 7.11.* ]]; then
    # Published v7.11.0 container built from 8215aa1a.
    pinned_tag="v7.11.0"
    pinned_sha="c3adc2db138ce700ed0249d99ea94e523f3719f93165206f667ed5155d190f23"
  elif [[ "$RELEASE_VERSION" == 7.10.0 ]]; then
    # Pinned to the v7.9.0 release archive for e2c081e5 (not a rebuild).
    pinned_tag="v7.9.0"
    pinned_sha="97cd47900b95a93d3b4def15025b3c780c70c2235efe3cc214e2253ab8df6409"
  elif [[ "$RELEASE_VERSION" == 7.6.1 || "$RELEASE_VERSION" == 7.6.2 ]]; then
    pinned_tag="v7.6.0"
    pinned_sha="a27a14bcb92ef3c839401430793aee5b9f2af7a597fe883194da60a767fb2f1b"
  elif [[ "$RELEASE_VERSION" == 7.6.* ]]; then
    pinned_tag="v7.5.0"
    pinned_sha="f46095e2493dc0d5587ad131e3ba93ec685b1555093a194c15c9ead62ee16436"
  else
    echo "Add pinned rollback release for $RELEASE_VERSION in scripts/smoke-release-container.sh" >&2
    exit 1
  fi
  previous_image="madar-rollback:${pinned_tag#v}"
  if [[ -n "$pinned_commit" ]]; then
    actual_commit="$(git rev-parse --verify "refs/tags/$pinned_tag^{commit}")"
    if [[ "$actual_commit" != "$pinned_commit" ]]; then
      echo "Rollback source $pinned_tag does not match $pinned_commit" >&2
      exit 1
    fi
    rollback_source="$fixture/rollback-source"
    mkdir "$rollback_source"
    git archive "$pinned_commit" | tar -x -C "$rollback_source"
    test "$(cd "$rollback_source" && node -p 'require("./package.json").version')" = "${pinned_tag#v}"
    docker build --label "org.opencontainers.image.revision=$pinned_commit" --tag "$previous_image" "$rollback_source"
    echo "Using release-source rebuild $pinned_tag at $pinned_commit for CI only."
  else
    gh release download "$pinned_tag" --repo ahmedahmed1223/Madar-NRSC \
      --pattern madar-container.tar.gz --dir "$fixture"
    printf '%s  %s\n' "$pinned_sha" "$fixture/madar-container.tar.gz" | sha256sum --check
    docker load --input "$fixture/madar-container.tar.gz"
    docker tag "madar-nrcs:${pinned_tag#v}" "$previous_image"
  fi
fi
docker build --tag "$image" .
start() {
  local expected_version="$1"
  shift
  compose up --detach --no-build --wait --wait-timeout 90 "$@" || {
    compose logs nrcs
    return 1
  }
  endpoint="http://$(compose port nrcs 3000)"
  curl -fsS "$endpoint/api/ready" >/dev/null
  curl -fsS "$endpoint/api/health" | RELEASE_VERSION="$expected_version" node -e '
    const health = JSON.parse(require("node:fs").readFileSync(0));
    if (health.version !== process.env.RELEASE_VERSION) process.exit(1);
  '
}

login() {
  local password="$1"
  curl -fsS -c "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d "{\"email\":\"container-check@example.com\",\"password\":\"$password\"}" "$endpoint/api/v1/auth/login" >/dev/null
}

change_password() {
  login InitialContainer2026
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d '{"currentPassword":"InitialContainer2026","newPassword":"RotatedContainer2026"}' "$endpoint/api/v1/auth/change-password" >/dev/null
}

assert_engine() {
  login RotatedContainer2026
  curl -fsS -b "$credentials" "$endpoint/api/v1/db/engine" | EXPECTED_ENGINE="$1" node -e '
    const engine = JSON.parse(require("node:fs").readFileSync(0)).data.active;
    if (engine !== process.env.EXPECTED_ENGINE) throw new Error("Unexpected database engine: " + engine);
  '
}

if [[ "${MADAR_REHEARSE_ROLLBACK:-0}" == 1 ]]; then
  source scripts/rehearse-pinned-container-rollback.sh
  rehearse_pinned_upgrade
else
  start "$RELEASE_VERSION"
  change_password
fi
for private_asset in server.cjs server.cjs.map business-worker.cjs business-worker.cjs.map assets/example.js.map; do
  code="$(curl -sS -o /dev/null -w '%{http_code}' "$endpoint/$private_asset")"
  test "$code" = "404"
done
curl -fsS "$endpoint/news" >/dev/null
curl -fsS "$endpoint/offline-air.html" >/dev/null
# The candidate may only serve the exact guide artifact checked in the source gate.
# Text/cover/destinations are parsed in tests/content/guide-release.test.ts; a byte match
# here proves the running container serves that tested artifact, not an old cached PDF.
if [[ "$RELEASE_VERSION" == 10.10.0 || "$RELEASE_VERSION" == 10.10.1 || "$RELEASE_VERSION" == 10.11.0 || "$RELEASE_VERSION" == 10.11.1 || -f public/guides/madar-user-guide-ar.json ]]; then
  curl -fsS "$endpoint/guides/madar-user-guide-ar.json" > "$fixture/guide.json"
  curl -fsS "$endpoint/guides/madar-user-guide-ar.pdf" > "$fixture/guide.pdf"
  cmp "$fixture/guide.json" public/guides/madar-user-guide-ar.json
  cmp "$fixture/guide.pdf" public/guides/madar-user-guide-ar.pdf
  RELEASE_VERSION="$RELEASE_VERSION" node - "$fixture/guide.json" "$fixture/guide.pdf" <<'JS'
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const [json, pdf] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(json, 'utf8'));
const digest = createHash('sha256').update(fs.readFileSync(pdf)).digest('hex');
if (manifest.releaseVersion !== process.env.RELEASE_VERSION || typeof manifest.contentRevision !== 'string' || !manifest.contentRevision || manifest.sha256 !== digest) {
  throw new Error('Served guide version, revision or bytes do not match the committed candidate');
}
JS
fi
curl -fsS "$endpoint/prompter/index.html" | grep -F 'src="./app.js"' >/dev/null
curl -fsS "$endpoint/prompter/prompter.svg" | cmp - public/prompter/prompter.svg
curl -fsS "$endpoint/downloads/MadarPrompter.exe" | node -e '
  const exe = require("node:fs").readFileSync(0);
  if (exe.length < 64 || exe.readUInt16BE(0) !== 0x4d5a ||
      exe.readUInt32BE(exe.readUInt32LE(60)) !== 0x50450000) {
    throw new Error("Missing or invalid Windows prompter download in the candidate image");
  }
'
assert_engine postgresql
curl -fsS -b "$credentials" "$endpoint/api/v1/admin/overview" | node -e '
  const overview = JSON.parse(require("node:fs").readFileSync(0, "utf8")).data;
  if (!overview.jobs.some(job => job.name === "طابور الأعمال (BullMQ)" && job.ok)) {
    throw new Error("BullMQ did not start on the PostgreSQL application role");
  }
'
test "$(compose exec -T postgres psql -U postgres -d madar -Atc "SELECT rolsuper FROM pg_roles WHERE rolname = 'madar'")" = f
start "$RELEASE_VERSION" --force-recreate
assert_engine postgresql

# An upgrade reuses the stored SQLite choice, even with the new image default.
project="$name-sqlite"
compose_files=(-f docker-compose.yml)
printf '\nDATABASE_ENGINE=sqlite\n' >> "$MADAR_ENV_FILE"
start "$RELEASE_VERSION"
change_password
assert_engine sqlite
sed -i '/^DATABASE_ENGINE=sqlite$/d' "$MADAR_ENV_FILE"
start "$RELEASE_VERSION" --force-recreate
assert_engine sqlite
