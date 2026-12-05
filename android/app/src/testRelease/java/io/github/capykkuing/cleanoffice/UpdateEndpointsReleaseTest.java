package io.github.capykkuing.cleanoffice;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** 릴리스 빌드의 UpdateEndpoints: 시험 서버 경로가 결코 켜지지 않음 (testReleaseUnitTest 에서만 실행) */
public class UpdateEndpointsReleaseTest {
    private static final String LOCAL = "http://127.0.0.1:8787/CapyKkuing/clean-office/releases/download/v0.3.7/CleanOffice.apk";

    @Test
    public void 시험_서버_주소_없음() {
        assertNull(UpdateEndpoints.testOrigin(null));
        assertEquals(UpdateUrls.API_LATEST, UpdateEndpoints.apiUrl(null));
    }

    @Test
    public void 로컬_주소는_내려받기_거부() {
        assertFalse(UpdateEndpoints.isAllowedStart(null, LOCAL));
        assertFalse(UpdateEndpoints.isAllowedHop(null, LOCAL));
        assertFalse(UpdateEndpoints.isAllowedApi(null, "http://127.0.0.1:8787/repos/CapyKkuing/clean-office/releases/latest"));
    }
}
