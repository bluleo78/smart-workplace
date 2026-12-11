#!/usr/bin/env sh
# 지난 테스트 찌꺼기 정리 (WP-2702) — full-regression.sh 가 source 해서 쓴다.
# 왜: api 의 build/test-storage·build/test-transfer-tmp 와 Playwright 결과(test-results — 끊긴 실행이 남긴 .playwright-artifacts-*/traces 포함)가
#   실행마다 쌓여 풀테스트 워크트리가 수 GB 로 커지고 AI 노드 디스크가 찼다(Pod Evicted).
# 무엇을: 저장소 루트(cwd) 기준 test-results/e2e·e2e-admin·e2e-report.json 과 api 의 test-storage·test-transfer-tmp 만 지운다.
#   test-results 통째로는 지우지 않는다 — CLAUDE.md 가 탐색·TC 스크린샷 증거를 test-results/exploratory/·tc/ 에 두고,
#   full-regression.sh 는 개발자 워크트리에서도 돌기 때문이다. 옆 산출물(build/classes, playwright-report 등)도 건드리지 않는다.
# 언제: 풀테스트가 게이트 락을 잡은 뒤 단계를 돌기 전에 부른다 — 락 밖에서 지우면 같은 워크트리의 다른 게이트 실행과 겹칠 수 있다.
#   지난 실행 결과는 다음 풀테스트 시작 전까지 남아 분석할 수 있다.
# 지운 경로가 있으면 한 줄 안내를 내고, 늘 0 을 돌려준다(정리 실패가 게이트를 막지 않게 한다).
clear_test_residue() {
  _ctr_done=
  for _ctr_p in test-results/e2e test-results/e2e-admin test-results/e2e-report.json apps/workplace-api/build/test-storage apps/workplace-api/build/test-transfer-tmp; do
    if [ -e "$_ctr_p" ]; then
      rm -rf "$_ctr_p" || true
      _ctr_done="$_ctr_done $_ctr_p"
    fi
  done
  if [ -n "$_ctr_done" ]; then
    echo "[full-regression] 지난 테스트 찌꺼기 정리:$_ctr_done"
  fi
  return 0
}
