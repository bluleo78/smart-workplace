#!/usr/bin/env sh
# 기차(train.sh) 검증 (WP-1216) — 임시 git 저장소(+ bare 원격)에 실제 브랜치를 만들어
#   1) 쌓기: 이슈당 커밋 하나(메시지·작성자 유지), 같은 이슈 다시 쌓기·제목에 키 없음 거부, 실린 키 목록
#   2) 멈춤: 마이그레이션 번호 겹침·앞서 실린 이슈와 충돌·origin/main 과 충돌에서 쌓지 않음
#   3) 출발: push 한 기차에는 쌓지 않고 다음 번호 기차를 만든다
#   4) rebase: 출발 전에는 최신 origin/main 으로, 출발한 기차는 충돌할 때만
#   5) 리뷰 반영: 뒤처진 기차에 쌓기·번호 겹침·prune 뒤 출발 판정·충돌 아닌 rebase 실패·신원 없는 환경
#   6) 출발 표지(WP-1839): depart 한 기차에는 쌓지 않고, 표지 기차는 출발한 기차 rebase 규칙, 지운 번호를 다시 쓰면 표지 없음,
#      최신 main 이 아니거나 앞 기차가 main 에 없으면 depart 거절을 단언한다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/train.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

git init -q --bare "$TMP/remote.git"
git init -q -b main "$TMP/work"
cd "$TMP/work"
git remote add origin "$TMP/remote.git"
printf '.claude/worktrees/\n' > .git/info/exclude
mkdir -p apps/workplace-api/src/main/resources/db/migration
printf 'a\n' > apps/workplace-api/src/main/resources/db/migration/V1__init.sql
printf 'base\n' > shared.txt
git add -A && git commit -qm "init"
git push -q origin main
M=apps/workplace-api/src/main/resources/db/migration
TRAIN="sh $HOOKS/train.sh"

# feature <브랜치> <이슈 키> <경로> <내용> — origin/main 에서 브랜치를 만들어 커밋 하나(제목 끝에 키)를 둔다.
feature() {
  git checkout -q -b "$1" origin/main
  mkdir -p "$(dirname "$3")"
  printf '%s\n' "$4" > "$3"
  git add -A
  GIT_AUTHOR_NAME=dev GIT_AUTHOR_EMAIL=dev@x git commit -qm "fix(web): $1 고침 ($2)" -m "본문 $2"
  git checkout -q main
}
WT="$TMP/work/.claude/worktrees/integ-ai-1"
# 기존 사례는 쌓기 동작만 본다 — 절차 검사(WP-1836)는 끄고, 맨 끝 절에서 따로 검증한다.
export TRAIN_NO_PROCEDURE_CHECK=1

# ---- 1) 쌓기 ----
feature f-a WP-1 a.txt 'a'
git checkout -q f-a; printf 'a2\n' > a.txt; git commit -qam "wip"; git commit -q --amend -m "fix(web): f-a 고침 (WP-1)"; git checkout -q main
feature f-b WP-2 b.txt 'b'
out=$($TRAIN stack ai f-a WP-1 2>&1)
check "첫 쌓기 — 새 기차를 origin/main 에서 만든다" "$out" "새 기차 integ/ai-1"
check "우회 환경변수 — 절차 검사를 건너뛴다고 알림" "$out" "절차 검사를 건너뜁니다"
out=$($TRAIN stack ai f-b WP-2 2>&1)
check "둘째 쌓기 — 같은 기차" "$out" "WP-2 → integ/ai-1" "새 기차"
check "이슈당 커밋 하나" "$(git log --format=%s origin/main..integ/ai-1 | wc -l | tr -d ' ')" "2"
check "커밋 제목·작성자 유지" "$(git log -1 --format='%s|%an|%b' integ/ai-1)" "fix(web): f-b 고침 (WP-2)|dev|본문 WP-2"
check "쌓은 내용" "$(git show integ/ai-1:a.txt)" "a2"
# worktree-sweep 의 트레일러 판정이 feature 커밋이 들어갔는지 정확히 보도록 옮긴 커밋에 원래 커밋 SHA(40자) 트레일러를 단다(WP-1643).
check "쌓은 커밋에 Stacked-From 트레일러(feature SHA)" \
  "[$(git log -1 --format='%(trailers:key=Stacked-From,valueonly,separator=%x2C)' integ/ai-1)]" "[$(git rev-parse f-b)]"
check "트레일러는 쌓은 커밋마다 하나" \
  "[$(git log -1 --format='%(trailers:key=Stacked-From,valueonly,separator=%x2C)' integ/ai-1~1)]" "[$(git rev-parse f-a)]"
