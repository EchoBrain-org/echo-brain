#!/usr/bin/env bash
# One-time clean-v1 Authority preparation plus resumable initial-owner onboarding.
# This wrapper deliberately owns the two EC2 Compose profiles and only the
# fixed clean-data paths below. It never reads Authority SQLite files.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DATA_DIR="$DEPLOY_DIR/clean-data"
PRIVATE_DIR="$DATA_DIR/private"
RELEASE_DIR="$DATA_DIR/release"
ENV_FILE="$DEPLOY_DIR/.env.clean-v1"
SETUP_FILE="$PRIVATE_DIR/onboard-clean-v1.conf"
RELEASE_FILE="$RELEASE_DIR/current.clean-v1.json"
CANDIDATE_FILE="$RELEASE_DIR/candidate.clean-v1.json"
CANDIDATE_SETUP_READINESS_DIR="$RELEASE_DIR/setup-readiness"
RUNTIME_PROFILES_DIR="$RELEASE_DIR/runtime-profiles"
RUNTIME_ENVIRONMENTS_DIR="$RELEASE_DIR/runtime-environments"
ACTIVE_RUNTIME_PROFILE_FILE="$RELEASE_DIR/runtime-profile.active"
OPERATION_LOCK_DIR="$DATA_DIR/.authority-operation-lock"
REHEARSAL_INPUTS_DIR="$DEPLOY_DIR/rehearsal-inputs"
RELEASE_TOOL="$DEPLOY_DIR/../release/clean-v1-release.py"
if [[ -f "$DEPLOY_DIR/release/clean-v1-release.py" ]]; then
  RELEASE_TOOL="$DEPLOY_DIR/release/clean-v1-release.py"
fi
RUNTIME_PROFILE_TOOL="$DEPLOY_DIR/../release/clean-v1-runtime-profile.py"
if [[ -f "$DEPLOY_DIR/release/clean-v1-runtime-profile.py" ]]; then
  RUNTIME_PROFILE_TOOL="$DEPLOY_DIR/release/clean-v1-runtime-profile.py"
fi
SETUP_COMMAND="services/organization-authority/dist/clean-founder-main.js"
EXTRACTION_ATTEMPT_COMMAND="services/organization-authority/dist/clean-extraction-attempts-main.js"
RUNTIME_UID=''
RUNTIME_GID=''
EXECUTOR_UID=''
ACTIVATION_LLM_SOURCE_BACKUP=''
ACTIVATION_LLM_ACTIVE_BACKUP=''
ACTIVATION_ROLLBACK_FAILURE_STAGE=''
ACTIVATION_CHILD_PID=''
OPERATION_LOCK_HELD=false
STAGING_RELEASE_GUARD_HELD=false
REHEARSAL_ARCHIVE=''
REHEARSAL_ARCHIVED_DATA=''
REHEARSAL_ROLLBACK_ARMED=false
REHEARSAL_RUNTIME_STOPPED=false
REHEARSAL_DATA_MUTATED=false
REHEARSAL_STAGE_DIRECTORY=''
REHEARSAL_STAGE_CAPTURED=false

fail() { printf 'onboard-clean-v1: %s\n' "$*" >&2; exit 1; }

release_operation_lock() {
  if [[ "$OPERATION_LOCK_HELD" == true ]]; then
    rm -f "$OPERATION_LOCK_DIR/owner-pid" >/dev/null 2>&1 || true
    rmdir "$OPERATION_LOCK_DIR" >/dev/null 2>&1 || true
    OPERATION_LOCK_HELD=false
  fi
  if [[ "$STAGING_RELEASE_GUARD_HELD" == true ]]; then
    rm -f "$DEPLOY_DIR/.staging-release-guard/owner-pid"
    rmdir "$DEPLOY_DIR/.staging-release-guard"
    STAGING_RELEASE_GUARD_HELD=false
  fi
}

acquire_operation_lock() {
  acquire_staging_release_guard "${1:-}"
  if ! mkdir -m 0700 "$OPERATION_LOCK_DIR" 2>/dev/null; then
    release_operation_lock
    fail 'another Authority activation or release operation is already in progress; follow the README operation-lock recovery steps if its owner was interrupted'
  fi
  OPERATION_LOCK_HELD=true
  if ! (umask 077; printf '%s\n' "$$" > "$OPERATION_LOCK_DIR/owner-pid"); then
    release_operation_lock
    fail 'could not record the Authority operation lock owner'
  fi
}

acquire_staging_release_guard() {
  local guard="$DEPLOY_DIR/.staging-release-guard"
  if [[ -n "${ECHO_CLEAN_PARENT_GUARD_PID:-}" ]]; then
    # Only the direct root child performing restore's resume may inherit its
    # guard. The parent keeps ownership through the final terminal-status check.
    [[ "${1:-}" == resume && ${EUID} -eq 0 && "$ECHO_CLEAN_PARENT_GUARD_PID" == "$PPID" ]] || \
      fail 'inherited restore guard is not bound to this root resume child'
    if ! python3 - "$guard" "$PPID" >/dev/null 2>&1 <<'PY'
import os, stat, sys
guard = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    state = os.fstat(guard)
    if state.st_uid != 0 or stat.S_IMODE(state.st_mode) != 0o700:
        raise SystemExit(1)
    owner = os.open('owner-pid', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=guard)
    with os.fdopen(owner, 'rb') as source:
        state = os.fstat(source.fileno())
        if not stat.S_ISREG(state.st_mode) or state.st_uid != 0 or state.st_nlink != 1:
            raise SystemExit(1)
        if stat.S_IMODE(state.st_mode) != 0o600 or source.read(33) != (sys.argv[2] + '\n').encode():
            raise SystemExit(1)
finally:
    os.close(guard)
PY
    then
      fail 'inherited restore guard owner or permissions are invalid'
    fi
    return 0
  fi
  mkdir -m 0700 "$guard" 2>/dev/null || fail 'a bounded staging release operation is in progress; preserve its root-owned guard'
  STAGING_RELEASE_GUARD_HELD=true
  if ! (umask 077; printf '%s\n' "$$" > "$guard/owner-pid"); then
    release_operation_lock
    fail 'could not record the root-owned staging release guard owner'
  fi
}

usage() {
  cat >&2 <<'EOF'
usage:
  onboard-clean-v1.sh doctor --input-dir <absolute-private-input-directory> [--staging-synthetic-meetings-dir <absolute-private-four-note-directory>]
  onboard-clean-v1.sh prepare --input-dir <absolute-private-input-directory> [--staging-synthetic-meetings-dir <absolute-private-four-note-directory>]
  onboard-clean-v1.sh stage-rehearsal-inputs --operation-id <onboarding-id> --artifact-sha256 <sha256> --input-dir <absolute-private-nonsecret-input-directory> --staging-synthetic-meetings-dir <absolute-private-four-note-directory>
  onboard-clean-v1.sh stage-rehearsal-inputs --operation-id <onboarding-id> --artifact-sha256 <sha256> --input-dir <absolute-private-nonsecret-input-directory> --staging-connector-rehearsal
  onboard-clean-v1.sh prepare-rehearsal --operation-id <onboarding-id>
  onboard-clean-v1.sh activate-provider-credentials --input-dir <absolute-private-provider-directory>
  onboard-clean-v1.sh replace-rehearsal --confirm-no-live-users [--reuse-provider-inputs <onboarding-id>]
  onboard-clean-v1.sh resume [--existing-slack-app <app-id> | --create-slack-app]
  onboard-clean-v1.sh continue-staged-initial-onboarding
  onboard-clean-v1.sh status
  onboard-clean-v1.sh extraction-attempts [--limit <count>]
  onboard-clean-v1.sh langsmith-tracing --project <project> --region <us|eu|apac|aws-us> (--hours <1..24> | --until-disabled) [--workspace-id <uuid>]
  onboard-clean-v1.sh langsmith-tracing --disable
  onboard-clean-v1.sh personal-claude <login|enable|status|disable>
  onboard-clean-v1.sh retry-extraction --admission-sha256 <sha256:digest> --review-lineage-id <rli_digest> --review-input-sha256 <sha256:digest> --expected-attempt <number> --expected-outcome <failed|succeeded|pending> --confirm-new-model-call [--recover-pending]
EOF
  exit 2
}

INPUT_MANIFEST_NAME='onboarding.clean-v1.json'
INPUT_RELEASE_NAME='release.json'
INPUT_RUNTIME_PROFILE_NAME='runtime-profile.json'
INPUT_OIDC_CONFIG_NAME='oidc-config.json'
INPUT_OIDC_SECRET_NAME='oidc-client-secret'
INPUT_NANGO_SECRET_KEY_NAME='nango-secret-key'
INPUT_LLM_CREDENTIAL_NAME='llm-credential'
STAGING_CONNECTOR_REHEARSAL_PROFILE_NAME='staging-connector-rehearsal.json'
STAGING_CONNECTOR_REHEARSAL_PROFILE_PATH="$PRIVATE_DIR/$STAGING_CONNECTOR_REHEARSAL_PROFILE_NAME"

input_dir=''
input_release=''
input_runtime_profile=''
input_oidc_config=''
input_oidc_secret=''
input_nango_secret_key=''
input_llm_credential=''
input_runtime_user=''
input_organization_name=''
input_owner_display_name=''
input_owner_email=''
input_authority_host=''
input_aws_region=''
input_nango_integration=''
input_staging_connector_rehearsal_enabled=false
input_staging_connector_rehearsal_sha256=disabled
input_staging_synthetic_meetings_dir=''
STAGING_MEETING_FILES=(
  01-revenue-signal-calibration.json
  02-data-handling-review.json
  03-implementation-capacity-triage.json
  04-commercial-exception-review.json
)

portable_stat_mode() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

portable_stat_uid() {
  stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"
}

portable_stat_nlink() {
  stat -c '%h' "$1" 2>/dev/null || stat -f '%l' "$1"
}

require_rehearsal_operation_id() {
  [[ "$1" =~ ^onboarding-[a-z0-9][a-z0-9-]{7,63}$ ]] || \
    fail 'rehearsal operation id is invalid'
}

require_rehearsal_artifact_sha256() {
  [[ "$1" =~ ^[a-f0-9]{64}$ ]] || fail 'rehearsal artifact sha256 is invalid'
}

rehearsal_stage_dir() {
  require_rehearsal_operation_id "$1"
  printf '%s/%s\n' "$REHEARSAL_INPUTS_DIR" "$1"
}

require_regular_private_file() {
  local path="$1"
  [[ -f "$path" && ! -L "$path" ]] || return 1
  [[ "$(portable_stat_uid "$path")" == "$(id -u)" ]] || return 1
  [[ "$(portable_stat_mode "$path")" == 600 ]] || return 1
  [[ "$(portable_stat_nlink "$path")" == 1 ]] || return 1
}

