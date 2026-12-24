import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const AI_REPLY_PREFIX = '【AI助手回复，非本人】'
export const MAX_MESSAGE_CHARS = 16000
export const MAX_REPLY_PROMPT_CHARS = 1000
export const MAX_CONFIG_BYTES = 200000
export const MAX_RULES = 20
export const MAX_TARGET_CHAT_ID = 128
export const MAX_TARGETS = 20
export const MAX_ALLOWED_SENDERS = 100
export const MAX_LISTENER_SCOPES = 20
export const MAX_LABELS = 1000
export const MAX_DISCOVERY_OPTIONS = 500
export const MAX_PREFIXES = 20
export const MAX_DIAGNOSTICS = 50
export const MAX_DIAGNOSTIC_CONTENT_CHARS = MAX_MESSAGE_CHARS
export const MAX_DIAGNOSTIC_PAYLOAD_BYTES = 128 * 1024
export const MAX_DIAGNOSTIC_PAYLOADS_BYTES = 512 * 1024
export const RULE_KINDS = ['group', 'all-group', 'direct', 'sender', 'all-direct', 'at-me']
export const SESSION_MODES = ['continuous', 'topic', 'single']
export const REPLY_MODES = ['review', 'auto', 'exec']
export const MATCH_MODES = ['prefix', 'contains', 'regex']

const REGEX_LITERAL_RE = /^\/([\s\S]+)\/([a-z]*)$/
const ALLOWED_REGEX_FLAGS = /^[imsu]*$/
const CHAR_CLASS_RE = /\[(?:\\.|[^\]\\])*\]/g
const NESTED_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/

function hasNestedQuantifier(pattern) {
  return NESTED_QUANTIFIER_RE.test(pattern.replace(CHAR_CLASS_RE, '[]'))
}

export function parseTriggerRegex(raw) {
  const source = typeof raw === 'string' ? raw.trim() : ''
  if (!source) return { regex: null, error: '' }
  let pattern = source
  let flags = 'i'
  const literal = source.match(REGEX_LITERAL_RE)
  if (literal) {
    pattern = literal[1]
    const rawFlags = literal[2]
    if (!ALLOWED_REGEX_FLAGS.test(rawFlags)) {
      return { regex: null, error: '正则仅支持 i / m / s / u 标志（不要使用 g / y）' }
    }
    flags = [...new Set(rawFlags.split(''))].join('')
  }
  if (hasNestedQuantifier(pattern)) {
    return { regex: null, error: '正则表达式包含嵌套量词，存在回溯性能风险，请简化表达式' }
  }
  let regex
  try {
    regex = new RegExp(pattern, flags)
  } catch {
    return { regex: null, error: '正则表达式语法无效' }
  }
  if (regex.test('')) {
    return { regex: null, error: '正则表达式不能匹配空字符串' }
  }
  return { regex, error: '' }
}
export const AGGREGATION = {
  lookbackMs: 60000,
  lookbackMaxMessages: 5,
  debounceMs: 10000,
  maxWaitMs: 30000,
  bareTriggerWaitMs: 120000,
  bufferTtlMs: 120000,
  maxBufferMessages: 12
}
export const AUTO_COOLDOWN_MAX_SECONDS = 86400
export const AUTO_DAILY_LIMIT_MAX = 10000
export const RECONNECT_DELAYS_MS = [3000, 10000, 30000, 60000]
export const MAX_RECONNECT_FAILURES = 5
export const LOW_FREQUENCY_RETRY_MS = 300000
export const SLEEP_WAKE_TICK_MS = 30000
export const SLEEP_WAKE_GAP_MS = 90000
export const AUTH_EXPIRY_WARNING_DAYS = 3

export const REJECTION_REASON_LABELS = {
  'ai-tag': 'AI 回复标记（防循环）',
  whitelist: '不在发送人白名单',
  prefix: '未匹配触发前缀/触发词',
  scope: '会话或发送人不在监听范围',
  type: '事件类型不匹配',
  invalid: '事件字段不完整',
  disabled: '规则已停用',
  duplicate: '重复消息，已去重',
  resent: '与处理中或刚回复的任务重复，已忽略',
  'unknown-session': '该会话有待确认任务',
  'queue-full': '待处理任务已满',
  cooldown: '自动回复冷却中，已转为待审核',
  'daily-limit': '已达每日自动发送上限，已转为待审核'
}

export function reconnectDelayMs(failures) {
  const index = Math.max(0, Math.min(RECONNECT_DELAYS_MS.length - 1, Number(failures || 1) - 1))
  return RECONNECT_DELAYS_MS[index]
}

export function isSleepWakeGap(previousAt, currentAt, gapMs = SLEEP_WAKE_GAP_MS) {
  if (!Number.isFinite(previousAt) || !Number.isFinite(currentAt) || !Number.isFinite(gapMs)) return false
  return currentAt - previousAt > gapMs
}

export function parsePrefixes(value) {
  if (typeof value !== 'string') return []
  const seen = new Set()
  const output = []
  for (const part of value.split(/[,，、;；]+/)) {
    const trigger = part.trim()
    if (!trigger) continue
    const key = trigger.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    output.push(trigger)
  }
  return output
}

export const defaults = {
  profile: '', dwsPath: 'dws', orcaPath: 'orca', timeoutSeconds: 600, rules: [],
  notifyReview: true, notifyAlerts: true, autoStart: false,
  autoCooldownSeconds: 0, autoDailyLimit: 0, autoAckReaction: true
}

export function parseIdList(value, maxItems = MAX_TARGETS) {
  const values = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[,，、\r\n]+/) : [])
  const seen = new Set()
  const output = []
  for (const valueItem of values) {
    if (typeof valueItem !== 'string') continue
    const id = valueItem.trim()
    if (!id) continue
    if (id.length > 512 || /[\0\r\n\s]/.test(id)) throw new Error('目标 ID 格式错误')
    if (seen.has(id)) continue
    seen.add(id)
    output.push(id)
    if (output.length > maxItems) throw new Error(`目标数量不能超过 ${maxItems} 个`)
  }
  return output
}

function ruleTargets(rule) {
  if (Array.isArray(rule?.targets)) return rule.targets.filter(value => typeof value === 'string')
  if (typeof rule?.target === 'string') return parseIdList(rule.target, MAX_TARGETS)
  return []
}

function ruleAllowedSenders(rule) {
  if (Array.isArray(rule?.allowedSenders)) return parseIdList(rule.allowedSenders, MAX_ALLOWED_SENDERS)
  if (typeof rule?.allowedSenders === 'string') return parseIdList(rule.allowedSenders, MAX_ALLOWED_SENDERS)
  return []
}

export function migrateLegacyConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults
  const rules = Array.isArray(input.rules)
    ? input.rules.map(rule => {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return rule
      const targets = ruleTargets(rule)
      let kind = rule.kind
      if (rule.enabled === true && kind === 'group' && !targets.length) kind = 'all-group'
      if (rule.enabled === true && kind === 'sender' && !targets.length) kind = 'all-direct'
      return {
        ...rule,
        kind,
        sessionMode: rule.sessionMode ?? 'continuous',
        matchMode: rule.matchMode ?? 'prefix',
        replyPrompt: typeof rule.replyPrompt === 'string' ? rule.replyPrompt : '',
        targetChatId: rule.targetChatId ?? '',
        expiresAt: rule.expiresAt ?? ''
      }
    })
    : []
  return { ...input, rules }
}

export function normalizeTargetChatId(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('目标会话 ID 格式错误')
  let id = value.trim()
  if (!id) return ''
  for (const prefix of ['orca_session_id:', 'chat:']) {
    if (id.startsWith(prefix)) {
      id = id.slice(prefix.length)
      break
    }
  }
  if (!id) throw new Error('目标会话 ID 格式错误')
  if (id.length > MAX_TARGET_CHAT_ID || /[\s\0-\x1f\x7f]/.test(id)) {
    throw new Error(`目标会话 ID 格式错误：最多 ${MAX_TARGET_CHAT_ID} 个字符且不能包含空白或控制字符`)
  }
  return id
}

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/
const ISO_TIMEZONE_RE = /^([+-])(\d{2}):?(\d{2})$/

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

export function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  const match = ISO_TIMESTAMP_RE.exec(trimmed)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12) return false
  if (day < 1 || day > daysInMonth(year, month)) return false
  if (match[4] !== undefined) {
    if (Number(match[4]) > 23 || Number(match[5]) > 59) return false
    if (match[6] !== undefined && Number(match[6]) > 59) return false
    const timezone = match[8]
    if (timezone && timezone !== 'Z') {
      const tzMatch = ISO_TIMEZONE_RE.exec(timezone)
      if (!tzMatch || Number(tzMatch[2]) > 23 || Number(tzMatch[3]) > 59) return false
    }
  }
  return Number.isFinite(Date.parse(trimmed))
}

export function isRuleExpired(rule, now = Date.now()) {
  if (rule?.enabled !== true) return false
  if (typeof rule.expiresAt !== 'string') return false
  const raw = rule.expiresAt.trim()
  if (!raw) return false
  const expires = Date.parse(raw)
  if (!Number.isFinite(expires)) return false
  return expires <= now
}

