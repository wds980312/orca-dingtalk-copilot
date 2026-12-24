import test from 'node:test'
import assert from 'node:assert/strict'
import {
  reorderRules, ids, mergeOptions, accountRules, pruneLabels, parsePrefixes,
  normalizePrefixText, removePrefix, duplicateRule, validateTriggerRegex, validateRuleDraft,
  profileWarning, scopeCategory, switchScopeCategory, switchScopeTargetMode,
  formatJobMeta, canResetJobSession, diagnosticRuleLabel, diagnosticRuleActionHint, defaultDiagnosticRuleId,
  normalizeTargetChatId, isValidIsoTimestamp
} from '../panel/model.mjs'

const rules = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, enabled: true, targets: [id], allowedSenders: '' }))

test('rule reorder moves before or after a target without losing rules', () => {
  assert.deepEqual(reorderRules(rules, 'a', 'c').map(rule => rule.id), ['b', 'a', 'c', 'd'])
  assert.deepEqual(reorderRules(rules, 'a', 'c', true).map(rule => rule.id), ['b', 'c', 'a', 'd'])
  assert.deepEqual(reorderRules(rules, 'd', 'a').map(rule => rule.id), ['d', 'a', 'b', 'c'])
  assert.deepEqual(reorderRules(rules, 'c', 'b', true).map(rule => rule.id), ['a', 'b', 'c', 'd'])
  assert.equal(reorderRules(rules, 'a', 'a'), rules)
  assert.equal(reorderRules(rules, 'a', 'missing'), rules)
})

test('rule reorder is stable for a no-op move', () => {
  assert.equal(reorderRules(rules, 'b', 'c'), rules)
  assert.equal(reorderRules(rules, 'b', 'a', true), rules)
})

test('ids splits delimiters and deduplicates preserving order', () => {
  assert.deepEqual(ids('u1, u2，u1、\nu3\r\nu2'), ['u1', 'u2', 'u3'])
  assert.deepEqual(ids(''), [])
  assert.deepEqual(ids(null), [])
})

test('mergeOptions keeps existing order and merges fields by id', () => {
  const merged = mergeOptions([{ id: 'a', name: 'A', source: 'friend' }, { id: 'b', name: 'B' }], [{ id: 'a', name: 'A2', detail: 'd' }, { id: 'c', name: 'C' }])
  assert.deepEqual(merged, [
    { id: 'a', name: 'A2', source: 'friend', detail: 'd' },
    { id: 'b', name: 'B' },
    { id: 'c', name: 'C' }
  ])
})

test('accountRules disables rules and clears account-specific targets', () => {
  const result = accountRules([{ id: 'a', enabled: true, targets: ['g1'], allowedSenders: 'u1', name: 'keep' }])
  assert.deepEqual(result[0], { id: 'a', enabled: false, targets: [], allowedSenders: '', name: 'keep' })
  assert.equal(result[0] === accountRules(result)[0], false)
})

test('pruneLabels drops labels no longer referenced by the config', () => {
  const config = {
    profile: 'corp:me',
    rules: [{ targets: ['g1'], allowedSenders: 'u1,u2' }, { targets: ['g2'], allowedSenders: '' }],
    labels: { 'corp:me': 'Me', g1: 'Group', g2: 'G2', u1: 'U1', stale: 'Old' }
  }
  assert.deepEqual(pruneLabels(config).labels, { 'corp:me': 'Me', g1: 'Group', g2: 'G2', u1: 'U1' })
})

test('parsePrefixes splits comma/semicolon variants and dedupes case-insensitively', () => {
  assert.deepEqual(parsePrefixes('#ai, /bot，帮我; #AI；@我、'), ['#ai', '/bot', '帮我', '@我'])
  assert.deepEqual(parsePrefixes('  '), [])
  assert.deepEqual(parsePrefixes(undefined), [])
})

test('prefix helpers normalize, dedupe and remove chips', () => {
  assert.equal(normalizePrefixText(' #ai , /BOT，帮我, #AI '), '#ai, /BOT, 帮我')
  assert.equal(normalizePrefixText('  '), '')
  assert.equal(removePrefix('#ai, /bot, 帮我', 1), '#ai, 帮我')
  assert.equal(removePrefix('#ai', 0), '')
})

