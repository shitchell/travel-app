# Device-owner chunk: residue (BUILD 5.4.1 legal moves)

Each item fails safe (no second emulator, no unlocked run, no loss of `trip-main`'s state). Each
one has a detection story and a candidate next step. Found and recorded by the chunk's L1,
2026-11-30, after the chunk's two review fix rounds.

## R1. `avd-throwaway` can't save its `clean` snapshot once Chrome renders with Vulkan

- **What:** live, at the round-2 code, the first run cleared Chrome 145's screens: Chrome was
  detected, two taps, and the end state (omnibox, no first-run text) was verified. Then
  `adb emu avd snapshot save clean` answered
  `KO: Snapshot save is skipped. Reason: UNSUPPORTED_VK_APP`. The emulator refuses snapshots
  while a guest app uses Vulkan. The chunk's first implementation "saved" it only because it saved before Chrome had
  drawn its first-run screen.
- **Why it's safe:** `avd-throwaway` exits 1 ("snapshot save clean failed: ..."), runs no
  `<cmd>`, and deletes the AVD. `trip-main` isn't touched. Callers see a failed throwaway run,
  never a pass.
- **Detection:** that exit and message, at any throwaway run, including stage 0 step 5b's check
  ("a throwaway AVD is created, booted and deleted through the owner"). **So 5b's throwaway leg
  fails until this is fixed.**
- **Candidate fix (not proven live):** boot throwaway AVDs with Vulkan off for the guest
  (`-feature -Vulkan`), or with a software GPU (`-gpu swiftshader_indirect`), so Chrome uses GLES
  and the snapshot can be saved. That needs an `avd-run` option to pass the flag through (D1
  keeps every boot inside `avd-run`), a stub test, and one live throwaway run.

## R2. A hold started with a `<cmd>` can outlast the driver's wait floor

- **What:** the driver-unit wait floor is `AVD_RUN_IDLE + AVD_RUN_BOOT_TIMEOUT + cleanup bound +
60`. A hold's idle clock starts only after its optional `<cmd>`, which can run for up to
  `AVD_RUN_TIMEOUT`. So a hold that an earlier unit left while its `<cmd>` was still running can
  outlast the next unit's wait.
- **Why it's safe:** the waiter exits 75 (`device-busy`) and reports the device tier as skipped,
  never passed.
- **Detection:** the `device-busy` line names the holder with `mode hold, ready 0` (still in its
  cmd).

## R3. (Hypothesis) Saved mode on `trip-main` may never get a fresh Quick Boot snapshot once Chrome is open

- **What:** R1's Vulkan refusal probably also applies to the Quick Boot save that `emu kill`
  makes. If so, a saved-mode boot never sees a fresh snapshot after Chrome has drawn, and it
  cold-boots every time (`-no-snapshot-load`).
- **Why it's safe:** the boot record's freshness rule catches it. `clean=yes` needs the snapshot
  file to be newer than the boot, so the run records `clean=no` with a reason, and the next boot
  is cold. `.ai/avd.json` records **cold** anyway (no snapshot load, no snapshot save).
- **Detection:** `avd-run` says "saved state not known fresh (...)" on every saved boot.
