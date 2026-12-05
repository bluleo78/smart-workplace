// genia-works mod — 세션별 접속 신원 선택(로그인 패널·전환·로그아웃), 신원 상태 줄, 키 파일 읽기 차단,
// 기존 수동 등록 정리. 토큰 주입은 하지 않는다(헤더 스크립트 담당 — 플러그인 MCP 가 mod 보다 먼저 연결된다).
// 규칙: $ 를 쓰는 코드는 모두 이 파일 안에 둔다(다른 파일 함수에 $ 를 넘기면 검증이 실패). lib.js 는 순수 함수만.
import { COMMANDS, parseKeyList, identityLabel, statusLabel, aiPick, isKeyPath, toolTargets, END_CLEARS, applyMaskedInput, maskOf, initializeBody, validName, validKey, findManualRegistrations, isAiKeyRegistration, isHeaderScriptCall, HEADER_SCRIPT_DENY, KEY_PATH_DENY, mentionsHost, sameServer, isHeadless, HEADLESS_SWITCH, HEADLESS_LOGIN, containsSecretKey, validClaudeToken, splitAgentArgs, agentRunArgs, isRealAsk, isUnattendedLaunch, unattendedAskDeny, promptKind, shouldHeartbeat, HEARTBEAT_INTERVAL_SEC, HEARTBEAT_TICK_SLACK_SEC, toolBeatDue, isAiLaunch, shouldWrapTestCommand, wrapWithTestLock, parseTestLockConfig, compileTestPatterns } from './lib.js'

const SERVER = 'plugin:genia-works:genia-works'
let opts = {}
// 대화형 여부 — session.start 가 알려 준다(모르면 undefined → 대화형으로 본다). 명령의 origin 과 함께 isHeadless 로 판정.
let interactive

// 플러그인 scripts/ 의 sh 스크립트 실행 — 키 저장소·세션 선택 파일은 스크립트만 다룬다(원자적 교체·권한 규칙을 한곳에).
async function script($, name, args, stdin) {
  const init = stdin === undefined ? {} : { stdin }
  return $.process.run([$.plugin.root + '/scripts/' + name, ...args], init)
}

// 등록된 AI 키 목록(키 값 없이) — 실패해도 빈 목록으로 본다(종료 코드는 보지 않는다).
async function listKeys($) {
  return parseKeyList((await script($, 'gw-keys', ['list'])).stdout)
}

// 이 세션에서 고른 이름(없으면 빈 문자열) — 종료 코드는 보지 않는다. 종료 코드가 필요한 곳(identityInput)은 직접 부른다.
async function sessionSelection($) {
  return (await script($, 'gw-session', ['show'])).stdout.trim()
}

// 키 모양이 든 명령 인자·프롬프트를 막을 때 사람에게 보이는 고정 문구 — 키 값은 포함하지 않는다(명령 결과는 대화 기록에 남는다).
const ARGS_KEY_REFUSE = '키는 명령에 넣을 수 없습니다 — ' + COMMANDS.login + ' 의 「새 AI 추가」에 붙여 넣으세요'
const PROMPT_KEY_DROP = 'genia-works 키나 토큰은 대화에 넣을 수 없습니다 — 입력을 지우고(Ctrl+U) AI 키는 /genia-works:login 에, 내 토큰은 /plugin configure genia-works@genia-works 에, AI 칸의 setup-token 은 /genia-works:start-agent 패널에 넣으세요'

// 토스트 표시 시간 — 길게 읽어야 하는 안내(12초)와 보통 안내(10초).
const TOAST_LONG = { timeoutMs: 12000 }
const TOAST_MID = { timeoutMs: 10000 }

// 지금 이 세션의 신원 판단 재료 — 상태 줄(statusLabel)과 as(인자 없음, identityLabel)가 같은 입력을 쓴다.
// 고른 이름의 키가 없는지, 내 토큰이 어디에도 없는지도 함께 담는다.
async function identityInput($) {
  // 서로 기대지 않는 읽기는 함께 보낸다. 고른 이름의 키 확인(has)만 그 이름에 기대므로 뒤에 한다.
  const [shown, as, envToken] = await Promise.all([scriptOrFail($, 'gw-session', ['show']), $.env.get('GENIA_WORKS_AS'), $.env.get('GENIA_WORKS_TOKEN')])
  const selected = shown.exitCode === 0 ? shown.stdout.trim() : ''
  const pick = aiPick({ selected, as })
  // 키 확인이 실패하면(프로세스 오류 포함) 「키 없음」 — 키를 읽지 못하면 헤더 스크립트도 그 키로 접속하지 못한다.
  const keyMissing = Boolean(pick) && (await scriptOrFail($, 'gw-keys', ['has', pick])).exitCode !== 0
  return { selected, as, hasEnvToken: Boolean(envToken), keyMissing, hasToken: Boolean(envToken || opts.token) }
}

// 스크립트 실행 자체가 실패(프로세스 오류)하면 종료 코드 실패로 바꾼다 — 신원 읽기는 헤더 스크립트처럼 「선택 없음·키 없음」으로 이어 간다.
async function scriptOrFail($, name, args) {
  return script($, name, args).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }))
}

// 상태 줄 — AI 신원을 쓰는 중일 때만 보이고, 그 밖에는 지운다(WP-403). 부르는 쪽이 타이머 안이라 던지지 않는다.
// 여러 갱신(시작·다시 연결·수동 등록 정리)이 겹치면 마지막에 시작한 것만 쓴다 — 늦게 끝난 옛 읽기가 내 토큰으로 돌아온 뒤 AI 이름을 다시 띄우지 않게.
// (로그인 화면의 attempt 와 따로 둔다 — 화면을 열고 닫을 때마다 오르는 그 값을 쓰면 화면 조작이 상태 줄 갱신을 버린다.)
// 신원을 읽지 못하면 지운다 — 사용자 결정(AI 사용 중 말고는 상태 줄을 쓰지 않는다). 현재 신원은 인자 없는 as 로 확인한다.
let statusRev = 0
async function refreshStatus($) {
  const rev = ++statusRev
  const text = await identityInput($).then(statusLabel, () => undefined)
  if (rev !== statusRev) return
  try {
    $.ui.status(text)
  } catch {}
}

// 다시 연결 — 명령 처리 안에서 바로 $.command.run 을 부르면 턴을 막아 거부되므로 타이머로 미룬다(3차 실험).
function reconnectSoon($) {
  $.clock.after(300, async () => {
    try {
      await $.command.run({ command: 'mcp', args: 'reconnect ' + SERVER })
    } catch (err) {
      $.ui.toast('genia-works 다시 연결 실패: ' + String(err))
    }
    await refreshStatus($)
  })
}

// 신원 전환 — 선택 파일을 쓰고 다시 연결한다. 키 없는 이름은 저장하지 않는다.
// 답에 name 을 되울리므로, 키 모양 인자는 부르는 쪽(as 명령)에서 먼저 거절한다.
async function switchTo($, name) {
  const r = await script($, 'gw-session', ['select', name])
  if (r.exitCode === 4) return `${name} 키가 없습니다 — ${COMMANDS.login} 에서 「새 AI 추가」로 등록하세요`
  if (r.exitCode !== 0) return '이 세션을 찾지 못해 바꾸지 못했습니다'
  reconnectSoon($)
  return name === 'me' ? '내 토큰으로 접속합니다' : `${name} 로 접속합니다`
}

// as 인자 없음 — 현재 신원과 등록된 이름(키 값 없이)
async function describe($) {
  const [list, input] = await Promise.all([listKeys($), identityInput($)])
  const names = list.length ? list.map((k) => k.name).join(', ') : '(없음)'
  return `현재: ${identityLabel(input)} · 등록된 AI: ${names}`
}

const PANE = 'genia-works-login'
const PANE_TITLE = 'genia-works 로그인'
// 패널 상태 — keyBuf(실제 키)는 저장 성공·실패, 검증·확인 실패, 화면 이동(go·키 바꾸기), 패널 닫기에서 비운다
// (덮어쓰기 확인 단계만 같은 키로 다시 누르도록 남긴다). 화면에는 maskOf(keyBuf)만 그린다.
// attempt: 열기·이동·닫기마다 올라가는 번호 — 서버 확인 중에 화면이 바뀌었으면 늦게 온 저장을 버린다.
let attempt = 0
// formRev: 추가 화면 두 입력칸의 세대 번호 — 칸의 key(gw-key-<번호>·gw-name-<번호>)에 들어가 제출·열기마다 올라간다.
// 엔진은 Enter 로 제출한 칸의 글을 비우고, 같은 value 를 다시 그려도 되살리지 않는다. 그래서 제출 때마다 새 칸을 세워
// 실제 값(이름, 가린 키)을 보인 채로 새로 그린다. 패널 상태와 따로 두어 다시 열어도 줄지 않는다(지난 그림의 칸을 재사용하지 않게).
// (attempt 와 formRev 를 합치지 않는다: attempt 는 키를 버릴 때마다 올라 늦은 저장을 무효로 하고, formRev 는 칸을 새로 세울 때만 올라 열기·제출에서만 바뀐다 — 수명이 다르다.)
let formRev = 0
const fieldKey = (kind) => 'gw-' + kind + '-' + formRev // kind: 'key'|'name'

// 패널 상태 한 벌 — 기본값에 over 를 덮어 쓴다(필드를 한곳에서 정의).
function blankPane(over) {
  return { view: 'pick', list: [], current: '', envToken: false, keyBuf: '', name: '', message: '', confirm: '', rekey: '', busy: false, ...over }
}
let pane = blankPane()

