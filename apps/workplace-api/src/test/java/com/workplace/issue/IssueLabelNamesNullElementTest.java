package com.workplace.issue;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 만들기·가져오기·메일 승격 요청의 labelNames 에 null 원소가 들면 라벨 엔드포인트와 같은 Bean Validation 400(errors 맵에
 * labelNames[i] 키)이어야 한다(WP-2663). labelNames 자체가 null·빈 목록인 요청은 예전처럼 성공해야 한다.
 */
@Transactional
class IssueLabelNamesNullElementTest extends IssueImportTestSupport {

  @BeforeEach
  void setUp() {
    seedProject("LN", "라벨 이름");
  }

  /** 소유자로 인증해 이슈 만들기를 부른다. 처리가 테넌트 문맥을 지우므로 앞뒤로 다시 심는다. */
  private ResultActions createAs(Map<String, Object> body) throws Exception {
    TenantContext.set(1L);
    var auth =
        new UsernamePasswordAuthenticationToken(
            owner, "n/a", List.of(new SimpleGrantedAuthority("issue:write")));
    ResultActions r =
        mvc.perform(
            post("/api/v1/projects/" + key + "/issues")
                .with(authentication(auth))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    TenantContext.set(1L);
    return r;
  }

  @Test
  void create_with_null_label_name_is_400() throws Exception {
    createAs(Map.of("title", "t", "labelNames", Arrays.asList((String) null)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors['labelNames[0]']").exists());
  }

  @Test
  void create_with_null_second_label_name_is_400() throws Exception {
    createAs(Map.of("title", "t", "labelNames", Arrays.asList("ok", null)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors['labelNames[1]']").exists());
  }

  @Test
  void create_without_label_names_still_succeeds() throws Exception {
    createAs(Map.of("title", "t")).andExpect(status().isOk());
    createAs(Map.of("title", "t2", "labelNames", List.of())).andExpect(status().isOk());
  }

  @Test
  void import_with_null_label_name_is_400() throws Exception {
    Map<String, Object> body = body("가져오기");
    body.put("labelNames", Arrays.asList((String) null));
    importAs(admin, body)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors['labelNames[0]']").exists());
  }

  /**
   * 메일 승격 요청(PromoteToIssueRequest)도 labelNames null 원소를 400 으로 거절한다. 검증은 서비스보다 앞서므로 존재하지 않는 메일 id
   * 로 보내도 404 가 아니라 400 이 와야 한다.
   */
  @Test
  void promote_mail_with_null_label_name_is_400() throws Exception {
    TenantContext.set(1L);
    var auth =
        new UsernamePasswordAuthenticationToken(
            owner, "n/a", List.of(new SimpleGrantedAuthority("issue:write")));
    Map<String, Object> body = new HashMap<>();
    body.put("projectKey", key);
    body.put("title", "t");
    body.put("labelNames", Arrays.asList((String) null));
    mvc.perform(
            post("/api/v1/mail/messages/999999999/issue")
                .with(authentication(auth))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors['labelNames[0]']").exists());
    TenantContext.set(1L);
  }
}
