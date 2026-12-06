<!--
For agents: the stage-2 phone check (BUILD-v49 §8, §5.4). Step 1 is E3, step 2 is E5, step 3 is
E1, step 4 is E2, steps 5 and 6 are E4. The owner-specific copy (the feed address, the relay
address, the exact folder) is in the private data repo: docs/spikes/phone-check-checklist.md.
Keep this text plain: short sentences, no ids, nothing he'd have to look up.
-->

# Phone check

This checks a few things only your own phone can show. The laptop does the setup. You pair the
phone once, then follow the steps. Most results are recorded by themselves. Where the test app
asks a question, tap the answer. Anything else you notice, tell Claude, or type it after the
`>` in the notes file the laptop names when it starts.

Step 6 needs the phone to sit untouched until it falls into deep sleep (up to an hour and a half).
Do the three short asks at the end during that wait.

You need: your Android phone with Chrome and Google Calendar, on the same Wi-Fi as the laptop,
with mobile data working.

## Pair the phone (once)

1. On the phone, turn on developer options if you haven't before: **Settings → About phone →
   tap "Build number" 7 times** (Samsung: **Settings → About phone → Software information →
   Build number**). Enter your PIN if asked.
2. Go to **Settings → System → Developer options** (Samsung: **Settings → Developer options**, at
   the bottom). Turn on **Wireless debugging**. Tap **Allow**, with "Always allow on this network"
   ticked.
3. Tap the words **Wireless debugging** (not the switch), then **Pair device with pairing code**.
   Leave that screen open.
4. On the laptop, in the travel-app folder, run:

   ```
   .ai/spikes/phone-check/kit start
   ```

   Type the pairing address and the six-digit code the phone shows. If it then asks for the
   phone's address, type the "IP address & Port" from the Wireless debugging screen.

Done when the laptop says the phone is connected and the test page opens on the phone. Leave the
laptop window open until the end.

## 1. Storage

The test page is open in Chrome. Look at section 1: it says "Storage kept: yes" or "no".

Now install it: in Chrome tap **⋮** (top right) → **Add to home screen** (or **Install app**) →
**Install**. Open **Trip phone check** from the home screen. Look at section 1 again.

What we expect: "no" in Chrome, "yes" once installed. Use the installed app from here on.

## 2. Scan

Tap **Scan the code** → **Allow** the camera. Point the phone at the square code in the laptop
window.

What we expect: "Matches the laptop: yes" within a few seconds.

## 3. The relay on mobile data

1. Still on Wi-Fi, tap **Start relay test**. Wait for "Connected over Wi-Fi".
2. Turn Wi-Fi off (swipe down from the top, tap Wi-Fi). Mobile data stays on.
3. Close the app completely: open recent apps and swipe Trip phone check away.
4. Wait one minute.
5. Open **Trip phone check** from the home screen. Look at section 3.
6. Turn Wi-Fi back on.

What we expect: "Reopened over mobile data", with the number received equal to the number sent,
"Missing: 0" and "Doubled: 0". Then "Relay test done".

If the laptop says it lost the phone and it doesn't come back within a minute: **Settings →
Developer options → Wireless debugging**, switch it on again.

## 4. Your calendar

**Import.** In the app tap **Add the test events to my calendar**. When the download finishes,
tap **Open** and pick Google Calendar, then add the events. (If nothing opens: Files →
Downloads → phone-check.ics.) Answer the first three calendar questions in the app.

**Subscribe.** On the laptop, open calendar.google.com in your usual browser. Next to **Other
calendars** click **+** → **From URL**. Paste the feed address (the laptop shows it when it
starts) → **Add calendar**. On the phone, in Google Calendar: **☰ → Settings → S2 feed** and make
sure **Sync** is on. It can take a few minutes to appear. Look at December 8 to 14, then answer
the feed questions in the app.

