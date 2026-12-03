package com.workplace.cycle.controller;

import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.LinkedHashMap;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2308 사이클 팀 가용량(capacityMinutes) — 만들기·목록·수정 응답에 실리고, 수정 본문에 null 을 주면 지워지며, 0 이하·9999시간 초과는 칸
 * 오류 400 이다. 웹 폼과 MCP 가 모두 이 HTTP 경로를 타므로 Bean Validation 까지 거치게 MockMvc 로 부른다.
 *
 * <p>@Transactional 이라 MockMvc 요청이 테스트 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class CycleCapacityEndpointTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;

  /** 가용량 상한 — 이슈 예상 시간 상한과 같은 9999시간(분). */
  private static final int MAX = 9999 * 60;

  private long ownerId;
  private String base;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, ownerId, "USER");
    String key = uniqueProjectKey("CQ");
    projectService.create(ownerId, new CreateProjectRequest(key, "사이클 가용량", "x"));
    base = "/api/v1/projects/" + key + "/cycles";
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 가용량 2400 으로 만들면 만들기·목록 응답에 2400, 수정 본문에 값이 없으면 유지, clearCapacity true 면 지워진다. */
  @Test
  void capacity_round_trip() throws Exception {
    String body =
        call(post(base).content(cycle("1주차", 2400)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.capacityMinutes").value(2400))
            .andReturn()
            .getResponse()
            .getContentAsString();
    long id = om.readTree(body).get("id").asLong();

    call(get(base))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(id))
        .andExpect(jsonPath("$[0].capacityMinutes").value(2400));

    // capacityMinutes 없이(옛 클라이언트) 수정하면 유지
    call(patch(base + "/" + id).content(cycle("1주차", null)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.capacityMinutes").value(2400));
    // clearCapacity true 면 지움
    call(patch(base + "/" + id)
            .content(cycle("1주차", null).replace("}", ",\"clearCapacity\":true}")))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.capacityMinutes").doesNotExist());
    call(get(base)).andExpect(jsonPath("$[0].capacityMinutes").doesNotExist());
  }

  /** 0·음수·상한 초과는 capacityMinutes 칸 오류 400, 상한 그대로는 받는다. */
  @Test
  void capacity_validation() throws Exception {
    for (int bad : new int[] {0, -1, MAX + 1}) {
      call(post(base).content(cycle("잘못 " + bad, bad)))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.capacityMinutes").exists());
    }
    call(post(base).content(cycle("상한", MAX)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.capacityMinutes").value(MAX));
  }

  private String cycle(String name, Integer capacityMinutes) throws Exception {
    var m = new LinkedHashMap<String, Object>();
    m.put("name", name);
    m.put("startDate", "2026-11-02");
    m.put("endDate", "2026-11-08");
    m.put("capacityMinutes", capacityMinutes);
    return om.writeValueAsString(m);
  }

  private ResultActions call(MockHttpServletRequestBuilder req) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(ownerId, "u-" + ownerId, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
    TenantContext.set(1L);
    return r;
  }
}
