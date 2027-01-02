# Source this in the disposable PostgreSQL project before the ordinary smoke.
rehearse_pinned_upgrade() {
  local candidate_id previous_id fingerprint_before schema previous_version
  candidate_id="$(docker image inspect --format '{{.Id}}' "$image")"
  previous_id="$(docker image inspect --format '{{.Id}}' "$previous_image")"
  test "$candidate_id" != "$previous_id"

  export MADAR_IMAGE="$previous_image"
  start "${pinned_tag#v}"
  change_password
  assert_engine postgresql
  write_rollback_probe before-upgrade
  capture_rollback_revision
  if rehearsal_roster_compatibility; then
    create_rollback_roster_worker
  fi
  schema="$(compose exec -T nrcs node -e 'process.stdout.write(require("/data/database-engine.json").active.schema)')"
  [[ "$schema" =~ ^[a-z][a-z0-9_]{0,59}$ ]]
  previous_version="$(compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d madar -Atc "SELECT max(version) FROM \"$schema\".schema_migrations")"
  [[ "$previous_version" =~ ^[1-9][0-9]*$ ]]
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
  write_rollback_idea
  if rehearsal_midone_compatibility; then
    write_rollback_settings_patch '{"uiStyle":"modern","uiStyleExtension":"midone"}'
    assert_rollback_ui_style midone
  fi
  if rehearsal_roster_compatibility; then
    write_rollback_roster_fixture
    assert_rollback_roster_metadata
    assert_rollback_roster_rows split
  fi
  if rehearsal_media_folder_compatibility; then
    write_rollback_media_folder_fixture
    assert_rollback_media_folder_trash
    capture_rollback_media_folder_storage "$schema" "$fixture/folder-trash-before.json"
  fi
  # Exercise the release rollback command. Compare the full schema afterwards,
  # with no exclusions, then prove both generations of files and the new idea survive.
  if release_has_notification_index && [[ "$pinned_tag" == v7.11.0 ]]; then
    assert_notification_index "$schema"
    compose stop nrcs
    compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d madar -v madar_schema="$schema" \
      <scripts/rollback-notification-index.sql
  fi
  if [[ "$(rollback_schema_fingerprint)" != "$fingerprint_before" ]]; then
    if rehearsal_media_folder_compatibility; then
      echo "9.7 folder trash preservation requires unchanged schema for an image-only rollback; do not automatically restore a pre-upgrade snapshot over new writes." >&2
      return 1
    fi
    if rehearsal_roster_compatibility; then
      echo "9.6 roster preservation requires unchanged schema for image-only switching; do not automatically restore over new staffing data." >&2
      return 1
    fi
    if rehearsal_midone_compatibility; then
      echo '9.5 appearance compatibility requires an unchanged schema for an image-only rollback.' >&2
      return 1
    fi
    rehearse_schema_changed_restore "$previous_id" "$schema" "$fingerprint_before" "$previous_version"
    return
  fi

  export MADAR_IMAGE="$previous_image"
  start "${pinned_tag#v}" --force-recreate nrcs
  assert_rollback_image "$previous_id"
  assert_engine postgresql
  read_rollback_probe before-upgrade
  read_rollback_probe after-upgrade
  assert_rollback_idea_access
  if rehearsal_midone_compatibility; then
    assert_rollback_ui_style modern
    write_rollback_settings_patch '{"primaryChannelName":"Rollback compatibility marker"}'
    assert_rollback_ui_style modern 'Rollback compatibility marker'
  fi
  if rehearsal_roster_compatibility; then
    assert_rollback_roster_rows split
    exercise_legacy_roster_writes
    assert_rollback_roster_rows all
  fi
  if rehearsal_media_folder_compatibility; then
    assert_rollback_media_folder_legacy_readonly
    assert_rollback_media_folder_storage "$schema" legacy
  fi
  echo "Verified pinned $pinned_tag rollback against a compatible schema and both uploaded files."

  export MADAR_IMAGE="$image"
  start "$RELEASE_VERSION" --force-recreate nrcs
  assert_engine postgresql
  read_rollback_idea
  if rehearsal_midone_compatibility; then
    assert_rollback_ui_style midone 'Rollback compatibility marker'
  fi
  if rehearsal_roster_compatibility; then
    assert_rollback_roster_metadata
    assert_rollback_roster_rows all
    repair_rollback_roster_copy
    assert_rollback_roster_rows all
  fi
  if rehearsal_media_folder_compatibility; then
    assert_rollback_image "$candidate_id"
    assert_rollback_media_folder_trash
    assert_rollback_media_folder_storage "$schema" forward
    restore_rollback_media_folder_fixture
  fi
  assert_notification_index "$schema"
}

