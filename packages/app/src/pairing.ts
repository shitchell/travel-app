/**
 * The pairing screen, `#/pair` (plan v0.1 C15; DESIGN §10.1 "Entered at pairing", "Chosen at
 * pairing"; §10 "Meta-CSP limits"; §11.4 "PAT handoff"; design:D88, design:D102, design:D109;
 * residue R4-07, R6-01). The token comes by scan (`BarcodeDetector` where present, the in-page
 * jsQR fallback otherwise), by paste or by a pairing link (`#/pair/<text>`, chunk 25), as core's
 * `trippat1:` code or a raw GitHub token; the data repo and bundle branch sit under "Advanced"
 * (prefilled from `config.json`'s `source`, C16-R10); a token with both filled connects at once
 * (except a link on a paired device, R4); the first fetch's sole user is picked, two or more are
 * asked; that stores the source the shell reads. A `trip1:` join code pasted or scanned (C20 H16)
 * is decoded with the runtime allowlist and stored through `joinCode.store`; a refusal shows §10's
 * allowlist message verbatim and any other reason in the user's words (C20-UX4). A code from a
 * pairing link, or one that would replace a stored code, waits for the user's confirmation
 * (C20-SEC-1, R4). Framed (`top !== self`), the screen renders nothing at all.
 */
import {
  JOIN_CODE_PREFIX,
  decodeJoinCode,
  decodePairingText,
  hostNotAllowed,
  pairTextFromLink,
} from '@trip/core';
import type { AllowlistEntry, JoinCode, PatPayload } from '@trip/core';
import jsQR from 'jsqr';
import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { checkBundle } from './bundle-check.js';
import { doorbellStatusText } from './platform.js';
import type { DoorbellStatus } from './platform.js';
import { fetchBundle, fetchDefaultBranch } from './source-github.js';
import type { GithubSource } from './source-github.js';
import { EMPTY_ALLOWLIST } from './runtime-config.js';
import { loadFiles } from './view.js';

/** The pairing screen's hash route. */
export const PAIR_HASH = '#/pair';

/** How often a camera frame is decoded while scanning. */
const SCAN_INTERVAL_MS = 150;

export interface PairingHooks {
  /** Stores the source and token, fetches and paints; then the start route shows. */
  finish(input: { src: GithubSource; token: string; expires: string | null }): Promise<void>;
  /** The data repo and bundle branch to prefill (C16's `config.json` `source`), if any. */
  prefill?: { repo: string; bundleBranch: string };
  /** Whether this device is paired already (R4: a link then never connects on its own). */
  paired?: boolean;
  /**
   * A pairing link's text, held in memory by the shell (spec Part B.1): `seq` changes with each
   * link taken, and `take` hands the text over once (null after), so only the screen holds it.
   */
  link?: { seq: number; take(): string | null };
  /**
   * Join codes (C20 H16): the runtime allowlist (core `buildAllowlist` over `config.json`, once
   * it has arrived) and the store a taken code goes to (kv `joinCode`). Absent, a join code is
   * decoded with the empty config's allowlist and not stored.
   */
  joinCode?: {
    allowlist(): Promise<readonly AllowlistEntry[]>;
    store(code: JoinCode): Promise<void>;
    /** Whether a join code is stored already (C20-SEC-1: a new one then asks first). */
    stored?(): Promise<boolean>;
  };
  /**
   * The Doorbell's switch (C22b-15): `status` is null while the stored join code has no push
   * block (the Notifications group is then hidden); `enable` runs from the "Turn on" tap.
   */
  notifications?: {
    status(): Promise<DoorbellStatus | null>;
    enable(): Promise<DoorbellStatus>;
    disable(): Promise<DoorbellStatus>;
  };
}

/** Where pasted or scanned text goes: a `trip1:` join code (after trimming) or the PAT intake. */
export function pairingTextKind(text: string): 'join-code' | 'pat' {
  return text.trim().startsWith(JOIN_CODE_PREFIX) ? 'join-code' : 'pat';
}

/** A join code decoded with `allowlist` (trimmed first): the code, or core's reason verbatim. */
export function takeJoinCode(
  text: string,
  allowlist: readonly AllowlistEntry[],
): { ok: true; code: JoinCode } | { ok: false; message: string } {
  const res = decodeJoinCode(text.trim(), { allowlist });
  return res.ok ? { ok: true, code: res.code } : { ok: false, message: res.reason };
}

