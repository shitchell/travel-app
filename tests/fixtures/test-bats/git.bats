@test "git is a real binary, not a wrapper on PATH" {
    IN_FIXTURE=1 git --version
    [ ! -e "$FAKE_GIT_LOG" ]
}