check_rehearsal_nonsecret_input_dir() {
  [[ "$input_dir" = /* && -d "$input_dir" && ! -L "$input_dir" ]] || return 1
  [[ "$(portable_stat_uid "$input_dir")" == "$(id -u)" ]] || return 1
  [[ "$(portable_stat_mode "$input_dir")" == 700 ]] || return 1
  local name path
  local -a expected=("$INPUT_MANIFEST_NAME" "$INPUT_RELEASE_NAME" "$INPUT_RUNTIME_PROFILE_NAME")
  for name in "${expected[@]}"; do
    path="$input_dir/$name"
    require_regular_private_file "$path" || return 1
  done
  shopt -s nullglob dotglob
  local entries=("$input_dir"/*)
  shopt -u nullglob dotglob
  [[ ${#entries[@]} -eq ${#expected[@]} ]] || return 1
  input_release="$input_dir/$INPUT_RELEASE_NAME"
  input_runtime_profile="$input_dir/$INPUT_RUNTIME_PROFILE_NAME"
}

check_rehearsal_source_selection() {
  local connector_mode="$1"
  validate_staging_connector_rehearsal_selection || return 1
  [[ "$input_staging_connector_rehearsal_enabled" == "$connector_mode" ]] || return 1
  if [[ "$connector_mode" == true ]]; then
    runtime_profile_supports_staging_connector_rehearsal "$input_runtime_profile"
    return
  fi
  [[ -n "$input_staging_synthetic_meetings_dir" ]] || return 1
  check_staging_meeting_input
}

validate_rehearsal_inputs() {
  read_input_manifest && check_rehearsal_source_selection "$1" && \
    python3 "$RELEASE_TOOL" validate "$input_release" >/dev/null && \
    validate_runtime_profile_tuple "$input_release" "$input_runtime_profile"
}

runtime_profile_supports_staging_connector_rehearsal() {
  python3 -I - "$1" <<'PY'
import json, sys
try:
    value = json.load(open(sys.argv[1], encoding='utf-8'))
    compose = value['files']['compose.clean-v1.yaml']
    assert 'ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE: "${ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE:-}"' in compose
except Exception:
    raise SystemExit(1)
PY
}

rehearsal_stage_marker() {
  printf '%s/stage.json\n' "$1"
}

require_safe_rehearsal_stage() {
  local stage="$1" marker
  [[ -d "$REHEARSAL_INPUTS_DIR" && ! -L "$REHEARSAL_INPUTS_DIR" ]] || return 1
  [[ "$(portable_stat_uid "$REHEARSAL_INPUTS_DIR")" == "$(id -u)" && "$(portable_stat_mode "$REHEARSAL_INPUTS_DIR")" == 700 ]] || return 1
  [[ -d "$stage" && ! -L "$stage" ]] || return 1
  [[ "$(portable_stat_uid "$stage")" == "$(id -u)" && "$(portable_stat_mode "$stage")" == 700 ]] || return 1
  marker="$(rehearsal_stage_marker "$stage")"
  [[ -f "$marker" && ! -L "$marker" && "$(portable_stat_uid "$marker")" == "$(id -u)" && "$(portable_stat_mode "$marker")" == 600 && "$(portable_stat_nlink "$marker")" == 1 ]]
}

write_rehearsal_stage_marker() {
  local stage="$1" state="$2" operation_id="${3:-}" artifact_sha256="${4:-}" connector_mode="${5:-}"
  local temporary marker
  marker="$(rehearsal_stage_marker "$stage")"
  if [[ -z "$operation_id" ]]; then
    stage_material_matches_marker "$stage" || return 1
  fi
  temporary="$(mktemp "$stage/.stage.XXXXXX")" || return 1
  if ! python3 - "$temporary" "$stage" "$state" "$operation_id" "$artifact_sha256" "$connector_mode" \
    "$input_runtime_user" "$input_owner_email" "$input_authority_host" "$input_aws_region" "$input_nango_integration" <<'PY'
import hashlib, json, os, stat, sys
path, stage, state, operation_id, artifact, connector_mode, runtime_user, owner_email, host, region, integration = sys.argv[1:]
if state not in {'staged', 'captured', 'reset', 'completed'}:
    raise SystemExit(1)
try:
    if operation_id:
        if state != 'staged' or connector_mode not in {'true', 'false'}:
            raise SystemExit(1)
        directories = ['nonsecret'] if connector_mode == 'true' else ['nonsecret', 'meetings']
        files = {}
        for directory in directories:
            for name in sorted(os.listdir(os.path.join(stage, directory))):
                item = os.path.join(stage, directory, name)
                status = os.lstat(item)
                if not stat.S_ISREG(status.st_mode) or status.st_uid != os.geteuid() or stat.S_IMODE(status.st_mode) != 0o600 or status.st_nlink != 1:
                    raise SystemExit(1)
                with open(item, 'rb') as source:
                    files[f'{directory}/{name}'] = hashlib.sha256(source.read()).hexdigest()
        value = {
            'schema_version': 1,
            'kind': 'echo-clean-v1-rehearsal-stage-v1',
            'operation_id': operation_id,
            'artifact_sha256': artifact,
            'runtime_user': runtime_user,
            'owner_email': owner_email,
            'authority_host': host,
            'aws_region': region,
            'nango_integration_key': integration,
            'file_sha256': files,
        }
        if connector_mode == 'true':
            value['staging_connector_rehearsal'] = True
    else:
        with open(os.path.join(stage, 'stage.json'), encoding='utf-8') as source:
            value = json.load(source)
        value.pop('content_telemetry', None)
    value['state'] = state
    with open(path, 'w', encoding='utf-8') as target:
        json.dump(value, target, sort_keys=True, separators=(',', ':'))
        target.write('\n')
    os.chmod(path, 0o600)
except (OSError, ValueError):
    raise SystemExit(1)
PY
  then
    rm -f -- "$temporary"
    return 1
  fi
  mv -f -- "$temporary" "$marker" || { rm -f -- "$temporary"; return 1; }
}

read_rehearsal_stage_marker() {
  local stage="$1"
  python3 -I - "$(rehearsal_stage_marker "$stage")" <<'PY'
import json, re, sys
try:
    value = json.load(open(sys.argv[1], encoding='utf-8'))
    expected = {'schema_version', 'kind', 'state', 'operation_id', 'artifact_sha256', 'runtime_user', 'owner_email', 'authority_host', 'aws_region', 'nango_integration_key', 'file_sha256'}
    # Receipts written before 2026-10-19 also carry the retired content telemetry setting.
    connector_mode = 'staging_connector_rehearsal' in value
    if connector_mode:
        assert value['staging_connector_rehearsal'] is True and 'content_telemetry' not in value
    assert set(value) - {'content_telemetry', 'staging_connector_rehearsal'} == expected
    assert isinstance(value.get('content_telemetry'), (bool, type(None)))
    assert value['schema_version'] == 1 and value['kind'] == 'echo-clean-v1-rehearsal-stage-v1'
    assert value['state'] in {'staged', 'captured', 'reset', 'completed'}
    assert re.fullmatch(r'onboarding-[a-z0-9][a-z0-9-]{7,63}', value['operation_id'])
    assert len(value['artifact_sha256']) == 64 and all(char in '0123456789abcdef' for char in value['artifact_sha256'])
    names = {'nonsecret/onboarding.clean-v1.json', 'nonsecret/release.json', 'nonsecret/runtime-profile.json'}
    if not connector_mode:
        names.update({'meetings/01-revenue-signal-calibration.json', 'meetings/02-data-handling-review.json', 'meetings/03-implementation-capacity-triage.json', 'meetings/04-commercial-exception-review.json'})
    assert set(value['file_sha256']) == names
    assert all(isinstance(item, str) and len(item) == 64 and all(char in '0123456789abcdef' for char in item) for item in value['file_sha256'].values())
    for key in expected - {'schema_version', 'file_sha256'}:
        assert isinstance(value[key], str) and '\n' not in value[key] and '\r' not in value[key]
    print(value['state'])
    print(value['operation_id'])
    print(value['artifact_sha256'])
    print(value['runtime_user'])
    print(value['owner_email'])
    print(value['authority_host'])
    print(value['aws_region'])
    print(value['nango_integration_key'])
    print('true' if connector_mode else 'false')
except Exception:
    raise SystemExit(1)
PY
}

stage_material_matches_marker() (
  local stage="$1" marker_values manifest_identity
  require_safe_rehearsal_stage "$stage" || return 1
  marker_values="$(read_rehearsal_stage_marker "$stage")" || return 1
  python3 -I - "$(rehearsal_stage_marker "$stage")" "$stage" <<'PY' || return 1
import hashlib, json, os, stat, sys
try:
    value = json.load(open(sys.argv[1], encoding='utf-8'))
    stage = sys.argv[2]
    expected = {'nonsecret': set()}
    for relative in value['file_sha256']:
        directory, name = relative.split('/')
        expected.setdefault(directory, set()).add(name)
    if 'meetings' not in expected:
        assert not os.path.lexists(os.path.join(stage, 'meetings'))
    for directory, names in expected.items():
        path = os.path.join(stage, directory)
        status = os.lstat(path)
        assert stat.S_ISDIR(status.st_mode) and stat.S_IMODE(status.st_mode) == 0o700 and status.st_uid == os.geteuid()
        assert set(os.listdir(path)) == names
    for relative, digest in value['file_sha256'].items():
        item = os.path.join(stage, relative)
        status = os.lstat(item)
        assert stat.S_ISREG(status.st_mode) and stat.S_IMODE(status.st_mode) == 0o600 and status.st_nlink == 1 and status.st_uid == os.geteuid()
        assert hashlib.sha256(open(item, 'rb').read()).hexdigest() == digest
except Exception:
    raise SystemExit(1)
PY
  input_dir="$stage/nonsecret"
  read_input_manifest || return 1
  manifest_identity="$(printf '%s\n' "$input_runtime_user" "$input_owner_email" "$input_authority_host" "$input_aws_region" "$input_nango_integration")"
  [[ "$manifest_identity" == "$(sed -n '4,8p' <<< "$marker_values")" ]]
)

select_rehearsal_meeting_input() {
  local stage="$1" connector_mode="$2"
  input_staging_synthetic_meetings_dir=''
  if [[ "$connector_mode" == false ]]; then
    input_staging_synthetic_meetings_dir="$stage/meetings"
  fi
}

prepared_rehearsal_matches_stage() {
  local stage="$1" connector_mode="$2" name
  stage_material_matches_marker "$stage" || return 1
  input_dir="$stage/nonsecret"
  select_rehearsal_meeting_input "$stage" "$connector_mode"
  check_rehearsal_nonsecret_input_dir && validate_rehearsal_inputs "$connector_mode" || return 1
  cmp -s "$stage/nonsecret/$INPUT_RELEASE_NAME" "$RELEASE_FILE" || return 1
  cmp -s "$stage/nonsecret/$INPUT_RUNTIME_PROFILE_NAME" "$ACTIVE_RUNTIME_PROFILE_FILE" || return 1
  if [[ "$connector_mode" == true ]]; then
    local prepared_meetings
    [[ "$input_staging_connector_rehearsal_sha256" == "$(setup_value staging_connector_rehearsal_profile_sha256)" ]] || return 1
    select_runtime_identity "$input_runtime_user"
    require_runtime_private_file "$STAGING_CONNECTOR_REHEARSAL_PROFILE_PATH" 'prepared connector profile'
    staging_connector_rehearsal_matches_prepared_tuple || return 1
    prepared_meetings="$(staging_meetings_directory)" || return 1
    [[ -z "$prepared_meetings" && ! -e "$DATA_DIR/meetings" && ! -L "$DATA_DIR/meetings" ]]
    return
  fi
  for name in "${STAGING_MEETING_FILES[@]}"; do
    cmp -s "$stage/meetings/$name" "$DATA_DIR/meetings/$name" || return 1
  done
}

stage_marker_matches_current_preparation() {
  local stage="$1" expected_state="$2" values
  values="$(read_rehearsal_stage_marker "$stage")" || return 1
  local state operation artifact runtime owner host region integration
  local marker_line
  local -a _rehearsal_marker_values=()
  while IFS= read -r marker_line; do _rehearsal_marker_values+=("$marker_line"); done <<< "$values"
  [[ ${#_rehearsal_marker_values[@]} -eq 9 ]] || return 1
  state="${_rehearsal_marker_values[0]}"; operation="${_rehearsal_marker_values[1]}"; artifact="${_rehearsal_marker_values[2]}"
  runtime="${_rehearsal_marker_values[3]}"; owner="${_rehearsal_marker_values[4]}"; host="${_rehearsal_marker_values[5]}"
  region="${_rehearsal_marker_values[6]}"; integration="${_rehearsal_marker_values[7]}"
  [[ "$state" == "$expected_state" && "$runtime" == "$(setup_value runtime_user)" && "$owner" == "$(setup_value owner_email)" && "$host" == "$(setup_value authority_host)" && "$region" == "$(setup_value aws_region)" && "$integration" == "$(setup_value nango_integration_key)" ]] || return 1
  stage_material_matches_marker "$stage"
}

require_input_dir_argument() {
  [[ $# -eq 2 && "$1" == --input-dir && "$2" = /* ]] || usage
  input_dir="$2"
}

require_preparation_arguments() {
  input_staging_synthetic_meetings_dir=''
  if [[ $# -eq 4 ]]; then
    [[ "$3" == --staging-synthetic-meetings-dir && "$4" = /* ]] || usage
    input_staging_synthetic_meetings_dir="$4"
    set -- "$1" "$2"
  fi
  require_input_dir_argument "$@"
}

check_staging_meeting_input() {
  [[ -n "$input_staging_synthetic_meetings_dir" ]] || return 0
  [[ "$input_authority_host" == authority-staging.echobrain.org ]] || return 1
  python3 - "$input_staging_synthetic_meetings_dir" "$input_runtime_profile" "${STAGING_MEETING_FILES[@]}" <<'PY'
import json, os, pathlib, stat, sys

path = pathlib.Path(sys.argv[1])
try:
    directory = path.lstat()
    if not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.geteuid() or stat.S_IMODE(directory.st_mode) != 0o700:
        raise ValueError()
    profile = json.loads(pathlib.Path(sys.argv[2]).read_text(encoding='utf-8'))
    if 'ECHO_STAGING_SYNTHETIC_MEETINGS_DIR:' not in profile['files']['compose.clean-v1.yaml']:
        raise ValueError()
    if sorted(item.name for item in path.iterdir()) != sorted(sys.argv[3:]):
        raise ValueError()
    for name in sys.argv[3:]:
        item = (path / name).lstat()
        if not stat.S_ISREG(item.st_mode) or item.st_uid != os.geteuid() or item.st_nlink != 1:
            raise ValueError()
        if stat.S_IMODE(item.st_mode) != 0o600 or not 0 < item.st_size <= 256 * 1024:
            raise ValueError()
except (OSError, ValueError, KeyError, TypeError):
    raise SystemExit(1)
PY
}

read_input_manifest() {
  local manifest="$input_dir/$INPUT_MANIFEST_NAME"
  local value count=0 extracted
  extracted="$(python3 - "$manifest" <<'PY'
import hashlib
import json
import re
import sys

path = sys.argv[1]
try:
    with open(path, encoding="utf-8") as source:
        value = json.load(source)
except Exception:
    raise SystemExit(1)

expected = {
    "kind", "schema_version", "runtime_user", "organization_name",
    "owner_display_name", "owner_email", "authority_host", "aws_region",
    "nango_integration_key",
}
if not isinstance(value, dict) or set(value) - {'staging_connector_rehearsal'} != expected:
    raise SystemExit(1)
if value["kind"] != "echo-clean-v1-onboarding-input-v1" or value["schema_version"] != 1:
    raise SystemExit(1)

def text(key, maximum=200):
    item = value[key]
    if not isinstance(item, str) or not item or len(item) > maximum:
        raise SystemExit(1)
    if any(character in item for character in "\r\n\t=") or any(ord(character) < 32 for character in item):
        raise SystemExit(1)
    return item

runtime_user = text("runtime_user", 64)
organization_name = text("organization_name")
owner_display_name = text("owner_display_name")
owner_email = text("owner_email", 254)
authority_host = text("authority_host", 253)
aws_region = text("aws_region", 32)
integration = text("nango_integration_key", 64)
if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]*", runtime_user):
    raise SystemExit(1)
if not re.fullmatch(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+", owner_email):
    raise SystemExit(1)
labels = authority_host.split(".")
if len(authority_host) > 253 or len(labels) < 2 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels):
    raise SystemExit(1)
if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", integration):
    raise SystemExit(1)
if not re.fullmatch(r"[a-z]{2}(?:-[a-z0-9]+)+-[1-9][0-9]*", aws_region):
    raise SystemExit(1)

for item in (runtime_user, organization_name, owner_display_name, owner_email, authority_host, aws_region, integration):
    print(item)
profile = value.get('staging_connector_rehearsal')
if profile is None:
    print('false')
    print('disabled')
else:
    expected_profile = {'schema_version', 'kind', 'read_policy', 'jira'}
    if authority_host != 'authority-staging.echobrain.org' or not isinstance(profile, dict) or set(profile) != expected_profile:
        raise SystemExit(1)
    if profile.get('schema_version') != 3 or profile.get('kind') != 'echo-staging-connector-rehearsal-profile-v3' or profile.get('read_policy') != 'initial-owner-jira-pointer-v3':
        raise SystemExit(1)
    jira = profile.get('jira')
    if not isinstance(jira, dict) or set(jira) != {'cloud_id', 'integration_key', 'project'}:
        raise SystemExit(1)
    cloud_id = jira.get('cloud_id')
    jira_integration = jira.get('integration_key')
    project = jira.get('project')
    if not isinstance(cloud_id, str) or not re.fullmatch(r'[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}', cloud_id):
        raise SystemExit(1)
    if not isinstance(jira_integration, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,127}', jira_integration):
        raise SystemExit(1)
    if not isinstance(project, str) or not re.fullmatch(r'[A-Z][A-Z0-9_]{1,31}', project):
        raise SystemExit(1)
    canonical = json.dumps(profile, sort_keys=True, separators=(',', ':'))
    print('true')
    print('sha256:' + hashlib.sha256(canonical.encode('utf-8')).hexdigest())
PY
)" || return 1
  while IFS= read -r value; do
    case "$count" in
      0) input_runtime_user="$value" ;;
      1) input_organization_name="$value" ;;
      2) input_owner_display_name="$value" ;;
      3) input_owner_email="$value" ;;
      4) input_authority_host="$value" ;;
      5) input_aws_region="$value" ;;
      6) input_nango_integration="$value" ;;
      7) input_staging_connector_rehearsal_enabled="$value" ;;
      8) input_staging_connector_rehearsal_sha256="$value" ;;
      *) return 1 ;;
    esac
    count=$((count + 1))
  done <<< "$extracted"
  [[ "$count" -eq 9 ]]
}

validate_staging_connector_rehearsal_selection() {
  [[ "$input_staging_connector_rehearsal_enabled" == false && "$input_staging_connector_rehearsal_sha256" == disabled ]] && return 0
  [[ "$input_staging_connector_rehearsal_enabled" == true && "$input_authority_host" == authority-staging.echobrain.org && -z "$input_staging_synthetic_meetings_dir" && "$input_staging_connector_rehearsal_sha256" =~ ^sha256:[a-f0-9]{64}$ ]]
}

materialize_staging_connector_rehearsal_profile() {
  [[ "$input_staging_connector_rehearsal_enabled" == true ]] || return 0
  python3 - "$input_dir/$INPUT_MANIFEST_NAME" "$STAGING_CONNECTOR_REHEARSAL_PROFILE_PATH" "$input_staging_connector_rehearsal_sha256" <<'PY'
import hashlib, json, os, pathlib, stat, sys, tempfile

source, target = map(pathlib.Path, sys.argv[1:3])
expected_digest = sys.argv[3]
try:
    profile = json.loads(source.read_text(encoding='utf-8'))['staging_connector_rehearsal']
    canonical = json.dumps(profile, sort_keys=True, separators=(',', ':'))
    payload = canonical + '\n'
    if 'sha256:' + hashlib.sha256(canonical.encode('utf-8')).hexdigest() != expected_digest:
        raise ValueError('digest')
    if target.exists():
        state = target.lstat()
        if not stat.S_ISREG(state.st_mode) or stat.S_ISLNK(state.st_mode):
            raise ValueError('target')
    descriptor, temporary = tempfile.mkstemp(prefix='.staging-connector-rehearsal.', dir=target.parent)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, 'w', encoding='utf-8') as output:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, target)
        directory = os.open(target.parent, os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)
except Exception:
    raise SystemExit(1)
PY
}

validate_input_oidc_callback() {
  python3 - "$input_oidc_config" "$input_authority_host" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as source:
        value = json.load(source)
except Exception:
    raise SystemExit(1)

if not isinstance(value, dict) or value.get("redirect_uri") != f"https://{sys.argv[2]}/v2/session/oidc/callback":
    raise SystemExit(1)
PY
}

validate_input_nango_secret_key() {
  # The Authority reads exactly this shape; the key itself is never printed.
  python3 - "$input_nango_secret_key" <<'PY'
import re
import sys

try:
    with open(sys.argv[1], "rb") as source:
        value = source.read(4097)
except Exception:
    raise SystemExit(1)
if re.fullmatch(rb"[\x21-\x7e]{32,4096}", value) is None:
    raise SystemExit(1)
PY
}

runtime_profile_digest() {
  python3 - "$1" <<'PY'
import hashlib
import os
import stat
import sys

path = sys.argv[1]
state = os.lstat(path)
if stat.S_ISLNK(state.st_mode) or not stat.S_ISREG(state.st_mode):
    raise SystemExit(1)
digest = hashlib.sha256()
with open(path, "rb") as source:
    for chunk in iter(lambda: source.read(128 * 1024), b""):
        digest.update(chunk)
print(digest.hexdigest())
PY
}

runtime_profile_field() {
  python3 "$RUNTIME_PROFILE_TOOL" field "$1" "$2"
}

validate_runtime_profile_tuple() {
  local record="$1" profile="$2" expected expected_digest expected_source
  python3 "$RUNTIME_PROFILE_TOOL" validate "$profile" >/dev/null || return 1
  expected="$(release_record_fields "$record" runtime-profile-sha256 source-sha)" || return 1
  { read -r expected_digest; read -r expected_source; } <<<"$expected"
  runtime_profile_has_digest_and_source "$profile" "$expected_digest" "$expected_source"
}

# Compares an already validated runtime profile with the digest and source
# its release record names.
runtime_profile_has_digest_and_source() {
  local profile="$1" expected_digest="$2" expected_source="$3" actual_digest actual_source
  actual_digest="$(runtime_profile_digest "$profile")" || return 1
  [[ "$actual_digest" == "$expected_digest" ]] || return 1
  actual_source="$(runtime_profile_field "$profile" source-sha)" || return 1
  [[ "$actual_source" == "$expected_source" ]]
}

runtime_identity_is_valid() {
  local runtime_user="$1" uid
  [[ "$runtime_user" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]] || return 1
  id "$runtime_user" >/dev/null 2>&1 || return 1
  uid="$(id -u "$runtime_user")" || return 1
  [[ "$uid" != 0 ]]
}

runtime_executor_can_prepare() {
  local runtime_user="$1" uid gid
  uid="$(id -u "$runtime_user")" || return 1
  gid="$(id -g "$runtime_user")" || return 1
  [[ "$(id -u)" == 0 || ( "$(id -u)" == "$uid" && "$(id -g)" == "$gid" ) ]]
}

safe_directory_target() {
  local path="$1"
  [[ ! -e "$path" && ! -L "$path" ]] && return 0
  [[ -d "$path" && ! -L "$path" ]]
}

check_input_dir() {
  [[ "$input_dir" = /* && -d "$input_dir" && ! -L "$input_dir" ]] || return 1
  [[ "$(portable_stat_uid "$input_dir")" == "$(id -u)" ]] || return 1
  [[ "$(portable_stat_mode "$input_dir")" == 700 ]] || return 1

  local name path
  local -a expected=(
    "$INPUT_MANIFEST_NAME"
    "$INPUT_RELEASE_NAME"
    "$INPUT_RUNTIME_PROFILE_NAME"
    "$INPUT_OIDC_CONFIG_NAME"
    "$INPUT_OIDC_SECRET_NAME"
    "$INPUT_NANGO_SECRET_KEY_NAME"
    "$INPUT_LLM_CREDENTIAL_NAME"
  )
  for name in "${expected[@]}"; do
    path="$input_dir/$name"
    [[ -f "$path" && ! -L "$path" ]] || return 1
    [[ "$(portable_stat_uid "$path")" == "$(id -u)" ]] || return 1
    [[ "$(portable_stat_mode "$path")" == 600 ]] || return 1
    [[ "$(portable_stat_nlink "$path")" == 1 ]] || return 1
  done
  shopt -s nullglob dotglob
  local entries=("$input_dir"/*)
  shopt -u nullglob dotglob
  [[ ${#entries[@]} -eq ${#expected[@]} ]] || return 1

  input_release="$input_dir/$INPUT_RELEASE_NAME"
  input_runtime_profile="$input_dir/$INPUT_RUNTIME_PROFILE_NAME"
  input_oidc_config="$input_dir/$INPUT_OIDC_CONFIG_NAME"
  input_oidc_secret="$input_dir/$INPUT_OIDC_SECRET_NAME"
  input_nango_secret_key="$input_dir/$INPUT_NANGO_SECRET_KEY_NAME"
  input_llm_credential="$input_dir/$INPUT_LLM_CREDENTIAL_NAME"
  return 0
}

check_provider_activation_input_dir() {
  [[ "$input_dir" = /* && -d "$input_dir" && ! -L "$input_dir" ]] || return 1
  [[ "$(portable_stat_uid "$input_dir")" == "$(id -u)" ]] || return 1
  [[ "$(portable_stat_mode "$input_dir")" == 700 ]] || return 1

  local name path
  local -a expected=(
    "$INPUT_LLM_CREDENTIAL_NAME"
  )
  for name in "${expected[@]}"; do
    path="$input_dir/$name"
    [[ -f "$path" && ! -L "$path" ]] || return 1
    [[ "$(portable_stat_uid "$path")" == "$(id -u)" ]] || return 1
    [[ "$(portable_stat_mode "$path")" == 600 ]] || return 1
    [[ "$(portable_stat_nlink "$path")" == 1 ]] || return 1
  done
  shopt -s nullglob dotglob
  local entries=("$input_dir"/*)
  shopt -u nullglob dotglob
  [[ ${#entries[@]} -eq ${#expected[@]} ]] || return 1

  input_llm_credential="$input_dir/$INPUT_LLM_CREDENTIAL_NAME"
  python3 - "$input_llm_credential" <<'PY'
import sys

def credential(path):
    try:
        value = open(path, "rb").read()
    except Exception:
        raise SystemExit(1)
    if not 32 <= len(value) <= 4096 or any(byte < 0x21 or byte > 0x7e for byte in value):
        raise SystemExit(1)
    return value.decode("ascii")

credential(sys.argv[1])
PY
}

doctor_json() {
  local ok="$1" code="$2" next_action="$3"
  [[ "$ok" == true || "$ok" == false ]] || return 1
  [[ "$code" =~ ^[a-z0-9_]+$ ]] || return 1
  [[ "$next_action" != *'"'* && "$next_action" != *'\\'* ]] || return 1
  printf '{"ok":%s,"code":"%s","next_action":"%s"}\n' \
    "$ok" "$code" "$next_action"
}

doctor() {
  require_preparation_arguments "$@"
  if ! command -v docker >/dev/null 2>&1; then doctor_json false docker_missing 'Install Docker, then rerun doctor.'; return; fi
  if ! docker compose version >/dev/null 2>&1; then doctor_json false docker_compose_missing 'Install Docker Compose v2, then rerun doctor.'; return; fi
  if ! command -v python3 >/dev/null 2>&1; then doctor_json false python3_missing 'Install python3, then rerun doctor.'; return; fi
  if [[ ! -f "$RELEASE_TOOL" ]]; then doctor_json false release_validator_missing 'Install the clean-v1 release validator, then rerun doctor.'; return; fi
  if [[ ! -f "$RUNTIME_PROFILE_TOOL" ]]; then doctor_json false runtime_profile_validator_missing 'Install the clean-v1 runtime profile validator, then rerun doctor.'; return; fi
  if ! command -v systemctl >/dev/null 2>&1; then doctor_json false systemctl_missing 'Provision the supported EC2 host, then rerun doctor.'; return; fi
  if ! systemctl is-active --quiet cloudflared-echo-authority.service >/dev/null 2>&1; then doctor_json false cloudflared_inactive 'Start cloudflared-echo-authority.service, then rerun doctor.'; return; fi
  if [[ ! -d "$input_dir" || -L "$input_dir" || "$input_dir" != /* ]]; then doctor_json false input_dir_invalid 'Create an absolute private input directory with mode 0700.'; return; fi
  if [[ "$(portable_stat_uid "$input_dir")" != "$(id -u)" || "$(portable_stat_mode "$input_dir")" != 700 ]]; then doctor_json false input_dir_permissions_invalid 'Make the input directory current-executor-owned with mode 0700.'; return; fi
  if ! check_input_dir; then doctor_json false input_files_invalid 'Use exactly the documented current-executor-owned regular files with mode 0600.'; return; fi
  if ! read_input_manifest || ! validate_staging_connector_rehearsal_selection; then doctor_json false input_manifest_invalid 'Use the exact manifest schema and safe ordinary values from the committed example.'; return; fi
  if ! check_staging_meeting_input; then doctor_json false staging_meetings_invalid 'Use the staging hostname and exactly four private regular meeting files, with no evaluator or extra files.'; return; fi
  if ! runtime_identity_is_valid "$input_runtime_user"; then doctor_json false runtime_user_invalid 'Create a non-root runtime user and run as root or that runtime user.'; return; fi
  if ! runtime_executor_can_prepare "$input_runtime_user"; then doctor_json false runtime_executor_invalid 'Run prepare as root or as the selected runtime user.'; return; fi
  if ! python3 "$RELEASE_TOOL" validate "$input_release" >/dev/null 2>&1; then doctor_json false release_invalid 'Replace release.json with a canonical clean-v1 release record.'; return; fi
  if ! validate_runtime_profile_tuple "$input_release" "$input_runtime_profile" >/dev/null 2>&1; then doctor_json false runtime_profile_invalid 'Replace runtime-profile.json with the exact canonical profile named by release.json.'; return; fi
  if [[ "$input_staging_connector_rehearsal_enabled" == true ]] && ! runtime_profile_supports_staging_connector_rehearsal "$input_runtime_profile" >/dev/null 2>&1; then doctor_json false runtime_profile_connector_rehearsal_unsupported 'Use the accepted runtime profile that declares the staging connector rehearsal input.'; return; fi
  if ! validate_input_oidc_callback >/dev/null 2>&1; then doctor_json false oidc_callback_invalid 'Set oidc-config.json redirect_uri to the exact Authority callback URL.'; return; fi
  if ! validate_input_nango_secret_key >/dev/null 2>&1; then doctor_json false nango_secret_key_invalid 'Write the Nango secret key as 32 to 4096 visible ASCII characters with no trailing newline.'; return; fi
  if ! safe_directory_target "$DATA_DIR"; then doctor_json false clean_data_path_invalid 'Remove or repair the unsafe clean-data path before preparing.'; return; fi
  if ! safe_directory_target "$PRIVATE_DIR"; then doctor_json false clean_private_path_invalid 'Remove or repair the unsafe clean private-input path before preparing.'; return; fi
  if ! safe_directory_target "$RELEASE_DIR"; then doctor_json false clean_release_path_invalid 'Remove or repair the unsafe clean release path before preparing.'; return; fi
  if ! safe_directory_target "$RUNTIME_PROFILES_DIR"; then doctor_json false clean_runtime_profiles_path_invalid 'Remove or repair the unsafe deployment runtime-profiles path before preparing.'; return; fi
  if ! safe_directory_target "$RUNTIME_ENVIRONMENTS_DIR"; then doctor_json false clean_runtime_environments_path_invalid 'Remove or repair the unsafe deployment runtime-environments path before preparing.'; return; fi
  doctor_json true ready 'Run prepare with the same input directory.'
}

stage_rehearsal_inputs() {
  [[ $# -ge 7 && "$1" == --operation-id && "$3" == --artifact-sha256 && "$5" == --input-dir && "$2" != '' && "$4" != '' && "$6" = /* ]] || usage
  local operation_id="$2" artifact_sha256="$4" stage temporary name
  local connector_mode=false marker_values
  if [[ $# -eq 7 && "$7" == --staging-connector-rehearsal ]]; then
    connector_mode=true
  elif [[ $# -eq 8 && "$7" == --staging-synthetic-meetings-dir && "$8" = /* ]]; then
    input_staging_synthetic_meetings_dir="$8"
  else
    usage
  fi
  require_rehearsal_operation_id "$operation_id"
  require_rehearsal_artifact_sha256 "$artifact_sha256"
  input_dir="$6"
  require_host_prerequisites
  check_rehearsal_nonsecret_input_dir && validate_rehearsal_inputs "$connector_mode" || \
    fail 'rehearsal transfer inputs are invalid or incomplete'
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  if [[ -e "$REHEARSAL_INPUTS_DIR" || -L "$REHEARSAL_INPUTS_DIR" ]]; then
    [[ -d "$REHEARSAL_INPUTS_DIR" && ! -L "$REHEARSAL_INPUTS_DIR" && "$(portable_stat_uid "$REHEARSAL_INPUTS_DIR")" == "$(id -u)" && "$(portable_stat_mode "$REHEARSAL_INPUTS_DIR")" == 700 ]] || \
      fail 'rehearsal input parent is unsafe'
  else
    install -d -m 0700 "$REHEARSAL_INPUTS_DIR"
  fi
  stage="$(rehearsal_stage_dir "$operation_id")"
  if [[ -e "$stage" || -L "$stage" ]]; then
    require_safe_rehearsal_stage "$stage" || fail 'existing rehearsal stage is unsafe'
    stage_marker_matches_current_preparation "$stage" staged || fail 'existing rehearsal stage is not reusable for the current Authority'
    marker_values="$(read_rehearsal_stage_marker "$stage")" || fail 'existing rehearsal stage receipt is invalid'
    [[ "$(sed -n '2p' <<< "$marker_values")" == "$operation_id" && "$(sed -n '3p' <<< "$marker_values")" == "$artifact_sha256" ]] || fail 'existing rehearsal stage has a different artifact binding'
    [[ "$(sed -n '9p' <<< "$marker_values")" == "$connector_mode" ]] || fail 'existing rehearsal stage has a different source selection'
    for name in "$INPUT_MANIFEST_NAME" "$INPUT_RELEASE_NAME" "$INPUT_RUNTIME_PROFILE_NAME"; do
      cmp -s "$input_dir/$name" "$stage/nonsecret/$name" || fail 'existing rehearsal stage has different non-secret inputs'
    done
    if [[ "$connector_mode" == false ]]; then
      for name in "${STAGING_MEETING_FILES[@]}"; do
        cmp -s "$input_staging_synthetic_meetings_dir/$name" "$stage/meetings/$name" || fail 'existing rehearsal stage has different synthetic meetings'
      done
    fi
    printf 'rehearsal_inputs_staged=true\noperation_id=%s\nnext_action=Run the human replace-rehearsal action with this operation id.\n' "$operation_id"
    return
  fi
  temporary="$(mktemp -d "$REHEARSAL_INPUTS_DIR/.${operation_id}.XXXXXX")" || fail 'could not create rehearsal input staging directory'
  chmod 0700 "$temporary"
  install -d -m 0700 "$temporary/nonsecret" || { rm -rf -- "$temporary"; fail 'could not create rehearsal input staging directories'; }
  for name in "$INPUT_MANIFEST_NAME" "$INPUT_RELEASE_NAME" "$INPUT_RUNTIME_PROFILE_NAME"; do
    install -m 0600 "$input_dir/$name" "$temporary/nonsecret/$name" || { rm -rf -- "$temporary"; fail 'could not stage rehearsal non-secret input'; }
  done
  if [[ "$connector_mode" == false ]]; then
    install -d -m 0700 "$temporary/meetings" || { rm -rf -- "$temporary"; fail 'could not create rehearsal meeting staging directory'; }
    for name in "${STAGING_MEETING_FILES[@]}"; do
      install -m 0600 "$input_staging_synthetic_meetings_dir/$name" "$temporary/meetings/$name" || { rm -rf -- "$temporary"; fail 'could not stage rehearsal synthetic meeting'; }
    done
  fi
  input_dir="$temporary/nonsecret"
  select_rehearsal_meeting_input "$temporary" "$connector_mode"
  check_rehearsal_nonsecret_input_dir && validate_rehearsal_inputs "$connector_mode" && \
    write_rehearsal_stage_marker "$temporary" staged "$operation_id" "$artifact_sha256" "$connector_mode" && \
    stage_material_matches_marker "$temporary" || {
    rm -rf -- "$temporary"
    fail 'could not write rehearsal stage receipt'
  }
  mv "$temporary" "$stage" || {
    rm -rf -- "$temporary"
    fail 'could not finalize rehearsal input stage'
  }
  printf 'rehearsal_inputs_staged=true\noperation_id=%s\nnext_action=Run the human replace-rehearsal action with this operation id.\n' "$operation_id"
}

require_host_prerequisites() {
  command -v docker >/dev/null 2>&1 || fail 'Docker is not installed. Provision Docker, Cloudflare Tunnel, and registry access before using this wrapper.'
  docker compose version >/dev/null 2>&1 || fail 'Docker Compose v2 is unavailable. Provision Docker Compose before using this wrapper.'
  command -v python3 >/dev/null 2>&1 || fail 'python3 is required for canonical release validation.'
  [[ -f "$RELEASE_TOOL" ]] || fail 'clean-v1 release validator is missing from deploy/release.'
  [[ -f "$RUNTIME_PROFILE_TOOL" ]] || fail 'clean-v1 runtime profile validator is missing from deploy/release.'
}

compose_clean() {
  docker compose --env-file "$ENV_FILE" \
    -f "$DEPLOY_DIR/compose.clean-v1.yaml" \
    -f "$DEPLOY_DIR/compose.clean-v1.ec2.yaml" "$@"
}

activation_compose_quiet() {
  local status=0
  docker compose --env-file "$ENV_FILE" \
    -f "$DEPLOY_DIR/compose.clean-v1.yaml" \
    -f "$DEPLOY_DIR/compose.clean-v1.ec2.yaml" "$@" >/dev/null 2>&1 &
  ACTIVATION_CHILD_PID=$!
  wait "$ACTIVATION_CHILD_PID" || status=$?
  ACTIVATION_CHILD_PID=''
  return "$status"
}

release_field() { python3 "$RELEASE_TOOL" field "$RELEASE_FILE" "$1"; }
release_record_field() { python3 "$RELEASE_TOOL" field "$1" "$2"; }
# Validates one record once and prints each named field on its own line.
release_record_fields() { python3 "$RELEASE_TOOL" fields "$@"; }

private_source() {
  local path="$1" label="$2"
  [[ "$path" = /* ]] || fail "$label must be an absolute file path"
  [[ -f "$path" && ! -L "$path" ]] || fail "$label must be a regular, non-symlink file"
}

select_runtime_identity() {
  local runtime_user="$1"
  [[ "$runtime_user" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]] || \
    fail 'runtime user must be a local operating-system account name'
  id "$runtime_user" >/dev/null 2>&1 || \
    fail "runtime user does not exist on this server: $runtime_user"
  RUNTIME_UID="$(id -u "$runtime_user")"
  RUNTIME_GID="$(id -g "$runtime_user")"
  [[ "$RUNTIME_UID" != 0 ]] || \
    fail 'runtime user must be a non-root operating-system account'
  EXECUTOR_UID="$(id -u)"
  if [[ "$EXECUTOR_UID" != 0 && ( "$EXECUTOR_UID" != "$RUNTIME_UID" || "$(id -g)" != "$RUNTIME_GID" ) ]]; then
    fail 'prepare must run as root or as the selected runtime user'
  fi
}

require_safe_directory_target() {
  local path="$1" label="$2"
  if [[ -e "$path" || -L "$path" ]]; then
    [[ -d "$path" && ! -L "$path" ]] || fail "$label is not a safe directory"
  fi
}

own_for_runtime() {
  local path="$1"
  if [[ "$EXECUTOR_UID" == 0 ]]; then
    chown "$RUNTIME_UID:$RUNTIME_GID" "$path"
  fi
}

copy_exact_private() {
  local source="$1" destination="$2" label="$3" ownership="${4:-runtime}"
  private_source "$source" "$label"
  if [[ -e "$destination" ]]; then
    [[ -f "$destination" && ! -L "$destination" ]] || fail "existing $label destination is unsafe"
    cmp -s "$source" "$destination" || fail "$label conflicts with the existing clean onboarding input"
    chmod 0600 "$destination"
    if [[ "$ownership" == runtime ]]; then
      own_for_runtime "$destination"
    fi
    return
  fi
  install -m 0600 "$source" "$destination"
  if [[ "$ownership" == runtime ]]; then
    own_for_runtime "$destination"
  fi
}

write_exact_file() {
  local destination="$1" content="$2" label="$3" ownership="${4:-host}" temporary
  temporary="$(mktemp "${destination}.XXXXXX")"
  chmod 0600 "$temporary"
  printf '%s' "$content" > "$temporary"
  if [[ "$ownership" == runtime ]]; then
    own_for_runtime "$temporary"
  fi
  if [[ -e "$destination" ]]; then
    [[ -f "$destination" && ! -L "$destination" ]] || fail "existing $label is unsafe"
    cmp -s "$temporary" "$destination" || fail "$label conflicts with the existing clean onboarding configuration"
    chmod 0600 "$destination"
    if [[ "$ownership" == runtime ]]; then
      own_for_runtime "$destination"
    fi
    rm -f "$temporary"
    return
  fi
  mv "$temporary" "$destination"
}

materialize_runtime_profile() {
  local profile="$1" release_id="$2" staging filename destination
  staging="$RELEASE_DIR/.runtime-profile-materialized-$release_id"
  [[ ! -e "$staging" && ! -L "$staging" ]] || \
    fail 'runtime profile materialization staging path already exists'
  python3 "$RUNTIME_PROFILE_TOOL" materialize "$profile" "$staging" || \
    fail 'could not materialize the canonical runtime profile'

  for filename in Caddyfile.clean-v1 Caddyfile.clean-v1.ec2 compose.clean-v1.ec2.yaml compose.clean-v1.yaml; do
    destination="$DEPLOY_DIR/$filename"
    [[ -f "$staging/$filename" && ! -L "$staging/$filename" ]] || \
      fail 'materialized runtime profile is incomplete'
    if [[ -e "$destination" || -L "$destination" ]]; then
      [[ -f "$destination" && ! -L "$destination" ]] || \
        fail "deployment runtime profile target is unsafe: $filename"
    fi
  done

  for filename in Caddyfile.clean-v1 Caddyfile.clean-v1.ec2 compose.clean-v1.ec2.yaml compose.clean-v1.yaml; do
    install -m 0600 "$staging/$filename" "$DEPLOY_DIR/$filename" || \
      fail "could not install runtime profile file: $filename"
  done
  rm -f "$staging"/Caddyfile.clean-v1 \
    "$staging"/Caddyfile.clean-v1.ec2 \
    "$staging"/compose.clean-v1.ec2.yaml \
    "$staging"/compose.clean-v1.yaml
  rmdir "$staging" || fail 'could not remove runtime profile materialization staging directory'
}

environment_value() {
  local file="$1" key="$2" value
  [[ -f "$file" && ! -L "$file" ]] || return 1
  value="$(sed -n "s/^${key}=//p" "$file")"
  [[ -n "$value" ]] || return 1
  printf '%s\n' "$value"
}

runtime_profile_files_match_deployment() {
  python3 - "$ACTIVE_RUNTIME_PROFILE_FILE" "$DEPLOY_DIR" <<'PY'
import json
import os
import stat
import sys

profile_path, deployment = sys.argv[1:]
with open(profile_path, encoding="utf-8") as source:
    profile = json.load(source)
for filename, contents in profile["files"].items():
    path = os.path.join(deployment, filename)
    state = os.lstat(path)
    if stat.S_ISLNK(state.st_mode) or not stat.S_ISREG(state.st_mode):
        raise SystemExit(1)
    with open(path, "rb") as source:
        if source.read() != contents.encode("utf-8"):
            raise SystemExit(1)
PY
}

staging_connector_rehearsal_matches_prepared_tuple() {
  python3 - "$ENV_FILE" "$SETUP_FILE" "$STAGING_CONNECTOR_REHEARSAL_PROFILE_PATH" "$ACTIVE_RUNTIME_PROFILE_FILE" <<'PY'
import hashlib
import json
import pathlib
import stat
import sys

environment, setup, profile_path, runtime_profile = map(pathlib.Path, sys.argv[1:])
expected_path = '/echo-clean/private/staging-connector-rehearsal.json'

def rows(path, key):
    return [line[len(key) + 1:] for line in path.read_text(encoding='utf-8').splitlines()
            if line.startswith(key + '=')]

profile_rows = rows(environment, 'ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE')
if len(profile_rows) > 1:
    raise SystemExit(1)
setup_digests = rows(setup, 'staging_connector_rehearsal_profile_sha256')
if profile_rows in ([], ['']):
    if setup_digests or profile_path.exists() or profile_path.is_symlink():
        raise SystemExit(1)
    raise SystemExit(0)
selected = profile_rows[0]
if selected != expected_path or len(setup_digests) != 1:
    raise SystemExit(1)
state = profile_path.lstat()
if (not stat.S_ISREG(state.st_mode) or stat.S_ISLNK(state.st_mode)
        or stat.S_IMODE(state.st_mode) != 0o600):
    raise SystemExit(1)
try:
    payload = profile_path.read_text(encoding='utf-8')
    profile = json.loads(payload)
except Exception:
    raise SystemExit(1)
if not payload.endswith('\n') or payload.count('\n') != 1:
    raise SystemExit(1)
canonical = json.dumps(profile, sort_keys=True, separators=(',', ':'))
if payload != canonical + '\n':
    raise SystemExit(1)
digest = 'sha256:' + hashlib.sha256(canonical.encode('utf-8')).hexdigest()
if setup_digests != [digest]:
    raise SystemExit(1)
runtime = json.loads(runtime_profile.read_text(encoding='utf-8'))
compose = runtime['files']['compose.clean-v1.yaml']
if 'ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE: "${ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE:-}"' not in compose:
    raise SystemExit(1)
PY
}

runtime_profile_matches_prepared_tuple() {
  runtime_profile_matches_release_tuple "$RELEASE_FILE"
}

runtime_profile_matches_release_tuple() {
  local record="$1" profile environment expected expected_release expected_digest expected_source profile_file
  expected="$(release_record_fields "$record" release-id runtime-profile-sha256 source-sha)" || return 1
  { read -r expected_release; read -r expected_digest; read -r expected_source; } <<<"$expected"
  profile="$RUNTIME_PROFILES_DIR/$expected_release.profile"
  environment="$RUNTIME_ENVIRONMENTS_DIR/$expected_release.env"
  [[ -f "$profile" && ! -L "$profile" ]] || return 1
  [[ -f "$ACTIVE_RUNTIME_PROFILE_FILE" && ! -L "$ACTIVE_RUNTIME_PROFILE_FILE" ]] || return 1
  [[ -f "$environment" && ! -L "$environment" ]] || return 1
  for profile_file in "$profile" "$ACTIVE_RUNTIME_PROFILE_FILE"; do
    python3 "$RUNTIME_PROFILE_TOOL" validate "$profile_file" >/dev/null || return 1
    runtime_profile_has_digest_and_source "$profile_file" "$expected_digest" "$expected_source" || return 1
  done
  cmp -s "$profile" "$ACTIVE_RUNTIME_PROFILE_FILE" || return 1
  cmp -s "$environment" "$ENV_FILE" || return 1
  [[ "$(environment_value "$ENV_FILE" ECHO_CLEAN_RUNTIME_PROFILE_SHA256)" == "$expected_digest" ]] || return 1
  [[ "$(environment_value "$ENV_FILE" ECHO_CLEAN_RELEASE_ID)" == "$expected_release" ]] || return 1
  runtime_profile_files_match_deployment && staging_connector_rehearsal_matches_prepared_tuple
}

runtime_profile_matches_candidate_tuple() {
  runtime_profile_matches_release_tuple "$CANDIDATE_FILE"
}

require_prepared() {
  [[ -f "$SETUP_FILE" && ! -L "$SETUP_FILE" ]] || fail 'run prepare first'
  [[ -f "$RELEASE_FILE" && ! -L "$RELEASE_FILE" ]] || fail 'clean release record is missing; run prepare again with the same record'
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || fail 'clean Compose environment is missing; run prepare again with the same inputs'
  python3 "$RELEASE_TOOL" validate "$RELEASE_FILE" >/dev/null || fail 'persisted release record is no longer canonical clean-v1'
  runtime_profile_matches_prepared_tuple || fail 'prepared runtime profile tuple is missing, noncanonical, or drifted from the accepted release; a retired connector rehearsal selection needs a fresh rehearsal (see the deploy README)'
  for required in oidc-config.json oidc-client-secret nango-secret-key llm-credential-source; do
    [[ -f "$PRIVATE_DIR/$required" && ! -L "$PRIVATE_DIR/$required" ]] || fail "fixed private input is missing: $required"
  done
  staging_meetings_directory >/dev/null
}

staging_meetings_directory() {
  local directory runtime_directory
  directory="$(sed -n 's/^staging_synthetic_meetings_dir=//p' "$SETUP_FILE")"
  runtime_directory="$(sed -n 's/^ECHO_STAGING_SYNTHETIC_MEETINGS_DIR=//p' "$ENV_FILE")"
  [[ "$runtime_directory" == "$directory" ]] || \
    fail 'synthetic meeting input differs from the prepared runtime environment'
  [[ -n "$directory" ]] || return 0
  [[ "$directory" == /echo-clean/meetings && "$(setup_value authority_host)" == authority-staging.echobrain.org ]] || \
    fail 'synthetic meeting input is restricted to the fixed staging directory'
  require_safe_directory_target "$DATA_DIR/meetings" 'staging meetings directory'
  [[ -d "$DATA_DIR/meetings" ]] || fail 'prepared staging meeting files are missing'
  printf '%s\n' "$directory"
}

ensure_image() {
  local image
  image="$(release_field authority-image)"
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    compose_clean pull authority
  fi
}

require_image_present() {
  local image
  image="$(release_field authority-image)"
  docker image inspect "$image" >/dev/null 2>&1 || \
    fail 'accepted Authority image is not present locally; run resume to pull it explicitly'
}

require_candidate_image_present() {
  local expected image source
  expected="$(release_record_fields "$CANDIDATE_FILE" authority-image source-sha)" || return 1
  { read -r image; read -r source; } <<<"$expected"
  docker image inspect "$image" >/dev/null 2>&1 || \
    fail 'staged candidate Authority image is not present locally'
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" 2>/dev/null)" == "$source" ]] || \
    fail 'staged candidate Authority image source differs from its release record'
}

setup_status() {
  compose_clean run --rm --no-deps --pull never --entrypoint node authority \
    "$SETUP_COMMAND" status --state-dir /echo-clean/state
}

staged_candidate_present() {
  [[ -e "$CANDIDATE_FILE" || -L "$CANDIDATE_FILE" ]] || return 1
  [[ -f "$CANDIDATE_FILE" && ! -L "$CANDIDATE_FILE" ]] || \
    fail 'staged clean-v1 candidate record is unsafe'
  python3 "$RELEASE_TOOL" validate "$CANDIDATE_FILE" >/dev/null || \
    fail 'staged clean-v1 candidate record is not canonical'
}

candidate_setup_readiness_is_initial_onboarding() {
  local candidate_id marker
  candidate_id="$(release_record_field "$CANDIDATE_FILE" release-id)" || return 1
  [[ "$candidate_id" =~ ^clean-v1-[a-z0-9][a-z0-9-]{2,63}$ ]] || return 1
  [[ -d "$CANDIDATE_SETUP_READINESS_DIR" && ! -L "$CANDIDATE_SETUP_READINESS_DIR" && \
    "$(portable_stat_mode "$CANDIDATE_SETUP_READINESS_DIR")" == 700 ]] || return 1
  marker="$CANDIDATE_SETUP_READINESS_DIR/$candidate_id.json"
  [[ "$(python3 "$RELEASE_TOOL" setup-readiness "$marker" "$RELEASE_FILE" "$CANDIDATE_FILE" 2>/dev/null)" == initial_onboarding ]]
}

next_step_from_status() {
  python3 -c 'import json, sys; value=json.load(sys.stdin); step=value.get("next_step"); assert isinstance(step, str); print(step)' \
    <<<"$1" || fail 'initial-owner setup status was not the expected safe JSON'
}

start_runtime() {
  compose_clean up -d --no-build --wait --wait-timeout 90
}

public_descriptor_healthy() {
  local descriptor_url
  descriptor_url="$(setup_value authority_url)/v1/authority-descriptor"
  activation_compose_quiet exec -T authority node -e '
const url = process.argv[1];
Promise.all([
  fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) }),
  fetch("http://127.0.0.1:39479/v1/authority-descriptor", {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }),
])
  .then(async ([publicResponse, localResponse]) => {
    if (!publicResponse.ok || !localResponse.ok) throw new Error("descriptor status");
    const [publicBody, localBody] = await Promise.all([
      publicResponse.text(),
      localResponse.text(),
    ]);
    if (publicBody !== localBody || JSON.parse(publicBody)?.authority_descriptor === undefined)
      throw new Error("descriptor identity");
  })
  .catch(() => process.exit(1));
' "$descriptor_url" >/dev/null 2>&1
}

wait_for_public_descriptor() {
  local attempts=0
  while (( attempts < 18 )); do
    if public_descriptor_healthy; then
      return 0
    fi
    ((attempts += 1))
    if (( attempts < 18 )); then
      sleep 5
    fi
  done
  return 1
}

running_authority() {
  local id
  id="$(compose_clean ps -q authority 2>/dev/null)" || return 1
  [[ -n "$id" ]] || return 1
  [[ "$(docker inspect --format '{{.State.Running}}' "$id" 2>/dev/null)" == true ]]
}

healthy_authority() {
  local id
  id="$(compose_clean ps -q authority 2>/dev/null)" || return 1
  [[ -n "$id" ]] || return 1
  [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null)" == healthy ]]
}

authority_uses_release_image() {
  local record="$1" id expected expected_image expected_source running_image_id
  id="$(compose_clean ps -q authority 2>/dev/null)" || return 1
  [[ -n "$id" ]] || return 1
  expected="$(release_record_fields "$record" authority-image source-sha)" || return 1
  { read -r expected_image; read -r expected_source; } <<<"$expected"
  running_image_id="$(docker inspect --format '{{.Image}}' "$id" 2>/dev/null)" || return 1
  [[ "$running_image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' \
    "$running_image_id" 2>/dev/null | grep -Fqx "$expected_image" || return 1
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$running_image_id" 2>/dev/null)" == "$expected_source" ]]
}

authority_uses_accepted_image() {
  authority_uses_release_image "$RELEASE_FILE"
}

service_uses_release_runtime_profile() {
  local record="$1" service="$2" id expected expected_release expected_digest
  id="$(compose_clean ps -q "$service" 2>/dev/null)" || return 1
  [[ -n "$id" ]] || return 1
  expected="$(release_record_fields "$record" release-id runtime-profile-sha256)" || return 1
  { read -r expected_release; read -r expected_digest; } <<<"$expected"
  [[ "$(docker inspect --format '{{index .Config.Labels "io.echo-brain.release-id"}}' "$id" 2>/dev/null)" == "$expected_release" ]] || return 1
  [[ "$(docker inspect --format '{{index .Config.Labels "io.echo-brain.runtime-profile-sha256"}}' "$id" 2>/dev/null)" == "$expected_digest" ]]
}

runtime_uses_accepted_runtime_profile() {
  runtime_profile_matches_prepared_tuple && \
    service_uses_release_runtime_profile "$RELEASE_FILE" authority && \
    service_uses_release_runtime_profile "$RELEASE_FILE" proxy
}

runtime_uses_candidate_runtime_profile() {
  runtime_profile_matches_candidate_tuple && \
    service_uses_release_runtime_profile "$CANDIDATE_FILE" authority && \
    service_uses_release_runtime_profile "$CANDIDATE_FILE" proxy
}

terminal_green() {
  local status_json="$1"
  [[ "$(next_step_from_status "$status_json")" == complete ]] || return 1
  running_authority && healthy_authority && authority_uses_accepted_image && runtime_uses_accepted_runtime_profile
}

refuse_provider_reuse() {
  local status_json="$1"
  local -a unmet=()
  # This only explains a failed terminal_green gate. Probe every runtime check
  # despite short-circuiting in that gate; never authorize a reset from this data.
  running_authority || unmet+=(authority_running)
  healthy_authority || unmet+=(authority_healthy)
  authority_uses_accepted_image || unmet+=(authority_exact_accepted_image)
  runtime_uses_accepted_runtime_profile || unmet+=(runtime_exact_accepted_profile)
  python3 -c '
import json, sys
unmet = sys.argv[1:]
runtime_failed = bool(unmet)
try:
    status = json.load(sys.stdin)
    if not isinstance(status, dict) or not isinstance(status.get("next_step"), str):
        raise ValueError()
except (ValueError, TypeError):
    status = {}
    unmet.append("setup_status_unavailable")
step = status.get("next_step")
if step != "complete":
    unmet.append("onboarding_complete")
    # Only explicit booleans from the existing status contract are evidence.
    # next_step remains authoritative, including fixture approval requirements
    # that cannot be reconstructed from the exported booleans alone.
    for field in ("approved_record_present", "active_generation_current",
                  "owner_layer1_read_after_head", "owner_layer2_read_after_generation"):
        if status.get(field) is False:
            unmet.append(field)
action = "Human host operator: run ./onboard-clean-v1.sh resume, then ./onboard-clean-v1.sh status; complete the indicated onboarding and approval/read proofs before retrying provider reuse."
if runtime_failed:
    action = "Human host operator: inspect ./onboard-clean-v1.sh status and restore the accepted runtime using PB-OPERATIONS-001; complete onboarding and approval/read proofs before retrying provider reuse."
elif step == "ready_to_start" and all(status.get(field) is True for field in ("approved_record_present", "active_generation_current")):
    reads = []
    if status.get("owner_layer1_read_after_head") is False:
        reads.append("list approved records after the current head")
    if status.get("owner_layer2_read_after_generation") is False:
        reads.append("search approved records after the current generation")
    if reads:
        action = "Complete any remaining private approvals before the designated owner Mac uses the release-installed authenticated owner client to " + "; ".join(reads) + ". Human host operator: rerun ./onboard-clean-v1.sh resume, then ./onboard-clean-v1.sh status and complete any remaining proofs before retrying provider reuse."
print("onboard-clean-v1: provider-input reuse refused")
print("unmet_preconditions=" + ",".join(unmet or ["terminal_green_not_confirmed"]))
print("next_action=" + action)
' ${unmet[@]+"${unmet[@]}"} <<<"$status_json" >&2 || \
    fail 'provider-input reuse refused; setup diagnostics unavailable; human host operator must inspect onboard-clean-v1.sh status before retrying'
  exit 1
}

print_status() {
  local status_json="$1"
  if running_authority; then
    printf 'authority_running=true\n'
  else
    printf 'authority_running=false\n'
  fi
  if healthy_authority; then
    printf 'authority_healthy=true\n'
  else
    printf 'authority_healthy=false\n'
  fi
  if authority_uses_accepted_image; then
    printf 'authority_exact_accepted_image=true\n'
  else
    printf 'authority_exact_accepted_image=false\n'
  fi
  if runtime_uses_accepted_runtime_profile; then
    printf 'runtime_exact_accepted_profile=true\n'
  else
    printf 'runtime_exact_accepted_profile=false\n'
  fi
  if terminal_green "$status_json"; then
    printf 'terminal_green=true\n'
  else
    printf 'terminal_green=false\n'
  fi
  printf 'status_json=%s\n' "$status_json"
}

print_staged_candidate_status() {
  printf 'release_state=staged_candidate\n'
  printf 'authority_exact_accepted_image=false\n'
  printf 'runtime_exact_accepted_profile=false\n'
  printf 'terminal_green=false\n'
  printf 'next_action=Run update-clean-v1.sh status, then promote the candidate or roll it back.\n'
}

prepare() {
  require_preparation_arguments "$@"
  local doctor_result
  doctor_result="$(doctor "$@")"
  [[ "$doctor_result" == '{"ok":true,'* ]] || fail 'doctor did not report this input directory ready; run doctor directly for its safe next action'
  # Doctor runs the complete preflight. Read the same fixed sources again in
  # this process before persisting them, so prepare never accepts a different
  # shape than the one it just checked.
  check_input_dir && read_input_manifest && validate_staging_connector_rehearsal_selection && check_staging_meeting_input && validate_runtime_profile_tuple "$input_release" "$input_runtime_profile" && { [[ "$input_staging_connector_rehearsal_enabled" != true ]] || runtime_profile_supports_staging_connector_rehearsal "$input_runtime_profile"; } && validate_input_oidc_callback && validate_input_nango_secret_key || \
    fail 'input directory changed after doctor; rerun prepare'
  require_host_prerequisites
  select_runtime_identity "$input_runtime_user"
  python3 "$RELEASE_TOOL" validate "$input_release" >/dev/null
  # The shared lock lives under clean-data. The successful doctor check above
  # proved this parent safe; create only that parent before serializing the
  # first preparation.
  require_safe_directory_target "$DATA_DIR" 'clean data path'
  install -d -m 0700 "$DATA_DIR"
  chmod 0700 "$DATA_DIR"
  if [[ "$OPERATION_LOCK_HELD" != true ]]; then
    acquire_operation_lock
    trap 'release_operation_lock' EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
  fi
  require_safe_directory_target "$DATA_DIR" 'clean data path'
  require_safe_directory_target "$PRIVATE_DIR" 'clean private-input path'
  require_safe_directory_target "$RELEASE_DIR" 'clean release path'
  require_safe_directory_target "$RUNTIME_PROFILES_DIR" 'deployment runtime-profiles path'
  require_safe_directory_target "$RUNTIME_ENVIRONMENTS_DIR" 'deployment runtime-environments path'
  install -d -m 0700 "$DATA_DIR" "$PRIVATE_DIR" "$RELEASE_DIR" \
    "$RUNTIME_PROFILES_DIR" "$RUNTIME_ENVIRONMENTS_DIR"
  chmod 0700 "$DATA_DIR" "$PRIVATE_DIR" "$RELEASE_DIR" \
    "$RUNTIME_PROFILES_DIR" "$RUNTIME_ENVIRONMENTS_DIR"
  own_for_runtime "$DATA_DIR"
  own_for_runtime "$PRIVATE_DIR"
  own_for_runtime "$RUNTIME_PROFILES_DIR"
  own_for_runtime "$RUNTIME_ENVIRONMENTS_DIR"
  copy_exact_private "$input_release" "$RELEASE_FILE" 'release record' host
  local image uid gid authority_url setup env release_values release_id source_sha runtime_profile_sha256 runtime_profile_version runtime_profile_path runtime_environment_path connector_rehearsal_profile_file
  release_values="$(release_record_fields "$RELEASE_FILE" authority-image release-id runtime-profile-version source-sha)"
  { read -r image; read -r release_id; read -r runtime_profile_version; read -r source_sha; } <<<"$release_values"
  runtime_profile_sha256="$(runtime_profile_digest "$input_runtime_profile")"
  runtime_profile_path="$RUNTIME_PROFILES_DIR/$release_id.profile"
  runtime_environment_path="$RUNTIME_ENVIRONMENTS_DIR/$release_id.env"
  uid="$RUNTIME_UID"
  gid="$RUNTIME_GID"
  authority_url="https://$input_authority_host"
  connector_rehearsal_profile_file=''
  if [[ "$input_staging_connector_rehearsal_enabled" == true ]]; then
    connector_rehearsal_profile_file=/echo-clean/private/staging-connector-rehearsal.json
  fi
  setup="runtime_user=$input_runtime_user
organization_name=$input_organization_name
owner_display_name=$input_owner_display_name
owner_email=$input_owner_email
authority_host=$input_authority_host
authority_url=$authority_url
aws_region=$input_aws_region
authority_log_group=/echo-brain/authority/$input_authority_host
nango_integration_key=$input_nango_integration
release_id=$release_id
authority_image=$image
artifact_revision=$source_sha
runtime_profile_sha256=$runtime_profile_sha256
authority_uid=$uid
authority_gid=$gid"
  env="ECHO_CLEAN_AUTHORITY_HOST=$input_authority_host
ECHO_CLEAN_AUTHORITY_URL=$authority_url
ECHO_CLEAN_AUTHORITY_UID=$uid
ECHO_CLEAN_AUTHORITY_GID=$gid
ECHO_CLEAN_AUTHORITY_IMAGE=$image
ECHO_CLEAN_RELEASE_ID=$release_id
ECHO_CLEAN_RELEASE_SOURCE_SHA=$source_sha
ECHO_CLEAN_RUNTIME_PROFILE_SHA256=$runtime_profile_sha256
ECHO_CLEAN_RUNTIME_PROFILE_VERSION=$runtime_profile_version
ECHO_CLEAN_AWS_REGION=$input_aws_region
ECHO_CLEAN_AUTHORITY_LOG_GROUP=/echo-brain/authority/$input_authority_host
ECHO_CLEAN_NANGO_INTEGRATION=$input_nango_integration
ECHO_CLEAN_OWNER_EMAIL=$input_owner_email
ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=$connector_rehearsal_profile_file"
  if [[ "$input_staging_connector_rehearsal_enabled" == true ]]; then
    setup+=$'\n'"staging_connector_rehearsal_profile_sha256=$input_staging_connector_rehearsal_sha256"
  fi
  if [[ -n "$input_staging_synthetic_meetings_dir" ]]; then
    setup+=$'\n''staging_synthetic_meetings_dir=/echo-clean/meetings'
    env+=$'\n''ECHO_STAGING_SYNTHETIC_MEETINGS_DIR=/echo-clean/meetings'
  fi
  write_exact_file "$SETUP_FILE" "$setup" 'setup configuration' runtime
  write_exact_file "$ENV_FILE" "$env" 'Compose environment'
  write_exact_file "$runtime_environment_path" "$env" 'runtime environment snapshot' runtime
  copy_exact_private "$input_runtime_profile" "$runtime_profile_path" 'runtime profile' host
  copy_exact_private "$input_runtime_profile" "$ACTIVE_RUNTIME_PROFILE_FILE" 'active runtime profile' host
  copy_exact_private "$input_oidc_config" "$PRIVATE_DIR/oidc-config.json" 'OIDC configuration'
  copy_exact_private "$input_oidc_secret" "$PRIVATE_DIR/oidc-client-secret" 'OIDC client secret'
  copy_exact_private "$input_nango_secret_key" "$PRIVATE_DIR/nango-secret-key" 'Nango secret key'
  materialize_staging_connector_rehearsal_profile || fail 'could not persist the staging connector rehearsal profile'
  [[ "$input_staging_connector_rehearsal_enabled" != true ]] || own_for_runtime "$STAGING_CONNECTOR_REHEARSAL_PROFILE_PATH"
  copy_exact_private "$input_llm_credential" "$PRIVATE_DIR/llm-credential-source" 'LLM credential'
  if [[ -n "$input_staging_synthetic_meetings_dir" ]]; then
    require_safe_directory_target "$DATA_DIR/meetings" 'staging meetings directory'
    install -d -m 0700 "$DATA_DIR/meetings"
    own_for_runtime "$DATA_DIR/meetings"
    local name
    for name in "${STAGING_MEETING_FILES[@]}"; do
      [[ ! -L "$DATA_DIR/meetings/$name" ]] || fail 'existing staging meeting destination is unsafe'
      copy_exact_private "$input_staging_synthetic_meetings_dir/$name" "$DATA_DIR/meetings/$name" 'staging meeting'
    done
  fi
  materialize_runtime_profile "$ACTIVE_RUNTIME_PROFILE_FILE" "$release_id"
  # This render is intentionally offline: prepare never builds or pulls an image.
  compose_clean config >/dev/null
  printf 'prepared=true\nnext_action=Run onboard-clean-v1.sh resume on this server.\n'
}

setup_value() {
  local key="$1" value
  value="$(sed -n "s/^${key}=//p" "$SETUP_FILE")"
  [[ -n "$value" ]] || fail "setup configuration is missing $key"
  printf '%s\n' "$value"
}

bootstrap() {
  compose_clean run --rm --no-deps --entrypoint node authority \
    "$SETUP_COMMAND" bootstrap \
    --state-dir /echo-clean/state \
    --organization-name "$(setup_value organization_name)" \
    --owner-display-name "$(setup_value owner_display_name)" \
    --owner-email "$(setup_value owner_email)" \
    --authority-url "$(setup_value authority_url)" \
    --oidc-config /echo-clean/private/oidc-config.json \
    --artifact-revision "$(setup_value artifact_revision)"
}

capture_rehearsal_provider_inputs() {
  local stage="$1" connector_mode="$2" destination="$1/input" name source
  [[ ! -e "$destination" && ! -L "$destination" ]] || return 1
  REHEARSAL_STAGE_CAPTURED=true
  install -d -m 0700 "$destination" || return 1
  for name in "$INPUT_MANIFEST_NAME" "$INPUT_RELEASE_NAME" "$INPUT_RUNTIME_PROFILE_NAME"; do
    install -m 0600 "$stage/nonsecret/$name" "$destination/$name" || return 1
  done
  local -a sources=(
    "$PRIVATE_DIR/oidc-config.json:$INPUT_OIDC_CONFIG_NAME"
    "$PRIVATE_DIR/oidc-client-secret:$INPUT_OIDC_SECRET_NAME"
    "$PRIVATE_DIR/nango-secret-key:$INPUT_NANGO_SECRET_KEY_NAME"
    "$PRIVATE_DIR/llm-credential-source:$INPUT_LLM_CREDENTIAL_NAME"
  )
  for source in "${sources[@]}"; do
    name="${source#*:}"
    source="${source%%:*}"
    require_runtime_private_file "$source" 'existing provider input'
    install -m 0600 "$source" "$destination/$name" || return 1
  done
  input_dir="$destination"
  check_input_dir && validate_rehearsal_inputs "$connector_mode" && validate_input_oidc_callback && validate_input_nango_secret_key && \
    captured_rehearsal_matches_stage "$stage"
}

captured_rehearsal_matches_stage() {
  local stage="$1" name
  for name in "$INPUT_MANIFEST_NAME" "$INPUT_RELEASE_NAME" "$INPUT_RUNTIME_PROFILE_NAME"; do
    cmp -s "$stage/input/$name" "$stage/nonsecret/$name" || return 1
  done
}

remove_rehearsal_captured_inputs() {
  local stage="$1" destination="$1/input" path
  stage_material_matches_marker "$stage" || return 1
  [[ -e "$destination" || -L "$destination" ]] || return 0
  [[ -d "$destination" && ! -L "$destination" && "$(portable_stat_uid "$destination")" == "$(id -u)" && "$(portable_stat_mode "$destination")" == 700 ]] || return 1
  shopt -s nullglob dotglob
  local -a entries=("$destination"/*)
  shopt -u nullglob dotglob
  if [[ -z "${entries[*]-}" ]]; then
    rmdir "$destination"
    return
  fi
  for path in "${entries[@]}"; do
    case "${path##*/}" in
      "$INPUT_MANIFEST_NAME"|"$INPUT_RELEASE_NAME"|"$INPUT_RUNTIME_PROFILE_NAME")
        require_regular_private_file "$path" && cmp -s "$path" "$stage/nonsecret/${path##*/}" || return 1 ;;
      "$INPUT_OIDC_CONFIG_NAME"|"$INPUT_OIDC_SECRET_NAME"|"$INPUT_NANGO_SECRET_KEY_NAME"|"$INPUT_LLM_CREDENTIAL_NAME")
        require_regular_private_file "$path" || return 1 ;;
      *) return 1 ;;
    esac
  done
  rm -- "${entries[@]}" || return 1
  rmdir "$destination"
}

