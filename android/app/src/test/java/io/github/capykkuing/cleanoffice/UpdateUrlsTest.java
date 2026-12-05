package io.github.capykkuing.cleanoffice;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** 앱 안 업데이트가 접속해도 되는 주소 검사 (안드로이드 없이 PC 에서 실행) */
public class UpdateUrlsTest {
    private static final String OK = "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice-0.3.6.apk";

    @Test
    public void 시작주소는_이_저장소의_릴리스_APK만() {
        assertTrue(UpdateUrls.isAllowedStart(OK));
        assertTrue(UpdateUrls.isAllowedStart("https://github.com/CapyKkuing/clean-office/releases/download/v0.3.10/CleanOffice.apk"));
        String[] bad = {
            "http://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://github.com.evil.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://evilgithub.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://github.com/other/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://github.com/CapyKkuing/clean-office/releases/latest/download/CleanOffice.apk",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/../../../x.apk",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/a/b.apk",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk?x=1",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk#x",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/Clean%2fOffice.apk",
            "https://user:pw@github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://github.com:8443/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk",
            "https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.zip",
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/x",
            "file:///sdcard/CleanOffice.apk", "content://x/CleanOffice.apk", "javascript:alert(1)", "", null,
        };
        for (String u : bad) assertFalse(u, UpdateUrls.isAllowedStart(u));
    }

    @Test
    public void 리디렉션은_깃허브_파일호스트_https만() {
        assertTrue(UpdateUrls.isAllowedHop("https://release-assets.githubusercontent.com/github-production-release-asset/1434590165/8c08?sp=r&sig=abc"));
        assertTrue(UpdateUrls.isAllowedHop("https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/x?X-Amz=1"));
        assertTrue(UpdateUrls.isAllowedHop(OK));
        String[] bad = {
            "http://release-assets.githubusercontent.com/x",
            "https://evil.githubusercontent.com/x",
            "https://raw.githubusercontent.com/CapyKkuing/clean-office/main/x.apk",
            "https://release-assets.githubusercontent.com.evil.com/x",
            "https://user@release-assets.githubusercontent.com/x",
            "https://release-assets.githubusercontent.com:444/x",
            "https://example.com/CleanOffice.apk",
            "http://192.168.0.10:8787/CleanOffice.apk",
        };
        for (String u : bad) assertFalse(u, UpdateUrls.isAllowedHop(u));
    }

    @Test
    public void 버전확인은_정해진_API_주소_하나() {
        assertTrue(UpdateUrls.isAllowedApi("https://api.github.com/repos/CapyKkuing/clean-office/releases/latest"));
        assertFalse(UpdateUrls.isAllowedApi("http://api.github.com/repos/CapyKkuing/clean-office/releases/latest"));
        assertFalse(UpdateUrls.isAllowedApi("https://api.github.com/repos/CapyKkuing/clean-office/releases"));
        assertFalse(UpdateUrls.isAllowedApi(null));
    }

    // 2026-12-04 github.com 이 실제로 돌려준 Location 머리글 (서명값 sig·jwt 등은 같은 길이의 가짜 글자로 바꿈, %XX 이스케이프는 유지).
    // 플러그인과 똑같이 new URI(지금 주소).resolve(Location) 으로 다음 주소를 만든 뒤 검사
    private static final String REAL_LOCATION = "https://release-assets.githubusercontent.com/github-production-release-asset/1434590165/8c085dfd-6844-47d3-b59c-c122f467f1c4?sp=r&sv=2018-11-09&sr=b&spr=https&se=2026-12-04T15%3A38%3A27Z&rscd=attachment%3B+filename%3DCleanOffice-0.3.5.apk&rsct=application%2Fvnd.android.package-archive&skoid=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx&sktid=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx&skt=2026-12-04T14%3A38%3A19Z&ske=2026-12-04T15%3A38%3A27Z&sks=b&skv=2018-11-09&sig=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx%3D&jwt=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx-x&response-content-disposition=attachment%3B%20filename%3DCleanOffice-0.3.5.apk&response-content-type=application%2Fvnd.android.package-archive";

    @Test
    public void 실제_리디렉션_주소_통과() throws Exception {
        String next = new java.net.URI(OK).resolve(REAL_LOCATION).toString();
        assertTrue(next.length() > 500);
        assertTrue(UpdateUrls.isAllowedHop(next));
        // 상대 주소 Location 도 같은 규칙 (github.com 안의 다른 경로는 거부)
        assertFalse(UpdateUrls.isAllowedHop(new java.net.URI(OK).resolve("/evil/x.apk").toString()));
        assertTrue(UpdateUrls.isAllowedHop(new java.net.URI("https://github.com/CapyKkuing/clean-office/releases/latest/download/CleanOffice.apk")
            .resolve("/CapyKkuing/clean-office/releases/download/v0.3.5/CleanOffice.apk").toString()));
    }
}
