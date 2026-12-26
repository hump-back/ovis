# How a workflow adds files to a release that is already published, without overwriting what another run or a person put
# there. A job that can write the release runs none of the repository's code (scripts/privileged-jobs-workflow.test.ts),
# so its step holds a copy of these functions; scripts/release-upload.test.ts keeps every copy the same as this file.
# GH_TOKEN and GH_REPO are set by the step.
# shellcheck shell=bash

# release_files <tag>: the release's files, one a line: name, asset id, size, SHA-256
release_files() {
  gh api "repos/$GH_REPO/releases/tags/$1" --jq '.assets[] | "\(.name) \(.id) \(.size) \(if .state == "uploaded" then .digest // "no-digest" else "unfinished" end)"'
}

# release_upload <tag> <seen> <file>... [-- <file>...] [<name>=[sha256:<hex>]...]: uploads the files, those after a -- once
# the ones before are up. It replaces only what <seen> (release_files, read by the check before) lists and is still exactly
# that. A file with these bytes already stays. A rerun also finishes an earlier attempt that stopped between taking a file
# down and putting its own up. A <name>= is not uploaded: the release must have it with that SHA-256, or not at all when none
# is given. Nothing is written unless every file passes.
release_upload() {
  local tag=$1 seen=$2 now file name was is id digest own changed="" todo=() add=()
  shift 2
  now=$(release_files "$tag") || { echo "::error::could not read $tag's files, so nothing was uploaded; run this again." >&2; exit 1; }
  for file in "$@"; do
    if [ "$file" = -- ]; then todo+=("" --); continue; fi
    name=${file##*/} name=${name%%=*}
    was=$(awk -v name="$name" '$1 == name' <<<"$seen")
    is=$(awk -v name="$name" '$1 == name' <<<"$now")
    read -r _ id _ digest <<<"$is"
    # GitHub names no digest for it: its bytes are read. Not every step that holds this sets pipefail
    if [ "$digest" = no-digest ]; then
      digest=sha256:$(set -o pipefail; gh api -H "Accept: application/octet-stream" "repos/$GH_REPO/releases/assets/$id" | sha256sum | cut -d ' ' -f 1) || { echo "::error::could not read $tag's $name, so nothing was uploaded; run this again." >&2; exit 1; }
    fi
    if [[ "$file" == *=* ]]; then
      [ "$digest" = "${file#*=}" ] || changed+=" [was: ${file/%=/=none}; is: ${is:-no $name}]"
      continue
    fi
    [ -f "$file" ] || { echo "::error::there is no $file to upload, so nothing was uploaded." >&2; exit 1; }
    own=sha256:$(sha256sum <"$file" | cut -d ' ' -f 1)
    if [ "$digest" = "$own" ]; then
      echo "$name is on $tag already."
    elif [ "$is" = "$was" ] || { [ "${GITHUB_RUN_ATTEMPT:-1}" -gt 1 ] && [[ "$digest" =~ ^(unfinished)?$ ]]; }; then
      todo+=("$id" "$file")
    else
      changed+=" [was: ${was:-no $name}; is: ${is:-no $name}]"
    fi
  done
  if [ -n "$changed" ]; then
    echo "::error::$tag changed after this run checked it, so nothing was uploaded:$changed. Find out what changed it before anything is uploaded again." >&2
    exit 1
  fi
  # never --clobber: gh would delete whatever has the name by then. The id is the file checked above, and GitHub refuses a taken name.
  # A file renamed since keeps its id and still goes: the bytes are those checked, and GitHub has no delete with a condition
  set -- "${todo[@]}" "" --
  while [ $# -gt 0 ]; do
    if [ -n "$1" ]; then
      gh api --method DELETE "repos/$GH_REPO/releases/assets/$1" && gh release upload "$tag" "$2" || { echo "::error::$tag's ${2##*/} was not replaced; rerun this job to finish." >&2; exit 1; }
    elif [ "$2" != -- ]; then
      add+=("$2")
    elif [ "${#add[@]}" -gt 0 ]; then
      gh release upload "$tag" "${add[@]}" || { echo "::error::not every file went up to $tag; rerun this job to finish." >&2; exit 1; }
      add=()
    fi
    shift 2
  done
}
