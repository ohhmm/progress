#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: %s [staging|production] [--dry-run]\n' "$0"
}

main() {
    local target=staging
    local dry_run=false
    if [[ ${1:-} == staging || ${1:-} == production ]]; then
        target=$1
        shift
    fi
    case ${1:-} in
        --dry-run) dry_run=true; shift ;;
        --help|-h) usage; return 0 ;;
    esac
    if (( $# )); then
        usage >&2
        return 2
    fi

    cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
    if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
        local nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
        if [[ -s $nvm_script ]]; then
            source "$nvm_script" --no-use
            nvm use --silent default
        fi
    fi
    if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
        printf 'Install Node.js 22 or newer and npm before deploying.\n' >&2
        return 1
    fi
    if [[ ! -x node_modules/.bin/wrangler ]]; then
        npm ci
    fi

    local worker=taskflow-staging
    if [[ $target == production ]]; then
        worker=taskflow
    fi
    printf 'Deployment target: %s\n' "$worker"
    npm run test:status
    set -- --name "$worker"
    if [[ $dry_run == true ]]; then
        set -- "$@" --dry-run
    fi
    exec npm run deploy -- "$@"
}

main "$@"
