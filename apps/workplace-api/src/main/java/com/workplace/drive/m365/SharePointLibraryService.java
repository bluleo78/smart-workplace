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
import java.util.Optional;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Function;
import java.util.function.Supplier;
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
 * 않게(WP-2991 리뷰 후속). 팀 목록·사이트 목록 조회 실패는 실패한 쪽만 비우고 계정을 ERROR 로 알리되, 읽은 것(OneDrive·다른 쪽 목록)은
 * 남긴다(WP-3409). 토큰·응답 본문은 로그에 남기지 않는다(상태·코드만).
 *
 * <p>팀·사이트별 라이브러리 조회는 최대 {@value #MAX_PARALLEL} 개씩 나란히 한다(WP-3421) — 차례로 부르면 팀이 많은 사용자의 목록이 늦게 온다.
 * 계정·OneDrive·팀 목록·사이트 목록은 차례로 읽는다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class SharePointLibraryService {

  public static final String STATUS_OK = "OK";
  public static final String STATUS_CONSENT_REQUIRED = "CONSENT_REQUIRED";
  public static final String STATUS_ERROR = "ERROR";

  /** 팀·사이트 라이브러리를 한 번에 나란히 읽는 최대 수 — Graph 제한(429)을 부르지 않을 만큼만(WP-3421). */
  static final int MAX_PARALLEL = 4;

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
   * 한 계정의 목록 — 동의 없음은 CONSENT_REQUIRED, {@link #load} 가 거르지 못한 실패(토큰 발급 실패, 재시도 뒤에도 401 등)는 읽은 것 없는
   * ERROR 로 계정 단위에서 끊는다. Graph 401 재시도(캐시 비우고 새 토큰으로 한 번)는 {@link SharePointTokenCall} 이 맡는다.
   */
  private AccountLibraries listAccount(long userId, GraphAccountRef a) {
    try {
      return tokenCall.call(userId, a.accountId(), token -> load(token, a));
    } catch (SharePointConsentRequiredException e) {
      return new AccountLibraries(
          a.accountId(), a.emailAddress(), STATUS_CONSENT_REQUIRED, null, List.of(), List.of());
    } catch (RuntimeException e) {
      return error(a, e);
    }
  }

  /** 계정 전체 조회 실패를 로그로 남기고, 읽은 것 없는 ERROR 결과를 만든다. */
  private static AccountLibraries error(GraphAccountRef a, RuntimeException e) {
    log.warn(
        "SharePoint 목록 조회 실패: accountId={}, {}", a.accountId(), SharePointTokenCall.describe(e));
    return new AccountLibraries(
        a.accountId(), a.emailAddress(), STATUS_ERROR, null, List.of(), List.of());
  }

  /**
   * 토큰 하나로 한 계정을 읽는다. 팀 목록과 사이트 목록은 따로 읽어, 한쪽이 실패해도 내 OneDrive 와 다른 쪽을 남긴 ERROR 결과를 만든다(401 은 새
   * 토큰으로 계정 전체를 다시 읽도록 올린다).
   */
  private AccountLibraries load(String token, GraphAccountRef a) {
    Library oneDrive = oneDrive(token);
    Optional<List<TeamLibraries>> teams =
        attempt("SharePoint 팀 목록(accountId=" + a.accountId() + ")", () -> teams(token));
    Optional<List<SiteLibraries>> sites =
        attempt("SharePoint 사이트 목록(accountId=" + a.accountId() + ")", () -> sites(token));
    String status = teams.isPresent() && sites.isPresent() ? STATUS_OK : STATUS_ERROR;
    return new AccountLibraries(
        a.accountId(),
        a.emailAddress(),
        status,
        oneDrive,
        teams.orElse(List.of()),
        sites.orElse(List.of()));
  }

  /**
   * 조회 하나를 해 보고, 실패하면(Graph 오류 응답·네트워크·응답 해석 실패) 로그를 남기고 빈 값을 돌려 호출부가 그 부분만 비우게 한다. 401 만은 위로 올려
   * {@link SharePointTokenCall} 이 새 토큰으로 다시 시도하게 한다.
   *
   * @param what 로그에 남길 조회 이름
   */
  private static <T> Optional<T> attempt(String what, Supplier<T> read) {
    try {
      return Optional.ofNullable(read.get());
    } catch (MailSyncException e) {
      if (SharePointTokenCall.isUnauthorized(e)) {
        throw e;
      }
      log.warn("{} 조회 실패: {}", what, SharePointTokenCall.describe(e));
      return Optional.empty();
    }
  }

  /** 내 OneDrive 드라이브 — OneDrive 가 없거나 조회에 실패하면 null 로 두어 그 행만 숨긴다. */
  private Library oneDrive(String token) {
    return attempt(
            "OneDrive",
            () -> {
              JsonNode d = graph.get(token, "/me/drive?$select=id,name,webUrl", JsonNode.class);
              return d == null || d.path("id").asString("").isEmpty() ? null : toLibrary(d);
            })
        .orElse(null);
  }

  /** 가입한 Teams 팀과 각 팀의 라이브러리. 팀 목록 자체가 403/404 면 빈 목록(사이트 조회는 계속한다). */
  private List<TeamLibraries> teams(String token) {
    try {
      return inParallel(
          pagedValues(token, "/me/joinedTeams?$select=id,displayName"),
          t -> {
            String id = t.path("id").asString("");
            return new TeamLibraries(
                id,
                t.path("displayName").asString(""),
                libraries(
                    token, "/groups/" + GraphPager.enc(id) + "/drives?$select=id,name,webUrl"));
          });
    } catch (GraphHttpException e) {
      if (!skippable(e)) {
        throw e;
      }
      log.warn("SharePoint 팀 목록 조회 건너뜀: status={}", e.status());
      return List.of();
    }
  }

  /** 팔로우한 사이트와 각 사이트의 라이브러리. 사이트 목록 자체가 403/404 면 빈 목록(팀 조회와 따로 실패한다). */
  private List<SiteLibraries> sites(String token) {
    try {
      return inParallel(
          pagedValues(token, "/me/followedSites?$select=id,displayName,webUrl"),
          s -> {
            String id = s.path("id").asString("");
            return new SiteLibraries(
                id,
                s.path("displayName").asString(""),
                s.path("webUrl").asString(""),
                libraries(
                    token, "/sites/" + GraphPager.enc(id) + "/drives?$select=id,name,webUrl"));
          });
    } catch (GraphHttpException e) {
      if (!skippable(e)) {
        throw e;
      }
      log.warn("SharePoint 사이트 목록 조회 건너뜀: status={}", e.status());
      return List.of();
    }
  }

  /**
   * 항목마다 {@code work} 를 최대 {@link #MAX_PARALLEL} 개씩 나란히 실행해 {@code items} 순서대로 모은다(WP-3421).
   *
   * <p>풀은 호출마다 연다 — 멈춘 조회도 {@link GraphApiClient} 의 읽기 제한 시간까지는 자리를 차지하므로, 공용 풀이면 그동안 다른 사용자의 조회까지
   * 막는다. {@code close()} 가 돌던 호출을 끝까지 기다리므로 401 재시도가 옛 토큰 호출과 겹치지 않는다. 결과를 순서대로 모으다 실패를 만나면 그때까지
   * 시작하지 않은 항목을 취소하고 원래 예외를 그대로 던진다(호출부와 {@link SharePointTokenCall} 이 형을 보고 판단한다). {@code work} 는
   * 다른 스레드에서 돌므로 DB·테넌트 문맥을 쓰지 않는다.
   */
  private static <T, R> List<R> inParallel(List<T> items, Function<T, R> work) {
    if (items.size() <= 1) {
      return items.stream().map(work).toList();
    }
    try (ExecutorService pool =
        Executors.newFixedThreadPool(MAX_PARALLEL, Thread.ofVirtual().factory())) {
      List<Future<R>> futures =
          items.stream().map(item -> pool.submit(() -> work.apply(item))).toList();
      try {
        List<R> out = new ArrayList<>(futures.size());
        for (Future<R> f : futures) {
          out.add(f.get());
        }
        return out;
      } catch (ExecutionException e) {
        if (e.getCause() instanceof Error error) {
          throw error;
        }
        // work 는 Function 이라 검사 예외를 던지지 못한다
        throw (RuntimeException) e.getCause();
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new MailSyncException("SharePoint 라이브러리 조회가 중단됨", e);
      } finally {
        // 도중에 나가면 아직 시작하지 않은 항목을 취소한다(모두 끝났으면 아무 일도 없다)
        futures.forEach(f -> f.cancel(false));
      }
    }
  }

  /** 라이브러리 목록 — 실패하면 그 항목만 빈 목록으로 둔다(전체 실패 방지). */
  private List<Library> libraries(String token, String url) {
    return attempt(
            "SharePoint 라이브러리",
            () ->
                pagedValues(token, url).stream().map(SharePointLibraryService::toLibrary).toList())
        .orElse(List.of());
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