restore_rehearsal_stage_after_failed_replace() {
  local stage="$1"
  [[ -n "$stage" && "$REHEARSAL_STAGE_CAPTURED" == true ]] || return 0
  remove_rehearsal_captured_inputs "$stage" >/dev/null 2>&1 || return 1
  write_rehearsal_stage_marker "$stage" staged >/dev/null 2>&1
}

replace_rehearsal_rollback_on_exit() {
  local exit_status="${1:-1}" restored=true restarted=true archived_environment
  trap - EXIT HUP INT TERM
  archived_environment="$REHEARSAL_ARCHIVE/.env.clean-v1"
  if [[ "$REHEARSAL_ROLLBACK_ARMED" == true ]]; then
    if [[ "$REHEARSAL_DATA_MUTATED" == true ]]; then
      if ! find "$DATA_DIR" -xdev -depth -mindepth 1 \
        ! -path "$OPERATION_LOCK_DIR" \
        ! -path "$OPERATION_LOCK_DIR/*" \
        -delete ||
        ! cp -a -x "$REHEARSAL_ARCHIVED_DATA/." "$DATA_DIR/"; then
        restored=false
      fi
    fi
    if [[ -f "$archived_environment" && ! -L "$archived_environment" ]]; then
      if [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]]; then
        if [[ ! -f "$ENV_FILE" || -L "$ENV_FILE" ]] ||
          ! cmp -s "$archived_environment" "$ENV_FILE"; then
          restored=false
        fi
      elif ! mv "$archived_environment" "$ENV_FILE"; then
        restored=false
      fi
    elif [[ ! -f "$ENV_FILE" || -L "$ENV_FILE" ]]; then
      restored=false
    fi
    if [[ "$restored" == true && "$REHEARSAL_RUNTIME_STOPPED" == true ]]; then
      if ! start_runtime ||
        ! running_authority ||
        ! healthy_authority ||
        ! authority_uses_accepted_image ||
        ! runtime_uses_accepted_runtime_profile; then
        restarted=false
      fi
    fi
    if [[ "$restored" == true && "$restarted" == true ]] &&
      [[ -n "$REHEARSAL_ARCHIVE" ]] && ! rm -rf -- "$REHEARSAL_ARCHIVE"; then
      restored=false
    fi
    if [[ "$restored" == true && "$restarted" == true ]]; then
      printf 'onboard-clean-v1: live data and environment were restored and the prior runtime was restarted after interrupted rehearsal replacement\n' >&2
    else
      printf 'onboard-clean-v1: interrupted rehearsal replacement requires recovery from %s\n' "$REHEARSAL_ARCHIVE" >&2
    fi
  fi
  if [[ "$restored" == true ]]; then
    restore_rehearsal_stage_after_failed_replace "$REHEARSAL_STAGE_DIRECTORY" || \
      printf 'onboard-clean-v1: captured rehearsal provider inputs were retained for manual secure recovery\n' >&2
  fi
  release_operation_lock
  exit "$exit_status"
}

