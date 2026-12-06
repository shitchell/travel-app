# Spike 3: installed PWA, on the emulator

Stage 2, spike 3 (BUILD-v49 §8, "Stage 2 · Spikes", item 3). It checks DESIGN-v21 §9 (bundled
standalone validators and their gates), §10 (the strict CSP, the interpreting validator), the
offline and outbox parts of the app shell (`persist()`, Background Sync) and §14.1's reminder
layers (periodic background sync, the content-free daily digest and the device-encrypted sealed
queue). Tier 3, throwaway scripts only. Nothing owner-specific came out of it (no account, host or
data named), so there is no private-repo evidence file.

**Every install, WebAPK, `persist()` and push result below comes from a `localhost` origin**
(`http://localhost:8080`, served from the host and reached through `adb reverse`), which Chrome
treats as a secure context. A deployed `https://` origin may behave differently; the phone check
(E3, E5) covers that.

## Summary

- **The strict CSP holds with bundled standalone Ajv**, on host Chromium 157 and on the
  emulator's Chrome 145: all four compiled validators and the interpreting validator ran with no
  violation, and plain `new Ajv().compile()` on the same page was blocked (`EvalError`), so the
  policy was really enforced.
- **All three bundle gates bite**, and the `Dynamic require of` grep is the only one that catches
  a `require(<expression>)`: esbuild builds it with no error or warning.
- **The interpreting validator (`@cfworker/json-schema` 4.1.8) ignores `$dynamicRef`** and
  unknown `x-*` keywords silently; its formats agreed with `ajv-formats` on every probe.
- **Chrome minted a real WebAPK** for the `localhost` origin (no plain shortcut).
- **`persist()` returns true in the installed PWA** and false in a plain tab of the same origin.
- **The installed PWA is visible to CDP**: its page and its service worker are both listed, and
  `Runtime.evaluate` works on each.
- **Airplane mode:** the installed PWA rendered from its service worker with the network off, the
  server stopped and Chrome force-stopped first.
- **Native `BarcodeDetector` works on the emulator** (13 formats, a served QR decoded).
- **Background Sync flushes the outbox about 2 to 3 seconds after connectivity returns**, also
  when Chrome's process had been killed (an Android job restarts it). **Under Doze it waits for a
  maintenance window**, and a forced job run doesn't override that.
- **Periodic background sync registers, but Chrome schedules its first run at least a day out**
  (asked for one hour); forcing Chrome's job didn't fire it. Natural firing: unknown.
- **Web push works on the emulator** through Play Services (an FCM endpoint); notifications need
  the WebAPK's Android permission, granted through the page's prompt.
- **A device-encrypted RFC 8291 push works**: a hand-written encryptor using only the
  subscription's keys, with a local VAPID key, got 201 from the push service; the service worker
  showed the decrypted text; the bytes sent hold no plaintext.
- **Content-free pushes work**: an empty push and a fixed-size padded one each woke the service
  worker, which showed the day's items from IndexedDB.
- **A push that shows nothing** is tolerated four times in the background; on the fifth Chrome
  posts its own "This site has been updated in the background." The subscription survived 11.