/**
 * The host of a join code's relay (port kept; never its user info), or null for a relay-less
 * code (SEC-R2-1: the prompt names it, never the room, key, relay user or password).
 */
export function joinRelayHost(code: JoinCode): string | null {
  if (code.relay === undefined) return null;
  try {
    return new URL(code.relay.url).host;
  } catch {
    return null;
  }
}

/**
 * The prompt shown before a decoded join code is stored, or null when it is stored at once
 * (C20-SEC-1): a code from a pairing link is never stored on its own (R4), nor one that would
 * replace the code this device holds. It names the code's relay host (SEC-R2-1).
 */
export function joinConfirmText(input: {
  viaLink: boolean;
  replaces: boolean;
  relayHost?: string | null;
}): string | null {
  const ask =
    input.viaLink && input.replaces
      ? TEXT.joinLinkReplace
      : input.viaLink
        ? TEXT.joinLink
        : input.replaces
          ? TEXT.joinReplace
          : null;
  if (ask === null) return null;
  const host = input.relayHost ?? null;
  return `${ask} ${host === null ? TEXT.joinNoRelay : TEXT.joinRelay(host)}`;
}

/** What a taken join code leads to: refused, a prompt to confirm, or stored at once. */
export type JoinOutcome =
  | { kind: 'refused'; message: string }
  | { kind: 'confirm'; code: JoinCode; prompt: string; replaces: boolean }
  | { kind: 'store'; code: JoinCode };

/**
 * A join code: decoded with the runtime allowlist, refused in the user's words (C20-UX4); from a
 * link (`link`), or over a stored code, it waits for confirmation (C20-SEC-1), else is stored.
 */
export async function joinOutcome(
  text: string,
  link: boolean,
  joinCode: PairingHooks['joinCode'],
): Promise<JoinOutcome> {
  const allowlist = (await joinCode?.allowlist()) ?? EMPTY_ALLOWLIST;
  const res = takeJoinCode(text, allowlist);
  if (!res.ok) return { kind: 'refused', message: joinRefusal(res.message) };
  // A store that can't be read asks first: never replace a code unasked.
  const replaces = await (joinCode?.stored?.() ?? Promise.resolve(false)).catch(() => true);
  const prompt = joinConfirmText({ viaLink: link, replaces, relayHost: joinRelayHost(res.code) });
  return prompt === null
    ? { kind: 'store', code: res.code }
    : { kind: 'confirm', code: res.code, prompt, replaces };
}

/**
 * `run` calls `fn` and applies its result only while that call is still the latest one; `cancel`
 * drops every call in flight (SEC-R2-1: a slow earlier take never overwrites a later one).
 */
export function latestOnly<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  apply: (result: R) => void,
): { run(...args: A): Promise<void>; cancel(): void } {
  let seq = 0;
  return {
    async run(...args: A): Promise<void> {
      const mine = ++seq;
      const result = await fn(...args);
      if (mine === seq) apply(result);
    },
    cancel(): void {
      seq++;
    },
  };
}

/** The status once a join code is saved, naming the next step (C20-UX3). */
export function joinedStatus(paired: boolean): string {
  return paired ? TEXT.joinedPaired : TEXT.joinedUnpaired;
}

/** Core's §10 allowlist refusal, as `hostNotAllowed` words it. */
const HOST_REFUSED = /^this deployment doesn't allow host (\S+); /;

/**
 * A join code refusal in the user's words (C20-UX4): §10's allowlist message verbatim (H16), any
 * other reason of core's (field paths, formats) as a plain sentence.
 */
export function joinRefusal(reason: string): string {
  const host = HOST_REFUSED.exec(reason)?.[1];
  if (host !== undefined && reason === hostNotAllowed(host)) return reason;
  if (reason.startsWith('unsupported join code version')) return TEXT.joinVersion;
  return TEXT.joinDamaged;
}

/** The link fragment's prefix (R1): `#/pair/<encodeURIComponent(pairing text)>`. */
const PAIR_LINK_HASH = `${PAIR_HASH}/`;

/**
 * A pairing link's split (spec Part B.1): its percent-decoded text (null when empty or badly
 * encoded) and the URL to replace it with, the same path and search with `#/pair`; null when
 * `href` is not a pairing link.
 */
export function splitPairLink(href: string): { text: string | null; cleanUrl: string } | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.hash.startsWith(PAIR_LINK_HASH)) return null;
  return { text: pairTextFromLink(url.href), cleanUrl: `${url.pathname}${url.search}${PAIR_HASH}` };
}

