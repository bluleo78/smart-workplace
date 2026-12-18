#!/usr/bin/env node
// gw-antigravity-loop 의 본체(WP-2913) — Antigravity CLI(agy)로 work-loop 를 반복한다. 칸(agent-project start, 실행기 antigravity)이 이 구동기를 띄운다.
//   node driver.mjs <work-loop 인자…>   예: node driver.mjs WP
// 하는 일(반복 상태 기계는 genia/loop.js 의 LoopDriver, 바깥 구동기 공용 뼈대는 genia/external-driver.mjs 다. 여기에는 한 회차를 부르는 법만 둔다):
//   - 부르기: 쉬고 있을 때만 `agy --output-format stream-json --dangerously-skip-permissions [--conversation <id>] -p <프롬프트>` 로
//     work-loop 스킬을 한 번 부른다(stdin 은 닫는다). 마지막 답의 GW-NEXT-CHECK 로 다음 확인을 잡는다.
//   - 설정 파일: agy 는 MCP 서버·hook 을 파일로만 받는다 — 회차마다 ~/.gemini/config/mcp_config.json(MCP 서버 + 이 칸 AI 키)과
//     hooks.json(키 보호 guard)을 0600 으로 쓴다(키가 바뀌어도 다음 회차에 반영). 있는 파일은 우리 항목(genia-works 서버·gw-guard 묶음)만
//     바꾸고 나머지(사람이 둔 다른 MCP 서버·hook)는 둔다. hooks.json 을 먼저 쓰고, 그게 실패하면 키를 쓰지 않는다 — guard 없이 키 파일만
//     놓이지 않게. 있는 파일이 JSON 으로 읽히지 않으면 덮어쓰지 않는다. 구동기가 끝나면 mcp_config.json 에서 genia-works 항목(키)을 빼되,
//     같은 HOME 에 다른 칸(gw-drivers 의 살아 있는 pid)이 돌면 둔다(WP-2913 리뷰).
//   - 신원·키: AI 키는 mcp_config.json 파일에만 둔다 — agy 프로세스의 환경 변수·명령줄·이 구동기의 로그에는 없다.
//     키 설정 파일·키 저장소에 닿는 도구 호출은 PreToolUse hook(guard.mjs)이 막는다.
//   - 회차 감독(WP-3005): 도구 호출 단계(step_update 의 tool)를 turn.observe 에 알린다 — 명령 인자를 믿고 읽을 수 없어 같은 명령 반복은 세지 않고,
//     시간 상한이면 뼈대가 회차를 끊는다. 다음 회차는 turn.fresh 로 저장한 대화를 버리고 새 대화(--conversation 없음)로 시작한다.
//   - 깨우기·none 확인은 공용 뼈대가 한다(알림 감시, gw-wake-check, checkStop).
// 환경: GENIA_WORKS_MCP_URL(없으면 운영), GENIA_WORKS_TENANT, GENIA_WORKS_AGENT_DIR(start-agent 칸), GENIA_WORKS_MODEL(agy --model),
//       GW_AGY(테스트용 agy 경로).
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { runExternalDriver } from '../genia/external-driver.mjs'
import { shellQuote } from '../genia/loop.js'
import { agyArgs, conversationIdFrom, hooksJson, mcpConfigJson, mcpConfigWithoutServer, nextConversation, parseEvent, progressSummaryFrom, registerDriver, responseFrom, turnEventOf, unregisterDriver, writePrivateFile } from './lib.mjs'