- **With the app closed** (Chrome's process killed) a push still shows within a second. **In forced
  Doze, even a high-urgency push showed only after Doze ended**, which bears on the sealed queue's
  "exact" timing.

## How it ran

- **Host:** node 22; `ajv` 8.20.0, `ajv-formats` 3.0.1, `esbuild` 0.28.2,
  `@cfworker/json-schema` 4.1.8, `puppeteer-core` 26 driving headless Chromium 157. Scratch only.
- **Device:** the persistent test AVD, booted headless through `scripts/avd-run` in held mode, one
  hold per leg; Chrome 145.0.7632.218. Every device command ran through `avd-run --exec`.
- **Page:** a small PWA ("S3 PWA": manifest, 192 and 512 icons, a cache-first service worker, the
  strict CSP `<meta>` below), served by a logging node server on the host at port 8080 and
  reached as `http://localhost:8080` through `adb reverse tcp:8080 tcp:8080`. The page and service
  worker were driven over CDP (`adb forward tcp:<port> localabstract:chrome_devtools_remote`).
- **CSP, everywhere:** `default-src 'self'; script-src 'self'; style-src 'self'; worker-src 'self'
blob:; img-src 'self' data: blob:; connect-src 'self'` (DESIGN §10's policy with no hosts).
- **Legs:** A (host: validators, gates, CSP), B (install, WebAPK, CDP, `persist()`,
  `BarcodeDetector`, airplane mode), C (CSP on the device, Background Sync and Doze, periodic
  sync), D (web push). The account and Calendar check passed before and after every device leg
  (one Google account, Calendar installed).

## 1. Standalone Ajv: the output and the three gates

**Question.** Does Ajv 8.20's "ESM" standalone output still need bundling, and do DESIGN §9's
gates (the esbuild build error, a metafile `external: true` import, a `Dynamic require of` stub)
each catch what they're for?

**Command.** `node compile.mjs` (four 2020-12 schemas: a task with a `date`, a trip with dates and
a `uri`, one with an `x-identity` keyword added by `ajv.addKeyword`, one using `$dynamicRef`;
`strict: true`, `code: {source: true, esm: true}`); then `esbuild app.mjs --bundle --format=esm
--metafile=meta.json`, and three broken variants.

**Evidence.**

```
$ grep -o 'require("[^"]*")' gen/validators.js | sort | uniq -c
      1 require("ajv/dist/runtime/ucs2length")
      2 require("ajv-formats/dist/formats")

clean:  site/bundle.js  77.0kb   exit=0
$ grep -c "Dynamic require of" site/bundle.js                                  -> 0
$ jq "[.inputs[].imports[]? | select(.external==true)] | length" meta.json      -> 0

a (runtime path renamed):
✘ [ERROR] Could not resolve "ajv/dist/runtime/ucs2length-MISSING"
exit=1
ls: cannot access 'gates/meta-a.json': No such file or directory

b (--external:ajv-formats):  exit=0
$ jq -c "[.outputs[].imports[]? | select(.external==true)]" gates/meta-b.json
[{"path":"ajv-formats/dist/formats","kind":"require-call","external":true},{...}]
$ grep -c "Dynamic require of" gates/b.js                                      -> 1

c (shim: const m = "ajv-formats/dist/formats"; export const f = require(m);):
exit=0 (no warning, build succeeds)
$ grep -n "Dynamic require of" gates/c.js
5:  throw Error('Dynamic require of "' + x + '" is not supported');
```

**Answer.** Yes: the standalone output still `require`s Ajv's runtime and `ajv-formats`, so it
must be bundled, and each gate fires on its case. An unresolved import fails the build and writes
no metafile (so the metafile gate can't be the unresolved-import gate, as DESIGN already says). An
`external` `require` in ESM output trips both the metafile gate and the `Dynamic require of` grep.
A `require(<expression>)` builds silently and **only the grep catches it**.

**For DESIGN-v21.** §9 holds as written. Chunk C1 keeps all three gates; the grep isn't redundant
with the other two.

## 2. The strict CSP, on the host and on the emulator

**Question.** Under the strict CSP, do the bundled validators all run, does the interpreting
validator run, and is the policy actually enforced?

**Command.** Leg A: `node run.mjs` (puppeteer-core, headless Chromium 157) loads `index.html`
(bundle of the four validators plus `@cfworker/json-schema`, each called with a valid and an
invalid object; a `securitypolicyviolation` listener) and `control.html` (`new
Ajv2020().compile()` on the same page). Leg C: the same two pages served to the emulator and read
over CDP from the installed PWA (`Page.navigate`, then the results element).

**Evidence.**

```
host (Chrome/157.0.8103.38):
{"ajv":{"ok":4,"fail":0},"cfworker":{"ok":3,"fail":1},"disagree":[{"k":"dyn","ajv":[true,false],"cf":[true,true]}],"violations":[]}
{"control":"BLOCKED: EvalError: Evaluating a string as JavaScript violates the following Content Security Policy directive because '...","violations":[{"dir":"script-src","blocked":"eval"}]}

emulator (Chrome 145, installed PWA):
{"ajv":{"ok":4,"fail":0},"cfworker":{"ok":3,"fail":1},"disagree":[{"k":"dyn",...}],"violations":[]}
BLOCKED: EvalError ... violations:[{"dir":"script-src","blocked":"eval"}]
```

`cfworker` "fail 1" is the `$dynamicRef` schema: it accepted the invalid object (section 3), not a
CSP failure.

**Answer.** Yes, on both browsers: no violation from either validator, and runtime compilation is
blocked, which shows the policy is live. A CSP sent as an HTTP header wasn't tested (the meta tag
only): unknown, though DESIGN §10 builds both from one allowlist.

**For DESIGN-v21.** §9 and §10 hold; "a CSP-strict headless-browser test calls every compiled
validator once" works with puppeteer-core and a system Chromium. Keep the `new Ajv().compile()`
control in that test, so it fails if the CSP ever stops being enforced.

## 3. The interpreting validator for data-declared schemas

**Question.** Does `@cfworker/json-schema` run under the CSP, and where does it disagree with Ajv?

**Command.** The same pages; format probes on both validators (dates `2026-02-30`, `2026-2-3`;
relative and space-containing URIs; `mailto:` and `urn:` URIs); a `$dynamicRef` schema whose
child misses a required `name`.

**Evidence.**

```
"disagree":[{"k":"dyn","ajv":[true,false],"cf":[true,true]}]
formats: both reject 2026-02-30 and 2026-2-3, relative and space-containing URIs; both accept mailto: and urn:
x-identity: cfworker ignores it, no error
```

**Answer.** It runs with no violation. Formats agreed on every probe. It **ignores `$dynamicRef`**
(it accepted the invalid child), and it ignores unknown keywords without complaint.

**For DESIGN-v21.** §10's restricted dialect is necessary, not optional: the interpreter won't
reject a `$dynamicRef` schema on its own, so the dialect check must reject `$dynamicRef` /
`$dynamicAnchor` (and any unknown keyword) before the interpreter sees the schema. CI's
both-validators run catches the disagreement shown here.

## 4. Install: WebAPK or shortcut

**Question.** From a `localhost` origin on the emulator, does Chrome install the PWA, and as a
WebAPK or a plain shortcut?

**Command.** `am start -a android.intent.action.VIEW -d http://localhost:8080/ com.android.chrome`;
the menu through `uiautomator dump` and `input tap`; `pm list packages | grep -i webapk` before and
after; `dumpsys package <webapk>`; `dumpsys shortcut`.

**Evidence.**

```
menu: 'Add to Home screen' (no 'Install app' item); dialog:
text="Install app"  text="S3 PWA"  text="http://localhost:8080"  text="Cancel"  text="Install"
$ pm list packages | grep -i webapk (before)       -> (exit 1)
$ pm list packages | grep -i webapk (after Install)
package:org.chromium.webapk.a9bed7ebbd3932162_v2
    versionCode=1 minSdk=24 targetSdk=33
    installerPackageName=com.android.chrome
org.chromium.webapk.a9bed7ebbd3932162_v2/org.chromium.webapk.shell_apk.h2o.H2OOpaqueMainActivity
$ dumpsys shortcut | grep -iE "webapk|S3 PWA|localhost"   -> (exit 1)
```

**Answer.** **A WebAPK**, minted for `http://localhost:8080`, launched as
`SameTaskWebApkActivity`, with no pinned shortcut. On this emulator, with Play Services and a
signed-in account, the WebAPK path works without a public origin.

**For DESIGN-v21.** Device journeys can run against a real installed WebAPK on the emulator; the
phone check only needs to confirm it on a deployed origin.

## 5. CDP sees the installed PWA

**Question.** Is the installed PWA visible to CDP?

**Command.** `adb forward tcp:<port> localabstract:chrome_devtools_remote`; `curl -s
localhost:<port>/json`; a small CDP client calling `Runtime.evaluate` on the page and the service
worker.

**Evidence.**

```
page 6 http://localhost:8080/ "S3 PWA"
service_worker 272FA5FBDFF896E5786C0451FFE1C389 http://localhost:8080/sw.js "Service Worker http://localhost:8080/sw.js"
{"result":{"type":"string","value":"S3 rendered 2026-12-06T00:12:49.670Z online=true standalone=true ..."}}
{"result":{"type":"string","value":"activated http://localhost:8080/"}}
```

**Answer.** Yes: the WebAPK's page (`display-mode: standalone` true) and its service worker are
CDP targets, and both evaluate. The service worker target also accepted
`ServiceWorker.dispatchSyncEvent` and `dispatchPeriodicSyncEvent` (sections 8 and 9).

**For DESIGN-v21.** The `trip-drive` bridge (C0, C12) can drive the installed PWA itself, not
just a tab, and can fire service-worker events directly for code-path tests.

## 6. `persist()`

**Question.** What does `navigator.storage.persist()` return on the emulator?

**Command.** In the page: `persisted()`, `persist()`, `persisted()`, `estimate()`; read over CDP,
in a plain tab and in the installed PWA.

**Evidence.**

```
plain tab:      {"before":false,"res":false,"after":false,"usage":0,"quota":10737418240}
installed PWA:  {"before":false,"res":true,"after":true,"usage":16890,"quota":10737435130}
```

**Answer.** **True once installed** (false in a plain tab of the same origin, before install).
From a `localhost` origin; the phone's result (E3) is still to come.

**For DESIGN-v21.** As DESIGN says, `persist()` can return false; the plain-tab result shows when.
Diagnostics' "storage persisted" flag is worth showing, and the app should call `persist()` again
after install (or on each start), since a first call from a tab gets false.

## 7. Airplane-mode render

**Question.** Does the installed PWA render with no network?

**Command.** `cmd connectivity airplane-mode enable`; stop the host server; `am force-stop
com.android.chrome`; launch the WebAPK; read the page over CDP and take a screenshot.

**Evidence.**

```
$ settings get global airplane_mode_on            -> 1
$ ping -c1 -W2 <public address> (device)                   -> connect: Network is unreachable
$ curl localhost:8080 (host)                      -> Failed to connect ... Could not connect to server
in page: fetch("/nonexistent-uncached")           -> fetch failed: TypeError: Failed to fetch
after force-stop and relaunch:
"S3 rendered 2026-12-06T00:13:21.698Z online=false standalone=true ..."
```

(`uiautomator dump` of that screen came back empty; the screenshot shows the airplane icon and the
marker.)

**Answer.** Yes: a cold start of the installed PWA, offline, rendered from the service worker's
cache.

**For DESIGN-v21.** §9's "nothing in the render path needs the network" is achievable as built;
C11's offline-render journey can run on the emulator. Use CDP or screenshots for assertions:
`uiautomator` can return an empty tree for a WebAPK's web content.

## 8. Background Sync outbox flush, and Doze

**Question.** Does a one-off Background Sync registration flush the outbox when connectivity
returns, with the app closed, and what does Doze do to it?

**Command.** A `sync` handler for tag `outbox` POSTs every IndexedDB outbox op as one request to
`/flush`. In airplane mode the installed PWA enqueues an op and calls
`registration.sync.register('outbox')`; HOME (and once also `am kill com.android.chrome`);
airplane mode off. For Doze: `dumpsys battery unplug`, `dumpsys deviceidle force-idle`, then
connectivity back; `cmd jobscheduler run -f com.android.chrome <job>`; `dumpsys deviceidle step`.
Also CDP `ServiceWorker.dispatchSyncEvent`.

**Evidence.**

```
getTags() -> ["outbox"], onLine:false;  Chrome job u0a168/102 (BackgroundTaskJobService), NET constraint
HOME, airplane off 00:19:59:
2026-12-06T00:20:01.030Z HIT POST /flush?tag=outbox&last=false&n=1 body=[{"label":"op-2a",...}]
HOME + am kill (chrome-not-running), airplane off 00:20:28:
  START: #u0a168/102 ... BackgroundTaskJobService
2026-12-06T00:20:31.242Z HIT POST /flush?tag=outbox&last=false&n=1 body=[{"label":"op-2b",...}]
forced Doze (deep IDLE), connectivity back, 90 s: no flush
  JobStatus{... #u0a168/102 ... NET PERSISTED WAIT:DEV_NOT_DOZING ...}
$ cmd jobscheduler run -f com.android.chrome 102   -> Running job [FORCED]   (no flush; still IDLE)
$ dumpsys deviceidle step                          -> Stepped to deep: IDLE_MAINTENANCE
2026-12-06T00:23:00.249Z HIT POST /flush?tag=outbox&last=false&n=1 body=[{"label":"op-3",...}]
CDP dispatchSyncEvent:
2026-12-06T00:23:22.188Z HIT POST /flush?tag=outbox&last=true&n=1 body=[{"label":"op-cdp",...}]
```

**Answer.** Yes. The flush comes 2 to 3 seconds after connectivity returns, with the app in the
background or Chrome's process killed (Chrome's persisted Android job restarts it). In Doze the
job waits (`WAIT:DEV_NOT_DOZING`) until a maintenance window, then flushes; a forced job run
doesn't override Doze. `dispatchSyncEvent` over CDP runs the handler directly.

**For DESIGN-v21.** §9's outbox design holds: one request per flush works from the `sync` event.
"When connectivity returns" means "at the next maintenance window" on an idle phone; DESIGN's
"Export outbox" and the unsynced-ops count stay the fallback. C11's flush journey can use a real
airplane-mode toggle; Doze tests need `deviceidle step`, not a forced job.

## 9. Periodic background sync

**Question.** What does periodic background sync actually do for an installed PWA on the
emulator: registration, whether and when it fires?

**Command.** In the installed PWA: `navigator.permissions.query({name:'periodic-background-sync'})`,
`registration.periodicSync.register('digest', {minInterval: 3600000})`, `getTags()`; `dumpsys
jobscheduler` for Chrome's job; `cmd jobscheduler run -f com.android.chrome <job>`; CDP
`ServiceWorker.dispatchPeriodicSyncEvent`; the origin's site engagement.

**Evidence.**

```
{"perm":"granted","register":"ok","tags":["digest"],"notif":"default","at":"2026-12-06T00:23:30.357Z"}
JobStatus{2c7e126 #u0a168/105 com.android.chrome/...BackgroundTaskJobService ... TIME=+23h59m56s756ms:+364d23h59m57s757ms NET PERSISTED ...}
$ cmd jobscheduler run -f com.android.chrome 105   -> ran, finished at once; no /psync hit; job 105 then gone
CDP dispatchPeriodicSyncEvent:
HIT GET /psync?tag=digest&...&perm=denied
site engagement row: http://localhost:8080/ 5 15.5
```

**Answer.** Registration works (permission granted for the installed PWA). Chrome turned a
one-hour `minInterval` into an Android job **at least 24 hours out**, needing network. Forcing
that job early didn't run the event (Chrome checks its own schedule) and the job disappeared;
whether Chrome reschedules it is unknown. **It didn't fire during the leg; whether and when it
fires naturally is unknown.** The handler itself runs when dispatched over CDP.

**For DESIGN-v21.** §14.1's "best-effort only; ~12 h at best" is, if anything, optimistic here:
the first run was scheduled a day out at this engagement level. It can't carry anything timely;
it's a background refresh at most. Code-path tests use `dispatchPeriodicSyncEvent`.

## 10. Web push through Play Services

**Question.** Does web push work on the emulator (through Play Services), for the installed PWA?

**Command.** Notification permission: CDP `Browser.grantPermissions` for the origin; then
`Notification.requestPermission()` evaluated with CDP `userGesture: true`, the Android dialog's
Allow tapped through `uiautomator`. Then `pushManager.subscribe({userVisibleOnly: true,
applicationServerKey})` with a locally generated VAPID P-256 key; the subscription read over CDP.

**Evidence.**

```
Browser.grantPermissions -> {}  (permission still "default")
after Allow, the WebAPK's package:
        android.permission.POST_NOTIFICATIONS: granted=true, flags=[ USER_SET|...]
Chrome's own:
        android.permission.POST_NOTIFICATIONS: granted=false, ...
endpoint host: fcm.googleapis.com path len: 162 p256dh bytes: 65 auth bytes: 16 expirationTime: null
```

**Answer.** Yes. Subscribing succeeds with an FCM endpoint, and pushes reach the service worker
(sections 11 to 14). On Android, the permission is the **WebAPK's** `POST_NOTIFICATIONS`
(notifications post under the WebAPK's package); Chrome's own stays denied, and CDP
`Browser.grantPermissions` doesn't grant it.

**For DESIGN-v21.** The push layers can be tested on the emulator. Device test setup grants
notifications through the page's `requestPermission()` with a CDP user gesture plus a tap on
Android's dialog, not `Browser.grantPermissions` (C12's bridge needs this).

## 11. A device-encrypted RFC 8291 push

**Question.** Can code holding only the subscription's keys encrypt a payload (as the device's
sealed queue would), send it with a locally generated VAPID key, and have the service worker
decrypt and show it, with the push service never seeing plaintext?