release_has_notification_index() {
  case "$RELEASE_VERSION" in
    8.3.0|8.4.0|8.5.0|8.5.1|8.6.0|8.7.0|8.7.1|8.8.0|8.9.0|9.0.0|9.1.0|9.2.0|9.2.1|9.3.0|9.3.1|9.3.2|9.4.0|9.5.0|9.6.0|9.7.0|9.8.0|10.0.0|10.1.0|10.1.1|10.1.2|10.2.0|10.3.0|10.3.1|10.4.0|10.5.0|10.6.0|10.6.1|10.7.0|10.8.0|10.8.1|10.9.0|10.10.0|10.10.1|10.11.0|10.11.1) return 0 ;;
    *) return 1 ;;
  esac
}

assert_notification_index() {
  local schema="$1"
  if ! release_has_notification_index; then return; fi
  test "$(compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d madar -Atc \
    "SELECT to_regclass('$schema.idx_notification_action_link') IS NOT NULL")" = t
}

rehearse_schema_changed_restore() {
  local previous_id="$1" schema="$2" fingerprint_before="$3" previous_version="$4"
  local restore_config="$fixture/rollback-restore.yml"
  local snapshot="$fixture/rollback-pre.pg" data="$fixture/rollback-pre-data.tar"
  local projected=false version
  local -a candidate_files=("${compose_files[@]}")
  local -a omit_usage=( "--exclude-table=$schema.ai_usage_request_scopes" "--exclude-table=$schema.ai_usage_attempt_facts" )

  # Migration 14 creates the AI usage tables. Migration 15 changes only the
  # retention index and timestamp in those tables. The legacy schema still
  # has to match the pinned artifact before the fixture can preserve new writes.
  compose stop nrcs
  version="$(compose exec -T postgres psql -U postgres -d madar -Atc "SELECT max(version) FROM \"$schema\".schema_migrations")"
  if [[ "$pinned_tag" == v7.4.0 && "$previous_version" == 13 && ( "$version" == 14 || "$version" == 15 ) &&
        "$(rollback_schema_fingerprint "${omit_usage[@]}")" == "$fingerprint_before" ]]; then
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
      "WITH removed AS (DELETE FROM \"$schema\".schema_migrations WHERE version BETWEEN 14 AND $version RETURNING version) SELECT count(*) FROM removed")"
    test "$updated" = "$((version - previous_version))"
    local restored_version
    restored_version="$(compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d madar_rollback_smoke -Atc "SELECT max(version) FROM \"$schema\".schema_migrations")"
    test "$restored_version" = "$previous_version"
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
    assert_rollback_idea_access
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
  read_rollback_idea
  assert_notification_index "$schema"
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

capture_rollback_revision() {
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const { rev } = JSON.parse(require("node:fs").readFileSync(0));
    if (!Number.isSafeInteger(rev) || rev < 0) throw new Error("No rollback revision");
    process.stdout.write(String(rev));
  ' >"$fixture/rollback-rev"
}

write_rollback_idea() {
  local bank="$endpoint/api/v1/editorial-ideas/news"
  curl -fsS -b "$credentials" "$bank" | node -e '
    const { data } = JSON.parse(require("node:fs").readFileSync(0));
    if (!data?.scope || !data.canCreate) throw new Error("Idea vault is unavailable to the rehearsal account");
    process.stdout.write(JSON.stringify({
      action: "create", scope: data.scope, requestId: require("node:crypto").randomUUID(),
      title: "Release rehearsal private idea", angle: "Compatibility marker", reason: "Verify privacy across rollback"
    }));
  ' >"$fixture/rollback-idea-request.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/rollback-idea-request.json" "$bank" | node -e '
      const { idea } = JSON.parse(require("node:fs").readFileSync(0)).data;
      if (!/^idea-[a-f0-9]{64}$/.test(idea?.id) || idea.visibility !== "private") throw new Error("No private idea receipt");
      process.stdout.write(idea.id);
    ' >"$fixture/rollback-idea-id"
}

assert_rollback_idea_access() {
  local rev id code
  rev="$(cat "$fixture/rollback-rev")"
  id="$(cat "$fixture/rollback-idea-id")"
  curl -fsS -b "$credentials" "$endpoint/api/v1/data/changes?since=$rev" | node -e '
    const rev = Number(process.argv[1]), id = process.argv[2];
    const delta = JSON.parse(require("node:fs").readFileSync(0));
    if (delta.reset !== false || !(delta.rev > rev) || !Array.isArray(delta.changes) ||
        delta.changes.some(row => row.c === "editorialIdeas" || row.id === id)) {
      throw new Error("Pinned sync did not prove the newer private idea is hidden");
    }
  ' "$rev" "$id"
  if [[ "$pinned_tag" == v7.4.0 ]]; then
    code="$(curl -sS -b "$credentials" -o /dev/null -w '%{http_code}' "$endpoint/api/v1/editorial-ideas/news/$id")"
    test "$code" = 404
  else
    read_rollback_idea
  fi
  echo 'Verified that pinned sync excludes the private idea written after upgrade.'
}

