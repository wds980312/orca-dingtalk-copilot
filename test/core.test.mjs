import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaults, validateConfig, migrateLegacyConfig, scopesForRule, groupRulesByScope, listenerArgs,
  unwrapEvent, normalizeEvent, acceptEvent, matchPrefix, buildSimulationEvent, sessionKey, jobKey,
  replyArgs, findAnswer, findTranscriptAnswer, findTranscriptFailure, deliveryConfirmed, normalizeProfiles, normalizeBots,
  normalizeGroups, mergeGroupOptions, normalizePeople, parseIdList, parsePrefixes, MAX_PREFIXES,
  evaluateEvent, profileAuthState, reconnectDelayMs, RECONNECT_DELAYS_MS, MAX_RECONNECT_FAILURES,
  matchContent, isBareTrigger, AGGREGATION, aggregationKey, collectLookbackMessages,
  formatCombinedQuestion, pickAnchorMessage, isSubstantiveMessage, extractMediaRefs,
  isDuplicateResend, ackReactionArgs,
  parseTriggerRegex,
  analyzeTranscript, transcriptBaseline, sessionIsBusy,
  summarizeQuestionForTitle, buildJobChatTitle,
  extractQuotedInfo, extractIssueKeys, topicTextSimilarity, hasContinuationCue, pickTopicSessions,
  diagnoseUnmatchedEvent, TOPIC_SESSION_WINDOW_MS, REJECTION_REASON_LABELS,
  eventSafetyReason, manualTriggerQuestion, MAX_DIAGNOSTICS, MAX_DIAGNOSTIC_PAYLOAD_BYTES,
  MAX_TARGET_CHAT_ID, normalizeTargetChatId, isIsoTimestamp, isRuleExpired, expireRulesInConfig,
  LOW_FREQUENCY_RETRY_MS, SLEEP_WAKE_TICK_MS, SLEEP_WAKE_GAP_MS, isSleepWakeGap
} from '../src/core.mjs'

const rule = {
  id: 'one', name: 'test', enabled: true, kind: 'group', targets: ['cid'],
  bot: 'Bot', prefix: '#ai ', allowedSenders: 'alice,bob', mode: 'review',
  sessionMode: 'continuous', replyPrompt: ''
}
const event = {
  type: 'user_im_message_receive_group', message_id: 'msg', conversation_id: 'cid',
  sender_open_dingtalk_id: 'alice', content: '#ai hello'
}

test('configuration migrates legacy targets and validates explicit scopes', () => {
  const base = { ...defaults, profile: 'corp:user', rules: [rule] }
  assert.equal(validateConfig(base).rules[0].targets[0], 'cid')
  assert.equal('workdir' in validateConfig({ ...base, workdir: '/tmp' }), false)

  const legacy = migrateLegacyConfig({
    ...base,
    workdir: '/tmp',
    rules: [
      { ...rule, targets: undefined, target: 'cid' },
      { ...rule, id: 'allg', targets: [], kind: 'group' },
      { ...rule, id: 'alld', targets: [], kind: 'sender' }
    ]
  })
  const validatedLegacy = validateConfig(legacy)
  assert.deepEqual(validatedLegacy.rules[0].targets, ['cid'])
  assert.equal(validatedLegacy.rules[0].sessionMode, 'continuous')
  assert.equal(validatedLegacy.rules[0].replyPrompt, '')
  assert.equal(validatedLegacy.rules[1].kind, 'all-group')
  assert.deepEqual(validatedLegacy.rules[1].targets, [])
  assert.equal(validatedLegacy.rules[2].kind, 'all-direct')
  assert.deepEqual(validatedLegacy.rules[2].targets, [])

  assert.deepEqual(validateConfig({ ...base, rules: [{ ...rule, allowedSenders: '' }] }).rules[0].allowedSenders, '')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, kind: 'at-me', targets: [], prefix: '' }] }).rules[0].prefix, '')
  assert.deepEqual(validateConfig({ ...base, rules: [{ ...rule, kind: 'sender', targets: ['alice'], allowedSenders: 'ignored' }] }).rules[0].allowedSenders, '')
  assert.deepEqual(validateConfig({ ...base, rules: [{ ...rule, kind: 'direct', targets: ['alice'], allowedSenders: 'ignored' }] }).rules[0].allowedSenders, '')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, kind: 'direct', targets: ['alice'] }] }).rules[0].kind, 'direct')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, sessionMode: 'single', replyPrompt: '只给结论' }] }).rules[0].replyPrompt, '只给结论')
  assert.equal(validateConfig(base).rules[0].matchMode, 'prefix')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, matchMode: 'contains' }] }).rules[0].matchMode, 'contains')
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'other' }] }))
  assert.equal(migrateLegacyConfig(base).rules[0].matchMode, 'prefix')

  assert.throws(() => validateConfig({ ...base, profile: '' }))
  assert.throws(() => validateConfig({ ...base, rules: [rule, rule] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, targets: [] }] }), /指定群聊/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, kind: 'sender', targets: [] }] }), /指定发送人/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, kind: 'direct', targets: [] }] }), /指定单聊/)
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '\\bbug\\d*|本周要?发版任务' }] }).rules[0].prefix, '\\bbug\\d*|本周要?发版任务')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '([+-])+\\d' }] }).rules[0].matchMode, 'regex')
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '' }] }), /触发正则/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '[' }] }), /语法无效/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '/foo/g' }] }), /标志/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '.*' }] }), /空字符串/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, matchMode: 'regex', prefix: '(a+)+' }] }), /嵌套量词/)
  assert.deepEqual(parseTriggerRegex('\\bbug\\d*').regex.flags, 'i')
  assert.equal(parseTriggerRegex('/DHRVI-\\d+/').regex.flags, '')
  assert.equal(parseTriggerRegex('/DHRVI-\\d+/i').regex.flags, 'i')
  assert.match(parseTriggerRegex('/foo/g').error, /标志/)
  assert.match(parseTriggerRegex('(').error, /语法无效/)
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, targets: Array.from({ length: 21 }, (_, i) => `cid-${i}`) }] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, kind: 'group', prefix: '' }] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, kind: 'all-group', prefix: '' }] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, sessionMode: 'other' }] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, replyPrompt: 'a'.repeat(1001) }] }))
  assert.throws(() => validateConfig({ ...base, rules: [{ ...rule, replyPrompt: 'a\0b' }] }))
  assert.throws(() => validateConfig({ ...base, labels: { bad: 'x\ny' } }))
  assert.throws(() => validateConfig({
    ...base,
    rules: [
      { ...rule, id: 'a', targets: Array.from({ length: 20 }, (_, i) => `cid-${i}`) },
      { ...rule, id: 'b', targets: ['cid-extra'] }
    ]
  }), /同时最多监听/)

  const withDefaults = validateConfig(base)
  assert.equal(withDefaults.notifyReview, true)
  assert.equal(withDefaults.notifyAlerts, true)
  assert.equal(withDefaults.autoStart, false)
  assert.equal(withDefaults.autoCooldownSeconds, 0)
  assert.equal(withDefaults.autoDailyLimit, 0)
  const tuned = validateConfig({ ...base, notifyReview: false, notifyAlerts: false, autoStart: true, autoCooldownSeconds: 60, autoDailyLimit: 10 })
  assert.equal(tuned.notifyReview, false)
  assert.equal(tuned.autoStart, true)
  assert.equal(tuned.autoCooldownSeconds, 60)
  assert.equal(tuned.autoDailyLimit, 10)
  assert.throws(() => validateConfig({ ...base, notifyReview: 'yes' }))
  assert.throws(() => validateConfig({ ...base, autoStart: 1 }))
  assert.throws(() => validateConfig({ ...base, autoCooldownSeconds: -1 }))
  assert.throws(() => validateConfig({ ...base, autoCooldownSeconds: 86401 }))
  assert.throws(() => validateConfig({ ...base, autoDailyLimit: 1.5 }))
  assert.throws(() => validateConfig({ ...base, autoDailyLimit: 10001 }))
})

