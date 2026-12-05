import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";

const MAX_OUTPUT = 512; // longest side of the exported image
const MIN_FRAME = 48; // smallest crop frame, in on-screen pixels
const STAGE_PAD = 10;

/**
 * Gallery-style crop: the whole picture stays put and you move and resize a crop
 * frame over it — drag inside to reposition, drag a corner to resize both sides,
 * drag an edge to stretch just that side. Rotation is in 90° steps for photos
 * that came off the camera sideways.
 *
 * Only the framed region is exported, and only that is uploaded.
 */
/** Load a Blob into an <img>; resolves { image, url } (the caller revokes url). */
function loadBlobImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("decode failed"));
    };
    image.src = url;
  });
}

/**
 * A picked photo, ready to crop. Tries the browser's own decoder, then
 * createImageBitmap re-encoded as JPEG (copes with some files <img> refuses),
 * and otherwise explains what went wrong in words a person can act on.
 */
async function loadPickedImage(file) {
  if (!file.size) {
    throw new Error(
      "This photo isn't on your phone yet (it may be saved only in the cloud). Open it in your gallery first, then try again."
    );
  }
  try {
    return await loadBlobImage(file);
  } catch {
    /* try the next way */
  }
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (jpeg) return await loadBlobImage(jpeg);
    } catch {
      /* fall through to the explanation */
    }
  }
  const heic = /hei[cf]/i.test(file.type) || /\.(heic|heif)$/i.test(file.name || "");
  throw new Error(
    heic
      ? "HEIC photos can't be used yet. Pick a JPG or PNG, or set your camera to save \"JPG\" / \"Most compatible\"."
      : `That file couldn't be read as an image (${file.type || "unknown type"}). Try a JPG or PNG photo.`
  );
}

