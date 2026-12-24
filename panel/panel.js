import {
  reorderRules, ids, mergeOptions, accountRules, pruneLabels, parsePrefixes,
  normalizePrefixText, removePrefix, duplicateRule, validateTriggerRegex, validateRuleDraft,
  profileWarning, readableName, formatShortTime, formatJobMeta, canResetJobSession,
  scopeCategory, switchScopeCategory, switchScopeTargetMode,
  diagnosticRuleLabel, diagnosticRuleActionHint, defaultDiagnosticRuleId
} from './model.mjs'

const api = window.orca.plugin
const $ = selector => document.querySelector(selector)
const scope = {
  group: '群聊 · 指定群',
  'all-group': '群聊 · 全部群',
  direct: '单聊 · 指定人',
  'all-direct': '单聊 · 全部人',
  'at-me': '@我的消息',
  sender: '指定发送人（旧版）'
}
const scopeHints = {
  group: '只监听已选群聊中的消息（最多 20 个群，每个群独立订阅）。群聊建议用“前缀匹配”或明确的触发词，减少日常聊天误触。',
  'all-group': '监听该账号所在全部群聊（仅占 1 个连接，自动覆盖未来新加入的群）。范围较大，建议同时设置发送人白名单和明确的触发词。',
  direct: '只监听所选联系人与你的私聊消息（最多 20 人，每人独立订阅），不包含群聊消息，也不会收到其他人的单聊或系统通知。',
  'all-direct': '监听所有人发给你的私聊消息（仅占 1 个连接，不含群聊）。会收到系统通知类私聊，请使用明确的触发词；如只听固定几人，建议上方切换为“指定联系人”。',
  'at-me': '只监听 @我 的消息；触发词可留空（留空表示所有 @我 消息都触发），可按需限定群和发送人白名单。',
  sender: '旧版范围：同时监听所选联系人的私聊和他们在任意群里的消息。如只想听私聊，可一键转为“单聊 · 指定联系人”。'
}
const matchModeHints = {
  contains: '消息任意位置出现任一触发词即匹配（不区分大小写，英文词防半个单词误触但允许后接数字如 bug1789），并保留完整正文交给 Bot。',
  prefix: '仅当消息开头是触发词时匹配，交给 Bot 的正文是触发词后面的内容；适合群聊防误触。',
  regex: '使用 JavaScript 正则匹配消息正文（默认忽略大小写，也支持 /表达式/i 写法），并保留完整正文交给 Bot。'
}
const statusNames = {
  queued: '排队中', working: 'Bot 处理中', review: '待审核', sending: '发送中',
  sent: '已送达', executed: '已执行', simulated: '模拟完成', rejected: '已忽略', cancelled: '已取消', unknown: '结果待确认'
}
const connectionNames = { ready: '已就绪', connecting: '连接中', reconnecting: '重连中', partial: '部分就绪', error: '异常', stopped: '已停止' }
const sourceNames = { recent: '最近单聊', company: '公司通讯录', friend: '个人好友', group: '群成员' }
const terminalStatuses = new Set(['sent', 'executed', 'rejected', 'simulated', 'cancelled'])
const activeStatuses = new Set(['queued', 'working', 'sending'])

let state, draft, selected = '', dirty = false, busy = false, tab = 'messages'
let options = { profiles: [], bots: [], groups: [], people: [], issues: [] }
let ruleDetail = false, ruleListScroll = 0, rulePageScroll = 0
let groupSort = 'recent'
let discovering = false, discoveringMore = false, discoveryVersion = 0, searchVersion = 0, searchTimer, historyTimer
let history = [], historyMore = true, historyLoading = false, historyTotal = null, messageFilter = 'all', messageQuery = '', historyVersion = 0, drag = null
let stageTimer, timeoutText = null, settingTexts = {}, saveNotice = ''
let lastDeleted = null, confirmIgnoreAll = false, editorStateUpdater = null
let openDiagnostics = false
let diagnosticTrigger = null, triggerNotice = null
const profileDrafts = new Map(), answers = new Map()
const clone = value => structuredClone(value)

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'class') node.className = value
    else if (key in node && !key.startsWith('aria-') && !key.startsWith('data-')) node[key] = value
    else node.setAttribute(key, value)
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined) node.append(child instanceof Node ? child : String(child))
  return node
}
const text = (value, cls = '') => el('span', { class: cls }, value)
const button = (label, action, attrs = {}) => el('button', { type: 'button', onclick: action, ...attrs }, label)
const row = (...children) => el('div', { class: 'row' }, ...children)
const card = (...children) => el('div', { class: 'card' }, ...children)
function field(label, control) { return el('label', { class: 'field' }, text(label), control) }
function select(label, value, items, change) {
  const control = el('select', { 'aria-label': label, onchange: () => change(control.value) })
  for (const item of items) control.append(el('option', { value: item.value, selected: value === item.value }, item.label))
  control.value = value
  return field(label, control)
}
function input(label, value, change, attrs = {}) {
  const control = el('input', { value, 'aria-label': label, oninput: () => change(control.value), ...attrs })
  return field(label, control)
}
function textarea(label, value, change, attrs = {}) {
  const control = el('textarea', { value, rows: 3, 'aria-label': label, oninput: () => change(control.value), ...attrs })
  return field(label, control)
}
function checkbox(label, checked, change) {
  const control = el('input', { type: 'checkbox', checked, onchange: () => change(control.checked) })
  return el('label', { class: 'check-row' }, control, label)
}
function disclosure(summaryContent, ...children) {
  const summary = el('summary', {}, summaryContent)
  return el('details', { class: 'disclosure' }, summary, el('div', { class: 'disclosure-body' }, ...children))
}
function error(value = '') {
  const node = $('#error')
  node.hidden = !value
  node.textContent = value
  if (value) {
    node.tabIndex = -1
    requestAnimationFrame(() => {
      node.scrollIntoView({ block: 'nearest' })
      node.focus({ preventScroll: true })
    })
  }
}
function announce(message) { $('#announce').textContent = message }

async function copyText(value) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {}
  try {
    const area = el('textarea', { value, style: 'position:fixed;left:-9999px;top:0' })
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

async function action(work) {
  if (busy) return
  busy = true; error(); renderSave()
  document.body.setAttribute('aria-busy', 'true')
  try { await work() } catch (failure) { error(failure.message || String(failure)) }
  finally {
    busy = false; document.body.removeAttribute('aria-busy')
    renderSave(); updateStatus(); updatePickers(); editorStateUpdater?.()
    if (tab === 'settings') renderSettings()
  }
}

function stageDraft() {
  clearTimeout(stageTimer)
  if (!draft || !state) return Promise.resolve()
  return api.request('bridge.stageDraft', { config: clone(draft), base: clone(state.config), dirty, selected }).catch(() => {})
}
function stageDraftSoon() {
  clearTimeout(stageTimer)
  stageTimer = setTimeout(() => { void stageDraft() }, 400)
}
function change(patch) {
  Object.assign(draft, patch)
  dirty = true; saveNotice = ''; renderSave(); editorStateUpdater?.(); stageDraftSoon()
}
function changeRule(id, patch) {
  change({ rules: draft.rules.map(rule => rule.id === id ? { ...rule, ...patch } : rule) })
  renderRows()
}

function updateStatus() {
  if (!state) return
  const counts = state.counts
  const trouble = Object.values(state.listeners || {}).filter(value => ['reconnecting', 'error', 'partial'].includes(value)).length
  const badge = $('#status')
  badge.setAttribute('role', 'button')
  badge.onclick = () => { ruleDetail = false; switchTab('rules') }
  badge.title = '查看监听规则'
  badge.tabIndex = 0
  badge.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') switchTab('rules') }
  badge.textContent = `${state.running ? '监听中' : '未启动'}${trouble ? ` · 监听异常 ${trouble}` : ''}${counts.review ? ` · 待审核 ${counts.review}` : ''}${counts.unknown ? ` · 待确认 ${counts.unknown}` : ''}`
  badge.className = `badge ${trouble || counts.unknown || counts.review ? 'status-warn' : state.running ? 'status-running' : 'status-idle'}`
  const line = document.querySelector('.run-line .listener-summary')
  if (line) {
    const values = Object.values(state.listeners || {})
    line.textContent = state.running ? ` · ${values.filter(value => value === 'ready').length}/${state.config.rules.filter(rule => rule.enabled).length} 个范围就绪 · 重连 ${values.filter(value => value === 'reconnecting').length} · 异常 ${values.filter(value => ['error', 'partial'].includes(value)).length}` : ' · 监听未运行'
  }
  const msgTab = document.querySelector('[data-tab="messages"]')
  if (msgTab) msgTab.textContent = counts.review ? `消息 (${counts.review})` : '消息'
}

function renderSave() {
  const target = $('#save-state'); target.replaceChildren()
  if (!draft) return
  if (!dirty) {
    target.hidden = tab === 'messages'
    target.className = 'save-bar is-clean'
    target.append(el('span', { class: 'save-label' }, '配置已保存'))
    if (saveNotice) target.append(el('span', { class: 'small muted save-notice' }, saveNotice))
    return
  }
  target.hidden = false
  target.className = 'save-bar is-dirty'
  target.append(
    el('span', { class: 'save-label' }, el('span', { class: 'save-dot', 'aria-hidden': 'true' }), '有未保存修改'),
    el('div', { class: 'save-actions' },
      button(busy ? '处理中…' : '保存配置', () => action(save), { disabled: busy, class: 'primary btn-sm' }),
      button('撤销修改', () => action(async () => {
        const changedAccount = draft.profile !== state.config.profile
        draft = clone(state.config); dirty = false; timeoutText = null; settingTexts = {}; saveNotice = ''; profileDrafts.clear(); cancelSearch()
        if (!draft.rules.some(rule => rule.id === selected)) selected = draft.rules[0]?.id || ''
        render(); await stageDraft()
        if (changedAccount) { options.groups = []; options.people = []; await discover() }
      }), { disabled: busy, class: 'btn-sm' })))
}

function acceptSnapshot(snapshot, reset = false) {
  state = snapshot
  if (!draft || reset || !dirty) {
    draft = clone(snapshot.config); dirty = false; timeoutText = null; settingTexts = {}
    if (reset) saveNotice = ''
    if (!draft.rules.some(rule => rule.id === selected)) selected = draft.rules[0]?.id || ''
  }
  updateStatus(); renderSave()
}

function validateNumberSetting(key, min, max, label) {
  if (settingTexts[key] === undefined) return null
  const raw = settingTexts[key]
  const parsed = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    return `${label}需为 ${min}–${max} 的整数`
  }
  return null
}

