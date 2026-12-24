package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.AccountLibraries;
import com.workplace.drive.m365.dto.Library;
import com.workplace.drive.m365.dto.M365LibrariesResponse;
import com.workplace.drive.m365.dto.SiteLibraries;
import com.workplace.drive.m365.dto.TeamLibraries;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.exception.SharePointConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository.GraphAccountRef;
import com.workplace.mail.service.SharePointTokenService;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * 호출자의 Microsoft 위임 토큰으로 내 OneDrive(WP-3354)와 Teams 팀·팔로우 사이트의 SharePoint 문서 라이브러리를 읽기 전용으로
 * 나열한다(WP-2991).
 *
 * <p>계정마다 따로 처리해 한 계정의 동의 없음·오류가 다른 계정 결과를 막지 않는다. 팀·사이트 하나의 라이브러리 조회 실패(403/404 뿐 아니라 429·5xx·네트워크
 * 오류도)와 내 OneDrive 조회 실패는 그 항목만 비워 두고 계정은 OK 로 계속한다 — 팀이 많은 사용자에서 한 팀의 일시 장애로 모은 목록 전체가 사라지지
 * 않게(WP-2991 리뷰 후속). 토큰·응답 본문은 로그에 남기지 않는다(상태·코드만).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class SharePointLibraryService {

  public static final String STATUS_OK = "OK";
  public static final String STATUS_CONSENT_REQUIRED = "CONSENT_REQUIRED";
  public static final String STATUS_ERROR = "ERROR";

  private final SharePointTokenService tokens;
  private final SharePointTokenCall tokenCall;
  private final GraphApiClient graph;

  /** 본인의 M365 계정별 OneDrive·팀·사이트·라이브러리 목록. 계정이 없으면 connected=false, 앱 설정이 없으면 configured=false. */
  public M365LibrariesResponse list(long userId) {
    List<GraphAccountRef> accounts = tokens.listAccounts(userId);
    List<AccountLibraries> result = new ArrayList<>();
    for (GraphAccountRef a : accounts) {
      result.add(listAccount(userId, a));
    }
    return new M365LibrariesResponse(tokens.isConfigured(), !accounts.isEmpty(), result);
  }

  /**
   * 한 계정의 목록 — 동의 없음은 CONSENT_REQUIRED, 그 밖의 실패는 ERROR 로 계정 단위에서 끊는다. Graph 401 재시도(캐시 비우고 새 토큰으로 한
   * 번)는 {@link SharePointTokenCall} 이 맡는다.
   */
  private AccountLibraries listAccount(long userId, GraphAccountRef a) {
    try {
      return tokenCall.call(userId, a.accountId(), token -> load(token, a));
    } catch (SharePointConsentRequiredException e) {
      return new AccountLibraries(
          a.accountId(), a.emailAddress(), STATUS_CONSENT_REQUIRED, null, List.of(), List.of());
    } catch (RuntimeException e) {
      return error(a, null, e);
    }
  }

  /**
   * 토큰 하나로 한 계정을 읽는다. 팀·사이트 목록이 실패해도 먼저 읽은 내 OneDrive 는 ERROR 결과에 남겨 열 수 있게 한다(401 은 새 토큰으로 다시
   * 시도하도록 올린다).
   */
  private AccountLibraries load(String token, GraphAccountRef a) {
    Library oneDrive = oneDrive(token);
    try {
      return new AccountLibraries(
          a.accountId(), a.emailAddress(), STATUS_OK, oneDrive, teams(token), sites(token));
    } catch (MailSyncException e) {
      if (SharePointTokenCall.isUnauthorized(e)) {
        throw e;
      }
      return error(a, oneDrive, e);
    }
  }

  /** 조회 실패를 로그로 남기고 ERROR 결과를 만든다 — oneDrive 는 실패 전에 읽은 것(없으면 null). */
  private static AccountLibraries error(GraphAccountRef a, Library oneDrive, RuntimeException e) {
    log.warn(
        "SharePoint 목록 조회 실패: accountId={}, {}", a.accountId(), SharePointTokenCall.describe(e));
    return new AccountLibraries(
        a.accountId(), a.emailAddress(), STATUS_ERROR, oneDrive, List.of(), List.of());
  }

  /**
   * 내 OneDrive 드라이브 — OneDrive 가 없거나 조회에 실패하면 null 로 두어 그 행만 숨긴다. 401 만은 위로 올려 {@link
   * SharePointTokenCall} 이 새 토큰으로 다시 시도하게 한다.
   */
  private Library oneDrive(String token) {
    try {
      JsonNode d = graph.get(token, "/me/drive?$select=id,name,webUrl", JsonNode.class);
      return d == null || d.path("id").asString("").isEmpty() ? null : toLibrary(d);
    } catch (MailSyncException e) {
      if (SharePointTokenCall.isUnauthorized(e)) {
        throw e;
      }
      log.warn("OneDrive 조회 건너뜀: {}", SharePointTokenCall.describe(e));
      return null;
    }
  }

  /** 가입한 Teams 팀과 각 팀의 라이브러리. 팀 목록 자체가 403/404 면 빈 목록(사이트 조회는 계속한다). */
  private List<TeamLibraries> teams(String token) {
    List<TeamLibraries> out = new ArrayList<>();
    try {
      for (JsonNode t : pagedValues(token, "/me/joinedTeams?$select=id,displayName")) {
        String id = t.path("id").asString("");
        out.add(
            new TeamLibraries(
                id,
                t.path("displayName").asString(""),
                libraries(
                    token, "/groups/" + GraphPager.enc(id) + "/drives?$select=id,name,webUrl")));
      }
    } catch (GraphHttpException e) {
      if (!skippable(e)) {
        throw e;
      }
      log.warn("SharePoint 팀 목록 조회 건너뜀: status={}", e.status());
      return List.of();
    }
    return out;
  }

  /** 팔로우한 사이트와 각 사이트의 라이브러리. 사이트 목록 자체가 403/404 면 빈 목록(팀 조회와 따로 실패한다). */
  private List<SiteLibraries> sites(String token) {
    List<SiteLibraries> out = new ArrayList<>();
    try {
      for (JsonNode s : pagedValues(token, "/me/followedSites?$select=id,displayName,webUrl")) {
        String id = s.path("id").asString("");
        out.add(
            new SiteLibraries(
                id,
                s.path("displayName").asString(""),
                s.path("webUrl").asString(""),
                libraries(
                    token, "/sites/" + GraphPager.enc(id) + "/drives?$select=id,name,webUrl")));
      }
    } catch (GraphHttpException e) {
      if (!skippable(e)) {
        throw e;
      }
      log.warn("SharePoint 사이트 목록 조회 건너뜀: status={}", e.status());
      return List.of();
    }
    return out;
  }

  /**
   * 라이브러리 목록 — 실패하면 그 항목만 빈 목록으로 둔다(전체 실패 방지). 401 만은 위로 올려 {@link SharePointTokenCall} 이 새 토큰으로 다시
   * 시도하게 한다.
   */
  private List<Library> libraries(String token, String url) {
    try {
      List<Library> out = new ArrayList<>();
      for (JsonNode d : pagedValues(token, url)) {
        out.add(toLibrary(d));
      }
      return out;
    } catch (MailSyncException e) {
      // Graph 오류 응답(GraphHttpException)·네트워크·응답 해석 실패 모두 그 항목만 비운다 — 401 만 재시도로 올린다
      if (SharePointTokenCall.isUnauthorized(e)) {
        throw e;
      }
      log.warn("SharePoint 라이브러리 조회 건너뜀: {}", SharePointTokenCall.describe(e));
      return List.of();
    }
  }

  /** Graph drive → DTO. */
  private static Library toLibrary(JsonNode d) {
    return new Library(
        d.path("id").asString(""), d.path("name").asString(""), d.path("webUrl").asString(""));
  }

  /** 건너뛰어도 되는 Graph 오류(권한 없음·없음). */
  private static boolean skippable(GraphHttpException e) {
    return e.status() == 403 || e.status() == 404;
  }

  /** 목록의 value 를 nextLink 를 따라 모은다(상한·Graph 주소 검증은 {@link GraphPager}). 잘림 여부는 쓰지 않는다. */
  private List<JsonNode> pagedValues(String token, String url) {
    return GraphPager.collect(graph, token, url, GraphPager.MAX_ITEMS).values();
  }
}