**Change the time zone.** **Settings → System → Date & time** → turn off **Set time zone
automatically** → **Time zone** → pick one at least 3 hours away from yours, for example Tokyo or
London (Samsung: **Settings → General management → Date and time**). Open Google Calendar and
answer the two "after changing the time zone" questions. Then turn automatic time zone back on.

What we expect: on the test device, the calendar replaced the events' own reminders with its
default (30 minutes before; all-day items the day before), and a "9 PM every day" event moved
to a different time after a zone change. How a subscribed calendar behaves is not known yet.

## 5. Offline save

1. In section 5, tap **Allow notifications** → **Allow**. (If Chrome first asks about its own
   notifications, tap **Continue**, then **Allow**.)
2. Turn on Airplane mode.
3. Tap **Save a test edit**.
4. Close the app (swipe it away in recent apps).
5. Turn Airplane mode off.

What we expect: the phone tries to send the edit within seconds of the connection coming back,
and the laptop records when. The laptop link itself comes back a little later, so that first try
often can't reach it, and the notification "Trip check: test edit sent" can take a few minutes.
You don't need to wait for it: go on to step 6.

If the laptop says it lost the phone and it doesn't come back within a minute: **Settings →
Developer options → Wireless debugging**, switch it on again.

## 6. Sleep test

1. Unplug the phone.
2. In the app, section 6, tap **I'm putting the phone down now**.
3. Lock the screen, put the phone face down, and don't touch it.

The laptop window shows when the phone falls into deep sleep (usually within an hour) and when
it sends two messages. When it says both are sent, or after an hour and a half, pick up the
phone. Note whether the two notifications are there, then open the app: section 6 shows when
each one appeared.

What we expect: on the test device the urgent message showed only once deep sleep ended, and the
normal one didn't show at all. Your phone may differ, which is the point.

The app also asks Chrome for a daily background refresh. The laptop records when Chrome plans to
run it. Expect it to be a day or more away.

## Finish

1. In the laptop window press **Ctrl-C**. That stops everything, removes the test app and its
   data from the phone, clears the relay test messages, and writes the results.
2. In Google Calendar, delete the three "Phone check" events (for the daily one, choose all
   events). On calendar.google.com, point at **S2 feed** → **⋮** → **Settings** → **Remove
   calendar** → **Unsubscribe**.
3. Optional: turn off Wireless debugging.

## Three short asks (each optional; good for the hour in step 6)

**A. A test token for the data repo.** Why: the app's saves only reach your data if a save made
with your phone's kind of token starts the data repo's checks; GitHub says it should, but nobody
has seen it happen. If it doesn't, we change how saves start them. Steps:

1. On github.com: your picture (top right) → **Settings** → **Developer settings** (bottom left)
   → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Name: phone check test. Expiration: 7 days. Repository access: **Only select repositories** →
   **travel-data-e2e** (the test sandbox, nothing else).
3. Permissions → Repository permissions → **Contents: Read and write**. Leave the rest.
4. **Generate token**, copy it.
5. In a second laptop terminal, in the travel-app folder: `.ai/spikes/phone-check/kit token-test`,
   paste the token (it won't show). In a few minutes it says yes or no.
6. Delete the token on the same GitHub page, or let it expire.

**B. The relay server's settings.** Why: the relay probably runs its software's default
settings. Those silently drop queued edits past 1,000, can lose up to 30 minutes of edits the
relay already accepted if it crashes, and never forget old sessions. The fix is a config change
on a server another project also uses, so it's your call whether and when; no agent changes your
servers. The values the relay test recommends:

```
persistence true
autosave_interval 60
max_queued_messages 10000
max_queued_bytes 10000000
persistent_client_expiration 14d
```

**C. A known limit.** While the phone is in deep sleep, a reminder can arrive late (69 seconds
late on the test device). That touches your rule that a reminder with only a time goes off at
that time. Tell Claude whether that's acceptable, or whether reminders must be on time even
then (which would mean a different approach).