/** The status line once a token is taken (R3: a raw token's expiry is unknown). */
export function tokenStatus(expires: string | null): string {
  return expires === null ? 'Token ready (expiry unknown)' : `Token ready (expires ${expires})`;
}

/** Whether "Advanced: data repo and branch" starts open: unless both are prefilled. */
export function advancedOpen(prefill?: { repo: string; bundleBranch: string }): boolean {
  return prefill === undefined || prefill.repo.trim() === '' || prefill.bundleBranch.trim() === '';
}

/** Whether taking a token starts Connect at once: both fields filled, and not R4. */
export function autoConnect(input: {
  repo: string;
  bundleBranch: string;
  viaLink: boolean;
  paired: boolean;
}): boolean {
  if (input.repo.trim() === '' || input.bundleBranch.trim() === '') return false;
  return !(input.viaLink && input.paired);
}

/**
 * What Connect does (review UX-1, chunk 30 UXP-1: the screen's one primary action): connect with
 * the token held; else take the text pasted in the token field; else ask for a token.
 */
export function connectStep(holdsToken: boolean, pasted: string): 'connect' | 'take' | 'ask' {
  if (holdsToken) return 'connect';
  return pasted.trim() === '' ? 'ask' : 'take';
}

/** The user picked for them when the data has exactly one; null otherwise. */
export function soleUser(users: PairUser[]): PairUser | null {
  return users.length === 1 ? (users[0] ?? null) : null;
}

export interface PairUser {
  id: string;
  name: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when the page is framed: the pairing screen then renders nothing (design:D88). */
export function isFramed(win: Window = window): boolean {
  try {
    return win.top !== win.self;
  } catch {
    // A cross-origin parent can make `top` unreadable: that is framed too.
    return true;
  }
}

/** `owner/repo` split, or null when it isn't one (a segment made only of dots is refused). */
export function parseRepo(text: string): { owner: string; repo: string } | null {
  const m = /^\s*([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\s*$/.exec(text);
  if (m === null) return null;
  const [, owner, repo] = m;
  if (owner === undefined || repo === undefined) return null;
  if (/^\.+$/.test(owner) || /^\.+$/.test(repo)) return null;
  return { owner, repo };
}

/** The manifest's users (`users` collection), id and display name, sorted by id. */
export function usersOf(collections: Record<string, Obj>): PairUser[] {
  const users = collections['users'] ?? {};
  return Object.keys(users)
    .filter((id) => isObj(users[id]))
    .sort()
    .map((id) => {
      const rec = users[id] as Obj;
      const name = typeof rec['name'] === 'string' && rec['name'] !== '' ? rec['name'] : id;
      return { id, name };
    });
}

export type ConnectResult =
  { ok: true; src: GithubSource; users: PairUser[] } | { ok: false; message: string };

/**
 * The first fetch: the bundle from the bundle branch (checked as the shell checks it) and the
 * repo's default branch for ops (R6-01). Messages never carry the token.
 */
export async function connect(input: {
  repo: string;
  bundleBranch: string;
  token: string;
}): Promise<ConnectResult> {
  const parsed = parseRepo(input.repo);
  if (parsed === null) return { ok: false, message: 'Enter the data repo as owner/repo.' };
  const bundleBranch = input.bundleBranch.trim();
  if (bundleBranch === '') return { ok: false, message: 'Enter the bundle branch.' };
  const draft: GithubSource = {
    kind: 'github',
    ...parsed,
    branch: 'main',
    bundleBranch,
    user: '',
    // The test build talks to the same-origin GitHub mock; production has no override.
    ...(__TRIP_TEST__ ? { apiBase: new URL('/gh', location.href).href } : {}),
  };
  const res = await fetchBundle(draft, input.token, null);
  if (res.kind === 'unauthorized') {
    return {
      ok: false,
      message: `GitHub refused the token (401). Check that it can read and write ${parsed.owner}/${parsed.repo}.`,
    };
  }
  if (res.kind === 'missing') {
    return { ok: false, message: `No bundle found on branch ${bundleBranch} of ${input.repo}.` };
  }
  if (res.kind !== 'ok') return { ok: false, message: 'The first fetch failed. Try again.' };
  const checked = await checkBundle(res.value);
  if (!checked.ok) return { ok: false, message: 'The bundle is not one this app can read.' };
  const loaded = await loadFiles(checked.bundle.files, undefined);
  if (!loaded.ok) return { ok: false, message: 'The bundle is not one this app can read.' };
  const users = usersOf(loaded.collections);
  if (users.length === 0) return { ok: false, message: 'The data has no users to pick from.' };
  const branch = await fetchDefaultBranch(draft, input.token);
  return { ok: true, src: { ...draft, branch }, users };
}

/**
 * {@link connect}, refused with a plain message if it throws (SEC-1): the error's own text can
 * quote a request header, so neither it nor the token reaches the screen.
 */
export async function connectSafely(
  input: { repo: string; bundleBranch: string; token: string },
  run: typeof connect = connect,
): Promise<ConnectResult> {
  try {
    return await run(input);
  } catch {
    return { ok: false, message: 'The first fetch failed. Try again.' };
  }
}

interface Detected {
  rawValue: string;
}
interface Detector {
  detect(source: CanvasImageSource): Promise<Detected[]>;
}
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

/** Reads one QR text from the video's current frame, or null. */
function frameReader(video: HTMLVideoElement): () => Promise<string | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (Ctor !== undefined) {
    const detector = new Ctor({ formats: ['qr_code'] });
    return async () => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return () => {
    const { videoWidth: w, videoHeight: h } = video;
    if (ctx === null || w === 0 || h === 0) return Promise.resolve(null);
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return Promise.resolve(jsQR(img.data, w, h)?.data ?? null);
  };
}

/** Starts the camera into `video` and calls `onText` with the first QR read; returns a stop. */
async function startScan(
  video: HTMLVideoElement,
  onText: (text: string) => void,
): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment' },
    audio: false,
  });
  let stopped = false;
  const isStopped = (): boolean => stopped;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  };
  video.srcObject = stream;
  await video.play();
  const read = frameReader(video);
  const tick = async (): Promise<void> => {
    if (isStopped()) return;
    const text = await read().catch(() => null);
    if (isStopped()) return;
    if (text !== null) {
      stop();
      onText(text);
      return;
    }
    timer = setTimeout(() => void tick(), SCAN_INTERVAL_MS);
  };
  void tick();
  return stop;
}