async function save() {
  const problems = []
  if (timeoutText !== null) {
    const seconds = Number(timeoutText)
    if (!/^\d+$/.test(timeoutText) || !Number.isInteger(seconds) || seconds < 30 || seconds > 3600) {
      problems.push('Bot 回复超时秒数需为 30–3600 的整数')
    } else {
      draft.timeoutSeconds = seconds
    }
  }
  for (const [key, min, max, label] of [
    ['autoCooldownSeconds', 0, 86400, '自动回复冷却'],
    ['autoDailyLimit', 0, 10000, '每日自动发送上限']
  ]) {
    const issue = validateNumberSetting(key, min, max, label)
    if (issue) problems.push(issue)
    else if (settingTexts[key] !== undefined) draft[key] = Number(settingTexts[key])
  }
  if (!problems.length) {
    for (const rule of draft.rules) {
      for (const issue of validateRuleDraft(rule)) problems.push(`${rule.name || '未命名规则'}：${issue}`)
    }
  }
  if (problems.length) throw new Error(problems.join('；'))
  clearTimeout(stageTimer)
  const result = await api.request('bridge.save', pruneLabels(clone(draft)))
  acceptSnapshot(result, true); settingTexts = {}; saveNotice = result.notice || ''; render(); void stageDraft()
  announce(saveNotice || '配置已保存')
}

function applyDiscovered(result, replacePeople = false) {
  options = {
    ...result,
    groups: mergeOptions(options.groups, result.groups || []),
    people: replacePeople
      ? mergeOptions(result.people || [], options.people.filter(person => person.source === 'group'))
      : mergeOptions(options.people, result.people || [])
  }
  updatePickers(); updateBotOptions()
  if (tab === 'settings') renderSettings()
  if (tab === 'messages' && !document.activeElement?.matches('input,textarea,select')) renderMessages()
}

async function discover({ refresh = false } = {}) {
  const version = ++discoveryVersion, profile = draft.profile
  discovering = true; discoveringMore = false; updatePickers()
  if (tab === 'settings') renderSettings()
  try {
    const first = await api.request('bridge.inspect', refresh ? { profile, refresh: true } : { profile, fast: true })
    if (version !== discoveryVersion || profile !== draft.profile) return
    applyDiscovered(first, !first.partial)
    if (!refresh && first.partial) {
      discovering = false; discoveringMore = true; updatePickers()
      if (tab === 'settings') renderSettings()
      const full = await api.request('bridge.inspect', { profile })
      if (version !== discoveryVersion || profile !== draft.profile) return
      applyDiscovered(full, true)
    }
  } catch (failure) {
    if (version === discoveryVersion) {
      options.issues = [failure.message || String(failure)]
      if (tab === 'settings') renderSettings()
      updatePickers()
    }
  } finally {
    if (version === discoveryVersion) {
      discovering = false; discoveringMore = false; updatePickers()
      if (tab === 'settings') renderSettings()
    }
  }
}

function cancelSearch() { clearTimeout(searchTimer); searchVersion++ }

function changeProfile(profile) {
  if (!profile) { renderSettings(); return }
  if (!/^[^:\s]+:[^:\s]+$/.test(profile)) { error('账号格式应为 corpId:userId'); return }
  if (profile === draft.profile) return
  if (state.counts.active) { error('仍有 Bot 任务处理中，完成或停止任务后再切换账号'); return }
  profileDrafts.set(draft.profile, { rules: clone(draft.rules), labels: clone(draft.labels || {}) })
  const cached = profileDrafts.get(profile)
  change({ profile, rules: cached?.rules || accountRules(draft.rules), labels: cached?.labels || {} })
  options.groups = []; options.people = []; options.issues = []; cancelSearch()
  render(); void discover()
}

function closeRuleMenus() {
  document.querySelectorAll('details.rule-more[open]').forEach(node => { node.open = false })
  document.querySelectorAll('.rule-menu').forEach(node => node.remove())
}

function switchTab(value) {
  tab = value; cancelSearch(); closeRuleMenus(); confirmIgnoreAll = false
  document.querySelectorAll('[data-tab]').forEach(node => node.setAttribute('aria-selected', String(node.dataset.tab === value)))
  for (const id of ['messages', 'rules', 'settings']) $(`#${id}`).hidden = value !== id
  render(); window.scrollTo(0, 0)
}
document.querySelectorAll('[data-tab]').forEach(node => node.addEventListener('click', () => switchTab(node.dataset.tab)))

function render() {
  renderSave(); updateStatus()
  if (!draft) return
  if (tab === 'rules') renderRules()
  else if (tab === 'settings') renderSettings()
  else renderMessages()
}

function chooseRule(id, reveal = false) {
  if (!ruleDetail) { ruleListScroll = $('#rule-list')?.scrollTop || 0; rulePageScroll = window.scrollY }
  ruleDetail = true
  selected = id; cancelSearch(); renderRules()
  if (reveal && tab === 'rules') {
    requestAnimationFrame(() => {
      const editor = $('#rule-editor')
      editor?.scrollIntoView({ behavior: 'auto', block: 'start' })
      const target = editor?.querySelector('input[aria-label="规则名称"]')
        || editor?.querySelector('input:not([type="checkbox"]), select, textarea')
      target?.focus({ preventScroll: true })
    })
  }
}

function addRule() {
  const rule = {
    id: `rule_${crypto.randomUUID()}`, name: '新规则', enabled: false, kind: 'group', targets: [],
    bot: options.bots[0] || '', prefix: 'bug, 看下, 报错', allowedSenders: '', mode: 'review',
    sessionMode: 'continuous', matchMode: 'contains', replyPrompt: '', targetChatId: '', expiresAt: ''
  }
  change({ rules: [...draft.rules, rule] }); chooseRule(rule.id, true)
}

function deleteRule(id) {
  const index = draft.rules.findIndex(rule => rule.id === id)
  if (index < 0) return
  const rule = draft.rules[index]
  lastDeleted = { rule: clone(rule), index }
  const rules = draft.rules.filter(item => item.id !== id)
  change({ rules })
  if (selected === id) selected = rules[Math.min(index, rules.length - 1)]?.id || ''
  renderRules()
  announce(`已删除规则「${rule.name || '未命名规则'}」，可撤销`)
}

function undoDelete() {
  if (!lastDeleted) return
  const { rule, index } = lastDeleted
  lastDeleted = null
  const rules = [...draft.rules]
  rules.splice(Math.min(index, rules.length), 0, rule)
  change({ rules })
  selected = rule.id
  renderRules()
  announce(`已恢复规则「${rule.name || '未命名规则'}」`)
}

function copyRule(id) {
  const index = draft.rules.findIndex(rule => rule.id === id)
  if (index < 0) return
  if (draft.rules.length >= 20) { error('最多 20 条规则'); return }
  const copy = duplicateRule(draft.rules[index], `rule_${crypto.randomUUID()}`)
  const rules = [...draft.rules]
  rules.splice(index + 1, 0, copy)
  change({ rules })
  chooseRule(copy.id, true)
  announce(`已复制规则为「${copy.name}」，副本默认停用`)
}

function localTest(id) {
  chooseRule(id, false)
  requestAnimationFrame(() => {
    const simulation = document.querySelector('#rule-editor textarea[aria-label="模拟消息内容"]')
    simulation?.scrollIntoView({ behavior: 'auto', block: 'center' })
    simulation?.focus({ preventScroll: true })
  })
}

function renderRules() {
  if (ruleDetail && draft.rules.some(rule => rule.id === selected)) {
    $('#rules').replaceChildren(el('div', { class: 'section-head' }, button('返回规则列表', () => { ruleDetail = false; renderRules(); $('#rule-list').scrollTop = ruleListScroll; window.scrollTo(0, rulePageScroll) }, { class: 'btn-sm' }), el('h2', {}, '规则详情')), el('div', { id: 'rule-editor' }))
    renderEditor(); return
  }
  ruleDetail = false
  const list = el('ol', { class: 'rule-list', id: 'rule-list', 'aria-label': '规则列表' })
  list.addEventListener('scroll', repositionRuleMenu, { passive: true })
  const nodes = [
    el('div', { class: 'section-head' }, el('h2', {}, '监听规则'), button('添加规则', addRule, { disabled: draft.rules.length >= 20 || busy, class: 'btn-sm' })),
    el('p', { class: 'muted small section-sub' }, '从上到下依次匹配，命中第一条规则后立即停止；按住左侧六点手柄拖拽调整顺序，保存后生效。')
  ]
  if (lastDeleted) {
    nodes.push(el('div', { class: 'undo-bar', role: 'status' },
      text(`已删除规则「${lastDeleted.rule.name || '未命名规则'}」${lastDeleted.rule.enabled ? '（已启用，保存后停止对应监听）' : ''}`, 'small'),
      button('撤销删除', undoDelete, { class: 'btn-sm' })))
  }
  if (options.issues?.length) nodes.push(el('p', { class: 'notice' }, options.issues.join('；')))
  nodes.push(list)
  $('#rules').replaceChildren(...nodes)
  renderRows(); renderEditor()
}

function openRuleMenu() {
  return document.querySelector('details.rule-more[open] > summary')
}

function repositionRuleMenu() {
  const trigger = openRuleMenu()
  const menu = document.querySelector('.rule-menu')
  if (!trigger || !menu) return
  const rect = trigger.getBoundingClientRect()
  if (rect.bottom < 0 || rect.top > window.innerHeight) { closeRuleMenus(); return }
  positionMenu(menu, trigger)
}

function positionMenu(menu, trigger) {
  if (!menu || !trigger) return
  const rect = trigger.getBoundingClientRect()
  const menuHeight = menu.offsetHeight || 120
  const menuWidth = menu.offsetWidth || 120
  const openUp = rect.bottom + menuHeight + 8 > window.innerHeight && rect.top > menuHeight + 8
  const top = openUp ? Math.max(8, rect.top - menuHeight - 4) : Math.min(window.innerHeight - menuHeight - 8, rect.bottom + 4)
  const right = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, window.innerWidth - rect.right))
  menu.style.position = 'fixed'
  menu.style.right = `${right}px`
  menu.style.left = 'auto'
  menu.style.top = `${Math.max(8, top)}px`
}

