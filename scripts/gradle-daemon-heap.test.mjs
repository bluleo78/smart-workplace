// api Gradle 데몬 힙 설정 검사 (WP-3269) — `node --test scripts/gradle-daemon-heap.test.mjs`
// 저장소의 gradle.properties 가 빠지거나 힙이 낮아지면 compileTestJava 가 GC thrashing 으로 다시 멈추므로 여기서 막는다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'workplace-api')

test('api Gradle 데몬 힙이 저장소에 고정돼 있다', () => {
  // 키 구분자는 = · : · 공백이 모두 유효하므로 함께 세어, 뒤에 덧붙은 두 번째 줄이 값을 덮는 일을 잡는다.
  const jvmArgs = fs
    .readFileSync(path.join(API, 'gradle.properties'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^org\.gradle\.jvmargs[\s=:]/.test(line))
  assert.equal(jvmArgs.length, 1, 'org.gradle.jvmargs 줄은 정확히 하나여야 한다')
  // 줄 전체를 맞춰 본다 — 뒤에 덧붙은 -Xmx·-XX:MaxHeapSize 나 다음 줄로 이은 인자는 뒤의 값이 이겨 힙을 조용히 낮춘다.
  const args = /^org\.gradle\.jvmargs=-Xmx(\d+)m -XX:MaxMetaspaceSize=(\d+)m$/.exec(jvmArgs[0])
  assert.ok(args, 'org.gradle.jvmargs=-Xmx<n>m -XX:MaxMetaspaceSize=<n>m 형식이어야 한다')
  assert.ok(Number(args[1]) >= 2048, '힙은 2048m 이상이어야 한다')
  assert.ok(Number(args[2]) >= 512, '메타스페이스 상한은 512m 이상이어야 한다')
})

test('이미지 빌드가 첫 gradlew 실행 전에 gradle.properties 를 복사한다', () => {
  // RUN 은 \ 로 이어 써질 수 있으므로 이은 줄을 먼저 합친 뒤 순서를 본다.
  const lines = fs
    .readFileSync(path.join(API, 'Dockerfile'), 'utf8')
    .replace(/\\\r?\n/g, ' ')
    .split('\n')
    .map((line) => line.trim())
  const copy = lines.findIndex((l) => /^COPY\s(?:.*\s)?gradle\.properties\s(?:.*\s)?\.\/$/.test(l))
  const run = lines.findIndex((l) => /^RUN\s.*\.\/gradlew\b/.test(l))
  assert.ok(copy >= 0 && copy < run, 'gradle.properties COPY 가 첫 gradlew RUN 보다 앞에 있어야 한다')
})
