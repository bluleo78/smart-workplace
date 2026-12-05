#!/usr/bin/env node
// gw-claude-loop 의 본체(WP-2416) — Claude 로 work-loop 를 반복한다. 칸(agent-project start, 실행기 claude)이 이 구동기를 띄운다.
// 상주하는 /loop 대신 바깥 구동기가 회차마다 `claude -p` 를 새로 띄워, 대화가 쌓여 느려지는 일을 피한다.
//   node driver.mjs <work-loop 인자…>   예: node driver.mjs WP --queue "AI 개발팀"
// 하는 일(반복 상태 기계는 genia/loop.js 의 LoopDriver, 바깥 구동기 공용 뼈대는 genia/external-driver.mjs 다.
// 여기에는 한 회차를 부르는 법만 둔다):
//   - 부르기: 쉬고 있을 때만 `claude -p` 로 work-loop 스킬을 매번 새 대화로 한 번 부른다(stdin 은 닫는다).
//     stream-json 출력의 진행 요약을 로그하고, 마지막 답(result)의 GW-NEXT-CHECK 로 다음 확인을 잡는다.
//   - 깨우기: 알림 감시(agent-events tail·gw-events)를 자식으로 띄워 wake 줄마다 부른다 — 부르는 중이면 끝난 뒤 한 번.
//     타이머가 깨울 때는 gw-wake-check 로 일이 있는지 먼저 판정한다.
//   - MCP 주소는 플러그인 설정(server_url)이, 워크스페이스는 gw-headers 가 붙인다 — 이 구동기는 따로 넘기지 않는다.
//   - 신원·키: claude 에는 AI 키를 넘기지 않는다 — 플러그인 headersHelper 가 GENIA_WORKS_AS 로 AI 키 헤더를 붙인다.
//     그래서 run 의 key 인자는 쓰지 않으며, 내 토큰(GENIA_WORKS_TOKEN)도 환경에서 빠진다(external-driver 의 env).
// 환경: GENIA_WORKS_AGENT_DIR(start-agent 칸), GW_CLAUDE(테스트용 claude 경로).
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { runExternalDriver } from '../genia/external-driver.mjs'
import { ClaudeStreamReader, claudeArgs, claudePrompt } from './lib.mjs'

runExternalDriver({
  name: 'claude',
  command: 'gw-claude-loop',
  setup: ({ log, env }) => ({
    // key 는 쓰지 않는다 — AI 키는 headersHelper 가 붙이므로 claude 프로세스에 넘길 까닭이 없다.
    run(loopArgs) {
      log('work-loop 부름(새 대화)')
      log('Claude 회차 시작 — 진행 상황을 기다립니다')
      const reader = new ClaudeStreamReader()
      // stdin 은 닫고 stdout 은 줄 단위로 읽어 허용된 진행 요약만 로그한다. 끝까지 읽어야 파이프가 차서 멈추지 않는다.
      const child = spawn(process.env.GW_CLAUDE || 'claude', claudeArgs({ prompt: claudePrompt(loopArgs) }), {
        env: env({ GENIA_WORKS_UNATTENDED: '1' }),
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      createInterface({ input: child.stdout }).on('line', (line) => {
        const summary = reader.add(line)
        if (summary) log(summary)
      })
      return {
        child,
        // 마지막 답이 없으면(실패) 빈 문자열 — 기본 간격으로 다시 본다.
        finish: () => reader.answer,
      }
    },
  }),
})