function renderRows(focusId) {
  const list = $('#rule-list'); if (!list) return
  closeRuleMenus()
  list.replaceChildren()
  draft.rules.forEach((rule, index) => {
    const handle = button('', () => {}, { class: 'drag-handle', 'aria-label': `拖拽排序：${rule.name}`, title: '拖拽排序；也可按 Alt + 上下方向键调整', 'data-handle': rule.id })
    handle.innerHTML = '<svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true" focusable="false"><circle cx="4" cy="4" r="1.6"/><circle cx="10" cy="4" r="1.6"/><circle cx="4" cy="9" r="1.6"/><circle cx="10" cy="9" r="1.6"/><circle cx="4" cy="14" r="1.6"/><circle cx="10" cy="14" r="1.6"/></svg>'
    handle.addEventListener('pointerdown', event => {
      if (busy || event.button !== 0 || draft.rules.length < 2) return
      closeRuleMenus()
      drag = { source: rule.id, startY: event.clientY, pointer: event.pointerId, active: false }
      handle.setPointerCapture(event.pointerId)
      event.preventDefault()
    })
    handle.addEventListener('keydown', event => {
      if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || busy) return
      event.preventDefault()
      const destination = draft.rules[index + (event.key === 'ArrowUp' ? -1 : 1)]
      if (destination) applyOrder(rule.id, destination.id, event.key === 'ArrowDown')
    })
    const toggle = el('input', {
      type: 'checkbox', checked: rule.enabled,
      'aria-label': `启用规则：${rule.name || '未命名规则'}`,
      title: rule.enabled ? '点击停用此规则' : '点击启用此规则',
      class: 'rule-toggle'
    })
    toggle.addEventListener('click', event => event.stopPropagation())
    toggle.addEventListener('change', () => changeRule(rule.id, { enabled: toggle.checked }))
    const summary = el('summary', { 'aria-label': `更多操作：${rule.name}`, title: '更多操作', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, '⋯')
    const details = el('details', { class: 'rule-more' }, summary)
    const menu = el('div', { class: 'menu rule-menu', role: 'menu', 'data-menu-for': rule.id, hidden: true },
      button('复制规则', () => { closeRuleMenus(); copyRule(rule.id) }),
      button('本地自测', () => { closeRuleMenus(); localTest(rule.id) }),
      button('删除规则', () => { closeRuleMenus(); deleteRule(rule.id) }, { class: 'danger' }))
    summary.addEventListener('click', event => {
      event.preventDefault()
      const opening = !details.open
      closeRuleMenus()
      if (opening) {
        details.open = true
        summary.setAttribute('aria-expanded', 'true')
        document.body.append(menu)
        menu.hidden = false
        positionMenu(menu, summary)
      }
    })
    const saved = state.config.rules.find(item => item.id === rule.id)
    const connection = !rule.enabled
      ? '已停用'
      : JSON.stringify(saved) !== JSON.stringify(rule)
        ? '待保存'
        : (connectionNames[state.listeners[rule.id]] || '未启动')
    const prefixes = rule.matchMode === 'regex' ? [] : parsePrefixes(rule.prefix)
    const prefixLabel = rule.matchMode === 'regex'
      ? (String(rule.prefix || '').trim() || '无')
      : (prefixes.length ? prefixes.join(' / ') : '无')
    const matchLabel = `${rule.matchMode === 'contains' ? '包含' : rule.matchMode === 'regex' ? '正则' : '前缀'} ${prefixLabel}`
    const body = el('div', { class: 'grow rule-body', onclick: () => chooseRule(rule.id, true) },
      el('div', { class: 'rule-title' },
        text(index + 1, 'badge'),
        button(rule.name || '未命名规则', event => { event.stopPropagation(); chooseRule(rule.id, true) }, { class: 'rule-name' }),
        text(rule.mode === 'auto' ? '自动' : rule.mode === 'exec' ? '仅执行' : '审核', `badge ${rule.mode === 'auto' ? 'mode-auto' : rule.mode === 'exec' ? 'mode-exec' : 'mode-review'}`),
        rule.enabled ? null : text('已停用', 'badge status-idle')),
      el('div', { class: 'rule-info', title: `${scope[rule.kind]} · ${rule.bot || '未选 Bot'} · ${matchLabel} · ${connection}` },
        `${scope[rule.kind]} · ${rule.bot || '未选 Bot'} · ${matchLabel} · ${connection}`))
    summary.addEventListener('blur', () => { /* keep menu open until click/escape */ })
    list.append(el('li', { class: `rule-row${selected === rule.id ? ' selected' : ''}${rule.enabled ? '' : ' is-disabled'}`, 'data-rule-id': rule.id }, handle, toggle, body, details))
  })
  if (!draft.rules.length) list.append(el('li', { class: 'empty' }, '暂无规则，点击“添加规则”开始。'))
  if (focusId) list.querySelector(`[data-handle="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true })
}

function applyOrder(source, target, after) {
  const next = reorderRules(draft.rules, source, target, after)
  if (next === draft.rules) return
  change({ rules: next }); renderRows(source)
  announce(`已调整顺序，${next.map(rule => rule.name).join('、')}；保存后生效。`)
}

function clearDrop() { document.querySelectorAll('.drop-before,.drop-after,.dragging').forEach(node => node.classList.remove('drop-before', 'drop-after', 'dragging')) }
window.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointer) return
  if (!drag.active && Math.abs(event.clientY - drag.startY) < 5) return
  drag.active = true; clearDrop()
  document.querySelector(`[data-rule-id="${CSS.escape(drag.source)}"]`)?.classList.add('dragging')
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-rule-id]')
  if (!target || target.dataset.ruleId === drag.source) { drag.target = null; return }
  const rect = target.getBoundingClientRect()
  drag.target = target.dataset.ruleId; drag.after = event.clientY > rect.top + rect.height / 2
  target.classList.add(drag.after ? 'drop-after' : 'drop-before')
  const list = $('#rule-list'), bounds = list.getBoundingClientRect()
  if (event.clientY > bounds.bottom - 25) list.scrollTop += 12
  if (event.clientY < bounds.top + 25) list.scrollTop -= 12
  event.preventDefault()
}, { passive: false })
window.addEventListener('pointerup', event => {
  if (!drag || event.pointerId !== drag.pointer) return
  const finished = drag; drag = null; clearDrop()
  if (finished.active && finished.target) applyOrder(finished.source, finished.target, finished.after)
})
window.addEventListener('pointercancel', () => { drag = null; clearDrop() })
window.addEventListener('resize', closeRuleMenus)
window.addEventListener('scroll', repositionRuleMenu, { passive: true })
window.addEventListener('keydown', event => { if (event.key === 'Escape') { drag = null; clearDrop(); closeRuleMenus() } })
document.addEventListener('click', event => { if (!event.target.closest('.rule-more') && !event.target.closest('.rule-menu')) closeRuleMenus() })

function updateBotOptions() {
  const node = document.querySelector('[aria-label="Orca Bot"]')
  if (!node) return
  const rule = draft.rules.find(item => item.id === selected)
  const names = [...new Set([...(options.bots || []), rule?.bot || ''])].filter(Boolean)
  node.replaceChildren(el('option', { value: '' }, '请选择 Bot'), ...names.map(name => el('option', { value: name, selected: name === rule?.bot }, name)))
  node.value = rule?.bot || ''
}

function labelsFor(choices, selectedIds) {
  const labels = { ...(draft.labels || {}) }
  for (const id of selectedIds) labels[id] = choices.find(item => item.id === id)?.name || labels[id] || id
  change({ labels })
}

function picker(rule, kind, property, allowEmpty = false, onCountChange = null) {
  const group = kind === 'group'
  let sourceFilter = 'all'
  let searchFeedback = ''
  const selectedIds = () => property === 'allowedSenders'
    ? ids(draft.rules.find(item => item.id === rule.id)?.allowedSenders)
    : draft.rules.find(item => item.id === rule.id)?.targets || []
  const getTargets = () => ['group', 'at-me'].includes(rule.kind)
    ? (draft.rules.find(item => item.id === rule.id)?.targets || []).slice(0, 5)
    : []
  const container = el('div', { class: 'picker-box', 'data-picker': kind, 'data-rule': rule.id, 'data-property': property })
  const badge = text('', 'muted small')
  const setSelected = (next, choices) => {
    labelsFor(choices, next)
    changeRule(rule.id, { [property]: property === 'allowedSenders' ? next.join(',') : next })
    onCountChange?.(next.length)
    container.update()
  }
  const clearButton = button('清空', () => {
    if (!selectedIds().length) return
    setSelected([], options[group ? 'groups' : 'people'])
  }, { class: 'btn-sm link-btn', title: '清空已选项目' })
  const head = el('div', { class: 'picker-head' },
    el('span', { class: 'picker-title' }, group ? '群聊范围' : '人员范围'),
    el('div', { class: 'picker-head-meta' }, badge, clearButton))

  const selectedChips = el('div', { class: 'picker-selected', 'aria-label': group ? '已选群聊' : '已选人员', hidden: true })
  const search = el('input', {
    type: 'search',
    class: 'picker-search',
    'aria-label': group ? '搜索群聊' : '搜索公司通讯录',
    placeholder: group ? '搜索群名…' : '搜索姓名或花名…'
  })
  const toolSelect = group
    ? el('select', { class: 'picker-tool-select', 'aria-label': '群聊排序', onchange: () => { groupSort = toolSelect.value; container.update() } },
      el('option', { value: 'recent', selected: groupSort === 'recent' }, '最近消息'),
      el('option', { value: 'name', selected: groupSort === 'name' }, '按群名'),
      el('option', { value: 'members', selected: groupSort === 'members' }, '按人数'))
    : el('select', { class: 'picker-tool-select', 'aria-label': '联系人来源', onchange: () => { sourceFilter = toolSelect.value; container.update() } },
      el('option', { value: 'all', selected: true }, '全部来源'),
      el('option', { value: 'recent' }, '最近单聊'),
      el('option', { value: 'company' }, '公司同事'),
      el('option', { value: 'friend' }, '个人好友'))
  if (group) toolSelect.value = groupSort
  const toolbar = el('div', { class: 'picker-toolbar' }, search, toolSelect)

  const list = el('div', { class: 'picker', role: 'group', 'aria-label': group ? '选择群聊' : '选择人员' })
  const hint = el('span', { class: 'picker-hint', 'aria-live': 'polite' })
  const refreshButton = button('刷新', () => action(() => discover({ refresh: true })), {
    class: 'btn-sm link-btn',
    title: group ? '重新读取群聊列表' : '重新读取最近单聊、本部门同事与好友'
  })
  const membersButton = !group && property === 'allowedSenders'
    ? button('读取群成员', () => action(async () => {
      const targets = getTargets()
      if (!targets.length) throw new Error('请先选择群聊')
      for (const groupId of targets) {
        const result = await api.request('bridge.listMembers', { profile: draft.profile, groupId })
        options.people = mergeOptions(options.people, result.people)
      }
      searchFeedback = '已补充所选群成员'
      updatePickers()
    }), { class: 'btn-sm link-btn', title: '最多读取前 5 个所选群的成员', hidden: !['group', 'at-me'].includes(rule.kind) })
    : null
  const footer = el('div', { class: 'picker-footer' }, hint, el('div', { class: 'picker-actions' }, membersButton, refreshButton))
  const shell = el('div', { class: 'picker-shell' }, selectedChips, toolbar, list, footer)
  container.append(head, shell)

  const defaultHint = () => {
    if (group) {
      if (discovering) return '正在加载群聊…'
      return options.groups.length ? `共 ${options.groups.length} 个群，输入关键词自动搜索` : '输入群名自动搜索钉钉'
    }
    if (discovering) return '正在加载联系人…'
    if (discoveringMore) return `已加载 ${options.people.length} 人，正在补充…`
    return options.people.length ? `共 ${options.people.length} 人，输入搜全公司` : '输入姓名自动搜全公司通讯录'
  }

  container.update = () => {
    const currentSelected = selectedIds(), query = search.value.trim().toLowerCase()
    if (!query) hint.textContent = searchFeedback || defaultHint()
    refreshButton.disabled = discovering || discoveringMore || busy
    if (membersButton) {
      membersButton.hidden = !['group', 'at-me'].includes(rule.kind)
      membersButton.disabled = discovering || discoveringMore || busy || !getTargets().length
    }
    clearButton.hidden = !currentSelected.length
    clearButton.disabled = busy

    let allChoices = group ? options.groups : options.people
    if (!group) {
      const hasGroupMembers = allChoices.some(item => item.source === 'group')
      const existingGroupOpt = toolSelect.querySelector('option[value="group"]')
      if (hasGroupMembers && !existingGroupOpt) toolSelect.append(el('option', { value: 'group' }, '群成员'))
      if (!hasGroupMembers && existingGroupOpt) {
        existingGroupOpt.remove()
        if (sourceFilter === 'group') { sourceFilter = 'all'; toolSelect.value = 'all' }
      }
    }
    if (group) allChoices = [...allChoices].sort((a, b) => {
      if (groupSort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
      if (groupSort === 'members') return (b.memberCount ?? -1) - (a.memberCount ?? -1) || a.name.localeCompare(b.name, 'zh-CN')
      return (Date.parse(b.lastMessageAt) || -Infinity) - (Date.parse(a.lastMessageAt) || -Infinity) || a.name.localeCompare(b.name, 'zh-CN')
    })
    allChoices = mergeOptions(allChoices, currentSelected.filter(id => !allChoices.some(item => item.id === id)).map(id => ({ id, name: draft.labels?.[id] || id })))

    selectedChips.replaceChildren(...currentSelected.map(id => {
      const item = allChoices.find(choice => choice.id === id)
      const label = readableName(item?.name || draft.labels?.[id] || id)
      return el('span', { class: 'chip picker-chip', 'data-selected-id': id },
        el('span', { class: 'picker-chip-label' }, label),
        button('×', () => setSelected(selectedIds().filter(existing => existing !== id), allChoices), {
          class: 'chip-remove',
          'aria-label': `移除 ${label}`,
          title: `移除 ${label}`
        }))
    }))
    selectedChips.hidden = !currentSelected.length

    const visible = allChoices.filter(item => {
      if (!group && sourceFilter !== 'all' && item.source !== sourceFilter) return false
      if (!query) return true
      return [item.name, readableName(item.name), item.detail, item.id].some(value => value?.toLowerCase().includes(query))
    })
    list.style.maxHeight = `${Math.min(280, Math.max(96, window.innerHeight * 0.32))}px`
    list.replaceChildren(...visible.map(item => {
      const checked = currentSelected.includes(item.id)
      const check = el('input', { type: 'checkbox', checked, value: item.id })
      check.addEventListener('change', () => {
        const current = selectedIds()
        const next = check.checked ? [...new Set([...current, item.id])] : current.filter(id => id !== item.id)
        setSelected(next, allChoices)
      })
      const shortTime = group && item.lastMessageAt ? formatShortTime(item.lastMessageAt) : ''
      const detail = group
        ? `${item.memberCount ?? '—'} 人${shortTime ? ` · ${shortTime}` : ''}`
        : `${sourceNames[item.source] || ''}${item.detail ? `${sourceNames[item.source] ? ' · ' : ''}${item.detail}` : ''}`
      return el('label', { class: `choice${checked ? ' selected' : ''}` }, check, el('span', {}, text(readableName(item.name)), detail ? el('div', { class: 'small muted' }, detail) : null))
    }))
    if (!visible.length) {
      const emptyText = discovering || discoveringMore
        ? (group ? '正在加载群聊…' : '正在加载联系人…')
        : query
          ? '暂无本地匹配项，可等待钉钉搜索或更换关键词。'
          : !group && sourceFilter !== 'all'
            ? '该来源下暂无联系人，可切回“全部来源”或直接搜索。'
            : '暂无可选项，可输入关键词搜索钉钉。'
      list.append(el('div', { class: 'empty' }, emptyText))
    }
    badge.textContent = currentSelected.length ? `已选 ${currentSelected.length} 项` : allowEmpty ? '不限制范围' : '至少选择一项'
  }

  search.addEventListener('input', () => {
    searchFeedback = ''
    container.update(); clearTimeout(searchTimer); const version = ++searchVersion
    const query = search.value.trim(), profile = draft.profile
    hint.textContent = query ? '正在搜索…' : defaultHint()
    if (!query) return
    searchTimer = setTimeout(async () => {
      try {
        const result = await api.request(group ? 'bridge.searchGroups' : 'bridge.searchUsers', { profile, query })
        if (version !== searchVersion || profile !== draft.profile || !container.isConnected) return
        const found = group ? result.groups : result.people
        if (group) options.groups = mergeOptions(options.groups, found)
        else options.people = mergeOptions(options.people, found)
        hint.textContent = found.length ? `找到 ${found.length} 项` : '钉钉无结果；已显示本地匹配'
        container.update()
      } catch (failure) { if (version === searchVersion && container.isConnected) hint.textContent = failure.message }
    }, 450)
  })

  container.update(); return container
}

function updatePickers() { document.querySelectorAll('[data-picker]').forEach(node => node.update?.()) }

function renderPrefixChips(container, warning, value, kind, matchMode = 'prefix', onRemove = null) {
  if (matchMode === 'regex') {
    container.replaceChildren()
    container.hidden = true
    const trimmed = String(value || '').trim()
    let message = ''
    if (!trimmed && kind !== 'at-me') message = '请填写触发正则，例如：\\bbug\\d*|看下'
    else if (trimmed) message = validateTriggerRegex(trimmed)
    warning.textContent = message
    warning.hidden = !message
    return
  }
  const prefixes = parsePrefixes(value)
  container.replaceChildren(...prefixes.map((item, index) => el('span', { class: 'chip' },
    item,
    onRemove ? button('×', event => { event.stopPropagation(); onRemove(index) }, {
      class: 'chip-remove', 'aria-label': `删除前缀 ${item}`, title: `删除前缀 ${item}`
    }) : null)))
  container.hidden = !prefixes.length
  let message = ''
  if (prefixes.length > 20) message = `已填写 ${prefixes.length} 个前缀，最多支持 20 个。`
  else if (!prefixes.length && kind !== 'at-me') message = '至少填写一个触发前缀，多个前缀用逗号分隔。'
  warning.textContent = message
  warning.hidden = !message
}

function numberSetting(key, label, min, max) {
  const valueText = settingTexts[key] ?? String(draft[key] ?? 0)
  const hint = el('p', { class: 'small danger-text', hidden: true }, `请输入 ${min}–${max} 之间的整数。`)
  const control = el('input', { value: valueText, inputMode: 'numeric', 'aria-label': label })
  const validate = value => {
    const parsed = Number(value)
    const valid = /^\d+$/.test(value) && Number.isInteger(parsed) && parsed >= min && parsed <= max
    hint.hidden = valid
    control.classList.toggle('invalid', !valid)
    return { valid, parsed }
  }
  control.addEventListener('input', () => {
    const raw = control.value.trim()
    settingTexts[key] = raw
    const { valid, parsed } = validate(raw)
    if (valid) change({ [key]: parsed })
    else { dirty = true; renderSave() }
  })
  validate(valueText)
  return el('div', { class: 'field-wrap' }, field(label, control), hint)
}

function renderEditor() {
  const target = $('#rule-editor'); if (!target) return
  const rule = draft.rules.find(item => item.id === selected)
  target.replaceChildren()
  editorStateUpdater = null
  if (!rule) return
  const getRule = () => draft.rules.find(item => item.id === rule.id)
  const patch = value => changeRule(rule.id, value)
  const localValidation = el('div', { class: 'form-issues', role: 'alert', hidden: true })

  const nameField = input('规则名称', rule.name, name => patch({ name }), { maxLength: 256 })
  const nameControl = nameField.querySelector('input')
  const botField = select('Orca Bot', rule.bot, [{ value: '', label: '请选择 Bot' }, ...[...new Set([...(options.bots || []), rule.bot])].filter(Boolean).map(name => ({ value: name, label: name }))], bot => patch({ bot }))
  const botControl = botField.querySelector('select')

  const matchMode = ['contains', 'prefix', 'regex'].includes(rule.matchMode) ? rule.matchMode : 'prefix'
  const prefixChips = el('div', { class: 'prefix-chips', 'aria-label': '已识别的触发词' })
  const prefixWarning = el('p', { class: 'small danger-text', hidden: true })
  const prefixLabelText = matchMode === 'regex'
    ? (rule.kind === 'at-me' ? '触发正则（可选）' : '触发正则（必填）')
    : rule.kind === 'at-me'
      ? (matchMode === 'contains' ? '触发词（可选，支持多个）' : '触发前缀（可选，支持多个）')
      : (matchMode === 'contains' ? '触发词（必填，支持多个）' : '触发前缀（必填，支持多个）')
  const prefixInput = el('input', {
    value: rule.prefix, type: 'text', maxLength: 256, 'aria-label': prefixLabelText,
    placeholder: matchMode === 'regex'
      ? '例如：\\bbug\\d*|看下 或 /bug\\d+/i'
      : matchMode === 'contains'
        ? '例如：bug, 看下, 报错（用逗号或分号分隔）'
        : '例如：#ai, /bot, 帮我（用逗号或分号分隔）'
  })
  const removePrefixAt = index => {
    const next = removePrefix(prefixInput.value, index)
    prefixInput.value = next
    syncPrefix(next)
    prefixInput.focus()
  }
  const syncPrefix = value => {
    patch({ prefix: value })
    renderPrefixChips(prefixChips, prefixWarning, value, getRule()?.kind || rule.kind, matchMode, removePrefixAt)
    editorStateUpdater?.()
  }
  renderPrefixChips(prefixChips, prefixWarning, rule.prefix, rule.kind, matchMode, removePrefixAt)
  prefixInput.addEventListener('input', () => syncPrefix(prefixInput.value))
  const normalizePrefix = () => {
    if (matchMode === 'regex') return
    const normalized = normalizePrefixText(prefixInput.value)
    if (prefixInput.value !== normalized) {
      prefixInput.value = normalized
      syncPrefix(normalized)
    }
  }
  prefixInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && matchMode !== 'regex') { event.preventDefault(); normalizePrefix() }
  })
  prefixInput.addEventListener('blur', normalizePrefix)

  const promptInput = el('textarea', {
    rows: 3, value: rule.replyPrompt, maxLength: 1000, 'aria-label': '回复要求（可选，最多 1000 字）',
    placeholder: '例如：先给结论，再列证据；不改代码不写数据库；信息不足时说明还缺什么'
  })
  const promptCount = text(`${(rule.replyPrompt || '').length}/1000`, 'small muted char-count')
  promptInput.addEventListener('input', () => {
    patch({ replyPrompt: promptInput.value })
    promptCount.textContent = `${promptInput.value.length}/1000`
    editorStateUpdater?.()
  })
  const promptField = el('label', { class: 'field' },
    el('div', { class: 'field-head' }, el('span', {}, '回复要求（可选，最多 1000 字）'), promptCount), promptInput)

  const category = scopeCategory(rule.kind)
  const legacyDirectAllow = rule.kind === 'all-direct' ? ids(rule.allowedSenders) : []
  const categoryOptions = [
    { value: 'group', label: '群聊' },
    { value: 'direct', label: '单聊' },
    { value: 'at-me', label: '@我的消息' },
    ...(rule.kind === 'sender' ? [{ value: 'sender', label: '指定发送人（旧版 · 单聊+群聊）' }] : [])
  ]
  const form = card(
    el('h3', {}, '基本设置'),
    localValidation,
    checkbox('启用此规则', rule.enabled, enabled => patch({ enabled })),
    nameField,
    select('监听范围', category, categoryOptions, nextCategory => {
      const updates = switchScopeCategory(rule, nextCategory)
      if (!Object.keys(updates).length) return
      patch(updates)
      cancelSearch(); renderEditor()
    })
  )
  if (category === 'group') {
    form.append(select('群聊范围', rule.kind, [
      { value: 'group', label: '指定群聊（按群精确订阅，最多 20 个）' },
      { value: 'all-group', label: '全部群聊（1 个连接，自动含未来新群）' }
    ], nextKind => {
      const updates = switchScopeTargetMode(rule, nextKind)
      if (!Object.keys(updates).length) return
      patch(updates)
      cancelSearch(); renderEditor()
    }))
  }
  if (category === 'direct') {
    form.append(select('联系人范围', rule.kind, [
      { value: 'direct', label: '指定联系人（只收所选人的私聊，最多 20 人）' },
      { value: 'all-direct', label: '全部单聊（所有人私聊，1 个连接）' }
    ], nextKind => {
      const updates = switchScopeTargetMode(rule, nextKind)
      if (!Object.keys(updates).length) return
      patch(updates)
      cancelSearch(); renderEditor()
    }))
  }
  if (rule.kind === 'group') form.append(picker(rule, 'group', 'targets'))
  if (rule.kind === 'direct' || rule.kind === 'sender') form.append(picker(rule, 'person', 'targets'))
  if (rule.kind === 'at-me') form.append(disclosure('限定群范围（可选）', picker(rule, 'group', 'targets', true)))
  form.append(el('p', { class: 'small muted' }, scopeHints[rule.kind] || ''))
  if (rule.kind === 'all-group') {
    form.append(el('p', { class: 'notice' }, '监听全部群聊范围较大，建议同时使用明确的触发词和发送人白名单，避免把无关消息交给 Bot。'))
  }
  if (rule.kind === 'all-direct') {
    if (!legacyDirectAllow.length) {
      form.append(el('p', { class: 'notice' }, '监听全部单聊会收到所有人发给你的私聊（含系统通知），请使用明确的触发词；如只需监听固定几人，建议上方切换为“指定联系人”。'))
    } else if (legacyDirectAllow.length <= 20) {
      form.append(el('div', { class: 'notice' },
        el('p', { style: 'margin:0 0 6px' }, `当前为旧版“全部单聊 + 白名单（${legacyDirectAllow.length} 人）”配置，可转为“指定联系人”仅订阅所选人的私聊，彻底屏蔽无关单聊通知。`),
        button(`转为指定联系人（保留 ${legacyDirectAllow.length} 人）`, () => {
          patch(switchScopeTargetMode(rule, 'direct'))
          cancelSearch(); renderEditor()
        }, { class: 'btn-sm' })
      ))
    } else {
      form.append(el('p', { class: 'notice' }, `当前为旧版“全部单聊 + 白名单（${legacyDirectAllow.length} 人）”配置（超过指定联系人 20 人上限），可继续保留或精简人数后再切换为“指定联系人”。`))
    }
  }
  if (rule.kind === 'sender') {
    form.append(el('div', { class: 'notice' },
      el('p', { style: 'margin:0 0 6px' }, '当前为旧版“指定发送人（单聊+群聊）”配置。如只想监听私聊，可一键转为“单聊 · 指定联系人”；如想监听他们在所有群里的发言，可改选“群聊 → 全部群聊 + 发送人白名单”。'),
      button('转为仅听单聊（保留已选联系人）', () => {
        patch(switchScopeCategory(rule, 'direct'))
        cancelSearch(); renderEditor()
      }, { class: 'btn-sm' })
    ))
  }

  const triggerHint = el('p', { class: 'small muted' }, matchModeHints[matchMode])
  form.append(
    el('h3', {}, '触发与回复'),
    botField,
    disclosure('手动指定 Bot', input('Bot 名称', rule.bot, bot => { patch({ bot }); updateBotOptions() })),
    select('触发词匹配方式', matchMode, [
      { value: 'contains', label: '包含触发词（消息任意位置出现即匹配，推荐）' },
      { value: 'prefix', label: '前缀匹配（仅消息开头匹配，适合群聊防误触）' },
      { value: 'regex', label: '正则匹配（自定义表达式，如 \\bbug\\d*|看下）' }
    ], value => { patch({ matchMode: value }); renderEditor() }),
    el('label', { class: 'field' }, el('span', {}, prefixLabelText), prefixInput),
    prefixChips,
    prefixWarning,
    triggerHint,
    el('p', { class: 'small muted' }, matchMode === 'regex'
      ? '支持标准正则或 /表达式/flags（允许 i/m/s/u，不写斜杠默认忽略大小写）。连续消息（含先发截图再发触发词）会自动合并上下文。'
      : '支持多个触发词，用逗号（, / ，）或分号（; / ；）分隔，回车会整理去重；不区分大小写。连续消息（含先发截图再发触发词）会自动合并上下文。'),
    select('回复方式', rule.mode, [{ value: 'review', label: '先起草，审核后发送' }, { value: 'auto', label: '自动以本人身份回复' }, { value: 'exec', label: '仅交给 Bot 执行，不回钉钉' }], mode => { patch({ mode }); renderEditor() }),
    el('p', { class: 'small muted' }, '权限边界：审核只控制是否通过你的钉钉身份发送；Bot 能读写哪些文件、工具和数据库由 Orca 中该 Bot 的配置决定，请确认 Bot 本身为只读或已受控。')
  )
  if (rule.mode === 'auto') form.append(el('p', { class: 'notice' }, '保存并启动后，Bot 答案将直接以你的身份发送（带“AI助手回复，非本人”标记）。冷却时间与每日上限可在“设置 → 自动回复保护”中配置：冷却按“规则 + 钉钉会话”计时，每日上限按账号当天所有自动规则合计；触发保护时消息会转为待审核，不会自动发送。'))
  if (rule.mode === 'exec') form.append(el('p', { class: 'notice' }, '保存并启动后，Bot 会直接执行任务；插件不会向钉钉发送任何回复，也不贴「收到」表情。任务完成后在消息列表标为“已执行”，可查看 Bot 输出但不会发送；Bot 的本机工具权限仍由 Orca 中该 Bot 的配置决定。'))
  const targetChatIdField = input('目标会话 ID（可选，仅执行（exec）模式可用）', rule.targetChatId || '', value => patch({ targetChatId: value }), {
    maxLength: 128,
    placeholder: 'chat-xxx（可带 chat: 或 orca_session_id: 前缀）',
    disabled: rule.mode !== 'exec'
  })
  const expiresAtField = input('到期自动停用时间（可选，ISO-8601）', rule.expiresAt || '', value => patch({ expiresAt: value }), {
    maxLength: 64,
    placeholder: '2026-12-31T23:59:59+08:00'
  })

  form.append(disclosure('高级：会话与回复要求',
    select('会话模式', rule.sessionMode, [{ value: 'continuous', label: '连续对话' }, { value: 'topic', label: '按话题分组' }, { value: 'single', label: '每次独立' }], sessionMode => patch({ sessionMode })),
    el('p', { class: 'small muted' }, '连续对话：同一规则、会话和发送人复用同一个 Orca 会话以保留上下文；若发现上次任务仍在运行，会自动开启新会话隔离，避免回答串台。按话题分组：按引用回复、消息里的编号（如 ABC-123）或近期相似话题，自动归到对应会话；识别为新话题时新开会话并命名。每次独立：每条消息新开会话，不保留上下文（拆条消息仍会先合并再处理）。'),
    targetChatIdField,
    rule.mode !== 'exec'
      ? el('p', { class: 'small muted' }, '目标会话 ID 仅在“仅执行（exec）”模式下可用；当前模式已禁用该输入并保留原值，如需修改或清空请先切换为仅执行模式。')
      : el('p', { class: 'small muted' }, '仅执行模式下，将消息交给指定的 Orca 会话处理；留空使用默认会话。可填写纯会话 ID，或带 chat: / orca_session_id: 前缀。'),
    expiresAtField,
    el('p', { class: 'small muted' }, '到期后自动停用该规则（ISO-8601 时间戳，例如 2026-12-31T23:59:59+08:00）；留空表示不自动停用。'),
    promptField
  ))
  if (['group', 'all-group', 'at-me'].includes(rule.kind) || legacyDirectAllow.length > 0) {
    const wlCount = ids(rule.allowedSenders).length
    const wlSummary = text(`发送人白名单（${wlCount || '不限制'}）`)
    const wlHint = el('p', { class: 'small muted' }, wlCount
      ? '仅白名单内的发送人会被监听和匹配；在列表中勾选/取消可展开查看或移除。'
      : '当前未限制发送人：该监听范围内所有发送人的消息都会参与匹配，建议填写白名单。')
    form.append(disclosure(wlSummary,
      el('p', { class: 'small muted' }, '仅监听白名单内发送人在该范围内的消息；留空表示不限制发送人。'),
      wlHint,
      picker(rule, 'person', 'allowedSenders', true, count => {
        wlSummary.textContent = `发送人白名单（${count || '不限制'}）`
        wlHint.textContent = count
          ? '仅白名单内的发送人会被监听和匹配；在列表中勾选/取消可展开查看或移除。'
          : '当前未限制发送人：该监听范围内所有发送人的消息都会参与匹配，建议填写白名单。'
      })))
  }
  const simulation = el('textarea', {
    rows: 2, 'aria-label': '模拟消息内容',
    placeholder: matchMode === 'regex' ? '输入符合正则条件的模拟消息内容' : '输入模拟问题，未命中触发词时会自动补上第一个触发词'
  })
  const simulateButton = button('运行模拟消息', () => action(async () => {
    if (dirty) throw new Error('请先保存配置')
    if (!simulation.value.trim()) throw new Error('请输入模拟消息')
    acceptSnapshot(await api.request('bridge.simulate', { ruleId: rule.id, content: simulation.value })); switchTab('messages')
  }), { class: 'primary' })
  const simulateHint = el('span', { class: 'small muted disabled-hint' })
  form.append(
    el('hr', { class: 'separator' }),
    el('h3', {}, '本地自测（不发钉钉）'),
    simulation,
    row(simulateButton, simulateHint),
    el('p', { class: 'small muted' }, '本地模拟使用独立的模拟会话（sim-group / sim-direct），不会写入真实会话上下文，也不会发送钉钉。')
  )
  target.append(form)

  editorStateUpdater = () => {
    const currentRule = getRule()
    if (!currentRule) return
    const issues = validateRuleDraft(currentRule)
    localValidation.replaceChildren(...issues.map(issue => el('p', {}, issue)))
    localValidation.hidden = !issues.length
    nameControl.classList.toggle('invalid', Boolean(currentRule.enabled && !String(currentRule.name || '').trim()))
    botControl.classList.toggle('invalid', Boolean(currentRule.enabled && !String(currentRule.bot || '').trim()))
    const dirtyState = Boolean(dirty)
    const savedRule = state.config.rules.find(item => item.id === rule.id)
    const reason = dirtyState
      ? '请先保存配置'
      : !savedRule?.enabled
        ? '请先启用并保存此规则'
        : ''
    simulateButton.disabled = Boolean(reason) || busy
    simulateButton.title = reason || '使用已保存规则运行本地模拟（不发钉钉）'
    simulateHint.textContent = reason
  }
  editorStateUpdater()
}

function matches(job, filter = messageFilter, query = messageQuery) {
  const needle = query.trim().toLowerCase()
  return (filter === 'all' || (filter === 'active' ? activeStatuses.has(job.status) : job.status === filter)) &&
    (!needle || [job.ruleName, job.senderName, job.conversationName, job.question, job.answer].some(value => value?.toLowerCase().includes(needle)))
}

async function loadHistory(reset = false) {
  const filter = messageFilter, query = messageQuery, version = ++historyVersion
  const known = mergeOptions(history, state.jobs).filter(job => matches(job, filter, query))
  historyLoading = true; renderJobs()
  try {
    const result = await api.request('bridge.jobs', { exclude: reset ? [] : known.map(job => job.id), status: filter, query })
    if (version !== historyVersion) return
    const base = reset ? [] : history
    history = mergeOptions(base, result.jobs); historyMore = result.hasMore; historyTotal = result.total
    historyLoading = false; renderJobs()
  } catch (failure) {
    if (version !== historyVersion) return
    historyLoading = false; error(failure.message || String(failure)); renderJobs()
  }
}

function setMessageFilter(value) {
  messageFilter = value
  historyTotal = null
  clearTimeout(historyTimer)
  renderMessages()
  void loadHistory(true)
}

function endedCount() {
  const counts = state?.counts
  if (!counts) return 0
  return Math.max(0, counts.total - counts.review - counts.unknown - counts.active)
}

function clearEnded() {
  void action(async () => {
    acceptSnapshot(await api.request('bridge.clearHistory'))
    history = []; historyTotal = null
    await loadHistory(true)
    renderMessages()
  })
}

function startBlockedReason() {
  if (!state) return '正在加载配置'
  if (dirty) return '请先保存配置后再启动监听'
  if (!state.config.rules.some(rule => rule.enabled)) return '请先启用至少一条规则'
  if (state.counts.active > 0) return '仍有任务处理中，请等待完成或取消'
  return ''
}

function messageBlock(label, content, kind) {
  const value = typeof content === 'string' ? content : ''
  const block = el('div', { class: `msg-block msg-${kind}` })
  const head = el('div', { class: 'msg-head' }, el('span', { class: 'msg-label' }, label))
  block.append(head)
  if (value.length > 320) {
    const body = el('div', { class: 'msg-text is-collapsed' }, value)
    const toggle = button('展开全文', () => {
      const collapsed = body.classList.toggle('is-collapsed')
      toggle.textContent = collapsed ? '展开全文' : '收起'
    }, { class: 'btn-sm link-btn' })
    block.append(body, toggle)
  } else {
    block.append(el('div', { class: 'msg-text' }, value))
  }
  return block
}

function inlineConfirm(trigger, label, confirm) {
  const host = el('span', { class: 'row' }, text('此操作会清除会话映射。', 'small'), button(label, confirm, { class: 'btn-sm danger' }), button('取消', () => host.replaceWith(trigger), { class: 'btn-sm' }))
  trigger.replaceWith(host)
}

function renderMessages() {
  const counts = state.counts
  const readyCount = Object.values(state.listeners || {}).filter(value => value === 'ready').length
  const enabledCount = state.config.rules.filter(rule => rule.enabled).length
  const reconnecting = Object.values(state.listeners || {}).filter(value => value === 'reconnecting').length
  const errors = Object.values(state.listeners || {}).filter(value => ['error', 'partial'].includes(value)).length
  const blocked = startBlockedReason()
  const warning = profileWarning(options.profiles, draft?.profile || state.config.profile)

  const run = name => action(async () => {
    acceptSnapshot(await api.request(name))
    renderMessages()
  })
  const statusLine = el('div', { class: 'run-line' },
    el('span', { class: `run-dot${state.running ? ' on' : ''}`, 'aria-hidden': 'true' }),
    el('strong', {}, state.running ? '监听中' : '未启动'),
    text(state.running
      ? ` · ${readyCount}/${enabledCount} 个范围就绪 · 重连 ${reconnecting} · 异常 ${errors}`
      : state.counts.active
        ? ` · ${state.counts.active} 个任务处理中`
        : ' · 监听未运行', 'small muted listener-summary'))
  const runButton = state.running
    ? button('停止监听', () => run('bridge.stop'), { class: 'btn-sm danger', disabled: busy, title: '停止监听；未完成任务会标为待确认' })
    : button('启动监听', () => run('bridge.start'), { class: 'primary btn-sm', disabled: Boolean(blocked) || busy, title: blocked || '启动监听' })
  const countChip = (label, count, filter) => button(`${label} ${count}`, () => setMessageFilter(messageFilter === filter ? 'all' : filter), {
    class: `count-chip${count ? ' has-value' : ''}${messageFilter === filter ? ' active' : ''}`,
    'aria-pressed': String(messageFilter === filter),
    title: `点击筛选${label}消息（再次点击显示全部）`
  })

  const search = el('input', { type: 'search', value: messageQuery, 'aria-label': '搜索消息', placeholder: '搜索规则、人员、会话或内容' })
  search.addEventListener('input', () => {
    messageQuery = search.value; historyTotal = null; renderJobs(); clearTimeout(historyTimer)
    historyTimer = setTimeout(() => { void loadHistory(true) }, 450)
  })
  const statusSelect = el('select', { 'aria-label': '消息状态' })
  for (const [value, label] of [
    ['all', '全部消息'], ['active', '处理中'], ['review', '待审核'], ['unknown', '待确认'],
    ['sent', '已送达'], ['executed', '已执行'], ['rejected', '已忽略'], ['simulated', '模拟完成'], ['cancelled', '已取消']
  ]) statusSelect.append(el('option', { value, selected: messageFilter === value }, label))
  statusSelect.value = messageFilter
  statusSelect.addEventListener('change', () => setMessageFilter(statusSelect.value))
  const filters = el('div', { class: 'filter-card card' },
    el('div', { class: 'filter-row' },
      statusSelect,
      search,
      button('↻', () => { void loadHistory(true) }, { class: 'btn-sm icon-btn', 'aria-label': '刷新消息', title: '刷新消息' })))

  const diagnostics = state.diagnostics || []
  const container = $('#messages')
  const statusCard = el('div', { class: 'card status-card' },
    el('div', { class: 'run-row' }, statusLine, runButton),
    !state.running && blocked ? el('p', { class: 'small muted disabled-reason' }, blocked) : null,
    el('div', { class: 'count-row' },
      countChip('待审核', counts.review, 'review'),
      countChip('待确认', counts.unknown, 'unknown'),
      countChip('处理中', counts.active, 'active')),
    el('div', { class: 'row between' },
      text(`最近拦截/忽略 ${diagnostics.length} 条`, 'small muted'),
      button('查看诊断日志', () => { openDiagnostics = true; switchTab('settings') }, {
        class: 'btn-sm link-btn', title: '查看最近被忽略/拦截的消息及原因'
      })),
    state.notice ? el('p', { class: 'small muted run-notice' }, state.notice) : null)
  container.replaceChildren(statusCard)
  if (warning) {
    container.append(el('div', { class: `notice auth-warning ${warning.level}` },
      el('p', {}, warning.message),
      row(button('复制登录命令', async event => {
        const target = event?.currentTarget
        const ok = await copyText('dws auth login')
        if (target) target.textContent = ok ? '已复制' : '复制失败'
      }, { class: 'btn-sm' }))))
  }
  if (counts.total || messageFilter !== 'all' || messageQuery.trim()) container.append(filters)
  container.append(el('div', { id: 'message-update', hidden: true, class: 'notice', role: 'status' }, button('有消息更新，点击刷新', () => renderMessages(), { class: 'btn-sm' })))

  if (counts.review >= 2) {
    if (confirmIgnoreAll) {
      container.append(card(
        el('p', {}, `确认忽略全部 ${counts.review} 条待审核任务？不会发送任何回复。`),
        row(
          button('确认忽略全部', () => action(async () => {
            acceptSnapshot(await api.request('bridge.rejectAll', { status: 'review' }))
            confirmIgnoreAll = false; answers.clear()
            history = []; historyTotal = null
            await loadHistory(true); renderMessages()
          }), { class: 'danger' }),
          button('取消', () => { confirmIgnoreAll = false; renderMessages() }, { class: 'btn-sm' })
        )
      ))
    } else {
      container.append(el('div', { class: 'bulk-bar' },
        text(`待审核 ${counts.review} 条`, 'small muted'),
        button('全部忽略…', () => { confirmIgnoreAll = true; renderMessages() }, { class: 'btn-sm', title: '忽略全部待审核任务（会先确认）' })))
    }
  }
  if (counts.unknown) {
    container.append(card(
      el('h3', {}, '有任务结果待确认'),
      el('p', { class: 'small muted' }, '先核对钉钉与 Orca 原会话，插件不会自动重发。'),
      row(button('全部解除待确认', () => action(async () => {
        acceptSnapshot(await api.request('bridge.dismissUnknown', {})); await loadHistory(true); renderMessages()
      })))
    ))
  }
  container.append(el('div', { id: 'job-list' }), el('div', { id: 'history-footer' }))
  renderJobs()
}

function renderJobs() {
  if ($('#job-list')?.contains(document.activeElement) && document.activeElement?.matches('textarea,input')) {
    const hint = $('#message-update'); if (hint) hint.hidden = false
    return
  }
  const list = $('#job-list'); if (!list) return
  const jobs = mergeOptions(history, state.jobs).filter(job => matches(job)).sort((a, b) =>
    Number(terminalStatuses.has(a.status)) - Number(terminalStatuses.has(b.status)) ||
    String(b.createdAt).localeCompare(String(a.createdAt)))
  list.replaceChildren()
  for (const job of jobs) {
    const badgeClass = job.status === 'review' || job.status === 'unknown'
      ? ' status-warn'
      : job.status === 'sent' || job.status === 'executed' ? ' status-ok' : ''
    const item = card(
      el('div', { class: 'job-head' },
        el('strong', {}, job.ruleName),
        text(statusNames[job.status] || job.status, `badge${badgeClass}`),
        job.manualTrigger ? text('手动触发', 'badge manual-badge') : null,
        job.simulated ? text('本地模拟', 'badge') : null,
        job.auto ? text('自动回复', 'badge mode-auto') : null,
        job.execOnly ? text('仅执行', 'badge mode-exec') : null,
        job.autoHeld ? text(job.autoHeld === 'cooldown' ? '冷却转审核' : '限额转审核', 'badge status-warn') : null,
        job.manualInterjection ? text((job.status === 'executed' || (job.execOnly && job.status !== 'review')) ? '会话有人工插话' : '人工插话转审核', 'badge status-warn') : null,
        Array.isArray(job.sourceMessageIds) && job.sourceMessageIds.length > 1
          ? text(`合并 ${job.sourceMessageIds.length} 条`, 'badge')
          : null),
      el('p', { class: 'job-meta' }, formatJobMeta(job, {
        labels: draft.labels,
        groups: options.groups,
        timeText: new Date(job.createdAt).toLocaleString()
      })),
      messageBlock('收到', job.question, 'question')
    )
    if (job.error) {
      item.append(el('div', { class: 'job-error' }, el('strong', {}, '失败原因'), el('div', {}, job.error)))
    }
    const run = (name, input) => action(async () => {
      acceptSnapshot(await api.request(name, input))
      await loadHistory(true); renderMessages()
    })
    if (job.status === 'review') {
      if (job.autoHeld) {
        item.append(el('p', { class: 'small muted' }, job.autoHeld === 'cooldown'
          ? '该会话仍在自动回复冷却期内，已转为待审核。'
          : '已达到每日自动发送上限，已转为待审核。'))
      }
      if (job.reviewNote) item.append(el('p', { class: 'small muted' }, job.reviewNote))
      const answer = el('textarea', {
        rows: 3, value: answers.get(job.id) ?? job.answer, maxLength: 16000,
        'aria-label': `回复内容：${job.ruleName}`
      })
      const charCount = text(`${answer.value.length}/16000`, 'small muted char-count')
      const send = button(job.simulated ? '完成模拟' : '确认发送', () => run('bridge.approve', { id: job.id, answer: answer.value }), {
        class: 'primary',
        disabled: !answer.value.trim(),
        title: job.simulated ? '完成本地模拟（不发钉钉）' : '确认后以本人钉钉身份引用回复'
      })
      answer.addEventListener('input', () => {
        answers.set(job.id, answer.value)
        send.disabled = !answer.value.trim()
        charCount.textContent = `${answer.value.length}/16000`
      })
      answer.addEventListener('keydown', event => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault()
          if (!send.disabled && !busy) send.click()
        }
      })
      const regenerate = button('重新生成', () => { answers.delete(job.id); run('bridge.retryJob', { id: job.id }) }, {
        class: 'btn-sm', title: '重新调用 Bot 生成回复，会覆盖当前草稿'
      })
      const ignore = button('忽略', () => run('bridge.reject', { id: job.id }), { class: 'btn-sm' })
      item.append(
        el('div', { class: 'msg-block msg-answer msg-draft' },
          el('div', { class: 'msg-head' }, el('span', { class: 'msg-label' }, '回复'), charCount),
          answer,
          el('p', { class: 'small muted ai-hint' }, '发送时自动加上「AI助手回复，非本人」前缀；⌘/Ctrl + Enter 发送')),
        row(send, regenerate, ignore)
      )
    } else if (job.answer) {
      item.append(messageBlock(job.execOnly ? 'Bot 输出（未发送）' : '回复', job.answer, 'answer'))
    }

    const actions = []
    if (job.status === 'queued' || job.status === 'working') {
      actions.push(button('取消此任务', () => run('bridge.cancelJob', { id: job.id }), {
        class: 'btn-sm danger', title: '只取消此任务，不影响监听和其他任务'
      }))
    }
    if (job.status === 'unknown' && ['bot', 'timeout', 'response', 'session'].includes(job.errorStage) && !job.auto) actions.push(button(job.execOnly ? '重新执行' : '重新生成', () => run('bridge.retryJob', { id: job.id }), { class: 'btn-sm' }))
    if (job.status === 'unknown' && !['send', 'storage'].includes(job.errorStage) && !job.auto) actions.push(button('同步结果', () => run('bridge.syncResult', { id: job.id }), { class: 'btn-sm', title: '从 Orca 原会话读取该任务是否已有 Bot 回复，不会重新调用 Bot' }))
    if (job.status === 'unknown') actions.push(button('解除待确认', () => run('bridge.dismissUnknown', { id: job.id }), { class: 'btn-sm' }))
    if (actions.length) item.append(row(...actions))

    const quick = []
    if (job.sessionChat || !job.simulated) {
      quick.push(button('复制会话 ID', async event => {
        const target = event?.currentTarget
        const value = job.sessionChat ? `orca_session_id:${job.sessionChat}` : job.conversation
        const ok = await copyText(value)
        if (target) {
          target.textContent = ok ? '已复制' : '复制失败'
          setTimeout(() => { if (target.isConnected) target.textContent = '复制会话 ID' }, 1200)
        }
        announce(ok ? `已复制会话 ID：${value}` : '复制失败')
      }, { class: 'btn-sm link-btn', title: job.sessionChat ? '复制 Orca 会话 ID' : '复制钉钉会话 ID' }))
    }
    if (job.hasSession && job.sessionChat) {
      quick.push(button('在 Orca 中打开', () => action(async () => {
        acceptSnapshot(await api.request('bridge.openChat', { jobId: job.id }))
        renderMessages()
      }), { class: 'btn-sm link-btn', title: '在 Orca 中打开此会话（由 Bot 会话 ID 定位）' }))
      if (canResetJobSession(job, state.config.rules, activeStatuses)) {
        quick.push(button('重置上下文', event => inlineConfirm(event.currentTarget, '确认重置上下文', () => run('bridge.resetSession', { jobId: job.id })), { class: 'btn-sm link-btn', title: '清除此会话的 Orca 上下文映射' }))
      }
    }
    if (quick.length) item.append(row(...quick))
    list.append(item)
  }
  if (!jobs.length) {
    const noRules = !state.config.rules.some(rule => rule.enabled)
    if (state.counts.total === 0 && messageFilter === 'all' && !messageQuery.trim()) {
      list.append(el('div', { class: 'empty-box' },
        el('p', {}, '还没有消息'),
        el('p', { class: 'small muted' }, noRules ? '还没有启用的监听规则，先配置一条规则吧。' : '在钉钉中发送带触发前缀的消息后，会出现在这里。'),
        noRules ? button('去配置规则', () => switchTab('rules'), { class: 'primary btn-sm' }) : null))
    } else {
      list.append(el('p', { class: 'empty' }, state.counts.total === 0 ? '还没有消息' : '暂无匹配消息'))
    }
  }
  const footer = $('#history-footer'); footer.replaceChildren()
  if (state.counts.total === 0) return
  const matched = messageFilter === 'all' && !messageQuery.trim()
    ? state.counts.total
    : (historyTotal === null ? null : Math.max(historyTotal, jobs.length))
  const ended = endedCount()
  const footerActions = []
  if (ended > 0 && messageFilter === 'all' && !messageQuery.trim()) {
    footerActions.push(button(`清理已结束 (${ended})`, clearEnded, {
      class: 'btn-sm link-btn', title: '只清理已送达/已执行/已忽略/模拟完成/已取消记录，保留待确认、处理中任务与会话映射'
    }))
  }
  if (historyLoading || (historyMore && jobs.length < (matched ?? state.counts.total))) footerActions.push(button(historyLoading ? '加载中…' : '加载更多消息', () => { void loadHistory() }, {
    disabled: historyLoading || !historyMore || jobs.length >= state.counts.total, class: 'btn-sm'
  }))
  footer.append(el('div', { class: 'row between footer-row' },
    text(historyLoading ? '正在加载历史消息…' : `显示 ${jobs.length} / ${matched ?? state.counts.total} 条`, 'small muted'),
    el('div', { class: 'row' }, ...footerActions)))
}

function renderSettings() {
  const profiles = [...(options.profiles || [])]
  if (draft.profile && !profiles.some(item => item.value === draft.profile)) profiles.push({ value: draft.profile, label: draft.labels?.[draft.profile] || draft.profile })
  const manual = el('input', { value: draft.profile, 'aria-label': '手动账号标识', placeholder: 'corpId:userId' })
  const timeoutValue = timeoutText ?? String(draft.timeoutSeconds)
  const timeoutHint = el('p', { class: 'small danger-text', hidden: true }, '请输入 30–3600 之间的整数秒数。')
  const validateTimeout = value => {
    const parsed = Number(value)
    const valid = /^\d+$/.test(value) && Number.isInteger(parsed) && parsed >= 30 && parsed <= 3600
    timeoutHint.hidden = valid
    timeoutInput.classList.toggle('invalid', !valid)
    return { valid, parsed }
  }
  const timeoutInput = el('input', {
    value: timeoutValue,
    'aria-label': 'Bot 回复超时秒数（30–3600）',
    inputMode: 'numeric',
    oninput: () => {
      timeoutText = timeoutInput.value.trim()
      const { valid, parsed } = validateTimeout(timeoutText)
      if (valid) change({ timeoutSeconds: parsed })
      else { dirty = true; renderSave() }
    }
  })
  validateTimeout(timeoutValue)

  const recentCount = options.people.filter(person => person.source === 'recent').length
  const companyCount = options.people.filter(person => person.source === 'company').length
  const friendCount = options.people.filter(person => person.source === 'friend').length
  const groupMemberCount = options.people.filter(person => person.source === 'group').length
  const discoverySummary = discovering || discoveringMore
    ? '正在读取最近单聊、本部门同事与好友…'
    : `已发现 ${options.groups.length} 个群、${options.people.length} 位联系人（最近单聊 ${recentCount}、公司通讯录 ${companyCount}、好友 ${friendCount}${groupMemberCount ? `、群成员 ${groupMemberCount}` : ''}）`
  const warning = profileWarning(options.profiles, draft.profile)
  const ended = endedCount()

  const settingCheck = (label, key, hintText, defaultOn = true) => el('div', { class: 'setting-item' },
    checkbox(label, draft[key] === undefined ? defaultOn : Boolean(draft[key]), checked => change({ [key]: checked })),
    el('p', { class: 'small muted' }, hintText))

  const diagnostics = state.diagnostics || []
  const diagnosticList = diagnosticNodes(diagnostics)
  const settings = $('#settings')
  const openDetails = new Set([...settings.querySelectorAll('details[open] > summary')].map(node => node.textContent.split('（')[0]))
  const settingsNodes = [
    el('div', { class: 'section-head' }, el('h2', {}, '设置'), button(discovering || discoveringMore ? '正在刷新…' : '刷新发现', () => action(() => discover({ refresh: true })), { disabled: discovering || discoveringMore || busy, class: 'btn-sm' })),
    warning ? el('div', { class: `notice auth-warning ${warning.level}` }, el('p', {}, warning.message)) : null,
    card(
      select('钉钉账号', draft.profile, [{ value: '', label: '请选择账号' }, ...profiles.map(item => ({
        value: item.value,
        label: item.auth ? `${item.label}（${item.auth === 'expired' ? '登录已过期' : '即将过期'}）` : item.label
      }))], changeProfile),
      el('p', { class: 'small muted' }, '切换新账号会停用规则并清空群、人员和白名单。切回可恢复本次编辑中的草稿；保存后生效。'),
      el('p', { class: 'small muted' }, discoverySummary)
    ),
    card(
      el('h3', {}, '通知与启动'),
      settingCheck('待审核桌面通知', 'notifyReview', '关闭后仅面板内显示待审核任务，可避免与 Orca Bot 完成通知重复弹两条。'),
      settingCheck('异常与断线提醒', 'notifyAlerts', '监听连续失败或自动重连耗尽时发送桌面提醒。'),
      settingCheck('Orca 启动时自动恢复监听', 'autoStart', '默认关闭；开启后打开 Orca 会自动连接已启用规则的监听范围。', false)
    ),
    card(
      el('h3', {}, '自动回复保护'),
      el('p', { class: 'small muted' }, `今日自动发送尝试 ${state.autoUsageToday ?? 0} / ${draft.autoDailyLimit || '不限'}（包含结果待确认）`),
      el('p', { class: 'small muted' }, '作用于回复方式为“自动”的规则。冷却按“同规则 + 同钉钉会话”计时；每日上限按账号当天所有自动规则的自动发送尝试合计。触发冷却或达到上限时，消息会转为待审核，不会自动发送。'),
      settingCheck('收到消息自动贴「收到」表情', 'autoAckReaction', '仅对回复方式为“自动”的规则生效：任务入队时给对方消息贴一个「收到」表情，提示正在处理；审核模式、仅执行模式和本地模拟不贴表情。', true),
      numberSetting('autoCooldownSeconds', '同会话自动回复冷却（秒，0 为关闭）', 0, 86400),
      numberSetting('autoDailyLimit', '每日自动发送上限（0 为不限）', 0, 10000)
    ),
    disclosure('高级：CLI、超时和手动账号',
      field('手动账号标识', manual),
      row(button('应用手动账号', () => changeProfile(manual.value.trim()), { class: 'btn-sm' })),
      input('dws 可执行文件路径', draft.dwsPath, dwsPath => change({ dwsPath })),
      input('Orca CLI 路径', draft.orcaPath, orcaPath => change({ orcaPath })),
      field('Bot 回复超时秒数（30–3600）', timeoutInput),
      timeoutHint,
      el('p', { class: 'small muted' }, '超过该时间仍未拿到 Bot 回复，任务会标为“待确认”，可在消息页点“同步结果”回读原会话；插件不会中断 Bot，也不会把后续消息塞进仍在运行的旧会话（会自动开启新会话隔离）。')
    ),
    card(
      el('h3', {}, '数据管理'),
      el('p', { class: 'small muted' }, '会话上下文仅清除 Bot 会话映射，不删除 Orca 聊天记录。'),
      row(
        button('清除全部会话上下文', event => inlineConfirm(event.currentTarget, '确认清除全部上下文', () => action(async () => {
          acceptSnapshot(await api.request('bridge.resetSession', { all: true })); renderSettings()
        })), { disabled: state.counts.active > 0, class: 'btn-sm' }),
        button(`清理已结束记录（${ended} 条）`, clearEnded, {
          disabled: ended === 0 || busy, class: 'btn-sm',
          title: '只清理已送达/已执行/已忽略/模拟完成/已取消记录，保留待确认、处理中任务和会话映射'
        })
      ),
      el('p', { class: 'small muted' }, '清理已结束记录不会影响待确认、处理中和待审核任务，也不会清除会话映射。'),
      (() => {
        const node = disclosure(`诊断日志（最近被忽略/拦截 ${diagnostics.length} 条，仅内存保留）`, diagnosticList)
        if (openDiagnostics || (diagnosticTrigger && diagnostics.some(entry => entry.id === diagnosticTrigger.id))) {
          node.open = true
          openDiagnostics = false
        }
        return node
      })(),
      triggerNotice
        ? el('div', { class: 'notice diag-trigger-notice', role: 'status' },
          text(triggerNotice.text, 'small'),
          button('前往消息列表', () => switchTab('messages'), {
            class: 'btn-sm link-btn',
            title: triggerNotice.jobId ? '查看手动触发创建的任务' : '查看消息列表'
          }))
        : null
    ),
    options.issues?.length ? el('p', { class: 'notice' }, options.issues.join('；')) : null
  ]
  settings.replaceChildren(...settingsNodes.filter(Boolean))
  for (const details of settings.querySelectorAll('details')) {
    const key = details.querySelector('summary')?.textContent.split('（')[0]
    if (openDetails.has(key)) details.open = true
  }
}

function openDiagnosticTrigger(entry) {
  if (!entry?.id || !entry.triggerable) return
  const rules = state?.config?.rules || []
  diagnosticTrigger = {
    id: entry.id,
    ruleId: defaultDiagnosticRuleId(entry, rules),
    busy: false,
    error: ''
  }
  triggerNotice = null
  renderSettings()
  requestAnimationFrame(() => {
    document.querySelector(`[data-diag-rule="${CSS.escape(entry.id)}"]`)?.focus({ preventScroll: true })
  })
}

function cancelDiagnosticTrigger() {
  if (diagnosticTrigger?.busy) return
  diagnosticTrigger = null
  renderSettings()
}

function setDiagnosticRule(id, ruleId) {
  if (!diagnosticTrigger || diagnosticTrigger.id !== id || diagnosticTrigger.busy) return
  diagnosticTrigger = { ...diagnosticTrigger, ruleId, error: '' }
  renderSettings()
  requestAnimationFrame(() => {
    document.querySelector(`[data-diag-rule="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
  })
}