**Command.** `node send.js` (throwaway): its own RFC 8291 encryptor on node `crypto` (ECDH with
`p256dh`, HKDF with the `auth` secret, `aes128gcm` content coding per RFC 8188, record size 4096),
cross-checked against the independent `http_ece` package (round trip on a key pair it controls)
and against `web-push`'s output layout; a VAPID JWT (ES256, `aud` the endpoint's origin, a
placeholder `mailto:` subject); POST with `Content-Encoding: aes128gcm`, `TTL`, `Urgency: high`.
The exact request body saved and searched for the plaintext.

**Evidence.**

```
http_ece decrypt of my ciphertext -> {"title":"roundtrip","body":"secret-ROUNDTRIP-123"} | equal: true
2026-12-06T00:31:22.196Z q2 json bytes=181 -> 201 Created
--- exact bytes sent (xxd head):
00000000: cf1c af7b db82 106b 6c5b 0307 4e86 04f1  ...{...kl[..N...
00000010: 0000 1000 4104 ae84 25b7 6313 105a cbe0  ....A...%.c..Z..
plaintext: {"title":"Gate change","body":"LH401 now departs from gate B44","tag":"q2tag"}
--- grep -ac (plaintext strings in sent-q2.bin):   0   0
control, same grep on plain-q2.txt:                1
$ dumpsys notification --noredact
  REC pkg=org.chromium.webapk.a9bed7ebbd3932162_v2 ... tag=p#http://localhost:8080/#1q2tag
    android.title=String (Gate change)
    android.text=String (LH401 now departs from gate B44)
```

