package com.whatsup.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

/**
 * "Decline" on the ringing notification. Stops the ringing and tells the server,
 * so the caller hears "declined" at once, without opening the app. If the app has
 * no stored login (or the phone is offline) the caller's ring times out instead.
 */
public class CallDeclineReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String callId = intent.getStringExtra(IncomingCall.EXTRA_CALL_ID);
        IncomingCall.markHandled(callId);
        IncomingCall.cancel(context, callId);
        if (callId == null) return;

        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                WhatsUpServer.post(context, "/api/calls/" + Uri.encode(callId) + "/decline", null);
            } finally {
                pending.finish();
            }
        }).start();
    }
}