// 입력해 둔 키를 버리고 진행 중인 서버 확인을 무효로 한다 — 열기·이동·닫기 어디서나 같이 해야 하는 두 가지.
function dropSecret() {
  attempt++
  pane.keyBuf = ''
}

// 화면 이동 — 키를 버리고 메시지·확인·키 바꾸기 표시를 지운 뒤 patch 를 적용한다.
// field: 추가 화면에서 포커스를 둘 칸('name' 이면 이름 칸, 그 밖에는 키 칸) — 제출한 칸으로 포커스를 돌려주려 submitForm 이 쓴다.
function enterView(view, patch) {
  dropSecret()
  Object.assign(pane, { view, message: '', confirm: '', rekey: '', field: 'key' }, patch)
}

// 화면마다 포커스를 둘 첫 요소 — 화면이 바뀌면 포커스가 있던 요소가 사라지므로 여기로 직접 옮긴다.
function focusKeyOf(p) {
  if (p.view === 'add') return fieldKey(p.field === 'name' ? 'name' : 'key')
  if (p.view === 'saved') return 'gw-switch-now'
  if (p.view === 'pick') return 'gw-pick-me'
  return p.list.length ? 'gw-rekey-' + p.list[0].name : 'gw-back'
}

// 다시 그리고 target 요소로 포커스를 옮긴다 — 패널 안에서 화면이 바뀔 때 autoFocus 는 적용되지 않는다
// (엔진은 사이트가 키보드를 「가져갈」 때만 autoFocus 를 쓴다). 포커스가 있던 요소가 사라지면 키보드가 패널 밖
// (Claude 입력창)으로 나가 붙여 넣은 키가 평문으로 들어갈 수 있으므로(결함 B), 옛 요소가 아직 그려져 패널이 키를 쥔
// 지금 $.ui.focus 를 먼저 걸고 그다음 다시 그리기를 요청한다 — 아직 없는 요소는 다음 그림까지(시간 제한 안에서) 기다리므로,
// 기다림은 이 다시 그리기로 풀린다(라이브: 「＋ 새 AI 추가」 Enter 뒤 30ms 만에 붙여 넣어도 키 칸에 들어간다).
// reclaim: 패널 안의 누름·제출이 곧바로 일으킨 전환일 때만 true(reclaimPane 참조).
// 서버 확인·삭제처럼 늦게 끝나는 전환은 reclaim 없이 $.ui.focus 만 해 본다 — 그사이 사람이 일부러 입력창으로 옮겼다면
// 키보드를 도로 뺏지 않는다(패널은 새 화면을 그대로 보인다).
// 포커스 실패는 저장·전환·닫기를 막지 않는다. ui.render 처리기 안에서는 부르지 않는다(자기 그림을 기다릴 수 없다).
// id: 포커스를 옮길 패널(기본은 로그인 패널 — AI 띄우기 패널도 같은 순서를 쓴다). reclaim 은 로그인 패널에서만 쓴다.
async function refocus($, target, reclaim, id = PANE) {
  let moving
  try {
    moving = $.ui.focus({ requestId: id, key: target }) // 기다리지 않고 먼저 건다 — 다시 그리기 전에 불러야 한다
  } catch {}
  $.ui.invalidate('ui.render')
  try {
    const r = await moving
    if (r?.deny && reclaim) await reclaimPane($, target)
  } catch {} // 포커스가 안 돼도 새 화면은 이미 그리라고 했다
}

// 포커스가 거절됐을 때(누름과 함께 키보드를 잃었다) 패널이 아직 열려 있으면 focus 로 다시 열어 키보드를 되찾고 한 번 더 옮긴다
// (입력창이 비어 있을 때만 엔진이 받아 준다).
async function reclaimPane($, target) {
  if (focusKeyOf(pane) !== target) return // 그사이 화면이 또 바뀌었다(예: 저장이 끝나 저장 화면) — 그 전환이 포커스를 맡는다
  if (!(await $.ui.panes()).some((p) => p.id === PANE)) return // 그사이 닫혔다 — 다시 열지 않는다
  await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true, closeOnEscape: true })
  await $.ui.focus({ requestId: PANE, key: target })
}

// 화면 이동 + 다시 그리기 + 포커스 — 패널 안의 화면 전환은 모두 여기를 거친다. reclaim 은 refocus 에 그대로 넘긴다.
async function showView($, view, patch, reclaim = false) {
  enterView(view, patch)
  await refocus($, focusKeyOf(pane), reclaim)
}

// 패널 열기 — 등록된 AI 가 없으면 바로 「새 AI 추가」 화면으로 간다.
async function openLogin($) {
  const [list, selected, as, token] = await Promise.all([listKeys($), sessionSelection($), $.env.get('GENIA_WORKS_AS'), $.env.get('GENIA_WORKS_TOKEN')])
  // 현재 신원 — 세션 선택이 없으면 GENIA_WORKS_AS 가 가리키는 이름을 현재로 본다(헤더 스크립트와 같은 우선순위)
  const current = selected || (as ?? '')
  dropSecret() // 이전 패널의 키를 버리고 진행 중인 확인을 무효로 한다
  formRev++ // 지난 패널의 입력칸을 재사용하지 않는다
  pane = blankPane({ view: list.length ? 'pick' : 'add', list, current, envToken: Boolean(token) })
  // 한 번만 연다(focus 는 요청일 뿐 — 입력창에 글이 있으면 엔진이 거절한다). 다시 열 때 엔진은 지난 그림(settled)을
  // 재사용하고 autoFocus 도 그 지난 그림에 걸므로, 연 뒤 새 상태로 다시 그리게 하고 포커스를 새 그림의 첫 요소로
  // 한 번 옮겨 본다(reclaim 없음 — 거절되면 두 번째로 열지 않고 그대로 둔다).
  await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true, closeOnEscape: true })
  await refocus($, focusKeyOf(pane))
}

// 키 확인 — 그 키로 initialize 를 보내 401 이면 거절. 네트워크 오류·무응답(10초)은 저장하지 않고 고정 문구로 알린다(오류 원문엔 키가 섞일 수 있어 쓰지 않는다).
async function verifyKey($, key) {
  const ac = new AbortController()
  try {
    const timeout = $.clock.sleep(10000, { signal: ac.signal }).then(() => 'timeout', () => 'aborted')
    const fetched = $.http
      .fetch(opts.server_url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: initializeBody(),
      })
      .catch(() => 'error')
    const r = await Promise.race([fetched, timeout])
    if (r === 'timeout') return '서버 응답이 없습니다 — 잠시 뒤 다시 시도하세요'
    if (r === 'error') return '서버에 접속하지 못했습니다 — 잠시 뒤 다시 시도하세요'
    if (r.status === 401) return '키가 맞지 않습니다(만료·회수 여부를 확인하세요)'
    if (!r.ok) return '서버 확인에 실패했습니다: HTTP ' + r.status
    return ''
  } finally {
    ac.abort() // 남은 타이머 정리
  }
}

// 덮어쓰기 확인 상태 되돌리기 — 확인은 「그 이름·그 시도」에만 유효하다. 실패하거나 키·이름 입력이 바뀌면 다시 묻는다.
// 단, 관리 화면의 「키 바꾸기」(rekey)로 들어온 같은 이름은 사용자가 이미 바꾸기로 골랐으므로 확인을 미리 켜 둔다(두 번 묻지 않음).
function resetConfirm() {
  pane.confirm = pane.rekey && pane.rekey === pane.name.trim() ? 'overwrite-' + pane.rekey : ''
}

// 새 키 저장 — 이름·형식 검사 → (덮어쓰기면 한 번 더 확인) → 서버 확인 → gw-keys add(stdin).
// 저장 성공·실패와 검증 실패에서는 keyBuf 를 비운다(키를 메모리에 오래 두지 않는다). 덮어쓰기 확인 단계만 같은 키로 다시 누르도록 남긴다.
// 진행 중(busy)에는 다시 눌러도 무시한다. 저장 화면으로의 전환은 포커스 이동을 기다리지 않는다 — busy 를 포커스 기다림 동안 쥐지 않게.
async function saveNewKey($) {
  if (pane.busy) return
  pane.busy = true
  try {
    const key = pane.keyBuf.trim()
    const name = pane.name.trim()
    const fail = (m) => { pane.keyBuf = ''; pane.message = m; resetConfirm() }
    if (!validName(name)) return fail('이름은 영문·숫자·._@- 만 쓸 수 있습니다(me 는 예약)')
    if (key.startsWith('swp_')) return fail('내 토큰(swp_)은 /plugin › genia-works › 설정에 넣으세요')
    if (!validKey(key)) return fail('AI 키는 ak_ 로 시작하고 영문·숫자·_- 로만 이뤄집니다')
    if (pane.list.some((k) => k.name === name) && pane.confirm !== 'overwrite-' + name) {
      pane.confirm = 'overwrite-' + name
      return void (pane.message = `${name} 키를 바꿀까요? 한 번 더 저장을 누르면 바꿉니다`)
    }
    pane.message = '확인 중…'
    $.ui.invalidate('ui.render')
    const mine = attempt
    const bad = await verifyKey($, key)
    if (mine !== attempt) return // 확인 중에 취소·이동했다 — 저장도 화면 전환도 하지 않는다
    if (bad) return fail(bad)
    const r = await script($, 'gw-keys', ['add', name], key + '\n')
    pane.keyBuf = ''
    if (r.exitCode !== 0) {
      resetConfirm()
      return void (pane.message = '저장하지 못했습니다: ' + r.stderr.trim())
    }
    // 저장 화면으로 — 제출한 입력칸이 사라지므로 포커스를 「바꾸기」로 옮겨 본다(Enter 가 「나중에」에 걸리던 결함 A).
    // 서버 확인 뒤의 늦은 전환이라 reclaim 없이, 기다리지 않고 건다(refocus 는 실패를 스스로 삼킨다).
    void showView($, 'saved', { name, message: `✓ ${name} 키를 확인하고 저장했습니다. 지금 이 AI 로 바꿀까요?` })
  } finally {
    pane.busy = false
  }
}