disarm_rehearsal_rollback() {
  REHEARSAL_ROLLBACK_ARMED=false
  trap - HUP INT TERM
  trap 'release_operation_lock' EXIT
}

replace_rehearsal() {
  local reuse_operation_id='' reuse_stage='' connector_mode
  if [[ $# -eq 1 && "$1" == --confirm-no-live-users ]]; then
    :
  elif [[ $# -eq 3 && "${1:-}" == --confirm-no-live-users && "${2:-}" == --reuse-provider-inputs ]]; then
    reuse_operation_id="$3"
    require_rehearsal_operation_id "$reuse_operation_id"
  else
    usage
  fi
  acquire_operation_lock
  trap 'replace_rehearsal_rollback_on_exit "$?"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  [[ -d "$DATA_DIR" && ! -L "$DATA_DIR" ]] || \
    fail 'clean rehearsal data directory is unsafe'
  command -v mountpoint >/dev/null 2>&1 || \
    fail 'mountpoint is required to verify the retained rehearsal data volume'
  mountpoint -q "$DATA_DIR" || \
    fail 'clean rehearsal data directory is not the retained data mount'
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || \
    fail 'clean rehearsal environment file is unsafe'
  if [[ -n "$reuse_operation_id" ]]; then
    require_prepared
    staged_candidate_present && fail 'a candidate release is staged; finish its promotion or rollback before replacing this rehearsal'
    select_runtime_identity "$(setup_value runtime_user)"
    require_image_present
    local status_json
    status_json="$(setup_status)"
    terminal_green "$status_json" || refuse_provider_reuse "$status_json"
    reuse_stage="$(rehearsal_stage_dir "$reuse_operation_id")"
    require_safe_rehearsal_stage "$reuse_stage" || fail 'rehearsal input stage is missing or unsafe'
    local marker_values
    marker_values="$(read_rehearsal_stage_marker "$reuse_stage")" || fail 'staged rehearsal receipt is invalid'
    [[ "$(sed -n '2p' <<< "$marker_values")" == "$reuse_operation_id" ]] || fail 'staged rehearsal receipt is invalid'
    connector_mode="$(sed -n '9p' <<< "$marker_values")"
    input_dir="$reuse_stage/nonsecret"
    select_rehearsal_meeting_input "$reuse_stage" "$connector_mode"
    check_rehearsal_nonsecret_input_dir && validate_rehearsal_inputs "$connector_mode" || \
      fail 'staged rehearsal inputs are invalid or incomplete'
    stage_marker_matches_current_preparation "$reuse_stage" staged || \
      fail 'staged rehearsal inputs do not match the current Authority owner, host, runtime, region, and Nango integration'
    REHEARSAL_STAGE_DIRECTORY="$reuse_stage"
    [[ -d "$PRIVATE_DIR" && ! -L "$PRIVATE_DIR" && "$(portable_stat_uid "$PRIVATE_DIR")" == "$RUNTIME_UID" && "$(portable_stat_mode "$PRIVATE_DIR")" == 700 ]] || \
      fail 'existing provider input directory is unsafe'
    local required_source
    for required_source in \
      "$PRIVATE_DIR/oidc-config.json" "$PRIVATE_DIR/oidc-client-secret" "$PRIVATE_DIR/nango-secret-key" \
      "$PRIVATE_DIR/llm-credential-source"; do
      require_runtime_private_file "$required_source" 'existing provider input'
    done
  fi
  REHEARSAL_ROLLBACK_ARMED=true
  if [[ -n "$reuse_operation_id" ]]; then
    capture_rehearsal_provider_inputs "$reuse_stage" "$connector_mode" || \
      fail 'could not securely capture the current provider inputs before rehearsal replacement'
    local -a capture_args=(--input-dir "$input_dir")
    if [[ -n "$input_staging_synthetic_meetings_dir" ]]; then
      capture_args+=(--staging-synthetic-meetings-dir "$input_staging_synthetic_meetings_dir")
    fi
    local capture_doctor
    capture_doctor="$(doctor "${capture_args[@]}")" || \
      fail 'captured rehearsal inputs did not pass the preparation preflight'
    [[ "$capture_doctor" == '{"ok":true,'* ]] || \
      fail 'captured rehearsal inputs did not pass the preparation preflight'
    write_rehearsal_stage_marker "$reuse_stage" captured || \
      fail 'could not bind captured provider inputs to the rehearsal receipt'
  fi
  REHEARSAL_RUNTIME_STOPPED=true
  compose_clean down --remove-orphans
  local archive_root="$DEPLOY_DIR/retired-rehearsals" archive archived_data
  archive="$archive_root/$(date -u +%Y%m%dT%H%M%SZ)"
  archived_data="$archive/clean-data"
  install -d -m 0700 "$archive_root"
  [[ ! -e "$archive" ]] || fail 'a rehearsal archive already exists for this second; retry later'
  install -d -m 0700 "$archive" "$archived_data"
  if ! cp -a -x "$DATA_DIR/." "$archived_data/" ||
    ! diff -qr "$DATA_DIR" "$archived_data" >/dev/null; then
    rm -rf -- "$archive"
    fail 'could not verify the rehearsal data archive; live data was left unchanged'
  fi
  rm -f "$archived_data/.authority-operation-lock/owner-pid"
  if [[ -d "$archived_data/.authority-operation-lock" ]] &&
    ! rmdir "$archived_data/.authority-operation-lock"; then
    rm -rf -- "$archive"
    fail 'the copied operation lock was not exact; live data was left unchanged'
  fi
  REHEARSAL_ARCHIVE="$archive"
  REHEARSAL_ARCHIVED_DATA="$archived_data"
  if ! mv "$ENV_FILE" "$archive/.env.clean-v1"; then
    fail 'could not archive the rehearsal environment; automatic rollback will run'
  fi
  REHEARSAL_DATA_MUTATED=true
  if ! find "$DATA_DIR" -xdev -depth -mindepth 1 \
    ! -path "$OPERATION_LOCK_DIR" \
    ! -path "$OPERATION_LOCK_DIR/*" \
    -delete; then
    fail 'could not clear the retired rehearsal; automatic rollback will run'
  fi
  if [[ -n "$reuse_operation_id" ]]; then
    write_rehearsal_stage_marker "$reuse_stage" reset || \
      fail 'rehearsal was reset but the captured-input receipt could not be updated; retain the private stage for recovery'
  fi
  disarm_rehearsal_rollback
  if [[ -n "$reuse_operation_id" ]]; then
    printf 'rehearsal_replaced=true\narchive=%s\noperation_id=%s\nnext_action=Run prepare-rehearsal with this operation id.\n' "$archive" "$reuse_operation_id"
  else
    printf 'rehearsal_replaced=true\narchive=%s\nnext_action=Run prepare with the new exact release and onboarding inputs.\n' "$archive"
  fi
}

prepare_rehearsal() {
  [[ $# -eq 2 && "$1" == --operation-id ]] || usage
  local operation_id="$2" stage state connector_mode marker_values
  require_rehearsal_operation_id "$operation_id"
  require_host_prerequisites
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  stage="$(rehearsal_stage_dir "$operation_id")"
  require_safe_rehearsal_stage "$stage" || fail 'rehearsal input stage is missing or unsafe'
  marker_values="$(read_rehearsal_stage_marker "$stage")" || fail 'rehearsal stage receipt is invalid'
  [[ "$(sed -n '2p' <<< "$marker_values")" == "$operation_id" ]] || fail 'rehearsal stage receipt is invalid'
  state="$(sed -n '1p' <<< "$marker_values")"
  connector_mode="$(sed -n '9p' <<< "$marker_values")"
  if [[ "$state" == completed ]]; then
    require_prepared
    stage_marker_matches_current_preparation "$stage" completed || \
      fail 'completed rehearsal receipt does not match the prepared Authority'
    prepared_rehearsal_matches_stage "$stage" "$connector_mode" || \
      fail 'completed rehearsal material does not match the prepared Authority'
    if [[ -e "$stage/input" || -L "$stage/input" ]]; then
      remove_rehearsal_captured_inputs "$stage" || \
        fail 'completed rehearsal still has unsafe captured provider inputs'
    fi
    printf 'rehearsal_prepared=true\noperation_id=%s\nnext_action=Run onboard-clean-v1.sh resume on this server.\n' "$operation_id"
    return
  fi
  [[ "$state" == reset ]] || fail 'rehearsal inputs must be captured and the prior rehearsal reset before preparation'
  stage_material_matches_marker "$stage" || fail 'staged rehearsal inputs no longer match the transfer receipt'
  input_dir="$stage/input"
  select_rehearsal_meeting_input "$stage" "$connector_mode"
  check_input_dir && validate_rehearsal_inputs "$connector_mode" || \
    fail 'captured rehearsal inputs are invalid or incomplete'
  captured_rehearsal_matches_stage "$stage" || \
    fail 'captured rehearsal non-secret inputs no longer match the staged transfer material'
  local -a prepare_args=(--input-dir "$input_dir")
  if [[ -n "$input_staging_synthetic_meetings_dir" ]]; then
    prepare_args+=(--staging-synthetic-meetings-dir "$input_staging_synthetic_meetings_dir")
  fi
  prepare "${prepare_args[@]}"
  if [[ "$connector_mode" == true ]]; then
    prepared_rehearsal_matches_stage "$stage" "$connector_mode" || \
      fail 'prepared connector rehearsal does not match the staged material'
  fi
  write_rehearsal_stage_marker "$stage" completed || \
    fail 'rehearsal prepared but its completion receipt could not be written'
  remove_rehearsal_captured_inputs "$stage" || \
    fail 'rehearsal prepared but captured provider inputs could not be securely removed; rerun prepare-rehearsal to finish cleanup'
  printf 'rehearsal_prepared=true\noperation_id=%s\nnext_action=Run onboard-clean-v1.sh resume on this server.\n' "$operation_id"
}

resume_bootstrap() {
  compose_clean run --rm --no-deps --entrypoint node authority \
    "$SETUP_COMMAND" resume --state-dir /echo-clean/state
}

install_credentials() {
  compose_clean run --rm --no-deps --entrypoint node authority \
    "$SETUP_COMMAND" credentials-install \
    --state-dir /echo-clean/state \
    --llm-credential-file /echo-clean/private/llm-credential-source
}

install_credentials_quiet() {
  activation_compose_quiet run --rm --no-deps --entrypoint node authority \
    "$SETUP_COMMAND" credentials-install \
    --state-dir /echo-clean/state \
    --llm-credential-file /echo-clean/private/llm-credential-source
}

require_runtime_private_file() {
  local path="$1" label="$2"
  [[ -f "$path" && ! -L "$path" ]] || fail "$label destination is unsafe"
  [[ "$(portable_stat_uid "$path")" == "$RUNTIME_UID" ]] || \
    fail "$label destination is not runtime-user-owned"
  [[ "$(portable_stat_mode "$path")" == 600 ]] || \
    fail "$label destination is not mode 0600"
  [[ "$(portable_stat_nlink "$path")" == 1 ]] || \
    fail "$label destination must not be hard-linked"
}

replace_runtime_private() {
  local source="$1" destination="$2" label="$3" temporary
  local destination_directory="${destination%/*}"
  temporary="$(mktemp "$destination_directory/.${label}.XXXXXX" 2>/dev/null)" || return 1
  if ! install -m 0600 "$source" "$temporary" >/dev/null 2>&1; then
    rm -f "$temporary" >/dev/null 2>&1 || true
    return 1
  fi
  if [[ "$EXECUTOR_UID" == 0 ]] && \
    ! chown "$RUNTIME_UID:$RUNTIME_GID" "$temporary" >/dev/null 2>&1; then
    rm -f "$temporary" >/dev/null 2>&1 || true
    return 1
  fi
  if ! mv -f "$temporary" "$destination" >/dev/null 2>&1; then
    rm -f "$temporary" >/dev/null 2>&1 || true
    return 1
  fi
}

backup_runtime_private() {
  local source="$1" backup="$2"
  install -m 0600 "$source" "$backup" >/dev/null 2>&1 || return 1
  if [[ "$EXECUTOR_UID" == 0 ]]; then
    chown "$RUNTIME_UID:$RUNTIME_GID" "$backup" >/dev/null 2>&1 || return 1
  fi
}

restore_provider_backups() {
  local llm_source_backup="$1" llm_active_backup="$2"
  local llm_source_destination="$PRIVATE_DIR/llm-credential-source"
  local active_directory="$DATA_DIR/state/credentials"
  replace_runtime_private \
      "$llm_source_backup" "$llm_source_destination" 'llm-credential' &&
    replace_runtime_private \
      "$llm_active_backup" "$active_directory/llm-credential" 'llm-active'
}

provider_rollback_and_verify() {
  ACTIVATION_ROLLBACK_FAILURE_STAGE=''
  if ! activation_compose_quiet down; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='stop'
    return 1
  fi
  if ! restore_provider_backups \
      "$ACTIVATION_LLM_SOURCE_BACKUP" \
      "$ACTIVATION_LLM_ACTIVE_BACKUP"; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='restore'
    return 1
  fi
  if ! activation_compose_quiet up -d --no-build --wait --wait-timeout 90; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='start'
    return 1
  fi
  if ! running_authority; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='running'
    return 1
  fi
  if ! healthy_authority; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='health'
    return 1
  fi
  if ! authority_uses_accepted_image; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='image'
    return 1
  fi
  if ! wait_for_public_descriptor; then
    ACTIVATION_ROLLBACK_FAILURE_STAGE='descriptor'
    return 1
  fi
  return 0
}

remove_provider_rollback_copies() {
  rm -f \
    "$ACTIVATION_LLM_SOURCE_BACKUP" \
    "$ACTIVATION_LLM_ACTIVE_BACKUP" >/dev/null 2>&1
}

disarm_provider_rollback() {
  trap - HUP INT TERM
  trap 'release_operation_lock' EXIT
}

activation_signal_exit() {
  local exit_status="$1"
  trap - HUP INT TERM
  if [[ "$ACTIVATION_CHILD_PID" =~ ^[0-9]+$ ]] && \
    kill -0 "$ACTIVATION_CHILD_PID" >/dev/null 2>&1; then
    kill -TERM "$ACTIVATION_CHILD_PID" >/dev/null 2>&1 || true
    wait "$ACTIVATION_CHILD_PID" >/dev/null 2>&1 || true
  fi
  ACTIVATION_CHILD_PID=''
  exit "$exit_status"
}

activation_rollback_on_exit() {
  local exit_status="${1:-1}"
  trap - EXIT HUP INT TERM
  if provider_rollback_and_verify >/dev/null 2>&1; then
    remove_provider_rollback_copies || true
    printf 'onboard-clean-v1: provider credential activation was interrupted; previous credentials were restored and verified\n' >&2
  else
    printf 'onboard-clean-v1: provider credential activation was interrupted; automatic rollback could not be verified at stage=%s and rollback copies were retained\n' "$ACTIVATION_ROLLBACK_FAILURE_STAGE" >&2
  fi
  release_operation_lock
  exit "$exit_status"
}

arm_provider_rollback() {
  ACTIVATION_LLM_SOURCE_BACKUP="$1"
  ACTIVATION_LLM_ACTIVE_BACKUP="$2"
  trap 'activation_rollback_on_exit "$?"' EXIT
  trap 'activation_signal_exit 129' HUP
  trap 'activation_signal_exit 130' INT
  trap 'activation_signal_exit 143' TERM
}

activate_provider_credentials() {
  require_input_dir_argument "$@"
  require_host_prerequisites
  require_prepared
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if staged_candidate_present; then
    fail 'a candidate release is staged; finish its promotion or rollback before activating provider credentials'
  fi
  if ! check_provider_activation_input_dir; then
    fail 'provider activation input must contain exactly current-executor-owned mode-0600 llm-credential file in a mode-0700 directory'
  fi
  select_runtime_identity "$(setup_value runtime_user)"
  local llm_source_destination="$PRIVATE_DIR/llm-credential-source"
  local active_directory="$DATA_DIR/state/credentials"
  local llm_active_destination="$active_directory/llm-credential"
  require_runtime_private_file "$llm_source_destination" 'LLM credential source'
  require_runtime_private_file "$llm_active_destination" 'active LLM credential'
  require_image_present
  local status_json
  status_json="$(setup_status)"
  terminal_green "$status_json" || \
    fail 'provider credentials can activate only on a complete, healthy Authority using the accepted image'

  local llm_source_backup llm_active_backup
  if ! llm_source_backup="$(mktemp "$PRIVATE_DIR/.llm-source.previous.XXXXXX" 2>/dev/null)" ||
    ! llm_active_backup="$(mktemp "$active_directory/.llm-active.previous.XXXXXX" 2>/dev/null)"; then
    rm -f "${llm_source_backup:-}" "${llm_active_backup:-}" >/dev/null 2>&1 || true
    fail 'could not prepare private provider-credential rollback copies'
  fi
  if ! backup_runtime_private "$llm_source_destination" "$llm_source_backup" ||
    ! backup_runtime_private "$llm_active_destination" "$llm_active_backup"; then
    rm -f "$llm_source_backup" "$llm_active_backup" >/dev/null 2>&1 || true
    fail 'could not prepare private provider-credential rollback copies'
  fi

  arm_provider_rollback "$llm_source_backup" "$llm_active_backup"

  if ! activation_compose_quiet down; then
    disarm_provider_rollback
    rm -f "$llm_source_backup" "$llm_active_backup" >/dev/null 2>&1 || true
    fail 'could not stop the healthy Authority before provider-credential activation'
  fi

  local installed=false
  if replace_runtime_private \
      "$input_llm_credential" "$llm_source_destination" 'llm-credential' &&
    install_credentials_quiet; then
    installed=true
  fi

  if [[ "$installed" == true ]] && \
    activation_compose_quiet up -d --no-build --wait --wait-timeout 90 && \
    running_authority && \
    healthy_authority && \
    authority_uses_accepted_image && \
    wait_for_public_descriptor; then
    disarm_provider_rollback
    if ! remove_provider_rollback_copies; then
      fail 'provider credentials activated, but private rollback copies could not be removed'
    fi
    printf 'provider_credentials_activated=true\n'
    printf 'release_id=%s\n' "$(release_field release-id)"
    printf 'authority_healthy=true\n'
    printf 'authority_exact_accepted_image=true\n'
    printf 'public_descriptor_healthy=true\n'
    return
  fi

  if provider_rollback_and_verify; then
    disarm_provider_rollback
    if ! remove_provider_rollback_copies; then
      fail 'provider credential activation failed; previous credentials were restored and verified, but private rollback copies could not be removed'
    fi
    fail 'provider credential activation failed; previous credentials were restored and verified'
  fi
  disarm_provider_rollback
  fail "provider credential activation failed; automatic rollback could not be verified at stage=$ACTIVATION_ROLLBACK_FAILURE_STAGE and rollback copies were retained"
}

finalize() {
  local directory
  directory="$(staging_meetings_directory)"
  set -- "$SETUP_COMMAND" finalize --state-dir /echo-clean/state
  if [[ -n "$directory" ]]; then
    set -- "$@" --staging-synthetic-meetings-dir "$directory"
  fi
  compose_clean run --rm --no-deps --entrypoint node authority \
    "$@"
}

print_personal_claude_setup_action() {
  printf '%s\n' 'HOST ACTION: Enable native Claude before continuing staging onboarding. Run sudo ./onboard-clean-v1.sh personal-claude login, then sudo ./onboard-clean-v1.sh personal-claude enable and sudo ./onboard-clean-v1.sh personal-claude status. Rerun the onboarding command after Claude is signed in and enabled.'
}

resume() {
  local existing_slack_app='' create_slack_app=false
  if [[ $# -eq 2 && "$1" == --existing-slack-app && "$2" =~ ^A[A-Z0-9]{2,63}$ ]]; then
    existing_slack_app="$2"
  elif [[ $# -eq 1 && "$1" == --create-slack-app ]]; then
    create_slack_app=true
  elif [[ $# -ne 0 ]]; then
    usage
  fi
  acquire_operation_lock resume
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  if staged_candidate_present; then
    fail 'a candidate release is staged; use update-clean-v1.sh status, then promote or roll it back before resuming accepted onboarding'
  fi
  require_prepared
  ensure_image
  local status_json step loops=0
  while (( loops < 5 )); do
    status_json="$(setup_status)"
    step="$(next_step_from_status "$status_json")"
    case "$step" in
      run_bootstrap)
        bootstrap
        start_runtime
        ;;
      resume_bootstrap)
        resume_bootstrap
        start_runtime
        ;;
      enable_personal_claude)
        start_runtime
        print_personal_claude_setup_action
        print_status "$status_json"
        return
        ;;
      complete_founder_browser_login)
        start_runtime
        local initial_owner_invitation="$DATA_DIR/state/onboarding/founder-person-invitation.json" client_sha256 client_version release_id source_sha
        [[ -f "$initial_owner_invitation" && ! -L "$initial_owner_invitation" ]] || \
          fail 'initial-owner invitation is missing from the expected clean state path'
        client_sha256="$(release_field client-sha256)"
        client_version="$(release_field client-version)"
        release_id="$(release_field release-id)"
        source_sha="$(release_field source-sha)"
        printf 'ACTION: Privately transfer invitation %s, canonical accepted release record %s, and the verified Person onboarding kit matching that release to the initial-owner machine; preserve the invitation mode 0600. Do not use a preexisting global echo-brain command. Run "<release-matched-kit>/Start-ECHO.sh" --install-only, then "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person login --invitation <transferred-absolute-path> --open-browser. If login reports that this Mac is already signed in and this invitation is for a different person, run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person logout, then retry that same login command.\n' \
          "$initial_owner_invitation" "$RELEASE_FILE"
        printf 'RELEASE-MATCHED-KIT: release_id=%s source_sha=%s client_version=%s client_artifact_sha256=%s\n' \
          "$release_id" "$source_sha" "$client_version" "$client_sha256"
        printf 'KIT-BUILD: If no verified kit was supplied, use a reviewed checkout at source_sha above and deploy/release/README.md. Obtain the artifact only from the privately transferred accepted release record, verify its SHA-256, build the macOS-arm64 command-line kit with `npm run kit:person-onboarding -- --target darwin-arm64 --installation cli-kit --release <accepted-release.json> --artifact <exact-client.tgz> --output <private-kit.zip>`, unzip it, then use its echo-person-onboarding-kit/Start-ECHO.sh as the release-matched kit above.\n'
        print_status "$(setup_status)"
        return
        ;;
      # Earlier Authority images report these two v2 handoffs on resume.
      connect_slack_in_app)
        start_runtime
        if [[ -n "$existing_slack_app" ]]; then
          printf 'ACTION: On the initial-owner machine, run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools setup --tool slack --existing-app %s, supply that app\047s configuration token, client ID, client secret and signing secret at the four hidden prompts, and finish the install it opens. If setup already saved this app\047s credentials and only consent needs resuming, run person tools setup --tool slack --reconnect instead. Never combine --existing-app and --reconnect.\n' "$existing_slack_app"
        elif [[ "$create_slack_app" == true ]]; then
          printf 'ACTION: You chose to create a new Slack app. On the initial-owner machine, run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools setup --tool slack, paste a Slack app configuration token at its hidden prompt, and finish the install it opens.\n'
        else
          printf 'ACTION: Reuse the designated Slack app. On this host, rerun ./onboard-clean-v1.sh resume --existing-slack-app <app-id> with the ID retained in the operator handoff; then follow the emitted owner-Mac command. Only if you explicitly choose to create a new Slack app, rerun ./onboard-clean-v1.sh resume --create-slack-app.\n'
        fi
        print_status "$(setup_status)"
        return
        ;;
      complete_founder_slack_link)
        start_runtime
        printf 'ACTION: On the initial-owner machine, run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools connect --tool slack and finish the Slack sign-in it opens. Without a browser: "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools connect --tool slack --method dm-code --slack-user <U…>.\n'
        print_status "$(setup_status)"
        return
        ;;
      install_provider_credentials)
        if [[ -e "$PRIVATE_DIR/personal-claude.json" || -L "$PRIVATE_DIR/personal-claude.json" ]]; then
          resume_selected_claude_sign_in "$status_json"
          return
        fi
        compose_clean down
        install_credentials
        ;;
      run_finalize)
        compose_clean down
        finalize
        start_runtime
        ;;
      ready_to_start)
        start_runtime
        if [[ -n "$(staging_meetings_directory)" ]]; then
          printf 'OPERATOR ACTION: Before the first approval, save the four pending review IDs on the owner Mac with verify-visibility.mjs pin as described in deploy/organization-authority/README.md. Keep the original file for the owner check.\n'
          printf 'FOUNDER ACTION: Approve the four synthetic meetings on the desktop (or in Slack, if linked): share the first three with a project the employee belongs to and choose Only me for the commercial exception.\n'
          printf 'OPERATOR ACTION: List and search the approved meetings with the installed owner client. Run verify-visibility.mjs owner on the owner Mac, then verify-visibility.mjs employee on the employee Mac.\n'
          printf 'HOST ACTION: Rerun ./onboard-clean-v1.sh resume, then ./onboard-clean-v1.sh status after the approved head and search generation are current.\n'
          printf 'PROOF: Terminal green requires all four published fixture approvals and current owner reads; the visibility choices and employee permission checks require separate manual verification.\n'
          print_status "$(setup_status)"
          return
        fi
        printf 'HOST ACTION: On the exact staging host, run ./update-clean-v1.sh canary.\n'
        printf 'FOUNDER ACTION: Approve the canary meeting on the desktop (or in Slack, if linked).\n'
        printf 'OPERATOR ACTION: After the founder approves, on the initial-owner machine verify the installed client matches the accepted release, then run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person records --limit 20 and "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person records --query "SYNTHETIC STAGING CANARY".\n'
        printf 'HOST ACTION: On the exact staging host, rerun ./onboard-clean-v1.sh resume, then ./onboard-clean-v1.sh status. The staging-only synthetic receipt is release-bound; terminal green still requires one positive Layer 1 read and one positive Layer 2 search after the approved record and current generation.\n'
        print_status "$(setup_status)"
        return
        ;;
      complete)
        start_runtime
        status_json="$(setup_status)"
        terminal_green "$status_json" || \
          fail 'durable canary evidence is complete, but Authority is not running, healthy, and on the accepted image'
        printf 'onboarding_complete=true\n'
        print_status "$status_json"
        return
        ;;
      recover_setup_plan)
        fail 'initial-owner setup state exists without a recoverable setup plan; stop and recover the clean state before retrying'
        ;;
      *) fail "unexpected initial-owner setup next_step: $step" ;;
    esac
    ((loops += 1))
  done
  fail 'onboarding did not reach a human-action or ready stage after five durable transitions'
}