export function expireRulesInConfig(config, now = Date.now()) {
  const rules = Array.isArray(config?.rules) ? config.rules : []
  if (!rules.some(rule => isRuleExpired(rule, now))) return config
  return {
    ...config,
    rules: rules.map(rule => (isRuleExpired(rule, now) ? { ...rule, enabled: false } : rule))
  }
}

function normalizedRule(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('规则格式错误')
  for (const field of ['id', 'name', 'bot', 'prefix']) {
    if (typeof rule[field] !== 'string' || rule[field].length > 256 || /[\0\r\n]/.test(rule[field])) {
      throw new Error(`规则字段错误：${field}`)
    }
  }
  const sessionMode = rule.sessionMode ?? 'continuous'
  const matchMode = rule.matchMode ?? 'prefix'
  const replyPrompt = rule.replyPrompt ?? ''
  if (typeof replyPrompt !== 'string' || replyPrompt.length > MAX_REPLY_PROMPT_CHARS || /\0/.test(replyPrompt)) {
    throw new Error(`回复要求不能超过 ${MAX_REPLY_PROMPT_CHARS} 字且不能含非法字符`)
  }
  if (typeof rule.enabled !== 'boolean' ||
      !RULE_KINDS.includes(rule.kind) ||
      !REPLY_MODES.includes(rule.mode) ||
      !SESSION_MODES.includes(sessionMode) ||
      !MATCH_MODES.includes(matchMode)) {
    throw new Error('规则类型错误')
  }
  const targetChatId = normalizeTargetChatId(rule.targetChatId ?? '')
  if (targetChatId && rule.mode !== 'exec') {
    throw new Error('仅执行（exec）模式才支持指定目标会话 ID')
  }
  const rawExpiresAt = rule.expiresAt ?? ''
  if (typeof rawExpiresAt !== 'string' ||
      rawExpiresAt.trim().length > 64 ||
      (rawExpiresAt.trim() && !isIsoTimestamp(rawExpiresAt))) {
    throw new Error('到期时间需为合法的 ISO-8601 时间戳')
  }
  const expiresAt = rawExpiresAt.trim()
  const rawTargets = rule.targets !== undefined ? rule.targets : (rule.target ?? [])
  if (typeof rawTargets !== 'string' && !Array.isArray(rawTargets)) throw new Error('监听目标格式错误')
  const targets = ['all-group', 'all-direct'].includes(rule.kind)
    ? []
    : parseIdList(rawTargets, MAX_TARGETS)
  const allowedSenders = ['direct', 'sender'].includes(rule.kind) ? [] : ruleAllowedSenders(rule)
  if (rule.enabled && (!rule.bot.trim() || !rule.name.trim())) throw new Error('启用规则需填写名称和 Bot')
  if (rule.enabled && rule.kind === 'group' && !targets.length) throw new Error('指定群聊规则请至少选择一个群')
  if (rule.enabled && rule.kind === 'direct' && !targets.length) throw new Error('指定单聊规则请至少选择一位联系人')
  if (rule.enabled && rule.kind === 'sender' && !targets.length) throw new Error('指定发送人规则请至少选择一位联系人')
  if (rule.prefix.length > 256) throw new Error('触发前缀过长')
  if (matchMode === 'regex') {
    const trimmedRegex = rule.prefix.trim()
    if (rule.enabled && rule.kind !== 'at-me' && !trimmedRegex) throw new Error('该监听范围需填写触发正则')
    if (trimmedRegex.includes(AI_REPLY_PREFIX)) throw new Error('触发前缀不能使用 AI 回复标记')
    const { error } = parseTriggerRegex(trimmedRegex)
    if (error) throw new Error(error)
  } else {
    const prefixes = parsePrefixes(rule.prefix)
    if (rule.enabled && rule.kind !== 'at-me' && !prefixes.length) throw new Error('该监听范围需填写触发前缀')
    if (prefixes.length > MAX_PREFIXES) throw new Error(`触发前缀不能超过 ${MAX_PREFIXES} 个`)
    if (rule.prefix.trim().startsWith(AI_REPLY_PREFIX) || prefixes.some(trigger => trigger.startsWith(AI_REPLY_PREFIX))) {
      throw new Error('触发前缀不能使用 AI 回复标记')
    }
  }
  return {
    id: rule.id, name: rule.name, enabled: rule.enabled, kind: rule.kind,
    targets, bot: rule.bot, prefix: rule.prefix,
    allowedSenders: allowedSenders.join(','), mode: rule.mode,
    sessionMode, matchMode, replyPrompt, targetChatId, expiresAt
  }
}

function normalizeLabels(input) {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('名称映射格式错误')
  const entries = Object.entries(input)
  if (entries.length > MAX_LABELS) throw new Error(`名称映射最多 ${MAX_LABELS} 项`)
  const labels = {}
  for (const [key, value] of entries) {
    if (typeof key !== 'string' || typeof value !== 'string' ||
        !key || key.length > 512 || value.length > 256 || /[\0\r\n]/.test(key) || /[\0\r\n]/.test(value)) {
      throw new Error('名称映射字段格式错误')
    }
    labels[key] = value
  }
  return labels
}

export function validateConfig(input) {
  if (!input || typeof input !== 'object') throw new Error('配置格式错误')
  const config = { ...defaults, ...input }
  for (const field of ['profile', 'dwsPath', 'orcaPath']) {
    if (config[field] === undefined) config[field] = ''
    if (typeof config[field] !== 'string' || /[\0\r\n]/.test(config[field])) throw new Error(`配置字段错误：${field}`)
  }
  for (const field of ['profile', 'dwsPath', 'orcaPath']) {
    if (config[field].length > 1024) throw new Error(`配置字段过长：${field}`)
  }
  if (!config.dwsPath || !config.orcaPath) throw new Error('请填写 CLI 路径')
  if (!Number.isInteger(config.timeoutSeconds) || config.timeoutSeconds < 30 || config.timeoutSeconds > 3600) throw new Error('超时需为 30–3600 秒')
  for (const field of ['notifyReview', 'notifyAlerts', 'autoStart', 'autoAckReaction']) {
    if (typeof config[field] !== 'boolean') throw new Error(`${field} 需为布尔值`)
  }
  if (!Number.isInteger(config.autoCooldownSeconds) || config.autoCooldownSeconds < 0 || config.autoCooldownSeconds > AUTO_COOLDOWN_MAX_SECONDS) {
    throw new Error(`自动回复冷却需为 0–${AUTO_COOLDOWN_MAX_SECONDS} 秒的整数`)
  }
  if (!Number.isInteger(config.autoDailyLimit) || config.autoDailyLimit < 0 || config.autoDailyLimit > AUTO_DAILY_LIMIT_MAX) {
    throw new Error(`每日自动发送上限需为 0–${AUTO_DAILY_LIMIT_MAX} 的整数`)
  }
  if (!Array.isArray(config.rules) || config.rules.length > MAX_RULES) throw new Error(`最多 ${MAX_RULES} 条规则`)
  const rules = config.rules.map(normalizedRule)
  const labels = normalizeLabels(config.labels)
  const ids = new Set()
  for (const rule of rules) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(rule.id) || ids.has(rule.id)) throw new Error('规则 ID 重复或无效')
    ids.add(rule.id)
  }
  if (rules.some(rule => rule.enabled) && !/^[^:\s]+:[^:\s]+$/.test(config.profile)) {
    throw new Error('请选择固定钉钉账号')
  }
  const scopes = new Set()
  for (const rule of rules) for (const scope of scopesForRule(rule)) scopes.add(scope.key)
  if (scopes.size > MAX_LISTENER_SCOPES) {
    throw new Error(`同时最多监听 ${MAX_LISTENER_SCOPES} 个群或发送人范围，请减少目标或改用不限定范围的规则`)
  }
  const output = {
    profile: config.profile,
    dwsPath: config.dwsPath,
    orcaPath: config.orcaPath,
    timeoutSeconds: config.timeoutSeconds,
    notifyReview: config.notifyReview,
    notifyAlerts: config.notifyAlerts,
    autoStart: config.autoStart,
    autoCooldownSeconds: config.autoCooldownSeconds,
    autoDailyLimit: config.autoDailyLimit,
    autoAckReaction: config.autoAckReaction,
    rules,
    labels
  }
  if (Buffer.byteLength(JSON.stringify(output), 'utf8') > MAX_CONFIG_BYTES) throw new Error('配置过大，请缩短白名单或规则数量')
  return output
}

export function scopesForRule(rule) {
  if (!rule.enabled) return []
  const targets = ruleTargets(rule)
  if (rule.kind === 'group') {
    return targets.map(target => ({ key: `group:${target}`, listenKind: 'group', target }))
  }
  if (rule.kind === 'all-group') {
    return [{ key: 'all-group', listenKind: 'all-group', target: '' }]
  }
  if (rule.kind === 'direct') {
    return targets.map(target => ({ key: `direct:${target}`, listenKind: 'direct', target }))
  }
  if (rule.kind === 'sender') {
    return targets.map(target => ({ key: `sender:${target}`, listenKind: 'sender', target }))
  }
  if (rule.kind === 'all-direct') {
    return [{ key: 'all-direct', listenKind: 'all-direct', target: '' }]
  }
  return [{ key: 'at-me', listenKind: 'at-me', target: '' }]
}

