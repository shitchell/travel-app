@test "git runs as the PATH gives it, with GIT_PASSTHROUGH=true" {
    [ "${GIT_PASSTHROUGH:-}" = true ]
    IN_FIXTURE=1 git --version
}