// 추가 화면 입력칸의 Enter — field: 제출한 칸('key'|'name').
// 엔진이 제출한 칸을 비우므로, 기다리기 전에 곧바로 새 세대의 칸(실제 값을 든)을 세우고 포커스를 그 칸으로 옮긴다
// (제출로 키보드를 쥔 칸이 사라지므로 이 이동은 누름이 일으킨 것 — reclaim). 그 뒤의 저장·실패는 같은 칸에서 값만 바뀐다.
// 포커스 기다림과 저장은 함께 진행한다(포커스를 기다리느라 저장이 늦지 않게).
async function submitForm($, field) {
  pane.field = field
  formRev++
  const focusing = refocus($, focusKeyOf(pane), true)
  await saveNewKey($)
  if (pane.view === 'add') $.ui.invalidate('ui.render') // 확인 문구·실패 문구를 그린다(성공해 저장 화면으로 갔으면 showView 가 이미 그렸다)
  await focusing
}

// 패널 닫기 — 플러그인이 스스로 닫을 때는 자기 ui.close 처리기가 불리지 않으므로 여기서 키를 먼저 비운다.
// (사람이 Esc 로 닫는 경우는 아래 ui.close 처리기가 비운다.)
async function closePane($) {
  dropSecret()
  await $.ui.close({ id: PANE })
}

// 신원 전환 후 패널 닫기 — 결과 문장은 토스트로도 보인다.
async function pickAndClose($, name) {
  pane.message = await switchTo($, name)
  $.ui.toast(pane.message)
  await closePane($)
}

// 키 삭제 — 지금 쓰는 이름이면 세션 선택을 「내 토큰」으로 돌리고(clear 가 아니라 select me — clear 면 GENIA_WORKS_AS 로 되돌아간다) 다시 연결한 뒤 지운다. 이후 목록을 다시 읽는다. 스크립트가 실패하면 알리고 멈춘다.
// 현재 이름이 GENIA_WORKS_AS 로만 정해진 경우(세션 선택 없음)는 알림만 하고, 환경변수를 바꾸라고 알린다.
async function removeKey($, name) {
  let note = ''
  if (pane.current === name) {
    const sel = await sessionSelection($)
    if (sel === name) {
      const c = await script($, 'gw-session', ['select', 'me'])
      if (c.exitCode !== 0) return void (pane.message = '세션 선택을 돌리지 못해 지우지 않았습니다')
      reconnectSoon($)
      pane.current = ''
    } else {
      note = ' (GENIA_WORKS_AS 가 이 이름을 가리킵니다 — 환경변수를 바꾸세요)'
    }
  }
  const r = await script($, 'gw-keys', ['remove', name])
  if (r.exitCode !== 0) return void (pane.message = '키를 지우지 못했습니다: ' + r.stderr.trim())
  pane.list = await listKeys($)
  // 누른 「지우기」 버튼이 그 줄과 함께 사라지므로 화면을 다시 세우고 포커스를 옮긴다(목록이 비면 추가 화면의 키 칸).
  // 스크립트를 거친 늦은 전환이라 reclaim 없이 — 그사이 입력창으로 옮겼으면 키보드를 뺏지 않는다.
  await showView($, pane.list.length ? 'manage' : 'add', { message: `${name} 키를 지웠습니다` + note })
}

// 패널 트리 — view 별(pick·add·saved·manage). 상태가 바뀌면 invalidate 로 다시 그린다.
function renderPane($, e) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const redraw = () => $.ui.invalidate('ui.render')
  const go = (view) => () => showView($, view, undefined, true)
  // 이 화면의 포커스 대상에만 autoFocus — 사람이 ctrl+x tab 으로 패널을 다시 잡을 때도 refocus 와 같은 요소에서 시작한다.
  const target = focusKeyOf(pane)
  const af = (key) => (key === target ? { autoFocus: true } : {})
  const msg = pane.message ? h(Text, null, pane.message) : null
  let body
  if (pane.view === 'pick') {
    body = [
      h(Text, null, '이 세션을 어느 신원으로 쓸까요?'),
      h(Button, { key: 'gw-pick-me', ...af('gw-pick-me'), label: '내 토큰' + (pane.envToken ? ' (환경변수 GENIA_WORKS_TOKEN)' : '') + (pane.current === '' || pane.current === 'me' ? '  (현재)' : ''), onPress: async () => { await pickAndClose($, 'me') } }),
      ...pane.list.map((k) =>
        h(Button, { key: 'gw-pick-' + k.name, label: `${k.name}  등록 ${k.added}` + (pane.current === k.name ? '  (현재)' : ''), onPress: async () => { await pickAndClose($, k.name) } })),
      h(Button, { key: 'gw-add', label: '＋ 새 AI 추가', onPress: go('add') }),
      h(Button, { key: 'gw-manage', label: '등록된 AI 관리…', onPress: go('manage') }),
      msg,
    ]
  } else if (pane.view === 'add') {
    // 이 그림의 칸 세대 — 제출로 세대가 바뀐 뒤 옛 칸에서 늦게 온 입력은 버린다(새 칸이 실제 값을 들고 있다).
    const rev = formRev
    const live = () => rev === formRev
    body = [
      // 안전장치 — 패널이 키보드를 쥐지 않은 채 추가 화면이 보이면 알린다. 이 줄이 보일 때는 붙여 넣은 키가 이미 Claude 입력창에
      // 들어가 있을 수 있으므로(Enter 와 붙여넣기가 한꺼번에 들어온 경우) 「보내지 말고 지우기」를 먼저, 다시 붙여 넣는 방법을 다음에 적는다.
      e.props?.isFocused === false ? h(Text, { color: 'yellow' }, '⚠ 이 패널에 키보드가 없습니다 — 키가 Claude 입력창에 들어갔다면 Enter 를 누르지 말고 Ctrl+U 로 지우세요(키 모양이 든 입력은 플러그인이 보내지 못하게 막습니다). 붙여 넣으려면 ctrl+x tab 으로 패널에 온 뒤 붙여 넣으세요') : null,
      h(Input, {
        key: fieldKey('key'), label: 'AI 키', placeholder: '관리자 › 에이전트에서 발급한 ak_ 키', value: maskOf(pane.keyBuf), ...af(fieldKey('key')),
        onInput: (v) => { if (!live()) return; pane.keyBuf = applyMaskedInput(pane.keyBuf, v); resetConfirm(); redraw() },
        onSubmit: () => (live() ? submitForm($, 'key') : undefined),
      }),
      h(Input, {
        key: fieldKey('name'), label: '이름', placeholder: '이 AI 의 아이디', value: pane.name, submitLabel: '확인하고 저장', ...af(fieldKey('name')),
        onInput: (v) => { if (!live()) return; pane.name = v; resetConfirm(); redraw() },
        onSubmit: () => (live() ? submitForm($, 'name') : undefined),
      }),
      msg,
      h(Text, { dimColor: true }, `터미널에서 넣으려면: "${$.plugin.root}/scripts/gw-set-key" ${pane.name.trim() || '<이름>'}`),
      pane.list.length ? h(Button, { key: 'gw-back', label: '← 돌아가기', onPress: go('pick') }) : null,
      h(Button, { key: 'gw-cancel', label: '취소', onPress: async () => { await closePane($) } }),
    ]
  } else if (pane.view === 'saved') {
    body = [
      msg,
      h(Button, { key: 'gw-switch-now', ...af('gw-switch-now'), label: '바꾸기', onPress: async () => { await pickAndClose($, pane.name) } }),
      h(Button, { key: 'gw-later', label: '나중에', onPress: async () => { await closePane($) } }),
    ]
  } else {
    body = [
      h(Text, null, '등록된 AI 관리'),
      ...pane.list.flatMap((k) => [
        h(Text, { key: 'gw-row-' + k.name }, `${k.name}  등록 ${k.added}`),
        h(Button, { key: 'gw-rekey-' + k.name, ...af('gw-rekey-' + k.name), label: `${k.name} 키 바꾸기`, onPress: () => showView($, 'add', { name: k.name, rekey: k.name, confirm: 'overwrite-' + k.name }, true) }), // 키 바꾸기는 덮어쓰기를 이미 고른 것(resetConfirm 과 같은 규칙)
        h(Button, { key: 'gw-remove-' + k.name, label: `${k.name} 삭제`, onPress: () => { pane.confirm = 'remove-' + k.name; redraw() } }),
        pane.confirm === 'remove-' + k.name
          ? h(Box, { flexDirection: 'column' },
              h(Text, null, `${k.name} 키를 이 컴퓨터에서 지울까요?`),
              h(Button, { key: 'gw-remove-confirm-' + k.name, label: '지우기', onPress: async () => { await removeKey($, k.name); redraw() } }))
          : null,
      ]),
      msg,
      h(Button, { key: 'gw-back', ...af('gw-back'), label: '← 돌아가기', onPress: go(pane.list.length ? 'pick' : 'add') }),
    ]
  }
  return h(Box, { flexDirection: 'column' }, ...body.filter(Boolean))
}