/** A labelled text input, with its description paragraph (`aria-describedby`) when given. */
function field(
  id: string,
  label: string,
  value: string,
  onInput: (v: string) => void,
  extra: Obj = {},
  help?: string,
): ComponentChildren {
  const helpId = `${id}-help`;
  return [
    h('p', null, [
      h('label', { for: id }, label),
      ' ',
      h('input', {
        id,
        type: 'text',
        value,
        autocomplete: 'off',
        spellcheck: false,
        onInput: (e: Event) => {
          onInput((e.currentTarget as HTMLInputElement).value);
        },
        ...(help === undefined ? {} : { 'aria-describedby': helpId }),
        ...extra,
      }),
    ]),
    help === undefined ? null : h('p', { id: helpId, class: 'pair-help' }, help),
  ];
}

const TEXT = {
  intro: 'Connect this device to your trip data on GitHub.',
  joinedPaired: 'Join code saved: this device will get live updates from your trip.',
  joinedUnpaired:
    'Join code saved. Next, paste your GitHub token and tap Connect to finish pairing this device.',
  backToApp: 'Back to the app',
  joinNotSaved: 'The join code could not be saved on this device. Try again.',
  // C20-SEC-1: a join code from a link, or one replacing a stored code, waits for a tap.
  joinLink:
    'This link holds a join code for live updates. Save it only if you trust whoever sent the link.',
  joinLinkReplace:
    'This link holds a join code that will replace the one this device has. Save it only if you trust whoever sent the link.',
  joinReplace: 'This join code will replace the one this device has.',
  // SEC-R2-1: the prompt names the relay host the code would use.
  joinRelay: (host: string): string => `Its live updates go through ${host}.`,
  joinNoRelay: 'It names no relay server.',
  // C20-UX4: refusals other than the allowlist's (shown verbatim) in the user's words.
  joinDamaged: 'That join code is incomplete or damaged. Copy the whole code again and paste it.',
  joinVersion: "This app can't read that join code. Update the app, then try again.",
  tokenLabel: 'Token or code',
  // C20-UX1: the field takes a GitHub token, a pairing code or a join code.
  tokenHelp:
    'Paste the token you created on GitHub (it starts with github_pat_). If another device made you a pairing code, or you have a join code for live updates (it starts with trip1:), paste that instead.',
  advanced: 'Advanced: data repo and branch',
  repoHelp: 'The GitHub repository that holds your trip data, as owner/repo.',
  branchHelp: 'The branch the app reads its data bundle from.',
  replace: "This link will replace this device's current pairing.",
  // Review UX1: refusals in the user's words, never core's reason, and distinct from GitHub's 401.
  damagedLink: 'That pairing link is incomplete or damaged. Paste the token instead.',
  notAToken:
    "That doesn't look like a GitHub token. Copy it from GitHub again (it starts with github_pat_).",
  pasteFirst: 'Paste or scan a token first.',
  // Review UX30-1: a token taken with Advanced's fields empty waits for them; say so.
  needRepo: 'Fill in the data repo and branch under Advanced, then tap Connect.',
} as const;

