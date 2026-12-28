#!/bin/sh
# Removes the NOTREcode approved-command helper from this machine.
#
#   sudo /usr/local/libexec/notrecode-approved-command-remove
#
# It stops and disables both units, then removes the unit files, the files the helper and installer created in
# /etc/notrecode-approved-command, the socket, the helper, its public codes and the installed removal program. It works after a
# half-finished install too, and says so when there is nothing left to remove. When systemd does not stop or disable
# the units, it removes nothing and exits non-zero. Other files in the folder are kept, and links are removed as links,
# never followed. It touches no other file: no sudo, no PAM, no password, no group.
set -eu
umask 022

LIBEXEC=/usr/local/libexec
HELPER=/usr/local/libexec/notrecode-approved-command
REMOVE=/usr/local/libexec/notrecode-approved-command-remove
ROOT=/etc/notrecode-approved-command
PUBLIC=/usr/local/libexec/notrecode-approved-command.public
PUBLIC_NEW=/usr/local/libexec/notrecode-approved-command.public.new
SOCKET=/run/notrecode-approved-command.sock
UNIT=/etc/systemd/system/notrecode-approved-command.service
SOCKET_UNIT=/etc/systemd/system/notrecode-approved-command.socket

die() {
    printf 'remove.sh: %s\n' "$1" >&2
    exit 1
}

[ "$(id -u)" -eq 0 ] || die 'run it as root: sudo /usr/local/libexec/notrecode-approved-command-remove'

found=0
for target in "$ROOT" "$HELPER" "$REMOVE" "$UNIT" "$SOCKET_UNIT" "$SOCKET" "$PUBLIC" "$PUBLIC_NEW"; do
    if [ -e "$target" ] || [ -L "$target" ]; then found=1; fi
done

created_libexec=0
if [ -d "$ROOT" ] && [ ! -L "$ROOT" ] && [ -f "$ROOT/libexec-created" ]; then
    created_libexec=1
fi

if [ -d /run/systemd/system ]; then
    systemctl disable --now notrecode-approved-command.socket >/dev/null 2>&1 || true
    systemctl stop notrecode-approved-command.service >/dev/null 2>&1 || true
    systemctl disable notrecode-approved-command.service >/dev/null 2>&1 || true
    stop_failed=0
    case "$(systemctl is-active notrecode-approved-command.socket 2>/dev/null || true)" in
    inactive | failed | unknown) ;;
    *)
        printf 'remove.sh: the socket unit notrecode-approved-command.socket is still active; look at it with: systemctl status notrecode-approved-command.socket\n' >&2
        stop_failed=1
        ;;
    esac
    case "$(systemctl is-active notrecode-approved-command.service 2>/dev/null || true)" in
    inactive | failed | unknown) ;;
    *)
        printf 'remove.sh: the service unit notrecode-approved-command.service is still active; look at it with: systemctl status notrecode-approved-command.service\n' >&2
        stop_failed=1
        ;;
    esac
    case "$(systemctl is-enabled notrecode-approved-command.socket 2>/dev/null || true)" in
    enabled | enabled-runtime)
        printf 'remove.sh: the socket unit notrecode-approved-command.socket is still enabled; look at it with: systemctl status notrecode-approved-command.socket\n' >&2
        stop_failed=1
        ;;
    esac
    if [ "$stop_failed" -ne 0 ]; then
        printf 'remove.sh: nothing was removed; fix what failed above, then run this again\n' >&2
        exit 1
    fi
fi

rm -f -- "$PUBLIC" "$PUBLIC_NEW" "$UNIT" "$SOCKET_UNIT" "$SOCKET" "$HELPER"

root_kept=0
if [ -L "$ROOT" ]; then
    rm -f -- "$ROOT"
elif [ -d "$ROOT" ]; then
    for name in config.json approver.pub helper.key libexec-created; do
        path=$ROOT/$name
        if [ -L "$path" ] || [ -f "$path" ]; then
            rm -f -- "$path"
        fi
    done
    if ! rmdir -- "$ROOT" 2>/dev/null; then
        if [ -d "$ROOT" ]; then
            leftovers=$(ls -A -- "$ROOT" 2>/dev/null | tr '\n' ' ')
            printf 'kept folder %s: it still holds files the helper and installer did not create (%s)\n' "$ROOT" "$leftovers"
            root_kept=1
        fi
    fi
elif [ -e "$ROOT" ]; then
    rm -f -- "$ROOT"
fi

rm -f -- "$REMOVE"

if [ "$created_libexec" -eq 1 ]; then
    rmdir -- "$LIBEXEC" 2>/dev/null || true
fi

if [ -d /run/systemd/system ]; then
    systemctl daemon-reload >/dev/null 2>&1 || true
fi

if [ "$found" -eq 0 ]; then
    printf 'nothing to remove: this machine has no approved-command helper\n'
elif [ "$root_kept" -eq 1 ]; then
    printf 'removed the approved-command helper, its two units and the installed removal program; kept the folder named above\n'
else
    printf 'removed the approved-command helper, its two units, its folder and the installed removal program\n'
fi
