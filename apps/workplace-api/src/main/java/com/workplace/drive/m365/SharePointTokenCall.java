package com.workplace.drive.m365;

import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.service.SharePointTokenService;
import java.util.function.Function;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * SharePoint 토큰으로 Graph 를 부르되 401 이면 캐시를 비우고 새 토큰으로 한 번만 다시 시도하는 공용 호출기(WP-2991). 만료 직전 토큰 같은 일시
 * 거부를 흡수하려는 것이며, 폴더 탐색·라이브러리 목록 서비스가 같은 규칙을 쓴다.
 */
@Component
@RequiredArgsConstructor
class SharePointTokenCall {

  private final SharePointTokenService tokens;

  /** 토큰 거부(Graph 401)인지 — 이 호출기가 새 토큰으로 다시 시도할 오류라, 건너뛰는 쪽에서도 삼키지 않고 올린다. */
  static boolean isUnauthorized(RuntimeException e) {
    return e instanceof GraphHttpException g && g.status() == 401;
  }

  /** 로그용 실패 요약 — Graph 오류 응답이면 상태 코드, 그 밖(네트워크·해석 실패)이면 예외 이름. 본문·토큰은 담지 않는다. */
  static String describe(RuntimeException e) {
    return e instanceof GraphHttpException g
        ? "status=" + g.status()
        : "cause=" + e.getClass().getSimpleName();
  }

  /**
   * 토큰을 받아 {@code action} 을 실행한다. 401 이면 캐시를 비우고 새 토큰으로 딱 한 번 더 실행하며, 두 번째 401 도 호출부에 던진다(다시 시도하지
   * 않는다). 그 밖의 오류와 토큰 획득 실패(동의 없음 등)는 그대로 전파한다.
   */
  <T> T call(long userId, long accountId, Function<String, T> action) {
    try {
      return action.apply(tokens.getAccessToken(userId, accountId));
    } catch (GraphHttpException e) {
      if (e.status() != 401) {
        throw e;
      }
      // 토큰이 거부됐으면 캐시를 비우고 새 토큰으로 한 번 더
      tokens.evict(accountId);
    }
    try {
      return action.apply(tokens.getAccessToken(userId, accountId));
    } catch (GraphHttpException e) {
      if (e.status() == 401) {
        tokens.evict(accountId);
      }
      throw e;
    }
  }
}