runExternalDriver({
  name: 'agy',
  command: 'gw-antigravity-loop',
  setup: ({ root, log, version, mcpUrl, tenant, prompt, env }) => {
    let conversation
    const config = join(homedir(), '.gemini', 'config')
    const mcpFile = join(config, 'mcp_config.json')
    const hooksFile = join(config, 'hooks.json')
    // 같은 HOME 의 다른 칸이 도는지 알기 위한 표시 — 끝날 때 다른 칸이 살아 있으면 키 항목을 빼지 않는다.
    const drivers = join(config, 'gw-drivers')
    let others = true
    try {
      others = registerDriver(drivers)
    } catch (e) {
      log('구동기 표시를 남기지 못했습니다: ' + e.message)
    }
    // 지금 파일 내용 — 없으면(ENOENT) undefined(새 파일처럼 쓴다). 그 밖의 읽기 오류(권한·폴더 등)는 던진다 —
    // 읽지 못한 파일을 새 내용으로 덮어써 사람의 항목을 지우지 않게(WP-2913 리뷰).
    const read = (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch (e) {
        if (e?.code === 'ENOENT') return undefined
        throw e
      }
    }
    // mcp_config.json 에서 genia-works 항목(키)만 뺀다 — 뺄 것이 없거나 읽지 못하면 그대로 둔다.
    const dropKey = () => {
      try {
        const rest = mcpConfigWithoutServer(read(mcpFile))
        if (rest !== undefined) writePrivateFile(mcpFile, rest)
      } catch (e) {
        log('agy 설정 파일에서 키 항목을 빼지 못했습니다: ' + e.message)
      }
    }
    // 시작할 때 살아 있는 다른 구동기가 없으면 앞 구동기가 강제 종료로 남긴 키 항목을 지운다(WP-2913 리뷰 2차) — 다음 회차가 새로 쓰기 전까지
    // 키가 놓여 있지 않게. 표시를 남기지 못했으면(others=true) 다른 칸을 몰라 건드리지 않는다.
    if (!others) dropKey()
    // 설정 파일은 매 회차 쓴다 — 키 교체·플러그인 경로 변화가 바로 반영되게. guard(hooks.json)를 먼저 걸고, 그게 실패하면 키 파일은 쓰지 않고
    // 앞 회차가 남긴 키 항목도 뺀다(guard 없이 키만 놓이면 셸 도구로 읽힌다 — WP-2913 리뷰). 지금 파일이 JSON 으로 읽히지 않거나(사람이 고치다 깨짐)
    // 읽지 못하면 덮어쓰지 않고 로그만 남긴다. 실패해도 회차는 부른다 — MCP 없이 일하다 신원 확인에서 멈추는 쪽이 낫다.
    const writeConfig = (key) => {
      try {
        writePrivateFile(hooksFile, hooksJson('node ' + shellQuote(join(root, 'antigravity', 'guard.mjs')), read(hooksFile)))
      } catch (e) {
        log('agy 설정 파일(hooks.json)을 쓰지 못했습니다(키를 쓰지 않고 빼 둡니다): ' + e.message)
        dropKey()
        return
      }
      try {
        writePrivateFile(mcpFile, mcpConfigJson({ mcpUrl, key, version, tenant, existing: read(mcpFile) }))
      } catch (e) {
        log('agy 설정 파일(mcp_config.json)을 쓰지 못했습니다: ' + e.message)
      }
    }
    return {
      run(loopArgs, key, turn) {
        writeConfig(key)
        // 직전 회차를 구동기가 끊었으면(헛돌던 대화) 그 대화를 이어 받지 않는다 — argv 를 만들기 전에 버려야 --conversation 이 안 붙는다.
        if (turn?.fresh) conversation = undefined
        const argv = agyArgs({ conversation, model: process.env.GENIA_WORKS_MODEL, prompt: prompt(loopArgs) })
        log(conversation ? `work-loop 부름(대화 ${conversation} 이어서)` : 'work-loop 부름(새 대화)')
        log('Antigravity 회차 시작 — 진행 상황을 기다립니다')
        // stream-json 은 줄 단위로 읽어 대화 id·마지막 답·허용된 진행 요약만 모은다 — 원시 출력은 쌓거나 로그하지 않는다.
        // 찾은 뒤에도 끝까지 읽어 버린다(읽기를 멈추면 파이프가 차서 agy 가 멈춘다).
        let id
        let response = ''
        const child = spawn(process.env.GW_AGY || 'agy', argv, { env: env({}), stdio: ['ignore', 'pipe', 'inherit'], detached: true })
        createInterface({ input: child.stdout }).on('line', (line) => {
          const event = parseEvent(line)
          if (!event) return // JSON 이 아닌 줄(경고 등)은 건너뛴다.
          id = conversationIdFrom(event) ?? id
          response = responseFrom(event) ?? response
          const summary = progressSummaryFrom(event)
          if (summary) log(summary)
          // 도구 호출은 종류만 회차 감독에 알린다(인자는 읽지 않는다) — 시간 상한을 넘기면 뼈대가 회차를 끊는다.
          const ev = turnEventOf(event)
          if (ev) turn?.observe(ev)
        })
        return {
          child,
          finish(code) {
            conversation = nextConversation({ id, code, current: conversation })
            return response // 마지막 답이 없으면(실패) '' — 기본 간격으로 다시 본다.
          },
        }
      },
      // 구동기가 끝날 때 키를 디스크에 남기지 않는다 — mcp_config.json 에서 genia-works 항목만 뺀다(다른 서버는 둔다). 실패해도 종료는 막지 않는다.
      // 같은 HOME 에 살아 있는 다른 칸(같은 AI 의 다른 프로젝트)이 있으면 빼지 않는다 — 그 칸이 MCP 없이 돌게 되므로(WP-2913 리뷰).
      // 신호뿐 아니라 정상 종료·잡지 못한 예외로 끝날 때도 runExternalDriver 가 한 번 부른다(WP-2913 리뷰 2차).
      shutdown() {
        if (!unregisterDriver(drivers)) dropKey()
      },
    }
  },
})
