export function reorderRules(rules, sourceId, targetId, after = false) {
  if (sourceId === targetId) return rules
  const source = rules.find(rule => rule.id === sourceId)
  if (!source || !rules.some(rule => rule.id === targetId)) return rules
  const next = rules.filter(rule => rule.id !== sourceId)
  const index = next.findIndex(rule => rule.id === targetId) + (after ? 1 : 0)
  next.splice(index, 0, source)
  return next.every((rule, i) => rule === rules[i]) ? rules : next
}
export function ids(value) {
  return [...new Set(String(value || '').split(/[,，、\r\n]+/).map(item => item.trim()).filter(Boolean))]
}
export function mergeOptions(current, incoming) {
  const result = new Map(current.map(item => [item.id, item]))
  for (const item of incoming) result.set(item.id, { ...result.get(item.id), ...item })
  return [...result.values()]
}
export function accountRules(rules) {
  return rules.map(rule => ({ ...rule, enabled: false, targets: [], allowedSenders: '' }))
}

export function pruneLabels(config) {
  const used = new Set()
  if (config.profile) used.add(config.profile)
  for (const rule of config.rules || []) {
    for (const id of rule.targets || []) used.add(id)
    for (const id of ids(rule.allowedSenders)) used.add(id)
  }
  const labels = Object.fromEntries(Object.entries(config.labels || {}).filter(([id]) => used.has(id)))
  return { ...config, labels }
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

export const MAX_PREFIXES = 20
export const MAX_TARGETS = 20
export const MAX_REPLY_PROMPT_CHARS = 1000
const AI_REPLY_PREFIX = '【AI助手回复，非本人】'

export function scopeCategory(kind) {
  if (kind === 'group' || kind === 'all-group') return 'group'
  if (kind === 'direct' || kind === 'all-direct') return 'direct'
  if (kind === 'at-me') return 'at-me'
  if (kind === 'sender') return 'sender'
  return 'group'
}

export function switchScopeCategory(rule, category) {
  if (!rule || scopeCategory(rule.kind) === category) return {}
  const nextKind = category === 'group'
    ? 'group'
    : category === 'direct'
      ? 'direct'
      : category === 'at-me'
        ? 'at-me'
        : ''
  if (!nextKind) return {}
  const isRegexMode = rule.matchMode === 'regex'
  const currentPrefixes = isRegexMode ? [] : parsePrefixes(rule.prefix)
  const isDefaultAi = !isRegexMode && currentPrefixes.length === 1 && currentPrefixes[0].toLowerCase() === '#ai'
  const targets = rule.kind === 'sender' && nextKind === 'direct' ? [...(rule.targets || [])] : []
  return {
    kind: nextKind,
    targets,
    ...(nextKind === 'direct' ? { allowedSenders: '' } : {}),
    ...(nextKind === 'at-me' && isDefaultAi
      ? { prefix: '' }
      : !isRegexMode && nextKind !== 'at-me' && !currentPrefixes.length
        ? { prefix: '#ai ' }
        : {})
  }
}

export function switchScopeTargetMode(rule, nextKind) {
  if (!rule || nextKind === rule.kind) return {}
  if (nextKind === 'group' || nextKind === 'all-group') {
    return { kind: nextKind, targets: [] }
  }
  if (nextKind === 'all-direct') {
    return { kind: 'all-direct', targets: [], allowedSenders: '' }
  }
  if (nextKind === 'direct') {
    const legacyAllow = rule.kind === 'all-direct' ? ids(rule.allowedSenders) : []
    const targets = legacyAllow.length > 0 && legacyAllow.length <= MAX_TARGETS ? legacyAllow : []
    return { kind: 'direct', targets, allowedSenders: '' }
  }
  return {}
}

export function normalizePrefixText(value) {
  return parsePrefixes(value).join(', ')
}

export function removePrefix(value, index) {
  return parsePrefixes(value).filter((_, position) => position !== index).join(', ')
}

export function duplicateRule(rule, newId) {
  return {
    ...rule,
    id: newId,
    name: `${rule.name || '规则'} 副本`.slice(0, 256),
    enabled: false,
    targets: [...(rule.targets || [])]
  }
}

const REGEX_LITERAL_RE = /^\/([\s\S]+)\/([a-z]*)$/
const ALLOWED_REGEX_FLAGS = /^[imsu]*$/
const CHAR_CLASS_RE = /\[(?:\\.|[^\]\\])*\]/g
const NESTED_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/