// 기존 수동 등록 자동 정리(2026-10-15 사용자 결정) — 같은 주소에 사람이 손으로 등록한 서버가 있으면
// Claude Code 가 플러그인 서버를 가려 버린다. 플러그인 토큰으로 접속 확인을 통과하면 그 등록을 지우고 알린다.
// 이미 도는 중이면 다시 시작하지 않는다(세션 시작마다 한 번 다시 허용).
let cleanupRunning = false

// 옛 설정(f.config)에는 예전 수동 토큰이 들어 있을 수 있다 — 되살리기용으로 이 함수 안 변수에만 두고 로그·토스트에 쓰지 않는다.
async function cleanupManual($) {
  if (cleanupRunning) return
  cleanupRunning = true
  try {
    await cleanupManualInner($)
  } finally {
    cleanupRunning = false
  }
}

async function cleanupManualInner($) {
  const home = await $.env.get('HOME')
  let cfg
  try {
    const raw = await $.fs.read(home + '/.claude.json')
    // 큰 파일을 파싱하기 전에 싼 선검사 — 이 서버의 호스트가 글자로도 안 보이면 등록이 있을 수 없다(.mcp.json 경고는 그대로 하도록 빈 설정으로 이어 간다).
    cfg = mentionsHost(raw, opts.server_url) ? JSON.parse(raw) : {}
  } catch {
    return // ~/.claude.json 이 없거나 읽을 수 없으면 정리할 것이 없다
  }
  const root = await $.session.root()
  const all = findManualRegistrations(cfg, root, opts.server_url)
  await warnProjectMcp($, root)
  // AI 키(Bearer ak_)로 연결된 등록은 지우지 않는다 — 지우면 그 프로젝트가 사람 신원으로 바뀌고 키도 잃는다. 키 값은 알리지 않는다.
  const found = all.filter((f) => !isAiKeyRegistration(f.config))
  const kept = all.filter((f) => isAiKeyRegistration(f.config))
  const removeHint = (f) => `claude mcp remove ${f.name} -s ${f.scope}`
  for (const f of kept) {
    $.ui.toast(`기존 genia-works 등록(${f.name})은 AI 키로 연결돼 있어 그대로 둡니다 — 이 키를 ${COMMANDS.login} 으로 등록한 뒤 ${removeHint(f)} 로 지우세요`, TOAST_LONG)
  }
  if (found.length === 0) return
  if (!opts.token) {
    $.ui.toast('기존 genia-works 등록이 있습니다 — /plugin › genia-works › 설정에 내 토큰을 넣으면 정리합니다', TOAST_MID)
    return
  }
  // 플러그인 토큰이 서버에 통하는지 먼저 확인 — 통하지 않는데 지우면 연결이 둘 다 끊긴다.
  if (await verifyKey($, opts.token)) {
    $.ui.toast('플러그인 토큰으로 접속하지 못했습니다 — 기존 등록을 그대로 둡니다', TOAST_MID)
    return
  }
  // 되살리기 — 이미 지운 항목을 원래 설정으로 다시 등록한다. 하나라도 실패하면 false.
  // 주의: 옛 설정(토큰 포함 가능)이 잠시 명령 인자(argv)에 실린다 — add-json 이 JSON 을 인자로만 받아 피할 수 없다.
  const restore = async (done) => {
    let allOk = true
    for (const f of done) {
      try {
        const r = await $.process.run(['claude', 'mcp', 'add-json', f.name, JSON.stringify(f.config), '-s', f.scope], { cwd: root })
        if (r.exitCode !== 0) allOk = false
      } catch {
        allOk = false
      }
    }
    return allOk
  }
  const restoreToast = async (done, okText) => {
    const text = (await restore(done)) ? okText : '기존 등록을 되살리지 못했습니다 — 터미널에서 claude mcp add 로 다시 등록하세요'
    if (text) $.ui.toast(text, TOAST_LONG) // okText 가 빈 문자열이면 성공 시 따로 알리지 않는다(뒤따르는 토스트가 있다)
  }
  const removed = []
  for (const f of found) {
    let r
    try {
      r = await $.process.run(['claude', 'mcp', 'remove', f.name, '-s', f.scope], { cwd: root })
    } catch {
      await restoreToast(removed, '')
      $.ui.toast(`claude 명령을 찾지 못해 기존 등록을 지우지 못했습니다 — 터미널에서 ${removeHint(f)} 를 실행하세요`, TOAST_LONG)
      return
    }
    if (r.exitCode !== 0) {
      await restoreToast(removed, '')
      $.ui.toast(`기존 등록 ${f.name} 을 지우지 못했습니다 — 터미널에서 ${removeHint(f)} 를 실행하세요`, TOAST_LONG)
      return
    }
    removed.push(f)
  }
  let connected = false
  try {
    const c = await $.mcp.connect('genia-works') // 이 플러그인 .mcp.json 의 서버 키
    // 세션이 아직 옛 수동 서버를 들고 있으면 connect 가 그 이름(≠SERVER)으로 답한다 — 옛 연결·옛 토큰이라 확인이 되지 않으므로 연결 안 됨으로 본다.
    connected = c.isConnected && c.server === SERVER
  } catch {}
  if (!connected) {
    // 연결이 안 돼도 되살리지 않는다 — 되살리면 수동 등록이 플러그인 서버를 계속 가린다(세션 시작마다 되풀이).
    // 위 토큰 확인이 이 서버가 플러그인 토큰을 받아들임을 이미 보였으므로, 다음 시작부터는 플러그인 연결이 선다.
    // AI 키 등록을 남겨 두었다면 그것이 계속 플러그인 연결을 가리므로 「다시 시작하면 바뀝니다」를 약속하지 않는다.
    $.ui.toast(
      kept.length
        ? `기존 genia-works 수동 등록을 지웠습니다 — 남겨 둔 AI 키 등록(${kept.map((f) => f.name).join(', ')})을 지운 뒤 다시 시작해야 플러그인 연결로 바뀝니다`
        : '기존 genia-works 수동 등록을 지웠습니다 — 이 세션은 다시 시작하면 플러그인 연결로 바뀝니다',
      TOAST_LONG,
    )
    return
  }
  let ok = false
  try {
    const res = await $.mcp.call(SERVER, 'list_projects', {}) // 읽기 전용·인자 없음
    ok = !res?.isError
  } catch {}
  if (!ok) {
    // 플러그인 연결인데 도구가 안 돈다 — 확인할 수 없는 상태로 둘 수 없어 원래 등록으로 되돌린다.
    await restoreToast(removed, '플러그인 연결 확인에 실패해 기존 등록을 되살렸습니다')
    return
  }
  const scopes = [...new Set(removed.map((f) => (f.scope === 'user' ? '사용자 범위' : '이 프로젝트')))].join('·')
  $.ui.toast(`기존 genia-works 수동 등록(${scopes})을 지우고 플러그인 연결로 바꿨습니다. 이미 떠 있는 다른 세션은 다시 시작하면 바뀝니다.`, TOAST_LONG)
  await refreshStatus($)
}

// 프로젝트 .mcp.json(커밋 파일)에 같은 서버가 있으면 경고만 — 자동으로 고치지 않는다.
async function warnProjectMcp($, root) {
  try {
    const p = JSON.parse(await $.fs.read(root + '/.mcp.json'))
    const hit = Object.values(p?.mcpServers ?? {}).some((c) => c?.url && sameServer(c.url, opts.server_url))
    if (hit) $.ui.toast('이 프로젝트 .mcp.json 의 genia-works 등록이 플러그인 연결을 가립니다 — 그 항목을 지우세요', TOAST_MID)
  } catch {
    // .mcp.json 없음 — 할 일 없음
  }
}

// ── start-agent 패널(WP-1337) ─────────────────────────────────────────────────────────────────────────────
// /genia-works:start-agent 를 치면 스킬보다 먼저 이 패널이 떠 AI 를 고르고 그 AI 칸의 모델 로그인(기억한 setup-token·새 setup-token·
// 이 컴퓨터의 claude 로그인)을 정한다. setup-token 은 로그인 패널의 키 칸처럼 가린 칸에 받아 gw-claude-token set(stdin)으로 바로 적는다 —
// 대화·명령 인자에는 실리지 않는다. 고르면 패널을 닫고 같은 명령을 고른 AI 이름으로 다시 돌려(origin plugin — 아래 command.run 이 통과시킨다)
// 스킬이 저장소 준비·칸 띄우기를 이어 한다(다시 돌린 그 한 번은 relaunch 로 알아본다). 로그인이 바뀌었으면 --restart 를 붙여 돌던 칸도 새 로그인으로 뜨게 한다.
// Pod(비대화형)는 이 패널을 거치지 않는다 — 그쪽 토큰은 Secret 의 CLAUDE_CODE_OAUTH_TOKEN 을 agent-project start 가 적는다.
const AGENT_PANE = 'genia-works-start-agent'
const AGENT_PANE_TITLE = 'AI 띄우기'
const START_AGENT = 'genia-works:start-agent'
// 패널 상태 — tokBuf(실제 토큰)는 저장 성공·실패, 화면 이동, 닫기에서 비운다. 화면에는 maskOf(tokBuf)만 그린다.
// tokRev: 토큰 칸의 세대 번호 — 로그인 패널의 formRev 와 같은 까닭(Enter 로 비워진 칸을 새 칸으로 세운다).
let tokRev = 0
function blankAgentPane(over) {
  return { view: 'pick', list: [], name: '', cli: '', login: 'local', rest: '', tokBuf: '', message: '', busy: false, ...over }
}
let agentPane = blankAgentPane()
// 패널이 고른 뒤 다시 돌리는 start-agent 의 인자 — 이 한 번만 패널 없이 스킬로 보낸다(다른 플러그인·사람이 친 것은 늘 패널을 연다).
let relaunch = null
// AI 고르기 세대 — 실행기·로그인 상태를 읽는 사이 패널이 닫히면(취소·Esc) 늦게 끝난 고르기가 띄우지 않게 한다.
let pickSeq = 0