(The header shows the RFC 8188 layout: 16-byte salt, record size `0x00001000`, key id length
`0x41` = 65, then the sender's public key.)

**Answer.** Yes. A hand-written encryptor that knows only the subscription's public keys produces
a payload the browser decrypts, the push service accepts it (201) with a local VAPID key, and the
body it receives holds no plaintext.

**For DESIGN-v21.** §14.1's sealed queue is feasible as designed: the device can seal each item
itself with no server holding content. Chunk work can use WebCrypto for the same steps (ECDH,
HKDF, AES-GCM are all in it); keep `http_ece` (or `web-push`) as the test oracle.

## 12. Content-free pushes (the daily digest)

**Question.** Can a push with no content (an empty body, or a fixed-size padded payload) wake the
service worker and show items from local data?

**Command.** The `push` handler: an empty or padding-only payload makes it read the due items from
IndexedDB and show them. (a) a push with no body; (b) a 614-byte encrypted `{"t":"digest"}`, padded.

**Evidence.**

```
2026-12-06T00:31:54.692Z q3a empty bytes=0 -> 201 Created
2026-12-06T00:31:54.740Z HIT GET /pushlog?len=0&kind=empty&mode=normal&shown=digest
    android.title=String (S3 digest)
    android.text=String (3 items due: Renew passport, Book airport shuttle, Check in to flight LH401)
2026-12-06T00:32:03.925Z q3b pad bytes=614 -> 201 Created
2026-12-06T00:32:03.959Z HIT GET /pushlog?len=14&kind=digest&mode=normal&shown=digest
    android.title=String (S3 digest)
```

**Answer.** Yes, both: the service worker woke about 50 ms after the send was accepted and showed
the day's items from IndexedDB.

**For DESIGN-v21.** §14.1's daily digest works as designed; it needs no payload at all. A
fixed-size padded payload also works, if the sender wants every push the same size as a sealed
item (so digest and queue pushes look alike to the push service).

## 13. The user-visible-notification rule

**Question.** What does Chrome do when a push shows nothing, and does the subscription survive?

**Command.** A "show nothing" mode in the handler; one push in the foreground, then 11 with the
app in the background (3 with a payload, 8 empty); then a normal push.

**Evidence.**

```
q4fg1 (foreground) -> HIT ... mode=silent&shown=none; no notification
q4bg1..q4bg11 -> 201 Created each; HIT ... mode=silent&shown=none each
  REC ... tag=pb#http://localhost:8080/#1user_visible_auto_notification
    android.title=String (localhost:8080)
    android.text=String (This site has been updated in the background.)
default notification when=1796517186462 = 00:33:06.462   (the 5th background push, q4bg5)
q4after2 json -> 201 Created; HIT ... mode=normal&shown=payload
    android.title=String (Still subscribed)
    android.text=String (normal push after 11 silent)
```

**Answer.** Chrome let four background pushes go unshown, then posted its own generic "This site
has been updated in the background." notification on the fifth (one, replaced in place rather
than repeated). The subscription stayed valid after 11 such pushes. Whether a longer run revokes
the subscription: unknown.

