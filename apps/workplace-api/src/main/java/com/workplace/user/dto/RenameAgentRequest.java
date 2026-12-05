package com.workplace.user.dto;

import com.workplace.global.util.AccountIdentifierRules;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * ADMIN 이 AGENT 의 username(로그인 식별자)·name(표시 이름)·description(설명(역할), WP-455)·instructions(지시,
 * WP-1077)·maxDifficulty(맡을 수 있는 난이도, WP-2245)를 변경할 때 입력. email 은 변경하지 않는다.
 * description·instructions 는 빈 문자열이면 지우고, 빠지면(null) 그대로 둔다. maxDifficulty 는 null=그대로, 빈 문자열=지움(도구별
 * 기본으로), 대문자 HIGH|MID|LOW=저장이며 그 밖(소문자 포함)은 서비스가 400 으로 거른다. username·name 도 빠지면(null) 그대로
 * 둔다(WP-2381) — 오면 username 은 1~50자 ASCII, name 은 공백 아닌 글자가 있어야 한다.
 *
 * <p>길이 상한은 DB(user.name VARCHAR(50), user.description VARCHAR(500), user.instructions
 * VARCHAR(4000))와 맞춰 초과 입력을 DB 500 대신 400 으로 거른다.
 */
public record RenameAgentRequest(
    @Size(min = 1, max = 50)
        @Pattern(
            regexp = AccountIdentifierRules.ASCII_ONLY,
            message = AccountIdentifierRules.ASCII_ONLY_MESSAGE)
        String username,
    @Size(max = 50) @Pattern(regexp = "(?U)(?s).*\\S.*", message = "이름을 입력하세요") String name,
    @Size(max = 500) String description,
    @Size(max = 4000) String instructions,
    String maxDifficulty) {}
