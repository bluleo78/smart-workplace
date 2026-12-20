package com.workplace.calendar.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

/**
 * 회사 휴무일 추가 요청(WP-3037). 이름은 서비스가 앞뒤 공백을 떼어 저장한다 — 공백뿐이면 400.
 *
 * @param date 휴무일 날짜(yearly 면 그 월·일이 매년 반복)
 * @param name 이름 — 앞뒤 공백을 뗀 뒤 1~50자(서비스가 검사). 여기의 상한은 공백을 붙인 이름이 막히지 않게 넉넉히 둔 입력 크기 제한이다
 * @param yearly 매년 반복 여부
 */
public record CompanyHolidayRequest(
    @NotNull LocalDate date, @NotBlank @Size(max = 200) String name, boolean yearly) {}
