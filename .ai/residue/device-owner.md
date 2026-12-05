# Device-owner chunk: residue (BUILD 5.4.1 legal moves)

Each open item fails safe (no second emulator, no unlocked run, no loss of `trip-main`'s state). Each
one has a detection story and a candidate next step. Found and recorded by the chunk's L1,
2026-11-30, after the chunk's two review fix rounds.

## R1. (Resolved) `avd-throwaway` couldn't save its `clean` snapshot once Chrome rendered with Vulkan

- **What it was:** after the first run cleared Chrome 145's screens, `adb emu avd snapshot save
clean` answered `KO: Snapshot save is skipped. Reason: UNSUPPORTED_VK_APP`. It failed safe: exit
  1, AVD deleted, `trip-main` untouched.
- **Fix:** `avd-run --gpu <mode>` and `--feature <[-]Name>` (validated single words, refused for
  `trip-main`), and `avd-throwaway` boots both of its boots with `--feature -Vulkan` by default
  (`AVD_THROWAWAY_GRAPHICS`: `no-vulkan`, `swiftshader` or `host`). With Vulkan off, Chrome draws
  more slowly, so the first run's settle between rounds went from 1 s to 5 s.
- **Live evidence (2026-11-30):** at a 1 s settle, `no-vulkan` found Chrome but dumps with no texts
  until its misses ran out, and `swiftshader` never got Chrome to the foreground in 120 s. At a 5 s
  settle, `no-vulkan` ran the whole cycle twice, the second time with every default: create, two
  first-run taps, `snapshot clean saved`, boot from `clean` (Chrome's omnibox on about:blank),
  delete, exit 0. `trip-main`'s disk images and boot record were unchanged.
- **If it comes back:** `avd-throwaway` exits 1 with the `KO` message (Vulkan again) or 3 (first run
  not cleared), and deletes the AVD. Try `AVD_THROWAWAY_GRAPHICS=swiftshader` with a longer
  `AVD_THROWAWAY_CHROME_WAIT`, or a longer `AVD_THROWAWAY_ROUND`.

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
- **Update (2026-12-05, `chunk/s1-avd-gpu`):** refuted for `trip-main` as it now boots (`-gpu host
-feature -Vulkan`, from its `.ai/avd.json` record). In the live D6 run the saved-mode hold
  cold-booted (the last boot was cold), its SIGTERM stop saved Quick Boot state (about 5 s), and
  the read-back boot loaded that snapshot (no `-no-snapshot-load`) and kept the marker. With
  Vulkan off, nothing in the guest blocks the save. `.ai/avd.json` still records **cold**: it
  never loads a snapshot, so one saved under another graphics mode can't be loaded either.

## R4. `trip-main` renders on the host GPU; the emulator still logs that it can't

- **What:** `trip-main` boots with `-gpu host -feature -Vulkan` from its `.ai/avd.json` record
  (`gpu`, `features`; `avd-run` reads them from the main checkout's record, or from the file
  `--record` names for one announced run, as the live D6 test does from a chunk worktree, and
  still refuses `--gpu` and `--feature` for `trip-main`). The emulator's default (`auto`) stayed on SwiftShader here. Every
  host-mode boot still logs "Your GPU cannot be used for hardware rendering", while SurfaceFlinger
  reports the host's Mesa Intel driver as the GLES renderer. Measured on `trip-main` (2026-12-05,
  no viewer): qemu idle 406-525% in software against 72-98% on the host GPU, and 241-483% against
  244-312% while Chrome scrolls. The software numbers are low only because Chrome and the system
  stopped responding (two ANRs, Chrome showed "Application Not Responding"). On the host GPU there
  were no ANRs.
- **Why it's safe:** a missing or invalid graphics record drops the whole graphics record with an
  "ignoring the graphics record" warning, and `trip-main` boots in software, as before. D6 held
  in both modes in host mode, and the Google account and Calendar were still there after the runs.
- **Detection:** the live D6 test fails if the renderer during each hold is SwiftShader while the
  record says `gpu host` (each read-back boot is checked by its flags only). A host driver update
  that breaks host rendering shows as boot failures, ANRs or a
  black screen in device runs.
- **Fallback:** delete `gpu` and `features` from `trip-main`'s record (software rendering, slow but
  proven), and rerun the live D6 test.