test('event evaluation reports why a message was ignored and reconnect backoff follows the schedule', () => {
  assert.equal(evaluateEvent({ ...rule, allowedSenders: 'eve' }, event).reason, 'whitelist')
  assert.equal(evaluateEvent(rule, { ...event, content: '#aihello' }).reason, 'prefix')
  assert.equal(evaluateEvent(rule, { ...event, messageAiSendFlag: 'dws' }).reason, 'ai-tag')
  assert.equal(evaluateEvent(rule, { ...event, conversation_id: 'other' }).reason, 'scope')
  assert.equal(evaluateEvent(rule, { ...event, type: 'user_im_message_receive_at' }).reason, 'type')
  assert.equal(evaluateEvent({ ...rule, enabled: false }, event).reason, 'disabled')
  assert.equal(evaluateEvent(rule, event).accepted, 'hello')
  assert.equal(evaluateEvent(rule, event).reason, null)

  assert.deepEqual(RECONNECT_DELAYS_MS, [3000, 10000, 30000, 60000])
  assert.equal(MAX_RECONNECT_FAILURES, 5)
  assert.equal(reconnectDelayMs(1), 3000)
  assert.equal(reconnectDelayMs(2), 10000)
  assert.equal(reconnectDelayMs(3), 30000)
  assert.equal(reconnectDelayMs(4), 60000)
  assert.equal(reconnectDelayMs(5), 60000)
  assert.equal(reconnectDelayMs(0), 3000)
  assert.equal(LOW_FREQUENCY_RETRY_MS, 300000)
  assert.equal(SLEEP_WAKE_TICK_MS, 30000)
  assert.equal(SLEEP_WAKE_GAP_MS, 90000)
  assert.equal(isSleepWakeGap(0, 90000), false)
  assert.equal(isSleepWakeGap(0, 90001), true)
  assert.equal(isSleepWakeGap(0, 120000), true)
  assert.equal(isSleepWakeGap(120000, 100000), false)
  assert.equal(isSleepWakeGap(0, Number.NaN), false)
  assert.equal(isSleepWakeGap(Number.POSITIVE_INFINITY, 1), false)
})

test('explicit group, all-group, sender, all-direct and at-me semantics work', () => {
  const multi = { ...rule, targets: ['cid', 'cid2'] }
  assert.equal(acceptEvent(multi, event), 'hello')
  assert.equal(acceptEvent(multi, { ...event, conversation_id: 'cid2' }), 'hello')
  assert.equal(acceptEvent(multi, { ...event, conversation_id: 'other' }), null)

  const allGroup = { ...rule, kind: 'all-group', targets: [], allowedSenders: '' }
  assert.equal(acceptEvent(allGroup, {
    ...event, type: 'user_im_message_receive_group_all', conversation_id: 'any', sender_open_dingtalk_id: 'anyone'
  }), 'hello')
  assert.equal(acceptEvent({ ...allGroup, allowedSenders: 'alice' }, { ...event, sender_open_dingtalk_id: 'eve' }), null)

  const sender = { ...rule, kind: 'sender', targets: ['alice', 'bob'], allowedSenders: '' }
  assert.equal(acceptEvent(sender, {
    ...event, type: 'user_im_message_receive_user', sender_open_dingtalk_id: 'bob', conversation_id: 'direct-1'
  }), 'hello')
  assert.equal(acceptEvent(sender, {
    ...event, type: 'user_im_message_receive_user', sender_open_dingtalk_id: 'eve', conversation_id: 'direct-1'
  }), null)

  const direct = { ...rule, kind: 'direct', targets: ['alice'], allowedSenders: '' }
  assert.equal(acceptEvent(direct, {
    ...event, type: 'user_im_message_receive_o2o', sender_open_dingtalk_id: 'alice', conversation_id: 'direct-1'
  }), 'hello')
  assert.equal(acceptEvent(direct, {
    ...event, type: 'user_im_message_receive_group', sender_open_dingtalk_id: 'alice', conversation_id: 'cid'
  }), null)
  assert.equal(evaluateEvent(direct, {
    ...event, type: 'user_im_message_receive_o2o', sender_open_dingtalk_id: 'eve', conversation_id: 'direct-1'
  }).reason, 'scope')

  const allDirect = { ...rule, kind: 'all-direct', targets: [], allowedSenders: '' }
  assert.equal(acceptEvent(allDirect, {
    ...event, type: 'user_im_message_receive_o2o_all', sender_open_dingtalk_id: 'eve', conversation_id: 'direct-2'
  }), 'hello')

  const atMe = { ...rule, kind: 'at-me', targets: [], prefix: '', allowedSenders: '' }
  assert.equal(acceptEvent(atMe, {
    ...event, type: 'user_im_message_receive_at', content: '请处理一下'
  }), '请处理一下')
  const limitedAtMe = { ...atMe, targets: ['cid'] }
  assert.equal(acceptEvent(limitedAtMe, { ...event, type: 'user_im_message_receive_at', content: '请处理' }), '请处理')
  const prefixedAtMe = { ...atMe, kind: 'at-me', targets: ['cid'], prefix: '#ai ', allowedSenders: '' }
  assert.equal(acceptEvent(prefixedAtMe, {
    ...event, type: 'user_im_message_receive_at', conversation_id: 'cid',
    content: '@Alice Chen #ai 帮我查一下'
  }), '帮我查一下')
  assert.equal(acceptEvent(prefixedAtMe, {
    ...event, type: 'user_im_message_receive_at', conversation_id: 'cid',
    content: '@Alice Chen 普通闲聊'
  }), null)
  assert.equal(acceptEvent(limitedAtMe, {
    ...event, type: 'user_im_message_receive_at', conversation_id: 'cid2', content: '请处理'
  }), null)
})

test('prefix matching is case-insensitive and separator-tolerant without glued matches', () => {
  assert.equal(matchPrefix('#ai hello', '#ai '), 'hello')
  assert.equal(matchPrefix('#AI：hello', '#ai '), 'hello')
  assert.equal(matchPrefix('#ai,hello', '#ai '), 'hello')
  assert.equal(matchPrefix('#ai\nhello', '#ai '), 'hello')
  assert.equal(matchPrefix('  #ai    hello', '#ai'), 'hello')
  assert.equal(matchPrefix('#aihello', '#ai'), null)
  assert.equal(matchPrefix('hello #ai world', '#ai'), null)
  assert.equal(matchPrefix('【AI助手回复，非本人】\n#ai loop', '#ai'), null)
  assert.equal(matchPrefix('hello', ''), 'hello')
  assert.equal(matchPrefix('   ', ''), null)
  assert.equal(acceptEvent(rule, { ...event, content: '#AI：你好' }), '你好')
  assert.equal(acceptEvent(rule, { ...event, content: '#aihello' }), null)
})

test('multiple trigger prefixes parse, validate and match longest first', () => {
  assert.deepEqual(parsePrefixes('#ai, /bot，帮我、@AI; #AI'), ['#ai', '/bot', '帮我', '@AI'])
  assert.deepEqual(parsePrefixes(' , ； '), [])
  assert.deepEqual(parsePrefixes(null), [])
  const base = { ...defaults, profile: 'corp:user', rules: [{ ...rule, prefix: '#ai, /bot，帮我' }] }
  assert.equal(validateConfig(base).rules[0].prefix, '#ai, /bot，帮我')
  assert.throws(() => validateConfig({
    ...base,
    rules: [{ ...rule, prefix: Array.from({ length: MAX_PREFIXES + 1 }, (_, i) => `/p${i}`).join(',') }]
  }), /最多|超过/)
  assert.equal(matchPrefix('/bot 查一下', '#ai, /bot，帮我'), '查一下')
  assert.equal(matchPrefix('帮我总结', '#ai, /bot，帮我'), '总结')
  assert.equal(matchPrefix('#ai-pro hello', '#ai, #ai-pro'), 'hello')
  assert.equal(matchPrefix('#aihello', '#ai, /bot'), null)
  assert.equal(acceptEvent({ ...rule, prefix: '#ai, /bot' }, { ...event, content: '/BOT：你好' }), '你好')
  const atEvent = {
    ...event, type: 'user_im_message_receive_at', content: '@小助手 /bot 帮忙看下'
  }
  assert.equal(acceptEvent({ ...rule, kind: 'at-me', targets: [], prefix: '#ai, /bot' }, atEvent), '帮忙看下')
  assert.equal(buildSimulationEvent({ ...rule, prefix: '/bot, #ai' }, 'hello').content, '/bot hello')
})

test('only precise sender, conversation, prefix and AI marker rules pass', () => {
  assert.equal(acceptEvent(rule, event), 'hello')
  for (const patch of [
    { sender_open_dingtalk_id: 'eve' }, { conversation_id: 'other' },
    { type: 'user_im_message_recall' }, { content: 'hello #ai x' },
    { message_id: '' }, { content: '【AI助手回复，非本人】\n#ai loop' },
    { content: '  【AI助手回复，非本人】\n#ai loop' },
    { messageAiSendFlag: true }, { messageAiSendFlag: 'true' }, { messageAiSendFlag: 1 }
  ]) assert.equal(acceptEvent(rule, { ...event, ...patch }), null)
})

