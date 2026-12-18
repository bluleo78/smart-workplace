package com.workplace.drive.m365.dto;

import java.util.List;

/**
 * M365 라이브러리 목록 응답 — connected 는 연결된 M365 계정이 하나라도 있는지, configured 는 서버에 Microsoft 앱(Entra) 설정이
 * 있는지. configured=false 면 연결 흐름이 동작하지 않으므로 화면이 「Microsoft 365」 묶음을 숨긴다.
 */
public record M365LibrariesResponse(
    boolean configured, boolean connected, List<AccountLibraries> accounts) {}