**For DESIGN-v21.** §14.1 is right that every push must show something: the fallback text is
generic and can't be suppressed. The service worker must call `showNotification` on every push,
the digest included, even when there's nothing due (say so in the digest's text).

## 14. With the app closed, and in Doze

**Question.** Does a push arrive with the app closed, and with the device in Doze?

**Command.** HOME, then `am kill com.android.chrome` (not `force-stop`: that puts the package in
the stopped state, which blocks the FCM broadcast until the user opens it again, closer to a
reinstall than a close); send. Then `dumpsys battery unplug`, `dumpsys deviceidle force-idle`,
Chrome killed, a padded push with `Urgency: high`; then one with `Urgency: normal`; then
`deviceidle unforce`.

**Evidence.**

```
pidof com.android.chrome -> chrome-not-running
2026-12-06T00:35:00.188Z q5 json -> 201 Created
I ActivityManager: Start proc 4594:com.android.chrome/u0a168 for broadcast {com.android.chrome/com.google.firebase.iid.FirebaseInstanceIdReceiver}
2026-12-06T00:35:00.725Z HIT GET /pushlog?...&shown=payload
    android.title=String (App closed push)

forced deep IDLE:
2026-12-06T00:35:24.866Z q5doze pad bytes=614 -> 201 Created        (Urgency: high)
I ActivityManager: Start proc 4790:com.android.chrome/u0a168 for broadcast {com.android.chrome/com.google.firebase.iid.FirebaseInstanceIdReceiver}
(no push handled, no notification; still IDLE at 00:35:36)
2026-12-06T00:35:39.258Z q5dozeN json -> 201 Created                 (Urgency: normal)
(nothing at 00:36:02, still IDLE)
$ dumpsys deviceidle unforce; dumpsys battery reset   [00:36:29]   -> ACTIVE
2026-12-06T00:36:33.339Z HIT GET /pushlog?len=14&kind=digest&...&shown=digest     (the high-urgency one)
(the normal-urgency push: not seen by 00:37:50, when the subscription was removed)
```