require_candidate_initial_onboarding_continuation() {
  [[ -f "$SETUP_FILE" && ! -L "$SETUP_FILE" ]] || fail 'clean onboarding setup configuration is missing or unsafe'
  [[ -f "$RELEASE_FILE" && ! -L "$RELEASE_FILE" ]] || fail 'accepted clean release record is missing or unsafe'
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || fail 'clean Compose environment is missing or unsafe'
  python3 "$RELEASE_TOOL" validate "$RELEASE_FILE" >/dev/null || fail 'accepted clean-v1 release record is not canonical'
  staged_candidate_present
  candidate_setup_readiness_is_initial_onboarding || \
    fail 'staged candidate is not bound to this accepted initial-onboarding state'
  select_runtime_identity "$(setup_value runtime_user)"
  [[ "$(setup_value authority_host)" == authority-staging.echobrain.org ]] || \
    fail 'staged initial-onboarding continuation is available only on the exact Authority staging host'
  runtime_profile_matches_candidate_tuple || \
    fail 'staged candidate runtime profile or environment is missing, noncanonical, or drifted'
  require_candidate_image_present
  for required in oidc-config.json oidc-client-secret nango-secret-key llm-credential-source; do
    require_runtime_private_file "$PRIVATE_DIR/$required" 'fixed private input'
  done
  staging_meetings_directory >/dev/null
}