test('wrapped and camelCase events normalize to the DWS field names', () => {
  const camel = {
    type: 'user_im_message_receive_group', messageId: 'msg', conversationId: 'cid',
    senderOpenDingTalkId: 'alice', text: '#ai hello'
  }
  assert.equal(acceptEvent(rule, camel), 'hello')
  assert.equal(acceptEvent(rule, { data: JSON.stringify(camel) }), 'hello')
  assert.equal(acceptEvent(rule, { data: camel }), 'hello')
  assert.equal(normalizeEvent({ data: camel }).message_id, 'msg')
  assert.equal(normalizeEvent({ type: 'event', event_type: 'user_im_message_receive_o2o', data: JSON.stringify({ ...camel, type: undefined }) }).type, 'user_im_message_receive_o2o')
  assert.equal(unwrapEvent({ data: '{"type":"wrapped"}' }).type, 'wrapped')
  assert.equal(jobKey('a', camel), jobKey('a', event))
})

test('real-world bug triage direct rule and release-list exec group rule match expected messages only', () => {
  const bugRule = {
    id: 'bug', name: '测试反馈 · Bug 排查', enabled: true, kind: 'direct', targets: ['tester-a', 'tester-b'],
    bot: '测试问题排查', prefix: 'bug, 问题, 排查, 报错, 异常, 缺陷, 修复, 确认, 看下, 优化, 查下, DHRVI-',
    allowedSenders: '', mode: 'auto', sessionMode: 'continuous', matchMode: 'contains', replyPrompt: ''
  }
  const directEvent = (overrides = {}) => ({
    type: 'user_im_message_receive_o2o', message_id: 'm1', conversation_id: 'dm-tester-b',
    sender_open_dingtalk_id: 'tester-b', content: 'bug1789咱们做的只留5个选项', ...overrides
  })
  const hit1 = evaluateEvent(bugRule, directEvent())
  assert.equal(hit1.matched, true)
  assert.equal(hit1.bare, false)
  assert.equal(hit1.accepted, 'bug1789咱们做的只留5个选项')

  const hitImg = evaluateEvent(bugRule, directEvent({ content: '[图片消息](mediaId=@img1)bug1789 咱们做的只留5个选项' }))
  assert.equal(hitImg.matched, true)
  assert.equal(hitImg.accepted, '[图片]bug1789 咱们做的只留5个选项')

  assert.equal(evaluateEvent(bugRule, directEvent({ content: 'DHRVI-2056 帮看下' })).matched, true)
  assert.equal(evaluateEvent(bugRule, directEvent({ content: 'debug 一下' })).reason, 'prefix')
  assert.equal(evaluateEvent(bugRule, directEvent({ content: 'bugfix 一下' })).reason, 'prefix')
  assert.equal(evaluateEvent(bugRule, directEvent({ type: 'user_im_message_receive_group', conversation_id: 'cid-dev' })).reason, 'type')
  assert.equal(evaluateEvent(bugRule, directEvent({ sender_open_dingtalk_id: 'mail-helper', content: 'JIRA bug 更新通知' })).reason, 'scope')
  assert.equal(evaluateEvent(bugRule, directEvent({ content: '【AI助手回复，非本人】\nbug1789 已排查' })).reason, 'ai-tag')

  const releaseRule = {
    id: 'rel', name: '周四发布 · 发版任务清单', enabled: true, kind: 'group', targets: ['cid-dev'],
    bot: '周四发布合并', prefix: '本周发版任务, 本周要发版任务',
    allowedSenders: 'sonia', mode: 'exec', sessionMode: 'single', matchMode: 'contains', replyPrompt: ''
  }
  const groupEvent = (overrides = {}) => ({
    type: 'user_im_message_receive_group', message_id: 'm2', conversation_id: 'cid-dev',
    sender_open_dingtalk_id: 'sonia', content: '本周发版任务：\n1. DHRVI-2100 薪资导出', ...overrides
  })
  assert.equal(evaluateEvent(releaseRule, groupEvent()).matched, true)
  assert.equal(evaluateEvent(releaseRule, groupEvent({ content: '本周要发版任务 如下' })).matched, true)
  assert.equal(evaluateEvent(releaseRule, groupEvent({ content: '@Jacky Luo http://example.local/browse/OEII-47 这个任务你要合并下代码' })).reason, 'prefix')
  assert.equal(evaluateEvent(releaseRule, groupEvent({ sender_open_dingtalk_id: 'other-user' })).reason, 'whitelist')
  assert.equal(evaluateEvent(releaseRule, groupEvent({ conversation_id: 'cid-other' })).reason, 'scope')
})

test('scopes create listeners per target and share identical scopes', () => {
  const multi = { ...rule, targets: ['cid', 'cid2'] }
  const sharing = { ...multi, id: 'two', targets: ['cid'], bot: 'Other' }
  const allGroup = { ...rule, id: 'allg', kind: 'all-group', targets: [], allowedSenders: '' }
  const sender = { ...rule, id: 'send', kind: 'sender', targets: ['alice', 'bob'], allowedSenders: '' }
  const directPeer = { ...rule, id: 'peer', kind: 'direct', targets: ['alice', 'bob'], allowedSenders: '' }
  const allDirect = { ...rule, id: 'direct', kind: 'all-direct', targets: [], allowedSenders: '' }
  const atMe = { ...rule, id: 'at', kind: 'at-me', targets: ['cid'], prefix: '', allowedSenders: '' }
  const groups = groupRulesByScope([multi, sharing, allGroup, sender, directPeer, allDirect, atMe])

  assert.equal(groups.length, 9)
  const cid = groups.find(group => group.key === 'group:cid')
  const cid2 = groups.find(group => group.key === 'group:cid2')
  assert.deepEqual(cid.ruleIds, ['one', 'two'])
  assert.deepEqual(cid2.ruleIds, ['one'])

  const groupArgs = listenerArgs({ profile: 'corp:user' }, cid)
  assert.equal(groupArgs[groupArgs.indexOf('--kind') + 1], 'group')
  assert.equal(groupArgs[groupArgs.indexOf('--chat-id') + 1], 'cid')
  assert.equal(groupArgs[groupArgs.indexOf('--format') + 1], 'ndjson')
  assert.ok(!groupArgs.includes('--flatten'))

  const allGroupArgs = listenerArgs({ profile: 'corp:user' }, groups.find(group => group.key === 'all-group'))
  assert.equal(allGroupArgs[allGroupArgs.indexOf('--kind') + 1], 'all-group')
  assert.ok(!allGroupArgs.includes('--chat-id'))

  const senderArgs = listenerArgs({ profile: 'corp:user' }, { listenKind: 'sender', target: 'alice' })
  assert.equal(senderArgs[senderArgs.indexOf('--kind') + 1], 'sender')
  assert.equal(senderArgs[senderArgs.indexOf('--open-dingtalk-id') + 1], 'alice')

  const directArgs = listenerArgs({ profile: 'corp:user' }, { listenKind: 'all-direct', target: '' })
  assert.equal(directArgs[directArgs.indexOf('--kind') + 1], 'all-direct')
  assert.ok(!directArgs.includes('--open-dingtalk-id'))

  const peerArgs = listenerArgs({ profile: 'corp:user' }, { listenKind: 'direct', target: 'alice' })
  assert.deepEqual(peerArgs, [
    '--profile', 'corp:user', 'event', 'consume', 'user_im_message_receive_o2o',
    '--open-dingtalk-id', 'alice', '--flatten', '--format', 'ndjson'
  ])

  const atArgs = listenerArgs({ profile: 'corp:user' }, groups.find(group => group.key === 'at-me'))
  assert.equal(atArgs[atArgs.indexOf('--kind') + 1], 'at-me')
  assert.deepEqual(scopesForRule(allGroup).map(scope => scope.key), ['all-group'])
  assert.deepEqual(scopesForRule(sender).map(scope => scope.key), ['sender:alice', 'sender:bob'])
  assert.deepEqual(scopesForRule(directPeer).map(scope => scope.key), ['direct:alice', 'direct:bob'])
})