/**
 * The Notifications group's buttons for `status` (C22b-15; C22b round 1, UX-03): "Turn off" when
 * on; "Try again" and "Turn off" after an error (notifications are still switched on then); else
 * "Turn on" (also when blocked: the status says to allow it in browser settings, then tap it).
 */
export function notificationButtons(
  status: DoorbellStatus,
): { label: 'Turn on' | 'Turn off' | 'Try again'; turn: 'on' | 'off' }[] {
  if (status.state === 'on') return [{ label: 'Turn off', turn: 'off' }];
  if (status.state === 'error') {
    return [
      { label: 'Try again', turn: 'on' },
      { label: 'Turn off', turn: 'off' },
    ];
  }
  return [{ label: 'Turn on', turn: 'on' }];
}

/**
 * The Notifications group (C22b-15): the Doorbell's status in words and its buttons: "Turn on",
 * "Turn off", or after an error (notifications are still switched on) "Try again" and "Turn off".
 * Read again whenever `seq` changes (a join code stored).
 */
export function Notifications({
  hooks,
  seq,
  absent,
}: {
  hooks: NonNullable<PairingHooks['notifications']>;
  seq: number;
  /** Shown in the group once the status reads null (no join code's push block); none: no group. */
  absent?: ComponentChildren;
}): ComponentChildren {
  const [status, setStatus] = useState<DoorbellStatus | null>(null);
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    hooks.status().then(
      (next) => {
        if (!live) return;
        setStatus(next);
        setRead(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [seq]);
  if (status === null) {
    if (!read || absent === undefined) return null;
    return h('section', { role: 'group', 'aria-labelledby': 'pair-notifications' }, [
      h('h3', { id: 'pair-notifications' }, 'Notifications'),
      h('p', null, absent),
    ]);
  }
  const cannot = status.state === 'unavailable' || status.state === 'unsupported';
  const press = async (turn: 'on' | 'off'): Promise<void> => {
    setBusy(true);
    try {
      setStatus(await (turn === 'off' ? hooks.disable() : hooks.enable()));
    } catch {
      setStatus({ state: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const buttons = notificationButtons(status).map(({ label, turn }, i) => [
    i === 0 ? null : ' ',
    h(
      'button',
      {
        type: 'button',
        // The one primary action is "Turn on" / "Try again"; "Turn off" is secondary.
        class: turn === 'off' ? 'secondary' : undefined,
        disabled: busy || cannot,
        onClick: () => void press(turn),
      },
      label,
    ),
  ]);
  // Its own section after the pairing steps (C22b round 1, UX-01), still a named group.
  return h('section', { role: 'group', 'aria-labelledby': 'pair-notifications' }, [
    h('h3', { id: 'pair-notifications' }, 'Notifications'),
    h('p', { role: 'status' }, doorbellStatusText(status)),
    h('p', null, buttons),
  ]);
}

/** Whether pasted or scanned `text` is a pairing link, readable or not (`http(s)` with `#/pair/`). */
function looksLikeLink(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return /^https?:$/.test(url.protocol) && url.hash.startsWith(PAIR_LINK_HASH);
  } catch {
    return false;
  }
}

/** A pasted or scanned text that holds a readable pairing link (review SEC-1: R4 applies to it). */
function isLink(text: string): boolean {
  return pairTextFromLink(text.trim()) !== null;
}

function Pairing({ hooks }: { hooks: PairingHooks }): ComponentChildren {
  const [repo, setRepo] = useState(hooks.prefill?.repo ?? '');
  const [bundleBranch, setBundleBranch] = useState(hooks.prefill?.bundleBranch ?? '');
  const [pasted, setPasted] = useState('');
  const [pat, setPat] = useState<PatPayload | null>(null);
  /** Whether the token held came by a pairing link (R4). */
  const [viaLink, setViaLink] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  /** The status line once a join code is stored (C20 H16). */
  const [joined, setJoined] = useState<string | null>(null);
  /** Counts join codes stored here, so the Notifications group reads its status again. */
  const [joinSeq, setJoinSeq] = useState(0);
  /** A decoded join code waiting for the user's confirmation (C20-SEC-1), with its prompt. */
  const [pendingJoin, setPendingJoin] = useState<{
    code: JoinCode;
    prompt: string;
    replaces: boolean;
  } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{ src: GithubSource; users: PairUser[] } | null>(null);
  const [connectingAs, setConnectingAs] = useState<string | null>(null);
  const [advOpen, setAdvOpen] = useState(() => advancedOpen(hooks.prefill));
  const video = useRef<HTMLVideoElement>(null);
  const stopScan = useRef<(() => void) | null>(null);
  /** Whether the user has typed in a field: a late prefill then leaves it alone. */
  const typed = useRef({ repo: false, bundleBranch: false });
  /** The fields and pairing as of this render, for callbacks that outlive it. */
  const latest = useRef({ repo, bundleBranch, paired: hooks.paired === true });
  latest.current = { repo, bundleBranch, paired: hooks.paired === true };
  /** A token taken that did not connect at once: a late prefill may still start it. */
  const awaiting = useRef<{ pat: PatPayload; viaLink: boolean } | null>(null);
  /** Whether a connect is running: a take or connect meanwhile is ignored (review SEC-3). */
  const connecting = useRef(false);

  /** Stores the pairing with `src` (its user chosen); a failure is told without the token. */
  const finishWith = async (p: PatPayload, src: GithubSource): Promise<void> => {
    try {
      await hooks.finish({ src, token: p.token, expires: p.expires });
    } catch {
      setConnectingAs(null);
      setAlert('Pairing could not be saved. Try again.');
    }
  };

  /** Connect: the first fetch; a sole user finishes at once, two or more are asked. */
  const connectWith = async (p: PatPayload, r: string, b: string): Promise<void> => {
    if (connecting.current) return;
    connecting.current = true;
    awaiting.current = null;
    setBusy(true);
    setAlert(null);
    setFound(null);
    try {
      const res = await connectSafely({ repo: r, bundleBranch: b, token: p.token });
      if (!res.ok) {
        setAlert(res.message);
        return;
      }
      const one = soleUser(res.users);
      if (one === null) {
        setFound({ src: res.src, users: res.users });
        return;
      }
      setConnectingAs(one.name);
      await finishWith(p, { ...res.src, user: one.id });
    } finally {
      connecting.current = false;
      setBusy(false);
    }
  };

  // The config can arrive after the screen is up (C16-R10): fill what the user hasn't typed in,
  // close Advanced if they typed in neither field, and connect a token waiting for it.
  const prefillRepo = hooks.prefill?.repo;
  const prefillBranch = hooks.prefill?.bundleBranch;
  useEffect(() => {
    if (prefillRepo === undefined || prefillBranch === undefined) return;
    const t = typed.current;
    const r = t.repo ? latest.current.repo : prefillRepo;
    const b = t.bundleBranch ? latest.current.bundleBranch : prefillBranch;
    if (!t.repo) setRepo(prefillRepo);
    if (!t.bundleBranch) setBundleBranch(prefillBranch);
    if (!t.repo && !t.bundleBranch) {
      setAdvOpen(advancedOpen({ repo: prefillRepo, bundleBranch: prefillBranch }));
    }
    const wait = awaiting.current;
    if (
      wait !== null &&
      autoConnect({
        repo: r,
        bundleBranch: b,
        viaLink: wait.viaLink,
        paired: latest.current.paired,
      })
    ) {
      void connectWith(wait.pat, r, b);
    }
  }, [prefillRepo, prefillBranch]);

  /**
   * A pasted, scanned or linked text: taken (connecting at once when the fields allow it), or
   * refused in the user's words (never core's reason, never the token). `link` is true for a
   * pairing link, whether the shell took it from the URL or it was pasted or scanned (R4).
   * Ignored while a connect is running (review SEC-3).
   */
  const take = (text: string, link: boolean): void => {
    if (connecting.current) return;
    setJoined(null);
    setPendingJoin(null);
    joinTake.current.cancel();
    if (pairingTextKind(text) === 'join-code') {
      void joinTake.current.run(text, link);
      return;
    }
    const res = decodePairingText(text);
    if (!res.ok) {
      awaiting.current = null;
      setPat(null);
      setViaLink(false);
      setAlert(link || looksLikeLink(text) ? TEXT.damagedLink : TEXT.notAToken);
      return;
    }
    setAlert(null);
    setFound(null);
    setPat(res.payload);
    setViaLink(link);
    const { repo: r, bundleBranch: b, paired } = latest.current;
    if (autoConnect({ repo: r, bundleBranch: b, viaLink: link, paired })) {
      void connectWith(res.payload, r, b);
    } else {
      awaiting.current = { pat: res.payload, viaLink: link };
      if (r.trim() === '' || b.trim() === '') {
        setAdvOpen(true);
        setAlert(TEXT.needRepo);
      }
    }
  };

  /** The outcome of the latest join code taken; an earlier take still running is dropped. */
  const applyJoin = useRef<(out: JoinOutcome) => void>(() => undefined);
  applyJoin.current = (out) => {
    if (out.kind === 'refused') setAlert(out.message);
    else if (out.kind === 'confirm') {
      setAlert(null);
      setPendingJoin({ code: out.code, prompt: out.prompt, replaces: out.replaces });
    } else void storeJoin(out.code);
  };
  const joinHooks = useRef(hooks.joinCode);
  joinHooks.current = hooks.joinCode;
  const joinTake = useRef(
    latestOnly(
      (text: string, link: boolean) => joinOutcome(text, link, joinHooks.current),
      (out) => {
        applyJoin.current(out);
      },
    ),
  );

  /** Stores a join code taken or confirmed; the status names the next step (C20-UX3). */
  const storeJoin = async (code: JoinCode): Promise<void> => {
    try {
      await hooks.joinCode?.store(code);
    } catch {
      setAlert(TEXT.joinNotSaved);
      return;
    }
    setAlert(null);
    setJoined(joinedStatus(latest.current.paired));
    setJoinSeq((n) => n + 1);
  };

  const confirmJoin = (): void => {
    if (pendingJoin === null) return;
    setPendingJoin(null);
    void storeJoin(pendingJoin.code);
  };

  // A pairing link the shell took (spec Part B.1): handed over once, held only here.
  const linkSeq = hooks.link?.seq;
  useEffect(() => {
    if (linkSeq === undefined) return;
    const text = hooks.link?.take() ?? null;
    if (text !== null) take(text, true);
  }, [linkSeq]);

  useEffect(() => {
    if (!scanning || video.current === null) return undefined;
    let cancelled = false;
    startScan(video.current, (text) => {
      setScanning(false);
      take(text, isLink(text));
    }).then(
      (stop) => {
        if (cancelled) stop();
        else stopScan.current = stop;
      },
      () => {
        setScanning(false);
        setAlert('The camera could not be opened. Paste the token instead.');
      },
    );
    return () => {
      cancelled = true;
      stopScan.current?.();
      stopScan.current = null;
    };
  }, [scanning]);

  // SEC-2: leaving the route clears a value pasted but not used.
  useEffect(() => {
    const onHash = (): void => {
      if (location.hash !== PAIR_HASH) setPasted('');
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  const onConnect = (): void => {
    const step = connectStep(pat !== null, pasted);
    if (step === 'connect' && pat !== null) void connectWith(pat, repo, bundleBranch);
    else if (step === 'take') {
      // Review UX-1: text pasted but not taken yet goes through the token intake.
      const text = pasted;
      setPasted('');
      take(text, isLink(text));
    } else setAlert(TEXT.pasteFirst);
  };

  const onPick = async (user: string): Promise<void> => {
    if (found === null || pat === null) return;
    setBusy(true);
    try {
      await finishWith(pat, { ...found.src, user });
    } finally {
      setBusy(false);
    }
  };

  /** "Use a different token": drops the token held and shows the paste and scan again. */
  const reset = (): void => {
    awaiting.current = null;
    setPat(null);
    setViaLink(false);
    setPasted('');
    setFound(null);
    setConnectingAs(null);
    setAlert(null);
    setJoined(null);
    setPendingJoin(null);
    joinTake.current.cancel();
  };

  const replacing = pat !== null && viaLink && hooks.paired === true && found === null;

  const action = replacing
    ? [
        h('p', null, TEXT.replace),
        h(
          'p',
          null,
          h('button', { type: 'button', disabled: busy, onClick: onConnect }, 'Replace pairing'),
        ),
      ]
    : // Review UX4: hidden while the R4 prompt offers "Replace pairing" instead.
      h('p', null, h('button', { type: 'button', disabled: busy, onClick: onConnect }, 'Connect'));

  return h('section', { 'aria-labelledby': 'pair-heading' }, [
    h('h2', { id: 'pair-heading' }, 'Pair this device'),
    h('p', null, TEXT.intro),
    alert === null ? null : h('p', { role: 'alert' }, alert),
    joined === null
      ? null
      : h('p', { role: 'status' }, [
          joined,
          // C20-UX3: a paired device's way back from this standalone screen.
          hooks.paired === true ? [' ', h('a', { href: '#/' }, TEXT.backToApp)] : null,
        ]),
    pendingJoin === null
      ? null
      : h('div', { role: 'group', 'aria-label': 'Join code' }, [
          h('p', null, pendingJoin.prompt),
          h('p', null, [
            h(
              'button',
              { type: 'button', onClick: confirmJoin },
              pendingJoin.replaces ? 'Replace join code' : 'Save join code',
            ),
            ' ',
            h(
              'button',
              {
                type: 'button',
                class: 'secondary',
                onClick: () => {
                  setPendingJoin(null);
                },
              },
              "Don't save",
            ),
          ]),
        ]),
    pat === null
      ? [
          // SEC-2: masked, as it holds the token.
          field(
            'pair-token',
            TEXT.tokenLabel,
            pasted,
            setPasted,
            { type: 'password' },
            TEXT.tokenHelp,
          ),
          // Chunk 30 UXP-1: the one primary action, right under the token field.
          action,
          h(
            'p',
            null,
            h(
              'button',
              {
                type: 'button',
                class: 'secondary',
                disabled: scanning,
                onClick: () => {
                  setAlert(null);
                  setScanning(true);
                },
              },
              'Scan a QR code',
            ),
          ),
          scanning
            ? h('video', {
                ref: video,
                class: 'pair-camera',
                'aria-label': 'Camera',
                muted: true,
                playsInline: true,
              })
            : null,
        ]
      : [
          h(
            'p',
            { role: 'status' },
            connectingAs !== null
              ? `Connecting as ${connectingAs}…`
              : busy
                ? 'Connecting…'
                : tokenStatus(pat.expires),
          ),
          action,
          h(
            'p',
            null,
            h(
              'button',
              { type: 'button', class: 'secondary', disabled: busy, onClick: reset },
              'Use a different token',
            ),
          ),
        ],
    h(
      'details',
      {
        open: advOpen,
        onToggle: (e: Event) => {
          setAdvOpen((e.currentTarget as HTMLDetailsElement).open);
        },
      },
      [
        h('summary', null, TEXT.advanced),
        field(
          'pair-repo',
          'Data repo',
          repo,
          (v) => {
            typed.current.repo = true;
            setRepo(v);
          },
          { placeholder: 'owner/repo' },
          TEXT.repoHelp,
        ),
        field(
          'pair-bundle-branch',
          'Bundle branch',
          bundleBranch,
          (v) => {
            typed.current.bundleBranch = true;
            setBundleBranch(v);
          },
          {},
          TEXT.branchHelp,
        ),
      ],
    ),
    found === null || found.users.length < 2
      ? null
      : h('section', { 'aria-labelledby': 'pair-users' }, [
          h('h3', { id: 'pair-users' }, 'Who are you?'),
          h(
            'ul',
            null,
            found.users.map((u) =>
              h(
                'li',
                { key: u.id },
                h(
                  'button',
                  { type: 'button', disabled: busy, onClick: () => void onPick(u.id) },
                  u.name,
                ),
              ),
            ),
          ),
        ]),
    hooks.notifications === undefined
      ? null
      : h(Notifications, { hooks: hooks.notifications, seq: joinSeq }),
  ]);
}

/** The pairing screen's root, or null when framed (it renders nothing of its own then). */
export function pairingVNode(hooks: PairingHooks): ComponentChildren {
  if (isFramed()) return null;
  // header (the h1) then main, as the shell (the page root is a plain div since chunk 25).
  return h('div', null, [
    h('header', null, h('h1', null, 'Trip')),
    h('main', null, h(Pairing, { hooks })),
  ]);
}