export default function ImageCropModal({ open, file, onClose, onConfirm, busy }) {
  const stageRef = useRef(null);
  const imageRef = useRef(null);
  const dragRef = useRef(null);

  const [source, setSource] = useState(null);
  const [natural, setNatural] = useState(null); // { w, h }
  const [rotation, setRotation] = useState(0); // 0 | 90 | 180 | 270
  const [aspect, setAspect] = useState("square"); // "square" | "free"
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [frame, setFrame] = useState(null); // { x, y, w, h } in stage pixels
  const [error, setError] = useState("");

  /* ---- load the picked file ---- */
  useEffect(() => {
    if (!open || !file) return undefined;

    setError("");
    setRotation(0);
    setAspect("square");
    setFrame(null);

    let cancelled = false;
    let url = null;
    loadPickedImage(file)
      .then((loaded) => {
        url = loaded.url;
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        imageRef.current = loaded.image;
        setNatural({ w: loaded.image.naturalWidth, h: loaded.image.naturalHeight });
        setSource(url);
      })
      .catch((problem) => {
        if (!cancelled) setError(problem.message);
      });

    return () => {
      cancelled = true;
      /* Clear the <img> before revoking: leaving it pointed at a dead blob URL
         makes the browser log a failed request when reopening the cropper. */
      setSource(null);
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, file]);

  /* ---- measure the stage so geometry is in real pixels ---- */
  useEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const node = stageRef.current;
      if (node) setStage({ w: node.clientWidth, h: node.clientHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, source]);

  /** Dimensions after rotation — 90° and 270° swap width and height. */
  const rotated = useMemo(() => {
    if (!natural) return null;
    const swap = rotation === 90 || rotation === 270;
    return { w: swap ? natural.h : natural.w, h: swap ? natural.w : natural.h };
  }, [natural, rotation]);

  /** Where the whole picture sits inside the stage, letterboxed to fit. */
  const fit = useMemo(() => {
    if (!rotated || !stage.w || !stage.h) return null;
    const scale = Math.min(
      (stage.w - STAGE_PAD * 2) / rotated.w,
      (stage.h - STAGE_PAD * 2) / rotated.h
    );
    const w = rotated.w * scale;
    const h = rotated.h * scale;
    return { left: (stage.w - w) / 2, top: (stage.h - h) / 2, w, h, scale };
  }, [rotated, stage]);

  /* Read through a ref so Reset always uses the ratio that's selected *now*,
     even if the aspect was changed in the same tick. */
  const aspectRef = useRef(aspect);
  aspectRef.current = aspect;

  /** Start with the largest centred frame the ratio allows. */
  const resetFrame = useCallback(
    (mode = aspectRef.current) => {
      if (!fit) return;
      let w = fit.w;
      let h = fit.h;
      if (mode === "square") {
        const side = Math.min(fit.w, fit.h);
        w = side;
        h = side;
      }
      setFrame({ x: fit.left + (fit.w - w) / 2, y: fit.top + (fit.h - h) / 2, w, h });
    },
    [fit]
  );

  useEffect(() => {
    if (fit && !frame) resetFrame();
  }, [fit, frame, resetFrame]);

  /* Re-fit the frame whenever the picture is rotated. */
  useEffect(() => {
    if (fit) resetFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rotation]);

  const clampFrame = useCallback(
    (next) => {
      if (!fit) return next;
      const w = Math.max(MIN_FRAME, Math.min(next.w, fit.w));
      const h = Math.max(MIN_FRAME, Math.min(next.h, fit.h));
      return {
        w,
        h,
        x: Math.min(fit.left + fit.w - w, Math.max(fit.left, next.x)),
        y: Math.min(fit.top + fit.h - h, Math.max(fit.top, next.y)),
      };
    },
    [fit]
  );

  /* ---- moving and resizing ---- */
  const onPointerDown = (event, handle) => {
    if (!frame) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      handle,
      startX: event.clientX,
      startY: event.clientY,
      from: { ...frame },
    };
  };

  const onPointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag || !fit) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const from = drag.from;
    const square = aspect === "square";

    if (drag.handle === "move") {
      setFrame(clampFrame({ ...from, x: from.x + dx, y: from.y + dy }));
      return;
    }

    const right = from.x + from.w;
    const bottom = from.y + from.h;
    let next = { ...from };

    const pullsLeft = drag.handle.includes("w");
    const pullsRight = drag.handle.includes("e");
    const pullsTop = drag.handle.includes("n");
    const pullsBottom = drag.handle.includes("s");

    if (pullsRight) next.w = from.w + dx;
    if (pullsLeft) {
      next.w = from.w - dx;
      next.x = from.x + dx;
    }
    if (pullsBottom) next.h = from.h + dy;
    if (pullsTop) {
      next.h = from.h - dy;
      next.y = from.y + dy;
    }

    if (square) {
      /* Corners follow the larger movement; edges drive both sides equally. */
      const side = Math.max(MIN_FRAME, pullsLeft || pullsRight ? next.w : next.h);
      next.w = side;
      next.h = side;
      if (pullsLeft) next.x = right - side;
      if (pullsTop) next.y = bottom - side;
      // An edge handle on a locked square grows from the opposite side.
      if (!pullsLeft && !pullsRight) next.x = from.x;
      if (!pullsTop && !pullsBottom) next.y = from.y;
    }

    /* Never let a side invert when dragged past the opposite edge. */
    if (next.w < MIN_FRAME) {
      next.w = MIN_FRAME;
      if (pullsLeft) next.x = right - MIN_FRAME;
    }
    if (next.h < MIN_FRAME) {
      next.h = MIN_FRAME;
      if (pullsTop) next.y = bottom - MIN_FRAME;
    }

    setFrame(clampFrame(next));
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const changeAspect = (mode) => {
    setAspect(mode);
    if (mode === "square" && frame) {
      const side = Math.min(frame.w, frame.h);
      setFrame(clampFrame({ ...frame, w: side, h: side }));
    }
  };

  const rotate = (degrees) => setRotation((current) => (current + degrees + 360) % 360);

  /* ---- export just the framed region ---- */
  const confirm = async () => {
    const image = imageRef.current;
    if (!image || !fit || !frame || !rotated) return;

    /* Draw the picture once at its rotated orientation, then cut the frame out
       of it — far simpler than composing rotation and cropping in one pass. */
    const upright = document.createElement("canvas");
    upright.width = rotated.w;
    upright.height = rotated.h;
    const uctx = upright.getContext("2d");
    uctx.translate(rotated.w / 2, rotated.h / 2);
    uctx.rotate((rotation * Math.PI) / 180);
    uctx.drawImage(image, -natural.w / 2, -natural.h / 2);

    // Frame position in source pixels.
    const sx = (frame.x - fit.left) / fit.scale;
    const sy = (frame.y - fit.top) / fit.scale;
    const sw = frame.w / fit.scale;
    const sh = frame.h / fit.scale;

    const scale = Math.min(1, MAX_OUTPUT / Math.max(sw, sh));
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sw * scale));
    out.height = Math.max(1, Math.round(sh * scale));

    const ctx = out.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(upright, sx, sy, sw, sh, 0, 0, out.width, out.height);

    const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
    if (!blob) {
      setError("The image couldn't be prepared. Try a different file.");
      return;
    }

    const name = (file?.name || "avatar").replace(/\.[^.]+$/, "");
    onConfirm(new File([blob], `${name}.png`, { type: "image/png" }));
  };

  const unrotatedFit = fit
    ? {
        w: rotation === 90 || rotation === 270 ? fit.h : fit.w,
        h: rotation === 90 || rotation === 270 ? fit.w : fit.h,
      }
    : null;

  const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Adjust your photo"
      desc="Drag the frame to move it, or pull an edge or corner to resize."
      icon="crop"
      width="460px"
      closeOnBackdrop={!busy}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={confirm}
            disabled={busy || !source || !frame}
          >
            {busy ? <span className="spinner" /> : <Icon name="check" size={16} />}
            {busy ? "Uploading…" : "Save photo"}
          </button>
        </>
      }
    >
      {error && (
        <div className="auth__error" style={{ marginBottom: 0 }}>
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="cropper">
        <div
          className="cropper__stage"
          ref={stageRef}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {source && unrotatedFit && (
            <img
              src={source}
              alt=""
              className="cropper__img"
              draggable="false"
              style={{
                width: unrotatedFit.w,
                height: unrotatedFit.h,
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
              }}
            />
          )}

          {frame && (
            <div
              className="cropper__frame"
              style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
              onPointerDown={(event) => onPointerDown(event, "move")}
            >
              {/* Rule-of-thirds guides, as in a phone's crop tool. */}
              <span className="cropper__grid" aria-hidden="true" />

              {/* What the round avatar will actually show: a circle inscribed
                  in the frame's shorter side, which CSS alone can't express. */}
              <span
                className="cropper__circle"
                aria-hidden="true"
                style={{
                  width: Math.min(frame.w, frame.h),
                  height: Math.min(frame.w, frame.h),
                }}
              />

              {HANDLES.map((handle) => (
                <span
                  key={handle}
                  className={`cropper__handle cropper__handle--${handle}`}
                  onPointerDown={(event) => onPointerDown(event, handle)}
                  role="presentation"
                />
              ))}
            </div>
          )}
        </div>

        <div className="cropper__toolbar">
          <div className="seg">
            <button
              type="button"
              className={`seg__btn ${aspect === "square" ? "seg__btn--active" : ""}`}
              onClick={() => changeAspect("square")}
            >
              Square
            </button>
            <button
              type="button"
              className={`seg__btn ${aspect === "free" ? "seg__btn--active" : ""}`}
              onClick={() => changeAspect("free")}
            >
              Free
            </button>
          </div>

          <div className="cropper__tools">
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={() => rotate(-90)}
              aria-label="Rotate left"
              title="Rotate left"
            >
              <Icon name="rotateLeft" size={16} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={() => rotate(90)}
              aria-label="Rotate right"
              title="Rotate right"
            >
              <Icon name="rotateRight" size={16} />
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => resetFrame()}
            >
              Reset
            </button>
          </div>
        </div>

        <p className="cropper__hint">
          {aspect === "square"
            ? "The circle shows what your avatar will display."
            : "Free crop — your avatar shows the middle of it, in a circle."}
        </p>
      </div>
    </Modal>
  );
}