export function ruleScopeKey(rule) {
  return scopesForRule(rule).map(scope => scope.key).join('|')
}

export function groupRulesByScope(rules) {
  const groups = new Map()
  for (const rule of rules) {
    if (!rule.enabled) continue
    for (const scope of scopesForRule(rule)) {
      const existing = groups.get(scope.key)
      if (existing) existing.ruleIds.push(rule.id)
      else groups.set(scope.key, { ...scope, rule, ruleIds: [rule.id] })
    }
  }
  return [...groups.values()]
}

export function listenerArgs(config, scope) {
  let listenKind = scope.listenKind
  let target = typeof scope.target === 'string' ? scope.target : ''
  if (!listenKind) {
    const targets = ruleTargets(scope)
    target = targets[0] ?? ''
    if (scope.kind === 'group') listenKind = 'group'
    else if (scope.kind === 'all-group') listenKind = 'all-group'
    else if (scope.kind === 'direct') listenKind = 'direct'
    else if (scope.kind === 'sender') listenKind = 'sender'
    else if (scope.kind === 'all-direct') listenKind = 'all-direct'
    else listenKind = 'at-me'
  }
  if (listenKind === 'direct') {
    const args = ['--profile', config.profile, 'event', 'consume', 'user_im_message_receive_o2o']
    if (target) args.push('--open-dingtalk-id', target)
    return [...args, '--flatten', '--format', 'ndjson']
  }
  const args = ['--profile', config.profile, 'event', '+listen-im', '--kind', listenKind, '--events', 'message']
  if (listenKind === 'group' && target) args.push('--chat-id', target)
  if (listenKind === 'sender' && target) args.push('--open-dingtalk-id', target)
  return [...args, '--format', 'ndjson']
}

export function unwrapEvent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (typeof input.data === 'string') {
    try {
      const inner = JSON.parse(input.data)
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) return { ...input, ...inner }
    } catch {}
  }
  if (input.data && typeof input.data === 'object' && !Array.isArray(input.data)) return { ...input, ...input.data }
  return input
}

export function normalizeEvent(input) {
  const event = unwrapEvent(input)
  if (!event) return null
  const normalized = { ...event }
  for (const [snake, camel] of [
    ['message_id', 'messageId'],
    ['conversation_id', 'conversationId'],
    ['sender_open_dingtalk_id', 'senderOpenDingTalkId'],
    ['event_id', 'eventId'],
    ['event_time', 'eventTime'],
    ['create_time', 'createTime']
  ]) {
    if (typeof normalized[snake] !== 'string' && typeof normalized[camel] === 'string') {
      normalized[snake] = normalized[camel]
    }
  }
  if (typeof normalized.content !== 'string' && typeof normalized.text === 'string') {
    normalized.content = normalized.text
  }
  if ((!normalized.type || normalized.type === 'event') && typeof normalized.event_type === 'string') {
    normalized.type = normalized.event_type
  }
  if (typeof normalized.type !== 'string' && typeof normalized.eventKey === 'string') {
    normalized.type = normalized.eventKey
  }
  if (normalized.messageAiSendFlag === undefined) {
    normalized.messageAiSendFlag = normalized.message_ai_send_flag ?? normalized.aiSendFlag ?? normalized.ai_send_flag
  }
  const quoted = normalizeQuotedMessage(
    normalized.quotedMessage ?? normalized.quoted_message ?? normalized.quote ?? normalized.quoted ?? null
  )
  if (quoted) {
    normalized.quotedMessage = quoted
    normalized.quoted_message = quoted
  }
  return normalized
}

export function normalizeQuotedMessage(input) {
  if (!input) return null
  let value = input
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed
      } catch {}
    }
    if (typeof value === 'string') return { messageId: '', text: value.slice(0, 4000) }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const messageId = String(value.messageId ?? value.message_id ?? value.id ?? '').trim().slice(0, 256)
  const text = String(value.text ?? value.content ?? value.body ?? '').slice(0, 4000)
  const sender = String(value.sender ?? value.sender_open_dingtalk_id ?? '').trim().slice(0, 256)
  if (!messageId && !text) return null
  return { messageId, text, sender }
}

export function extractQuotedInfo(event) {
  const normalized = normalizeEvent(event)
  return normalized?.quotedMessage ?? null
}

export function extractIssueKeys(...inputs) {
  const text = inputs.filter(value => typeof value === 'string').join('\n')
  if (!text.trim()) return []
  const seen = []
  const re = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9}-\d+)(?![A-Za-z0-9])/g
  let match
  while ((match = re.exec(text))) {
    const key = match[1].toUpperCase()
    if (!seen.includes(key)) seen.push(key)
    if (seen.length >= 12) break
  }
  return seen
}

function topicTokens(text) {
  const value = String(text ?? '').toLowerCase()
  const tokens = new Set()
  const latin = value.match(/[a-z][a-z0-9_-]{1,}/g) || []
  for (const word of latin) tokens.add(word)
  const runs = value.replace(/https?:\/\/\S+/g, ' ').replace(/[^\u4e00-\u9fff]+/g, '|').split('|').filter(Boolean)
  for (const run of runs) {
    if (run.length === 1) tokens.add(run)
    for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2))
  }
  return tokens
}

export function topicTextSimilarity(left, right) {
  const a = topicTokens(left)
  const b = topicTokens(right)
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / Math.min(a.size, b.size)
}

const CONTINUATION_CUE_RE = /(同样|也是|还是|依旧|一样|这个|上面|刚才|继续|补充|再试|复测|同问|又出现|还是不行|还是报错|仍然|同样的问题)/

export function hasContinuationCue(text) {
  return CONTINUATION_CUE_RE.test(String(text ?? ''))
}

export const TOPIC_SESSION_WINDOW_MS = 20 * 60 * 1000

export function pickTopicSessions(pool, job, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const idleWindowMs = Number.isFinite(options.idleWindowMs) ? options.idleWindowMs : TOPIC_SESSION_WINDOW_MS
  const sessions = Array.isArray(pool) ? pool : []
  const question = typeof job?.question === 'string' ? job.question : ''
  const issueKeys = Array.isArray(job?.issueKeys) && job.issueKeys.length
    ? job.issueKeys
    : extractIssueKeys(question)
  const quotedId = typeof job?.quotedMessageId === 'string' ? job.quotedMessageId : ''
  const quotedText = typeof job?.quotedText === 'string' ? job.quotedText : ''
  const allKeys = [...new Set([...issueKeys, ...extractIssueKeys(quotedText)])]
  const cue = hasContinuationCue(question)
  const ranked = []
  for (const session of sessions) {
    if (!session || typeof session.chat !== 'string' || !session.chat) continue
    const updatedAt = Date.parse(session.updatedAt || '')
    const age = Number.isFinite(updatedAt) ? now - updatedAt : Infinity
    const sessionKeys = Array.isArray(session.issueKeys) ? session.issueKeys : []
    const messageIds = Array.isArray(session.messageIds) ? session.messageIds : []
    const replyMessageIds = Array.isArray(session.replyMessageIds) ? session.replyMessageIds : []
    const sessionText = `${session.question || ''}\n${session.lastReply || ''}`
    let reason = ''
    let score = 0
    if (quotedId && (messageIds.includes(quotedId) || replyMessageIds.includes(quotedId))) {
      reason = 'quote'
      score = 3
    } else if (allKeys.length && sessionKeys.some(key => allKeys.includes(key))) {
      reason = 'issue'
      score = 2
    } else if (quotedText) {
      const similarity = topicTextSimilarity(quotedText, sessionText)
      if (similarity >= 0.5) {
        reason = 'quote-text'
        score = 2.5 + similarity
      }
    }
    if (!reason) {
      if (allKeys.length) continue
      if (age > idleWindowMs) continue
      const similarity = topicTextSimilarity(question, sessionText)
      if (similarity >= 0.55 || (cue && similarity >= 0.25)) {
        reason = 'window'
        score = 1 + similarity + (cue ? 0.2 : 0)
      }
    }
    if (!reason) continue
    ranked.push({ session, reason, score, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 })
  }
  ranked.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt))
  return ranked
}

export function diagnoseUnmatchedEvent(rules, event) {
  const list = Array.isArray(rules) ? rules : []
  const enabled = list.filter(rule => rule?.enabled)
  if (!enabled.length) {
    const closest = list.find(rule => rule?.id)
    return {
      reason: REJECTION_REASON_LABELS.disabled,
      ...(closest?.id ? { ruleId: closest.id } : {})
    }
  }
  const results = enabled.map(rule => ({ rule, result: evaluateEvent(rule, event) }))
  const pick = reason => results.find(item => item.result?.reason === reason)
  for (const reason of ['whitelist', 'prefix', 'ai-tag', 'scope']) {
    const hit = pick(reason)
    if (hit) {
      const label = REJECTION_REASON_LABELS[reason]
      const name = hit.rule.name ? `（${hit.rule.name}）` : ''
      return {
        reason: `${label}${name}`,
        ...(hit.rule.name ? { ruleName: hit.rule.name } : {}),
        ...(hit.rule.id ? { ruleId: hit.rule.id } : {})
      }
    }
  }
  const invalid = pick('invalid')
  if (invalid) {
    return {
      reason: REJECTION_REASON_LABELS.invalid,
      ...(invalid.rule.name ? { ruleName: invalid.rule.name } : {}),
      ...(invalid.rule.id ? { ruleId: invalid.rule.id } : {})
    }
  }
  return { reason: REJECTION_REASON_LABELS.type }
}

