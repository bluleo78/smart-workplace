package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.milestone.dto.CreateMilestoneRequest;
import com.workplace.milestone.service.MilestoneService;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * 바뀐 것 없는 저장(WP-3332)을 HTTP 로 고정한다 — 누군가 같은 값을 다시 저장해도, 그 전에 이슈를 읽은 다른 편집자의 저장이 409 로 막히지 않아야 한다.
 * 버전 검사가 실제 DB 값으로 돌아야 해 컨트롤러 단위 테스트(서비스 mock)가 아닌 통합 테스트로 둔다.
 */
@Transactional
class IssueNoopSaveVersionTest extends IssueComponentTestSupport {

  @Autowired private MilestoneService milestoneService;

  /** 같은 제목 재저장은 version 을 올리지 않아 앞서 읽은 version 의 편집이 200 이고, 실제 편집 뒤 옛 version 은 값이 같아도 409. */
  @Test
  void 같은_제목_재저장_뒤에도_앞서_읽은_version_으로_편집할_수_있다() throws Exception {
    int number = createdIssue(ownerId, Map.of("title", "처음 제목")).get("number").asInt();
    String url = "/api/v1/projects/" + key + "/issues/" + number;
    // A 가 편집하려고 읽어 둔 version.
    int read =
        json(call(get(url), ownerId).andExpect(status().isOk()))
            .get("summary")
            .get("version")
            .asInt();

    // B 가 version 없이 같은 제목을 다시 저장한다.
    patchIssue(woodyId, url, Map.of("title", "처음 제목"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary.version").value(read));

    // A 의 편집은 충돌 없이 반영된다.
    patchIssue(ownerId, url, Map.of("title", "새 제목", "version", read))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary.title").value("새 제목"))
        .andExpect(jsonPath("$.summary.version").value(read + 1));

    // 이제 옛 version 은 새 값을 보내도, 지금 저장된 값을 그대로 보내도 409 — 버전 검사가 무변경 판정보다 먼저다.
    patchIssue(ownerId, url, Map.of("title", "또 다른 제목", "version", read))
        .andExpect(status().isConflict());
    patchIssue(ownerId, url, Map.of("title", "새 제목", "version", read))
        .andExpect(status().isConflict());
  }

  /**
   * 수정 요청이 쓰는 칸마다 — 처음 보내면(값이 바뀜) version 이 1 오르고, 같은 요청을 다시 보내면 그대로다. 저장(updateAll)에 칸을 더하면서 무변경
   * 비교에서 빠뜨리면 그 칸만 바꾼 저장이 조용히 버려지므로, 칸을 더할 때 여기에도 더한다.
   */
  @Test
  void 칸마다_바꾸면_version_이_오르고_같은_값을_다시_보내면_그대로다() throws Exception {
    long milestoneId =
        milestoneService
            .create(
                ownerId, key, new CreateMilestoneRequest("M1", LocalDate.of(2026, 12, 31), null))
            .id();
    int number = createdIssue(ownerId, Map.of("title", "처음 제목")).get("number").asInt();
    String url = "/api/v1/projects/" + key + "/issues/" + number;
    // 예상을 바꾸면 저장된 남은 시간이 지워지므로(WP-2306) 예상을 남은 시간보다 먼저 둔다.
    List<Map<String, Object>> changes =
        List.of(
            Map.of("title", "새 제목"),
            Map.of("body", "새 본문"),
            Map.of("status", "DONE"),
            Map.of("priority", "HIGH"),
            Map.of("dueDate", "2026-12-20"),
            Map.of("startDate", "2026-12-10"),
            Map.of("milestoneId", milestoneId),
            Map.of("estimateMinutes", 120),
            Map.of("remainingMinutes", 30));

    int version = 1;
    for (Map<String, Object> change : changes) {
      // 제목·본문은 version 없이 바꿀 수 없어(WP-2113) 늘 지금 version 을 싣는다.
      expectVersion(patchIssue(ownerId, url, withVersion(change, version)), change, ++version);
      expectVersion(patchIssue(ownerId, url, withVersion(change, version)), change, version);
    }
  }

  /** 본문 없이 만든 이슈에 빈 본문을 보내면 바뀐 것이 없다 — version 없이도 통과하고 version 은 그대로다. */
  @Test
  void 본문_없는_이슈에_빈_본문을_보내면_version_이_그대로다() throws Exception {
    int number = createdIssue(ownerId, Map.of("title", "본문 없음")).get("number").asInt();
    String url = "/api/v1/projects/" + key + "/issues/" + number;

    Map<String, Object> emptyBody = Map.of("body", "");
    expectVersion(patchIssue(ownerId, url, emptyBody), emptyBody, 1);
  }

  /** 요청이 성공했고 응답 version 이 기대와 같은지 본다 — 실패하면 어느 칸인지 알린다. */
  private void expectVersion(ResultActions result, Map<String, Object> change, int expected)
      throws Exception {
    int actual = json(result.andExpect(status().isOk())).get("summary").get("version").asInt();
    assertThat(actual).as("%s", change).isEqualTo(expected);
  }

  /** 요청 본문에 읽은 version 을 더한 사본. */
  private static Map<String, Object> withVersion(Map<String, Object> change, int version) {
    var body = new HashMap<>(change);
    body.put("version", version);
    return body;
  }

  /** 이슈 수정 PATCH 를 호출자 이름으로 보낸다. */
  private ResultActions patchIssue(long caller, String url, Map<String, Object> body)
      throws Exception {
    return call(patch(url).content(om.writeValueAsString(body)), caller);
  }
}
