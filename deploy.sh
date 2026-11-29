#!/bin/sh
set -eu

# Release and deploy the latest origin/main using the repository's blue-green
# Ansible update playbook. A clean temporary checkout keeps the caller's branch
# and working tree untouched.

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "$#" -ne 2 ] || [ "$1" != "--files-from" ] || [ -z "$2" ]; then
    printf 'Usage: %s --files-from AZURE_CONTAINER\n' "$0" >&2
    exit 1
fi
CONTAINER=$2
# Azure container names are lowercase DNS names, 3–63 characters long.
if [ "${#CONTAINER}" -lt 3 ] || [ "${#CONTAINER}" -gt 63 ] \
    || ! printf '%s\n' "$CONTAINER" | grep -Eq '^[a-z0-9]+(-[a-z0-9]+)*$'; then
    printf 'Invalid Azure container name: %s\n' "$CONTAINER" >&2
    exit 1
fi

for command in git python3 ansible-galaxy ansible-playbook docker az; do
    if ! command -v "$command" >/dev/null 2>&1; then
        printf 'Required command not found: %s\n' "$command" >&2
        exit 1
    fi
done

umask 077
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/katavti-deploy.XXXXXX")
trap 'rm -rf "$WORK_DIR"' 0
trap 'exit 1' HUP INT TERM

# Resolve a container name to exactly one storage account in the active subscription.
# Use management-plane discovery so access to unrelated blob data is not needed.
az storage account list --query '[].id' -o tsv --only-show-errors > "$WORK_DIR/accounts"
ACCOUNT=
while IFS= read -r account; do
    [ -n "$account" ] || continue
    matches=$(az storage container-rm list --storage-account "$account" \
        --query "[?name=='$CONTAINER'].name" -o tsv --only-show-errors)
    if [ -n "$matches" ]; then
        if [ -n "$ACCOUNT" ]; then
            printf 'Container %s exists in multiple storage accounts in the active subscription.\n' "$CONTAINER" >&2
            exit 1
        fi
        ACCOUNT=$account
    fi
done < "$WORK_DIR/accounts"
if [ -z "$ACCOUNT" ]; then
    printf 'Container %s not found in the active Azure subscription.\n' "$CONTAINER" >&2
    exit 1
fi
ACCOUNT_NAME=${ACCOUNT##*/}
INVENTORY="$WORK_DIR/files/hosts.yml"
VARS_FILE="$WORK_DIR/files/group_vars/all.yml"
mkdir -p "$WORK_DIR/files/group_vars"
az storage blob download --account-name "$ACCOUNT_NAME" --container-name "$CONTAINER" \
    --name hosts.yml --file "$INVENTORY" --auth-mode login --only-show-errors -o none
az storage blob download --account-name "$ACCOUNT_NAME" --container-name "$CONTAINER" \
    --name group_vars/all.yml --file "$VARS_FILE" --auth-mode login --only-show-errors -o none

# The private work directory and downloaded files retain their restrictive modes.
# Release checkouts and image builds need readable files for non-root containers.
umask 022

REMOTE=$(git -C "$ROOT" remote get-url origin)
CHECKOUT="$WORK_DIR/katavti"

git clone --branch main --single-branch "$REMOTE" "$CHECKOUT"
git -C "$CHECKOUT" fetch origin --tags
git -C "$CHECKOUT" checkout --detach origin/main

MAIN_COMMIT=$(git -C "$CHECKOUT" rev-parse HEAD)
LATEST_TAG=
for candidate in $(git -C "$CHECKOUT" tag --list 'v*' --sort=-version:refname); do
    if printf '%s\n' "$candidate" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' \
        && git -C "$CHECKOUT" merge-base --is-ancestor "$candidate" HEAD; then
        LATEST_TAG=$candidate
        break
    fi
done

if [ -z "$LATEST_TAG" ]; then
    printf 'No reachable semantic-version release tag found; refusing to deploy.\n' >&2
    exit 1
fi

if [ "$(git -C "$CHECKOUT" rev-parse "$LATEST_TAG^{commit}")" = "$MAIN_COMMIT" ]; then
    RELEASE_TAG=$LATEST_TAG
else
    VERSION=${LATEST_TAG#v}
    MAJOR=${VERSION%%.*}
    REST=${VERSION#*.}
    MINOR=${REST%%.*}
    PATCH=${REST#*.}
    RELEASE_TAG="v${MAJOR}.${MINOR}.$((PATCH + 1))"

    if git -C "$CHECKOUT" rev-parse -q --verify "refs/tags/$RELEASE_TAG" >/dev/null; then
        printf 'Release tag already exists but does not point at origin/main: %s\n' "$RELEASE_TAG" >&2
        exit 1
    fi

    git -C "$CHECKOUT" tag "$RELEASE_TAG" "$MAIN_COMMIT"
    git -C "$CHECKOUT" push origin "$RELEASE_TAG"
fi

git -C "$CHECKOUT" checkout --detach "$RELEASE_TAG"
if [ -n "$(git -C "$CHECKOUT" status --porcelain)" ]; then
    printf 'Release checkout is not clean; refusing to build images.\n' >&2
    exit 1
fi

printf '\nDeploying %s (%s)\n\n' "$RELEASE_TAG" "$MAIN_COMMIT"
cd "$CHECKOUT"

ANSIBLE_CONFIG=ansible/ansible.cfg ansible-galaxy collection install \
    -r ansible/requirements.yml
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s ansible/tests -v
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook \
    --syntax-check ansible/playbooks/update.yml
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook \
    ansible/playbooks/test-local.yml

ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook \
    -i "$INVENTORY" \
    -e "@$VARS_FILE" \
    ansible/playbooks/update.yml
