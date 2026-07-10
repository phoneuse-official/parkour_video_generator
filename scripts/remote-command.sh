#!/usr/bin/env bash

# Build one Bash command string that preserves the exact argv boundary across
# OpenSSH's remote-shell hop. In particular, an empty middle argument must stay
# present instead of shifting every argument that follows it.
parkourforge_quote_remote_command() {
  [ "$#" -gt 0 ] || return 2
  local argument quoted command=""
  for argument in "$@"; do
    printf -v quoted '%q' "$argument"
    if [ -n "$command" ]; then
      command+=" "
    fi
    command+="$quoted"
  done
  printf '%s\n' "$command"
}