read_rollback_idea() {
  local id
  id="$(cat "$fixture/rollback-idea-id")"
  curl -fsS -b "$credentials" "$endpoint/api/v1/editorial-ideas/news/$id" | node -e '
    const { idea } = JSON.parse(require("node:fs").readFileSync(0)).data;
    if (idea.id !== process.argv[1] || idea.title !== "Release rehearsal private idea" ||
        idea.visibility !== "private") throw new Error("Private idea was lost after rollback rehearsal");
  ' "$id"
  echo 'Verified that the private idea remains available to its owner after switching images.'
}

# v9.5 stores the extended organization appearance without introducing a value
# that v9.4 rejects when it validates the entire settings entity.
rehearsal_midone_compatibility() {
  [[ "$RELEASE_VERSION" == 9.5.0 && "$pinned_tag" == v9.4.0 ]]
}

write_rollback_settings_patch() {
  local patch="$1"
  local endpoint_data="$endpoint/api/v1/data"
  curl -fsS -b "$credentials" "$endpoint_data" | node -e '
    const state = JSON.parse(require("node:fs").readFileSync(0));
    const row = state.collections.settings.find(item => item.id === "singleton");
    if (!row || !Number.isSafeInteger(row.v)) throw new Error("No settings revision");
    const d = { ...row.d, ...JSON.parse(process.argv[1]) };
    process.stdout.write(JSON.stringify({ ops: [{ c: "settings", op: "upsert", id: row.id, baseV: row.v, d }] }));
  ' "$patch" >"$fixture/rollback-settings-request.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/rollback-settings-request.json" "$endpoint_data/sync" | node -e '
      const result = JSON.parse(require("node:fs").readFileSync(0));
      if (result.results?.length !== 1 || result.results[0].ok !== true) throw new Error("Settings write rejected: " + JSON.stringify(result.results));
    '
  curl -fsS -b "$credentials" "$endpoint_data" | node -e '
    const assert = require("node:assert/strict");
    const expected = JSON.parse(require("node:fs").readFileSync(process.argv[1])).ops[0].d;
    const actual = JSON.parse(require("node:fs").readFileSync(0)).collections.settings.find(item => item.id === "singleton").d;
    assert.deepEqual(actual, expected, "Settings patch changed unrelated values");
  ' "$fixture/rollback-settings-request.json"
}

assert_rollback_ui_style() {
  local display="$1" channel="${2:-}"
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const assert = require("node:assert/strict");
    const row = JSON.parse(require("node:fs").readFileSync(0)).collections.settings.find(item => item.id === "singleton").d;
    assert.equal(row.uiStyle, "modern");
    assert.equal(row.uiStyleExtension, "midone");
    if (process.argv[1]) assert.equal(row.primaryChannelName, process.argv[1]);
  ' "$channel"
  curl -fsS "$endpoint/api/v1/auth/station" | node -e '
    const actual = JSON.parse(require("node:fs").readFileSync(0)).data.uiStyle;
    require("node:assert/strict").equal(actual, process.argv[1]);
  ' "$display"
}

# 9.6 stores drafts and policy in metadata. Published split shifts use the
# existing roster collection with suffixed ids. The pinned 9.5 image may read
# them but its legacy UI is not safe for editing these shifts; this test proves
# preservation through image switching, not unrestricted operational rollback.
rehearsal_roster_compatibility() {
  [[ "$RELEASE_VERSION" == 9.6.0 && "$pinned_tag" == v9.5.0 ]]
}

create_rollback_roster_worker() {
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d '{"user":{"fullName":"Roster compatibility fixture","email":"roster-rehearsal@example.invalid","role":"JOURNALIST","stationId":"gaza","departmentId":"newsroom"},"password":"RehearsalWorker2026"}' \
    "$endpoint/api/v1/users" | node -e '
      const { row } = JSON.parse(require("node:fs").readFileSync(0));
      const assert = require("node:assert/strict");
      assert.equal(row.d.email, "roster-rehearsal@example.invalid");
      assert.equal(row.d.stationId, "gaza");
      assert.equal(row.d.departmentId, "newsroom");
      process.stdout.write(row.id);
    ' >"$fixture/roster-worker-id"
  curl -fsS -c "$fixture/roster-worker-cookies" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d '{"email":"roster-rehearsal@example.invalid","password":"RehearsalWorker2026"}' "$endpoint/api/v1/auth/login" >/dev/null
  curl -fsS -b "$fixture/roster-worker-cookies" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d '{"currentPassword":"RehearsalWorker2026","newPassword":"RotatedWorker2026"}' "$endpoint/api/v1/auth/change-password" >/dev/null
}

