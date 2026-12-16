package com.workplace.user.outbound;

/**
 * 구성원이 「내 정보」에서 이름·이메일을 실제로 바꿨다는 도메인 이벤트(WP-2898). 연락처 목록은 구성원을 이름순으로 보여 주므로 개명·이메일 변경은 열린 목록의
 * 순서·내용을 바꾼다 — user 모듈이 contacts 를 직접 import 하지 않고 알리기 위한 public 계약이다.
 *
 * <p>발행은 저장({@code userRepository.update}) <b>뒤</b>, 같은 트랜잭션이다. 정규화한 이름·이메일이 이전 값과 달라진 때만 낸다(공백만
 * 다르거나 같은 값 재저장이면 내지 않는다). 받는 쪽은 동기 {@code @EventListener} 로 받아 실시간 변경 알림을 낸다(AFTER_COMMIT 발송).
 *
 * @param tenantId 변경이 일어난 워크스페이스
 * @param userId 프로필이 바뀐 구성원 id
 */
public record MemberProfileChanged(long tenantId, long userId) {}