test('simulation events cover all explicit scopes and never bypass validation', () => {
  const groupEvent = buildSimulationEvent({ ...rule, targets: ['cid', 'cid2'], allowedSenders: 'alice' }, 'hello')
  assert.equal(groupEvent.type, 'user_im_message_receive_group')
  assert.equal(groupEvent.conversation_id, 'sim-group-one')
  assert.equal(groupEvent.sender_open_dingtalk_id, 'alice')
  assert.equal(groupEvent.content, '#ai hello')
  assert.equal(groupEvent.simulated, true)
  assert.equal(acceptEvent(rule, groupEvent), 'hello')

  const prefixed = buildSimulationEvent(rule, '#ai already prefixed')
  assert.equal(prefixed.content, '#ai already prefixed')

  const allGroup = buildSimulationEvent({ ...rule, kind: 'all-group', targets: [], allowedSenders: '' }, 'hello')
  assert.equal(allGroup.type, 'user_im_message_receive_group_all')
  assert.match(allGroup.conversation_id, /^sim-group-one$/)

  const sender = { ...rule, kind: 'sender', targets: ['alice', 'bob'], allowedSenders: '' }
  const senderEvent = buildSimulationEvent(sender, 'hello')
  assert.equal(senderEvent.type, 'user_im_message_receive_user')
  assert.equal(senderEvent.sender_open_dingtalk_id, 'alice')
  assert.throws(() => buildSimulationEvent({ ...sender, targets: [] }, 'hello'))

  const allDirect = buildSimulationEvent({ ...rule, kind: 'all-direct', targets: [], allowedSenders: '' }, 'hello')
  assert.equal(allDirect.type, 'user_im_message_receive_o2o_all')

  const directPeer = { ...rule, kind: 'direct', targets: ['alice', 'bob'], allowedSenders: '' }
  const directEvent = buildSimulationEvent(directPeer, 'hello')
  assert.equal(directEvent.type, 'user_im_message_receive_o2o')
  assert.equal(directEvent.sender_open_dingtalk_id, 'alice')
  assert.equal(directEvent.conversation_id, 'sim-direct-one')
  assert.equal(acceptEvent(directPeer, directEvent), 'hello')
  assert.throws(() => buildSimulationEvent({ ...directPeer, targets: [] }, 'hello'), /指定单聊/)

  const atMe = buildSimulationEvent({ ...rule, kind: 'at-me', targets: ['cid'], prefix: '', allowedSenders: '' }, 'hello')
  assert.equal(atMe.type, 'user_im_message_receive_at')
  assert.equal(atMe.conversation_id, 'sim-group-one')
  assert.equal(acceptEvent({ ...rule, kind: 'at-me', targets: ['cid'], prefix: '', allowedSenders: '' }, atMe), 'hello')
  assert.throws(() => buildSimulationEvent({ ...rule, enabled: false }, 'hello'))
})

test('dedup is account scoped and sessions isolate users, bots and groups', () => {
  assert.notEqual(jobKey('a', event), jobKey('b', event))
  const job = { profile: 'a', ruleId: 'one', bot: 'Bot', conversation: 'cid', sender: 'alice' }
  for (const patch of [{ sender: 'bob' }, { conversation: 'different' }, { bot: 'Other' }, { profile: 'b' }, { ruleId: 'two' }]) {
    assert.notEqual(sessionKey(job), sessionKey({ ...job, ...patch }))
  }
  assert.notEqual(sessionKey(job), sessionKey({ ...job, simulated: true }))
})

test('contains matching works across all scopes, keeps full text and avoids partial word hits', () => {
  const contains = { ...rule, matchMode: 'contains', prefix: 'bug, 看下, 问题, DHRVI-' }
  assert.equal(matchContent(contains, '请帮看下这个问题').matched, true)
  assert.equal(matchContent(contains, '请帮看下这个问题').question, '请帮看下这个问题')
  assert.equal(matchContent(contains, '请帮看下这个问题').bare, false)
  assert.equal(matchContent(contains, 'debug 一下').matched, false)
  assert.equal(matchContent(contains, 'bugfix 一下').matched, false)
  assert.equal(matchContent(contains, '123bug').matched, false)
  assert.equal(matchContent(contains, 'bug1789 咱们做的只留5个选项').matched, true)
  assert.equal(matchContent({ ...contains, prefix: 'v1' }, 'v12 升级').matched, false)
  assert.equal(matchContent(contains, '这是 DHRVI-2056 的截图').matched, true)
  assert.equal(matchContent(contains, 'BUG 什么意思').matched, true)
  assert.equal(matchContent(contains, '[图片消息](mediaId=@abc) 看下').question, '[图片] 看下')
  assert.equal(matchContent(contains, '[图片消息](mediaId=@abc) 看下').matched, true)
  const bare = matchContent(contains, '看下')
  assert.equal(bare.matched, true)
  assert.equal(bare.bare, true)
  assert.equal(isBareTrigger('bug', contains.prefix, 'contains'), true)
  assert.equal(isBareTrigger('[图片消息](mediaId=@abc) bug', contains.prefix, 'contains'), false)
  assert.equal(isBareTrigger('bug 详细报错', contains.prefix, 'contains'), false)
  const prefixBare = evaluateEvent({ ...rule, prefix: '#ai ' }, { ...event, content: '#ai' })
  assert.equal(prefixBare.matched, true)
  assert.equal(prefixBare.bare, true)
  const groupContains = { ...contains, kind: 'all-group', targets: [], allowedSenders: '' }
  assert.equal(evaluateEvent(groupContains, {
    ...event, type: 'user_im_message_receive_group_all', content: '大家帮忙看下这个报错'
  }).matched, true)
  const directContains = { ...contains, kind: 'all-direct', targets: [], allowedSenders: 'alice' }
  assert.equal(evaluateEvent(directContains, {
    ...event, type: 'user_im_message_receive_o2o_all', content: '这里有个问题'
  }).matched, true)
  const atMeContains = { ...contains, kind: 'at-me', targets: [], prefix: '看下, bug', allowedSenders: '' }
  assert.equal(evaluateEvent(atMeContains, {
    ...event, type: 'user_im_message_receive_at', content: '@Alice 帮我看下'
  }).matched, true)
})

test('regex triggers match masked content, keep full text and support simulation', () => {
  const regexRule = { ...rule, matchMode: 'regex', prefix: '\\bbug\\d*|本周要?发版任务' }
  const hit = matchContent(regexRule, 'Tester: bug1789 咱们做的只留5个选项')
  assert.equal(hit.matched, true)
  assert.equal(hit.question, 'Tester: bug1789 咱们做的只留5个选项')
  assert.equal(hit.bare, false)
  assert.equal(matchContent(regexRule, '普通聊天').matched, false)
  assert.equal(matchContent(regexRule, 'BUG111 复现').matched, true)
  assert.equal(matchContent({ ...regexRule, prefix: '/DHRVI-\\d+/' }, 'dhRVI-12').matched, false)
  assert.equal(matchContent({ ...regexRule, prefix: '/DHRVI-\\d+/i' }, 'dhRVI-12').matched, true)
  assert.equal(matchContent({ ...regexRule, prefix: '看下' }, '[图片消息](mediaId=@abc) 看下').question, '[图片] 看下')
  assert.equal(matchContent(regexRule, 'bug1789').bare, true)
  assert.equal(isBareTrigger('bug1789', regexRule.prefix, 'regex'), true)
  assert.equal(isBareTrigger('bug1789 详情', regexRule.prefix, 'regex'), false)
  assert.equal(evaluateEvent(regexRule, { ...event, content: '【AI助手回复，非本人】\nbug1789 循环' }).reason, 'ai-tag')

  const sim = buildSimulationEvent(regexRule, '本周发版任务 清单')
  assert.equal(sim.content, '本周发版任务 清单')
  assert.equal(sim.simulated, true)
  assert.throws(() => buildSimulationEvent(regexRule, '普通消息'), /未命中正则/)
  const atMe = { ...rule, kind: 'at-me', targets: [], prefix: '', allowedSenders: '', matchMode: 'regex' }
  assert.equal(acceptEvent(atMe, { ...event, type: 'user_im_message_receive_at', content: '请处理' }), '请处理')
  assert.throws(() => buildSimulationEvent({ ...atMe, matchMode: 'regex', prefix: 'y' }, 'x'), /未命中正则/)

  const directRegex = { ...regexRule, kind: 'direct', targets: ['alice'], allowedSenders: '' }
  assert.equal(evaluateEvent(directRegex, {
    ...event, type: 'user_im_message_receive_o2o', sender_open_dingtalk_id: 'alice',
    conversation_id: 'direct-1', content: 'bug1789 详情'
  }).accepted, 'bug1789 详情')

  const now = Date.now()
  const existing = [{
    profile: 'corp:user', conversation: 'direct-1', sender: 'alice',
    question: 'bug1789 咱们做的只留5个选项', mediaRefs: [], status: 'review', createdAt: new Date(now - 30_000).toISOString()
  }]
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'direct-1', sender: 'alice', question: 'bug1789 咱们做的只留5个选项', mediaRefs: []
  }, existing, regexRule, now), true)
  const anchor = pickAnchorMessage([
    { messageId: 'bare', content: 'bug1789', mediaRefs: [] },
    { messageId: 'text', content: 'bug1789 详细复现步骤', mediaRefs: [] }
  ], regexRule)
  assert.equal(anchor.messageId, 'text')
  assert.equal(isSubstantiveMessage({ content: 'bug1789', mediaRefs: [] }, regexRule), false)
  assert.equal(isSubstantiveMessage({ content: 'bug1789 详细复现步骤', mediaRefs: [] }, regexRule), true)
})

