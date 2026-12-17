package com.workplace.mail.dto;

import java.util.List;

/**
 * WP-2981 대화 묶음 목록의 대표 행에 붙는 대화 요약. 수·참여자·안 읽음은 같은 계정의 대화 전체(휴지통·스팸 제외)에서, folderMessageIds 는 지금
 * 메일함에 든 그 대화의 메일(필터 없이, 최신순)에서 센다 — 웹이 펼침 API 를 부르지 않고도 묶음 행을 그리고 대화 단위로 옮기기·지우기를 하게 한다.
 *
 * @param messageCount 대화의 메일 수(모든 메일함, 휴지통·스팸 제외, 앱 발송본의 서버 사본 제외)
 * @param participants 보낸 사람 목록 — 오래된 순, 주소(대소문자 무시) 중복 제거
 * @param unread 대화에 안 읽은 메일이 하나라도 있는지
 * @param folderMessageIds 지금 메일함에 든 이 대화의 메일 id(최신순, 최대 200)
 * @param folderMessageTruncated folderMessageIds 가 상한에서 잘렸는지
 */
public record MailConversationInfo(
    int messageCount,
    List<Participant> participants,
    boolean unread,
    List<Long> folderMessageIds,
    boolean folderMessageTruncated) {

  /**
   * 대화 참여자(보낸 사람) 한 명.
   *
   * @param address 보낸 사람 주소(처음 나온 표기 그대로)
   * @param name 보낸 사람 표시 이름(처음 나온 것, 없으면 null)
   * @param me 내가 보낸 메일인지 — 보낸편지함 범위의 메일이거나 주소가 계정 주소와 같음
   */
  public record Participant(String address, String name, boolean me) {}
}
