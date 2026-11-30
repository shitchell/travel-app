# A BASH_ENV file for the device-owner tests' fork-window cases (BUILD 5.4.1 D2): in
# scripts/avd-run only, when AVD_TEST_FORK_AT is a glob matching a command (e.g. `emu_pid=$!*`),
# a DEBUG trap sends SIGTERM to avd-run right before the first such command runs, so the signal
# lands between a background fork and the assignment of its pid, every time. Every other script
# ignores it.
if [[ ${0##*/} == avd-run && -n ${AVD_TEST_FORK_AT:-} ]]; then
    # shellcheck disable=SC2053 # the right side is a glob on purpose
    trap '[[ $BASH_COMMAND == $AVD_TEST_FORK_AT ]] && kill -TERM $$' DEBUG
fi
