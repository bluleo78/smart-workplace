// 나눈 vitest 스크립트 테스트(scripts/ci-vitest-*.test.mjs·web-vitest-shards.test.mjs)의 공용 도구(WP-3268) — 임시 폴더·가짜 명령·응답 없는 gh 를 한곳에 둔다.
// 이름이 *.test.mjs 가 아니라 test:scripts 가 테스트로 돌리지 않는다.
import { after } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/** 임시 폴더를 만든다 — 이 모듈을 부른 테스트 파일이 끝나면 지운다. */
export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-vitest-'))
  dirs.push(dir)
  return dir
}

/** dir 에 실행할 수 있는 가짜 명령을 둔다. */
export function writeExe(dir, name, body) {
  writeFileSync(join(dir, name), body, { mode: 0o755 })
}

/** timeout 이 없는 곳(macOS 기본)에서는 gh 에 시간 제한이 걸리지 않아 응답 없는 gh 테스트를 건너뛴다. */
export const hasTimeout = spawnSync('timeout', ['--version']).error === undefined

/** 응답 없는 gh — FAKE_PIDS 에 자기 PID 를 남기고 sleep 으로 바뀐다(exec 라 PID 가 같아, timeout 이 끝내면 남는 프로세스가 없다). */
export const HANGING_GH = `#!/bin/sh
echo $$ >> "$FAKE_PIDS"
exec sleep 20
`

/** 그 PID 의 프로세스가 아직 살아 있는가. */
export function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