check "실린 키 — 쌓은 순서" "$($TRAIN keys integ/ai-1)" "WP-1·WP-2"
out=$($TRAIN stack ai f-a WP-1 2>&1 || true)
check "같은 이슈 다시 쌓기 거부" "$out" "이미 integ/ai-1 에 실려"
git checkout -q -b f-nokey origin/main; printf 'x\n' > x.txt; git add -A; git commit -qm "fix: 키 없음"; git checkout -q main
out=$($TRAIN stack ai f-nokey WP-9 2>&1 || true)
check "제목 끝에 키가 없으면 거부" "$out" "(WP-9) 가 없습니다"
check "기차 워크트리는 깨끗" "[$(git -C "$WT" status --porcelain)]" "[]"

# ---- 2) 멈춤 ----
feature f-m1 WP-3 "$M/V2__a.sql" 'm1'
feature f-m2 WP-4 "$M/V2__b.sql" 'm2'
$TRAIN stack ai f-m1 WP-3 >/dev/null 2>&1
before=$(git rev-parse integ/ai-1)
out=$($TRAIN stack ai f-m2 WP-4 2>&1 || true)
check "마이그레이션 번호 겹침 — 쌓지 않고 멈춤" "$out" "마이그레이션 번호가 겹칩니다"
check "번호 겹침 — 기차는 그대로" "$(git rev-parse integ/ai-1)" "$before"
check "번호 겹침 — 워크트리 깨끗" "[$(git -C "$WT" status --porcelain)]" "[]"
feature f-c1 WP-5 shared.txt 'c1'
feature f-c2 WP-6 shared.txt 'c2'
$TRAIN stack ai f-c1 WP-5 >/dev/null 2>&1
out=$($TRAIN stack ai f-c2 WP-6 2>&1 || true)
check "앞서 실린 이슈와 충돌 — 쌓지 않음" "$out" "앞서 실린 이슈와 충돌"
check "충돌 — 워크트리 깨끗" "[$(git -C "$WT" status --porcelain)]" "[]"

# ---- 4) rebase(출발 전) — main 이 움직이면 최신 origin/main 위로 ----
git checkout -q main; printf 'm\n' > main.txt; git add -A; git commit -qm "main 진행"; git push -q origin main
out=$($TRAIN rebase integ/ai-1 2>&1)
check "출발 전 — 최신 origin/main 으로 rebase" "$out" "최신 origin/main 으로 rebase 했습니다"
check "rebase 뒤 main 위" "$(git merge-base --is-ancestor origin/main integ/ai-1 && echo yes)" "yes"
check "rebase 뒤 실린 키 유지" "$($TRAIN keys integ/ai-1)" "WP-1·WP-2·WP-3·WP-5"
out=$($TRAIN rebase integ/ai-1 2>&1)
check "이미 최신이면 그대로" "$out" "이미 최신"

# main 이 실린 이슈와 충돌하면 rebase 를 되돌리고 알린다
git checkout -q main; printf 'main-side\n' > shared.txt; git commit -qam "main 이 shared 를 고침"; git push -q origin main
before=$(git rev-parse integ/ai-1)
out=$($TRAIN rebase integ/ai-1 2>&1 || true)
check "rebase 충돌 — 멈추고 커밋을 알림" "$out" "rebase 중 충돌"
check "rebase 충돌 — 기차는 그대로" "$(git rev-parse integ/ai-1)" "$before"
# 충돌 커밋(WP-5)을 기차에서 빼 정리한다(다음 단계용)
git -C "$WT" reset -q --hard HEAD~1
$TRAIN rebase integ/ai-1 >/dev/null 2>&1

# ---- 3) 출발 — push 한 기차에는 쌓지 않고 다음 기차 ----
git -C "$WT" push -q origin integ/ai-1
check "출발한 기차는 next 에 없음" "[$($TRAIN next ai)]" "[]"
feature f-d WP-7 d.txt 'd'
out=$($TRAIN stack ai f-d WP-7 2>&1)
check "출발 뒤 쌓기 — 다음 번호 기차" "$out" "새 기차 integ/ai-2"
check "다음 기차에는 그 이슈만" "$($TRAIN keys integ/ai-2)" "WP-7"
check "next — 출발 전 기차" "$($TRAIN next ai)" "integ/ai-2"