test('ai replies are rejected as ai-tag before whitelist and scope checks', () => {
  const allDirect = { ...rule, kind: 'all-direct', targets: [], allowedSenders: 'alice' }
  const aiEvent = { ...event, content: '【AI助手回复，非本人】\n#ai hello', sender_open_dingtalk_id: 'eve' }
  assert.equal(evaluateEvent(allDirect, aiEvent).reason, 'ai-tag')
})

test('aggregation lookback, combined formatting and anchor selection', () => {
  const now = 1_000_000
  const msgs = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    messageId: `m${n}`, content: n === 7 ? '看下' : `第${n}条`, at: now + n * 1000
  }))
  const current = { messageId: 'm7', content: '看下', at: now + 7000 }
  const lookback = collectLookbackMessages(msgs.slice(0, 6), current)
  assert.equal(lookback.length, AGGREGATION.lookbackMaxMessages)
  assert.deepEqual(lookback.map(item => item.messageId), ['m2', 'm3', 'm4', 'm5', 'm6'])
  const old = collectLookbackMessages([{ messageId: 'old', content: '旧消息', at: now - 61000 }], { messageId: 'm7', content: '看下', at: now })
  assert.deepEqual(old, [])

  const containsRule = { ...rule, matchMode: 'contains', prefix: '看下, bug' }
  const combined = [
    { messageId: 'a', content: '[图片消息](mediaId=@abc)', at: now, display: '[图片]' },
    { messageId: 'b', content: '看下', at: now + 1000, display: '看下' }
  ]
  assert.equal(isSubstantiveMessage(combined[0], containsRule), true)
  assert.equal(isSubstantiveMessage(combined[1], containsRule), false)
  assert.equal(pickAnchorMessage(combined, containsRule).messageId, 'a')

  const multiLowHigh = [
    { messageId: 'm-img', content: '[图片消息](mediaId=@shot1)实际一条都没有导入成功，提示导入成功了2条', at: now, mediaRefs: [{ mediaId: '@shot1' }] },
    { messageId: 'm-file', content: '[文件] 模板下载.xlsx fileId: abc', at: now + 1000, mediaRefs: [] },
    { messageId: 'm-num', content: '1668', at: now + 2000, mediaRefs: [] },
    { messageId: 'm-bare', content: 'bug', at: now + 3000, mediaRefs: [] }
  ]
  assert.equal(pickAnchorMessage(multiLowHigh, containsRule).messageId, 'm-img')

  const imgThenLongText = [
    { messageId: 'm-img', content: '[图片消息](mediaId=@shot1)', at: now, mediaRefs: [{ mediaId: '@shot1' }] },
    { messageId: 'm-text', content: '点击下载一直报500错误', at: now + 1000, mediaRefs: [] },
    { messageId: 'm-bare', content: '看下', at: now + 2000, mediaRefs: [] }
  ]
  assert.equal(pickAnchorMessage(imgThenLongText, containsRule).messageId, 'm-text')

  const triggerBeatsUntriggered = [
    { messageId: 'msg-cid', content: '#ai hello', at: now, mediaRefs: [] },
    { messageId: 'msg-alice-prefix', content: '#aihello', at: now + 100, mediaRefs: [] }
  ]
  assert.equal(pickAnchorMessage(triggerBeatsUntriggered, rule).messageId, 'msg-cid')
  const formatted = formatCombinedQuestion(combined.map(m => ({ ...m, content: m.display })))
  assert.match(formatted, /连续发送了 2 条消息/)
  assert.match(formatted, /\[消息 1/)
  assert.match(formatted, /\[图片\]/)
  assert.match(formatted, /看下/)
  assert.equal(formatCombinedQuestion([{ content: 'x' }], { singleQuestion: 'hello' }), 'hello')
  assert.equal(aggregationKey('p', { conversation_id: 'c', sender_open_dingtalk_id: 's' }),
    aggregationKey('p', { conversationId: 'c', senderOpenDingTalkId: 's' }))
})

test('media refs extract image markers and skip non-image attachments', () => {
  const refs = extractMediaRefs({
    message_id: 'm1', conversation_id: 'c1',
    content: '[图片消息](mediaId=@lQLP1)[图片](mediaId=@img2)[文件](mediaId=@file3)'
  })
  assert.deepEqual(refs.map(ref => ref.mediaId), ['@lQLP1', '@img2'])
  assert.equal(refs[0].messageId, 'm1')
  assert.equal(refs[0].conversationId, 'c1')
})

test('transcript analysis handles limited windows, fallback snapshots and manual interjections', () => {
  const pre = { state: 'done', limited: false, entries: [
    { kind: 'message', role: 'user', text: 'old request' },
    { kind: 'message', role: 'assistant', text: 'old answer' }
  ] }
  const baseline = transcriptBaseline(pre)
  const limited = { state: 'done', limited: true, entries: [
    { kind: 'message', role: 'user', text: 'new prompt msg_req' },
    { kind: 'message', role: 'assistant', text: 'new answer' }
  ] }
  assert.equal(analyzeTranscript(limited, 'msg_req', baseline).answer, 'new answer')
  assert.equal(analyzeTranscript(limited, 'msg_req', baseline).fallback, false)

  const rotated = { state: 'done', limited: true, entries: [
    { kind: 'message', role: 'assistant', text: 'old answer' },
    { kind: 'tool', name: 'shell', state: 'done' },
    { kind: 'message', role: 'assistant', text: 'rotated answer' }
  ] }
  const rotatedResult = analyzeTranscript(rotated, 'msg_req', baseline)
  assert.equal(rotatedResult.answer, 'rotated answer')
  assert.equal(rotatedResult.fallback, true)

  const working = { state: 'working', entries: [{ kind: 'message', role: 'user', text: 'new prompt msg_req' }] }
  assert.equal(analyzeTranscript(working, 'msg_req', baseline).answer, null)

  const manual = { state: 'done', entries: [
    { kind: 'message', role: 'user', text: 'new prompt msg_req' },
    { kind: 'message', role: 'user', text: '手动插话' },
    { kind: 'message', role: 'assistant', text: 'answer' }
  ] }
  const manualResult = analyzeTranscript(manual, 'msg_req', baseline)
  assert.equal(manualResult.manual, true)
  assert.equal(manualResult.answer, 'answer')
  assert.equal(sessionIsBusy({ state: 'working' }), true)
  assert.equal(sessionIsBusy({ state: 'done' }), false)
  assert.equal(sessionIsBusy({ nested: { working: true } }), true)
})

test('answers must match both request and exact chat', () => {
  const row = {
    type: 'status', thread_id: 'req', from_handle: 'orca_session_id:chat',
    payload: JSON.stringify({ requestId: 'req', botAnswer: {} }), body: 'answer'
  }
  assert.equal(findAnswer([row], 'req', 'chat'), 'answer')
  assert.equal(findAnswer([row], 'other', 'chat'), null)
  assert.equal(findAnswer([row], 'req', 'another'), null)
  assert.equal(findAnswer([{ ...row, payload: '{}' }], 'req', 'chat'), null)
})

