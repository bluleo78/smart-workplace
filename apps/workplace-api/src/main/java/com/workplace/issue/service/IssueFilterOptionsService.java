package com.workplace.issue.service;

import com.workplace.issue.dto.IssueFilterOptionsResponse;
import com.workplace.issue.dto.IssueFilterOptionsResponse.LabelOption;
import com.workplace.issue.dto.IssueFilterOptionsResponse.StatusOption;
import com.workplace.issue.dto.IssueFilterOptionsResponse.TypeOption;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueFilterOptionsRepository;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 「모든 이슈」 이름 필터 선택지 합집합(WP-2317) — 볼 수 있는 프로젝트들의 라벨·상태·유형·멤버를 이름 기준으로 합쳐 한 번에 내 준다. 서버 이름
 * 필터(label·type· statusName)가 이미 이름을 받으므로 웹은 이 목록의 이름을 그대로 필터로 넘기면 된다.
 */
@Service
@RequiredArgsConstructor
public class IssueFilterOptionsService {

  private final IssueFilterOptionsRepository repository;

  /**
   * 선택지 조회. projectParam 은 /me/issues 의 project 파라미터와 같은 규칙({@link
   * IssueSearchService#projectKeys})으로 읽고, 볼 수 없는 키는 조용히 범위에서 빠진다(목록과 같다).
   */
  @Transactional(readOnly = true)
  public IssueFilterOptionsResponse options(Long callerId, String projectParam) {
    List<String> keys = IssueSearchService.projectKeys(projectParam);
    // 볼 수 있는 프로젝트 id 는 요청당 한 번만 조회해 네 질의가 같이 쓴다. 없으면 빈 선택지.
    List<Long> projectIds = repository.visibleProjectIds(callerId, keys);
    if (projectIds.isEmpty()) {
      return new IssueFilterOptionsResponse(List.of(), List.of(), List.of(), List.of());
    }

    // 라벨 — 소문자 이름 같은 것은 첫 행(이름 소문자 → 이름 → 프로젝트 id 순이라 가장 작은 프로젝트 id 쪽)만.
    Map<String, LabelOption> labels = new LinkedHashMap<>();
    repository
        .labels(projectIds)
        .forEach(
            r ->
                labels.putIfAbsent(
                    r.value1().toLowerCase(Locale.ROOT), new LabelOption(r.value1(), r.value2())));

    // 상태 — 이름 키(statusNameKey)로 묶어 대표 표기(이름 오름차순 첫 표기)와 가장 많이 쓰인 범주를 정한다.
    Map<String, StatusAcc> statuses = new HashMap<>();
    repository
        .statuses(projectIds)
        .forEach(
            r ->
                statuses
                    .computeIfAbsent(IssueStatuses.statusNameKey(r.value1()), k -> new StatusAcc())
                    .add(r.value1(), r.value2()));
    List<StatusOption> statusOptions =
        statuses.values().stream()
            .map(StatusAcc::toOption)
            .sorted(
                Comparator.comparing((StatusOption s) -> IssueStatuses.statusNameKey(s.name()))
                    .thenComparing(StatusOption::name))
            .toList();

    Map<String, TypeOption> types = new LinkedHashMap<>();
    repository
        .types(projectIds)
        .forEach(
            r ->
                types.putIfAbsent(
                    r.value1().toLowerCase(Locale.ROOT),
                    new TypeOption(
                        r.value1(), r.value2(), r.value3(), Boolean.TRUE.equals(r.value4()))));

    return new IssueFilterOptionsResponse(
        List.copyOf(labels.values()),
        statusOptions,
        List.copyOf(types.values()),
        repository.members(projectIds));
  }

  /** 같은 이름 상태의 누적 — 표기 후보(이름 오름차순 첫 것)와 범주별 개수. */
  private static final class StatusAcc {
    private String name;
    private final Map<String, Integer> byCategory = new HashMap<>();

    void add(String n, String category) {
      // 대표 표기는 문자열 순(대문자가 앞)으로 가장 앞선 것 — DB 정렬 규칙(로케일)과 무관하게 정한다.
      if (name == null || n.compareTo(name) < 0) name = n;
      byCategory.merge(category, 1, Integer::sum);
    }

    /** 가장 많이 쓰인 범주 — 동률이면 진행 순(TODO < IN_PROGRESS < DONE < CANCELED)의 앞. */
    StatusOption toOption() {
      String best =
          byCategory.entrySet().stream()
              .min(
                  Comparator.<Map.Entry<String, Integer>>comparingInt(e -> -e.getValue())
                      .thenComparingInt(e -> IssueStatuses.categoryIndex(e.getKey())))
              .get()
              .getKey();
      return new StatusOption(name, best);
    }
  }
}
