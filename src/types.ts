export type ModalityId = 'text' | 'image' | 'video' | 'file' | 'presentation' | 'audio';

export type ProviderTier = 'permanent' | 'credits' | 'trial';

export type ProviderApiStyle = 'gemini' | 'openai' | 'cloudflare' | 'cohere' | 'huggingface';

export interface ProviderModelInfo {
  id: string;
  label: string;
  modality: string;
  note: string;
}

export interface ApiProvider {
  id: string;
  name: string;
  shortName: string;
  tier: ProviderTier;
  tierLabel: string;
  requiresCard: boolean;
  apiStyle: ProviderApiStyle;
  baseUrl: string;
  envVar: string;
  signupUrl: string;
  signupHost: string;
  defaultConnected: boolean;
  speedClass: 'ultra' | 'fast' | 'standard';
  speedLabel: string;
  limitsSummary: string;
  contextWindow: string;
  strength: string;
  caveat: string;
  inputModalities: ModalityId[];
  outputModalities: ModalityId[];
  models: ProviderModelInfo[];
}

export interface ModalitySpec {
  id: ModalityId;
  direction: 'input' | 'output';
  title: string;
  formats: string;
  freeStatus: 'full' | 'partial' | 'limited';
  freeStatusLabel: string;
  primaryEngine: string;
  fallbackEngine: string;
  pythonLibrary: string;
  telegramMethod: string;
  pipelineSummary: string;
  practicalNote: string;
  steps: string[];
}

export type ConsensusMode = 'fast' | 'debate' | 'strict';

export interface CouncilMemberSpec {
  id: 'analyst' | 'critic' | 'architect' | 'creative';
  name: string;
  roleTitle: string;
  modelId: string;
  description: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium';
}

export interface CouncilAttachment {
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'audio' | 'video' | 'document' | 'text';
  base64Data?: string;
  textContent?: string;
  previewUrl?: string;
}

export interface MemberResponse {
  id: string;
  name: string;
  roleTitle: string;
  modelId: string;
  status: 'ok' | 'error';
  content: string;
  critique?: string;
  latencyMs: number;
  error?: string;
}

export interface ConsensusVerdict {
  consensusTitle: string;
  agreementLevel: 'высокое' | 'среднее' | 'низкое';
  finalAnswer: string;
  sharedPoints: string[];
  resolvedConflicts: Array<{ topic: string; resolution: string }>;
  nextActions: string[];
}

export interface CouncilRunResult {
  id: string;
  timestamp: string;
  prompt: string;
  mode: ConsensusMode;
  attachmentName?: string;
  members: MemberResponse[];
  verdict: ConsensusVerdict;
  totalLatencyMs: number;
  judgeModelId: string;
}

export interface BotConfig {
  botName: string;
  connectedProviderIds: string[];
  enabledInputs: ModalityId[];
  enabledOutputs: ModalityId[];
  consensusMode: ConsensusMode;
  enableVoiceFallback: boolean;
  maxParallelModels: number;
  judgeProviderId: string;
}

export interface GeneratedFile {
  filename: string;
  language: 'python' | 'text' | 'env' | 'markdown';
  description: string;
  content: string;
}

export interface BotSecretStatus {
  customGemini: boolean;
  systemGemini: boolean;
  geminiActive: boolean;
  groq: boolean;
  mistral: boolean;
  nvidia: boolean;
  openrouter?: boolean;
  telegramToken: boolean;
  webhookSecret: boolean;
  activeProviders: string[];
  activeModels: Array<{ provider: string; model: string; roleHint: string; discovered?: boolean }>;
  totalActiveModels: number;
  discoveredTotal?: number;
  healthyModelCount?: number;
  cooldownCount?: number;
  autoRotationEnabled?: boolean;
}

export interface SilentModelDraft {
  id: string;
  provider: string;
  model: string;
  ok: boolean;
  text: string;
  latencyMs: number;
  error?: string;
  cooldownApplied?: boolean;
}

export interface SilentCouncilResult {
  finalAnswer: string;
  critiqueSummary: string;
  drafts: SilentModelDraft[];
  participants: string[];
  modelsUsed: string[];
  judgeUsed: string;
  totalLatencyMs: number;
  poolSize?: number;
  autoSwitchedModels?: string[];
}

export type NavView = 'council' | 'providers' | 'router' | 'builder';
