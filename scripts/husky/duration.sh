#!/usr/bin/env sh
# 걸린 시간 표기 (WP-3268) — full-regression.sh 의 락 안쪽이 source 해 단계별 시간·시간 요약을 찍을 때 쓴다.

# format_duration <정수 초> — 「45초」·「13분 40초」 꼴로 낸다. 1분 이상은 초가 0 이어도 「75분 0초」처럼 함께 적는다.
format_duration() {
  if [ "$1" -lt 60 ]; then
    echo "${1}초"
  else
    echo "$(($1 / 60))분 $(($1 % 60))초"
  fi
}
