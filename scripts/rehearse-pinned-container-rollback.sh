# Source this in the disposable PostgreSQL project before the ordinary smoke.
rehearse_pinned_upgrade() {
  local candidate_id previous_id fingerprint_before schema
  candidate_id="$(docker image inspect --format '{{.Id}}' "$image")"
  previous_id="$(docker image inspect --format '{{.Id}}' "$previous_image")"
  test "$candidate_id" != "$previous_id"

  export MADAR_IMAGE="$previous_image"
  start "${pinned_tag#v}"
  change_password
  assert_engine postgresql
  write_rollback_probe before-upgrade
  schema="$(compose exec -T nrcs node -e 'process.stdout.write(require("/data/database-engine.json").active.schema)')"
  [[ "$schema" =~ ^[a-z][a-z0-9_]{0,59}$ ]]
  fingerprint_before="$(rollback_schema_fingerprint)"
  compose stop nrcs
  compose exec -T postgres pg_dump -U postgres -d madar --format=custom >"$fixture/rollback-pre.pg"
  compose run --rm --no-deps -T --entrypoint tar nrcs -C /data -cf - . >"$fixture/rollback-pre-data.tar"
  test -s "$fixture/rollback-pre.pg"
  test -s "$fixture/rollback-pre-data.tar"

  export MADAR_IMAGE="$image"
  start "$RELEASE_VERSION" --force-recreate nrcs
  assert_rollback_image "$candidate_id"
  assert_engine postgresql
  read_rollback_probe before-upgrade
  write_rollback_probe after-upgrade
  if [[ "$(rollback_schema_fingerprint)" != "$fingerprint_before" ]]; then
    rehearse_schema_changed_restore "$previous_id" "$schema" "$fingerprint_before"
    return
  fi

  export MADAR_IMAGE="$previous_image"
  start "${pinned_tag#v}" --force-recreate nrcs
  assert_rollback_image "$previous_id"
  assert_engine postgresql
  read_rollback_probe before-upgrade
  read_rollback_probe after-upgrade
  echo "Verified pinned $pinned_tag rollback against a compatible schema and both uploaded files."

  export MADAR_IMAGE="$image"
  start "$RELEASE_VERSION" --force-recreate nrcs
}

rehearse_schema_changed_restore() {
  local previous_id="$1" schema="$2" fingerprint_before="$3"
  local restore_config="$fixture/rollback-restore.yml"
  local snapshot="$fixture/rollback-pre.pg" data="$fixture/rollback-pre-data.tar"
  local projected=false version
  local -a candidate_files=("${compose_files[@]}")
  local -a omit_usage=( "--exclude-table=$schema.ai_usage_request_scopes" "--exclude-table=$schema.ai_usage_attempt_facts" )

  # Test a write-preserving rollback only for the reviewed, additive migration.
  # The schema fingerprint of all legacy objects must still match the pinned app.
  compose stop nrcs
  version="$(compose exec -T postgres psql -U postgres -d madar -Atc "SELECT max(version) FROM \"$schema\".schema_migrations")"
  if [[ "$pinned_tag" == v7.4.0 && "$version" == 14 && "$(rollback_schema_fingerprint "${omit_usage[@]}")" == "$fingerprint_before" ]]; then
    projected=true
    snapshot="$fixture/rollback-projection.pg"
    data="$fixture/rollback-projection-data.tar"
    compose exec -T postgres pg_dump -U postgres -d madar --format=custom >"$fixture/rollback-candidate-full.pg"
    compose exec -T postgres pg_dump -U postgres -d madar --format=custom "${omit_usage[@]}" >"$snapshot"
    compose run --rm --no-deps -T --entrypoint tar nrcs -C /data -cf - . >"$data"
    test -s "$fixture/rollback-candidate-full.pg"
  fi
  test -s "$snapshot"
  test -s "$data"

  # The pinned image runs only against this private database and media volume.
  compose exec -T postgres createdb -U postgres -O madar madar_rollback_smoke
  compose exec -T postgres pg_restore -U postgres --exit-on-error --dbname=madar_rollback_smoke <"$snapshot"
  if [[ "$projected" == true ]]; then
    local updated
    updated="$(compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d madar_rollback_smoke -Atc \
      "WITH removed AS (DELETE FROM \"$schema\".schema_migrations WHERE version = 14 RETURNING version) SELECT count(*) FROM removed")"
    test "$updated" = 1
  fi
  cat >"$restore_config" <<'EOF'