test('transcript fallback matches the request and waits for a finished turn', () => {
  const entries = [
    { kind: 'message', role: 'user', text: 'old request msg_old' },
    { kind: 'message', role: 'assistant', text: 'old answer' },
    { kind: 'message', role: 'user', text: 'new request msg_new' },
    { kind: 'tool', name: 'shell', state: 'failed' },
    { kind: 'message', role: 'assistant', text: 'new answer' }
  ]
  assert.equal(findTranscriptAnswer({ state: 'done', entries }, 'msg_new'), 'new answer')
  assert.equal(findTranscriptAnswer({ state: 'working', entries }, 'msg_new'), null)
  assert.equal(findTranscriptAnswer({ state: 'done', entries }, 'msg_missing'), null)

  const failed = [
    { kind: 'message', role: 'user', text: 'request msg_failed' },
    { kind: 'error', text: "Codex couldn't finish this response. Open Details for more information." }
  ]
  assert.match(findTranscriptFailure({ state: 'done', entries: failed }, 'msg_failed'), /Codex couldn't finish/)
  assert.equal(findTranscriptFailure({ state: 'done', entries: failed }, 'msg_other'), null)
  assert.equal(findTranscriptFailure({ state: 'done', entries }, 'msg_new'), null)
})

test('reply uses exact source and stdin body with AI label enabled', () => {
  const args = replyArgs({ id: 'stable', profile: 'corp:user', conversation: 'cid', message: 'msg' })
  assert.ok(args.includes('--body-stdin'))
  assert.ok(args.includes('--ai-tag=true'))
  assert.ok(args.includes('--wait-delivery'))
  assert.ok(!args.includes('--group'))
  assert.equal(args[args.indexOf('--idempotency-key') + 1], 'stable')
  assert.equal(args[args.indexOf('--message-id') + 1], 'msg')
})

test('a task acceptance is not confirmed delivery', () => {
  assert.equal(deliveryConfirmed({ openTaskId: 'task' }), false)
  assert.equal(deliveryConfirmed({ deliveryStatus: 'unknown', messageId: 'id' }), false)
  assert.equal(deliveryConfirmed({ deliveryStatus: 'DELIVERED', messageId: 'id' }), true)
  assert.equal(deliveryConfirmed({ deliveryStatus: 'accepted', openMessageId: 'reply' }), true)
})

test('account, Bot, group and contact discovery accept real JSON shapes', () => {
  assert.deepEqual(normalizeProfiles({
    profiles: [
      { profile: 'corp:user', corpName: '公司', userName: 'Alice' },
      { corpId: 'corp2', userId: 'u2' },
      { profile: 'corp:user', corpName: '重复' }
    ]
  }), [
    { value: 'corp:user', label: '公司 / Alice' },
    { value: 'corp2:u2', label: '钉钉组织 / u2' }
  ])
  assert.deepEqual(normalizeBots({ bots: [{ name: '开发' }, { name: '开发' }, '评审'] }), ['开发', '评审'])
  assert.deepEqual(normalizeGroups({
    data: {
      chats: [
        {
          openConversationId: 'cid-1', title: '项目群', memberCount: 8,
          singleChat: false, lastMsgCreateAt: '2026-12-16T10:00:00+08:00'
        },
        { conversationId: 'cid-2', name: '测试群', memberCount: 2 },
        { openConversationId: 'cid-1', name: '重复群' },
        { openConversationId: 'direct-1', title: '单聊', singleChat: true }
      ]
    }
  }), [
    { id: 'cid-1', name: '项目群', memberCount: 8, lastMessageAt: '2026-12-16T10:00:00+08:00' },
    { id: 'cid-2', name: '测试群', memberCount: 2 }
  ])
  assert.deepEqual(normalizeGroups({
    conversationList: [{
      openConversationId: 'cid-atomic', title: '原子会话群', singleChat: false,
      lastMsgCreateAt: '2026-12-16T11:00:00+08:00'
    }, {
      openConversationId: 'cid-direct', title: '单聊', singleChat: true
    }]
  }), [{
    id: 'cid-atomic', name: '原子会话群', lastMessageAt: '2026-12-16T11:00:00+08:00'
  }])
  assert.deepEqual(mergeGroupOptions(
    [{ id: 'cid-1', name: '旧名', memberCount: 8 }, { id: 'cid-old', name: '无消息群' }],
    [
      { id: 'cid-1', name: '新名称', lastMessageAt: '2026-12-15T10:00:00+08:00' },
      { id: 'cid-2', name: '最近群', lastMessageAt: '2026-12-16T10:00:00+08:00' }
    ]
  ), [
    { id: 'cid-2', name: '最近群', lastMessageAt: '2026-12-16T10:00:00+08:00' },
    { id: 'cid-1', name: '新名称', memberCount: 8, lastMessageAt: '2026-12-15T10:00:00+08:00' },
    { id: 'cid-old', name: '无消息群' }
  ])
  assert.deepEqual(normalizePeople({
    users: [{ name: 'Bob', nick: 'Bob Example', openDingTalkId: 'id-1', role: '测试工程师' }],
    data: {
      friends: [
        { nick: '林澈', openDingTalkId: 'id-2' },
        { nick: '缺少开放 ID', userId: 'u3' },
        { openDingtalkId: 'id-1', name: '重复' }
      ]
    }
  }), [
    { id: 'id-1', name: 'Bob', detail: '测试工程师' },
    { id: 'id-2', name: '林澈' }
  ])
  assert.deepEqual(normalizePeople([
    { name: 'Sam Lin', nick: 'Sam Lin  林森', openDingTalkId: 'id-3', title: '测试工程师' }
  ], 'company'), [
    { id: 'id-3', name: 'Sam Lin 林森', detail: '测试工程师', source: 'company' }
  ])
  assert.deepEqual(normalizePeople({
    deptUserList: [{ userInfo: { name: '缺少开放 ID', userId: 'u4' } }]
  }), [])
  assert.deepEqual(parseIdList('a, b，c\n a、d'), ['a', 'b', 'c', 'd'])
})


test('discovery removes repeated comma-separated names', () => {
  assert.equal(normalizeGroups({ groups: [{ id: 'g', name: 'Alice,Alice，Bob' }] })[0].name, 'Alice，Bob')
})


test('conversation name discovery includes direct chats without adding them to group choices', async () => {
  const { normalizeConversationNames } = await import('../src/core.mjs')
  const result = { conversations: [{ conversationId: 'direct', title: 'Alice', singleChat: true }, { conversationId: 'group', title: 'Team' }] }
  assert.deepEqual(normalizeConversationNames(result), [{ id: 'direct', name: 'Alice' }, { id: 'group', name: 'Team' }])
  assert.deepEqual(normalizeGroups(result).map(item => item.id), ['group'])
})

test('duplicate resend detection catches active/recent resends without blocking new info or cancelled jobs', () => {
  const now = 2_000_000
  const r = { ...rule, matchMode: 'contains', prefix: 'bug, 看下' }
  const existing = [{
    profile: 'corp:user', conversation: 'cid', sender: 'alice', status: 'working',
    createdAt: new Date(now - 30_000).toISOString(),
    question: '用户在约 48 秒内连续发送了 4 条消息（按时间顺序）：\n[消息 1 · 16:28:00]\n[图片]实际一条都没有导入成功，提示导入成功了2条\n[消息 2 · 16:28:16]\n1668\n[消息 3 · 16:28:48]\nbug',
    mediaRefs: [{ mediaId: '@img1' }]
  }]
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '[图片]bug实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }]
  }, existing, r, now), true)
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '[图片]bug实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }, { mediaId: '@img2' }]
  }, existing, r, now), false, '附带新截图不算重复')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '看下 另一个导出页面报错',
    mediaRefs: []
  }, existing, r, now), false, '新问题不算重复')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '1668',
    mediaRefs: []
  }, existing, r, now), false, '过短消息不触发文本重复拦截')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }]
  }, [{ ...existing[0], status: 'cancelled' }], r, now), false, '已取消任务允许重发')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }]
  }, [{ ...existing[0], status: 'executed', createdAt: new Date(now - 30_000).toISOString() }], r, now), true, '近期已执行的仅执行任务应去重')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }]
  }, [{ ...existing[0], status: 'executed', createdAt: new Date(now - 180_000).toISOString() }], r, now), false, '超过窗口的已执行任务允许重发')
  assert.equal(isDuplicateResend({
    profile: 'corp:user', conversation: 'cid', sender: 'alice',
    question: '实际一条都没有导入成功，提示导入成功了2条',
    mediaRefs: [{ mediaId: '@img1' }]
  }, [{ ...existing[0], status: 'sent', createdAt: new Date(now - 180_000).toISOString() }], r, now), false, '超过窗口允许重发')
})