function matchSinglePrefix(trimmed, trigger) {
  return matchSinglePrefixDetailed(trimmed, trigger)?.question ?? null
}

function matchSinglePrefixDetailed(trimmed, trigger) {
  if (trimmed.slice(0, trigger.length).toLowerCase() !== trigger.toLowerCase()) return null
  const rest = trimmed.slice(trigger.length)
  if (/[A-Za-z0-9]$/.test(trigger) && /^[A-Za-z0-9]/.test(rest)) return null
  const question = rest.replace(/^[\s:：,，]+/, '').trim()
  if (!question) {
    if (/^[\s:：,，.。!！?？~～]*$/.test(rest)) return { question: '', bare: true }
    return null
  }
  if (question.length > MAX_MESSAGE_CHARS) return null
  return { question, bare: false }
}

export function matchPrefix(content, prefix) {
  if (typeof content !== 'string') return null
  const trimmed = content.trimStart()
  if (!trimmed || trimmed.startsWith(AI_REPLY_PREFIX)) return null
  const triggers = parsePrefixes(prefix)
  if (!triggers.length) {
    const question = trimmed.trim()
    return question && question.length <= MAX_MESSAGE_CHARS ? question : null
  }
  const ordered = [...triggers].sort((a, b) => b.length - a.length)
  for (const trigger of ordered) {
    const matched = matchSinglePrefix(trimmed, trigger)
    if (matched) return matched
  }
  return null
}

export function maskMessageNoise(content) {
  if (typeof content !== 'string') return ''
  return content
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\[[^\]]*\]\((?:mediaId|media_id)=[^)]+\)/gi, ' ')
}

export function cleanMessageContent(content) {
  if (typeof content !== 'string') return ''
  return content
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\[([^\]]*)\]\((?:mediaId|media_id)=[^)]+\)/gi, (_, label) =>
      /图片|截图|image|photo|screenshot/i.test(label) ? '[图片]' : '[附件]')
    .trim()
}

function isAsciiWordChar(character) {
  return typeof character === 'string' && character.length === 1 && /[A-Za-z0-9_]/.test(character)
}

function isWordEndGlued(lastChar, after) {
  if (!after || !lastChar) return false
  if (/[A-Za-z]/.test(lastChar)) return /[A-Za-z_]/.test(after)
  if (/[0-9_]/.test(lastChar)) return /[A-Za-z0-9_]/.test(after)
  return false
}

export function findTriggerIndex(text, trigger) {
  if (typeof text !== 'string' || typeof trigger !== 'string' || !trigger) return -1
  const lower = text.toLowerCase()
  const needle = trigger.toLowerCase()
  let index = lower.indexOf(needle)
  while (index >= 0) {
    const before = index > 0 ? text[index - 1] : ''
    const afterIndex = index + trigger.length
    const after = afterIndex < text.length ? text[afterIndex] : ''
    const startOk = !(isAsciiWordChar(trigger[0]) && before && isAsciiWordChar(before))
    const endOk = !isWordEndGlued(trigger[trigger.length - 1], after)
    if (startOk && endOk) return index
    index = lower.indexOf(needle, index + 1)
  }
  return -1
}

function stripLeadingMentions(content) {
  let text = content.trimStart()
  for (let index = 0; index < 5; index += 1) {
    const match = text.match(/^@[^\n]+?(?:\s{2,}|\n|\t)/) || text.match(/^@\S+\s+/)
    if (!match) break
    text = text.slice(match[0].length).trimStart()
  }
  return text
}

function stripTriggers(text, triggers) {
  let output = text
  for (const trigger of [...triggers].sort((a, b) => b.length - a.length)) {
    for (let guard = 0; guard < 30; guard += 1) {
      const index = findTriggerIndex(output, trigger)
      if (index < 0) break
      output = `${output.slice(0, index)} ${output.slice(index + trigger.length)}`
    }
  }
  return output
}

function stripRegexMatches(text, rawRegex) {
  const { regex } = parseTriggerRegex(rawRegex)
  if (!regex) return text
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  return text.replace(new RegExp(regex.source, flags), ' ')
}

