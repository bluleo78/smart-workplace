package com.workplace.board.dto;

import java.time.LocalDate;

/**
 * 글의 필독·상단 고정 끝 날짜(WP-3167). 끝 날짜는 그날까지 포함하며 null 은 끔이다. 요청에 이 값이 있으면 두 날짜를 통째로 바꾸고, 없으면 만들 때는 둘 다
 * 없음, 고칠 때는 그대로 둔다.
 */
public record PostNotice(LocalDate mustReadUntil, LocalDate pinnedUntil) {}
