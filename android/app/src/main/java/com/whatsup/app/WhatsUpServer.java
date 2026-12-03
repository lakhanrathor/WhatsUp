package com.whatsup.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Calls the app's server from native code while the app may be closed, with the
 * login the web app stored through CallActionsPlugin.setAuth. Blocking: call it
 * off the main thread (FirebaseMessagingService and goAsync() threads are fine).
 */
final class WhatsUpServer {

    private WhatsUpServer() {}

    /** POST a JSON body to `path` (e.g. "/api/chat/delivered"). Returns false if not signed in or it failed. */
    static boolean post(Context context, String path, String json) {
        SharedPreferences prefs = context.getSharedPreferences(CallActionsPlugin.PREFS, Context.MODE_PRIVATE);
        String token = prefs.getString(CallActionsPlugin.PREF_TOKEN, null);
        String origin = prefs.getString(CallActionsPlugin.PREF_ORIGIN, null);
        if (token == null || origin == null) return false;

        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(origin + path).openConnection();
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setDoOutput(true);
            try (OutputStream out = connection.getOutputStream()) {
                out.write((json == null ? "{}" : json).getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            return status >= 200 && status < 300;
        } catch (Exception ignored) {
            return false; // offline or the server is asleep
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