# ---- 4) rebase(출발 뒤) — 충돌 없으면 하지 않는다 ----
git checkout -q main; printf 'm2\n' > main2.txt; git add -A; git commit -qm "main 또 진행"; git push -q origin main
before=$(git rev-parse integ/ai-1)
out=$($TRAIN rebase integ/ai-1 2>&1)
check "출발한 기차 — 충돌 없으면 rebase 하지 않음" "$out" "충돌하지 않아 rebase 하지 않습니다"
check "출발한 기차 — 그대로" "$(git rev-parse integ/ai-1)" "$before"
# 충돌하면 rebase 한다(게이트 다시 안내)
git -C "$WT" checkout -q integ/ai-1
printf 'train-side\n' > "$WT/main2.txt"; git -C "$WT" add -A; git -C "$WT" commit -qm "fix(web): 수정 (WP-1)"
git checkout -q main; printf 'x\n' > other.txt; git add -A; git commit -qm "main 셋째"; git push -q origin main
out=$($TRAIN rebase integ/ai-1 2>&1 || true)
check "출발한 기차가 main 과 충돌 — rebase 시도(충돌을 알림)" "$out" "rebase 중 충돌" "충돌하지 않아"

# ---- 5) 리뷰 반영 ----
# 출발 전 기차가 main 보다 뒤처졌을 때 더 새 main 에서 딴 feature 를 쌓아도, 그 사이 main 변경이 이슈 커밋에 섞이지 않는다
git checkout -q main; printf 'n\n' > main3.txt; git add -A; git commit -qm "main 넷째"; git push -q origin main
feature f-e WP-8 e.txt 'e'
$TRAIN stack ai f-e WP-8 >/dev/null 2>&1
check "뒤처진 기차에 쌓기 — 이슈 커밋에는 feature 변경만" "$(git show --name-only --format= integ/ai-2 | tr '\n' ' ')" "e.txt" "main3.txt"
check "뒤처진 기차에 쌓기 — 기차가 최신 main 위" "$(git merge-base --is-ancestor origin/main integ/ai-2 && echo yes)" "yes"

# 출발한 기차가 줄 충돌 없이 main 과 같은 마이그레이션 번호를 가지면 알린다
feature f-v WP-10 "$M/V9__train.sql" 'v'
$TRAIN stack ai f-v WP-10 >/dev/null 2>&1
git -C "$TMP/work/.claude/worktrees/integ-ai-2" push -q -u origin integ/ai-2
git checkout -q main; printf 'x\n' > "$M/V9__main.sql"; git add -A; git commit -qm "main 이 V9"; git push -q origin main
out=$($TRAIN rebase integ/ai-2 2>&1 || true)
check "출발한 기차 — 줄 충돌 없어도 번호 겹침을 알림" "$out" "마이그레이션 번호가 겹칩니다" "rebase 하지 않습니다"

# 머지 뒤 원격 브랜치가 지워지고 prune 돼도(upstream 설정이 남음) 출발한 기차로 본다
git push -q origin --delete integ/ai-2; git fetch -q --prune origin
check "원격 브랜치가 지워져도 출발한 기차로 봄" "[$($TRAIN next ai)]" "[]"

# 충돌이 아닌 rebase 실패는 충돌로 알리지 않는다(pre-rebase 훅이 막는 경우로 흉내)
feature f-h WP-11 h.txt 'h'
$TRAIN stack ai f-h WP-11 >/dev/null 2>&1
git checkout -q main; printf 'y\n' > main5.txt; git add -A; git commit -qm "main 다섯째"; git push -q origin main
mkdir -p "$TMP/hooks"; printf '#!/bin/sh\necho "pre-rebase 가 막음" >&2\nexit 1\n' > "$TMP/hooks/pre-rebase"; chmod +x "$TMP/hooks/pre-rebase"
git config core.hooksPath "$TMP/hooks"
out=$($TRAIN rebase integ/ai-3 2>&1 || true)
git config --unset core.hooksPath
check "충돌 아닌 rebase 실패 — 충돌로 알리지 않음" "$out" "rebase 하지 못함(충돌 아님)" "rebase 중 충돌"
check "충돌 아닌 rebase 실패 — git 이유를 보임" "$out" "pre-rebase 가 막음"

# git 커밋 신원이 없는 환경(AI 에이전트 서버)에서도 쌓는다(WP-1213 과 같은 이유)
feature f-n WP-12 nn.txt 'n'
printf '[user]\n\tuseConfigOnly = true\n' > "$TMP/noident.gitconfig"
out=$(env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL \
  HOME="$TMP" GIT_CONFIG_GLOBAL="$TMP/noident.gitconfig" GIT_CONFIG_NOSYSTEM=1 EMAIL= \
  $TRAIN stack ai f-n WP-12 2>&1 || true)
check "신원 없는 환경 — 쌓음" "$out" "WP-12 → integ/ai-3"
check "이름에 정규식 문자는 받지 않음" "$($TRAIN next 'a.i' 2>&1 || true)" "영문·숫자·_·- 만"

