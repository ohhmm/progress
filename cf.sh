#!/bin/sh
set -eu

if command -v cf >/dev/null 2>&1; then
    exec cf "$@"
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    if [ -s "$nvm_script" ]; then
        . "$nvm_script" --no-use
        nvm use --silent default
    fi
fi

if command -v cf >/dev/null 2>&1; then
    exec cf "$@"
fi

if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    npm install --global cf >&2
    if ! command -v cf >/dev/null 2>&1; then
        prefix="$(npm prefix --global)"
        export PATH="$prefix/bin:$prefix:$PATH"
    fi
    exec cf "$@"
else
    echo 'Install Node.js and npm (or configure the default nvm runtime) before using cf.' >&2
    exit 1
fi
