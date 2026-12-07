package com.workplace.issue;

import static com.workplace.support.TestFixtures.uniqueProjectKey;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2508 다른 프로젝트 차단 통합 테스트의 공용 픽스처 — 쓰기(Api)·읽기(Read) 테스트가 같은 프로젝트·사용자·이슈 구성을 쓰도록 한 곳에 둔다.
 *
 * <p>프로젝트: WP(TEAM — alice 소유, reader 멤버), SYN(TEAM — bob 소유, alice 멤버). reader 는 SYN 을 읽을 수 없다.
 * 이슈: WP-wp1·wp2, SYN-syn1. 서브클래스가 {@code @Transactional} 을 붙여 요청이 테스트 트랜잭션에 합류하고 끝나면 롤백되게 한다.
 */
abstract class CrossProjectDependencyTestBase extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired IssueService issueService;
  @Autowired IssueRepository issueRepository;

  protected long alice;
  protected long reader;
  protected long bob;
  protected String wp;
  protected long wpId;
  protected String syn;
  protected long synId;
  protected int wp1;
  protected int wp2;
  protected int syn1;

  /** 사용자 셋과 두 프로젝트·이슈 셋을 만든다 — 프로젝트 키는 공유 DB 에서 겹치지 않게 유일 키를 쓴다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = user();
    reader = user();
    bob = user();
    wp = uniqueProjectKey("XW");
    wpId = projectService.create(alice, new CreateProjectRequest(wp, "교차 WP", "x")).id();
    memberRepository.insert(wpId, reader, "MEMBER");
    syn = uniqueProjectKey("XS");
    synId = projectService.create(bob, new CreateProjectRequest(syn, "교차 SYN", "x")).id();
    memberRepository.insert(synId, alice, "MEMBER");
    wp1 = newIssue(alice, wp, "WP 첫째");
    wp2 = newIssue(alice, wp, "WP 둘째");
    syn1 = newIssue(bob, syn, "SYN 첫째");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  protected long user() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  protected int newIssue(long caller, String projectKey, String title) {
    return issueService
        .create(
            caller,
            projectKey,
            new CreateIssueRequest(title, null, null, null, null, null, null, null))
        .number();
  }

  /** 프로젝트 id + 번호로 이슈 id 를 찾는다. */
  protected long issueId(long projectId, int number) {
    return issueRepository.findByProjectAndNumber(projectId, number).orElseThrow().id();
  }

  /** caller 의 JWT 로 요청을 보낸다 — MockMvc 가 테넌트 컨텍스트를 비우므로 호출 뒤 다시 세운다. */
  protected ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