function diagnosticTriggerForm(entry, rules, trigger) {
  const selectedRule = rules.find(rule => rule.id === trigger.ruleId)
  const selectNode = el('select', {
    'aria-label': '选择手动触发的规则',
    'data-diag-rule': entry.id,
    disabled: trigger.busy,
    onchange: event => setDiagnosticRule(entry.id, event.currentTarget.value)
  })
  if (!rules.length) {
    selectNode.append(el('option', { value: '' }, '尚未配置规则'))
  } else {
    for (const rule of rules) {
      selectNode.append(el('option', { value: rule.id, selected: rule.id === trigger.ruleId }, diagnosticRuleLabel(rule)))
    }
  }
  selectNode.value = trigger.ruleId || ''
  const botMissing = !selectedRule || !String(selectedRule.bot || '').trim()
  const confirm = button(trigger.busy ? '正在触发…' : '确认触发', () => { void submitDiagnosticTrigger(entry.id) }, {
    class: 'primary btn-sm',
    disabled: trigger.busy || !selectedRule || botMissing,
    title: botMissing ? '请选择已配置 Bot 的规则' : '确认使用所选规则手动触发该消息'
  })
  return el('div', { class: 'diag-trigger-form', 'data-diag-form': entry.id },
    el('label', { class: 'field diag-rule-field' }, el('span', {}, '选择触发规则'), selectNode),
    el('p', { class: 'small muted diag-trigger-hint' }, diagnosticRuleActionHint(selectedRule)),
    trigger.error ? el('p', { class: 'small danger-text diag-trigger-error', role: 'alert' }, trigger.error) : null,
    el('div', { class: 'picker-actions' },
      confirm,
      button('取消', cancelDiagnosticTrigger, { class: 'btn-sm', disabled: trigger.busy })))
}