**Answer.** With the app closed, yes: FCM's broadcast started Chrome and the notification showed
about half a second after the send. **In forced deep Doze, a high-urgency push woke Chrome's
process but its service worker didn't run until Doze ended**: the notification came 69 seconds
after the send, 4 seconds after `unforce`. A normal-urgency push sent in Doze never showed before
the subscription was removed. Why Chrome holds the event, and whether a phone in natural Doze
behaves the same (`force-idle` is the strictest case): unknown.

**For DESIGN-v21.** This touches §14.1's "exact" timing for the sealed queue: on an idle phone a
push may show only when the device next wakes or reaches a maintenance window, not at its time. It
also means the sender should send with `Urgency: high`. The phone check should test a sealed push
on the owner's phone after it has been idle a while (screen off, unplugged).

## Unknowns

- Natural periodic-sync firing (section 9), and whether Chrome reschedules the job after a forced
  run.
- A CSP sent as an HTTP header (only the `<meta>` tag was tested).
- Every result from a deployed `https://` origin (all of these are `localhost`); the phone check
  covers `persist()` (E3) and `BarcodeDetector` (E5).
- Why Chrome holds a push's service-worker event during forced Doze; whether natural Doze on a
  phone does the same; whether the normal-urgency push sent in Doze would ever have shown.
- Whether many unshown pushes eventually cost the subscription (11 didn't).

## Device state left behind

Leg D removed what the spike installed: the push subscription (a later send got `410 Gone`), the
origin's site data (`Storage.clearDataForOrigin`: no service worker, cache or IndexedDB left),
the S3 notifications, and the WebAPK (`pm uninstall`: `Success`). Airplane mode off, Doze and the
battery reset, `adb reverse` and `adb forward` lists empty, the device released (`avd-run
--status`: `free`); one Google account and Calendar present after every leg. Not reverted:
Chrome's history and site-engagement entries for `http://localhost:8080`.