services:
  nrcs:
    environment:
      POSTGRES_URL: postgresql://madar:${MADAR_POSTGRES_PASSWORD:?Set MADAR_POSTGRES_PASSWORD}@postgres:5432/madar_rollback_smoke
    volumes:
      - nrcs-rollback-data:/data
      - nrcs-rollback-backups:/backups
volumes:
  nrcs-rollback-data:
  nrcs-rollback-backups:
EOF
  compose_files+=(-f "$restore_config")
  export MADAR_IMAGE="$previous_image"
  compose run --rm --no-deps -T --entrypoint tar nrcs -C /data -xf - <"$data"
  start "${pinned_tag#v}" --force-recreate nrcs
  assert_rollback_image "$previous_id"
  assert_engine postgresql
  read_rollback_probe before-upgrade
  if [[ "$projected" == true ]]; then
    read_rollback_probe after-upgrade
    echo "Verified pinned $pinned_tag against the isolated compatibility copy with both uploaded files."
  else
    local code
    code="$(curl -sS -b "$credentials" -o /dev/null -w '%{http_code}' "$endpoint$(cat "$fixture/after-upgrade.url")")"
    test "$code" = 404
    echo "Verified restoration with pinned $pinned_tag at the pre-upgrade recovery point. Later writes are outside that snapshot."
  fi

  compose_files=("${candidate_files[@]}")
  export MADAR_IMAGE="$image"
  start "$RELEASE_VERSION" --force-recreate nrcs
  assert_engine postgresql
  read_rollback_probe before-upgrade
  read_rollback_probe after-upgrade
  echo 'Verified both files on the unchanged candidate database and volume.'
  if [[ "$projected" != true ]]; then
    echo 'Restoring the pre-upgrade snapshot alone does not pass the write-preserving rollback gate.' >&2
    return 1
  fi
}

assert_rollback_image() {
  local container
  container="$(compose ps -q nrcs)"
  test "$(docker inspect --format '{{.Image}}' "$container")" = "$1"
}

rollback_schema_fingerprint() {
  # pg_dump emits a random psql restrict token even when the schema is unchanged.
  compose exec -T postgres pg_dump -U postgres -d madar --schema-only --no-owner --no-privileges "$@" |
    sed -E '/^\\(un)?restrict /d' | sha256sum | cut -d ' ' -f1
}

write_rollback_probe() {
  local label="$1"
  node -e '
    const label = Buffer.from(process.argv[1], "utf8");
    const data = Buffer.alloc(256);
    Buffer.from("000000146674797069736f6d0000020069736f6d", "hex").copy(data);
    data.writeUInt32BE(data.length - 20, 20);
    data.write("mdat", 24);
    label.copy(data, 28);
    process.stdout.write(data);
  ' "$label" >"$fixture/$label.mp4"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: video/mp4' \
    -H "X-File-Name: $label.mp4" --data-binary "@$fixture/$label.mp4" "$endpoint/api/v1/media/upload" |
    node -e '
      const { url } = JSON.parse(require("node:fs").readFileSync(0)).data;
      if (typeof url !== "string" || !/^\/api\/v1\/media\/files\/[A-Za-z0-9_-]+$/.test(url)) throw new Error("Upload did not return a local URL");
      process.stdout.write(url);
    ' >"$fixture/$label.url"
}

read_rollback_probe() {
  local label="$1"
  curl -fsS -b "$credentials" "$endpoint$(cat "$fixture/$label.url")" -o "$fixture/download.mp4"
  cmp "$fixture/$label.mp4" "$fixture/download.mp4"
}