test('autoAckReaction config defaults to true, validates boolean and builds DWS args', () => {
  const validated = validateConfig({ ...defaults, profile: 'corp:user', rules: [rule] })
  assert.equal(validated.autoAckReaction, true)
  assert.equal(validateConfig({ ...defaults, profile: 'corp:user', autoAckReaction: false, rules: [rule] }).autoAckReaction, false)
  assert.throws(() => validateConfig({ ...defaults, profile: 'corp:user', autoAckReaction: 'yes', rules: [rule] }))
  const args = ackReactionArgs({ profile: 'corp:user' }, 'cid-1', 'msg-1')
  assert.deepEqual(args, [
    '--profile', 'corp:user', 'chat', '+messages-add-emoji',
    '--conversation-id', 'cid-1', '--msg-id', 'msg-1',
    '--emoji', '收到', '--yes', '--format', 'json'
  ])
})



test('chat titles include sender and cleaned question topic', () => {
  const directRule = { kind: 'direct', name: '测试反馈 · Bug 排查' }
  assert.equal(
    buildJobChatTitle({
      ruleName: '测试反馈 · Bug 排查', senderName: 'Alice Zhang',
      question: '[图片][图片]bug 测试环境，导出模板没有配置'
    }, directRule),
    '测试反馈 · Bug 排查｜Alice Zhang：bug 测试环境，导出模板没有配置'
  )
  assert.equal(
    buildJobChatTitle({
      ruleName: '测试反馈 · Bug 排查', senderName: 'Alice',
      question: '用户在约 2 秒内连续发送了 2 条消息（按时间顺序）：\n[消息 1]\n[图片]\n[消息 2 · 10:00:02]\n导出报表报错'
    }, directRule),
    '测试反馈 · Bug 排查｜Alice：导出报表报错'
  )
  assert.equal(
    buildJobChatTitle({
      ruleName: '周四发布 · 发版任务清单', senderName: 'Bob',
      question: '[图片]'
    }, { kind: 'group' }, '测试群'),
    '周四发布 · 发版任务清单｜测试群·Bob：图片反馈'
  )
  assert.equal(summarizeQuestionForTitle('帮看下 导出报表报错'), '帮看下 导出报表报错')
})


test('topic session mode validates and normalizes quoted message metadata', () => {
  const base = { ...defaults, profile: 'corp:user', rules: [{ ...rule, sessionMode: 'topic' }] }
  assert.equal(validateConfig(base).rules[0].sessionMode, 'topic')
  const normalized = normalizeEvent({
    type: 'user_im_message_receive_o2o',
    message_id: 'm1',
    conversation_id: 'cid',
    sender_open_dingtalk_id: 'alice',
    content: '还是不行',
    quotedMessage: { messageId: 'bot-reply-1', text: '请先检查 DHRVI-123 的配置', sender: 'alice' }
  })
  assert.equal(normalized.quotedMessage.messageId, 'bot-reply-1')
  assert.equal(extractQuotedInfo(normalized).text, '请先检查 DHRVI-123 的配置')
  assert.deepEqual(extractIssueKeys('看下 dhrvi-2003 和 DHRVI-2003，另外 x-1 不算'), ['DHRVI-2003'])
})

test('pickTopicSessions routes by quote, issue key and recent similar topic', () => {
  const now = Date.parse('2026-12-19T10:00:00.000Z')
  const pool = [
    {
      chat: 'chat-export', updatedAt: new Date(now - 5 * 60 * 1000).toISOString(),
      question: '导出报表报错，合同列表导出空白', issueKeys: ['DHRVI-2003'],
      messageIds: ['m-old-1'], replyMessageIds: ['reply-1']
    },
    {
      chat: 'chat-payroll', updatedAt: new Date(now - 30 * 60 * 1000).toISOString(),
      question: '薪资档案保存后金额丢失', issueKeys: ['DHRVI-2005'], messageIds: ['m-old-2']
    }
  ]
  assert.equal(pickTopicSessions(pool, { question: '这个问题再看下', quotedMessageId: 'reply-1' }, { now })[0].session.chat, 'chat-export')
  assert.equal(pickTopicSessions(pool, { question: 'DHRVI-2005 这里又报错了', issueKeys: ['DHRVI-2005'] }, { now })[0].session.chat, 'chat-payroll')
  assert.deepEqual(pickTopicSessions(pool, { question: 'DHRVI-9999 新问题', issueKeys: ['DHRVI-9999'] }, { now }), [])
  assert.equal(pickTopicSessions(pool, { question: '导出报表还是空白' }, { now })[0].session.chat, 'chat-export')
  assert.deepEqual(pickTopicSessions(pool, { question: '部门权限配置打不开' }, { now }), [])
  assert.deepEqual(pickTopicSessions(pool, { question: '导出报表又空白了' }, { now: now + TOPIC_SESSION_WINDOW_MS + 1000 }), [])
  assert.ok(topicTextSimilarity('导出报表报错', '导出报表还是报错') > 0.5)
  assert.equal(hasContinuationCue('还是不行'), true)
})

test('diagnoseUnmatchedEvent attributes the closest rule without mixing reasons', () => {
  const rules = [
    { id: 'a', name: '群规则', enabled: true, kind: 'group', targets: ['g1'], allowedSenders: 'u1', matchMode: 'contains', prefix: 'bug' },
    { id: 'b', name: '单聊规则', enabled: true, kind: 'direct', targets: ['alice'], matchMode: 'contains', prefix: '问题' }
  ]
  const directEvent = {
    type: 'user_im_message_receive_o2o',
    message_id: 'm1', conversation_id: 'cid', sender_open_dingtalk_id: 'alice', content: '随便说点'
  }
  const directResult = diagnoseUnmatchedEvent(rules, directEvent)
  assert.match(directResult.reason, new RegExp(REJECTION_REASON_LABELS.prefix))
  assert.match(directResult.reason, /单聊规则/)
  const groupOnly = diagnoseUnmatchedEvent([rules[0]], {
    type: 'user_im_message_receive_group', message_id: 'm2', conversation_id: 'g9',
    sender_open_dingtalk_id: 'u1', content: 'bug 看下'
  })
  assert.match(groupOnly.reason, new RegExp(REJECTION_REASON_LABELS.scope))
  assert.match(groupOnly.reason, /群规则/)
  assert.doesNotMatch(groupOnly.reason, /；/)
  const noRules = diagnoseUnmatchedEvent([{ ...rules[0], enabled: false }], directEvent)
  assert.equal(noRules.reason, REJECTION_REASON_LABELS.disabled)
  assert.equal(directResult.ruleId, 'b')
  assert.equal(noRules.ruleId, 'a')
})

test('manual trigger safety and question helpers preserve raw content and enforce bounds', () => {
  assert.equal(MAX_DIAGNOSTICS, 50)
  assert.equal(MAX_DIAGNOSTIC_PAYLOAD_BYTES, 128 * 1024)
  assert.equal(eventSafetyReason(event), null)
  assert.equal(eventSafetyReason({ ...event, content: '   ' }), 'invalid')
  assert.equal(eventSafetyReason({ ...event, message_id: undefined }), 'invalid')
  assert.equal(eventSafetyReason({ ...event, messageAiSendFlag: true }), 'ai-tag')
  assert.equal(eventSafetyReason({ ...event, content: '【AI助手回复，非本人】hello' }), 'ai-tag')
  assert.equal(matchContent(rule, '#ai hello', 'prefix').question, 'hello')
  assert.equal(manualTriggerQuestion(rule, { ...event, content: '#ai 精简问题' }), '精简问题')
  assert.equal(manualTriggerQuestion({ ...rule, matchMode: 'contains', prefix: 'bug' }, { ...event, content: '  看下 bug 详情  ' }), '看下 bug 详情')
  assert.equal(manualTriggerQuestion(rule, { ...event, content: '  未命中前缀保留原文  ' }), '未命中前缀保留原文')
  assert.equal(manualTriggerQuestion(rule, { ...event, content: '   ' }), '')
  assert.equal(manualTriggerQuestion(rule, { ...event, content: '字'.repeat(16001) }), '')
})