write_rollback_roster_fixture() {
  local center="$endpoint/api/v1/roster-center"
  local scope='stationId=gaza&departmentId=newsroom'
  local published="$scope&from=2099-01-05&to=2099-01-05"
  local pending="$scope&from=2099-01-06&to=2099-01-06"
  # Deterministic dates keep this test independent of runner/station midnight.
  node -e '
    const fs = require("node:fs");
    const [dir, userId] = process.argv.slice(1);
    const scope = { stationId: "gaza", departmentId: "newsroom" };
    const window = date => ({ ...scope, from: date, to: date });
    const shift = (date, assignmentId, startTime, endTime) => ({
      ...scope, date, shift: "MORNING", userId, userName: "Roster compatibility fixture",
      assignmentId, startTime, endTime, shiftLabel: "Split rehearsal shift",
      id: [date, scope.departmentId, "MORNING", userId, assignmentId].join(":")
    });
    const policy = { mode: "flex", workingDays: [0,1,2,3,4], restDays: [5,6], minCoverage: 2, delegateUserIds: [] };
    const published = { ...window("2099-01-05"), revision: 0, entries: [
      shift("2099-01-05", "early", "06:00", "08:00"), shift("2099-01-05", "later", "09:00", "11:00")
    ], eventName: "Published compatibility fixture" };
    const pending = { ...window("2099-01-06"), revision: 0,
      entries: [shift("2099-01-06", "pending", "06:00", "08:00")], eventName: "Unpublished compatibility fixture" };
    for (const [name, value] of Object.entries({
      policy: { ...scope, policy },
      published, pending, publish: { ...window("2099-01-05"), revision: 1 }
    })) fs.writeFileSync(dir + "/roster-" + name + "-request.json", JSON.stringify(value));
  ' "$fixture" "$(cat "$fixture/roster-worker-id")"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -X PUT --data-binary "@$fixture/roster-policy-request.json" "$center/policy" >/dev/null
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -X PUT --data-binary "@$fixture/roster-published-request.json" "$center/draft" | node -e '
      const result = JSON.parse(require("node:fs").readFileSync(0));
      require("node:assert/strict").equal(result.status, "DRAFT");
      require("node:assert/strict").equal(result.revision, 1);
    '
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/roster-publish-request.json" "$center/publish" | node -e '
      const result = JSON.parse(require("node:fs").readFileSync(0));
      require("node:assert/strict").equal(result.status, "PUBLISHED");
      require("node:assert/strict").equal(result.revision, 2);
    '
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -X PUT --data-binary "@$fixture/roster-pending-request.json" "$center/draft" | node -e '
      const result = JSON.parse(require("node:fs").readFileSync(0));
      require("node:assert/strict").equal(result.status, "DRAFT");
    '
  curl -fsS -b "$credentials" "$center?$published" >"$fixture/roster-published-before.json"
  curl -fsS -b "$credentials" "$center?$pending" >"$fixture/roster-pending-before.json"
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const expected = JSON.parse(fs.readFileSync(process.argv[1])).entries;
    const roster = JSON.parse(fs.readFileSync(0)).collections.roster;
    const rows = expected.map(entry => roster.find(row => row.id === entry.id));
    for (let i = 0; i < rows.length; i++) {
      assert.ok(rows[i], "Published split row missing");
      for (const [key, value] of Object.entries(expected[i])) assert.equal(rows[i].d[key], value);
      assert.equal(rows[i].d.deletedAt, undefined);
    }
    process.stdout.write(JSON.stringify(rows));
  ' "$fixture/roster-published-request.json" >"$fixture/roster-split-before.json"
}

assert_rollback_roster_metadata() {
  local center="$endpoint/api/v1/roster-center"
  local scope='stationId=gaza&departmentId=newsroom'
  local key date
  for key in published pending; do
    if [[ "$key" == published ]]; then date=2099-01-05; else date=2099-01-06; fi
    curl -fsS -b "$credentials" "$center?$scope&from=$date&to=$date" | node -e '
      const fs = require("node:fs"), assert = require("node:assert/strict");
      const expected = JSON.parse(fs.readFileSync(process.argv[1]));
      const actual = JSON.parse(fs.readFileSync(0));
      const request = JSON.parse(fs.readFileSync(process.argv[2]));
      const policy = JSON.parse(fs.readFileSync(process.argv[3])).policy;
      assert.deepEqual(actual.policy, policy);
      assert.deepEqual(actual.draft, expected.draft, "Roster draft metadata changed");
      assert.equal(actual.draft.status, process.argv[4]);
      assert.equal(actual.draft.eventName, request.eventName);
      assert.equal(actual.draft.entries.length, request.entries.length);
      assert.deepEqual(actual.draft.entries.map(row => row.id), request.entries.map(row => row.id));
    ' "$fixture/roster-$key-before.json" "$fixture/roster-$key-request.json" \
      "$fixture/roster-policy-request.json" "$(if [[ "$key" == published ]]; then echo PUBLISHED; else echo DRAFT; fi)"
  done
}