function agentFocusKey(p) {
  if (p.view === 'token') return 'gw-tok-' + tokRev
  if (p.view === 'login') return p.login === 'setup-token' ? 'gw-login-keep' : 'gw-login-token'
  return p.list.length ? 'gw-agent-' + p.list[0].name : 'gw-agent-cancel'
}

// 다시 그리고 포커스를 옮긴다 — 로그인 패널과 같은 refocus(포커스가 패널 밖으로 나가면 붙여 넣은 토큰이 Claude 입력창에 들어갈 수 있다).
function agentRefocus($) {
  return refocus($, agentFocusKey(agentPane), false, AGENT_PANE)
}

async function agentShow($, view, patch) {
  agentPane.tokBuf = ''
  if (view === 'token') tokRev++
  Object.assign(agentPane, { view, message: '' }, patch)
  await agentRefocus($)
}

// 명령 인자로 패널을 연다 — 이름을 받았고 등록된 AI 면 고르기를 건너뛴다. 등록된 AI 가 없으면 패널 없이 로그인 안내를 돌려준다.
async function openAgentPane($, args) {
  const list = await listKeys($)
  if (!list.length) return `등록된 AI 가 없습니다 — ${COMMANDS.login} 의 「새 AI 추가」로 그 AI 의 키를 넣은 뒤 다시 부르세요`
  const { name, cli, rest } = splitAgentArgs(args)
  agentPane = blankAgentPane({ list, rest, cli })
  tokRev++
  const known = name && list.some((k) => k.name === name)
  // 저장된 실행기가 claude 가 아니면 enterLogin 이 바로 잇는다(true) — 그때는 패널을 열지 않는다.
  if (known && (await enterLogin($, name, false))) return ''
  if (!known && name) agentPane.message = `${name} 키가 이 컴퓨터에 없습니다 — 아래에서 고르거나 ${COMMANDS.login} 으로 넣으세요`
  await $.ui.open({ id: AGENT_PANE, title: AGENT_PANE_TITLE, focus: true, closeOnEscape: true })
  await agentRefocus($)
  return ''
}

// 그 AI 칸의 실행기 — 이번 --cli, 없으면 그 AI 에 저장된 값(agent-project cli — 읽기만 하고 홈을 기억하지 않는다).
// 읽지 못하면 claude 로 본다(묻는 쪽이 안전하다 — 「그대로」면 영향이 없다).
async function launcherOf($, name) {
  if (agentPane.cli) return agentPane.cli
  try {
    const r = await script($, 'agent-project', ['cli', name, await $.session.root()])
    return r.exitCode === 0 ? r.stdout.trim() || 'claude' : 'claude'
  } catch {
    return 'claude'
  }
}

// AI 를 골랐다 — 그 AI 칸이 지금 쓸 로그인을 읽어 로그인 화면으로(false). 실행기가 claude 가 아니면(launcherOf) setup-token 은
// 쓰이지 않으므로 묻지 않고 바로 잇는다(true — 로그인을 바꿔 돌던 칸을 괜히 다시 띄우지 않게). 띄우지 않고 끝나도 true(이어 할 것 없음).
async function enterLogin($, name, redraw = true) {
  if (agentPane.busy) return true // 앞서 누른 AI 를 읽는 중 — 두 번 눌러 두 번 띄우지 않게
  agentPane.busy = true
  const seq = ++pickSeq
  let cli, r
  try {
    // 실행기와 로그인 상태는 서로 기대지 않으니 함께 읽는다. 상태를 읽지 못하면 unknown —
    // 「이 컴퓨터 로그인」을 고르면 있을지 모르는 토큰을 지우고 다시 띄운다(local 로 믿고 건너뛰지 않게).
    ;[cli, r] = await Promise.all([
      launcherOf($, name),
      script($, 'gw-claude-token', ['status', name]).catch(() => ({ exitCode: 1, stdout: '' })),
    ])
  } finally {
    agentPane.busy = false
  }
  if (seq !== pickSeq) return true // 읽는 사이 패널을 닫았다 — 띄우지 않는다
  if (cli !== 'claude') {
    agentPane.name = name
    await launchAgent($, false)
    return true
  }
  const out = r.exitCode === 0 ? r.stdout.trim() : ''
  const patch = { name, login: out === 'setup-token' || out === 'local' ? out : 'unknown' }
  if (redraw) await agentShow($, 'login', patch)
  else Object.assign(agentPane, { view: 'login', message: '' }, patch)
  return false
}

// 패널을 닫고 스킬을 고른 AI 로 돌린다 — 명령 처리 안에서 곧바로 $.command.run 을 부르면 턴을 막아 거부되므로 타이머로 미룬다(reconnectSoon 과 같다).
async function launchAgent($, changed) {
  const args = agentRunArgs({ name: agentPane.name, rest: agentPane.rest, changed })
  await closeAgentPane($)
  $.clock.after(300, async () => {
    relaunch = args
    try {
      await $.command.run({ command: START_AGENT, args })
    } catch (err) {
      $.ui.toast('AI 띄우기를 이어 하지 못했습니다: ' + String(err), TOAST_MID)
    } finally {
      // 엔진은 이 플러그인이 부른 명령에서 이 플러그인의 가로채기를 건너뛸 수 있어(그러면 표시가 쓰이지 않는다), 명령이 끝나면 늘 지운다 —
      // 남아 있으면 다음에 사람이 친 같은 명령이 패널을 건너뛴다. ($.command.run 은 그 명령을 다 돌린 뒤에 끝난다.)
      relaunch = null
    }
  })
}

async function closeAgentPane($) {
  pickSeq++ // 읽는 중인 AI 고르기를 무효로 한다
  agentPane.tokBuf = ''
  await $.ui.close({ id: AGENT_PANE })
}

// 로그인을 「이 컴퓨터의 claude 로그인」으로 — 기억한 토큰이 있으면 지운다(바뀌었으니 칸을 다시 띄운다).
async function useLocalLogin($) {
  if (agentPane.login === 'local') return launchAgent($, false)
  const r = await script($, 'gw-claude-token', ['clear', agentPane.name]).catch(() => ({ exitCode: 1 }))
  if (r.exitCode !== 0) {
    agentPane.message = '기억한 토큰을 지우지 못했습니다'
    return void $.ui.invalidate('ui.render')
  }
  await launchAgent($, true)
}

// 가린 칸의 setup-token 저장 — 형식 검사 → gw-claude-token set(stdin). 성공·실패 모두 토큰을 비운다. 원문은 어디에도 싣지 않는다.
async function saveClaudeToken($) {
  if (agentPane.busy) return
  agentPane.busy = true
  try {
    const token = agentPane.tokBuf.trim()
    agentPane.tokBuf = ''
    tokRev++ // Enter 로 비워진 칸 대신 새 칸을 세운다
    if (!validClaudeToken(token)) {
      agentPane.message = 'setup-token 은 sk-ant-oat01- 로 시작합니다 — 터미널에서 claude setup-token 으로 받은 값을 붙여 넣으세요'
      return void (await agentRefocus($))
    }
    const r = await script($, 'gw-claude-token', ['set', agentPane.name], token + '\n').catch(() => ({ exitCode: 1 }))
    if (r.exitCode !== 0) {
      agentPane.message = '토큰을 저장하지 못했습니다'
      return void (await agentRefocus($))
    }
    await launchAgent($, true)
  } finally {
    agentPane.busy = false
  }
}