export function validateTriggerRegex(raw) {
  const source = typeof raw === 'string' ? raw.trim() : ''
  if (!source) return ''
  let pattern = source
  let flags = 'i'
  const literal = source.match(REGEX_LITERAL_RE)
  if (literal) {
    pattern = literal[1]
    const rawFlags = literal[2]
    if (!ALLOWED_REGEX_FLAGS.test(rawFlags)) {
      return '正则仅支持 i / m / s / u 标志（不要使用 g / y）。'
    }
    flags = [...new Set(rawFlags.split(''))].join('')
  }
  if (NESTED_QUANTIFIER_RE.test(pattern.replace(CHAR_CLASS_RE, '[]'))) {
    return '正则表达式包含嵌套量词，存在回溯性能风险，请简化表达式。'
  }
  let regex
  try {
    regex = new RegExp(pattern, flags)
  } catch {
    return '正则表达式语法无效。'
  }
  if (regex.test('')) {
    return '正则表达式不能匹配空字符串。'
  }
  return ''
}

export function normalizeTargetChatId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.startsWith('orca_session_id:')) return trimmed.slice('orca_session_id:'.length)
  if (trimmed.startsWith('chat:')) return trimmed.slice('chat:'.length)
  return trimmed
}

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/

export function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  const match = ISO_TIMESTAMP_RE.exec(trimmed)
  if (!match) return false
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  if (month < 1 || month > 12) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (day < 1 || day > daysInMonth[month - 1]) return false
  if (match[4] !== undefined) {
    const hour = Number(match[4]), minute = Number(match[5])
    const second = match[6] === undefined ? 0 : Number(match[6])
    if (hour > 23 || minute > 59 || second > 59) return false
    const zone = match[8]
    if (zone && zone !== 'Z') {
      const digits = zone.slice(1).replace(':', '')
      if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59) return false
    }
  }
  return Number.isFinite(Date.parse(trimmed))
}

export function validateRuleDraft(rule) {
  const issues = []
  if (!rule) return issues
  const matchMode = rule.matchMode ?? 'prefix'
  const rawPrefix = String(rule.prefix || '')
  const isRegex = matchMode === 'regex'
  const prefixes = isRegex ? [] : parsePrefixes(rawPrefix)
  if (rule.enabled) {
    if (!String(rule.name || '').trim()) issues.push('请填写规则名称。')
    if (!String(rule.bot || '').trim()) issues.push('请选择或手动填写 Orca Bot。')
    if (rule.kind === 'group' && !(rule.targets || []).length) issues.push('指定群聊规则请至少选择一个群。')
    if (rule.kind === 'direct' && !(rule.targets || []).length) issues.push('指定单聊规则请至少选择一位联系人。')
    if (rule.kind === 'sender' && !(rule.targets || []).length) issues.push('指定发送人规则请至少选择一位联系人。')
    if (rule.kind !== 'at-me') {
      if (isRegex && !rawPrefix.trim()) issues.push('该监听范围请填写触发正则。')
      if (!isRegex && !prefixes.length) issues.push('该监听范围请至少填写一个触发前缀。')
    }
  }
  if (rawPrefix.length > 256) issues.push(isRegex ? '触发正则过长（最多 256 字）。' : '触发前缀过长（最多 256 字）。')
  if (isRegex) {
    if (rawPrefix.includes(AI_REPLY_PREFIX)) issues.push('触发正则不能使用 AI 回复标记。')
    const regexError = validateTriggerRegex(rawPrefix)
    if (regexError) issues.push(regexError)
  } else {
    if (prefixes.length > MAX_PREFIXES) issues.push(`触发前缀最多 ${MAX_PREFIXES} 个（当前 ${prefixes.length} 个）。`)
    if (rawPrefix.trim().startsWith(AI_REPLY_PREFIX) || prefixes.some(trigger => trigger.startsWith(AI_REPLY_PREFIX))) {
      issues.push('触发前缀不能使用 AI 回复标记。')
    }
  }
  if (String(rule.replyPrompt || '').length > MAX_REPLY_PROMPT_CHARS) {
    issues.push(`回复要求不能超过 ${MAX_REPLY_PROMPT_CHARS} 字。`)
  }
  if (rule.matchMode !== undefined && !['prefix', 'contains', 'regex'].includes(rule.matchMode)) {
    issues.push('触发词匹配方式无效。')
  }
  const rawTargetChatId = String(rule.targetChatId ?? '').trim()
  if (rawTargetChatId) {
    const targetChatId = normalizeTargetChatId(rawTargetChatId)
    if (!targetChatId) {
      issues.push('目标会话 ID 格式错误。')
    } else {
      if (rule.mode !== 'exec') issues.push('仅执行（exec）模式才支持指定目标会话 ID')
      if (targetChatId.length > 128 || /[\s\0-\x1f\x7f]/.test(targetChatId)) {
        issues.push('目标会话 ID 不能超过 128 个字符且不能包含空白或控制字符。')
      }
    }
  }
  const rawExpiresAt = String(rule.expiresAt ?? '').trim()
  if (rawExpiresAt && !isValidIsoTimestamp(rawExpiresAt)) {
    issues.push('到期时间需为合法的 ISO-8601 时间戳。')
  }
  return issues
}