require_running_candidate_runtime() {
  running_authority || return 0
  healthy_authority && authority_uses_release_image "$CANDIDATE_FILE" && \
    runtime_uses_candidate_runtime_profile || \
    fail 'running staged candidate is unhealthy or differs from its exact release and runtime profile'
}

require_ready_candidate_runtime() {
  if ! running_authority; then
    start_runtime || fail 'staged candidate could not restart; inspect its exact candidate status before retrying'
  fi
  running_authority && healthy_authority && authority_uses_release_image "$CANDIDATE_FILE" && \
    runtime_uses_candidate_runtime_profile || \
    fail 'staged candidate is unhealthy or differs from its exact release and runtime profile'
}

continue_staged_initial_onboarding() {
  acquire_operation_lock continue-staged-initial-onboarding
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  require_candidate_initial_onboarding_continuation
  local status_json step loops=0
  while (( loops < 3 )); do
    require_running_candidate_runtime
    status_json="$(setup_status)"
    step="$(next_step_from_status "$status_json")"
    case "$step" in
      enable_personal_claude)
        require_ready_candidate_runtime
        print_personal_claude_setup_action
        print_status "$status_json"
        return
        ;;
      install_provider_credentials)
        compose_clean down
        install_credentials
        start_runtime || fail 'staged candidate could not restart after credential installation; retry this continuation only after inspecting its exact candidate status'
        ;;
      run_finalize)
        compose_clean down
        finalize
        start_runtime || fail 'staged candidate could not restart after finalization; retry this continuation only after inspecting its exact candidate status'
        ;;
      ready_to_start)
        require_ready_candidate_runtime
        printf 'candidate_initial_onboarding_ready=true\n'
        printf 'release_state=staged_candidate\n'
        printf 'authority_exact_candidate_image=true\n'
        printf 'runtime_exact_candidate_profile=true\n'
        printf 'terminal_green=false\n'
        printf 'next_action=Run update-clean-v1.sh canary for this exact staged candidate.\n'
        return
        ;;
      *)
        fail "staged initial-onboarding continuation refuses next_step: $step"
        ;;
    esac
    ((loops += 1))
  done
  fail 'staged initial-onboarding continuation did not reach ready_to_start after three durable transitions'
}

