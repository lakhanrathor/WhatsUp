package com.whatsup.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/**
 * "Decline" on the ringing notification. Stops the ringing and tells the server,
 * so the caller hears "declined" at once, without opening the app. Uses the login
 * the app stored through CallActionsPlugin.setAuth.
 */
public class CallDeclineReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String callId = intent.getStringExtra(IncomingCall.EXTRA_CALL_ID);
        IncomingCall.markHandled(callId);
        IncomingCall.cancel(context, callId);

        SharedPreferences prefs = context.getSharedPreferences(CallActionsPlugin.PREFS, Context.MODE_PRIVATE);
        String token = prefs.getString(CallActionsPlugin.PREF_TOKEN, null);
        String origin = prefs.getString(CallActionsPlugin.PREF_ORIGIN, null);
        if (callId == null || token == null || origin == null) return; // caller then hears "no answer"

        PendingResult pending = goAsync();
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(origin + "/api/calls/" + URLEncoder.encode(callId, "UTF-8") + "/decline");
                connection = (HttpURLConnection) url.openConnection();
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Authorization", "Bearer " + token);
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.getResponseCode();
            } catch (Exception ignored) {
                // Offline or server asleep: the caller's ring times out instead.
            } finally {
                if (connection != null) connection.disconnect();
                pending.finish();
            }
        }).start();
    }
}