assert_rollback_roster_rows() {
  local stage="$1"
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const [dir, stage] = process.argv.slice(1);
    const expected = JSON.parse(fs.readFileSync(dir + "/roster-split-before.json"));
    if (stage === "all") expected.push(JSON.parse(fs.readFileSync(dir + "/roster-legacy-saved.json")), JSON.parse(fs.readFileSync(dir + "/roster-legacy-copy-saved.json")));
    const pending = JSON.parse(fs.readFileSync(dir + "/roster-pending-request.json")).entries[0];
    const roster = JSON.parse(fs.readFileSync(0)).collections.roster;
    for (const row of expected) {
      const actual = roster.find(r => r.id === row.id);
      assert.ok(actual, "A published roster assignment disappeared");
      assert.equal(actual.v, row.v, "A published row revision changed");
      assert.deepEqual(actual.d, row.d, "A published roster assignment was modified");
    }
    assert.ok(!roster.some(row => row.id === pending.id), "Unpublished roster row leaked into sync");
  ' "$fixture" "$stage"
  curl -fsS -c "$fixture/roster-worker-cookies" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d '{"email":"roster-rehearsal@example.invalid","password":"RotatedWorker2026"}' "$endpoint/api/v1/auth/login" >/dev/null
  curl -fsS -b "$fixture/roster-worker-cookies" "$endpoint/api/v1/my-roster?from=2099-01-05&to=2099-01-12" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const [dir, stage] = process.argv.slice(1);
    const expected = JSON.parse(fs.readFileSync(dir + "/roster-split-before.json"));
    if (stage === "all") expected.push(JSON.parse(fs.readFileSync(dir + "/roster-legacy-saved.json")), JSON.parse(fs.readFileSync(dir + "/roster-legacy-copy-saved.json")));
    const { shifts, userId } = JSON.parse(fs.readFileSync(0));
    assert.equal(userId, fs.readFileSync(dir + "/roster-worker-id", "utf8"));
    assert.equal(shifts.length, expected.length, "Employee roster omitted or exposed shifts");
    for (const { d } of expected) {
      const shift = shifts.find(s => s.id === d.id);
      assert.ok(shift, "Published shift unavailable to employee");
      assert.equal(shift.date, d.date);
      assert.equal(shift.start, d.startTime);
      assert.equal(shift.end, d.endTime);
      assert.equal(shift.label, d.shiftLabel);
    }
  ' "$fixture" "$stage"
}

exercise_legacy_roster_writes() {
  # A legitimate unrelated legacy insert must preserve both new ids. An
  # in-place update of a 9.6 split id is rejected by the old validator.
  node -e '
    const fs = require("node:fs");
    const dir = process.argv[1];
    const [row] = JSON.parse(fs.readFileSync(dir + "/roster-split-before.json"));
    const { assignmentId, createdBy, ...old } = row.d;
    const legacy = { ...old, date: "2099-01-07", startTime: "07:00", endTime: "08:00", shiftLabel: "Legacy compatibility fixture" };
    legacy.id = [legacy.date, legacy.departmentId, legacy.shift, legacy.userId].join(":");
    fs.writeFileSync(dir + "/roster-legacy-insert.json", JSON.stringify({ ops: [{ c: "roster", id: legacy.id, op: "upsert", d: legacy }] }));
    // Reproduce the precise old previewRosterCopy shape: it carries assignmentId but computes the old base id.
    const { createdBy: _actor, ...original } = row.d;
    const copied = { ...original, date: "2099-01-12" };
    copied.id = [copied.date, copied.departmentId, copied.shift, copied.userId].join(":");
    fs.writeFileSync(dir + "/roster-legacy-copy.json", JSON.stringify({ ops: [{ c: "roster", id: copied.id, op: "upsert", d: copied }] }));
    fs.writeFileSync(dir + "/roster-legacy-edit.json", JSON.stringify({ ops: [{ c: "roster", id: row.id, op: "upsert", baseV: row.v, d: { ...row.d, notes: "Unsafe old edit" } }] }));
  ' "$fixture"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/roster-legacy-edit.json" "$endpoint/api/v1/data/sync" | node -e '
      const { results } = JSON.parse(require("node:fs").readFileSync(0));
      const assert = require("node:assert/strict");
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, false, "Old release must not silently overwrite a split id");
      assert.match(results[0].message, /معرّف المناوبة غير متطابق/);
    '
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/roster-legacy-insert.json" "$endpoint/api/v1/data/sync" | node -e '
      const { results } = JSON.parse(require("node:fs").readFileSync(0));
      const assert = require("node:assert/strict");
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, true, JSON.stringify(results));
      process.stdout.write(JSON.stringify(results[0].row));
    ' >"$fixture/roster-legacy-saved.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/roster-legacy-copy.json" "$endpoint/api/v1/data/sync" | node -e '
      const { results } = JSON.parse(require("node:fs").readFileSync(0));
      const assert = require("node:assert/strict");
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, true, JSON.stringify(results));
      assert.equal(results[0].row.d.assignmentId, "early", "Old copy shape no longer reproduced");
      process.stdout.write(JSON.stringify(results[0].row));
    ' >"$fixture/roster-legacy-copy-saved.json"
  echo 'Verified legacy read and independent write preserve both split shifts; old split edit rejected and legacy copy shape reproduced in fixture.'
}