test('duplicateRule creates a disabled copy with a fresh id', () => {
  const source = { id: 'r1', name: '群规则', enabled: true, kind: 'group', targets: ['g1'], bot: 'Bot', prefix: '#ai ', allowedSenders: 'u1', mode: 'auto', sessionMode: 'continuous', replyPrompt: '简洁' }
  const copy = duplicateRule(source, 'r2')
  assert.equal(copy.id, 'r2')
  assert.equal(copy.name, '群规则 副本')
  assert.equal(copy.enabled, false)
  assert.deepEqual(copy.targets, ['g1'])
  assert.notEqual(copy.targets, source.targets)
  assert.equal(source.enabled, true)
})

test('validateRuleDraft reports inline issues for enabled rules', () => {
  const rule = { id: 'r1', name: '', enabled: true, kind: 'group', targets: [], bot: '', prefix: '', mode: 'review', sessionMode: 'continuous', replyPrompt: '' }
  const issues = validateRuleDraft(rule)
  assert.ok(issues.some(issue => issue.includes('规则名称')))
  assert.ok(issues.some(issue => issue.includes('Orca Bot')))
  assert.ok(issues.some(issue => issue.includes('至少选择一个群')))
  assert.ok(issues.some(issue => issue.includes('触发前缀')))
  assert.deepEqual(validateRuleDraft({ ...rule, enabled: false }), [])
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: Array.from({ length: 21 }, (_, i) => `#p${i}`).join(',') }).some(issue => issue.includes('最多 20')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '【AI助手回复，非本人】' }).some(issue => issue.includes('AI 回复标记')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '#ai', replyPrompt: 'a'.repeat(1001) }).some(issue => issue.includes('1000')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: 'bug', matchMode: 'bad' }).some(issue => issue.includes('匹配方式')))
  assert.deepEqual(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: 'bug', matchMode: 'contains' }), [])
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', kind: 'direct', targets: [], prefix: 'bug' }).some(issue => issue.includes('指定单聊')))
  assert.deepEqual(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', kind: 'direct', targets: ['alice'], prefix: 'bug' }), [])
  assert.deepEqual(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '\\bbug\\d*', matchMode: 'regex' }), [])
  assert.deepEqual(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '/DHRVI-\\d+/i', matchMode: 'regex' }), [])
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '', matchMode: 'regex' }).some(issue => issue.includes('触发正则')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '[', matchMode: 'regex' }).some(issue => issue.includes('语法无效')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '/foo/g', matchMode: 'regex' }).some(issue => issue.includes('标志')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '(a+)+', matchMode: 'regex' }).some(issue => issue.includes('嵌套量词')))
  assert.ok(validateRuleDraft({ ...rule, enabled: true, name: 'ok', bot: 'Bot', targets: ['g'], prefix: '.*', matchMode: 'regex' }).some(issue => issue.includes('空字符串')))
  assert.equal(validateTriggerRegex('([+-])+\\d'), '')
  assert.equal(validateTriggerRegex(''), '')
  assert.match(validateTriggerRegex('/foo/y'), /标志/)
  assert.match(validateTriggerRegex('('), /语法无效/)
  assert.equal(validateTriggerRegex('\\bbug\\d*|本周要?发版任务'), '')
  assert.equal(validateTriggerRegex('/DHRVI-\\d+/i'), '')
  assert.deepEqual(validateRuleDraft({ id: 'r', name: 'n', enabled: true, kind: 'direct', targets: ['alice'], bot: 'Bot', prefix: 'bug\\d*', matchMode: 'regex', mode: 'review' }), [])
})

test('profileWarning picks auth warnings for the active profile', () => {
  const profiles = [
    { value: 'corp:a', label: 'A', auth: 'expired', authMessage: '已过期，请运行 dws auth login' },
    { value: 'corp:b', label: 'B' }
  ]
  assert.equal(profileWarning(profiles, 'corp:a').level, 'expired')
  assert.equal(profileWarning(profiles, 'corp:b'), null)
  assert.equal(profileWarning(profiles, 'corp:missing'), null)
})


