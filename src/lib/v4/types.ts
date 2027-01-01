/**
 * Claw v4.0「桌面级全能 AGI OS」五大支柱前端核心类型契约
 *
 * 严格遵循 TypeScript strict 模式：
 * - 零裸 `any`
 * - 接口不加 `I` 前缀
 * - 枚举统一使用字面量联合类型或 `as const`
 * - 字段默认采用 camelCase，与 Rust `#[serde(rename_all = "camelCase")]` 对齐
 */

import type { ToolApprovalRisk } from '@/types/workstation';

// ============================================================================
// Pillar 1: OS Computer Use & Jarvis Dual-Mode Voice
// ============================================================================

export type DesktopAppPolicyDecision = 'allow' | 'ask' | 'deny';

export type DesktopActionKind =
  | 'click'
  | 'double_click'
  | 'type'
  | 'hotkey'
  | 'scroll'
  | 'focus_app';

export type DesktopUiEngine = 'ax' | 'uia' | 'at-spi' | 'vision-fallback';

export interface DesktopWindowInfo {
  id: string;
  appId: string;
  appName: string;
  title: string;
  pid: number;
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
  blockedSecurityApp?: boolean;
}

export interface DesktopScreenCapture {
  imageDataUrl: string;
  width: number;
  height: number;
  displayId?: string;
  capturedAt: number;
}

export interface DesktopUiNode {
  id: string;
  role: string;
  title: string;
  value?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
  focused?: boolean;
  children?: DesktopUiNode[];
}

export interface DesktopUiTree {
  appId?: string;
  appName: string;
  windowTitle: string;
  engine: DesktopUiEngine;
  nodes: DesktopUiNode[];
  capturedAt: number;
}

export interface DesktopActionInput {
  action: DesktopActionKind;
  appId?: string;
  appName?: string;
  x?: number;
  y?: number;
  text?: string;
  keys?: string[];
  deltaY?: number;
  elementId?: string;
}

export interface DesktopActionResult {
  ok: boolean;
  action: DesktopActionKind;
  targetApp: string;
  message: string;
  blockedReason?: string | null;
  requiresApproval?: boolean;
  logId?: string | null;
  timestamp: number;
}

export interface DesktopAppPolicy {
  appId: string;
  appName: string;
  policy: DesktopAppPolicyDecision;
  locked?: boolean;
  updatedAt: number;
}

export interface DesktopActionLog {
  id: string;
  action: DesktopActionKind;
  appId: string;
  appName: string;
  payloadSummary: string;
  status: 'executed' | 'blocked' | 'denied' | 'error';
  detail?: string | null;
  createdAt: number;
}

export interface DesktopKillSwitchState {
  active: boolean;
  reason?: string | null;
  triggeredAt?: number | null;
}

export type JarvisVoiceMode = 'realtime' | 'vad_pipeline';

export type JarvisVoiceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error'
  | 'stopped';

export interface JarvisVoiceSessionConfig {
  mode: JarvisVoiceMode;
  realtimeEndpoint?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  vadThreshold?: number;
  silenceTimeoutMs?: number;
  language?: string;
}

export interface JarvisVoiceEvent {
  type:
    | 'state_change'
    | 'transcript'
    | 'assistant_text'
    | 'audio_level'
    | 'fallback'
    | 'error';
  state?: JarvisVoiceState;
  mode?: JarvisVoiceMode;
  text?: string;
  level?: number;
  reason?: string;
  timestamp: number;
}

// ============================================================================
// Pillar 2: 7x24 Event Triggers & Zero-Server IM Remote Bridge
// ============================================================================

export type ImPlatform = 'feishu' | 'dingtalk' | 'telegram' | 'discord' | 'wecom';

export type ImConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'backoff_retry'
  | 'stopped'
  | 'error';

