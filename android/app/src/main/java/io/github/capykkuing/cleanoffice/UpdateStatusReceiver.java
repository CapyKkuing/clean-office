package io.github.capykkuing.cleanoffice;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import androidx.core.content.IntentCompat;

/**
 * 설치(PackageInstaller 세션) 결과를 받는 곳. 매니페스트에 exported="false" 로 등록하고,
 * 결과 PendingIntent 는 이 클래스를 직접 가리키는 명시적 인텐트로 만든다 (AppUpdatePlugin.install).
 *   - 안드로이드 14(API 34)+: 변경 가능(MUTABLE) PendingIntent 에 암시적 인텐트를 넣으면 예외
 *   - commit() 은 target 35+ 에서 변경 불가(IMMUTABLE) PendingIntent 를 거부 (시스템이 결과 값을 채워 넣어야 함)
 * 근거: developer.android.com/reference/android/app/PendingIntent (FLAG_ALLOW_UNSAFE_IMPLICIT_INTENT),
 *       developer.android.com/reference/android/content/pm/PackageInstaller.Session#commit
 */
public class UpdateStatusReceiver extends BroadcastReceiver {
    static final String ACTION = "io.github.capykkuing.cleanoffice.UPDATE_STATUS";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, Integer.MIN_VALUE);
        String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Intent confirm = null;
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // androidx 의 IntentCompat: 안드로이드 13 의 형식 지정 getParcelableExtra 오류를 피해 버전별로 알맞게 꺼냄
            confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent.class);
        }
        AppUpdatePlugin.onInstallStatus(context.getApplicationContext(), status, message, confirm);
    }
}
