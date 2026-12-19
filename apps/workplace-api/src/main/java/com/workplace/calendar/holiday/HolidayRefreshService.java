package com.workplace.calendar.holiday;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientResponseException;

/**
 * 특일 정보로 공휴일 표를 갱신한다(연도 단위 교체). 한 해가 실패해도 다른 해는 계속하고, 실패한 해·빈 응답의 해는 기존 행을 그대로 둔다. 서비스 키가 로그에 새지 않게
 * 실패 로그에는 예외 객체·메시지·URL 을 넘기지 않는다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class HolidayRefreshService {
  private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /**
   * 갱신 결과.
   *
   * @param updated 새 데이터로 교체한 연도
   * @param failed 가져오기·해석·저장에 실패해 기존 행을 둔 연도
   * @param skippedNoKey 서비스 키가 없어 호출하지 않았는지
   */
  public record RefreshResult(List<Integer> updated, List<Integer> failed, boolean skippedNoKey) {}

  private final KasiHolidayClient client;
  private final HolidayRepository repo;
  private final HolidayProperties props;

  /** 서울 기준 올해와 내년을 갱신한다(스케줄러 진입점). */
  public RefreshResult refreshCurrentAndNext() {
    int year = LocalDate.now(SEOUL).getYear();
    return refresh(year, year + 1);
  }

  /** 주어진 연도들을 차례로 갱신한다. 키가 없으면 호출하지 않는다. */
  public RefreshResult refresh(int... years) {
    if (!props.hasServiceKey()) {
      log.info("공휴일 갱신 건너뜀 — 특일 정보 서비스 키 없음(기본 표 사용)");
      // 기본 표가 끝난 해(2028~)는 키 없이는 공휴일이 하나도 없다 — 조용히 평일로 보이지 않게 경고를 남긴다.
      for (int year : years) {
        if (!repo.existsBetween(LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31))) {
          log.warn("공휴일 자료 없음 — {}년(특일 정보 서비스 키를 등록해야 채워집니다)", year);
        }
      }
      return new RefreshResult(List.of(), List.of(), true);
    }
    List<Integer> updated = new ArrayList<>();
    List<Integer> failed = new ArrayList<>();
    for (int year : years) {
      try {
        // 응답이 그 해 것이 아닌 날짜를 섞어도 다른 해 행을 건드리지 않게 걸러 낸다.
        List<Holiday> holidays =
            KasiHolidayParser.parse(client.fetchYear(year)).stream()
                .filter(h -> h.date().getYear() == year)
                .toList();
        if (holidays.isEmpty()) {
          // 성공 응답이어도 0건이면 기존 행을 지우지 않는다(일시적인 빈 응답으로 표가 비는 것 방지).
          log.info("공휴일 갱신 건너뜀 — {}년 응답에 공휴일 없음(기존 행 유지)", year);
          continue;
        }
        repo.replaceYear(year, holidays, "KASI");
        updated.add(year);
      } catch (Exception e) {
        failed.add(year);
        // 예외·메시지·URL 에 서비스 키가 있을 수 있어 클래스 이름과 HTTP 상태만 남긴다.
        // 파서의 InvalidResponseException 메시지만은 고정 문구·resultCode 뿐이라 남긴다(키 만료·한도 초과를 가려 보게).
        String detail =
            switch (e) {
              case RestClientResponseException r -> ", HTTP " + r.getStatusCode().value();
              case KasiHolidayParser.InvalidResponseException p -> ", " + p.getMessage();
              default -> "";
            };
        log.error("공휴일 갱신 실패 — {}년 ({}{})", year, e.getClass().getSimpleName(), detail);
      }
    }
    return new RefreshResult(updated, failed, false);
  }
}
