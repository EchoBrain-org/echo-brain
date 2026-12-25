// Every value arrives as an argument and is checked again here: nothing is written into the script text.

const OUTCOME = `
[[ $release =~ ^clean-v1-[a-z0-9][a-z0-9-]{2,63}$ ]] || exit 2
[[ $attempt =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || exit 2
finish() {
  printf '{"schema_version":1,"release":"%s","attempt":"%s","status":"%s"}' "$release" "$attempt" "$1" > "$outcome.$$" && mv -f "$outcome.$$" "$outcome"
}`;

export const SWAP_HELPER = `#!/bin/bash
set -u
umask 077
[ "$#" -ge 8 ] || exit 2
pid=$1 bundle=$2 staged=$3 previous=$4 outcome=$5 release=$6 attempt=$7 open=$8 limit=120
if [ "$#" -ge 9 ]; then limit=$9; fi
${OUTCOME}
for ((tick = 0; tick < limit * 4; tick++)); do
  kill -0 "$pid" 2> /dev/null || break
  sleep 0.25
done
if kill -0 "$pid" 2> /dev/null; then
  finish failed
  exit 1
fi
status=failed
rm -rf "$previous"
if mkdir -p "$(dirname "$previous")" && mv "$bundle" "$previous"; then
  if mv "$staged" "$bundle"; then status=installed; else mv "$previous" "$bundle"; fi
fi
finish "$status"
"$open" "$bundle"
`;

// pkexec exits 126 when its prompt is cancelled. The root helper's "verified" line in the progress file tells the app to quit.
export const RELAUNCHER = `#!/bin/bash
set -u
umask 077
[ "$#" -eq 10 ] || exit 2
pid=$1 feed=$2 deb=$3 progress=$4 outcome=$5 release=$6 attempt=$7 pkexec=$8 helper=$9 launcher=\${10}
${OUTCOME}
{
  printf 'attempt %s\\n' "$attempt"
  "$pkexec" "$helper" install --feed "$feed" --deb "$deb" --wait-pid "$pid" < /dev/null 2> /dev/null
} > "$progress"
case $? in
  0) finish installed ;;
  126) finish cancelled ;;
  *) finish failed ;;
esac
if ! kill -0 "$pid" 2> /dev/null; then
  setsid "$launcher" < /dev/null > /dev/null 2>&1 &
fi
`;