test('readable names deduplicate repeated aliases without dropping distinct people', async () => {
  const { readableName } = await import('../panel/model.mjs')
  assert.equal(readableName('Alex Chen 陈明,陈明'), 'Alex Chen 陈明')
  assert.equal(readableName('Alice,Alice，Bob'), 'Alice，Bob')
  assert.equal(readableName('Alice Wang,Wang Li'), 'Alice Wang，Wang Li')
})

test('formatShortTime formats today, yesterday, same-year and past-year timestamps', async () => {
  const { formatShortTime } = await import('../panel/model.mjs')
  const now = new Date(2026, 11, 17, 14, 30, 0)
  assert.equal(formatShortTime(new Date(2026, 11, 17, 9, 5, 0), now), '今天 09:05')
  assert.equal(formatShortTime(new Date(2026, 11, 16, 18, 45, 0), now), '昨天 18:45')
  assert.equal(formatShortTime(new Date(2026, 10, 3, 10, 0, 0), now), '11/03')
  assert.equal(formatShortTime(new Date(2025, 0, 8, 10, 0, 0), now), '2025/01/08')
  assert.equal(formatShortTime('', now), '')
  assert.equal(formatShortTime('invalid', now), '')
})

test('scopeCategory and scope transitions cleanly map the 3-category UI and legacy rules', () => {
  assert.equal(scopeCategory('group'), 'group')
  assert.equal(scopeCategory('all-group'), 'group')
  assert.equal(scopeCategory('direct'), 'direct')
  assert.equal(scopeCategory('all-direct'), 'direct')
  assert.equal(scopeCategory('at-me'), 'at-me')
  assert.equal(scopeCategory('sender'), 'sender')

  assert.deepEqual(switchScopeCategory({ kind: 'group', targets: ['g1'], allowedSenders: 'u1', prefix: '#ai ' }, 'group'), {})
  assert.deepEqual(
    switchScopeCategory({ kind: 'group', targets: ['g1'], allowedSenders: 'u1', prefix: 'bug', matchMode: 'contains' }, 'direct'),
    { kind: 'direct', targets: [], allowedSenders: '' }
  )
  assert.deepEqual(
    switchScopeCategory({ kind: 'sender', targets: ['alice', 'bob'], allowedSenders: '', prefix: 'bug', matchMode: 'contains' }, 'direct'),
    { kind: 'direct', targets: ['alice', 'bob'], allowedSenders: '' }
  )
  assert.deepEqual(
    switchScopeCategory({ kind: 'group', targets: ['g1'], allowedSenders: 'u1', prefix: '#ai ', matchMode: 'prefix' }, 'at-me'),
    { kind: 'at-me', targets: [], prefix: '' }
  )
  assert.deepEqual(
    switchScopeCategory({ kind: 'at-me', targets: ['g1'], allowedSenders: 'u1', prefix: '', matchMode: 'prefix' }, 'group'),
    { kind: 'group', targets: [], prefix: '#ai ' }
  )
  assert.deepEqual(
    switchScopeCategory({ kind: 'at-me', targets: [], allowedSenders: '', prefix: '', matchMode: 'regex' }, 'group'),
    { kind: 'group', targets: [] }
  )

  assert.deepEqual(switchScopeTargetMode({ kind: 'group', targets: ['g1'], allowedSenders: 'u1' }, 'all-group'), { kind: 'all-group', targets: [] })
  assert.deepEqual(switchScopeTargetMode({ kind: 'all-group', targets: [], allowedSenders: 'u1' }, 'group'), { kind: 'group', targets: [] })
  assert.deepEqual(switchScopeTargetMode({ kind: 'direct', targets: ['alice'], allowedSenders: '' }, 'all-direct'), { kind: 'all-direct', targets: [], allowedSenders: '' })
  assert.deepEqual(
    switchScopeTargetMode({ kind: 'all-direct', targets: [], allowedSenders: 'alice,bob' }, 'direct'),
    { kind: 'direct', targets: ['alice', 'bob'], allowedSenders: '' }
  )
  const many = Array.from({ length: 21 }, (_, i) => `u${i}`).join(',')
  assert.deepEqual(
    switchScopeTargetMode({ kind: 'all-direct', targets: [], allowedSenders: many }, 'direct'),
    { kind: 'direct', targets: [], allowedSenders: '' }
  )
})

