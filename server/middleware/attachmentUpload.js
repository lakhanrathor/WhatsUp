const multer = require("multer");

/** Kept in step with MAX_ATTACHMENT_BYTES on the client, plus a little headroom. */
const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

/**
 * Chat attachments, buffered in memory just long enough to hand off to
 * Cloudinary.
 *
 * This can't reuse the profile-picture uploader's `CloudinaryStorage`: an
 * end-to-end encrypted attachment arrives as opaque ciphertext, and Cloudinary
 * has to store those bytes verbatim rather than try to decode them as an image
 * or transcode them as a video. Re-encoding would change the bytes, and AES-GCM
 * refuses to decrypt if even one of them moves. The route picks the right
 * `resource_type` per upload — see chatRoutes.js.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES },
});

/**
 * Multer reports a rejected upload by calling back with an error instead of
 * throwing, so it can't be dropped straight into a route: the error would fall
 * through to Express's default HTML error page, which the client can't parse.
 */
function uploadSingleAttachment(req, res, next) {
  upload.single("file")(req, res, (error) => {
    if (!error) return next();

    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        message: `That file is too large — the limit is ${Math.round(
          MAX_ATTACHMENT_BYTES / (1024 * 1024)
        )}MB.`,
      });
    }
    return res
      .status(400)
      .json({ message: error.message || "Couldn't read that upload." });
  });
}

module.exports = { uploadSingleAttachment, MAX_ATTACHMENT_BYTES };
