# Source this in the disposable PostgreSQL project before the ordinary smoke.
rehearse_pinned_upgrade() {
  local candidate_id previous_id fingerprint_before
  candidate_id="$(docker image inspect --format '{{.Id}}' "$image")"
  previous_id="$(docker image inspect --format '{{.Id}}' "$previous_image")"
  test "$candidate_id" != "$previous_id"

  export MADAR_IMAGE="$previous_image"
  start "${pinned_tag#v}"
  change_password
  assert_engine postgresql
  write_rollback_probe before-upgrade
  fingerprint_before="$(rollback_schema_fingerprint)"

  export MADAR_IMAGE="$image"
  start "$RELEASE_VERSION" --force-recreate nrcs
  assert_rollback_image "$candidate_id"
  assert_engine postgresql
  read_rollback_probe before-upgrade
  write_rollback_probe after-upgrade
  if [[ "$(rollback_schema_fingerprint)" != "$fingerprint_before" ]]; then
    echo 'Schema changed. In-place rollback is unsafe; rehearse restoration in a separate database and media volume.' >&2
    return 1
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

assert_rollback_image() {
  local container
  container="$(compose ps -q nrcs)"
  test "$(docker inspect --format '{{.Image}}' "$container")" = "$1"
}

rollback_schema_fingerprint() {
  # pg_dump emits a random psql restrict token even when the schema is unchanged.
  compose exec -T postgres pg_dump -U postgres -d madar --schema-only --no-owner --no-privileges |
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