test('formatJobMeta hides internal simulation conversation ids and deduplicates names', () => {
  assert.equal(
    formatJobMeta({
      simulated: true,
      senderName: '模拟测试',
      conversation: 'sim-direct-rule_dd31b619'
    }, { timeText: '2026/12/18 14:55:43' }),
    '模拟测试 · 2026/12/18 14:55:43'
  )
  assert.equal(
    formatJobMeta({
      senderName: 'Alice Zhang',
      conversationName: 'Alice Zhang',
      conversation: 'cid-direct'
    }, { timeText: '2026/12/18 10:30:54' }),
    'Alice Zhang · 2026/12/18 10:30:54'
  )
  assert.equal(
    formatJobMeta({
      senderName: 'Bob',
      conversation: 'cid-group'
    }, { groups: [{ id: 'cid-group', name: '测试群' }], timeText: '2026/12/18 11:00:00' }),
    'Bob · 测试群 · 2026/12/18 11:00:00'
  )
})

test('canResetJobSession only allows non-simulated mapped jobs on continuous rules', () => {
  const ruleList = [
    { id: 'r-cont', sessionMode: 'continuous' },
    { id: 'r-topic', sessionMode: 'topic' },
    { id: 'r-single', sessionMode: 'single' }
  ]
  const baseJob = {
    ruleId: 'r-cont',
    status: 'sent',
    hasSession: true,
    sessionChat: 'chat-1',
    sessionMapped: true
  }
  assert.equal(canResetJobSession(baseJob, ruleList), true)
  assert.equal(canResetJobSession({ ...baseJob, simulated: true }, ruleList), false)
  assert.equal(canResetJobSession({ ...baseJob, ruleId: 'r-single' }, ruleList), false)
  assert.equal(canResetJobSession({ ...baseJob, ruleId: 'r-topic' }, ruleList), true)
  assert.equal(canResetJobSession({ ...baseJob, ruleId: 'r-deleted' }, ruleList), false)
  assert.equal(canResetJobSession({ ...baseJob, sessionMapped: false }, ruleList), false)
  assert.equal(canResetJobSession({ ...baseJob, status: 'working' }, ruleList), false)
  assert.equal(canResetJobSession({ ...baseJob, hasSession: false }, ruleList), false)
})

test('normalizeTargetChatId trims and strips supported prefixes', () => {
  assert.equal(normalizeTargetChatId(null), '')
  assert.equal(normalizeTargetChatId(undefined), '')
  assert.equal(normalizeTargetChatId(123), '')
  assert.equal(normalizeTargetChatId('   '), '')
  assert.equal(normalizeTargetChatId('  chat-1  '), 'chat-1')
  assert.equal(normalizeTargetChatId('chat:chat-1'), 'chat-1')
  assert.equal(normalizeTargetChatId('orca_session_id:chat-1'), 'chat-1')
  assert.equal(normalizeTargetChatId('  chat: chat-1 '), ' chat-1')
  assert.equal(normalizeTargetChatId('chat:orca_session_id:x'), 'orca_session_id:x')
  assert.equal(normalizeTargetChatId('chat:'), '')
  assert.equal(normalizeTargetChatId('orca_session_id:'), '')
})