function diagnosticNodes(diagnostics) {
  if (!diagnostics.length) return el('p', { class: 'small muted' }, '暂无被忽略或拦截的事件。')
  const rules = state?.config?.rules || []
  return el('div', { class: 'diag-list' }, ...diagnostics.map(entry => {
    const active = diagnosticTrigger && diagnosticTrigger.id === entry.id
    const nodes = [
      el('div', { class: 'diag-head' },
        text(new Date(entry.at).toLocaleString(), 'small muted'),
        el('div', { class: 'row diag-head-actions' },
          text(entry.reason, 'badge status-warn'),
          entry.triggerable && entry.id
            ? button('手动触发', () => openDiagnosticTrigger(entry), {
              class: 'btn-sm',
              disabled: Boolean(diagnosticTrigger?.busy),
              title: '选择规则后手动触发这条被忽略/拦截的消息'
            })
            : null)),
      el('div', { class: 'small' }, `${entry.ruleName || '未匹配规则'} · ${entry.conversationName || entry.conversation || '未知会话'} · ${entry.senderName || entry.sender || '未知发送人'}`),
      entry.preview ? el('div', { class: 'small muted diag-preview' }, entry.preview) : null
    ]
    if (active) nodes.push(diagnosticTriggerForm(entry, rules, diagnosticTrigger))
    return el('div', { class: 'diag-item' }, ...nodes)
  }))
}

