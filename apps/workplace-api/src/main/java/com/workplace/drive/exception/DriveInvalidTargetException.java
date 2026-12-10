package com.workplace.drive.exception;

/**
 * 대상이 부적절 — 폴더 자신·하위(서브트리)로의 이동/복사, 공유 대상·만료일·비밀번호, 일괄 선택 개수 초과 같은 잘못된 대상.
 *
 * <p>다른 공간의 폴더는 여기가 아니라 {@link DriveFolderNotFoundException}(404)로 거절한다 — 없는 id 와 응답이 갈리면 다른 사람 공간의
 * 폴더 존재가 드러나기 때문이다(WP-2644). 일괄 삭제·ZIP 의 항목 검사는 WP-2627 이 같은 기준으로 옮긴다.
 *
 * <p>메시지는 호출부에서 사용자 노출용 한국어 문자열을 직접 전달한다(#594: 영문 개발자 메시지가 토스트에 그대로 노출되던 문제 정정).
 */
public class DriveInvalidTargetException extends RuntimeException {
  public DriveInvalidTargetException(String message) {
    super(message);
  }
}
