package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.StepKind;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3189 결재 양식 API — 관리자 CRUD(칸 8종), 구성원 조회(사용 중만), 낙관적 잠금 409, 입력 검증 400, 기본 결재선 사용자 검증, 권한 403,
 * 워크스페이스 격리 404.
 */
@Transactional
class ApprovalFormApiTest extends IntegrationTestBase {

  private static final String ADMIN = "/api/v1/admin/approval-forms";
  private static final String MEMBER = "/api/v1/approval/forms";
  private static final String STALE = "양식이 방금 바뀌었습니다 — 새로 불러옵니다";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository repository;

  private long adminId;
  private long userId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    adminId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, adminId, "ADMIN");
    userId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, userId, "USER");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 관리자는_칸_8종을_가진_양식을_만들고_목록과_단건에서_본다() throws Exception {
    List<Map<String, Object>> fields = new ArrayList<>();
    for (String type :
        List.of("TEXT", "TEXTAREA", "NUMBER", "MONEY", "DATE", "DATE_RANGE", "SELECT", "USER")) {
      Map<String, Object> f = new LinkedHashMap<>();
      f.put("key", "k_" + type.toLowerCase());
      f.put("label", type + " 칸");
      f.put("type", type);
      f.put("required", true);
      f.put("options", type.equals("SELECT") ? List.of("가", "나") : List.of());
      f.put("help", "");
      fields.add(f);
    }
    JsonNode created =
        json(
            call(post(ADMIN).content(body("테스트 양식", fields, null, null)), adminId)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.enabled").value(true)));
    assertThat(created.get("fields")).hasSize(8);
    assertThat(created.get("fields").get(0).get("type").asString()).isEqualTo("TEXT");
    assertThat(created.get("fields").get(7).get("type").asString()).isEqualTo("USER");
    assertThat(created.get("fields").get(6).get("options")).hasSize(2);

    long id = created.get("id").asLong();
    JsonNode one = json(call(get(ADMIN + "/" + id), adminId).andExpect(status().isOk()));
    assertThat(one.get("name").asString()).isEqualTo("테스트 양식");
    assertThat(one.get("fields")).hasSize(8);

    JsonNode list = json(call(get(ADMIN), adminId).andExpect(status().isOk()));
    assertThat(list).hasSize(6); // 기본 5개 + 새 것
    assertThat(list.get(5).get("id").asLong()).isEqualTo(id);
  }

  @Test
  void 구성원은_사용_중인_양식만_본다() throws Exception {
    JsonNode created =
        json(call(post(ADMIN).content(body("숨길 양식", List.of(), null, null)), adminId));
    long id = created.get("id").asLong();
    assertThat(json(call(get(MEMBER), userId))).hasSize(6);

    Map<String, Object> req = request("숨길 양식", List.of(), null, 0);
    req.put("enabled", false);
    call(put(ADMIN + "/" + id).content(om.writeValueAsString(req)), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.enabled").value(false));

    JsonNode member = json(call(get(MEMBER), userId).andExpect(status().isOk()));
    assertThat(member).hasSize(5);
    for (JsonNode f : member) {
      assertThat(f.get("id").asLong()).isNotEqualTo(id);
    }
    call(get(MEMBER + "/" + id), userId).andExpect(status().isNotFound());

    JsonNode admin = json(call(get(ADMIN), adminId));
    assertThat(admin).hasSize(6);
    assertThat(admin.get(5).get("enabled").asBoolean()).isFalse();
  }

  @Test
  void 낡은_version_PUT은_409이고_저장되지_않는다() throws Exception {
    long id =
        json(call(post(ADMIN).content(body("원래 이름", List.of(), null, null)), adminId))
            .get("id")
            .asLong();
    String path = ADMIN + "/" + id;
    call(put(path).content(om.writeValueAsString(request("첫 수정", List.of(), null, 0))), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.version").value(1))
        .andExpect(jsonPath("$.name").value("첫 수정"));

    call(put(path).content(om.writeValueAsString(request("낡은 수정", List.of(), null, 0))), adminId)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(STALE));

    call(get(path), adminId)
        .andExpect(jsonPath("$.name").value("첫 수정"))
        .andExpect(jsonPath("$.version").value(1));
  }

  @Test
  void version_없는_PUT은_400() throws Exception {
    long id =
        json(call(post(ADMIN).content(body("이름", List.of(), null, null)), adminId))
            .get("id")
            .asLong();
    call(
            put(ADMIN + "/" + id)
                .content(om.writeValueAsString(request("이름", List.of(), null, null))),
            adminId)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 칸_검증_위반은_400() throws Exception {
    Map<String, Object> a = field("dup", "하나", "TEXT");
    Map<String, Object> b = field("dup", "둘", "TEXT");
    call(post(ADMIN).content(body("중복 키", List.of(a, b), null, null)), adminId)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 결재선에_AI_정지_다른테넌트_없는_사용자는_400() throws Exception {
    long agent = withMembership(TestFixtures.createAgentNoToken(dsl));
    long suspended = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.suspendMember(dsl, suspended, 1L);
    long outsider = TestFixtures.createHuman(dsl); // 멤버십 없음 = 이 워크스페이스 사람이 아니다
    long other = TestFixtures.createTenant(dsl, "ACTIVE");
    TestFixtures.ensureActiveMember(dsl, outsider, other);

    for (long bad : new long[] {agent, suspended, outsider, 999_999_999L}) {
      call(post(ADMIN).content(body("결재선", List.of(), line(bad), null)), adminId)
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.message").value("결재선에 넣을 수 없는 사용자입니다: " + bad));
    }
    call(post(ADMIN).content(body("결재선", List.of(), line(userId), null)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.defaultLine.steps[0].userId").value(userId));
  }

  @Test
  void 일반_사용자는_관리자_API_403_구성원_API_200() throws Exception {
    call(get(ADMIN), userId).andExpect(status().isForbidden());
    call(post(ADMIN).content(body("x", List.of(), null, null)), userId)
        .andExpect(status().isForbidden());
    call(put(ADMIN + "/1").content(om.writeValueAsString(request("x", List.of(), null, 0))), userId)
        .andExpect(status().isForbidden());
    call(get(MEMBER), userId).andExpect(status().isOk());
  }

  @Test
  void AGENT_역할도_구성원_API_200() throws Exception {
    long agent = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, agent, "AGENT");
    call(get(MEMBER), agent).andExpect(status().isOk());
    call(get(ADMIN), agent).andExpect(status().isForbidden());
  }

  @Test
  void 다른_테넌트_양식은_404() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    useTenant(tenant2);
    long foreign =
        repository
            .insert(adminId, "타사 양식", "", "", List.of(), new DefaultLine(true, List.of()), true, 99)
            .id();
    useTenant(1L);

    call(get(ADMIN + "/" + foreign), adminId).andExpect(status().isNotFound());
    call(
            put(ADMIN + "/" + foreign)
                .content(om.writeValueAsString(request("가로채기", List.of(), null, 0))),
            adminId)
        .andExpect(status().isNotFound());
    call(get(MEMBER + "/" + foreign), userId).andExpect(status().isNotFound());
    for (JsonNode f : json(call(get(ADMIN), adminId))) {
      assertThat(f.get("id").asLong()).isNotEqualTo(foreign);
    }
  }

  @Test
  void 기본_양식_칸은_help_빈문자열_options_빈목록으로_나간다() throws Exception {
    JsonNode list = json(call(get(MEMBER), userId).andExpect(status().isOk()));
    int checked = 0;
    for (JsonNode form : list) {
      for (JsonNode f : form.get("fields")) {
        assertThat(f.get("help").isString()).isTrue();
        assertThat(f.get("help").asString()).isEmpty();
        assertThat(f.get("options").isArray()).isTrue();
        if (!f.get("type").asString().equals("SELECT")) {
          assertThat(f.get("options")).isEmpty();
        }
        checked++;
      }
    }
    assertThat(checked).isGreaterThan(0);
  }

  @Test
  void 없는_id에_잘못된_결재선을_보내도_404() throws Exception {
    call(
            put(ADMIN + "/999999999")
                .content(om.writeValueAsString(request("x", List.of(), line(999_999_999L), 0))),
            adminId)
        .andExpect(status().isNotFound());
  }

  @Test
  void 없는_id_404() throws Exception {
    call(get(ADMIN + "/999999999"), adminId)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("양식을 찾을 수 없습니다"));
    call(
            put(ADMIN + "/999999999")
                .content(om.writeValueAsString(request("x", List.of(), null, 0))),
            adminId)
        .andExpect(status().isNotFound());
    call(get(MEMBER + "/999999999"), userId).andExpect(status().isNotFound());
  }

  /** 리뷰 지적 1 — 결재선에 이미 있던 사람이 정지돼도 양식을 끄거나 고칠 수 있고, 새로 넣는 정지 사용자만 400. */
  @Test
  void 결재선_사용자가_정지된_뒤에도_양식을_끄고_고칠_수_있다() throws Exception {
    long approver = withMembership(TestFixtures.createHuman(dsl));
    long id =
        json(call(post(ADMIN).content(body("결재선 양식", List.of(), line(approver), null)), adminId)
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    TestFixtures.suspendMember(dsl, approver, 1L);

    Map<String, Object> off = new LinkedHashMap<>();
    off.put("name", "결재선 양식");
    off.put("version", 0);
    off.put("enabled", false);
    call(put(ADMIN + "/" + id).content(om.writeValueAsString(off)), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.enabled").value(false))
        .andExpect(jsonPath("$.defaultLine.steps[0].userId").value(approver));

    // 같은 결재선을 그대로 다시 보내도 200 — 이미 있던 사람은 다시 검사하지 않는다.
    call(
            put(ADMIN + "/" + id)
                .content(om.writeValueAsString(request("이름 고침", List.of(), line(approver), 1))),
            adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("이름 고침"));

    // 정지된 다른 사람을 새로 넣으면 400.
    long another = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.suspendMember(dsl, another, 1L);
    call(
            put(ADMIN + "/" + id)
                .content(om.writeValueAsString(request("이름 고침", List.of(), line(another), 2))),
            adminId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("결재선에 넣을 수 없는 사용자입니다: " + another));
  }

  /** 리뷰 지적 2 — PUT 에서 빠진 항목(설명·본문·칸·결재선·사용 여부·정렬)은 모두 지금 값을 유지한다. */
  @Test
  void PUT에서_빠진_항목은_지금_값을_유지한다() throws Exception {
    JsonNode builtIn = null;
    for (JsonNode f : json(call(get(ADMIN), adminId))) {
      if (f.get("fields").size() > 0) {
        builtIn = f;
        break;
      }
    }
    assertThat(builtIn).isNotNull();
    long id = builtIn.get("id").asLong();

    Map<String, Object> partial = new LinkedHashMap<>();
    partial.put("name", builtIn.get("name").asString());
    partial.put("version", builtIn.get("version").asInt());
    partial.put("enabled", false);
    JsonNode after =
        json(
            call(put(ADMIN + "/" + id).content(om.writeValueAsString(partial)), adminId)
                .andExpect(status().isOk()));

    assertThat(after.get("enabled").asBoolean()).isFalse();
    assertThat(after.get("fields")).isEqualTo(builtIn.get("fields"));
    assertThat(after.get("description")).isEqualTo(builtIn.get("description"));
    assertThat(after.get("bodyTemplate")).isEqualTo(builtIn.get("bodyTemplate"));
    assertThat(after.get("defaultLine")).isEqualTo(builtIn.get("defaultLine"));
    assertThat(after.get("sortOrder")).isEqualTo(builtIn.get("sortOrder"));
  }

  /** 리뷰 지적 3 — 결재선 단계에 userId 가 없으면 명확한 400, orgApprovers 가 빠지면 기본 true. */
  @Test
  void 결재선_userId_없으면_400_orgApprovers_빠지면_true() throws Exception {
    Map<String, Object> noUser =
        Map.of("orgApprovers", false, "steps", List.of(Map.of("kind", StepKind.APPROVAL.name())));
    call(post(ADMIN).content(body("결재선", List.of(), noUser, null)), adminId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("결재선 단계의 사용자를 선택해 주세요"));

    Map<String, Object> noOrg = Map.of("steps", List.of());
    call(post(ADMIN).content(body("결재선", List.of(), noOrg, null)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.defaultLine.orgApprovers").value(true));
  }

  /** 리뷰 지적 4 — 맨 뒤 자동 정렬값은 상한 10000 을 넘지 않는다. */
  @Test
  void 자동_정렬값은_10000을_넘지_않는다() throws Exception {
    Map<String, Object> last = request("맨 뒤", List.of(), null, null);
    last.put("sortOrder", 10000);
    call(post(ADMIN).content(om.writeValueAsString(last)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.sortOrder").value(10000));
    call(post(ADMIN).content(body("그 뒤", List.of(), null, null)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.sortOrder").value(10000));
  }

  /** 리뷰 지적 5 — SELECT 가 아닌 칸의 선택지는 버리지 않고 400. */
  @Test
  void SELECT_아닌_칸의_선택지는_400() throws Exception {
    Map<String, Object> f = field("memo", "메모", "TEXT");
    f.put("options", List.of("가"));
    call(post(ADMIN).content(body("선택지", List.of(f), null, null)), adminId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("선택지는 선택 목록(SELECT) 칸에만 둘 수 있습니다: memo"));
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────────────────────

  private Map<String, Object> field(String key, String label, String type) {
    Map<String, Object> f = new LinkedHashMap<>();
    f.put("key", key);
    f.put("label", label);
    f.put("type", type);
    f.put("required", false);
    return f;
  }

  /** 결재선 한 단계(결재)를 가진 기본 결재선 본문. */
  private Map<String, Object> line(long userId) {
    return Map.of(
        "orgApprovers",
        false,
        "steps",
        List.of(Map.of("kind", StepKind.APPROVAL.name(), "userId", userId)));
  }

  private Map<String, Object> request(
      String name, List<Map<String, Object>> fields, Map<String, Object> line, Integer version) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("name", name);
    m.put("fields", fields);
    if (line != null) m.put("defaultLine", line);
    if (version != null) m.put("version", version);
    return m;
  }

  private String body(
      String name, List<Map<String, Object>> fields, Map<String, Object> line, Integer version)
      throws Exception {
    return om.writeValueAsString(request(name, fields, line, version));
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
    TenantContext.set(1L);
    return r;
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }
}