async function submitDiagnosticTrigger(id) {
  const trigger = diagnosticTrigger
  if (!trigger || trigger.id !== id || trigger.busy) return
  if (!trigger.ruleId) {
    diagnosticTrigger = { ...trigger, error: '请选择要使用的规则。' }
    renderSettings()
    return
  }
  const rules = state?.config?.rules || []
  const selectedRule = rules.find(rule => rule.id === trigger.ruleId)
  if (!selectedRule) {
    diagnosticTrigger = { ...trigger, error: '所选规则不存在或已删除，请重新选择。' }
    renderSettings()
    return
  }
  diagnosticTrigger = { ...trigger, busy: true, error: '' }
  renderSettings()
  try {
    const snapshot = await api.request('bridge.triggerDiagnostic', { id, ruleId: trigger.ruleId })
    const matchedRule = snapshot.config.rules.find(rule => rule.id === trigger.ruleId) || selectedRule
    const outcome = matchedRule.mode === 'auto'
      ? '自动规则已强制进入待审核，不会自动发送。'
      : matchedRule.mode === 'exec'
        ? '仅执行任务，不会发回钉钉。'
        : '生成回复后需审核才会发送。'
    const newJob = snapshot.jobs?.find(job => job.manualTrigger && job.ruleId === trigger.ruleId) || null
    acceptSnapshot(snapshot)
    diagnosticTrigger = null
    triggerNotice = {
      jobId: newJob?.id || '',
      ruleId: trigger.ruleId,
      text: `已手动触发规则「${matchedRule.name || '未命名规则'}」：${outcome}任务已加入消息列表。`
    }
    announce(triggerNotice.text)
    void loadHistory(true).catch(() => {})
    renderSettings()
  } catch (failure) {
    diagnosticTrigger = { ...trigger, busy: false, error: failure.message || String(failure) }
    announce(`手动触发失败：${diagnosticTrigger.error}`)
    renderSettings()
  }
}

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (dirty) void action(save) }
})