repair_rollback_roster_copy() {
  # No startup mutation: after forward upgrade, an authorized explicit edit
  # repairs only a persisted base-id row carrying an inherited suffix.
  node -e '
    const fs = require("node:fs");
    const row = JSON.parse(fs.readFileSync(process.argv[1]));
    process.stdout.write(JSON.stringify({ ops: [{ c: "roster", id: row.id, op: "upsert", baseV: row.v, d: { ...row.d, notes: "Reviewed after upgrade" } }] }));
  ' "$fixture/roster-legacy-copy-saved.json" >"$fixture/roster-copy-repair.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/roster-copy-repair.json" "$endpoint/api/v1/data/sync" | node -e '
      const fs = require("node:fs"), assert = require("node:assert/strict");
      const old = JSON.parse(fs.readFileSync(process.argv[1]));
      const { results } = JSON.parse(fs.readFileSync(0));
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, true, JSON.stringify(results));
      const actual = results[0].row;
      const { assignmentId: _, ...expected } = old.d;
      assert.equal(actual.id, old.id, "Legacy copy identity changed");
      assert.deepEqual(actual.d, { ...expected, notes: "Reviewed after upgrade" });
      assert.ok(actual.v > old.v);
      process.stdout.write(JSON.stringify(actual));
    ' "$fixture/roster-legacy-copy-saved.json" >"$fixture/roster-legacy-copy-repaired.json"
  mv "$fixture/roster-legacy-copy-repaired.json" "$fixture/roster-legacy-copy-saved.json"
  echo 'Verified authorized forward edit repairs only the legacy copied row; no assignment id rewrite.'
}

# 9.6 can read the retained folder row, but it does not understand the new folder
# trash type. This is an explicitly read-only downgrade for media, folders and trash.
rehearsal_media_folder_compatibility() {
  [[ "$RELEASE_VERSION" == 9.7.0 && "$pinned_tag" == v9.6.0 ]]
}

write_rollback_media_folder_fixture() {
  local endpoint_data="$endpoint/api/v1/data"
  # A tiny original fixture image, not a provider asset; no remote-storage destination.
  node -e 'process.stdout.write(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Ff6kAAAAASUVORK5CYII=", "base64"))' >"$fixture/folder-trash-image.png"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: image/png' \
    -H 'X-File-Name: rollback-folder-image.png' --data-binary "@$fixture/folder-trash-image.png" "$endpoint/api/v1/media/upload" | node -e '
      const assert = require("node:assert/strict"), fs = require("node:fs");
      const { id, url } = JSON.parse(fs.readFileSync(0)).data;
      assert.match(id, /^upl-[A-Za-z0-9_-]+$/);
      assert.equal(url, "/api/v1/media/files/" + id);
      fs.writeFileSync(process.argv[1] + "/folder-trash-upload-id", id);
      fs.writeFileSync(process.argv[1] + "/folder-trash-url", url);
    ' "$fixture"
  curl -fsS -b "$credentials" "$endpoint/api/v1/auth/me" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const { user } = JSON.parse(fs.readFileSync(0));
    assert.ok(user?.id);
    const folder = { id: "rollback-folder-probe", name: "Rollback folder fixture", parentId: null, ownerId: user.id, stationId: user.stationId || null };
    const media = { id: "rollback-folder-media", title: "Rollback folder file", fileName: "rollback-folder-image.png", mediaType: "IMAGE",
      url: fs.readFileSync(process.argv[1] + "/folder-trash-url", "utf8"), folderId: folder.id, ownerId: user.id, uploadedById: user.id, tags: [] };
    process.stdout.write(JSON.stringify({ ops: [
      { c: "mediaFolders", op: "upsert", id: folder.id, d: folder },
      { c: "media", op: "upsert", id: media.id, d: media }
    ] }));
  ' "$fixture" >"$fixture/folder-trash-create.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/folder-trash-create.json" "$endpoint_data/sync" | node -e '
      const fs = require("node:fs"), assert = require("node:assert/strict");
      const { results } = JSON.parse(fs.readFileSync(0));
      assert.equal(results.length, 2);
      assert.ok(results.every(result => result.ok), JSON.stringify(results));
      const [folder, media] = results.map(result => result.row);
      assert.equal(folder.id, "rollback-folder-probe");
      assert.equal(media.id, "rollback-folder-media");
      assert.equal(media.d.folderId, folder.id);
      fs.writeFileSync(process.argv[1] + "/folder-active.json", JSON.stringify(folder));
      fs.writeFileSync(process.argv[1] + "/folder-media-active.json", JSON.stringify(media));
      process.stdout.write(JSON.stringify({ ops: [{ c: "media", op: "upsert", id: media.id, baseV: media.v,
        d: { ...media.d, deletedAt: new Date().toISOString() } }] }));
    ' "$fixture" >"$fixture/folder-media-delete.json"
  curl -fsS -b "$credentials" "$endpoint$(cat "$fixture/folder-trash-url")" -o "$fixture/folder-active-download.png"
  cmp "$fixture/folder-trash-image.png" "$fixture/folder-active-download.png"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/folder-media-delete.json" "$endpoint_data/sync" | node -e '
      const fs = require("node:fs"), assert = require("node:assert/strict");
      const { results } = JSON.parse(fs.readFileSync(0));
      assert.equal(results.length, 1); assert.ok(results[0].ok, JSON.stringify(results));
      const row = results[0].row;
      assert.ok(Number.isFinite(Date.parse(row.d.deletedAt)));
      assert.equal(row.d.folderId, "rollback-folder-probe");
      fs.writeFileSync(process.argv[1] + "/folder-media-trash.json", JSON.stringify(row));
      const folder = JSON.parse(fs.readFileSync(process.argv[1] + "/folder-active.json"));
      process.stdout.write(JSON.stringify({ ops: [{ c: "mediaFolders", op: "delete", id: folder.id, baseV: folder.v }] }));
    ' "$fixture" >"$fixture/folder-delete.json"
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    --data-binary "@$fixture/folder-delete.json" "$endpoint_data/sync" | node -e '
      const fs = require("node:fs"), assert = require("node:assert/strict");
      const { results } = JSON.parse(fs.readFileSync(0));
      assert.equal(results.length, 1); assert.ok(results[0].ok, JSON.stringify(results));
      const row = results[0].row;
      assert.equal(row.id, "rollback-folder-probe");
      assert.ok(Number.isSafeInteger(row.v) && row.v > 1);
      fs.writeFileSync(process.argv[1] + "/folder-trash-version", String(row.v));
    ' "$fixture"
}