export function profileWarning(profiles, profileValue) {
  if (!profileValue) return null
  const profile = (profiles || []).find(item => item.value === profileValue)
  if (!profile?.auth) return null
  return {
    level: profile.auth,
    message: profile.authMessage || (profile.auth === 'expired'
      ? '钉钉账号登录已过期，请在终端运行 dws auth login 重新登录。'
      : '钉钉账号登录即将过期，请尽快运行 dws auth login 续期。')
  }
}


export function readableName(value) {
  const parts = [...new Set(String(value || '').split(/[,，]/).map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean))]
  return parts.filter(part => !parts.some(other => other !== part && other.endsWith(` ${part}`))).join('，')
}

export function formatShortTime(value, now = new Date()) {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = n => String(n).padStart(2, '0')
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(date, now)) return `今天 ${hm}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(date, yesterday)) return `昨天 ${hm}`
  const md = `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}/${md}`
}

export function formatJobMeta(job, { labels = {}, groups = [], timeText = '' } = {}) {
  const sender = job?.senderName || job?.sender || ''
  const rawConversation = String(job?.conversation || '')
  const hideConversation = Boolean(job?.simulated) || /^sim-(?:group|direct)-/.test(rawConversation)
  const conversation = hideConversation
    ? ''
    : (job?.conversationName || labels?.[rawConversation] || groups.find(item => item.id === rawConversation)?.name || rawConversation)
  const names = []
  for (const part of [sender, conversation]) {
    const label = readableName(part)
    if (label && !names.includes(label)) names.push(label)
  }
  if (timeText) names.push(timeText)
  return names.join(' · ')
}

export function diagnosticRuleLabel(rule) {
  const name = rule?.name || '未命名规则'
  const mode = rule?.mode === 'auto' ? '自动→强制审核' : rule?.mode === 'exec' ? '仅执行' : '审核'
  const bot = rule?.bot ? `Bot: ${rule.bot}` : '未设置 Bot'
  return `${name}（${mode} · ${bot}${rule?.enabled ? '' : ' · 已停用'}）`
}

export function diagnosticRuleActionHint(rule) {
  if (!rule) return '请选择一条规则后再手动触发。'
  if (!String(rule.bot || '').trim()) return '该规则未设置 Orca Bot，无法手动触发；请先在规则页补全并保存。'
  const disabled = rule.enabled ? '' : '该规则当前已停用，仍可手动触发。'
  if (rule.mode === 'auto') {
    return `${disabled}将使用 Bot「${rule.bot}」处理并生成回复；自动规则手动触发后会强制进入待审核，不会自动发送。`
  }
  if (rule.mode === 'exec') {
    return `${disabled}将使用 Bot「${rule.bot}」仅执行任务，完成后不回钉钉，也不贴「收到」表情。`
  }
  return `${disabled}将使用 Bot「${rule.bot}」生成回复草稿，需审核后才会发送到钉钉。`
}

export function defaultDiagnosticRuleId(entry, rules = []) {
  const list = Array.isArray(rules) ? rules : []
  return (list.find(rule => rule?.id === entry?.suggestedRuleId)?.id) ||
    (list.find(rule => rule?.enabled)?.id) ||
    list[0]?.id ||
    ''
}

export function canResetJobSession(job, rules = [], activeStatuses = new Set(['queued', 'working', 'sending'])) {
  if (!job || job.simulated || !job.hasSession || !job.sessionChat) return false
  if (activeStatuses.has(job.status)) return false
  const rule = (rules || []).find(item => item.id === job.ruleId)
  if (!rule || !['continuous', 'topic'].includes(rule.sessionMode)) return false
  if (job.sessionMapped === false) return false
  return true
}