api.on('bridge.navigate', event => { if (state && event.tab === 'rules') { ruleDetail = false; switchTab('rules') } })

api.on('bridge.changed', snapshot => {
  const previouslyDirty = dirty
  acceptSnapshot(snapshot)
  if (tab === 'messages') {
    if (!document.activeElement?.matches('textarea,input,select')) renderMessages()
    else {
      const hint = $('#message-update'); if (hint) hint.hidden = false
      document.querySelectorAll('.count-chip').forEach((node, index) => { const key = ['review', 'unknown', 'active'][index]; node.textContent = `${['待审核', '待确认', '处理中'][index]} ${state.counts[key]}` })
    }
  }
  if (tab === 'rules' && !drag) {
    renderRows()
    if (!previouslyDirty && !document.activeElement?.matches('input,textarea,select')) renderEditor()
    editorStateUpdater?.()
  }
  if (tab === 'settings' && !document.activeElement?.matches('textarea,input,select')) renderSettings()
})

window.addEventListener('pagehide', () => {
  clearTimeout(searchTimer); clearTimeout(historyTimer); searchVersion++; discoveryVersion++
  if (stageTimer) { clearTimeout(stageTimer); void stageDraft() }
})

void action(async () => {
  acceptSnapshot(await api.request('bridge.state'))
  const staged = await api.request('bridge.readDraft').catch(() => null)
  if (staged?.dirty && Array.isArray(staged.config?.rules) && JSON.stringify(staged.base) === JSON.stringify(state.config)) {
    draft = clone(staged.config); dirty = true; selected = staged.selected || draft.rules[0]?.id || ''
  }
  const navigation = await api.request('bridge.navigation').catch(() => null)
  if (navigation === 'rules') switchTab('rules')
  render(); void discover(); void loadHistory(true)
})