# Direct HTTP must not bypass the media trash. Bytes are checked from the private
# mounted data path below without using an HTTP route that makes trashed media live.
assert_rollback_media_folder_file_hidden() {
  local code
  code="$(curl -sS -b "$credentials" -o /dev/null -w '%{http_code}' "$endpoint$(cat "$fixture/folder-trash-url")")"
  test "$code" = 404
}

assert_rollback_media_folder_trash() {
  curl -fsS -b "$credentials" "$endpoint/api/v1/trash?section=media" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const { data } = JSON.parse(fs.readFileSync(0));
    const folder = data.items.find(item => item.collection === "mediaFolders" && item.id === "rollback-folder-probe");
    const media = data.items.find(item => item.collection === "media" && item.id === "rollback-folder-media");
    const expectedMedia = JSON.parse(fs.readFileSync(process.argv[1] + "/folder-media-trash.json"));
    assert.ok(folder && media, "Both original records must remain in trash");
    assert.equal(folder.version, Number(fs.readFileSync(process.argv[1] + "/folder-trash-version", "utf8")));
    assert.equal(folder.title, "Rollback folder fixture");
    assert.equal(folder.retentionDays, 0, "Folders must not be scheduled for permanent removal");
    assert.equal(media.version, expectedMedia.v);
    assert.equal(media.deletedAt, expectedMedia.d.deletedAt);
    assert.ok(media.dependencies?.some(link => link.label === "مجلد الوسائط الأصلي" && link.unavailable === 1));
  ' "$fixture"
  assert_rollback_media_folder_file_hidden
}

# Inspect only the two synthetic entity rows and their registered upload. Full
# row metadata (versions, soft-delete timestamps, links) and bytes must agree.
# No data is written by these psql/node reads; IDs are constants or validated.
capture_rollback_media_folder_storage() {
  local schema="$1" output="$2" upload_id stored_name
  [[ "$schema" =~ ^[a-z][a-z0-9_]{0,59}$ ]]
  upload_id="$(cat "$fixture/folder-trash-upload-id")"
  [[ "$upload_id" =~ ^upl-[A-Za-z0-9_-]+$ ]]
  compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d madar -Atc \
    "SELECT json_build_object('entities', (SELECT json_agg(row_to_json(e) ORDER BY e.collection,e.id) FROM \"$schema\".entities e WHERE (e.collection='mediaFolders' AND e.id='rollback-folder-probe') OR (e.collection='media' AND e.id='rollback-folder-media')), 'upload', (SELECT row_to_json(u) FROM \"$schema\".uploads u WHERE u.id='$upload_id'))" >"$output"
  stored_name="$(node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const [snapshot, fixture, id] = process.argv.slice(1);
    const { entities, upload } = JSON.parse(fs.readFileSync(snapshot));
    assert.equal(entities.length, 2);
    const folder = entities.find(row => row.collection === "mediaFolders");
    const media = entities.find(row => row.collection === "media");
    assert.equal(folder.id, "rollback-folder-probe"); assert.equal(media.id, "rollback-folder-media");
    assert.equal(Number(folder.deleted), 0); assert.equal(Number(media.deleted), 0);
    // PostgreSQL migrated entities.data to JSONB; row_to_json embeds objects.
    const f = folder.data, m = media.data;
    assert.ok(f && typeof f === "object" && !Array.isArray(f));
    assert.ok(m && typeof m === "object" && !Array.isArray(m));
    assert.ok(Number.isFinite(Date.parse(f.deletedAt))); assert.ok(Number.isFinite(Date.parse(m.deletedAt)));
    assert.equal(m.folderId, f.id); assert.equal(m.url, "/api/v1/media/files/" + id);
    assert.equal(Number(folder.version), Number(fs.readFileSync(fixture + "/folder-trash-version", "utf8")));
    assert.equal(Number(media.version), JSON.parse(fs.readFileSync(fixture + "/folder-media-trash.json")).v);
    assert.equal(upload.id, id); assert.equal(upload.stored_name, id + ".png");
    assert.equal(Number(upload.size_bytes), fs.statSync(fixture + "/folder-trash-image.png").size);
    assert.equal(Number(upload.local_evicted), 0);
    process.stdout.write(upload.stored_name);
  ' "$output" "$fixture" "$upload_id")"
  [[ "$stored_name" == "$upload_id.png" ]]
  compose exec -T nrcs node -e 'process.stdout.write(require("node:fs").readFileSync("/data/uploads/" + process.argv[1]))' "$stored_name" >"$fixture/folder-trash-disk-image.png"
  cmp "$fixture/folder-trash-image.png" "$fixture/folder-trash-disk-image.png"
}