test('isValidIsoTimestamp accepts strict common ISO-8601 timestamps', () => {
  for (const value of [
    '2026-12-31',
    '2024-02-29',
    '2026-12-31T23:59',
    '2026-12-31T23:59:59',
    '2026-12-31T23:59:59.1',
    '2026-12-31T23:59:59.12',
    '2026-12-31T23:59:59.123',
    '2026-12-31T23:59:59Z',
    '2026-12-31T23:59:59+08:00',
    '2026-12-31T23:59:59+0800',
    '2026-12-31T23:59:59-05:30',
    ' 2026-12-31T23:59:59+08:00 '
  ]) {
    assert.equal(isValidIsoTimestamp(value), true, value)
  }
  for (const value of [
    null, undefined, 20261231, '', '   ', '2026-1-01', '2026-13-01', '2026-00-10',
    '2026-02-30', '2025-02-29', '2026-12-32', '2026-12-31T24:00', '2026-12-31T23:60',
    '2026-12-31T23:59:60', '2026-12-31T23:59:59.1234', '2026-12-31 23:59:59',
    '2026-12-31T23:59:59+24:00', '2026-12-31T23:59:59+08:60', '2026-12-31T23:59:59.',
    'not-a-date'
  ]) {
    assert.equal(isValidIsoTimestamp(value), false, String(value))
  }
})

test('validateRuleDraft validates targetChatId and expiresAt regardless of enabled', () => {
  const base = { id: 'r1', name: 'ok', enabled: true, kind: 'group', targets: ['g'], bot: 'Bot', prefix: 'bug', mode: 'exec', sessionMode: 'continuous', replyPrompt: '' }
  assert.deepEqual(validateRuleDraft(base), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: '', expiresAt: '' }), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: null, expiresAt: null }), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: 'chat-1', expiresAt: '2026-12-31T23:59:59+08:00' }), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: 'chat:chat-1' }), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: 'orca_session_id:chat-1' }), [])

  assert.ok(validateRuleDraft({ ...base, targetChatId: 'chat:' }).includes('目标会话 ID 格式错误。'))
  assert.ok(validateRuleDraft({ ...base, targetChatId: 'orca_session_id:' }).includes('目标会话 ID 格式错误。'))
  assert.ok(validateRuleDraft({ ...base, mode: 'review', targetChatId: 'chat-1' }).some(issue => issue.includes('仅执行（exec）模式')))
  assert.ok(validateRuleDraft({ ...base, mode: 'auto', targetChatId: 'chat-1' }).some(issue => issue.includes('仅执行（exec）模式')))
  assert.deepEqual(validateRuleDraft({ ...base, mode: 'review', targetChatId: '' }), [])
  assert.deepEqual(validateRuleDraft({ ...base, targetChatId: 'a'.repeat(128) }), [])
  assert.ok(validateRuleDraft({ ...base, targetChatId: 'a'.repeat(129) }).some(issue => issue.includes('128 个字符')))
  for (const bad of ['a b', 'a\tb', 'a\nb', 'a\u0000b', 'a\u007fb']) {
    assert.ok(validateRuleDraft({ ...base, targetChatId: bad }).some(issue => issue.includes('空白或控制字符')), JSON.stringify(bad))
  }

  assert.deepEqual(validateRuleDraft({ ...base, expiresAt: '2026-12-31' }), [])
  assert.ok(validateRuleDraft({ ...base, expiresAt: '2026-02-30' }).includes('到期时间需为合法的 ISO-8601 时间戳。'))
  assert.ok(validateRuleDraft({ ...base, expiresAt: 'tomorrow' }).includes('到期时间需为合法的 ISO-8601 时间戳。'))

  assert.deepEqual(validateRuleDraft({ ...base, enabled: false, targetChatId: 'orca_session_id:chat-1', expiresAt: '2026-12-31T23:59Z' }), [])
  assert.ok(validateRuleDraft({ ...base, enabled: false, targetChatId: 'chat:' }).some(issue => issue.includes('格式错误')))
  assert.ok(validateRuleDraft({ ...base, enabled: false, mode: 'review', targetChatId: 'chat-1' }).some(issue => issue.includes('仅执行（exec）模式')))
  assert.ok(validateRuleDraft({ ...base, enabled: false, expiresAt: 'bad' }).some(issue => issue.includes('ISO-8601')))
})

