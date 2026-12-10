#!/usr/bin/env bash
# Run from the pinned candidate checkout; synthetic tests are checker fixtures only.
set -eo pipefail
d="${1:-.}"
scratch="$(mktemp -d)"
trap 'rm -f -- "$scratch/backlog.md" "$scratch/notes.ts" "$scratch/package.json" "$scratch/ledger.json"; rmdir -- "$scratch"' EXIT
scope="$d/docs/releases/7.4.0-scope.json"; backlog="$d/docs/releases/7.5.0-backlog.md"; search="$d/docs/MADAR-7.5.0-UNIVERSAL-SEARCH.md"; pkg="$d/package.json"; candidate=d4909e5abac143adb29f0c59002bfc4d4920b2d3
f() { node --input-type=commonjs -e 'const fs=require("node:fs");
const [scope,search,sha,mode]=process.argv.slice(1);
const s=JSON.parse(fs.readFileSync(scope));const items={};
for(const p of [...s.requiredCaseGroups.flatMap(g=>g.cases),...s.additional,...[...fs.readFileSync(search,'\''utf8'\'').matchAll(/^\| (USE-[A-Z0-9]+) \|/gm)].map(x=>({id:x[1],requirements:[{id:x[1]}]}))]){
 const row=items[p.id]={status:'\''accepted'\'',exposure:'\''internal'\''};
 if(!p.requirements){row.criteriaApproval='\''fixture-only'\'';row.formalizedCriteria=p.draftRequirements??[{id:'\''test-'\''+p.id}];}
 if(p.id==='\''USE-G03'\'')row.relatedTo='\''G03'\'';
 row.evidence=(p.requirements??row.formalizedCriteria).map(q=>({candidate:sha,caseId:q.id,status:'\''pass'\'',results:{passed:1,failed:0,skipped:0},roles:q.roles,engines:q.engines,devices:q.devices,partners:q.partners,
  runs:(q.pointers??['\''local-log'\'']).map(kind=>kind==='\''workflow'\''?{kind,ref:'\''https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/1234'\''}:{kind,ref:'\''fixture.log'\'',sha256:'\''f'\''.repeat(64)})}));
}
Object.assign(items['\''F02'\''],{exposure:'\''optional'\'',location:'\''test-screen'\'',activation:'\''test-mode'\'',noteText:'\''fixture in test-screen after test-mode'\''});
if (mode==='\''missing'\'') delete items['\''W01'\''];
if (mode==='\''unknown'\'') items['\''made-up'\'']=items.W02;
if (mode==='\''wrong-sha'\'') items.G03.evidence[0].candidate='\''b'\''.repeat(40);
if (mode==='\''no-partner'\'') items.F06.evidence[1].partners=[];
if (mode==='\''wrong-current-item'\'') items.F02.status='\''blocked'\'';
if (mode==='\''optional-condition'\'') delete items.F02.activation;
if (mode==='\''draft-accepted'\'') delete items.W13.criteriaApproval;
if (mode==='\''historical'\'') items.F02.exposure='\''historical-7.4'\'';
if (mode==='\''deferred'\'') Object.assign(items.W02,{status:'\''deferred'\'',ownerDecision:'\''fixture only'\'',reason:'\''fixture only'\''});
console.log(JSON.stringify({schemaVersion:1,version:'\''7.5.0'\'',candidate:sha,items}));' "$scope" "$search" "$candidate" "$1"; }
b() {
  case "$1" in
    missing-backlog) sed '/^| `W01` |/d' "$backlog";;
    missing-leaf) sed 's/`scope-revoke-open-read-write-export-sse`/`wrong-leaf`/' "$backlog";;
    *) cat "$backlog";;
  esac
}
v() {
  local mode="$1"
  b "$mode" >"$scratch/backlog.md"
  # Use two synthetic notes. The fixture must also run after the version bump.
  cat >"$scratch/notes.ts" <<'EOF'
    version: '7.5.0',
    items: [{ kind: 'new', text: 'fixture in test-screen after test-mode' }]
    version: '7.4.0',
    items: [{ kind: 'new', text: 'separate historical note' }]
EOF
  sed -E 's/"version": "[0-9]+\.[0-9]+\.[0-9]+"/"version": "7.5.0"/' "$pkg" >"$scratch/package.json"
  f "$mode" >"$scratch/ledger.json"
  node "$d/scripts/check-7.5-traceability.mjs" "$scope" "$scratch/backlog.md" "$search" \
    "$scratch/notes.ts" "$scratch/package.json" "$candidate" "$scratch/ledger.json"
}
check_negative() { local out; out=$(v "$1" 2>&1) && { echo "ERROR succeeded $1"; exit 1; }; grep -F "$2" <<<"$out"; }
v green | grep -F '"completeScope":true'
check_negative deferred 'scope: deferred items do not satisfy complete 7.5 acceptance'
check_negative missing 'W01: missing ledger item'
check_negative unknown 'made-up: unknown ledger ID'
check_negative wrong-sha 'G03: missing exact-candidate evidence: scope-revoke-open-read-write-export-sse'
check_negative no-partner 'F06: missing exact-candidate evidence: aq-istanbul-joint-phase-0-1-week-and-retry'
check_negative wrong-current-item 'F02: do not advertise unaccepted or already released work as new'
check_negative optional-condition 'F02: optional note must include the activation condition verbatim'
check_negative draft-accepted 'W13: must formalize and approve criteria first'
check_negative historical 'F02: historical/internal/blocked items must not cite a current release note'
check_negative missing-backlog 'W01: missing backlog row'
check_negative missing-leaf 'G03: missing or altered acceptance-leaf IDs'