assert_rollback_media_folder_storage() {
  local schema="$1" stage="$2"
  [[ "$stage" == legacy || "$stage" == forward ]]
  capture_rollback_media_folder_storage "$schema" "$fixture/folder-trash-$stage.json"
  node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict");
    const read = file => JSON.parse(fs.readFileSync(file));
    assert.deepEqual(read(process.argv[1]), read(process.argv[2]), "Folder/media/upload metadata changed after image switch");
  ' "$fixture/folder-trash-before.json" "$fixture/folder-trash-$stage.json"
}

assert_rollback_media_folder_legacy_readonly() {
  # Never send a sync, restore, purge or other media/folder mutation to the old image.
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const assert = require("node:assert/strict");
    const { collections } = JSON.parse(require("node:fs").readFileSync(0));
    assert.ok(!collections.mediaFolders.some(row => row.id === "rollback-folder-probe" && !row.d?.deletedAt && !row.deleted));
    assert.ok(!collections.media.some(row => row.id === "rollback-folder-media" && !row.d?.deletedAt && !row.deleted));
  '
  assert_rollback_media_folder_file_hidden
  echo 'Pinned 9.6 read only: no writes to folders, assets or trash.'
}

restore_rollback_media_folder_fixture() {
  local folder_version media_version
  folder_version="$(cat "$fixture/folder-trash-version")"
  media_version="$(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync(process.argv[1])).v))' "$fixture/folder-media-trash.json")"
  [[ "$folder_version" =~ ^[1-9][0-9]*$ && "$media_version" =~ ^[1-9][0-9]*$ ]]
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d "{\"baseV\":$folder_version}" "$endpoint/api/v1/trash/mediaFolders/rollback-folder-probe/restore" | node -e 'require("node:assert/strict").equal(JSON.parse(require("node:fs").readFileSync(0)).success, true)'
  # Restoring a folder does not implicitly restore a file or change its version.
  curl -fsS -b "$credentials" "$endpoint/api/v1/trash?section=media" | node -e '
    const { data } = JSON.parse(require("node:fs").readFileSync(0)); const assert = require("node:assert/strict");
    assert.ok(!data.items.some(item => item.id === "rollback-folder-probe"));
    assert.equal(data.items.find(item => item.id === "rollback-folder-media")?.version, Number(process.argv[1]));
  ' "$media_version"
  assert_rollback_media_folder_file_hidden
  curl -fsS -b "$credentials" -H 'X-NRCS-Client: web' -H 'Content-Type: application/json' \
    -d "{\"baseV\":$media_version}" "$endpoint/api/v1/trash/media/rollback-folder-media/restore" | node -e 'require("node:assert/strict").equal(JSON.parse(require("node:fs").readFileSync(0)).success, true)'
  curl -fsS -b "$credentials" "$endpoint/api/v1/data" | node -e '
    const fs = require("node:fs"), assert = require("node:assert/strict"); const { collections } = JSON.parse(fs.readFileSync(0));
    const folder = collections.mediaFolders.find(row => row.id === "rollback-folder-probe");
    const media = collections.media.find(row => row.id === "rollback-folder-media");
    const originals = [JSON.parse(fs.readFileSync(process.argv[1] + "/folder-active.json")), JSON.parse(fs.readFileSync(process.argv[1] + "/folder-media-active.json"))];
    for (const [i, row] of [folder, media].entries()) {
      assert.ok(row && !row.deleted && !row.d.deletedAt, "Original record was not restored");
      assert.equal(row.id, originals[i].id);
      assert.deepEqual(row.d, { ...originals[i].d, deletedAt: null });
    }
    assert.equal(media.d.folderId, folder.id);
  ' "$fixture"
  curl -fsS -b "$credentials" "$endpoint$(cat "$fixture/folder-trash-url")" -o "$fixture/folder-restored-download.png"
  cmp "$fixture/folder-trash-image.png" "$fixture/folder-restored-download.png"
  echo 'Verified 9.6→9.7→9.6 (read-only media)→9.7; retained same folder, file, link, upload metadata and bytes. No purge.'
}