function renderAgentPane($, e) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const redraw = () => $.ui.invalidate('ui.render')
  const target = agentFocusKey(agentPane)
  const af = (key) => (key === target ? { autoFocus: true } : {})
  const msg = agentPane.message ? h(Text, null, agentPane.message) : null
  const cancel = h(Button, { key: 'gw-agent-cancel', ...af('gw-agent-cancel'), label: '취소', onPress: async () => { await closeAgentPane($) } })
  let body
  if (agentPane.view === 'pick') {
    body = [
      h(Text, null, '어느 AI 를 띄울까요?'),
      ...agentPane.list.map((k) => h(Button, { key: 'gw-agent-' + k.name, ...af('gw-agent-' + k.name), label: k.name, onPress: async () => { await enterLogin($, k.name) } })),
      msg,
      cancel,
    ]
  } else if (agentPane.view === 'login') {
    const now = { 'setup-token': '기억한 setup-token', local: '이 컴퓨터의 claude 로그인', unknown: '읽지 못함' }[agentPane.login]
    body = [
      h(Text, null, `${agentPane.name} 칸의 claude 는 어떤 로그인으로 돌까요? (지금: ${now})`),
      agentPane.login === 'setup-token' ? h(Button, { key: 'gw-login-keep', ...af('gw-login-keep'), label: '기억한 setup-token 그대로', onPress: async () => { await launchAgent($, false) } }) : null,
      h(Button, { key: 'gw-login-token', ...af('gw-login-token'), label: agentPane.login === 'setup-token' ? '새 setup-token 넣기…' : 'setup-token 넣기…', onPress: () => agentShow($, 'token') }),
      h(Button, { key: 'gw-login-local', label: '이 컴퓨터의 claude 로그인' + (agentPane.login === 'local' ? '  (지금)' : ''), onPress: async () => { await useLocalLogin($) } }),
      msg,
      agentPane.list.length > 1 ? h(Button, { key: 'gw-login-back', label: '← AI 다시 고르기', onPress: () => agentShow($, 'pick') }) : null,
      cancel,
    ]
  } else {
    const rev = tokRev
    const live = () => rev === tokRev
    body = [
      e.props?.isFocused === false ? h(Text, { color: 'yellow' }, '⚠ 이 패널에 키보드가 없습니다 — 토큰이 Claude 입력창에 들어갔다면 Enter 를 누르지 말고 Ctrl+U 로 지우세요. 붙여 넣으려면 ctrl+x tab 으로 패널에 온 뒤 붙여 넣으세요') : null,
      h(Text, null, `${agentPane.name} 칸이 쓸 setup-token — 터미널에서 claude setup-token 으로 받은 값`),
      h(Input, {
        key: 'gw-tok-' + rev, label: 'setup-token', placeholder: 'sk-ant-oat01-…', value: maskOf(agentPane.tokBuf), submitLabel: '저장하고 띄우기', ...af('gw-tok-' + rev),
        onInput: (v) => { if (!live()) return; agentPane.tokBuf = applyMaskedInput(agentPane.tokBuf, v); redraw() },
        onSubmit: () => (live() ? saveClaudeToken($) : undefined),
      }),
      msg,
      h(Button, { key: 'gw-tok-back', label: '← 돌아가기', onPress: () => agentShow($, 'login') }),
      cancel,
    ]
  }
  return h(Box, { flexDirection: 'column' }, ...body.filter(Boolean))
}

// 세션 하트비트(WP-2353) — 일하는 동안(상태 파일 있음) 도구를 부를 때마다(tool.call) 가볍게 판정해 10분이 지났으면 gw-heartbeat 를 띄운다.
// 도구 하나가 10분 넘게 도는 동안(WP-2369)에는 tool.call 이 오지 않으므로, session.start 가 만든 공용 타이머(tick)가 10분마다 대신 판정한다.
// 도는 도구가 있는지는 tool.run 훅이 센다 — 도구가 끝났는지 알려 주는 건 그 훅의 next(e) 뿐이다.
// 호출하는 쪽(tool.call·타이머)은 이 함수를 기다리지 않는다 — 하트비트가 도구 호출을 막거나 늦추지 않는다. 모든 오류는 삼킨다. 신원(AI 키) 확인은 gw-heartbeat 가 한다(아니면 조용히 끝남).
// 판정 사이의 상태는 모듈 메모리에 둔다: 마지막으로 판정한 시각(checkedSec)과 판정 중 표시(beating)는 첫 await 전에 동기로 잡아
// 병렬로 온 도구 호출이 같은 하트비트를 여러 번 보내지 않게 하고, 판정 결과(보냄·파일 없음·세션 키 없음)와 상관없이 10분 안에는 파일·프로세스를 건드리지 않는다.
// 그래서 상태 파일이 없는 세션(사람 세션·쉬는 AI)도 10분에 한 번만 읽고, 세션 키를 못 찾은 세션(SDK·IDE 등 실행기 조상 없음)도 10분에 한 번만 ps 를 훑는다.
// 일을 막 잡은 AI 의 첫 하트비트는 최대 10분 늦을 수 있다 — 하트비트 주기와 같고, 무응답 판정 기준보다 훨씬 짧아 문제가 없다.
// 상태는 register() 가 만든 hb 객체에 둔다(세션 하나당 하나 — 모듈 전역이 아니라 테스트마다 새로 시작한다).
// tools: 지금 도는 도구(tool_use_id → 그 도구를 부른 에이전트 id, 메인이면 undefined), runSeq: 도구가 시작된 횟수(둘 다 tool.run 훅이 동기로만 만진다 — 시각을 읽느라 도구 실행을 늦추지 않는다),
// seenSeq·seenSec: 타이머(tick)가 마지막으로 「새 도구 시작」을 본 때의 runSeq 와 그 tick 의 시각(3시간 상한의 기준), timer: 공용 타이머(session.start 가 만든다).
// 시계는 하나다 — 모든 시각 판정(checkedSec·keyMissSec 포함)은 $.clock.now() 로 읽는다(WP-2369 리뷰 후속). keyMissSec: 세션 키를 못 찾은 마지막 시각.
function newHeartbeatState() {
  return { checkedSec: -Infinity, keyMissSec: -Infinity, beating: false, sessionKey: '', tools: new Map(), runSeq: 0, seenSeq: 0, seenSec: 0, timer: null }
}
// 지금 시각(에포크 초) — $.clock.now() 로 읽는다(실제로는 벽시계와 같다). 타이머와 같은 시계를 보게 해 타이머 경로·도구 시작 시각 판정이 서로 어긋나지 않게 하고, 시계를 읽지 못하면 Date.now 로 대신한다.
async function nowSecOf($) {
  try {
    return Math.floor((await $.clock.now()) / 1000)
  } catch {
    return Math.floor(Date.now() / 1000)
  }
}
// 판정 중 표시를 동기로 잡는다(tool.call 마다 불리므로 이 함수는 I/O 없이 끝난다) — 이미 판정 중이면 false. 병렬로 온 호출이 같은 하트비트를 여러 번 판정하지 않게 한다.
// 10분이 지났는지는 maybeHeartbeat 가 $.clock.now() 로 읽어 가른다(시계를 하나로) — 도구 호출은 기다리지 않는 비동기 시계 읽기 한 번을 더 치르고, 지나지 않았으면 파일·프로세스는 건드리지 않고 끝난다.
function claimHeartbeatCheck(hb) {
  if (hb.beating) return false
  hb.beating = true
  return true
}
// 공용 타이머를 거두고 도는 도구 기록·판정 기억을 비운다(WP-2369 리뷰 후속) — session.end 와 session.start 가 부른다.
// /clear·resume 처럼 한 세션 안에서 시작이 다시 와도 옛 $ 를 잡은 타이머·옛 도구 기록·옛 세션 키·판정 창이 남지 않게 한다.
function resetHeartbeatTimer(hb) {
  try {
    hb.timer?.cancel()
  } catch {}
  hb.timer = null
  hb.tools.clear()
  // runSeq 는 되돌리지 않는다 — tool_use_id 가 없는 도구의 대체 id(`seq-<runSeq>`)가 리셋 뒤 새 도구와 겹쳐, 비우기 전에 시작한 옛 도구의 finally 가 새 도구의 기록을 지우지 않게 한다. seenSeq 만 맞춰 둔다.
  hb.seenSeq = hb.runSeq
  hb.seenSec = 0
  hb.sessionKey = ''
  hb.checkedSec = -Infinity
  hb.keyMissSec = -Infinity
}
// slackSec: 타이머 경로가 넘기는 여유(HEARTBEAT_TICK_SLACK_SEC) — 타이머가 조금 일찍 울려도 한 주기를 건너뛰지 않게 판정 간격을 그만큼 줄인다.
// gateWindow: tool.call 경로만 true(기본) — 타이머 경로는 false 로 부른다(위 설명).
async function maybeHeartbeat($, hb, slackSec = 0, gateWindow = true) {
  try {
    const nowSec = await nowSecOf($)
    // tool.call 경로(gateWindow)는 한 주기 안에는 다시 판정하지 않는다 — 판정 결과(보냄·파일 없음·세션 키 없음)와 상관없이 창을 먼저 잡아 상태 파일을 10분에 한 번만 읽는다.
    // 타이머 경로는 이 창을 쓰지 않는다 — tool.call 이 도구를 건 직후(상태 파일이 아직 신선할 때) 잡은 창이 한 주기 뒤의 타이머를 막으면 하트비트가 두 주기 건너뛴다. 보낼 때인지는 상태 파일의 시각이 가른다.
    if (gateWindow) {
      if (nowSec - hb.checkedSec < HEARTBEAT_INTERVAL_SEC) return
      hb.checkedSec = nowSec
    }
    if (!hb.sessionKey) {
      // 세션 키를 못 찾은 세션(SDK·IDE)은 실패한 조회를 시각과 함께 기억해, 두 경로가 10분에 두 번 ps 를 훑지 않게 한 주기(타이머 여유 포함) 안에는 다시 찾지 않는다.
      if (nowSec - hb.keyMissSec < HEARTBEAT_INTERVAL_SEC - slackSec) return
      hb.sessionKey = (await script($, 'gw-session-key', [])).stdout.trim()
      if (!hb.sessionKey) hb.keyMissSec = nowSec
    }
    const home = await $.env.get('HOME')
    if (!hb.sessionKey || !home) return
    const stateFileContent = await $.fs.read(home + '/.genia-works/heartbeat/' + hb.sessionKey).catch(() => undefined)
    const { send, key } = shouldHeartbeat({ stateFileContent, nowSec, intervalSec: HEARTBEAT_INTERVAL_SEC - slackSec })
    // 파일이 없으면(IDLE 뒤) 보내지 않는다 — 판정 시각은 이미 잡았으므로 다음 판정은 10분 뒤다.
    if (!send) return
    // 파일의 시각 줄도 갱신해 다른 판정(재시작 뒤 등)이 같은 시각을 보게 한다.
    await script($, 'gw-heartbeat-stamp', [key, String(nowSec)])
    script($, 'gw-heartbeat', [key]).catch(() => {})
  } catch {
  } finally {
    hb.beating = false
  }
}

