package com.workplace.cycle.dto;

import com.workplace.global.util.SingleLineTitles;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

/**
 * 사이클 생성/수정 공통 요청 본문. name·startDate·endDate 필수, goal·status 는 선택. status 가 null 이면 생성 시 PLANNED,
 * 수정 시 기존 값 유지. 기간은 WP-1316 부터 필수다 — 날짜 없이 만들어진 예전 사이클도 수정할 때 기간을 채워야 한다(같은 본문으로 덮어쓰는 수정이라 비우기도
 * 막힌다).
 *
 * <p>capacityMinutes(WP-2308)는 팀 가용량(분). 생성에서 null 은 정하지 않음이다. 수정에서는 capacityMinutes 가 없으면(null) 기존
 * 값을 유지하고 (배포 중 옛 화면·옛 클라이언트가 이 칸 없이 보내도 지워지지 않게), 값이 있으면 그 값으로 바꾸며, clearCapacity 가 true 일 때만 지운다.
 */
public record CreateCycleRequest(
    @NotBlank(message = "사이클 이름을 입력해 주세요") @Size(max = 60) String name,
    @Size(max = 2000) String goal,
    @NotNull(message = "사이클 시작일을 입력해 주세요") LocalDate startDate,
    @NotNull(message = "사이클 종료일을 입력해 주세요") LocalDate endDate,
    String status,
    @Positive(message = "팀 가용량은 0보다 커야 합니다")
        @Max(value = MAX_CAPACITY_MINUTES, message = "팀 가용량은 9999시간 이하여야 합니다")
        Integer capacityMinutes,
    Boolean clearCapacity) {

  /**
   * 팀 가용량 상한(분) — 9999시간. 이슈 예상 시간 상한(issue 패키지 IssueTimeLimits.MAX_ESTIMATE_MINUTES)과 같은 값이다.
   * cycle 은 issue 패키지를 import 하지 않는 도메인 경계라 값을 여기에 따로 둔다.
   */
  public static final int MAX_CAPACITY_MINUTES = 9999 * 60;

  /** WP-2308 이전의 5-인자 호환 생성자 — 가용량 없이(null) 만든다. 기존 호출부(주로 테스트)가 그대로 쓴다. */
  public CreateCycleRequest(
      String name, String goal, LocalDate startDate, LocalDate endDate, String status) {
    this(name, goal, startDate, endDate, status, null, null);
  }

  /**
   * 수정 때 저장할 가용량 — clearCapacity=true 면 null(지움), 값이 있으면 그 값, 둘 다 없으면 current(기존 값 유지). 「없으면 유지」
   * 규칙을 한 곳에 두어 옛 클라이언트가 이 칸 없이 보내도 지워지지 않게 한다.
   */
  public Integer capacityFor(Integer current) {
    if (Boolean.TRUE.equals(clearCapacity)) return null;
    return capacityMinutes != null ? capacityMinutes : current;
  }

  public CreateCycleRequest {
    // 이름은 한 줄로 다듬는다 — 앞뒤 공백·제로폭 문자만 남은 이름이 목록에 빈 줄로 보였다(WP-628). 다듬어 비면 아래 검증이 한국어로 거절한다
    name = SingleLineTitles.normalize(name);
  }
}