# ---- 5) 절차 검사 (WP-1836) ----
unset TRAIN_NO_PROCEDURE_CHECK
NOTES="$TMP/work/.work-loop/state/notes"
# 버전이 있는 notes 머리 — 버전도 절차 줄도 없으면 전환으로 통과하므로(WP-1836 리뷰 후속) 실패 경우에 붙인다.
HEAD_LINE='처리 파일: process-issue.md (플러그인 0.1.70) 읽음 10:00'
mkdir -p "$NOTES"
feature f-p1 WP-31 p1.txt 'p1'
out=$($TRAIN stack pc f-p1 WP-31 2>&1 || true)
check "notes 없는 이슈는 쌓지 않음" "$out" "notes 파일이 없습니다"
check "검사 실패 — 기차를 만들지 않음" "[$(git rev-parse --verify --quiet refs/heads/integ/pc-1 || true)]" "[]"
printf '# WP-31\n%s\n' "$HEAD_LINE" > "$NOTES/WP-31.md"
out=$($TRAIN stack pc f-p1 WP-31 2>&1 || true)
check "절차 줄 없는 notes 는 쌓지 않음" "$out" "절차: 줄이 없습니다"
check "절차 줄 없음 — 기차를 만들지 않음" "[$(git rev-parse --verify --quiet refs/heads/integ/pc-1 || true)]" "[]"
printf '# WP-31\n절차: 처리 파일 process-issue.md (플러그인 0.1.50) → brainstorming(Skill) → writing-plans(Skill, p.md) → subagent-driven-development(Skill, Task 1개 — 모델 sonnet) → 최종 리뷰 → /code-review medium → /simplify\n' > "$NOTES/WP-31.md"
# procedure-check 는 SDD 원장도 요구한다 — 계획 파일이 없는 이 예시는 notes 의 원장 절로 확인받는다(WP-3268).
printf '원장:\n- Task 1: complete\n- 최종 리뷰: 통과\n' >> "$NOTES/WP-31.md"
out=$($TRAIN stack pc f-p1 WP-31 2>&1 || true)
check "통과 notes 는 쌓음" "$out" "WP-31 → integ/pc-1"
out=$($TRAIN check integ/pc-1 2>&1)
check "check — 통과" "$out" "WP-31: 통과"
printf '# WP-31\n%s\n' "$HEAD_LINE" > "$NOTES/WP-31.md"
rc=0
out=$($TRAIN check integ/pc-1 2>&1) || rc=$?
check "check — 절차 줄이 없으면 실패" "$out" "절차 검사 실패"
check "check — 실패 종료 코드 1" "$rc" "1"

out=$(TRAIN_NO_PROCEDURE_CHECK=1 $TRAIN check integ/pc-1 2>&1)
check "check — 우회 환경변수면 검사를 건너뜀" "$out" "절차 검사를 건너뜁니다"

