package com.workplace.drive.m365.dto;

import java.util.List;

/** 팔로우한 SharePoint 사이트 한 개와 그 문서 라이브러리들. 권한이 없으면 libraries 는 빈 목록. */
public record SiteLibraries(String id, String name, String webUrl, List<Library> libraries) {}
