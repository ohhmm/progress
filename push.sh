#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if (( $# > 0 )); then
   echo "Arguments were provided:"
   printf '  %s\n' "$@"
   PARAMS=("HEAD:$1" "${@:2}")
elif BRANCH=$(git -C "$SCRIPT_DIR" symbolic-ref --quiet HEAD) &&
     git -C "$SCRIPT_DIR" rev-parse --verify --quiet HEAD >/dev/null
then
   if ! DEFAULT_BRANCH=$(git -C "$SCRIPT_DIR" symbolic-ref --quiet refs/remotes/origin/HEAD); then
      git -C "$SCRIPT_DIR" remote set-head origin --auto || exit 1
      DEFAULT_BRANCH=$(git -C "$SCRIPT_DIR" symbolic-ref refs/remotes/origin/HEAD) || exit 1
   fi
   if [[ "$BRANCH" == "refs/heads/${DEFAULT_BRANCH#refs/remotes/origin/}" ]]; then
      echo "Check out a feature branch, or pass a destination branch explicitly." >&2
      exit 1
   fi
   PARAMS=("$BRANCH:$BRANCH")
   if [[ "$(git -C "$SCRIPT_DIR" for-each-ref --format='%(upstream)' "$BRANCH")" != "refs/remotes/origin/${BRANCH#refs/heads/}" ]]; then
      PARAMS=(--set-upstream "${PARAMS[@]}")
   fi
else
   echo "Check out an existing branch, or pass a destination branch explicitly." >&2
   exit 1
fi

exec git -C "$SCRIPT_DIR" push origin --force-with-lease "${PARAMS[@]}"