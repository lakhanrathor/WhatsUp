package com.whatsup.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CallActionsPlugin.class);
        registerPlugin(FilesPlugin.class);
        registerPlugin(GoogleSignInPlugin.class);
        registerPlugin(LanguagePlugin.class);
        registerPlugin(GeofencePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        handleCallIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallIntent(intent);
    }

    /** Opened from the incoming-call notification: show over the lock screen and pass the action on. */
    private void handleCallIntent(Intent intent) {
        if (intent == null || intent.getStringExtra(IncomingCall.EXTRA_ACTION) == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        if ("answer".equals(intent.getStringExtra(IncomingCall.EXTRA_ACTION))) {
            String callId = intent.getStringExtra(IncomingCall.EXTRA_CALL_ID);
            IncomingCall.markHandled(callId);
            IncomingCall.cancel(this, callId);
        }
        CallActionsPlugin.handleIntent(intent);
    }
}