export interface ImChannel {
  id: string;
  platform: ImPlatform;
  name: string;
  /** 非敏感/或演示配置字段（真实 Tauri 后端敏感密钥经 AES-256-GCM 加密存储且不回传明文） */
  config: Record<string, string>;
  hasSecrets?: boolean;
  allowedChatIds: string[];
  enabled: boolean;
  status: ImConnectionStatus;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertImChannelInput {
  id?: string;
  platform: ImPlatform;
  name: string;
  config: Record<string, string>;
  allowedChatIds: string[];
  enabled: boolean;
}

export interface ImChannelTestResult {
  ok: boolean;
  platform: ImPlatform;
  latencyMs: number;
  message: string;
  botIdentity?: string | null;
}

export interface SendImMessageInput {
  channelId: string;
  chatId: string;
  text: string;
  title?: string;
  approvalId?: string;
}

export interface SendImMessageResult {
  ok: boolean;
  channelId: string;
  chatId: string;
  messageId?: string | null;
  message: string;
}

export type EventTriggerKind = 'file_watch' | 'web_diff' | 'webhook' | 'cron';

export interface EventTrigger {
  id: string;
  name: string;
  kind: EventTriggerKind;
  config: Record<string, unknown>;
  missionTemplateGoal: string;
  enabled: boolean;
  lastFiredAt: number | null;
  lastHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertEventTriggerInput {
  id?: string;
  name: string;
  kind: EventTriggerKind;
  config: Record<string, unknown>;
  missionTemplateGoal: string;
  enabled: boolean;
}

export interface EventTriggerRunResult {
  triggerId: string;
  changed: boolean;
  fired: boolean;
  newHash?: string | null;
  summary: string;
  timestamp: number;
}

export type ImApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ImApprovalRequest {
  id: string;
  channelId: string;
  chatId: string;
  missionId: string | null;
  toolName: string;
  title: string;
  summary: string;
  risk: ToolApprovalRisk;
  status: ImApprovalStatus;
  idempotencyKey: string;
  resolvedBy?: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

// ============================================================================
// Pillar 3: Remote MCP 2025 + Open Ecosystem Hub + Local Daemon & CLI
// ============================================================================

export type RemoteMcpTransport = 'streamable_http' | 'sse';

export interface RemoteMcpPreset {
  id: string;
  name: string;
  description: string;
  category: string;
  transport: RemoteMcpTransport;
  url: string;
  requiresOAuth: boolean;
  oauthIssuer?: string;
  oauthAuthUrl?: string;
  oauthTokenUrl?: string;
  scopes?: string[];
  docsUrl?: string;
}

export interface RemoteMcpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: RemoteMcpTransport;
  headers?: Record<string, string>;
  bearerToken?: string;
  oauthIssuer?: string;
  oauthClientId?: string;
  oauthScopes?: string[];
}

export interface RemoteMcpConnectResult {
  ok: boolean;
  protocolVersion: string;
  serverName: string;
  transport: RemoteMcpTransport;
  toolCount: number;
  latencyMs: number;
  message: string;
}

export interface RemoteMcpTool {
  serverId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface RemoteMcpCallResult {
  ok: boolean;
  isError: boolean;
  content: string;
  latencyMs?: number;
}

export interface RemoteMcpOAuthStatus {
  serverId: string;
  connected: boolean;
  issuer?: string | null;
  scope?: string | null;
  expiresAt?: number | null;
  updatedAt?: number | null;
}

export interface RemoteMcpOAuthStartInput {
  serverId: string;
  issuer?: string;
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  scopes: string[];
}

export interface RemoteMcpOAuthStartResult {
  serverId: string;
  authUrl: string;
  redirectUri: string;
  state: string;
  connected: boolean;
  message: string;
}

export type EcosystemSourceKind = 'skill' | 'agent' | 'template';

export interface EcosystemSource {
  id: string;
  name: string;
  repoUrl: string;
  branch: string;
  kind: EcosystemSourceKind;
  enabled: boolean;
  updatedAt: number;
}

export interface UpsertEcosystemSourceInput {
  id?: string;
  name: string;
  repoUrl: string;
  branch?: string;
  kind: EcosystemSourceKind;
  enabled?: boolean;
}

export type EcosystemRiskLevel = 'low' | 'medium' | 'high';

export interface EcosystemRiskFinding {
  severity: EcosystemRiskLevel;
  rule: string;
  match: string;
  line: number;
  explanation: string;
}

export interface EcosystemRiskReport {
  level: EcosystemRiskLevel;
  score: number;
  findings: EcosystemRiskFinding[];
  safeToAutoInstall: boolean;
}

export interface EcosystemCatalogItem {
  id: string;
  sourceId: string;
  kind: EcosystemSourceKind;
  name: string;
  description: string;
  author: string;
  version: string;
  path: string;
  rawUrl: string;
  rawContent: string;
  tags: string[];
  riskReport: EcosystemRiskReport;
  installed?: boolean;
}

export type DaemonScope = 'read' | 'chat' | 'mission' | 'admin';

export interface LocalDaemonStatus {
  running: boolean;
  host: string;
  port: number;
  baseUrl: string;
  startedAt: number | null;
  activeTokens: number;
  version: string;
}

export interface DaemonTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: DaemonScope[];
  lastUsedAt: number | null;
  revoked: boolean;
  createdAt: number;
}

export interface CreateDaemonTokenResult {
  record: DaemonTokenRecord;
  plaintextToken: string;
}

// ============================================================================
// Pillar 4: Director 2.0 (Multi-Track NLE + Cast Bible + Lip-Sync)
// ============================================================================

export interface CastProfile {
  id: string;
  name: string;
  roleTag: string;
  promptAnchor: string;
  referenceImages: string[];
  voiceId: string;
  voiceModel: string;
  styleSeed: number;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertCastProfileInput {
  id?: string;
  name: string;
  roleTag: string;
  promptAnchor: string;
  referenceImages: string[];
  voiceId: string;
  voiceModel: string;
  styleSeed?: number;
}

export type NleTrackKind = 'video' | 'broll' | 'voiceover' | 'bgm' | 'caption';

export type NleClipTransition = 'cut' | 'fade' | 'dissolve' | 'wipe';

export interface NleClip {
  id: string;
  trackId: string;
  label: string;
  sourceUrl?: string;
  text?: string;
  castId?: string;
  startSec: number;
  durationSec: number;
  trimStartSec?: number;
  trimEndSec?: number;
  speed: number;
  volume: number;
  transition?: NleClipTransition;
  pipX?: number;
  pipY?: number;
  pipScale?: number;
}

export interface NleTrack {
  id: string;
  kind: NleTrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  volume: number;
  clips: NleClip[];
}

export type NleCaptionPreset = 'glow' | 'box' | 'karaoke' | 'minimal';

export interface NleCaptionStyle {
  preset: NleCaptionPreset;
  fontFamily: string;
  fontSize: number;
  textColor: string;
  highlightColor: string;
  backgroundColor: string;
  outlineColor: string;
  yPercent: number;
  bold: boolean;
}

export interface NleCaptionFrame {
  clipId: string;
  startSec: number;
  endSec: number;
  text: string;
  pngDataUrl: string;
  width: number;
  height: number;
}

export interface NleTimeline {
  id: string;
  storyboardId: string;
  tracks: NleTrack[];
  bgmUrl: string | null;
  bgmVolume: number;
  duckingEnabled: boolean;
  captionStyle: NleCaptionStyle;
  exportPath: string | null;
  updatedAt: number;
}

export interface NleRenderInput {
  timeline: NleTimeline;
  captionFrames?: NleCaptionFrame[];
  outputFileName?: string;
  width?: number;
  height?: number;
  fps?: number;
}

export interface NleRenderResult {
  ok: boolean;
  exportPath: string;
  durationSec: number;
  subtitleMode: 'png_overlay' | 'mov_text' | 'srt_sidecar';
  warnings: string[];
  ffmpegCommandPreview?: string;
}

export type LipSyncProvider = 'kling' | 'wan' | 'omnihuman' | 'custom';

export interface LipSyncJobInput {
  provider: LipSyncProvider;
  endpointUrl?: string;
  castId?: string;
  portraitUrl: string;
  audioUrl: string;
  prompt?: string;
}

export interface LipSyncJobResult {
  jobId: string;
  provider: LipSyncProvider;
  status: 'queued' | 'running' | 'completed' | 'failed';
  outputVideoUrl?: string | null;
  message: string;
  createdAt: number;
}

// ============================================================================
// Pillar 5: Superbrain (Git Worktree Sandbox + SQLite GraphRAG + Eval Lab)
// ============================================================================

export type WorktreeStatus = 'active' | 'merged' | 'cleaned' | 'conflict';

export interface MissionWorktree {
  id: string;
  missionId: string;
  nodeId: string;
  repoRoot: string;
  branchName: string;
  worktreePath: string;
  status: WorktreeStatus;
  createdAt: number;
}

export interface WorktreeChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface WorktreeDiffResult {
  worktreeId: string;
  branchName: string;
  changedFiles: WorktreeChangedFile[];
  diffText: string;
  hasConflicts: boolean;
}

export interface WorktreeMergeResult {
  worktreeId: string;
  merged: boolean;
  commitHash?: string | null;
  conflictFiles: string[];
  message: string;
}

export type KbEntityType =
  | 'person'
  | 'org'
  | 'concept'
  | 'tech'
  | 'file'
  | 'api'
  | 'other';

export interface KbEntity {
  id: string;
  kbId: string;
  name: string;
  entityType: KbEntityType;
  summary: string;
  chunkIds: string[];
}

export interface KbRelation {
  id: string;
  kbId: string;
  sourceId: string;
  targetId: string;
  relation: string;
  weight: number;
  evidenceChunkId: string;
}

export interface KbGraphSnapshot {
  kbId: string;
  entities: KbEntity[];
  relations: KbRelation[];
  embeddedChunkCount: number;
  totalChunkCount: number;
}

export interface KbHybridGraphHit {
  chunkId: string;
  kbId: string;
  documentId: string;
  documentTitle: string;
  sourcePath: string;
  content: string;
  ftsScore: number;
  vectorScore: number;
  graphScore: number;
  combinedScore: number;
  matchedEntities: string[];
}

export interface KbIndexEmbeddingsInput {
  kbId: string;
  model?: string;
  endpointUrl?: string;
  apiKey?: string;
  ollamaBaseUrl?: string;
}

export interface KbIndexEmbeddingsResult {
  kbId: string;
  model: string;
  dims: number;
  indexedChunks: number;
  skippedChunks: number;
  message: string;
}

export interface KbExtractGraphResult {
  kbId: string;
  entityCount: number;
  relationCount: number;
  processedChunks: number;
  message: string;
}

export interface MissionEvalRubric {
  accuracy: number;
  completeness: number;
  groundedness: number;
  efficiency: number;
  notes?: string;
}

export interface MissionEvalRun {
  id: string;
  missionId: string;
  baselineNodeId: string;
  variantLabel: string;
  model: string;
  promptOverride: string;
  outputMarkdown: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  costUsd: number;
  score: number;
  rubric: MissionEvalRubric;
  createdAt: number;
}

export interface MissionEvalVariantConfig {
  label: string;
  model: string;
  promptOverride?: string;
}

export interface MissionEvalMatrixSummary {
  runs: MissionEvalRun[];
  bestScoreRunId: string | null;
  paretoFrontierIds: string[];
  avgLatencyMs: number;
  totalCostUsd: number;
}
