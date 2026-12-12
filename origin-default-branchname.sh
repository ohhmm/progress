#!/bin/bash
SCRIPT_DIR=`dirname "$0"`

git -C "$SCRIPT_DIR" symbolic-ref --quiet refs/remotes/origin/HEAD ||
   { git -C "$SCRIPT_DIR" remote set-head origin --auto >&2 &&
     git -C "$SCRIPT_DIR" symbolic-ref refs/remotes/origin/HEAD; }
