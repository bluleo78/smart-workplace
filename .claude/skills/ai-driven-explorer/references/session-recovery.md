# 컨텍스트 컴팩션 후 세션 재개

이전 대화가 압축되어 재시작된 경우 다음 순서로 상태를 복구한다.

## 1) playwright-cli 세션 생존 확인

```bash
playwright-cli -s=<SESSION명> snapshot --depth=2 2>&1 | head -5
# → TimeoutError 또는 오류 시 세션 닫고 재시작:
# timeout 15 playwright-cli -s=<SESSION명> close 2>/dev/null
# Bash 호출마다 새 셸이라 $SESSION 이 비어 있다 — 복구 때는 시작할 때 정한 이름을 그대로 다시 적는다(예: explorer-WP-2647·crosscheck-WP-2647·solver-WP-2647,
# 루트에서 무작위 꼬리를 붙인 이름이면 그 이름 그대로). 접두를 explorer 로 고정하거나 새로 만들지 않는다 — 같은 워크트리의 다른 스킬·병렬 회차 세션과 겹친다.
# SESSION="<시작 때 정한 이름 그대로>"   # 자리 표시 글자를 그대로 붙여 넣지 말고 실제 이름으로 바꿔 쓴다
# timeout 15 playwright-cli -s=$SESSION close 2>/dev/null
# (AI Pod 에서는 한 회차가 2시간을 넘기면 감독 루프가 데몬을 정리한다 — 세션이 죽었으면 위처럼 내 이름만 close 하고 같은 이름으로 다시 연다)
```

## 2) 커버리지 매트릭스에서 마지막 상태 파악

진행 중이던 perspective의 매트릭스 파일을 본다 (`bug`/`design`/`a11y`/`perf`). 알 수 없으면 모든 매트릭스를 짧게 훑는다.

```bash
# perspective가 명확할 때 (예: bug)
PERSP=bug
grep "🔴\|✅\|⬜" test-results/exploratory/.coverage-matrix-${PERSP}.md | wc -l
grep "⬜" test-results/exploratory/.coverage-matrix-${PERSP}.md | head -10

# perspective 불명일 때 — 어느 매트릭스가 진행 중인지 보기
ls -la test-results/exploratory/.coverage-matrix-*.md
grep -l "🔄" test-results/exploratory/.coverage-matrix-*.md  # 진행 중 표식 있는 파일
```

## 3) 마지막 버그 번호 확인

```bash
gh issue list --state all --limit 5 --json number,title
```

재개 후에는 ⬜(미시작) 항목부터 이어서 진행한다.
