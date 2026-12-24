export type RuleKind = 'group' | 'all-group' | 'direct' | 'sender' | 'all-direct' | 'at-me'
export type SessionMode = 'continuous' | 'topic' | 'single'
export type MatchMode = 'prefix' | 'contains' | 'regex'
export type Rule = {
  id: string; name: string; enabled: boolean; kind: RuleKind
  targets: string[]; bot: string; prefix: string; allowedSenders: string
  mode: 'review' | 'auto' | 'exec'; sessionMode: SessionMode; matchMode: MatchMode; replyPrompt: string
  targetChatId?: string; expiresAt?: string
}
export type RuleListItem = Rule & { listenerStatus: string }
export type ListRulesResult = { running: boolean; profile: string; rules: RuleListItem[] }
export type UpsertRuleInput = { rule: Partial<Rule> & { id: string }; labels?: Record<string, string>; autoStart?: boolean }
export type UpsertRuleResult = {
  ok: true; action: 'created' | 'updated'; rule: Rule
  running: boolean; listeners: Record<string, string>; notice: string
}
export type RemoveRuleInput = { id: string }
export type RemoveRuleResult = {
  ok: true; removed: boolean; remainingCount: number
  running: boolean; listeners: Record<string, string>
}
export type MediaRef = {
  mediaId: string; messageId: string; conversationId: string; label?: string
}
export type Config = {
  profile: string; dwsPath: string; orcaPath: string
  timeoutSeconds: number; rules: Rule[]; labels?: Record<string, string>
  notifyReview?: boolean; notifyAlerts?: boolean; autoStart?: boolean
  autoCooldownSeconds?: number; autoDailyLimit?: number; autoAckReaction?: boolean
}
export type Job = {
  id: string; ruleId: string; ruleName: string; bot: string; profile: string
  conversation: string; sender: string; message: string; question: string
  answer: string; status: string; createdAt: string; historyTrimmed?: boolean
  simulated?: boolean; senderName?: string; conversationName?: string; hasSession?: boolean
  sessionMapped?: boolean; sessionChat?: string; error?: string; errorStage?: string
  auto?: boolean; autoHeld?: 'cooldown' | 'daily-limit'; execOnly?: boolean; manualTrigger?: boolean
  sourceMessageIds?: string[]; mediaRefs?: MediaRef[]
  mediaFiles?: string[]; mediaErrors?: string[]
  requestId?: string; manualInterjection?: boolean; reviewNote?: string
  issueKeys?: string[]; quotedMessageId?: string; quotedText?: string; replyMessageId?: string
}
export type JobCounts = {
  review: number; unknown: number; active: number; total: number
}
export type GroupOption = {
  id: string; name: string; memberCount?: number; lastMessageAt?: string
}
export type PersonOption = {
  id: string; name: string; detail?: string
  source?: 'friend' | 'company' | 'group' | 'recent'
}
export type ProfileOption = {
  value: string; label: string; status?: string; expiresAt?: string; refreshExpAt?: string
  auth?: 'expired' | 'expiring'; authMessage?: string
}
export type DiagnosticEntry = {
  id?: string; at: string; conversation: string; sender?: string; senderName?: string
  conversationName?: string; ruleName?: string; suggestedRuleId?: string; triggerable?: boolean
  reason: string; preview?: string; messageId?: string
}
export type InspectResult = {
  profiles: ProfileOption[]
  bots: string[]
  groups: GroupOption[]
  people: PersonOption[]
  issues?: string[]
  partial?: boolean
}
export type Snapshot = {
  config: Config; jobs: Job[]; counts: JobCounts
  running: boolean; listeners: Record<string, string>; notice: string
  autoUsageToday?: number
  diagnostics?: DiagnosticEntry[]
}
declare module 'orca' {
  interface PluginRequests {
    'bridge.navigation': { output: string | null }
    'bridge.state': { output: Snapshot }
    'bridge.stageDraft': {
      input: { config: Config; base: Config; dirty: boolean; selected: string }
      output: null
    }
    'bridge.readDraft': { output: { config: Config; base: Config; dirty: boolean; selected: string } | null }
    'bridge.jobs': {
      input: { exclude?: string[]; status?: string; query?: string }
      output: { jobs: Job[]; total: number; hasMore: boolean }
    }
    'bridge.save': { input: Config; output: Snapshot }
    'bridge.start': { output: Snapshot }
    'bridge.stop': { output: Snapshot }
    'bridge.approve': { input: { id: string; answer: string }; output: Snapshot }
    'bridge.reject': { input: { id: string }; output: Snapshot }
    'bridge.rejectAll': { input: { status?: 'review' }; output: Snapshot }
    'bridge.cancelJob': { input: { id: string }; output: Snapshot }
    'bridge.retryJob': { input: { id: string }; output: Snapshot }
    'bridge.syncResult': { input: { id: string }; output: Snapshot }
    'bridge.openChat': { input: { jobId: string }; output: Snapshot }
    'bridge.clearHistory': { input?: { confirm?: boolean }; output: Snapshot }
    'bridge.resetSession': { input: { jobId?: string; all?: boolean }; output: Snapshot }
    'bridge.dismissUnknown': { input?: { id?: string }; output: Snapshot }
    'bridge.inspect': {
      input?: { profile?: string; fast?: boolean; refresh?: boolean }
      output: InspectResult
    }
    'bridge.searchGroups': {
      input: { profile?: string; query: string }
      output: { groups: GroupOption[]; issues?: string[] }
    }
    'bridge.searchUsers': {
      input: { profile?: string; query: string }
      output: { people: PersonOption[]; issues?: string[] }
    }
    'bridge.listMembers': {
      input: { profile?: string; groupId: string }
      output: { people: PersonOption[]; issues?: string[] }
    }
    'bridge.simulate': { input: { ruleId?: string; content: string }; output: Snapshot }
    'bridge.triggerDiagnostic': { input: { id: string; ruleId: string }; output: Snapshot }
    'bridge.listRules': { output: ListRulesResult }
    'bridge.upsertRule': { input: UpsertRuleInput; output: UpsertRuleResult }
    'bridge.removeRule': { input: RemoveRuleInput; output: RemoveRuleResult }
  }
  interface PluginPanelEvents { 'bridge.changed': Snapshot; 'bridge.navigate': { tab: string } }
}