status() {
  require_host_prerequisites
  if staged_candidate_present; then
    print_staged_candidate_status
    return
  fi
  require_prepared
  require_image_present
  local status_json
  status_json="$(setup_status)"
  print_status "$status_json"
}

require_extraction_recovery_lane() {
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  require_prepared
  if staged_candidate_present; then
    fail 'a candidate release is staged; finish promotion or rollback before extraction recovery'
  fi
  require_image_present
}

extraction_attempts() {
  # Every attempt, or the newest --limit of them.
  local -a limit=()
  if [[ $# -ne 0 ]]; then
    [[ $# -eq 2 && "$1" == --limit && "$2" =~ ^[1-9][0-9]{0,15}$ ]] || usage
    limit=(--limit "$2")
  fi
  require_extraction_recovery_lane
  compose_clean run --rm --no-deps --pull never --entrypoint node authority \
    "$EXTRACTION_ATTEMPT_COMMAND" status --state-dir /echo-clean/state ${limit[@]+"${limit[@]}"}
}

retry_extraction() {
  local admission='' lineage='' review_input='' expected_attempt='' expected_outcome=''
  local confirmed=false recover_pending=false container running
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --admission-sha256) [[ $# -ge 2 && -z "$admission" ]] || usage; admission="$2"; shift 2 ;;
      --review-lineage-id) [[ $# -ge 2 && -z "$lineage" ]] || usage; lineage="$2"; shift 2 ;;
      --review-input-sha256) [[ $# -ge 2 && -z "$review_input" ]] || usage; review_input="$2"; shift 2 ;;
      --expected-attempt) [[ $# -ge 2 && -z "$expected_attempt" ]] || usage; expected_attempt="$2"; shift 2 ;;
      --expected-outcome) [[ $# -ge 2 && -z "$expected_outcome" ]] || usage; expected_outcome="$2"; shift 2 ;;
      --confirm-new-model-call) [[ "$confirmed" == false ]] || usage; confirmed=true; shift ;;
      --recover-pending) [[ "$recover_pending" == false ]] || usage; recover_pending=true; shift ;;
      *) usage ;;
    esac
  done
  [[ "$admission" =~ ^sha256:[a-f0-9]{64}$ && "$lineage" =~ ^rli_[a-f0-9]{64}$ && \
     "$review_input" =~ ^sha256:[a-f0-9]{64}$ && "$expected_attempt" =~ ^[1-9][0-9]{0,9}$ && \
     "$expected_outcome" =~ ^(failed|succeeded|pending)$ && "$confirmed" == true ]] || usage
  (( expected_attempt <= 2147483647 )) || usage
  if [[ "$expected_outcome" == pending ]]; then
    [[ "$recover_pending" == true ]] || usage
  else
    [[ "$recover_pending" == false ]] || usage
  fi
  require_extraction_recovery_lane
  container="$(compose_clean ps -aq authority)" || fail 'could not inspect Authority before extraction recovery'
  if [[ -n "$container" ]]; then
    running="$(docker inspect --format '{{.State.Running}}' "$container")" || fail 'could not inspect Authority running state'
    [[ "$running" == true || "$running" == false ]] || fail 'Authority running state is unknown'
    if [[ "$running" == true ]]; then
      authority_uses_accepted_image && runtime_uses_accepted_runtime_profile || \
        fail 'running Authority differs from the accepted image or runtime profile'
    fi
  fi
  # A retry permission can supersede an interrupted provider call. Quiesce the
  # only worker before touching its durable ledger; never restart on refusal.
  compose_clean stop -t 30 authority || fail 'could not stop Authority before extraction retry; no retry was authorized'
  container="$(compose_clean ps -aq authority)" || fail 'could not verify Authority stopped; no retry was authorized'
  if [[ -n "$container" ]]; then
    [[ "$(docker inspect --format '{{.State.Running}}' "$container")" == false ]] || \
      fail 'Authority did not stop; no retry was authorized'
  fi
  set -- "$EXTRACTION_ATTEMPT_COMMAND" retry --state-dir /echo-clean/state \
    --admission-sha256 "$admission" --review-lineage-id "$lineage" --review-input-sha256 "$review_input" \
    --expected-attempt "$expected_attempt" --expected-outcome "$expected_outcome" --confirm-new-model-call
  if [[ "$recover_pending" == true ]]; then set -- "$@" --recover-pending; fi
  if ! compose_clean run --rm --no-deps --pull never --entrypoint node authority "$@"; then
    fail 'extraction retry was refused or unconfirmed; Authority remains stopped; inspect extraction-attempts before resuming'
  fi
  start_runtime || fail 'one extraction retry was authorized but Authority restart failed; inspect extraction-attempts and use resume, never repeat the grant'
  # The proxy shares Authority's network namespace; an Authority stop/start
  # leaves the existing proxy attached to the old namespace until restarted.
  compose_clean restart proxy || fail 'one extraction retry was authorized but proxy restart failed; recover the proxy, never repeat the grant'
}

require_running_accepted_runtime() {
  running_authority && healthy_authority && authority_uses_accepted_image && runtime_uses_accepted_runtime_profile || fail 'running Authority differs from its accepted image or runtime profile'
}

require_personal_claude_capability() {
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.echobrain.authority.config-capability.staging-claude-account-v1"}}' "$1" 2>/dev/null)" == true ]] || \
    fail 'the Authority image does not support the staging Claude account selection'
}

personal_claude_selection() {
  # Inspect metadata and the non-secret model selection only. Native Claude
  # alone reads or refreshes the sign-in files inside this fixed home.
  python3 - "$PRIVATE_DIR" "$RUNTIME_UID" "$RUNTIME_GID" <<'PY'
import json, os, pathlib, stat, sys
root, uid, gid = pathlib.Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
def directory(path):
    s = path.lstat()
    if not stat.S_ISDIR(s.st_mode) or (s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode)) != (uid, gid, 0o700):
        raise SystemExit('personal Claude directory is unsafe')
directory(root)
selection = root / 'personal-claude.json'
enabled = os.path.lexists(selection)
if enabled:
    s = selection.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != uid or s.st_gid != gid or stat.S_IMODE(s.st_mode) != 0o600 or not 0 < s.st_size <= 4096:
        raise SystemExit('personal Claude selection is unsafe')
    with selection.open() as stream: value = json.load(stream)
    if value != {'kind': 'echo-staging-claude-account-v1'}:
        raise SystemExit('personal Claude selection is invalid')
print('true' if enabled else 'false')
for path in (root / 'claude-account', root / 'claude-account/.claude'):
    if os.path.lexists(path): directory(path)
PY
}

resume_selected_claude_sign_in() {
  local status_json="$1" selected authority_id
  [[ "$(setup_value authority_url)" == https://authority-staging.echobrain.org ]] || fail 'Personal Claude is staging-only'
  python3 -c 'import json, sys
status = json.load(sys.stdin)
sys.exit(0 if status.get("source_admission_present") is True and status.get("llm_credential_valid") is False else 1)' <<<"$status_json" || \
    fail 'could not verify a failed Claude preflight after source admission'
  select_runtime_identity "$(setup_value runtime_user)"
  selected="$(personal_claude_selection)" || fail 'personal Claude profile preflight failed'
  [[ "$selected" == true ]] || fail 'personal Claude selection changed during resume'
  require_personal_claude_capability "$(release_field authority-image)"
  authority_id="$(compose_clean ps -q authority)" || fail 'could not inspect the accepted Authority before Claude sign-in'
  if [[ -z "$authority_id" ]]; then start_runtime; fi
  require_running_accepted_runtime
  printf '%s\n' 'HOST ACTION: Run sudo ./onboard-clean-v1.sh personal-claude status. If signed out, run sudo ./onboard-clean-v1.sh personal-claude login and check status again. Once signed in, rerun sudo ./onboard-clean-v1.sh resume.'
  print_status "$status_json"
}

personal_claude() {
  local action="${1:-}" selected image authority_id home native_home
  [[ $# -eq 1 ]] || usage
  case "$action" in
    login|enable|status|disable) ;;
    *) usage ;;
  esac
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  [[ -f "$SETUP_FILE" && ! -L "$SETUP_FILE" && -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || fail 'run prepare first'
  [[ "$(setup_value authority_url)" == https://authority-staging.echobrain.org ]] || fail 'Personal Claude is staging-only'
  if staged_candidate_present; then
    runtime_profile_matches_candidate_tuple || fail 'staged candidate runtime profile or environment is missing, noncanonical, or drifted'
    require_candidate_image_present
    running_authority || fail 'staged candidate is not running'
    require_running_candidate_runtime
  else
    require_prepared
    require_image_present
    require_running_accepted_runtime
  fi
  authority_id="$(compose_clean ps -q authority)"
  image="$(docker inspect --format '{{.Image}}' "$authority_id")"
  require_personal_claude_capability "$image"
  select_runtime_identity "$(setup_value runtime_user)"
  selected="$(personal_claude_selection)" || fail 'personal Claude profile preflight failed'
  if [[ ( "$action" == enable && "$selected" == false ) || ( "$action" == disable && "$selected" == true ) ]]; then
    local admitted
    admitted="$(setup_status | python3 -c 'import json, sys; value = json.load(sys.stdin)["source_admission_present"]; assert isinstance(value, bool); print(str(value).lower())')" || \
      fail 'could not verify staging source admission before changing the model provider'
    [[ "$admitted" == false ]] || fail 'changing the staging model provider after source admission requires a fresh rehearsal'
  fi
  home="$PRIVATE_DIR/claude-account"
  native_home=/echo-clean/private/claude-account
  local -a native=(docker run --rm --pull never --log-driver none --read-only --cap-drop ALL --security-opt no-new-privileges
    --user "$RUNTIME_UID:$RUNTIME_GID" --tmpfs /tmp:rw,nosuid,nodev,mode=1777
    --mount "type=bind,src=$home,dst=$native_home" --workdir "$native_home"
    --env "HOME=$native_home" --env "XDG_CONFIG_HOME=$native_home/.config"
    --env "XDG_DATA_HOME=$native_home/.local/share" --env "XDG_STATE_HOME=$native_home/.local/state"
    --env DISABLE_AUTOUPDATER=1 --env CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1)
  if [[ "$action" == login ]]; then
    [[ -t 0 && -t 1 ]] || fail 'native Claude sign-in requires a human terminal'
    install -d -m 0700 "$home" "$home/.claude"
    own_for_runtime "$home"
    own_for_runtime "$home/.claude"
    # No ECHO state, service secrets, parent environment, or cloud log driver.
    # Anthropic's unmodified binary owns the prompt, browser flow and storage.
    "${native[@]}" -it --entrypoint /usr/local/bin/echo-claude-native "$image" auth login --claudeai || fail 'native Claude sign-in did not complete'
    printf 'personal_claude_login_complete=true\n'
    return
  fi
  if [[ "$action" != disable ]]; then
    local signed_in=false
    if [[ -d "$home/.claude" ]] && "${native[@]}" --entrypoint node "$image" --input-type=module -e '
      import { claudeAccountEnvironmentV1 } from "/app/providers/openrouter/dist/claude-research/account-profile.js";
      try { await claudeAccountEnvironmentV1({ home_directory: "/echo-clean/private/claude-account", executable_path: "/usr/local/bin/echo-claude-native" }, AbortSignal.timeout(20_000)); }
      catch { process.exitCode = 1; }
    ' >/dev/null 2>&1; then signed_in=true; fi
    if [[ "$action" == status ]]; then
      printf 'personal_claude_enabled=%s\npersonal_claude_signed_in=%s\npersonal_claude_model=claude-sonnet-5-5\n' "$selected" "$signed_in"
      return
    fi
    [[ "$signed_in" == true ]] || fail 'native Claude subscription sign-in is unavailable; run personal-claude login first'
  fi
  # Routing is selected at process startup. Stop the old provider before making
  # the new selection durable; a failed write must leave Authority stopped.
  compose_clean stop -t 30 authority || fail 'personal Claude selection unchanged; Authority stop is unconfirmed'
  python3 - "$PRIVATE_DIR" "$RUNTIME_UID" "$RUNTIME_GID" "$action" <<'PY'
import json, os, pathlib, sys, tempfile
directory, uid, gid, action = sys.argv[1:]
target = pathlib.Path(directory) / 'personal-claude.json'
if action == 'disable':
    target.unlink(missing_ok=True)
else:
    fd, temporary = tempfile.mkstemp(prefix='.personal-claude-', dir=directory)
    try:
        with os.fdopen(fd, 'w') as stream:
            os.fchmod(stream.fileno(), 0o600)
            if os.getuid() == 0: os.fchown(stream.fileno(), int(uid), int(gid))
            json.dump({'kind': 'echo-staging-claude-account-v1'}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)
parent = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
try: os.fsync(parent)
finally: os.close(parent)
PY
  start_runtime || fail 'personal Claude selection saved; Authority restart failed'
  compose_clean restart proxy || fail 'personal Claude selection saved; proxy restart failed'
  printf 'personal_claude_enabled=%s\n' "$([[ "$action" == enable ]] && printf true || printf false)"
}

langsmith_tracing() {
  local project='' region='' hours='' workspace='' disable=false until_disabled=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --project) [[ $# -ge 2 && -z "$project" ]] || usage; project="$2"; shift 2 ;;
      --region) [[ $# -ge 2 && -z "$region" ]] || usage; region="$2"; shift 2 ;;
      --hours) [[ $# -ge 2 && -z "$hours" && "$2" =~ ^([1-9]|1[0-9]|2[0-4])$ ]] || usage; hours="$2"; shift 2 ;;
      --until-disabled) [[ "$until_disabled" == false ]] || usage; until_disabled=true; shift ;;
      --workspace-id) [[ $# -ge 2 && -z "$workspace" ]] || usage; workspace="$2"; shift 2 ;;
      --disable) [[ "$disable" == false ]] || usage; disable=true; shift ;;
      *) usage ;;
    esac
  done
  if [[ "$disable" == true ]]; then
    [[ -z "$project$region$hours$workspace" && "$until_disabled" == false ]] || usage
  else
    [[ "$project" =~ ^[A-Za-z0-9][A-Za-z0-9._\ -]{0,99}$ && "$region" =~ ^(us|eu|apac|aws-us)$ ]] || usage
    if [[ "$until_disabled" == true ]]; then
      [[ -z "$hours" ]] || usage
    else
      [[ "$hours" =~ ^([1-9]|1[0-9]|2[0-4])$ ]] || usage
    fi
    [[ -z "$workspace" || "$workspace" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]] || usage
  fi
  acquire_operation_lock
  trap 'release_operation_lock' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  require_host_prerequisites
  [[ -f "$SETUP_FILE" && ! -L "$SETUP_FILE" && -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || fail 'run prepare first'
  [[ "$(setup_value authority_url)" == https://authority-staging.echobrain.org ]] || fail 'LangSmith tracing is staging-only'
  if staged_candidate_present; then
    runtime_profile_matches_candidate_tuple || fail 'staged candidate runtime profile or environment is missing, noncanonical, or drifted'
    require_candidate_image_present
    running_authority || fail 'staged candidate is not running'
    require_running_candidate_runtime
  else
    require_prepared
    require_image_present
    running_authority && healthy_authority && authority_uses_accepted_image && runtime_uses_accepted_runtime_profile || fail 'running Authority differs from its accepted image or runtime profile'
  fi
  if [[ "$until_disabled" == true ]]; then
    local authority_id running_image accepted_image image
    authority_id="$(compose_clean ps -q authority)"
    running_image="$(docker inspect --format '{{.Image}}' "$authority_id")"
    accepted_image="$(release_field authority-image)"
    # The selection survives rollback. Both the active image and the accepted
    # rollback image must be able to read it before asking for a key or writing.
    for image in "$running_image" "$accepted_image"; do
      [[ "$(docker image inspect --format '{{index .Config.Labels "org.echobrain.authority.config-capability.langsmith-persistent-v1"}}' "$image" 2>/dev/null)" == true ]] || \
        fail 'persistent LangSmith tracing requires compatible running and accepted images; use --hours until the supporting candidate is promoted'
    done
  fi
  select_runtime_identity "$(setup_value runtime_user)"
  require_safe_directory_target "$PRIVATE_DIR" 'private directory'
  # The key stays in a hidden terminal prompt and a runtime-owned private file.
  # No secret in shell variables, argv, environment, output, or release artifacts.
  python3 - "$PRIVATE_DIR" "$RUNTIME_UID" "$RUNTIME_GID" "$disable" "$project" "$region" "$hours" "$workspace" "$until_disabled" <<'PY'
import datetime, getpass, json, os, re, stat, sys, tempfile, warnings
directory, uid, gid, disable, project, region, hours, workspace, until_disabled = sys.argv[1:]
target = os.path.join(directory, 'langsmith-tracing.json')
if os.path.lexists(target):
    state = os.lstat(target)
    if not stat.S_ISREG(state.st_mode) or stat.S_ISLNK(state.st_mode):
        raise SystemExit('LangSmith configuration destination is unsafe')
if disable == 'true':
    if os.path.exists(target): os.unlink(target)
else:
    warnings.simplefilter('error', getpass.GetPassWarning)
    try:
        key = getpass.getpass('Paste the LangSmith API key (input hidden): ')
    except (getpass.GetPassWarning, EOFError, KeyboardInterrupt):
        raise SystemExit('LangSmith key entry requires a private terminal')
    if re.fullmatch(r'[\x21-\x7e]{16,2048}', key) is None:
        raise SystemExit('LangSmith API key format is invalid')
    expires = None if until_disabled == 'true' else (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=int(hours))).isoformat()
    value = dict(project=project, region=region, api_key=key, expires_at=expires)
    if workspace: value['workspace_id'] = workspace
    fd, temporary = tempfile.mkstemp(prefix='.langsmith-', dir=directory)
    try:
        with os.fdopen(fd, 'w') as output:
            os.fchmod(output.fileno(), 0o600)
            if os.getuid() == 0: os.fchown(output.fileno(), int(uid), int(gid))
            json.dump(value, output)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, target)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)
PY
  compose_clean stop -t 30 authority || fail 'tracing selection saved; Authority stop is unconfirmed'
  start_runtime || fail 'tracing selection saved; Authority restart failed'
  compose_clean restart proxy || fail 'tracing selection saved; proxy restart failed'
  printf 'langsmith_tracing_configured=%s\n' "$([[ "$disable" == true ]] && printf false || printf true)"
}

case "${1:-}" in
  doctor) shift; doctor "$@" ;;
  prepare) shift; prepare "$@" ;;
  stage-rehearsal-inputs) shift; stage_rehearsal_inputs "$@" ;;
  prepare-rehearsal) shift; prepare_rehearsal "$@" ;;
  activate-provider-credentials) shift; activate_provider_credentials "$@" ;;
  replace-rehearsal) shift; replace_rehearsal "$@" ;;
  resume) shift; resume "$@" ;;
  continue-staged-initial-onboarding) [[ $# -eq 1 ]] || usage; continue_staged_initial_onboarding ;;
  status) [[ $# -eq 1 ]] || usage; status ;;
  extraction-attempts) shift; extraction_attempts "$@" ;;
  retry-extraction) shift; retry_extraction "$@" ;;
  langsmith-tracing) shift; langsmith_tracing "$@" ;;
  personal-claude) shift; personal_claude "$@" ;;
  *) usage ;;
esac