export function isBareTrigger(content, prefix, matchMode = 'prefix') {
  if (typeof content !== 'string' || !content.trim()) return false
  const trimmed = content.trimStart()
  if (trimmed.startsWith(AI_REPLY_PREFIX)) return false
  let text = cleanMessageContent(content)
  text = stripLeadingMentions(text)
  if (matchMode === 'regex') {
    if (typeof prefix !== 'string' || !prefix.trim()) return false
    const { regex } = parseTriggerRegex(prefix)
    if (!regex) return false
    text = stripRegexMatches(maskMessageNoise(text), prefix)
    text = text.replace(/[\s:：,，.。!！?？~～\-—_、;；"'“”‘’()（）\[\]【】]+/g, '')
    return !text
  }
  const triggers = parsePrefixes(prefix)
  if (!triggers.length) return false
  if (matchMode === 'prefix') {
    // For prefix mode only the leading trigger counts; remaining text must be separator/punctuation only.
    const ordered = [...triggers].sort((a, b) => b.length - a.length)
    for (const trigger of ordered) {
      const detailed = matchSinglePrefixDetailed(text, trigger)
      if (detailed) return detailed.bare
    }
    return false
  }
  text = maskMessageNoise(text)
  text = stripTriggers(text, triggers)
  text = text.replace(/[\s:：,，.。!！?？~～\-—_、;；"'“”‘’()（）\[\]【】]+/g, '')
  return !text
}

function matchAtMePrefixDetailed(trimmed, triggers) {
  const lower = trimmed.toLowerCase()
  const ordered = [...triggers].sort((a, b) => b.length - a.length)
  for (const trigger of ordered) {
    const needle = trigger.toLowerCase()
    let index = lower.indexOf(needle, 1)
    while (index > 0) {
      const before = trimmed[index - 1]
      if (/\s/.test(before) || before === ':' || before === '：' || before === ',' || before === '，') {
        const accepted = matchSinglePrefixDetailed(trimmed.slice(index), trigger)
        if (accepted) return accepted
      }
      index = lower.indexOf(needle, index + trigger.length)
    }
  }
  return null
}

function matchAtMePrefix(content, prefix) {
  if (typeof content !== 'string') return null
  const trimmed = content.trimStart()
  const triggers = parsePrefixes(prefix)
  if (!trimmed.startsWith('@') || !triggers.length) return null
  return matchAtMePrefixDetailed(trimmed, triggers)?.question ?? null
}

export function matchContent(rule, content) {
  if (typeof content !== 'string') return { matched: false, question: '', bare: false }
  const trimmed = content.trimStart()
  if (!trimmed || trimmed.startsWith(AI_REPLY_PREFIX)) return { matched: false, question: '', bare: false }
  const matchMode = MATCH_MODES.includes(rule?.matchMode) ? rule.matchMode : 'prefix'
  const clean = content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (matchMode === 'regex') {
    const rawRegex = typeof rule?.prefix === 'string' ? rule.prefix.trim() : ''
    if (!rawRegex) {
      if (rule?.kind === 'at-me') {
        if (!clean) return { matched: false, question: '', bare: false }
        return { matched: true, question: clean, bare: false }
      }
      const question = trimmed.trim()
      return question && question.length <= MAX_MESSAGE_CHARS
        ? { matched: true, question, bare: false }
        : { matched: false, question: '', bare: false }
    }
    const { regex } = parseTriggerRegex(rawRegex)
    if (!regex) return { matched: false, question: '', bare: false }
    const masked = maskMessageNoise(clean)
    if (!regex.test(masked)) return { matched: false, question: '', bare: false }
    const question = cleanMessageContent(content)
    const safe = question.length <= MAX_MESSAGE_CHARS ? question : question.slice(0, MAX_MESSAGE_CHARS)
    return { matched: true, question: safe, bare: isBareTrigger(content, rule.prefix, 'regex') }
  }
  const triggers = parsePrefixes(rule?.prefix)
  const ordered = [...triggers].sort((a, b) => b.length - a.length)
  if (rule?.kind === 'at-me' && !ordered.length) {
    if (!clean) return { matched: false, question: '', bare: false }
    return { matched: true, question: clean, bare: false }
  }
  if (!ordered.length) {
    const question = trimmed.trim()
    return question && question.length <= MAX_MESSAGE_CHARS
      ? { matched: true, question, bare: false }
      : { matched: false, question: '', bare: false }
  }
  if (matchMode === 'contains') {
    const masked = maskMessageNoise(clean)
    const hit = ordered.some(trigger => findTriggerIndex(masked, trigger) >= 0)
    if (!hit) return { matched: false, question: '', bare: false }
    const question = cleanMessageContent(content)
    const safe = question.length <= MAX_MESSAGE_CHARS ? question : question.slice(0, MAX_MESSAGE_CHARS)
    return { matched: true, question: safe, bare: isBareTrigger(content, rule.prefix, 'contains') }
  }
  let prefixResult = null
  for (const trigger of ordered) {
    const one = matchSinglePrefixDetailed(trimmed, trigger)
    if (one) { prefixResult = one; break }
  }
  if (!prefixResult && rule?.kind === 'at-me' && trimmed.startsWith('@')) {
    prefixResult = matchAtMePrefixDetailed(trimmed, ordered)
  }
  if (!prefixResult) return { matched: false, question: '', bare: false }
  return { matched: true, question: prefixResult.question, bare: prefixResult.bare }
}

export function evaluateEvent(rule, event) {
  if (!rule?.enabled) return { accepted: null, matched: false, reason: 'disabled' }
  event = normalizeEvent(event)
  if (!event) return { accepted: null, matched: false, reason: 'invalid' }
  for (const field of ['message_id', 'conversation_id', 'sender_open_dingtalk_id', 'content']) {
    if (typeof event[field] !== 'string' || !event[field].trim()) return { accepted: null, matched: false, reason: 'invalid' }
  }
  const aiFlag = event.messageAiSendFlag
  if (aiFlag === true || ['dws', 'true', '1'].includes(String(aiFlag ?? '').toLowerCase()) ||
      event.content.trimStart().startsWith(AI_REPLY_PREFIX)) {
    return { accepted: null, matched: false, reason: 'ai-tag' }
  }
  const types = {
    group: ['user_im_message_receive_group', 'user_im_message_receive_group_all'],
    'all-group': ['user_im_message_receive_group', 'user_im_message_receive_group_all'],
    direct: ['user_im_message_receive_o2o', 'user_im_message_receive_o2o_all'],
    sender: ['user_im_message_receive_user', 'user_im_message_receive_o2o', 'user_im_message_receive_o2o_all'],
    'all-direct': ['user_im_message_receive_o2o', 'user_im_message_receive_o2o_all'],
    'at-me': ['user_im_message_receive_at']
  }
  if (!types[rule.kind]?.includes(event.type)) return { accepted: null, matched: false, reason: 'type' }
  const targets = ruleTargets(rule)
  if (!event.simulated) {
    if (rule.kind === 'group' && (!targets.length || !targets.includes(event.conversation_id))) {
      return { accepted: null, matched: false, reason: 'scope' }
    }
    if (['direct', 'sender'].includes(rule.kind) && (!targets.length || !targets.includes(event.sender_open_dingtalk_id))) {
      return { accepted: null, matched: false, reason: 'scope' }
    }
    if (rule.kind === 'at-me' && targets.length && !targets.includes(event.conversation_id)) {
      return { accepted: null, matched: false, reason: 'scope' }
    }
  }
  if (!['direct', 'sender'].includes(rule.kind)) {
    const allow = ruleAllowedSenders(rule)
    if (allow.length && !allow.includes(event.sender_open_dingtalk_id)) {
      return { accepted: null, matched: false, reason: 'whitelist' }
    }
  }
  const match = matchContent(rule, event.content)
  return match.matched
    ? { accepted: match.question, matched: true, bare: match.bare, reason: null }
    : { accepted: null, matched: false, reason: 'prefix' }
}

export function acceptEvent(rule, event) {
  return evaluateEvent(rule, event).accepted
}

export function eventSafetyReason(input) {
  const event = normalizeEvent(input)
  if (!event) return 'invalid'
  for (const field of ['message_id', 'conversation_id', 'sender_open_dingtalk_id', 'content']) {
    if (typeof event[field] !== 'string' || !event[field].trim()) return 'invalid'
  }
  const aiFlag = event.messageAiSendFlag
  if (aiFlag === true || ['dws', 'true', '1'].includes(String(aiFlag ?? '').toLowerCase()) ||
      event.content.trimStart().startsWith(AI_REPLY_PREFIX)) {
    return 'ai-tag'
  }
  return null
}

export function manualTriggerQuestion(rule, input) {
  const event = normalizeEvent(input)
  if (!event || typeof event.content !== 'string') return ''
  const raw = event.content.trim()
  if (!raw) return ''
  const match = matchContent(rule, event.content)
  const matched = match.matched && typeof match.question === 'string' ? match.question.trim() : ''
  const question = matched || raw
  return question.length <= MAX_MESSAGE_CHARS ? question : ''
}

export function buildSimulationEvent(rule, content) {
  if (!rule?.enabled) throw new Error('请选择一个已启用的规则')
  if (typeof content !== 'string' || !content.trim()) throw new Error('请输入模拟消息内容')
  const trimmed = content.trim()
  if (trimmed.length > MAX_MESSAGE_CHARS) throw new Error(`模拟消息不能超过 ${MAX_MESSAGE_CHARS} 字`)
  const targets = ruleTargets(rule)
  const allow = ['direct', 'sender'].includes(rule.kind) ? [] : ruleAllowedSenders(rule)
  let conversation_id
  let sender_open_dingtalk_id
  let type
  if (rule.kind === 'group') {
    if (!targets.length) throw new Error('指定群聊规则尚未选择群')
    conversation_id = `sim-group-${rule.id}`
    sender_open_dingtalk_id = allow[0] || `sim-sender-${rule.id}`
    type = 'user_im_message_receive_group'
  } else if (rule.kind === 'all-group') {
    conversation_id = `sim-group-${rule.id}`
    sender_open_dingtalk_id = allow[0] || `sim-sender-${rule.id}`
    type = 'user_im_message_receive_group_all'
  } else if (rule.kind === 'direct') {
    if (!targets.length) throw new Error('指定单聊规则尚未选择联系人')
    sender_open_dingtalk_id = targets[0]
    conversation_id = `sim-direct-${rule.id}`
    type = 'user_im_message_receive_o2o'
  } else if (rule.kind === 'sender') {
    if (!targets.length) throw new Error('指定发送人规则尚未选择联系人')
    sender_open_dingtalk_id = targets[0]
    conversation_id = `sim-direct-${rule.id}`
    type = 'user_im_message_receive_user'
  } else if (rule.kind === 'all-direct') {
    conversation_id = `sim-direct-${rule.id}`
    sender_open_dingtalk_id = allow[0] || `sim-sender-${rule.id}`
    type = 'user_im_message_receive_o2o_all'
  } else {
    conversation_id = `sim-group-${rule.id}`
    sender_open_dingtalk_id = allow[0] || `sim-sender-${rule.id}`
    type = 'user_im_message_receive_at'
  }
  const body = rule.matchMode === 'regex'
    ? trimmed
    : (() => {
        const trigger = parsePrefixes(rule.prefix)[0] ?? ''
        return trigger && !matchContent(rule, trimmed).matched ? `${trigger} ${trimmed}` : trimmed
      })()
  const event = {
    type,
    message_id: `sim_${Date.now()}_${randomUUID().slice(0, 8)}`,
    conversation_id,
    sender_open_dingtalk_id,
    sender: '模拟测试',
    content: body,
    simulated: true
  }
  if (!evaluateEvent(rule, event).matched) {
    throw new Error(rule.matchMode === 'regex' ? '模拟消息未命中正则触发条件，请修改测试内容' : '模拟消息不满足规则，请检查触发词和白名单')
  }
  return event
}

export function jobKey(profile, event) {
  const normalized = normalizeEvent(event)
  return createHash('sha256').update(JSON.stringify([profile, normalized?.conversation_id ?? '', normalized?.message_id ?? ''])).digest('hex')
}

export function sessionKey(job) {
  const parts = [job.profile, job.ruleId, job.bot, job.conversation, job.sender]
  if (job.simulated) parts.push('simulated')
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function aggregationKey(profile, event) {
  const normalized = normalizeEvent(event)
  return JSON.stringify([profile ?? '', normalized?.conversation_id ?? '', normalized?.sender_open_dingtalk_id ?? ''])
}

export function collectLookbackMessages(buffer, current, limits = AGGREGATION) {
  const result = []
  if (!Array.isArray(buffer) || !current) return result
  let anchorAt = current.at
  for (let index = buffer.length - 1; index >= 0 && result.length < limits.lookbackMaxMessages; index -= 1) {
    const item = buffer[index]
    if (!item || item.messageId === current.messageId) continue
    if (!(item.at <= current.at)) continue
    if (current.at - item.at > limits.lookbackMs) break
    if (anchorAt - item.at > limits.lookbackMs) break
    result.unshift(item)
    anchorAt = item.at
  }
  return result
}

export function isSubstantiveMessage(message, rule) {
  if (!message) return false
  if (Array.isArray(message.mediaRefs) && message.mediaRefs.length) return true
  const content = typeof message.content === 'string' ? message.content : ''
  if (!content.trim()) return false
  const matchMode = MATCH_MODES.includes(rule?.matchMode) ? rule.matchMode : 'prefix'
  if (isBareTrigger(content, rule?.prefix ?? '', matchMode)) return false
  const stripped = maskMessageNoise(cleanMessageContent(content)).replace(/[\s:：,，.。!！?？~～\-—_、;；"'“”‘’()（）\[\]【】]+/g, '')
  return Boolean(stripped)
}

const DEDUP_PUNCT_RE = /[\s:：,，.。!！?？~～\-—_、;；"'“”‘’()（）\[\]【】]+/g

function hasTriggerWithSubstantive(message, rule) {
  if (!isSubstantiveMessage(message, rule)) return false
  const content = typeof message?.content === 'string' ? message.content : ''
  if (!content.trim()) return false
  const hit = matchContent(rule, content)
  return Boolean(hit.matched && !hit.bare)
}

function isHighInfoMessage(message, rule) {
  if (!isSubstantiveMessage(message, rule)) return false
  if (Array.isArray(message.mediaRefs) && message.mediaRefs.length) return true
  if (extractMediaRefs(message).length) return true
  const content = typeof message?.content === 'string' ? message.content : ''
  const clean = maskMessageNoise(cleanMessageContent(content))
  if (clean.trimStart().startsWith('[文件]')) return false
  const withoutTriggers = rule?.matchMode === 'regex'
    ? stripRegexMatches(clean, rule?.prefix)
    : stripTriggers(clean, parsePrefixes(rule?.prefix))
  const stripped = withoutTriggers.replace(DEDUP_PUNCT_RE, '')
  return stripped.length >= 6 && !/^\d+$/.test(stripped)
}

export function pickAnchorMessage(messages, rule) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (hasTriggerWithSubstantive(list[index], rule)) return list[index]
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (isHighInfoMessage(list[index], rule)) return list[index]
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (isSubstantiveMessage(list[index], rule)) return list[index]
  }
  return list[list.length - 1] ?? null
}

function normalizeDedupText(text, rule) {
  if (typeof text !== 'string' || !text.trim()) return ''
  let cleaned = cleanMessageContent(text)
    .replace(/用户在约\s*\d+\s*秒内连续发送了\s*\d+\s*条消息（按时间顺序）：/g, ' ')
    .replace(/\[消息\s*\d+(?:\s*·\s*[^\]]+)?\]/g, ' ')
    .replace(/\[(图片|附件)\]/g, ' ')
  cleaned = rule?.matchMode === 'regex'
    ? stripRegexMatches(cleaned, rule?.prefix)
    : stripTriggers(cleaned, parsePrefixes(rule?.prefix))
  return cleaned.replace(DEDUP_PUNCT_RE, '').toLowerCase()
}

export function isDuplicateResend(candidate, existingJobs, rule, now = Date.now(), windowMs = 120000) {
  if (!candidate || !Array.isArray(existingJobs) || !existingJobs.length) return false
  const candText = normalizeDedupText(candidate.question, rule)
  const candMedia = new Set((candidate.mediaRefs || []).map(item => item?.mediaId).filter(Boolean))
  const textSubstantial = candText.length >= 6 && !/^\d+$/.test(candText)
  if (!textSubstantial && !candMedia.size) return false
  for (const job of existingJobs) {
    if (!job || job.simulated) continue
    if (job.profile !== candidate.profile ||
        job.conversation !== candidate.conversation ||
        job.sender !== candidate.sender) continue
    const active = job.status === 'queued' || job.status === 'working'
    let recent = false
    if (!active && (job.status === 'review' || job.status === 'sent' || job.status === 'executed')) {
      const created = Date.parse(job.createdAt)
      if (Number.isFinite(created) && now - created >= 0 && now - created <= windowMs) recent = true
    }
    if (!active && !recent) continue
    const existMedia = new Set((job.mediaRefs || []).map(item => item?.mediaId).filter(Boolean))
    const mediaSubset = [...candMedia].every(id => existMedia.has(id))
    if (!mediaSubset) continue
    const existText = normalizeDedupText(job.question, rule)
    if (candMedia.size > 0 && existMedia.size > 0) {
      if (!candText || (existText && existText.includes(candText))) return true
    } else if (textSubstantial && existText && existText.includes(candText)) {
      return true
    }
  }
  return false
}

function clampText(text, maxChars) {
  const value = typeof text === 'string' ? text : ''
  return value.length <= maxChars ? value : `${value.slice(0, Math.max(0, maxChars - 1))}…`
}

export function formatCombinedQuestion(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : []
  if (!list.length) return ''
  const maxChars = options.maxChars ?? MAX_MESSAGE_CHARS
  if (list.length === 1) {
    const only = list[0]
    const text = (typeof options.singleQuestion === 'string' && options.singleQuestion)
      ? options.singleQuestion
      : (only.question || only.display || only.content || '')
    return clampText(text, maxChars)
  }
  const firstAt = Number.isFinite(list[0].at) ? list[0].at : null
  const lastAt = Number.isFinite(list[list.length - 1].at) ? list[list.length - 1].at : null
  const span = firstAt !== null && lastAt !== null ? Math.max(0, Math.round((lastAt - firstAt) / 1000)) : 0
  const lines = [`用户在约 ${span} 秒内连续发送了 ${list.length} 条消息（按时间顺序）：`]
  list.forEach((message, index) => {
    const time = Number.isFinite(message.at)
      ? new Date(message.at).toLocaleTimeString('zh-CN', { hour12: false })
      : ''
    const body = message.display || message.question || message.content || ''
    lines.push(`[消息 ${index + 1}${time ? ` · ${time}` : ''}]`, body)
  })
  return clampText(lines.join('\n'), maxChars)
}

const CHAT_TITLE_MAX_CHARS = 80

function clipTitleChars(text, maxChars) {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= maxChars) return chars.join('')
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()}…`
}

function collapseTitleText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function summarizeQuestionForTitle(question, maxChars = 32) {
  const raw = typeof question === 'string' ? question : ''
  if (!raw.trim()) return ''
  const cleaned = cleanMessageContent(raw)
  const lines = cleaned
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => {
      if (!line) return false
      if (/^用户在约 .*连续发送了 \d+ 条消息/.test(line)) return false
      if (/^\[消息 \d+/.test(line)) return false
      if (/^用户问题[:：]?$/.test(line)) return false
      return true
    })
  const text = collapseTitleText(
    lines.join(' ')
      .replace(/\[(?:图片消息|图片|截图|附件|文件|视频|语音|表情)\]/gi, ' ')
  ).replace(/^[\s:：,，.。!！?？~～、|*#>_-]+/, '')
  if (!text) {
    if (/图片|截图/.test(raw)) return '图片反馈'
    if (/附件|文件/.test(raw)) return '附件反馈'
    return ''
  }
  return clipTitleChars(text, maxChars)
}

export function buildJobChatTitle(job, rule, conversationName = '') {
  const ruleLabel = clipTitleChars(collapseTitleText(job?.ruleName || rule?.name || '钉钉消息'), 20) || '钉钉消息'
  const sender = clipTitleChars(collapseTitleText(job?.senderName || ''), 18)
  const conversation = clipTitleChars(collapseTitleText(conversationName || job?.conversationName || ''), 20)
  const groupKind = ['group', 'all-group', 'at-me'].includes(rule?.kind)
  let who = ''
  if (groupKind) {
    if (conversation && sender && conversation !== sender) who = `${conversation}·${sender}`
    else who = conversation || sender
  } else {
    who = sender || conversation
  }
  who = clipTitleChars(who, 28)
  const head = who ? `${ruleLabel}｜${who}` : ruleLabel
  const topic = summarizeQuestionForTitle(job?.question, 64)
  if (!topic) return clipTitleChars(head, CHAT_TITLE_MAX_CHARS)
  const remain = Math.max(10, CHAT_TITLE_MAX_CHARS - Array.from(head).length - 1)
  return `${head}：${clipTitleChars(topic, Math.min(32, remain))}`
}

export function extractMediaRefs(input) {
  if (!input || typeof input !== 'object') return []
  const messageId = input.message_id || input.messageId || ''
  const conversationId = input.conversation_id || input.conversationId || ''
  const refs = []
  const seen = new Set()
  const add = (mediaId, label = '') => {
    if (typeof mediaId !== 'string') return
    const id = mediaId.trim()
    if (!id || id.length > 2048 || seen.has(id)) return
    if (label && !/图片|截图|image|photo|screenshot/i.test(label)) return
    seen.add(id)
    refs.push({ mediaId: id, messageId, conversationId, ...(label ? { label } : {}) })
  }
  if (typeof input.content === 'string') {
    const re = /\[([^\]]*)\]\((?:mediaId|media_id)=([^)]+)\)/gi
    let match
    while ((match = re.exec(input.content))) add(match[2], match[1] || '图片')
  }
  for (const key of ['mediaId', 'media_id']) if (typeof input[key] === 'string') add(input[key], 'image')
  if (Array.isArray(input.attachments)) {
    for (const item of input.attachments) {
      if (!item || typeof item !== 'object') continue
      const label = typeof item.name === 'string' ? item.name : ''
      const mediaId = item.mediaId || item.media_id || item.resourceId
      if (typeof mediaId === 'string') add(mediaId, label || 'image')
    }
  }
  return refs
}

function transcriptEntryKey(entry) {
  if (!entry || typeof entry !== 'object') return ''
  try {
    return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
  } catch {
    return ''
  }
}

function lastAssistantEntryText(entries) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'assistant' && typeof entry.text === 'string' && entry.text.trim()) {
      return entry.text
    }
  }
  return ''
}

export function transcriptBaseline(transcript) {
  if (!transcript || typeof transcript !== 'object') return null
  const entries = Array.isArray(transcript.entries) ? transcript.entries : []
  const last = entries[entries.length - 1]
  return {
    entryCount: entries.length,
    limited: transcript.limited === true,
    lastEntryKey: last ? transcriptEntryKey(last) : '',
    lastAssistantText: lastAssistantEntryText(entries),
    userCount: entries.filter(entry => entry?.kind === 'message' && entry.role === 'user').length
  }
}

export function analyzeTranscript(transcript, requestId, baseline = null) {
  const result = { answer: null, failure: null, manual: false, fallback: false }
  if (!transcript || typeof transcript !== 'object' || typeof requestId !== 'string' || !requestId) return result
  const entries = Array.isArray(transcript.entries) ? transcript.entries : []
  const done = transcript.state === 'done'
  let start = -1
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'user' &&
        typeof entry.text === 'string' && entry.text.includes(requestId)) start = index
  }
  if (start >= 0) {
    let answer = null
    let failure = null
    for (let index = start + 1; index < entries.length; index += 1) {
      const entry = entries[index]
      if (entry?.kind === 'message' && entry.role === 'user') {
        result.manual = true
        continue
      }
      if (entry?.kind === 'error' && typeof entry.text === 'string' && entry.text.trim()) {
        failure = entry.text.trim()
        break
      }
      if (entry?.kind === 'message' && entry.role === 'assistant' &&
          typeof entry.text === 'string' && entry.text.trim()) answer = entry.text
    }
    if (done) {
      result.answer = answer
      result.failure = failure
    }
    return result
  }
  if (!baseline) return result
  let startIndex = entries.length
  if (baseline.entryCount === 0) {
    startIndex = 0
  } else if (baseline.lastEntryKey) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (transcriptEntryKey(entries[index]) === baseline.lastEntryKey) {
        startIndex = index + 1
        break
      }
    }
  }
  const markerFound = startIndex < entries.length
  const tail = markerFound ? entries.slice(startIndex) : entries
  if (markerFound) {
    const userEntries = tail.filter(entry => entry?.kind === 'message' && entry.role === 'user')
    if (userEntries.length > 1) result.manual = true
  } else if (typeof baseline.userCount === 'number') {
    const totalUsers = entries.filter(entry => entry?.kind === 'message' && entry.role === 'user').length
    if (totalUsers > baseline.userCount + 1) result.manual = true
  }
  if (!done) return result
  for (const entry of tail) {
    if (entry?.kind === 'error' && typeof entry.text === 'string' && entry.text.trim()) {
      result.failure = entry.text.trim()
      return result
    }
  }
  let answer = null
  for (const entry of tail) {
    if (entry?.kind === 'message' && entry.role === 'assistant' &&
        typeof entry.text === 'string' && entry.text.trim()) answer = entry.text
  }
  if (answer) {
    result.answer = answer
    result.fallback = true
    return result
  }
  if (transcript.limited === true) {
    const lastAssistant = lastAssistantEntryText(entries)
    if (lastAssistant && lastAssistant !== baseline.lastAssistantText) {
      result.answer = lastAssistant
      result.fallback = true
    }
  }
  return result
}

export function sessionIsBusy(result) {
  if (!result || typeof result !== 'object') return false
  const seen = new Set()
  const stack = [result]
  const busyStates = new Set(['working', 'running', 'busy', 'streaming', 'thinking', 'in_progress', 'active'])
  while (stack.length) {
    const value = stack.pop()
    if (!value || typeof value !== 'object' || seen.has(value)) continue
    seen.add(value)
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') {
        if (['state', 'status', 'runState', 'turnState', 'agentState'].includes(key) &&
            busyStates.has(item.toLowerCase())) return true
      } else if (typeof item === 'boolean') {
        if (['working', 'busy', 'running'].includes(key) && item) return true
      } else if (item && typeof item === 'object') {
        stack.push(item)
      }
    }
  }
  return false
}

export function findAnswer(messages, requestId, chat) {
  for (const message of messages) {
    const thread = message.thread_id ?? message.threadId
    const from = message.from_handle ?? message.from
    if (message.type !== 'status' || thread !== requestId || from !== `orca_session_id:${chat}`) continue
    let payload
    try { payload = typeof message.payload === 'string' ? JSON.parse(message.payload) : message.payload } catch { continue }
    if (payload?.requestId === requestId && payload.botAnswer && typeof message.body === 'string' && message.body.trim()) return message.body
  }
  return null
}

export function findTranscriptAnswer(transcript, requestId) {
  if (!transcript || typeof transcript !== 'object' || transcript.state !== 'done') return null
  const entries = Array.isArray(transcript.entries) ? transcript.entries : []
  let start = -1
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'user' &&
        typeof entry.text === 'string' && entry.text.includes(requestId)) {
      start = index
    }
  }
  if (start < 0) return null
  let answer = null
  for (let index = start + 1; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'user') break
    if (entry?.kind === 'message' && entry.role === 'assistant' &&
        typeof entry.text === 'string' && entry.text.trim()) {
      answer = entry.text
    }
  }
  return answer
}

export function findTranscriptFailure(transcript, requestId) {
  if (!transcript || typeof transcript !== 'object') return null
  const entries = Array.isArray(transcript.entries) ? transcript.entries : []
  let start = -1
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'user' &&
        typeof entry.text === 'string' && entry.text.includes(requestId)) {
      start = index
    }
  }
  if (start < 0) return null
  for (let index = start + 1; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind === 'message' && entry.role === 'user') break
    if (entry?.kind === 'error' && typeof entry.text === 'string' && entry.text.trim()) {
      return entry.text.trim()
    }
  }
  return null
}

export function replyArgs(job) {
  return ['--profile', job.profile, 'chat', '+messages-reply', '--as', 'user',
    '--message-id', job.message,
    '--content', '-', '--body-stdin', '--ai-tag=true', '--wait-delivery',
    '--idempotency-key', job.id, '--yes', '--format', 'json']
}

export function ackReactionArgs(config, conversationId, messageId, emoji = '收到') {
  return ['--profile', config.profile, 'chat', '+messages-add-emoji',
    '--conversation-id', conversationId, '--msg-id', messageId,
    '--emoji', emoji, '--yes', '--format', 'json']
}

function isExecutable(path, platform = process.platform) {
  if (!existsSync(path)) return false
  try {
    if (platform === 'win32') return statSync(path).isFile()
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function resolveExecutable(command, options = {}) {
  if (!command) return command
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const envPath = options.envPath ?? process.env.PATH ?? ''
  if (command.includes('/') || command.includes('\\')) return isExecutable(command, platform) ? command : command
  const extensions = platform === 'win32'
    ? (options.pathExt ?? process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  const directories = [
    ...envPath.split(delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    '/usr/bin',
    '/bin'
  ].filter(Boolean)
  const unique = [...new Set(directories)]
  for (const directory of unique) {
    for (const extension of extensions) {
      const candidate = join(directory, command + extension)
      if (isExecutable(candidate, platform)) return candidate
    }
  }
  return command
}

function sanitizeCliMessage(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [已隐藏]')
    .replace(/\b(token|secret|password|authorization)\s*[:=]\s*\S+/gi, '$1=[已隐藏]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, match => /[0-9]/.test(match) && /[A-Za-z]/.test(match) ? '[已隐藏]' : match)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
}

function extractCliError(envelope) {
  if (!envelope || typeof envelope !== 'object') return ''
  const candidates = [
    envelope.error,
    envelope.error?.message,
    envelope.message,
    envelope.result?.error,
    envelope.result?.message
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return sanitizeCliMessage(candidate)
  }
  return ''
}

function runJson(binary, args, input = '', signal, options = {}) {
  return new Promise((resolve, reject) => {
    const timeoutMs = Number.isInteger(options?.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 65000
    const resolvedBinary = resolveExecutable(binary)
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedBinary)
    const child = spawn(resolvedBinary, args, {
      shell: useShell,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      ...(options?.cwd ? { cwd: options.cwd } : {})
    })
    let stdout = ''
    let stderr = ''
    let size = 0
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs)
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 4 * 1024 * 1024) child.kill('SIGTERM')
      else stdout += chunk
    })
    child.stderr.on('data', chunk => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', error => {
      clearTimeout(timer)
      if (signal?.aborted || error?.name === 'AbortError') reject(new Error('CLI 已取消'))
      else reject(new Error('无法启动 CLI，请检查路径或停止状态'))
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`CLI 超时（${Math.round(timeoutMs / 1000)} 秒）`))
        return
      }
      let envelope = null
      try { envelope = JSON.parse(stdout) } catch {}
      if (code === 0 && envelope && envelope.ok !== false && envelope.success !== false && !envelope.error) {
        resolve(envelope.result ?? envelope.data ?? envelope)
        return
      }
      const detail = extractCliError(envelope) || sanitizeCliMessage(stderr)
      if (detail) reject(new Error(`CLI 失败${typeof code === 'number' && code !== 0 ? `（退出码 ${code}）` : ''}：${detail}`))
      else reject(new Error('CLI 未返回明确成功结果；请检查登录、权限和原会话，不会自动重试'))
    })
  })
}

export { runJson }

export function deliveryConfirmed(result) {
  const id = typeof result?.messageId === 'string' && result.messageId
    ? result.messageId
    : (typeof result?.openMessageId === 'string' ? result.openMessageId : '')
  return ['delivered', 'confirmed', 'success', 'sent', 'accepted'].includes(String(result?.deliveryStatus ?? '').toLowerCase()) &&
    id.length > 0
}

export function profileAuthState(profile, now = Date.now()) {
  if (!profile || typeof profile !== 'object') return null
  const status = typeof profile.status === 'string' ? profile.status.trim().toLowerCase() : ''
  const expiredStatus = ['expired', 'invalid', 'revoked', 'logged_out', 'unauthorized'].includes(status)
  const refreshExp = Date.parse(typeof profile.refreshExpAt === 'string' ? profile.refreshExpAt : '')
  const accessExp = Date.parse(typeof profile.expiresAt === 'string' ? profile.expiresAt : '')
  const expiry = Number.isFinite(refreshExp) ? refreshExp : (Number.isFinite(accessExp) ? accessExp : NaN)
  if (expiredStatus || (Number.isFinite(expiry) && expiry <= now)) {
    return { level: 'expired', message: '钉钉账号登录已过期，请在终端运行 dws auth login 重新登录。' }
  }
  if (Number.isFinite(expiry)) {
    const remaining = expiry - now
    const days = Math.ceil(remaining / 86400000)
    if (remaining <= AUTH_EXPIRY_WARNING_DAYS * 86400000) {
      return { level: 'expiring', message: `钉钉账号登录凭证将在 ${Math.max(1, days)} 天内过期，请尽快运行 dws auth login 续期。` }
    }
  }
  if (status && status !== 'active') return { level: 'expiring', message: `钉钉账号登录状态异常（${status}），请检查或运行 dws auth login。` }
  return null
}

export function normalizeProfiles(result, now = Date.now()) {
  const values = Array.isArray(result) ? result : (result?.profiles ?? result?.result?.profiles ?? [])
  const seen = new Set()
  const profiles = []
  for (const profile of Array.isArray(values) ? values : []) {
    if (!profile || typeof profile !== 'object') continue
    const value = typeof profile.profile === 'string'
      ? profile.profile
      : (profile.corpId && profile.userId ? `${profile.corpId}:${profile.userId}` : '')
    if (!value || seen.has(value)) continue
    seen.add(value)
    const corp = typeof profile.corpName === 'string' && profile.corpName ? profile.corpName : '钉钉组织'
    const user = typeof profile.userName === 'string' && profile.userName ? profile.userName : profile.userId ?? value
    const entry = { value, label: `${corp} / ${user}` }
    if (typeof profile.status === 'string' && profile.status) entry.status = profile.status.slice(0, 32)
    if (typeof profile.expiresAt === 'string' && profile.expiresAt) entry.expiresAt = profile.expiresAt.slice(0, 64)
    if (typeof profile.refreshExpAt === 'string' && profile.refreshExpAt) entry.refreshExpAt = profile.refreshExpAt.slice(0, 64)
    const auth = profileAuthState(profile, now)
    if (auth) {
      entry.auth = auth.level
      entry.authMessage = auth.message
    }
    profiles.push(entry)
  }
  return profiles
}

export function normalizeBots(result) {
  const values = Array.isArray(result) ? result : (result?.bots ?? result?.result?.bots ?? [])
  const names = []
  const seen = new Set()
  for (const bot of Array.isArray(values) ? values : []) {
    const name = typeof bot === 'string' ? bot : (typeof bot?.name === 'string' ? bot.name : '')
    if (!name || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

function discoveryLists(result, keys) {
  const candidates = Array.isArray(result) ? [result] : [result, result?.data, result?.result]
  const lists = []
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      lists.push(candidate)
      continue
    }
    if (!candidate || typeof candidate !== 'object') continue
    for (const key of keys) {
      if (Array.isArray(candidate[key])) lists.push(candidate[key])
    }
  }
  return lists
}

function firstString(item, fields) {
  for (const field of fields) {
    if (typeof item?.[field] === 'string' && item[field].trim()) return item[field].trim()
  }
  return ''
}

function cleanHighlight(value) {
  return typeof value === 'string' ? [...new Set(value.replace(/<\/?[A-Za-z][^>]*>/g, '').split(/[,，]/).map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean))].join('，') : ''
}

export function normalizeConversationNames(result) {
  const names = new Map()
  for (const list of discoveryLists(result, ['groups', 'chats', 'conversations', 'conversationList', 'items'])) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = firstString(item, ['openConversationId', 'conversationId', 'open_conversation_id', 'conversation_id', 'id'])
      const name = cleanHighlight(firstString(item, ['name', 'title', 'conversationName', 'conversation_name']))
      if (id && name) names.set(id, { id, name })
      if (names.size >= MAX_DISCOVERY_OPTIONS) return [...names.values()]
    }
  }
  return [...names.values()]
}

export function normalizeGroups(result) {
  const groups = []
  const seen = new Set()
  for (const list of discoveryLists(result, ['groups', 'chats', 'conversations', 'conversationList', 'items'])) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      if (item.singleChat === true || item.single_chat === true) continue
      const conversationType = String(item.type ?? item.conversationType ?? item.chatMode ?? '').toLowerCase()
      if (['direct', 'single', 'singlechat', 'o2o', 'p2p'].includes(conversationType)) continue
      const id = firstString(item, [
        'openConversationId', 'conversationId', 'open_conversation_id', 'conversation_id', 'id'
      ])
      if (!id || seen.has(id)) continue
      seen.add(id)
      const rawCount = item.memberCount ?? item.member_count ?? item.memberNum
      const memberCount = typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.floor(rawCount)
        : undefined
      const lastMessageAt = firstString(item, [
        'lastMsgCreateAt', 'lastMessageAt', 'latestMessageTime', 'lastMessageTime', 'last_message_time'
      ])
      const group = {
        id,
        name: cleanHighlight(firstString(item, ['name', 'title', 'conversationName', 'conversation_name'])) || id
      }
      if (memberCount !== undefined) group.memberCount = memberCount
      if (lastMessageAt) group.lastMessageAt = lastMessageAt
      groups.push(group)
      if (groups.length >= MAX_DISCOVERY_OPTIONS) return groups
    }
  }
  return groups
}

function lastMessageTimestamp(group) {
  const value = Date.parse(group?.lastMessageAt ?? '')
  return Number.isFinite(value) ? value : 0
}

export function mergeGroupOptions(...lists) {
  const byId = new Map()
  for (const list of lists) {
    for (const group of Array.isArray(list) ? list : []) {
      if (!group || typeof group.id !== 'string' || !group.id) continue
      const existing = byId.get(group.id)
      if (!existing) {
        byId.set(group.id, { ...group })
        continue
      }
      if (group.name && group.name !== group.id) existing.name = group.name
      if (group.memberCount !== undefined) existing.memberCount = group.memberCount
      if (group.lastMessageAt) existing.lastMessageAt = group.lastMessageAt
    }
  }
  return [...byId.values()].sort((first, second) => {
    const timeDiff = lastMessageTimestamp(second) - lastMessageTimestamp(first)
    if (timeDiff) return timeDiff
    return first.name.localeCompare(second.name, 'zh-CN')
  })
}

export function normalizePeople(result, source) {
  const people = []
  const seen = new Set()
  const lists = discoveryLists(result, ['users', 'friends', 'members', 'contacts', 'items'])
  for (const candidate of [result, result?.data, result?.result]) {
    if (!candidate || Array.isArray(candidate) || typeof candidate !== 'object') continue
    if (Array.isArray(candidate.deptUserList)) {
      lists.push(candidate.deptUserList.map(entry => {
        const info = entry?.userInfo
        return info && typeof info === 'object' ? info : entry
      }))
    }
  }
  for (const list of lists) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = firstString(item, [
        'openDingTalkId', 'openDingtalkId', 'open_dingtalk_id', 'openDingTalkID', 'sender_open_dingtalk_id'
      ])
      if (!id || seen.has(id)) continue
      seen.add(id)
      const baseName = cleanHighlight(firstString(item, ['name', 'displayName', 'display_name', 'nickname', 'sender']))
      const nick = cleanHighlight(firstString(item, ['nick']))
      const cjk = /[\u3400-\u9fff]/
      const name = baseName && nick && cjk.test(nick) && !cjk.test(baseName)
        ? nick
        : (baseName || nick || id)
      const detail = cleanHighlight(firstString(item, ['title', 'role', 'department', 'deptName', 'orgName', 'mobile']))
      const person = { id, name }
      if (detail) person.detail = detail
      if (source) person.source = source
      people.push(person)
      if (people.length >= MAX_DISCOVERY_OPTIONS) return people
    }
  }
  return people
}

