package com.whatsup.app;

import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.languageid.LanguageIdentifier;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Translate and read aloud (v1.0.12+), entirely on the phone.
 *
 * Messages are end-to-end encrypted, so their text must never be sent anywhere to
 * be translated. Google ML Kit runs the translation and language detection
 * on-device: the only network use is a one-time download of each language's model
 * (about 30 MB). Reading aloud uses Android's own text-to-speech engine.
 */
@CapacitorPlugin(name = "Language")
public class LanguagePlugin extends Plugin {

    private static final int MAX_CHARS = 5000; // a message is at most a few thousand characters

    private LanguageIdentifier identifier;
    private final Map<String, Translator> translators = new HashMap<>();
    private TextToSpeech tts;
    private boolean ttsReady = false;

    /** The language a text is written in: a code like "hi", or "und" when unsure. */
    @PluginMethod
    public void identify(PluginCall call) {
        String text = call.getString("text", "");
        if (text.isEmpty()) {
            call.resolve(result("language", "und"));
            return;
        }
        if (identifier == null) identifier = LanguageIdentification.getClient();
        identifier
            .identifyLanguage(clip(text))
            .addOnSuccessListener(code -> call.resolve(result("language", code)))
            .addOnFailureListener(error -> call.resolve(result("language", "und")));
    }

    /** Downloads what translating into `language` needs, so the first message isn't slow. */
    @PluginMethod
    public void prepare(PluginCall call) {
        String to = TranslateLanguage.fromLanguageTag(call.getString("language", ""));
        if (to == null) {
            call.reject("This language isn't supported.");
            return;
        }
        // English is the go-between for every pair, so readying en -> target covers it.
        String from = to.equals(TranslateLanguage.ENGLISH) ? TranslateLanguage.HINDI : TranslateLanguage.ENGLISH;
        translatorFor(from, to)
            .downloadModelIfNeeded(new DownloadConditions.Builder().build())
            .addOnSuccessListener(unused -> call.resolve())
            .addOnFailureListener(error -> call.reject("Couldn't download the language. Check your internet."));
    }

    @PluginMethod
    public void translate(PluginCall call) {
        String text = call.getString("text", "");
        String from = TranslateLanguage.fromLanguageTag(call.getString("from", ""));
        String to = TranslateLanguage.fromLanguageTag(call.getString("to", ""));
        if (text.isEmpty() || from == null || to == null) {
            call.reject("This language isn't supported.");
            return;
        }
        if (from.equals(to)) {
            call.resolve(result("text", text));
            return;
        }
        Translator translator = translatorFor(from, to);
        translator
            .downloadModelIfNeeded(new DownloadConditions.Builder().build())
            .onSuccessTask(unused -> translator.translate(clip(text)))
            .addOnSuccessListener(translated -> call.resolve(result("text", translated)))
            .addOnFailureListener(error -> call.reject("Couldn't translate this message."));
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        String language = call.getString("language", "");
        if (text.isEmpty()) {
            call.resolve();
            return;
        }
        withTts(() -> {
            if (!language.isEmpty() && !"und".equals(language)) {
                int ok = tts.setLanguage(Locale.forLanguageTag(language));
                if (ok == TextToSpeech.LANG_MISSING_DATA || ok == TextToSpeech.LANG_NOT_SUPPORTED) {
                    call.reject("Your phone has no voice for this language. Add it in Settings > Text-to-speech.");
                    return;
                }
            }
            tts.speak(clip(text), TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString());
            call.resolve();
        }, call);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (tts != null) tts.stop();
        call.resolve();
    }

    private Translator translatorFor(String from, String to) {
        String key = from + ">" + to;
        Translator translator = translators.get(key);
        if (translator == null) {
            translator = Translation.getClient(
                new TranslatorOptions.Builder().setSourceLanguage(from).setTargetLanguage(to).build()
            );
            translators.put(key, translator);
        }
        return translator;
    }

    private void withTts(Runnable action, PluginCall call) {
        if (tts != null && ttsReady) {
            action.run();
            return;
        }
        if (tts != null) {
            call.reject("The voice is still starting. Try again in a moment.");
            return;
        }
        tts = new TextToSpeech(getContext(), status -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) action.run();
            else call.reject("Your phone's text-to-speech isn't available.");
        });
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onDone(String id) {}
            @Override public void onError(String id) {}
        });
    }

    private static String clip(String text) {
        return text.length() > MAX_CHARS ? text.substring(0, MAX_CHARS) : text;
    }

    private static JSObject result(String key, String value) {
        JSObject out = new JSObject();
        out.put(key, value);
        return out;
    }

    @Override
    protected void handleOnDestroy() {
        if (identifier != null) identifier.close();
        for (Translator translator : translators.values()) translator.close();
        translators.clear();
        if (tts != null) tts.shutdown();
        super.handleOnDestroy();
    }
}