test('targetChatId defaults to empty, strips known prefixes and only allows exec mode', () => {
  assert.equal(MAX_TARGET_CHAT_ID, 128)
  assert.equal(normalizeTargetChatId(undefined), '')
  assert.equal(normalizeTargetChatId(null), '')
  assert.equal(normalizeTargetChatId(''), '')
  assert.equal(normalizeTargetChatId('   '), '')
  assert.equal(normalizeTargetChatId(' cid-1 '), 'cid-1')
  assert.equal(normalizeTargetChatId('chat:cid-2'), 'cid-2')
  assert.equal(normalizeTargetChatId('orca_session_id:chat-3'), 'chat-3')
  assert.equal(normalizeTargetChatId('chat:orca_session_id:x'), 'orca_session_id:x')
  assert.equal(normalizeTargetChatId('a'.repeat(128)), 'a'.repeat(128))

  for (const bad of [123, true, {}, [], ['cid']]) {
    assert.throws(() => normalizeTargetChatId(bad), /目标会话 ID 格式错误/)
  }
  assert.throws(() => normalizeTargetChatId('chat:'), /目标会话 ID 格式错误/)
  assert.throws(() => normalizeTargetChatId('orca_session_id:   '), /目标会话 ID 格式错误/)
  assert.throws(() => normalizeTargetChatId('a'.repeat(129)), /最多 128 个字符/)
  assert.throws(() => normalizeTargetChatId('cid with space'), /不能包含空白或控制字符/)
  assert.throws(() => normalizeTargetChatId('cid\tx'), /不能包含空白或控制字符/)
  assert.throws(() => normalizeTargetChatId('cid\u0000x'), /不能包含空白或控制字符/)
  assert.throws(() => normalizeTargetChatId('cid\u007fx'), /不能包含空白或控制字符/)

  const base = { ...defaults, profile: 'corp:user' }
  const defaulted = validateConfig({ ...base, rules: [rule] }).rules[0]
  assert.equal(defaulted.targetChatId, '')
  assert.equal(defaulted.expiresAt, '')

  const withTarget = validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'exec', targetChatId: 'chat:cid-exec' }]
  }).rules[0]
  assert.equal(withTarget.targetChatId, 'cid-exec')
  assert.equal(withTarget.mode, 'exec')

  assert.equal(validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'exec', targetChatId: 'orca_session_id:cid-exec' }]
  }).rules[0].targetChatId, 'cid-exec')

  assert.throws(() => validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'review', targetChatId: 'cid-exec' }]
  }), /仅执行（exec）模式才支持指定目标会话 ID/)
  assert.throws(() => validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'auto', targetChatId: 'orca_session_id:cid-exec' }]
  }), /仅执行（exec）模式才支持指定目标会话 ID/)
  assert.throws(() => validateConfig({
    ...base,
    rules: [{ ...rule, enabled: false, mode: 'review', targetChatId: 'cid-exec' }]
  }), /仅执行（exec）模式才支持指定目标会话 ID/)
  assert.throws(() => validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'exec', targetChatId: 'bad id' }]
  }), /目标会话 ID 格式错误/)
  assert.equal(validateConfig({
    ...base,
    rules: [{ ...rule, mode: 'exec', targetChatId: '   ' }]
  }).rules[0].targetChatId, '')
})

test('expiresAt validates strict ISO timestamps and defaults to empty', () => {
  for (const good of [
    '2026-12-23',
    '2026-12-23T10:00',
    '2026-12-23T10:00:00',
    '2026-12-23T10:00:00.5',
    '2026-12-23T10:00:00.123',
    '2026-12-23T10:00:00Z',
    '2026-12-23T10:00:00+08:00',
    '2026-12-23T10:00:00+0800',
    '2026-12-23T10:00:00-05:30',
    '2024-02-29',
    '2026-12-23T10:00+08:00'
  ]) {
    assert.equal(isIsoTimestamp(good), true, good)
  }
  for (const bad of [
    '', '   ', '2026-02-29', '2026-02-31', '2026-04-31', '2026-13-01', '2026-00-10',
    '2026-12-23T24:00', '2026-12-23T10:60', '2026-12-23T10:00:60',
    '2026-12-23T10:00:00+24:00', '2026-12-23T10:00:00+08:60',
    '2026-12-23T10:00:00.1234Z', '2026/12/23', '2026-12-23 10:00:00',
    '2026-12-23T10', 'tomorrow', null, undefined, 20261223
  ]) {
    assert.equal(isIsoTimestamp(bad), false, String(bad))
  }

  const base = { ...defaults, profile: 'corp:user' }
  assert.equal(validateConfig({ ...base, rules: [rule] }).rules[0].expiresAt, '')
  assert.equal(validateConfig({ ...base, rules: [{ ...rule, expiresAt: null }] }).rules[0].expiresAt, '')
  for (const value of ['2026-12-23T10:00:00Z', '2026-12-23T10:00:00+08:00', '2026-12-23T10:00']) {
    assert.equal(validateConfig({ ...base, rules: [{ ...rule, expiresAt: value }] }).rules[0].expiresAt, value)
  }
  assert.equal(validateConfig({
    ...base,
    rules: [{ ...rule, expiresAt: ' 2026-12-23T10:00:00Z ' }]
  }).rules[0].expiresAt, '2026-12-23T10:00:00Z')

  for (const bad of ['2026-02-31', 'tomorrow', '2026-12-23T25:00:00Z', 123, {}, 'x'.repeat(65)]) {
    assert.throws(() => validateConfig({
      ...base,
      rules: [{ ...rule, expiresAt: bad }]
    }), /到期时间需为合法的 ISO-8601 时间戳/)
  }
})

test('migrateLegacyConfig fills targetChatId and expiresAt defaults', () => {
  const migrated = migrateLegacyConfig({
    rules: [
      { ...rule, targetChatId: undefined, expiresAt: undefined },
      { ...rule, id: 'two', targetChatId: null, expiresAt: null },
      { ...rule, id: 'three', targetChatId: 'chat:cid-3', expiresAt: '2026-12-31T00:00:00Z' }
    ]
  })
  assert.equal(migrated.rules[0].targetChatId, '')
  assert.equal(migrated.rules[0].expiresAt, '')
  assert.equal(migrated.rules[1].targetChatId, '')
  assert.equal(migrated.rules[1].expiresAt, '')
  assert.equal(migrated.rules[2].targetChatId, 'chat:cid-3')
  assert.equal(migrated.rules[2].expiresAt, '2026-12-31T00:00:00Z')
})

test('expired rules are detected and disabled without mutating the input config', () => {
  const expiresAt = '2026-12-23T10:00:00Z'
  const boundary = Date.parse(expiresAt)
  const active = { ...rule, targetChatId: 'cid-target', expiresAt, extra: 'keep' }

  assert.equal(isRuleExpired(active, boundary - 1), false)
  assert.equal(isRuleExpired(active, boundary), true)
  assert.equal(isRuleExpired(active, boundary + 1), true)
  assert.equal(isRuleExpired({ ...active, enabled: false }, boundary + 1), false)
  assert.equal(isRuleExpired({ ...rule, expiresAt: '' }, boundary + 1), false)
  assert.equal(isRuleExpired({ ...rule, expiresAt: '   ' }, boundary + 1), false)
  assert.equal(isRuleExpired({ ...rule, expiresAt: 'not-a-date' }, boundary + 1), false)
  assert.equal(isRuleExpired({ ...rule, expiresAt: null }, boundary + 1), false)
  assert.equal(isRuleExpired(null, boundary), false)

  const other = { ...rule, id: 'two', expiresAt: '2099-01-01T00:00:00Z' }
  const config = { ...defaults, profile: 'corp:user', rules: [active, other] }

  const unchanged = expireRulesInConfig(config, boundary - 1)
  assert.equal(unchanged, config)

  const disabledOnly = { ...config, rules: [{ ...active, enabled: false }] }
  assert.equal(expireRulesInConfig(disabledOnly, boundary), disabledOnly)

  const snapshot = JSON.stringify(config)
  const expired = expireRulesInConfig(config, boundary)
  assert.notEqual(expired, config)
  assert.equal(expired.profile, 'corp:user')
  assert.equal(expired.rules.length, 2)
  assert.notEqual(expired.rules[0], active)
  assert.equal(expired.rules[0].enabled, false)
  assert.equal(expired.rules[0].targetChatId, 'cid-target')
  assert.equal(expired.rules[0].expiresAt, expiresAt)
  assert.equal(expired.rules[0].extra, 'keep')
  assert.equal(expired.rules[0].name, active.name)
  assert.equal(expired.rules[1], other)
  assert.equal(expired.rules[1].enabled, true)
  assert.equal(config.rules[0].enabled, true)
  assert.equal(JSON.stringify(config), snapshot)
})