# ---- 6) 출발 표지(WP-1839) — 게이트를 띄우기 전 depart 하면 그 뒤 쌓는 이슈는 다음 기차로 ----
# 출발 표지 검사는 절차 검사와 무관하다 — 5) 가 풀어 둔 우회를 다시 켠다
export TRAIN_NO_PROCEDURE_CHECK=1
feature f-d1 WP-20 d1.txt 'd1'
$TRAIN stack bi f-d1 WP-20 >/dev/null 2>&1
out=$($TRAIN depart integ/bi-1 2>&1)
check "depart — 출발 표시" "$out" "integ/bi-1: 출발 표시 — 이제 쌓는 이슈는 다음 기차로 갑니다"
check "depart — 표지는 git 설정" "$(git config --get branch.integ/bi-1.trainDeparted)" "true"
check "표지 기차는 next 에 없음" "[$($TRAIN next bi)]" "[]"
feature f-d2 WP-21 d2.txt 'd2'
out=$($TRAIN stack bi f-d2 WP-21 2>&1)
check "표지 뒤 쌓기 — 다음 번호 기차" "$out" "새 기차 integ/bi-2" "→ integ/bi-1"
check "표지 기차는 그대로" "$($TRAIN keys integ/bi-1)" "WP-20"
check "depart 다시 불러도 성공" "$($TRAIN depart integ/bi-1 2>&1 && echo rc0)" "integ/bi-1: 출발 표시 — 이제 쌓는 이슈는 다음 기차로 갑니다
rc0"
# 표지만 있고 push 전 — 충돌 없으면 rebase 하지 않는다(출발한 기차 규칙)
git checkout -q main; printf 'd\n' > main-d.txt; git add -A; git commit -qm "main 출발 표지 뒤"; git push -q origin main
before=$(git rev-parse integ/bi-1)
out=$($TRAIN rebase integ/bi-1 2>&1)
check "표지 기차 — 충돌 없으면 rebase 하지 않음" "$out" "충돌하지 않아 rebase 하지 않습니다"
check "표지 기차 — 그대로" "$(git rev-parse integ/bi-1)" "$before"
# 빈 기차·기차 아닌 브랜치는 출발하지 않는다
git branch -q integ/ci-1 origin/main
check "빈 기차 depart 거절" "$($TRAIN depart integ/ci-1 2>&1 || echo "rc$?")" "실린 이슈가 없어 출발하지 않습니다" "출발 표시"
check "빈 기차 — 표지 없음" "[$(git config --get branch.integ/ci-1.trainDeparted || true)]" "[]"
check "기차 아닌 브랜치 depart 거절" "$($TRAIN depart main 2>&1 || echo "rc$?")" "rc2"
# 지운 기차 번호를 다시 쓰면 표지 없음 — 표지는 브랜치 설정이라 git branch -D 와 함께 지워진다
git branch -q -D integ/ci-1
feature f-r1 WP-22 c1.txt 'c1'
$TRAIN stack ci f-r1 WP-22 >/dev/null 2>&1
$TRAIN depart integ/ci-1 >/dev/null 2>&1
git worktree remove --force "$TMP/work/.claude/worktrees/integ-ci-1"
git branch -q -D integ/ci-1
feature f-r2 WP-23 c2.txt 'c2'
out=$($TRAIN stack ci f-r2 WP-23 2>&1)
check "지운 기차 번호를 다시 쓰면 표지 없음" "$out" "새 기차 integ/ci-1"
feature f-r3 WP-24 c3.txt 'c3'
out=$($TRAIN stack ci f-r3 WP-24 2>&1)
check "다시 쓴 번호 기차에 이어 쌓음" "$out" "WP-24 → integ/ci-1" "새 기차"

# depart 는 최신 origin/main 위의 기차만 출발시킨다 — 표지가 서면 rebase 가 충돌 때만 하게 되어 낡은 기차를 최신으로 올릴 수 없다
feature f-s1 WP-30 s1.txt 's1'
$TRAIN stack di f-s1 WP-30 >/dev/null 2>&1
git checkout -q main; printf 's\n' > main-s.txt; git add -A; git commit -qm "main 쌓은 뒤 진행"; git push -q origin main
out=$($TRAIN depart integ/di-1 2>&1 || echo "rc$?")
check "낡은 기차 depart 거절" "$out" "최신 origin/main 위가 아닙니다 — 먼저 sh scripts/husky/train.sh rebase integ/di-1 뒤 depart 합니다"
check "낡은 기차 — 표지 없음" "[$(git config --get branch.integ/di-1.trainDeparted || true)]" "[]"
$TRAIN rebase integ/di-1 >/dev/null 2>&1
out=$($TRAIN depart integ/di-1 2>&1)
check "rebase 뒤 depart 성공" "$out" "integ/di-1: 출발 표시"
check "rebase 뒤 depart — 표지" "$(git config --get branch.integ/di-1.trainDeparted)" "true"

# 앞 기차가 main 에 들어가기 전에는 다음 기차가 출발하지 않는다
git -C "$TMP/work/.claude/worktrees/integ-di-1" push -q -u origin integ/di-1
feature f-s2 WP-31 s2.txt 's2'
out=$($TRAIN stack di f-s2 WP-31 2>&1)
check "앞 기차 출발 뒤 쌓기 — 다음 번호" "$out" "새 기차 integ/di-2"
out=$($TRAIN depart integ/di-2 2>&1 || echo "rc$?")
check "앞 기차가 main 에 없으면 depart 거절" "$out" "앞 기차 integ/di-1 이 아직 main 에 들어가지 않아 출발하지 않습니다"
check "앞 기차 미머지 — 표지 없음" "[$(git config --get branch.integ/di-2.trainDeparted || true)]" "[]"
# 앞 기차를 main 에 머지(PR 머지 흉내) — 그 뒤 다음 기차를 최신으로 올려 출발
git checkout -q main; git merge -q --no-ff -m "통합 WP-30 머지" integ/di-1; git push -q origin main
$TRAIN rebase integ/di-2 >/dev/null 2>&1
out=$($TRAIN depart integ/di-2 2>&1)
check "앞 기차가 머지되면 depart 성공" "$out" "integ/di-2: 출발 표시"

check "잘못된 하위 명령은 사용법" "$($TRAIN nope 2>&1 || true)" "사용:"

finish