// 공용 타이머가 울릴 때(10분마다) — 도는 도구가 있고 3시간 안이며 이미 판정 중이 아닐 때만 하트비트를 판정한다(기다리지 않음).
// 도는 도구가 없으면 파일·스크립트를 건드리지 않는다: 도구가 안 도는 동안은 tool.call 경로가 맡는다.
// 3시간 상한은 「마지막으로 새 도구가 시작된 것을 본 tick」 기준이다 — 지난 tick 뒤에 도구가 새로 시작됐으면(runSeq 가 달라짐) 기준을 지금으로 옮긴다.
// 그래서 겹쳐 도는 도구(A 시작 → B 시작 → A 끝 → B 계속)에서도 B 의 시작 기준으로 센다. 시작을 tick 에서야 보므로 10분 단위로 세어진다(최대 10분 늦게 시작한 것으로 본다).
// 이 tick 은 tool.call 경로의 10분 창(hb.checkedSec)을 쓰지 않는다 — 보낼 때인지는 상태 파일의 시각(shouldHeartbeat)이 가른다. 시계는 둘 다 $.clock.now 하나다.
async function tick($, hb) {
  if (hb.beating) return
  const nowSec = await nowSecOf($)
  if (hb.beating) return // 시계를 읽는 사이 다른 판정이 시작됐을 수 있다
  if (hb.tools.size === 0) return
  if (hb.runSeq !== hb.seenSeq) {
    hb.seenSeq = hb.runSeq
    hb.seenSec = nowSec
  }
  if (!toolBeatDue({ runningSinceSec: hb.seenSec, nowSec })) return
  hb.beating = true
  maybeHeartbeat($, hb, HEARTBEAT_TICK_SLACK_SEC, false).catch(() => {})
}

// 무거운 테스트 감싸기(WP-2415)의 세션 캐시 — Bash 호출마다 환경·파일·셸을 다시 보지 않게 한 번만 읽어 Promise 로 둔다(동시 호출도 같은 Promise 를 기다린다).
// 상태는 register() 가 만든 객체에 둔다(hb 와 같은 까닭 — 테스트마다 새로 시작). ai: AI 신원 세션인가, root: 세션 루트, patterns: 루트별 컴파일한 저장소 패턴, shell: 감쌀 셸.
function newTestLockState() {
  return { ai: undefined, root: undefined, patterns: new Map(), shell: undefined }
}
// AI 신원 세션인가(GENIA_WORKS_AS 가 AI 이름이거나 GENIA_WORKS_AGENT_DIR 가 있음) — 환경 변수는 세션 동안 안 바뀐다. 사람 세션의 Bash 호출 비용은 이 캐시 확인 하나뿐이다.
function isAiSession($, st) {
  st.ai ??= Promise.all([$.env.get('GENIA_WORKS_AS'), $.env.get('GENIA_WORKS_AGENT_DIR')])
    .then(([as, dir]) => isAiLaunch(as) || Boolean(dir)).catch(() => false)
  return st.ai
}
// 저장소 패턴(<세션 루트>/.genia/test-lock.json 의 heavyTestPatterns) — 루트는 세션에 한 번, 파일은 루트마다 한 번 읽고 파싱·컴파일까지 해 둔다.
// 루트를 못 얻거나 파일이 없거나 깨졌으면 [] — 기본 판정만 한다.
async function repoTestPatterns($, st) {
  st.root ??= $.session.root().catch(() => undefined)
  const root = await st.root
  if (!root) return []
  if (!st.patterns.has(root)) {
    st.patterns.set(root, $.fs.read(root + '/.genia/test-lock.json')
      .then((text) => compileTestPatterns(parseTestLockConfig(text))).catch(() => []))
  }
  return st.patterns.get(root)
}
// 감싼 Bash 명령의 시간 제한(ms) — Bash 도구가 받는 최댓값(10분). 잠금 대기까지 이 안에 든다.
const TEST_LOCK_TIMEOUT_MS = 600000
// 감싼 명령을 돌릴 셸 — bash 가 있으면 bash, 없거나 확인이 실패하면 sh. Pod 의 sh 는 dash 라 `&>`(백그라운드로 풀림)·`set -o pipefail` 이 깨진다.
function testShell($, st) {
  st.shell ??= $.process.run(['sh', '-c', 'command -v bash'])
    .then((r) => (r && r.exitCode === 0 && String(r.stdout ?? '').trim() ? 'bash' : 'sh')).catch(() => 'sh')
  return st.shell
}

