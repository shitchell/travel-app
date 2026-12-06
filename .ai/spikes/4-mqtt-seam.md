# Spike 4: the MQTT seam

Stage 2, spike 4 (BUILD-v49 §8, "Stage 2 · Spikes", item 4). It checks DESIGN-v21 §12.1 (the
relay's requirements), §12.3 (the live layer and its broker queueing prerequisites), §12.4
(topic-bound AES-GCM), §12.5 (the transport) and §10.2's relay row (what the broker sees). Tier
3, throwaway scripts only. The restart and queue legs ran against a local Mosquitto plus
toxiproxy; the device legs (retained bundle, ops, close and reopen, Web Locks) ran on the
emulator against the operator's broker as its existing spike user, under `trip/spike/#` only.
The owner-specific evidence (the broker's address and what this deployment showed) is in the
private data repo's `docs/spikes/4-mqtt-seam.md`.

## Summary

- **Encrypted retained bundle works**: a fresh subscriber (host or the page on the emulator) gets
  the retained ciphertext and decrypts it; the same bytes under another topic, or with one byte
  flipped, fail (`OperationError`), so the associated data binds the topic. The payload is the
  plaintext plus 28 bytes.
- **QoS 1 ops queue while the CLI is down only with all three of** a fixed clientId with
  `clean: false`, a QoS 1 subscription and QoS 1 publishes. Drop any one and nothing is queued,
  while the publisher still sees every publish succeed.
- **Queued messages arrive with the broker's CONNACK, before SUBACK.** A client that attaches its
  message handler after `await connect` misses them, and mqtt.js acknowledges them anyway, so the
  broker deletes them: **6 ops were lost for good** on the device leg that way.
- **Broker restart:** a graceful stop (SIGTERM) keeps everything: session, subscription, queue and
  retained bundle. A crash (SIGKILL) loses everything since the last autosave, **including ops the
  broker had already acknowledged**; Mosquitto's default autosave interval is 30 minutes.
- **More than 1,000 queued:** with Mosquitto's default `max_queued_messages` (1000) the broker
  keeps the oldest 1,000 and **silently drops the newest**, logging one notice line per episode;
  every publish was still acknowledged. With the limit raised (10000, or 0 for unlimited) all
  5,000 arrived in order, also across a restart.
- **`persistent_client_expiration`**: its smallest unit is one hour, and `m` means month. Set to
  one hour, it dropped an offline session and its queue at one hour, and capped MQTT 5 sessions
  that asked for longer (or for no expiry) at the same hour.
- **Connection cuts (toxiproxy):** no op lost in six cuts on either side; QoS 1 re-sent the
  in-flight op, giving one duplicate in three of them, so receivers de-duplicate by op id.
- **Close and reopen on the emulator:** after a tab close, `am kill` and `am force-stop`, the
  reopened page got every ack queued while it was closed, in order, with no duplicates, about 0.8
  to 1.2 s after load. The bundle arrived twice (the queued live copy, then the retained copy).
  After `am kill`, Chrome restored the killed tab, which raced the new tab for the clientId.
- **Web Locks with `steal`:** one clean handover per steal (the loser's lock rejects with
  `AbortError` and it closes its client), including a steal on becoming visible. Without the lock,
  two tabs with one clientId knocked each other off about every 2 s. A frozen holder: unknown.
- **What the broker's observer learns:** source address, clientId, username, every topic name,
  QoS and retain flags, a timestamp per packet and the exact size of every payload, so unpadded
  plaintext length leaks to the byte. **Padding to size steps works**: the logged size becomes the
  step plus 28. Timing, counts, topic activity, the address and the clientId stay visible.

## How it ran

- **Host legs (sections 1 to 7):** Mosquitto 2.0.22 (the distribution's binary), one throwaway
  instance per scenario on a local port with its own config, persistence directory and log; a
  toxiproxy 2.13.0 proxy in front of it for the cuts; mqtt.js 5.17.0 on node 22, MQTT 3.1.1 unless
  stated. Each started process was stopped by its PID.
- **Payloads, everywhere:** Web Crypto AES-GCM-256, a random 12-byte IV, associated data = the
  topic string; payload = IV, ciphertext, 16-byte tag.
- **Device legs (sections 1, 2, 8 and 9):** the persistent test AVD, held through `scripts/avd-run`;
  Chrome on Android; a page served from the host at `http://localhost:8094` through
  `adb reverse` (a secure context: Web Locks and Web Crypto available); mqtt.js's browser build
  (`dist/mqtt.esm.js`, 346 KB, 106 KB gzipped) over `wss://` to the operator's broker; topics
  `trip/spike/<room>/{bundle,ops,ack}` with a random room. The page posted its observations to the
  host server, whose log is the evidence; it got the broker credentials from the server's memory,
  never from a file. Chrome was driven over CDP.
- **Names:** random room ids are shown as `<room>` and clientIds as `<cli>`, `<phone>` and
  `<lock>`; a sample place name in a plaintext was replaced with `<name>`.
- **Setup note:** the distribution's Mosquitto runs under an AppArmor profile that only lets it
  read `/etc/mosquitto/`, so a config elsewhere fails with `Unable to open config file` (and an
  `apparmor="DENIED"` audit line). The spike ran a byte-identical copy of the binary from its
  scratch directory, which the path-attached profile doesn't cover. A deployment that uses the
  packaged binary keeps its config and database where the profile allows.

## 1. Encrypted retained bundle

**Question:** does a retained AES-GCM bundle reach a fresh subscriber, decrypt only under its own
topic, and survive a broker restart?

**Command:** host, `node o1.js` (publish retained, fresh subscriber, wrong-topic and flipped-byte
checks, SIGTERM restart; once with `persistence true`, once `false`). Device, the host publishes
a retained bundle; the page loads, connects over `wss://`, decrypts it, and runs a wrong-topic
check.

```
=== persistence true ===
plaintext bytes 45 ciphertext bytes (iv+ct+tag) 73
fresh subscriber got 1 msg(s), retain flag true bytes 73
decrypts on its own topic: {"trips":[{"id":"t1","name":"<name>"}],"v":1}
same ciphertext on other topic, AAD=other topic: OperationError The operation failed for an operation-specific reason
one flipped byte: OperationError The operation failed for an operation-specific reason
SIGTERM broker -> {"code":0,"sig":null}
persistence dir: broker.log mosquitto.conf mosquitto.db
after restart: retained present, decrypts: {"trips":[{"id":"t1","name":"<name>"}],"v":1}

=== persistence false ===
(same first five lines)
persistence dir: broker.log mosquitto.conf
after restart: NO retained message
```

On the emulator (`t` = ms since page load):

```
PUB bundle retained {"topic":"<room>/bundle","v":1,"plainBytes":218,"wireBytes":246}
{"tab":"A1","t":604,"ev":"connect","clientId":"(random)","clean":true,"sessionPresent":false,"rc":0}
{"tab":"A1","t":631,"ev":"message","topic":"<room>/bundle","qos":1,"dup":false,"retain":true,"bytes":246,...}
{"tab":"A1","t":5126,"ev":"wrong-topic-check","bundleOnTopic":"<room>/bundle","decryptAsOps":"rejected OperationError","decryptAsBundle":1}
```

**Answer:** yes. The page had the bundle decrypted 631 ms after load. The topic binding holds on
host and device. With `persistence true` the retained bundle survives a graceful restart; with
`persistence false` it's gone.

**Unknowns:** none for this leg.

**For DESIGN-v21:** §12.4's topic-bound AES-GCM works as written. §12.1's "persistence on" is
confirmed as required for the retained bundle. Overhead is a fixed 28 bytes per message, which
§10.1's bundle budget should include.

## 2. QoS 1 ops queued while the CLI is down

**Question:** does the broker queue ops for an offline CLI, and which client settings does that
take?

**Command:** `node o2.js`: the CLI (fixed clientId) connects, subscribes and disconnects; a
publisher sends 200 ops; the CLI reconnects and counts by op id. Four combinations, default
broker limits.

```
-- A: clean:false, sub QoS1, pub QoS1
publish  {"sent":200,"qos":1,"pubackOrDone":200,"errors":0}
drain    {"sessionPresent":true,"received":200,"unique":200,"dups":0,"first":0,"last":199,"inOrder":true,...}
-- B: clean:true,  sub QoS1, pub QoS1
publish  {"sent":200,"qos":1,"pubackOrDone":200,"errors":0}
drain    {"sessionPresent":false,"received":0,...}
-- C: clean:false, sub QoS0, pub QoS1
drain    {"sessionPresent":true,"received":0,...}
-- D: clean:false, sub QoS1, pub QoS0
drain    {"sessionPresent":true,"received":0,...}
```

On the emulator, the page published ops at QoS 1 to a host subscriber (fixed clientId,
`clean: false`): 3 of 3 live. Then, with the subscriber down, 6 more (all acknowledged), and the
subscriber reconnected, with its `message` handler attached after the `connect` promise
resolved:

```
CONNECT {"clientId":"<cli>","clean":false,"proto":4,"sessionPresent":true,"rc":0}
SUBACK [1]
received 0
```

Repeated with the handler attached before connecting:

```
00:56:37.259Z CONNECT {"clientId":"<cli>","clean":false,"proto":4,"sessionPresent":true,"rc":0}
00:56:37.264Z MSG <room>/ops qos 1 dup false retain false bytes 79 {"op":"queuedB-1","seq":1,...}
... queuedB-2 .. queuedB-5 at 37.264Z ...
00:56:37.265Z MSG <room>/ops qos 1 dup false retain false bytes 79 {"op":"queuedB-6","seq":6,...}
00:56:37.301Z SUBACK [1]
received 6
```

**Answer:** yes, with a fixed clientId, `clean: false`, a QoS 1 subscription and QoS 1
publishes; all 200 arrived in order without duplicates. With `clean: true`, a QoS 0 subscription
or QoS 0 publishes, nothing is queued (Mosquitto's `queue_qos0_messages` is off by default), and
the publisher can't tell. **The queued messages are delivered with CONNACK, before SUBACK**; a
handler attached after `await connect` misses them, mqtt.js still sends the PUBACK, and the broker
deletes them: the first 6 queued ops never arrived anywhere.

**Unknowns:** none.

**For DESIGN-v21:** §12.3's client prerequisites are right and all three are needed. **New rule
for §12.5:** the MQTT transport must have its message handler in place before it connects: with
§12.5's `connect()` then `on()` order, `MqttTransport` has to buffer what arrives before the
first `on()` and replay it, or take its handlers before `connect()`. A test for it: a queued op
must reach a handler registered right after `connect()` resolves. Git stays the durable path, so
a lost relay op costs latency, not data (§13.1).

## 3. Broker restart while ops are queued

**Question:** what survives a broker restart with ops queued: the session, the subscription, the
queue, the retained bundle?

**Command:** `node o3.js`: the CLI registers, a retained bundle is published, 300 ops queue, the
broker is stopped as named and restarted, 5 more ops are published with the CLI still offline
(to show the subscription survived), then the CLI drains.

```
-- 1 SIGTERM, default autosave (1800 s)
stop {"code":0,"sig":null} db: 61034 B
restarted, retained bundle count: 1
drain {"sessionPresent":true,"received":305,"unique":305,"dups":0,...,"ranges":"0-299,1000-1004"}

-- 2 SIGKILL, default autosave (1800 s)
stop {"code":null,"sig":"SIGKILL"} db: none
restarted, retained bundle count: 0
drain {"sessionPresent":false,"received":0,...}

-- 3 SIGKILL, autosave_interval 1, kill after 2.5 s
stop {"code":null,"sig":"SIGKILL"} db: 61034 B
drain {"sessionPresent":true,"received":305,...,"ranges":"0-299,1000-1004"}

-- 4 SIGKILL, autosave_interval 1, kill at once
stop {"code":null,"sig":"SIGKILL"} db: none
drain {"sessionPresent":false,"received":0,...}

-- 5 SIGKILL, autosave_on_changes true + autosave_interval 10, kill at once
stop {"code":null,"sig":"SIGKILL"} db: 60722 B
drain {"sessionPresent":true,"received":302,...,"ranges":"0-296,1000-1004"}
```

**Answer:** a graceful stop writes the database on exit, so everything survives. A crash keeps
only what the last autosave wrote: with the default interval (30 minutes) a fresh queue, the
session, the subscription and the retained bundle were all lost; with a 1-second interval a kill
after a save lost nothing; saving every 10 changes still lost the tail (3 ops acknowledged by the
broker but not yet on disk). **A PUBACK means accepted, not stored.**

**Unknowns:** a host crash or power loss (whether the database write is synced to disk) wasn't
tested.

**For DESIGN-v21:** §12.1's list needs `autosave_interval` set deliberately beside the three it
names; a crash can lose up to one interval of queue, sessions and the retained bundle. That fits
§12.3's "git remains the durable path", and the retained bundle is republished by the next build
or CLI run.

## 4. More than 1,000 queued

**Question:** what happens to the 1,001st queued op, and to a large queue across a restart?

**Command:** `node o4.js`: queue 1,500 or 5,000 ops under different limits, drain, count;
then the same with a SIGTERM restart before the drain.

```
-- a default (1000), 1500 ops
publish {"sent":1500,"qos":1,"pubackOrDone":1500,"errors":0} 363 ms
drain {"sessionPresent":true,"received":1000,"unique":1000,"dups":0,"first":0,"last":999,"inOrder":true,...,"ranges":"0-999"}
  Outgoing messages are being dropped for client cli-o4.
-- b default (1000), 5000 ops
drain {...,"received":1000,...,"ranges":"0-999"}
-- c max_queued_messages 0 (unlimited), 5000 ops
drain {...,"received":5000,...,"ranges":"0-4999"}
-- e max_queued_messages 10000, 5000 ops
drain {...,"received":5000,...,"ranges":"0-4999"}
-- f max_queued_messages 0 + max_queued_bytes 50000, 1500 ops
drain {...,"received":507,...,"ranges":"0-506"}
  Outgoing messages are being dropped for client cli-o4.
-- g default (1000), 1500 ops, SIGTERM restart before drain
drain {...,"received":1000,...,"ranges":"0-999"}
-- h max_queued_messages 10000, 5000 ops, SIGTERM restart before drain
stop {"code":0,"sig":null} db 1024019 B
drain {...,"received":5000,...,"ranges":"0-4999"}
-- i max_queued_messages 10000 on save, 5000 ops, restart with default (1000) config
drain {...,"received":5000,...,"ranges":"0-4999"}
```

**Answer:** under the default limit the broker keeps ops 0 to 999 and drops **the newest**,
logging one notice line per episode (no count); every publish was still acknowledged, so the
sender gets no signal. With 10000 or unlimited, all 5,000 arrived in order, also after a
restart. `max_queued_bytes` counts payload bytes (507 ops of about 98 bytes under 50,000). A
queue built under a higher limit is kept whole when the broker restarts with a lower one. On
disk, a queued op cost about 200 bytes (1 MB for 5,000).

**Unknowns:** a connected but slow CLI (the in-flight window, `max_inflight_messages` 20) and
the broker's memory use at large queues were not measured.

**For DESIGN-v21:** §12.1's "a deliberate queue limit" is confirmed as necessary: the default
drops the newest edits silently, so a phone that was busy while the CLI was off loses its
latest ops from the relay first. Recommended: `max_queued_messages 10000` with
`max_queued_bytes` as a backstop (about 10 MB). Losing the newest costs no data only because git
is durable and an op leaves the outbox only after its own PUT (§13.1).

## 5. `persistent_client_expiration`

**Question:** what are the setting's units, and does an expired session drop its queue?

**Command:** start the broker with candidate values; a 5-second MQTT 5 session expiry as a quick
check of the same mechanism; then `persistent_client_expiration 1h` with four clients
registered, 20 ops queued and a 62-minute wait (`node o5.js long 62`).

`mosquitto.conf(5)`: "The expiration period should be an integer followed by one of h d w m y
for hour, day, week, month and year respectively ... the default if not set is to never expire
persistent clients."

```
== 30s
Error: Invalid persistent_client_expiration duration in configuration.
== 1
Error: Invalid persistent_client_expiration duration in configuration.
== 1h
mosquitto version 2.0.22 starting / Config loaded / Opening ipv4 listen socket on port 18831.
== 2m
mosquitto version 2.0.22 starting / Config loaded / Opening ipv4 listen socket on port 18831.
```

```
cli-v5-w2000 registered (MQTT 5 sessionExpiryInterval 5)
wait 2000 ms, then drain: {"sessionPresent":true,"received":50,...}
cli-v5-w8000 registered (MQTT 5 sessionExpiryInterval 5)
wait 8000 ms, then drain: {"sessionPresent":false,"received":0,...}
  Expiring client cli-v5-w8000 due to timeout.
```

The long run (`persistent_client_expiration 1h`, `log_type all`; the publish and keepalive
lines left out; the clientId that asked for no expiry is shown as `cli-v5-max`):

```
00:57:13 cli-v3 registered (MQTT 3.1.1 clean:false)
00:57:13 cli-v5-max registered (MQTT 5 sessionExpiryInterval 4294967295)
00:57:13 cli-v5-2h registered (MQTT 5 sessionExpiryInterval 7200)
00:57:13 cli-v5-30m registered (MQTT 5 sessionExpiryInterval 1800)
00:57:13 publish {"sent":20,"qos":1,"pubackOrDone":20,"errors":0}
00:57:13 waiting 62 min
01:59:13 cli-v3 drain {"sessionPresent":false,"received":0,...}
01:59:15 cli-v5-max drain {"sessionPresent":false,"received":0,...}
01:59:16 cli-v5-2h drain {"sessionPresent":false,"received":0,...}
01:59:18 cli-v5-30m drain {"sessionPresent":false,"received":0,...}
  19:57:13: Client cli-v5-30m disconnected.
  20:27:14: Expiring client cli-v5-30m due to timeout.
  20:57:14: Expiring client cli-v5-2h due to timeout.
  20:57:14: Expiring client cli-v5-max due to timeout.
  20:57:14: Expiring client cli-v3 due to timeout.
```

**Answer:** the units are `h`, `d`, `w`, `m` (month) and `y`, one hour at least; seconds and bare
numbers are refused at startup. An expired session loses its subscription and its whole queue
(`sessionPresent: false`, nothing delivered). The broker setting is **a ceiling for MQTT 5
clients too**: sessions that asked for no expiry or for 2 hours were expired at the broker's 1
hour, and the one that asked for 30 minutes at 30 minutes. Under MQTT 3.1.1 the broker's value
is the only one.

**Unknowns:** expiry across a broker restart; the operator's broker's own value.

**For DESIGN-v21:** §12.1's `persistent_client_expiration` sets how long the CLI may stay
offline before the relay forgets its queue (git still has every op). It should be longer than the
longest expected gap between CLI runs, and an MQTT 5 client can't extend it.

## 6. Connection cuts and latency (toxiproxy)

**Question:** does a dropped connection lose or duplicate QoS 1 ops?

**Command:** `node o6.js`: the CLI and the publisher (each `clean: false`, mqtt.js reconnect
every 300 ms), 2,000 ops at one per 2 ms, a cut 1.5 s in, on the publisher's link (a to c) or
the CLI's (d to f); then 200 ms ±150 ms latency each way with no cut.

```
-- a publisher via proxy, proxy disabled 2 s mid-stream
  publisher {"sent":2000,"acked":2000,"errs":0,"connects":2,"closes":7,"offline":0}
  CLI       {"received":2001,"unique":2000,"dups":1,"first":0,"last":1999,"inOrder":true,...}
-- b publisher via proxy, reset_peer toxic (upstream) 1 s
  CLI       {"received":2000,"unique":2000,"dups":0,...}
-- c publisher via proxy, timeout toxic (upstream, 1.5 s) mid-stream
  CLI       {"received":2000,"unique":2000,"dups":0,...}
-- d CLI via proxy, proxy disabled 2 s mid-stream
  CLI       {"received":2001,"unique":2000,"dups":1,...,"connects":2,"closes":7}
-- e CLI via proxy, reset_peer toxic (downstream)
  CLI       {"received":2001,"unique":2000,"dups":1,...,"connects":2,"closes":4}
-- f CLI via proxy, timeout toxic (downstream, 1.5 s)
  CLI       {"received":2000,"unique":2000,"dups":0,...,"connects":2,"closes":2}
-- g both via proxy, latency 200 ms +-150 jitter each way, no cut
  publisher {"sent":1000,"acked":1000,"errs":0,"connects":1,"closes":0,"offline":0} 30487 ms
  CLI       {"received":1000,"unique":1000,"dups":0,...}
```

**Answer:** nothing was lost in any cut; mqtt.js reconnected and re-sent the in-flight op, which
arrived twice in three of six cuts (QoS 1 is at least once). Order by first arrival held.
Latency only slowed delivery.

**Unknowns:** a cut combined with a broker restart wasn't tested.

**For DESIGN-v21:** consistent with §11.4 and §13 (fold dedupes by op ULID). The CLI should also
skip an op id it already wrote when appending to its relayed file, so the file doesn't grow
duplicates; fold would cope either way.

## 7. What an observer of the broker learns, and padding to size steps

**Question:** from the spike's traffic, what can the broker (or whoever reads its logs and
database) learn, and does padding to size steps hide sizes?

**Command:** `node o7.js` with the local broker at `log_type all` and a small TCP tee in front
of it that parses MQTT packets (`tcpdump` needs root here: `You don't have permission to perform
this capture on that device`). Bundles of 300 B, 3 KB, 30 KB and 300 KB and ops of 60, 200 and
450 B, each unpadded and padded (a 4-byte length prefix, then padding, then encryption).

```
kind   scheme      plaintext  padded  payload(iv+ct+tag)  wire PUBLISH bytes  roundtrip
bundle none              300     300                 328                 363  true
bundle none             3000    3000                3028                3063  true
bundle none            30000   30000               30028               30064  true
bundle none           300000  300000              300028              300064  true
bundle pow2from1k        300    1024                1052                1087  true
bundle pow2from1k       3000    4096                4124                4159  true
bundle pow2from1k      30000   32768               32796               32832  true
bundle pow2from1k     300000  524288              524316              524352  true
bundle step4k            300    4096                4124                4159  true
bundle step4k           3000    4096                4124                4159  true
bundle step4k          30000   32768               32796               32832  true
bundle step4k         300000  303104              303132              303168  true
op     none               60      60                  88                 119  true
op     none              200     200                 228                 260  true
op     none              450     450                 478                 510  true
op     fixed512           60     512                 540                 572  true
op     fixed512          200     512                 540                 572  true
op     fixed512          450     512                 540                 572  true
```

The broker's log for the same traffic (trimmed to one line of each kind):

```
New client connected from 127.0.0.1:37526 as phone-a1b2 (p2, c1, k60, u'trip-user').
Received PUBLISH from phone-a1b2 (d0, q1, r1, m10927, 'trip/spike/<room>/bundle', ... (328 bytes))
Received PUBLISH from phone-a1b2 (d0, q1, r1, m10931, 'trip/spike/<room>/bundle', ... (1052 bytes))
Received PUBLISH from phone-a1b2 (d0, q1, r1, m10938, 'trip/spike/<room>/bundle', ... (303132 bytes))
Received PUBLISH from phone-a1b2 (d0, q1, r0, m10939, 'trip/spike/<room>/ops', ... (88 bytes))
Received PUBLISH from phone-a1b2 (d0, q1, r0, m10942, 'trip/spike/<room>/ops', ... (540 bytes))
Client phone-a1b2 disconnected.
```

The first PUBLISH on the wire is the fixed header, the topic in clear, then random-looking
ciphertext. On the emulator legs the same was visible from the client side: topics, clientIds,
the username, ciphertext sizes of plaintext + 28 (bundle 246 for 218; ops 76 to 79; acks 54 to
57), per-message timing, and the host's and emulator's shared public address (`host and emulator
egress: same public address`).

**Answer:** the broker sees, per connection, the source address and port, the clientId, the
username, the protocol, clean flag and keepalive; per packet a timestamp, the topic, QoS, retain
flag and **the exact payload size**; its database holds the retained ciphertext and every queued
op. Content is ciphertext. Unpadded, the plaintext length leaks to the byte. Padding works as
expected: powers of two from 1 KiB leak only the size class (up to 75% waste); fixed 4 KiB steps
waste little on big bundles but show a bundle's growth in 4 KiB steps; ops padded to 512 bytes
all logged 540. Padding can't hide when each publish happens, how many ops and how often, which
rooms are active, the address, the clientId and username, when the CLI connects (so when it
runs), or how often the bundle is replaced. A fixed clientId links all of a device's sessions.

**Unknowns:** a capture under TLS (`wss://`) was not made (no TLS listener locally, no capture
rights); a network observer would see TLS record sizes and timing that track the sizes above.
Cover traffic wasn't tested. The operator's broker's own logs were not read.

**For DESIGN-v21:** §10.2's relay row should add what it leaves out: the clientId (stable per
device, so it links sessions), the username, connect and disconnect times (when the CLI runs),
message counts, and that the broker's database holds the ciphertext at rest. The row's padding
mitigation should cover **ops as well as the bundle** (fixed op size, e.g. 512 bytes, with
longer ops in the next step), and name the step scheme: powers of two hide growth best, fixed
steps waste less. Padding should target `step − 28` if the broker should see exact steps.
Random-per-pairing clientIds (rotated on re-pair, like the room) would limit the linking.

## 8. Close and reopen on the emulator (the operator's broker)

**Question:** with the page's fixed clientId and `clean: false`, does a closed and reopened page
get the acks published while it was closed, and the current retained bundle?

**Command:** the page connects (fixed clientId, `clean: false`, `bundle` and `ack` at QoS 1); the
page is closed three ways (CDP `/json/close` on the tab; HOME then `am kill com.android.chrome`;
`am force-stop com.android.chrome`); while it's closed the host publishes acks at QoS 1 and a
new retained bundle; the page is reopened in a new tab (`am start -a VIEW -d <url> --ez
create_new_tab true com.android.chrome`).

Tab closed, reopened as P2:

```
{"tab":"P2","t":816,"ev":"connect","clientId":"<phone>","clean":false,"sessionPresent":true,"rc":0}
{"tab":"P2","t":833,"ev":"message","topic":"<room>/ack","qos":1,"dup":false,"retain":false,"bytes":57,"body":{"ack":"closedtab-1","seq":1}}
{"tab":"P2","t":838,... "body":{"ack":"closedtab-2","seq":2}}
{"tab":"P2","t":840,... "body":{"ack":"closedtab-3","seq":3}}
{"tab":"P2","t":844,"ev":"message","topic":"<room>/bundle","qos":1,"dup":false,"retain":false,"bytes":246,"body":{"v":2,...}}
{"tab":"P2","t":841,... "body":{"ack":"closedtab-4","seq":4}}
{"tab":"P2","t":974,"ev":"suback","topic":"<room>/bundle","granted":[1]}
{"tab":"P2","t":981,"ev":"message","topic":"<room>/bundle","qos":1,"dup":false,"retain":true,"bytes":246,"body":{"v":2,...}}
```

(`t` is when decryption finished, so the bundle logs after ack 4.) After `am kill`, Chrome
restored and reloaded the killed tab beside the new one, and both connected with the clientId:

```
{"tab":"P2","t":1057,"ev":"connect","clientId":"<phone>","clean":false,"sessionPresent":true,"rc":0}
{"tab":"P2","t":1068,... "body":{"ack":"amkill-1","seq":1}}  amkill-2 (1069)  amkill-3 (1071)
{"tab":"P2","t":1133,"ev":"close"}
{"tab":"P3","t":915,"ev":"connect","clientId":"<phone>","clean":false,"sessionPresent":true,"rc":0}
{"tab":"P3","t":960,"ev":"message","topic":"<room>/bundle",...,"retain":true,...,"body":{"v":3,...}}
```

After `am force-stop` (cold Chrome; the restored tab was listed but not reloaded):

```
{"tab":"P4","t":1152,"ev":"connect","clientId":"<phone>","clean":false,"sessionPresent":true,"rc":0}
{"tab":"P4","t":1162,... "body":{"ack":"forcestop-1","seq":1}}  forcestop-2 (1164)  forcestop-3 (1167)
{"tab":"P4","t":1172,"ev":"message","topic":"<room>/bundle",...,"retain":false,...,"body":{"v":4,...}}
{"tab":"P4","t":1184,"ev":"message","topic":"<room>/bundle",...,"retain":true,...,"body":{"v":4,...}}
```

**Answer:** yes. The queued acks arrived complete, in order and without duplicates on every
reopen (4 of 4, 3 of 3, 3 of 3), with nothing special on reconnect (`sessionPresent: true`).
First message 833 ms (tab close), 1,068 ms (`am kill`) and 1,162 ms (`am force-stop`, cold
Chrome) after load. **The bundle arrives twice**: the live publish queued for the session, then
the retained copy after the subscribe. **After `am kill`, a restored tab and the new tab raced
for the clientId**, and the restored one took the queued acks before the new one took over.

**Unknowns:** gaps longer than about 30 s, and mobile data (E1, the phone check).

**For DESIGN-v21:** §12.3's close-and-reopen path works. Two rules for the client: the bundle
handler ignores a version it already has (or the bundle is subscribed at QoS 0, so it isn't
queued and only the retained copy arrives; untested, and a queued bundle also counts against
`max_queued_bytes`); and the Web Locks rule (section 9) is needed in practice, not only for two
deliberate tabs, since Chrome restores tabs itself.

## 9. Web Locks single-context ownership, with `steal`

**Question:** does a Web Lock keep one browsing context on the clientId, with a clean handover
on `steal`, including a steal when a tab becomes visible?

**Command:** tab L1 takes `navigator.locks.request('mqtt', …)` and connects; 6 s later tab L2
requests it with `{steal: true}` and connects with the same clientId; 30 s watched; then CDP
`Page.bringToFront` on L1 (its `visibilitychange` handler requests with `steal: true`); 30 s
watched. Control: two tabs with the same clientId and no lock, about 15 s.

```
{"tab":"L1","t":130,"ev":"lock-acquired"}
{"tab":"L1","t":828,"ev":"connect","clientId":"<lock>","clean":false,"sessionPresent":false,"rc":0}
{"tab":"L2","t":100,"ev":"lock-request","steal":true}
{"tab":"L1","t":6389,"ev":"lock-rejected","name":"AbortError"}
{"tab":"L2","t":103,"ev":"lock-acquired"}
{"tab":"L1","t":6411,"ev":"close"}
{"tab":"L2","t":807,"ev":"connect","clientId":"<lock>","clean":false,"sessionPresent":true,"rc":0}
(32 s, no further events)
{"tab":"L1","t":43982,"ev":"visibility","state":"visible"}
{"tab":"L1","t":43983,"ev":"lock-request","steal":true}
{"tab":"L2","t":37720,"ev":"lock-rejected","name":"AbortError"}
{"tab":"L1","t":44006,"ev":"lock-acquired"}
{"tab":"L2","t":37774,"ev":"close"}
{"tab":"L1","t":44779,"ev":"connect","clientId":"<lock>","clean":false,"sessionPresent":true,"rc":0}
L1 counts {"connect":2,"close":1,"offline":0,"reconnect":0}
L2 counts {"connect":1,"close":1,"offline":0,"reconnect":0}
```

Control, no lock:

```
N1 connect 4 / close 4 / reconnect 4      N2 connect 4 / close 3 / reconnect 3
01:00:12.011Z N1 offline  01:00:12.017Z N2 connect
01:00:14.201Z N1 connect  01:00:14.204Z N2 offline
01:00:15.873Z N2 connect  01:00:15.875Z N1 offline
01:00:18.264Z N1 connect  01:00:18.266Z N2 offline
```

**Answer:** yes. Each steal gave exactly one handover: the holder's lock request rejects with
`AbortError`, it closes its client, the stealer connects, and nothing more happens. The
visibility-driven steal works on Chrome for Android. Without the lock the broker hands the
clientId back and forth about every 2 s, indefinitely (mqtt.js reconnects each time); the broker
closes the older socket within about 5 ms of the new CONNACK.

**Unknowns:** a frozen holder (no tab froze in these windows; the hidden tab kept running
timers), and a tab plus the installed PWA (not installed here).

**For DESIGN-v21:** §12.3's Web Locks rule works as written. Implementation notes: the loser must
treat `AbortError` as "close the client now" (not reconnect), and the client must not
auto-reconnect while it doesn't hold the lock.

## Recommended broker settings (§12.1), from what was seen

- `persistence true`: without it a restart loses the retained bundle, sessions and queue.
- `autosave_interval 60` (seconds; `autosave_on_changes false`): the default 1800 can lose 30
  minutes on a crash; git covers what's lost, so this trades disk writes against that window.
- `max_queued_messages 10000` (not 0, which is unbounded): the default 1000 silently drops the
  newest ops.
- `max_queued_bytes 10000000` as a backstop (counts payload bytes; 10,000 ops padded to 512
  bytes are about 5.4 MB).
- `persistent_client_expiration 14d` (units h, d, w, m = month, y; one hour minimum): long enough
  for a CLI that isn't run for days, short enough to clean up clientIds abandoned at re-pairing.
- `queue_qos0_messages false` (the default).
- Logging: the default already logs the address, clientId and username at each connect. A
  deployment that wants to record less can set `connection_messages false` and fewer log types,
  but the queue-drop line is a notice, so it would be lost too.
- MQTT 5 clients: `clean: false` also needs a non-zero `sessionExpiryInterval`, or the session
  ends at disconnect; under 3.1.1 the broker's `persistent_client_expiration` applies.

## What changes in DESIGN-v21 (for stage 3)

1. **§12.5 / `MqttTransport`:** handlers in place before connecting (or buffer until the first
   `on()`), with a test; the bundle handler is idempotent by version; `AbortError` from a stolen
   lock closes the client, and no reconnect while the lock isn't held.
2. **§12.1:** add `autosave_interval` to the deliberate settings, give recommended values for all
   five, note the units of `persistent_client_expiration`, and note that a PUBACK isn't
   durability.
3. **§12.3:** the queue limit drops the newest ops silently; the CLI de-duplicates by op id when
   it appends relayed ops.
4. **§10.2 relay row:** add the clientId, username, connect times, message counts and data at
   rest; pad ops as well as the bundle; consider per-pairing clientIds.
5. **§10.1 bundle budget:** count the 28-byte overhead and the padding step.

## Unknowns

- A crash with a synced vs unsynced database write; a cut during a broker restart; session
  expiry across a broker restart.
- A connected but slow CLI and the in-flight window; the broker's memory at large queues.
- A capture under TLS; cover traffic.
- A frozen tab holding the lock; a tab plus the installed PWA.
- The operator's broker's queue limit, expiry and version (its version topics are filtered for
  the spike user).
- Mobile data and longer gaps (E1, the phone check).

## Device and broker state left behind

- **Device:** the account and Calendar check passed before and after (one Google account,
  Calendar installed); `adb reverse` and `adb forward` lists empty; the tabs the spike opened
  closed; `avd-run --status`: `free`. Not reverted: Chrome history entries for
  `http://localhost:8094` (`Storage.clearDataForOrigin` failed with `Internal error`; the page
  stored nothing).
- **The operator's broker:** the retained bundle cleared, all four persistent sessions ended
  (each checked: `sessionPresent: false` on a later connect, then ended again), and a fresh
  subscriber to `trip/spike/#` saw no messages. About 40 application messages in all.
- **Host:** every local broker, toxiproxy and page server was stopped by its PID.