test('panel preserves targetChatId and expiresAt through rule transformations and patches', () => {
  const rule = {
    id: 'r1', name: '执行规则', enabled: true, kind: 'group', targets: ['g1'], bot: 'Bot',
    prefix: 'bug', allowedSenders: '', mode: 'exec', sessionMode: 'continuous',
    matchMode: 'contains', replyPrompt: '', targetChatId: 'orca_session_id:chat-1',
    expiresAt: '2026-12-31T23:59:59+08:00'
  }
  const copy = duplicateRule(rule, 'r2')
  assert.equal(copy.targetChatId, 'orca_session_id:chat-1')
  assert.equal(copy.expiresAt, '2026-12-31T23:59:59+08:00')
  assert.equal(copy.enabled, false)

  const [switched] = accountRules([rule])
  assert.equal(switched.targetChatId, 'orca_session_id:chat-1')
  assert.equal(switched.expiresAt, '2026-12-31T23:59:59+08:00')

  const pruned = pruneLabels({ profile: 'corp:me', rules: [rule], labels: {} })
  assert.equal(pruned.rules[0].targetChatId, 'orca_session_id:chat-1')
  assert.equal(pruned.rules[0].expiresAt, '2026-12-31T23:59:59+08:00')

  const other = { ...rule, id: 'r2', name: '第二条' }
  const reordered = reorderRules([rule, other], 'r1', 'r2', true)
  assert.deepEqual(reordered.map(item => [item.targetChatId, item.expiresAt]), [
    ['orca_session_id:chat-1', '2026-12-31T23:59:59+08:00'],
    ['orca_session_id:chat-1', '2026-12-31T23:59:59+08:00']
  ])

  // Simulate panel edit paths: changeRule spread patch, clone(draft), select mode change and save prune.
  let draft = structuredClone({ profile: 'corp:me', rules: [rule], labels: {} })
  const changeRule = (id, patch) => {
    draft = { ...draft, rules: draft.rules.map(item => item.id === id ? { ...item, ...patch } : item) }
  }
  changeRule('r1', { name: '改名' })
  changeRule('r1', { expiresAt: '2027-01-01T00:00:00Z' })
  changeRule('r1', { targetChatId: 'chat-2' })
  const saved = pruneLabels(structuredClone(draft))
  assert.equal(saved.rules[0].name, '改名')
  assert.equal(saved.rules[0].targetChatId, 'chat-2')
  assert.equal(saved.rules[0].expiresAt, '2027-01-01T00:00:00Z')
})

test('diagnostic manual trigger labels explain bot, action and default rule', () => {
  const auto = { id: 'auto', name: '自动规则', enabled: true, mode: 'auto', bot: 'BotA' }
  const exec = { id: 'exec', name: '执行规则', enabled: false, mode: 'exec', bot: 'BotB' }
  const review = { id: 'review', name: '', enabled: true, mode: 'review', bot: '' }
  assert.equal(diagnosticRuleLabel(auto), '自动规则（自动→强制审核 · Bot: BotA）')
  assert.equal(diagnosticRuleLabel(exec), '执行规则（仅执行 · Bot: BotB · 已停用）')
  assert.equal(diagnosticRuleLabel(review), '未命名规则（审核 · 未设置 Bot）')
  assert.match(diagnosticRuleActionHint(auto), /BotA/)
  assert.match(diagnosticRuleActionHint(auto), /强制进入待审核/)
  assert.match(diagnosticRuleActionHint(exec), /已停用/)
  assert.match(diagnosticRuleActionHint(exec), /不回钉钉/)
  assert.match(diagnosticRuleActionHint(review), /未设置 Orca Bot/)
  assert.match(diagnosticRuleActionHint(null), /请选择/)
  assert.equal(defaultDiagnosticRuleId({ suggestedRuleId: 'exec' }, [auto, exec]), 'exec')
  assert.equal(defaultDiagnosticRuleId({ suggestedRuleId: 'gone' }, [exec, auto]), 'auto')
  assert.equal(defaultDiagnosticRuleId({}, [exec]), 'exec')
  assert.equal(defaultDiagnosticRuleId({}, []), '')
})
