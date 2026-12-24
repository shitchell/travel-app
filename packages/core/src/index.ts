/** Package identity for `@trip/core`. */
export const packageName = '@trip/core';

export {
  AllowlistError,
  GITHUB_API_ORIGIN,
  allowlistAdmits,
  buildAllowlist,
  hostNotAllowed,
  toOrigin,
} from './allowlist.js';
export type { AllowlistConfig, AllowlistEntry, PluginDescriptor } from './allowlist.js';
export {
  BUNDLE_FAIL_BYTES,
  BUNDLE_WARN_BYTES,
  assembleBundle,
  bundleBudget,
  bundleOrderKey,
  bundleVersion,
  checkBundleOrdering,
  compareBundles,
  rebaseWatermark,
  sha256Hex,
} from './bundle.js';
export type {
  AssembleBundleInput,
  AssembledBundle,
  Bundle,
  BundleBudget,
  BundleCandidate,
  BundleOrderKey,
  BundleOrderingCheck,
  BundleOverlay,
  BundleTail,
} from './bundle.js';
export {
  activeTripIds,
  checkinCandidates,
  detect,
  distanceM,
  dontAskIntent,
  duration,
  initialDetectState,
  timeMatch,
  tripDay,
  visitIntents,
  visitedOnTripDay,
} from './checkin.js';
export type {
  CheckinCandidate,
  DetectContext,
  DetectState,
  Fix,
  Geo,
  LatLon,
  VisitInput,
} from './checkin.js';
export {
  DEFAULT_TOPIC_ROOT,
  JOIN_CODE_PREFIX,
  checkJoinCodeHosts,
  decodeJoinCode,
  encodeJoinCode,
  roomTopics,
} from './join-code.js';
export type {
  JoinCode,
  JoinCodeDecoded,
  JoinCodeHostCheck,
  JoinCodePush,
  JoinCodeRelay,
  JoinCodeSource,
} from './join-code.js';
export { OP_STEP, WIRE_OVERHEAD, padPayload, paddedSize, unpadPayload } from './padding.js';
export {
  PUSH_BODY_MAX_BYTES,
  PUSH_CIPHERTEXT_MAX_BYTES,
  PUSH_KINDS,
  PUSH_PAD_DEFAULT,
  PUSH_QUEUE_MAX_ITEMS,
  PUSH_RECORD_SIZE,
  PUSH_SENDER_ROUTES,
  PUSH_SUBSCRIPTIONS_MAX_PER_TOKEN,
  PUSH_TOKEN_MIN_LENGTH,
  callPushSender,
  decodeClockRequest,
  decodeNotifyRequest,
  decodeNotifyResponse,
  decodeQueueItemRequest,
  decodeQueueReplaceRequest,
  decodeSubscribeRequest,
  decodeSubscribeResponse,
  decodeTokenRequest,
  decodeVersionResponse,
  decodePushMessage,
  encodePushMessage,
  encryptPushMessage,
  isOccurrenceId,
  isPushPublicKey,
  isUtcInstant,
  matchPushRoute,
  pushRouteUrl,
  pushSubscriptionId,
  vapidAuthorization,
  vapidPublicKey,
} from './push-sender.js';
export type {
  PushCallFailureKind,
  PushCallOptions,
  PushCallResult,
  PushClockRequest,
  PushCredentialKind,
  PushDecoded,
  PushFetch,
  PushKind,
  PushMessage,
  SealedPushMessage,
  PushNotifyRequest,
  PushNotifyResponse,
  PushQueueItemRequest,
  PushQueueReplaceItem,
  PushQueueReplaceRequest,
  PushRoute,
  PushRouteMatch,
  PushRouteName,
  PushRouteReply,
  PushSubscribeRequest,
  PushSubscribeResponse,
  PushSubscription,
  PushTokenRequest,
  PushVersionResponse,
} from './push-sender.js';
export { decryptPayload, encryptPayload, openPayload, sealPayload } from './room-crypto.js';
export { ChannelInbox, FakeBroker, FakeTransport, TRANSPORT_CHANNELS } from './transport.js';
export type { Transport, TransportChannel, TransportHandler } from './transport.js';
export {
  EPHEMERAL_CLIENT_ID_MARK,
  MAX_PACKET_BYTES,
  MQTT_HEADER_SLACK_BYTES,
  MqttTransport,
  SESSION_EXPIRY_SECONDS,
  mqttClientId,
} from './mqtt-transport.js';
export type { MqttClientLike, MqttConnect, MqttTransportOptions } from './mqtt-transport.js';
export { CEL_TABLE, CelTrip, createEvaluator } from './cel.js';
export type { CelHost, CelScope, CheckResult, Evaluator } from './cel.js';
export { findCelFindings } from './cel-check.js';
export { lintSchemaDialect } from './dialect.js';
export type { DialectFinding } from './dialect.js';
export { FORMAT_NAMES } from './formats.js';
export type { FormatName } from './formats.js';
export { appendLinesWithRetry } from './github-put.js';
export type { AppendLinesOptions, AppendLinesResult, GitHubFileState } from './github-put.js';
export { checkImportResult, importOpFiles, importPathProblem, stampImportOps } from './import.js';
export type {
  ImportAdapter,
  ImportContext,
  ImportInput,
  ImportOpIntent,
  ImportResult,
} from './import.js';
export { REGISTERED_X_KEYWORDS } from './keywords.js';
export { SCHEMA_VERSION, load, newerSchemaRefusal } from './loader.js';
export type {
  Layer,
  LoadFail,
  LoadOk,
  LoadOptions,
  LoadResult,
  Manifest,
  Mount,
  Refusal,
  Registration,
  Root,
} from './loader.js';
export {
  MergeError,
  expandPresets,
  identityFor,
  merge,
  mergeLayers,
  registerMergeOp,
  resolvePresets,
} from './merge.js';
export type {
  IdentityLookup,
  IdentitySource,
  ListPath,
  MergeNotice,
  MergeOp,
  MergeOpContext,
  MergeOptions,
} from './merge.js';
export {
  foldFiles,
  foldOps,
  foldedThrough,
  importerDevices,
  isRetired,
  readGeneration,
} from './fold.js';
export type {
  BundleView,
  ClockEntry,
  ClockFile,
  FoldDiagnostics,
  FoldFilesInput,
  FoldFilesResult,
  FoldOpsOptions,
  FoldState,
  OpOutcome,
  QuarantineFile,
  WatermarkFile,
} from './fold.js';
export {
  CLOCK_SKEW_BOUND_MS,
  compareHlc,
  formatHlc,
  hlcObserve,
  hlcTick,
  parseHlc,
} from './hlc.js';
export type { Hlc } from './hlc.js';
export { EDITABLE_FIELDS, locate, locateOp, opRefusal } from './registry.js';
export type { FieldRegistration, FieldType, Op, OpPlace, QuarantineReason } from './registry.js';
export { findDanglingRefs } from './refs.js';
export { layoutInstances, resolveLayout, validateLayout } from './layout.js';
export type {
  LayoutInstance,
  LayoutLevel,
  LayoutNotice,
  LayoutProblem,
  ResolveLayoutInput,
  ResolvedLayout,
} from './layout.js';
export { loadPlugins } from './plugins.js';
export type {
  Plugin,
  PluginApi,
  PluginHost,
  PluginWarning,
  WidgetEntry,
  WidgetSpec,
} from './plugins.js';
export {
  LAYERS,
  LEVELS,
  PARAM_COLLECTIONS,
  PARAM_FIELDS,
  STALE_SETTING_FIELD,
  PARAM_SECTION,
  PROFILES_KEY,
  SettingsError,
  buildSettingsStack,
  createSettingsRegistry,
  isIanaZone,
  isThemeProfile,
  paramDefault,
  paramFragments,
  paramSettings,
  paramValues,
  profileChain,
  resolveSetting,
  resolvedSettings,
  settingsFields,
  themeProfileKeyWarnings,
  validateSettingsChange,
  withParamSettings,
} from './settings.js';
export type {
  LayerName,
  Level,
  ParamKind,
  ProfileRecord,
  ResolvedSetting,
  SettingDeclaration,
  SettingFormat,
  SettingType,
  SettingsErrorCode,
  SettingsProblem,
  SettingsRegistry,
  SettingsStack,
  SettingsStackInput,
  SettingsWarning,
  StackLayer,
  StackQualifiers,
} from './settings.js';
export {
  PAT_PAYLOAD_PREFIX,
  PAT_TOKEN_MAX_LENGTH,
  PAT_TOKEN_RULE,
  decodePatPayload,
  encodePatPayload,
  isPatExpiryDate,
  isPatToken,
} from './pat-payload.js';
export type { PatPayload, PatPayloadDecoded } from './pat-payload.js';
export {
  PAIR_LINK_APP_RULE,
  PAIR_LINK_FRAGMENT,
  decodePairingText,
  isPairLinkAppUrl,
  pairLink,
  pairTextFromLink,
} from './pair-link.js';
export { checkTokenUse, generateTokensCss, tokenDeclarations } from './tokens.js';
export type { TokenDeclaration, TokenProblem } from './tokens.js';
export { isUlid, nextUlid, ulidTime } from './ulid.js';
export { checkRepeat, untilAfterEnd } from './repeat.js';
export { checkSeries, occurrences, staleTicks } from './occurrences.js';
export type { Occurrence, SeriesCheck, StaleTick } from './occurrences.js';
export {
  BUILTIN_RELATION_TYPES,
  findResolveFindings,
  resolveTrip,
  resolveTrips,
  tripEvaluator,
  tripTimeContext,
} from './resolve.js';
export type {
  Excluded,
  LoadoutEntry,
  OneOfPick,
  RelationType,
  RequirementState,
  ResolveInput,
  ResolvedTask,
  ResolvedTrip,
  TaskOff,
} from './resolve.js';
export type { Via } from './resolve-loadout.js';
export {
  createSource,
  memorySource,
  parserFor,
  registerParser,
  registerSource,
} from './sources.js';
export type {
  Parser,
  ReadResult,
  Source,
  SourceCaps,
  SourceEntry,
  SourceFactory,
} from './sources.js';
export {
  LocalDate,
  LocalDateTime,
  TimeError,
  daysAfter,
  daysBefore,
  describeTime,
  isCalendarDate,
  localDateAt,
  toInstant,
  utcMs,
  wallToInstant,
} from './time.js';
export type { ResolvedTime, TimeValue } from './time.js';
export {
  SETTINGS_SCHEMA,
  createAjv,
  lintSchemas,
  settingsFindings,
  settingsLevel,
  validateDocuments,
} from './validator.js';
export { evaluateView, loadoutRows, viewSources } from './views.js';
export {
  DEFAULT_PREP_HORIZON_DAYS,
  ROW_SOURCE_TIME_FIELDS,
  captureOptional,
  taskRelevantTrips,
  thingsToDoRows,
} from './things-to-do.js';
export type { CapturePlan, ThingRow, ThingsToDoOptions } from './things-to-do.js';
export type {
  LoadoutRow,
  TimeField,
  ViewError,
  ViewErrorCode,
  ViewInput,
  ViewResult,
  ViewRow,
  ViewSection,
} from './views.js';
export type {
  Check,
  CreateAjvOptions,
  DataDocument,
  Finding,
  Findings,
  SchemaFile,
  ValidateDocumentsOptions,
} from './validator.js';
export {
  isUnder,
  readTime,
  resolveDue,
  resolvedLocation,
  tripLocationIds,
  zoneFor,
} from './zones.js';
export type { Owner, TimeContext } from './zones.js';
export {
  CONTRAST_MIN,
  DEFAULT_DENSITY,
  DEFAULT_SCHEME,
  contrastProblems,
  contrastRatio,
  resolveTheme,
  themeProfileWarnings,
  themeValue,
} from './theme.js';
export type {
  ContrastProblem,
  ResolveThemeInput,
  ResolvedTheme,
  ThemeMode,
  ThemeSource,
  ThemeWarning,
} from './theme.js';
export {
  alldayMinutes,
  dueReminders,
  remindTarget,
  reminderTime,
  settingNumber,
} from './reminders.js';
export type {
  DueReminder,
  DueRemindersOptions,
  RemindTarget,
  ReminderKind,
  ReminderState,
} from './reminders.js';
export { icsDuration, toICS } from './ics.js';
export type { IcsItemKind, ToIcsOptions } from './ics.js';
export {
  SEALED_HORIZON_MS,
  SEALED_PAD_TO,
  diffSealedQueue,
  digestInstants,
  planSealedQueue,
  sealedOccurrenceId,
  sealedQueueSize,
  syncedQueueOf,
} from './sealed-queue.js';
export type {
  PlanSealedQueueOptions,
  SealedItem,
  SealedQueueDiff,
  SyncedQueue,
} from './sealed-queue.js';
