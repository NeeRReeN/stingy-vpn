#!/bin/sh

PAUSE_FILE=/var/db/stingy-vpn.paused

usage() {
  echo "Usage: $0 -u | -d [-s]" >&2
  exit 1
}

action=
sticky=
while getopts uds opt; do
  case "$opt" in
    u) [ -z "$action" ] || usage; action=up ;;
    d) [ -z "$action" ] || usage; action=down ;;
    s) sticky=1 ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
[ -n "$action" ] && [ $# -eq 0 ] || usage

if [ -n "$sticky" ]; then
  if [ "$action" = down ]; then
    sudo touch "$PAUSE_FILE" || exit 1
  else
    sudo rm -f "$PAUSE_FILE" || exit 1
  fi
elif [ "$action" = up ] && [ -e "$PAUSE_FILE" ]; then
  echo "Paused by -ds; run $0 -us to resume" >&2
  exit 0
fi

exec sudo /opt/homebrew/bin/bash /opt/homebrew/bin/wg-quick "$action" wg0
