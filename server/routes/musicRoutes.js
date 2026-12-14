const express = require("express");

const requireAuth = require("../middleware/auth");

const router = express.Router();

/**
 * Song search, through YouTube's official Data API. The key stays here; the
 * app only ever talks to us. Search words are never logged or stored.
 *
 * The free quota allows about 100 searches a day for everyone together, so
 * answers are cached and each account is limited.
 */
const CACHE_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map(); // normalized query -> { at, songs }

const PER_USER_PER_MIN = 10;
const recent = new Map(); // userId -> timestamps in the last minute

function allowed(userId) {
  const now = Date.now();
  const times = (recent.get(userId) || []).filter((t) => now - t < 60 * 1000);
  if (times.length >= PER_USER_PER_MIN) return false;
  times.push(now);
  recent.set(userId, times);
  return true;
}

/** YouTube titles arrive HTML-escaped ("Tom &amp; Jerry"). */
const unescape = (text = "") =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

router.get("/search", requireAuth, async (req, res) => {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return res.status(503).json({ message: "Music isn't set up on this server yet." });

  const q = typeof req.query.q === "string" ? req.query.q.trim().replace(/\s+/g, " ") : "";
  if (!q || q.length > 100) return res.status(400).json({ message: "Type a song or artist." });

  const norm = q.toLowerCase();
  const hit = cache.get(norm);
  if (hit && Date.now() - hit.at < CACHE_MS) return res.json(hit.songs);

  if (!allowed(String(req.userId))) {
    return res.status(429).json({ message: "Too many searches. Try again in a minute." });
  }

  try {
    const params = new URLSearchParams({
      part: "snippet",
      type: "video",
      videoCategoryId: "10", // Music
      videoEmbeddable: "true",
      maxResults: "15",
      q,
      key,
    });
    const response = await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      // 403 is almost always the daily quota running out.
      console.warn("Music search failed:", response.status);
      return res.status(503).json({
        message:
          response.status === 403
            ? "Music search has reached today's limit. Try again tomorrow."
            : "Music search isn't working right now.",
      });
    }
    const data = await response.json();
    const songs = (data.items || [])
      .filter((item) => /^[\w-]{11}$/.test(item.id?.videoId || ""))
      .map((item) => ({
        id: item.id.videoId,
        title: unescape(item.snippet?.title),
        channel: unescape(item.snippet?.channelTitle),
      }));

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(norm, { at: Date.now(), songs });
    return res.json(songs);
  } catch (error) {
    console.warn("Music search failed:", error.name);
    return res.status(503).json({ message: "Music search isn't working right now." });
  }
});

module.exports = router;
