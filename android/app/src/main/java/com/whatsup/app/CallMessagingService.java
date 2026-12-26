package com.whatsup.app;

import android.net.Uri;
import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Receives every push. Calls ring here, natively, even when the app is closed;
 * everything else goes to the push-notifications plugin as before. Replaces the
 * plugin's own service in AndroidManifest.xml.
 */
public class CallMessagingService extends MessagingService {

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        String type = data.get("type");

        if ("call".equals(type)) {
            String callId = data.get("callId");
            IncomingCall.show(this, callId, data.get("callerName"), data.get("chatId"), "video".equals(data.get("media")));
            // Tell the caller it's ringing here (shows "Ringing…" instead of "Calling…"). Push threads may block.
            if (callId != null) WhatsUpServer.post(this, "/api/calls/" + Uri.encode(callId) + "/ringing", null);
            return;
        }
        // Data-only message pushes (v1.0.6+ installs) carry a title; older-style ones go to the plugin.
        if (("message".equals(type) || "thread".equals(type)) && data.get("title") != null) {
            MessageNotification.handle(this, data);
            return;
        }
        if ("call-ended".equals(type)) {
            String callId = data.get("callId");
            boolean wasRinging = IncomingCall.cancel(this, callId);
            // Still ringing when the caller gave up means nobody here picked it up.
            if (wasRinging && "missed".equals(data.get("reason"))) {
                IncomingCall.showMissed(this, callId, data.get("callerName"), data.get("chatId"), "video".equals(data.get("media")));
            }
            return;
        }
        super.onMessageReceived(message);
    }
}