export function register(on, options) {
  opts = options ?? {}
  const hb = newHeartbeatState()
  const testLock = newTestLockState()

  on('session.start', async ($, e, next) => {
    interactive = e.isInteractive
    // 하트비트 공용 타이머(WP-2369) — 훅 밖에서 돌려 훅 예산과 얽히지 않게 한다. session.start 가 다시 와도 하나만 둔다.
    // /clear·resume 로 시작이 다시 오면 옛 $ 를 잡은 타이머를 거두고 지금 $ 로 다시 만든다(WP-2369 리뷰 후속).
    resetHeartbeatTimer(hb)
    hb.timer = $.clock.every(HEARTBEAT_INTERVAL_SEC * 1000, () => tick($, hb).catch(() => {}))
    // 상태 줄은 시작을 막지 않게 타이머로 미룬다(신원을 못 읽으면 refreshStatus 가 줄을 지운다).
    $.clock.after(0, () => refreshStatus($))
    // 수동 등록 정리 — 시작을 막지 않게 타이머로 미루고, 실패는 삼킨다. 세션 시작마다 한 번 다시 허용한다.
    // 비대화형(-p·SDK)에서는 토스트가 버려지므로 지우고도 알릴 수 없다 — 아예 건드리지 않는다.
    if (interactive !== false) $.clock.after(1500, () => cleanupManual($).catch(() => {}))
    return next(e)
  })

  // 플러그인 명령 파일(commands/*.md)의 실행을 가로채 모델 턴 없이 처리한다(판정 8).
  // 가로채기가 실패하면 명령 파일 본문이 모델 프롬프트로 가므로 .catch 로 실패 안내를 돌려준다. 문구 앞의 플러그인 이름은 Claude Code 가 붙인다.
  // 세 명령 모두 인자에 키 모양이 있으면 먼저 고정 문구로 거절한다 — 명령 결과는 대화 기록에 남으므로 인자를 되울리지 않는다.
  // 한 경계에서 처리하려고 아래 명령 처리기보다 먼저 등록한다(거절하면 next 를 부르지 않아 명령이 돌지 않는다).
  on('command.run', { command: /^genia-works:/ }, async ($, e, next) => (containsSecretKey(e.args) ? { text: ARGS_KEY_REFUSE } : next(e)))

  on('command.run', { command: 'genia-works:as' }, async ($, e) => {
    const name = e.args.trim()
    if (name && isHeadless({ interactive, origin: e.origin })) return { text: HEADLESS_SWITCH }
    return { text: name ? await switchTo($, name) : await describe($) }
  }).catch(() => ({ text: '신원을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요' }))

  on('command.run', { command: 'genia-works:logout' }, async ($, e) => {
    if (isHeadless({ interactive, origin: e.origin })) return { text: HEADLESS_SWITCH }
    // clear 가 아니라 select me — clear 면 GENIA_WORKS_AS 로 되돌아가 「내 토큰으로 되돌렸다」는 안내와 어긋난다(as me 와 같은 동작).
    const r = await script($, 'gw-session', ['select', 'me'])
    if (r.exitCode !== 0) return { text: '이 세션을 찾지 못했습니다' }
    reconnectSoon($)
    return { text: '이 세션을 내 토큰으로 되돌렸습니다(등록한 키는 그대로)' }
  }).catch(() => ({ text: '로그아웃하지 못했습니다. 잠시 뒤 다시 시도하세요' }))

  // 로그인 패널 — 명령으로 열고, 그리기는 이 패널 id 만 맡는다(다른 패널은 그대로 넘긴다).
  on('command.run', { command: 'genia-works:login' }, async ($, e) => {
    if (isHeadless({ interactive, origin: e.origin })) return { text: HEADLESS_LOGIN }
    await openLogin($)
    return {}
  }).catch(() => ({ text: '로그인 패널을 열지 못했습니다. 잠시 뒤 다시 시도하세요' }))

  // AI 띄우기 패널 — start-agent 를 가로채 패널을 연다. 패널이 고른 뒤 다시 돌리는 한 번(relaunch)과 비대화형(-p·SDK)은 그대로 스킬로 보낸다.
  on('command.run', { command: START_AGENT }, async ($, e, next) => {
    // 패널이 다시 돌린 그 한 번 — 패널 없이 스킬로 보낸다.
    if (relaunch !== null && e.args.trim() === relaunch) {
      relaunch = null
      return next(e)
    }
    if (isHeadless({ interactive, origin: e.origin })) return next(e)
    const text = await openAgentPane($, e.args)
    return text ? { text } : {}
  }).catch(($, e, next) => (next.called ? next(e) : { text: 'AI 띄우기 패널을 열지 못했습니다. 잠시 뒤 다시 시도하세요' }))

  on('ui.render', { component: 'Pane' }, ($, e, next) => (e.requestId === PANE ? renderPane($, e) : e.requestId === AGENT_PANE ? renderAgentPane($, e) : next(e)))

  // 패널이 닫히면 입력해 둔 키를 즉시 비운다.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      dropSecret() // 진행 중인 서버 확인이 있어도 늦게 와서 저장하지 않게(closePane 과 같다)
    }
    if (e.id === AGENT_PANE) {
      agentPane.tokBuf = ''
      pickSeq++ // 읽는 중인 AI 고르기를 무효로 한다(Esc 로 닫음)
    }
    return next(e)
  })

  // 세션 끝 — 종료·로그아웃일 때만 선택을 지운다. 예산 1.5초라 파일 하나만 지운다.
  on('session.end', async ($, e, next) => {
    // 하트비트 공용 타이머를 거두고 도는 도구 기록을 비운다(WP-2369 리뷰 후속) — 끝난 세션의 타이머가 옛 $ 로 남지 않게. 동기라 종료를 늦추지 않는다.
    resetHeartbeatTimer(hb)
    // 정리 스크립트가 실패해도 종료 흐름(next)은 반드시 이어 간다 — 남은 파일은 헤더 스크립트의 정리가 치운다.
    try {
      if (END_CLEARS.has(e.reason)) await script($, 'gw-session', ['clear'])
    } catch {}
    return next(e)
  })

  // 메인 턴이 끝났다 — 끝났거나 중단(Esc)된 턴에는 도는 도구가 없다(WP-2369 리뷰 후속). 중단으로 next(e) 가 끝나지 않고 버려진 tool.run 이 남긴 도구 수를 여기서 비워,
  // 쉬는 세션이 3시간 상한까지 하트비트를 보내지 않게 한다. 하위 에이전트의 턴 끝(agentId 있음)은 건드리지 않고, 메인 턴 끝에도 하위 에이전트가 부른 도구(agentId 있음 —
  // 백그라운드 하위 에이전트의 긴 도구)는 남긴다. 도구는 id 로 기록해 사라진 도구의 finally 가 뒤늦게 와도 그 id 만 지운다(그새 시작한 새 도구의 기록을 깎지 않는다).
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      for (const [id, agent] of hb.tools) if (agent === undefined) hb.tools.delete(id)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // 도는 도구를 기록한다(WP-2369) — 도구가 끝났는지 알려 주는 건 next(e) 가 끝나는 때뿐이라 여기서 기록하고 지우기만 하고, 하트비트 판정은 타이머(tick)가 한다.
  // 시각을 읽지 않고 await 도 없이 동기로만 만진다(도구 실행을 조금도 늦추지 않는다). 시작 횟수(runSeq)만 올려 두면 tick 이 새 도구가 시작됐는지 안다.
  // 도구는 tool_use_id(없으면 시작 순번)로 기록한다 — 턴 끝·세션 끝이 기록을 비운 뒤 늦게 끝난 도구의 finally 는 자기 id 만 지워 새 도구의 기록을 깎지 않는다. 오류로 끝나도 finally 가 지운다.
  on('tool.run', async ($, e, next) => {
    hb.runSeq++
    const id = e.tool_use_id || 'seq-' + hb.runSeq
    hb.tools.set(id, e.agentId)
    try {
      return await next(e)
    } finally {
      hb.tools.delete(id)
    }
  })

  // 키 저장소 읽기 차단 — 키가 대화(기록·모델 입력)로 들어가지 않게 한다. 핸들러가 실패해도 막는 쪽으로 닫는다(판정 4).
  on('tool.call', async ($, e, next) => {
    if (toolTargets(e).some(isKeyPath)) {
      return { deny: KEY_PATH_DENY }
    }
    // 헤더 스크립트는 활성 키를 출력하므로 모델이 직접 돌리지 못하게 한다(gw-set-key 는 키를 출력하지 않아 허용).
    if (isHeaderScriptCall(e)) return { deny: HEADER_SCRIPT_DENY }
    // 기다리지 않는다 — 도구 호출을 늦추지 않으려고 띄워만 두고 바로 next 한다(prompt.submit 의 gw-clear-mark 와 같은 방식). 판정 중 표시는 동기로 잡는다.
    if (claimHeartbeatCheck(hb)) maybeHeartbeat($, hb).catch(() => {})
    // Bash 로 친 무거운 테스트(WP-2415)는 scripts/gw-test-lock 으로 감싸 넘긴다 — 병렬 AI 세션의 테스트가 겹쳐 메모리가 바닥나지 않게 한다.
    // AI 신원 세션(GENIA_WORKS_AS·GENIA_WORKS_AGENT_DIR)에서만 한다 — 권한 규칙(tool.check)이 감싼 명령을 보게 되어 사람 세션의 허용 규칙(Bash(pnpm test:*) 등)이 안 맞게 되므로 사람 세션은 건드리지 않는다.
    // 테스트 아닌 조각이 섞인 명령(`pnpm test && git push`)은 감싸지 않는다 — 감싸면 git push 가 따옴표 안에 숨어 deny 규칙에 안 걸린다(shouldWrapTestCommand).
    // 거절 검사는 위에서 원래 명령으로 끝났다. 판정·읽기가 실패하면 감싸지 않고 원래 명령을 넘긴다(테스트가 막히는 것보다 겹쳐 도는 편이 낫다).
    // 새 명령은 try 안에서 셈만 하고 next 는 밖에서 한 번만 부른다 — next 뒤에 난 오류로 next 를 두 번 부르지 않게.
    let wrapped
    if (e.tool === 'Bash' && typeof e.command === 'string' && await isAiSession($, testLock)) {
      try {
        // 저장소 패턴과 셸 고르기는 서로 무관하니 함께 기다린다.
        const [patterns, shell] = await Promise.all([repoTestPatterns($, testLock), testShell($, testLock)])
        if (shouldWrapTestCommand(e.command, patterns)) wrapped = wrapWithTestLock(e.command, $.plugin.root, shell, patterns)
      } catch {
        // 위 설명대로 원래 명령으로 넘어간다.
      }
    }
    if (wrapped === undefined) return next(e)
    // 감싼 명령은 잠금을 기다리는 시간도 Bash 도구 시간 제한(기본 120초)에 들어가 테스트가 시작도 못 하고 끊길 수 있다 —
    // 제한을 최대(600000ms)로 올린다. 이미 더 크면 그대로 두고, 백그라운드 실행(run_in_background)은 제한이 없으니 건드리지 않는다.
    const timeout = e.run_in_background === true ? e.timeout : Math.max(TEST_LOCK_TIMEOUT_MS, typeof e.timeout === 'number' ? e.timeout : 0)
    return next(timeout === undefined ? { ...e, command: wrapped } : { ...e, command: wrapped, timeout })
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'genia-works 키 저장소 검사에 실패해 이 도구 호출을 막았습니다' }))

  // 무인 AI 세션의 확인 창(ask)을 창 대신 거절로 바꾼다 — 배경·조건·사유는 lib.js 「무인 AI 세션의 확인 창(WP-1398)」.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (!isRealAsk({ toolUseId: e.tool_use_id, verdict })) return verdict
    const [as, unattended] = await Promise.all([$.env.get('GENIA_WORKS_AS'), $.env.get('GENIA_WORKS_UNATTENDED')])
    return isUnattendedLaunch({ as, unattended }) ? unattendedAskDeny({ tool: e.tool, verdict }) : verdict
  }).catch(($, e, next) => next(e)) // 실패하면 판정 그대로 연다(창이 뜬다 — 전과 같다)

  // 마지막 안전망 — 키·토큰 모양이 든 프롬프트는 모델·기록에 닿기 전에 막는다(drop 사유는 사람에게 보인다).
  // 슬래시 명령(e.command)도 같은 검사를 한다(e.text 가 명령 줄 전체): drop 은 스킬·프롬프트 명령과 모델을 부르는 내장 명령을 막는다.
  // 모델에 가지 않는 로컬 내장 명령과 command.run 에서 끝나는 명령(이 플러그인의 세 명령은 위에서 따로 거절)은
  // prompt.submit 이 오지 않아 이 검사가 닿지 않는다.
  // 키 값은 사유·로그 어디에도 싣지 않는다. 핸들러가 실패하면: 이미 next 를 불렀으면 그 결과를 그대로 잇고(다시 돌리지 않음),
  // 부르기 전이면 키 모양일 때만 막고 아니면 통과시킨다.
  let agentEnv // [AI 폴더, tmux 칸 id] — 첫 프롬프트에서 읽어 캐시
  on('prompt.submit', async ($, e, next) => {
    if (containsSecretKey(e.text)) return { drop: PROMPT_KEY_DROP }
    // 대화 비우기 표시 지우기(WP-1714): AI 칸(폴더·칸 id 둘 다 있을 때)에서 프롬프트가 들어올 때마다 종류와 함께 gw-clear-mark 에 알린다.
    // 실측: 일하는 중 사람이 친 글도 친 순간 이 이벤트로 오고, /clear 는 오지 않는다. 화면으로는 사람 글을 알 수 없어 여기서 잡는다.
    // 모델 입력은 바꾸지 않고 기다리지도 않는다 — 스크립트 실패는 삼킨다. 키·토큰은 인자에 싣지 않는다.
    // 환경 변수는 세션 동안 안 바뀌므로 첫 프롬프트에서 한 번만 읽어 둔다(매 프롬프트마다 두 번 기다리지 않게).
    agentEnv ??= Promise.all([$.env.get('GENIA_WORKS_AGENT_DIR'), $.env.get('TMUX_PANE')]).catch(() => [])
    const [dir, pane] = await agentEnv
    if (dir && pane) script($, 'gw-clear-mark', ['seen', dir, pane, promptKind(e.text)]).catch(() => {})
    return next(e)
  }).catch(($, e, next) => (next.called ? next(e) : containsSecretKey(e.text) ? { drop: PROMPT_KEY_DROP } : next(e)))
}
