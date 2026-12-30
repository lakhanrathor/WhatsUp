/**
 * Inline icon set — no icon-font CDN, so icons never flash or fail offline.
 * All glyphs share a 24x24 box and inherit `currentColor`.
 */

const paths = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.6 16.6 4.4 4.4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  compose: (
    <>
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H12" />
      <path d="M20 12.5v1A2.5 2.5 0 0 1 17.5 16H9.8L5 20.2a.5.5 0 0 1-1-.36V6.5" />
      <path d="M17 3.5v6M14 6.5h6" />
    </>
  ),
  bubble: (
    <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H9.8L5 20.2a.5.5 0 0 1-1-.36Z" />
  ),
  bubbles: (
    <>
      <path d="M8 13.5H6.8L3.5 16.4a.4.4 0 0 1-.7-.3V5.5A2.5 2.5 0 0 1 5.3 3h8.4A2.5 2.5 0 0 1 16 5.5" />
      <path d="M10.3 8h8.4A2.5 2.5 0 0 1 21 10.5v10.6a.4.4 0 0 1-.7.3L17 18.5h-6.7a2.5 2.5 0 0 1-2.5-2.5v-5.5A2.5 2.5 0 0 1 10.3 8Z" />
    </>
  ),
  users: (
    <>
      <path d="M16 20.5v-1.8a4 4 0 0 0-4-4H6.5a4 4 0 0 0-4 4v1.8" />
      <circle cx="9.25" cy="7.5" r="3.4" />
      <path d="M21.5 20.5v-1.8a4 4 0 0 0-3-3.87" />
      <path d="M16.2 4.3a3.4 3.4 0 0 1 0 6.4" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  userPlus: (
    <>
      <path d="M14.5 20.5v-1.8a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1.8" />
      <circle cx="8.25" cy="7.5" r="3.4" />
      <path d="M18.5 8v6M21.5 11h-6" />
    </>
  ),
  userMinus: (
    <>
      <path d="M14.5 20.5v-1.8a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1.8" />
      <circle cx="8.25" cy="7.5" r="3.4" />
      <path d="M21.5 11h-6" />
    </>
  ),
  settings: (
    <>
      <path d="M20 7h-8.5M8 7H4" />
      <path d="M20 17h-4M12.5 17H4" />
      <circle cx="9.5" cy="7" r="2.6" />
      <circle cx="14" cy="17" r="2.6" />
    </>
  ),
  more: (
    <>
      <circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  phone: (
    <path d="M15.8 21A13.8 13.8 0 0 1 3 8.2V6a2 2 0 0 1 2-2h2.2a1 1 0 0 1 1 .78l.75 3.2a1 1 0 0 1-.28.94L7.4 10.3a11.2 11.2 0 0 0 6.3 6.3l1.38-1.27a1 1 0 0 1 .94-.28l3.2.75a1 1 0 0 1 .78 1V19a2 2 0 0 1-2 2Z" />
  ),
  video: (
    <>
      <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
      <path d="M15.5 11.2 21 8v8l-5.5-3.2Z" />
    </>
  ),
  videoOff: (
    <>
      <path d="M15.5 13.5V8.5a2.5 2.5 0 0 0-2.5-2.5H9M5 6a2.5 2.5 0 0 0-2.5 2.5v7A2.5 2.5 0 0 0 5 18h8a2.5 2.5 0 0 0 2.3-1.5" />
      <path d="M15.5 11.2 21 8v8l-3.2-1.9" />
      <path d="m3 3 18 18" />
    </>
  ),
  switchCamera: (
    <>
      <path d="M3.5 8.5A2 2 0 0 1 5.5 6.5h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
      <path d="M9 12.5a3 3 0 0 1 5.2-2M15 12.5a3 3 0 0 1-5.2 2" />
      <path d="M14.5 8.5v2h-2M9.5 16.5v-2h2" />
    </>
  ),
  arrowLeft: <path d="M19.5 12H5M11.5 18.5 5 12l6.5-6.5" />,
  arrowDown: <path d="M12 4.5v15M18.5 13 12 19.5 5.5 13" />,
  chevronRight: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  chevronDown: <path d="m5.5 9 6.5 6.5L18.5 9" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  check: <path d="M20 6.5 9.5 17 4 11.5" />,
  checkCheck: (
    <>
      <path d="M17.5 6.5 7.6 16.4 3.5 12.3" />
      <path d="M22 9.5 13.4 18l-1.6-1.6" />
    </>
  ),
  trash: (
    <>
      <path d="M3.5 6.5h17" />
      <path d="M9 6.5V4.8A1.3 1.3 0 0 1 10.3 3.5h3.4A1.3 1.3 0 0 1 15 4.8v1.7" />
      <path d="M18.5 6.5l-.9 12.7a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8L5.5 6.5" />
      <path d="M10.5 11v5.5M13.5 11v5.5" />
    </>
  ),
  pencil: (
    <>
      <path d="M12.5 20.5H21" />
      <path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7.6 18.4l-4.1 1.1 1.1-4.1Z" />
    </>
  ),
  logOut: (
    <>
      <path d="M9.5 20.5H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h3.5" />
      <path d="m16 16.5 4.5-4.5L16 7.5" />
      <path d="M20.5 12H9" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.8 4.8l1.6 1.6M17.6 17.6l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.8 19.2l1.6-1.6M17.6 6.4l1.6-1.6" />
    </>
  ),
  moon: <path d="M20.8 13.3A8.6 8.6 0 1 1 10.7 3.2a6.9 6.9 0 0 0 10.1 10.1Z" />,
  /* The 📍 emoji itself (in colour), as chosen for Nearby. */
  nearby: (
    <text x="12" y="12" textAnchor="middle" dominantBaseline="central" fontSize="19" stroke="none" fill="currentColor">
      📍
    </text>
  ),
  camera: (
    <>
      <path d="M21.5 19a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2.8l1.5-2.5h6.4L16.7 7h2.8a2 2 0 0 1 2 2Z" />
      <circle cx="12" cy="13.5" r="3.4" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10.5" rx="2.2" />
      <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
      <path d="M12 14.8v2.4" />
    </>
  ),
  shieldLock: (
    <>
      <path d="M12 21.5s7.5-3.6 7.5-9.4V5.4L12 2.6 4.5 5.4v6.7c0 5.8 7.5 9.4 7.5 9.4Z" />
      <path d="M12 10v4" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M10.7 5.1A9.6 9.6 0 0 1 12 5c6.5 0 9.5 7 9.5 7a17 17 0 0 1-2 3" />
      <path d="M6.4 6.6A16.4 16.4 0 0 0 2.5 12S5.5 19 12 19a9.4 9.4 0 0 0 4.7-1.2" />
      <path d="M14.1 14.1a3 3 0 1 1-4.2-4.2" />
      <path d="m3 3 18 18" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S5.5 5 12 5s9.5 7 9.5 7-3 7-9.5 7-9.5-7-9.5-7Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.2V12l3.4 2" />
    </>
  ),
  heart: <path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20Z" />,
  paw: (
    <>
      <circle cx="6.5" cy="10" r="1.8" />
      <circle cx="10" cy="5.8" r="1.8" />
      <circle cx="14" cy="5.8" r="1.8" />
      <circle cx="17.5" cy="10" r="1.8" />
      <path d="M12 12c-2.6 0-5 3.2-5 5.5 0 1.5 1.2 2.3 2.6 2 1-.2 1.6-.5 2.4-.5s1.4.3 2.4.5c1.4.3 2.6-.5 2.6-2 0-2.3-2.4-5.5-5-5.5Z" />
    </>
  ),
  coffee: (
    <>
      <path d="M4.5 9h11v5.5a4.5 4.5 0 0 1-4.5 4.5H9a4.5 4.5 0 0 1-4.5-4.5V9Z" />
      <path d="M15.5 10.5h1.2a2.3 2.3 0 0 1 0 4.6h-1.5M8 3.5v2.5M11.5 3.5v2.5" />
    </>
  ),
  plane: <path d="M10.2 13.8 4 11.6l1.4-1.4 6.6.6 4.2-4.2a1.9 1.9 0 0 1 2.7 2.7L14.7 13.5l.6 6.6-1.4 1.4-2.2-6.2-3.2 3.2.2 2-1.1 1.1-1.3-2.9-2.9-1.3 1.1-1.1 2 .2 3.4-3.4Z" />,
  clockFilled: (
    <>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity=".18" />
      <path d="M12 7.2V12l3.4 2" />
      <circle cx="12" cy="12" r="8.5" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2.2" />
      <path d="M8 3v4M16 3v4M3.5 10.5h17" />
    </>
  ),
  send: (
    <>
      <path d="M21.5 3 2.8 9.9a.6.6 0 0 0 .05 1.13l7.4 2.72 2.72 7.4a.6.6 0 0 0 1.13.05Z" />
      <path d="M21.5 3l-11.25 11.25" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 16.5v-5M12 8h.01" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5M12 16.2h.01" />
    </>
  ),
  bell: (
    <>
      <path d="M18.5 8.5a6.5 6.5 0 0 0-13 0c0 6.5-2.5 8.5-2.5 8.5h18s-2.5-2-2.5-8.5" />
      <path d="M13.8 20.5a2.1 2.1 0 0 1-3.6 0" />
    </>
  ),
  crown: <path d="M3 7.5l4.2 3.6L12 4l4.8 7.1L21 7.5 19 19H5Z" />,
  sparkle: (
    <>
      <path d="M12 3.5l1.7 4.4 4.4 1.7-4.4 1.7L12 15.7l-1.7-4.4L5.9 9.6l4.4-1.7Z" />
      <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" />
    </>
  ),
  mail: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="m3.5 7.5 8.5 5.6 8.5-5.6" />
    </>
  ),
  atSign: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v4.8a2.7 2.7 0 0 0 5.4 0V12a9.4 9.4 0 1 0-3.7 7.5" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15.5" r="4" />
      <path d="m10.9 12.6 8.6-8.6M17.5 6l2.5 2.5M14.8 8.7l2.5 2.5" />
    </>
  ),
  reply: (
    <>
      <path d="M9 8.5 3.5 13 9 17.5" />
      <path d="M3.5 13h9.5a7 7 0 0 1 7 7v.5" />
    </>
  ),
  forward: (
    <>
      <path d="M15 8.5 20.5 13 15 17.5" />
      <path d="M20.5 13H11a7 7 0 0 0-7 7v.5" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5" />
    </>
  ),
  crop: (
    <>
      <path d="M6.5 2.5v15h15" />
      <path d="M2.5 6.5h15v15" />
    </>
  ),
  rotateLeft: (
    <>
      <path d="M3.5 8.5h6.5a6 6 0 1 1 0 12H7" />
      <path d="M3.5 8.5 7.5 4.5M3.5 8.5l4 4" />
    </>
  ),
  rotateRight: (
    <>
      <path d="M20.5 8.5H14a6 6 0 1 0 0 12h3" />
      <path d="m20.5 8.5-4-4M20.5 8.5l-4 4" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.6 16.6 4.4 4.4M11 8v6M8 11h6" />
    </>
  ),
  wifiOff: (
    <>
      <path d="m3 3 18 18" />
      <path d="M8.6 15.4a4.8 4.8 0 0 1 6.8 0" />
      <path d="M5 11.9a9.7 9.7 0 0 1 3.2-2.1M18.9 11.8a9.6 9.6 0 0 0-4.5-2.4" />
      <path d="M1.8 8.5a14.6 14.6 0 0 1 5-3.2M22.2 8.5a14.6 14.6 0 0 0-9.9-3.7" />
      <path d="M12 19.5h.01" />
    </>
  ),
  ban: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 18 12-12" />
    </>
  ),
  paperclip: (
    <path d="M20 11.5l-8.4 8.4a4.6 4.6 0 0 1-6.5-6.5l8.1-8.1a3 3 0 0 1 4.3 4.3l-8.1 8.1a1.5 1.5 0 0 1-2.1-2.1l7.4-7.4" />
  ),
  image: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <circle cx="8.75" cy="10" r="1.75" />
      <path d="M3.5 17.5l4.6-4.6a2 2 0 0 1 2.8 0l3.3 3.3M14 14.2l1.6-1.6a2 2 0 0 1 2.8 0l2.1 2.1" />
    </>
  ),
  film: (
    <>
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
      <path d="M8 4.5v15M16 4.5v15M2.5 12h19M2.5 8.25h5.5M2.5 15.75h5.5M16 8.25h5.5M16 15.75h5.5" />
    </>
  ),
  fileText: (
    <>
      <path d="M13.5 2.5H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M13.5 2.5V8H19" />
      <path d="M8.75 12.5h6.5M8.75 16h6.5" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.5v11.5" />
      <path d="M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  play: <path d="M8 5.2 19 12 8 18.8Z" />,
  pause: <path d="M8 5v14M16 5v14" />,
  volume: (
    <>
      <path d="M4 9.5v5h3.5L12 19V5L7.5 9.5Z" />
      <path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />
    </>
  ),
  skipBack: (
    <>
      <path d="M18 5.5v13L8.5 12Z" />
      <path d="M6 5.5v13" />
    </>
  ),
  skipForward: (
    <>
      <path d="M6 5.5v13l9.5-6.5Z" />
      <path d="M18 5.5v13" />
    </>
  ),
  music: (
    <>
      <path d="M9 18V5.5l11-2V16" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="16" r="2.5" />
    </>
  ),
  phoneOff: (
    <>
      <path d="M15.8 21A13.8 13.8 0 0 1 3 8.2V6a2 2 0 0 1 2-2h2.2a1 1 0 0 1 1 .78l.75 3.2a1 1 0 0 1-.28.94L7.4 10.3a11.2 11.2 0 0 0 3.1 4.2" />
      <path d="M13.2 16.4a11 11 0 0 0 .5.2l1.38-1.27a1 1 0 0 1 .94-.28l3.2.75a1 1 0 0 1 .78 1V19a2 2 0 0 1-2 2" />
      <path d="m3 3 18 18" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5v4M8.5 21.5h7" />
    </>
  ),
  micOff: (
    <>
      <path d="M15 5.4V5.5a3 3 0 0 0-6 0v5a3 3 0 0 0 .5 1.65" />
      <path d="M18.5 11a6.5 6.5 0 0 1-9.9 5.56M5.5 11a6.5 6.5 0 0 0 3 5.5" />
      <path d="M12 17.5v4M8.5 21.5h7" />
      <path d="m3 3 18 18" />
    </>
  ),
  smile: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 14.2a4.4 4.4 0 0 0 7 0" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </>
  ),
  /* Video chat: a screen with a "live" dot. */
  live: (
    <>
      <rect x="3" y="5" width="18" height="13" rx="3" />
      <circle cx="12" cy="11.5" r="2.5" />
      <path d="M8 21h8" />
    </>
  ),
  cameraFlip: (
    <>
      <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H8l1.5-2h5L16 6h1.5A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5Z" />
      <path d="M9 12.5a3 3 0 0 1 5.2-2M15 12.5a3 3 0 0 1-5.2 2" />
      <path d="M14.5 8.8v1.8h-1.8M9.5 16.2v-1.8h1.8" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6.5 10h.01M9.5 10h.01M12.5 10h.01M15.5 10h.01M17.5 10h.01M8 14h8" />
    </>
  ),
  backspace: (
    <>
      <path d="M9 5h10.5A2.5 2.5 0 0 1 22 7.5v9a2.5 2.5 0 0 1-2.5 2.5H9l-6.5-7Z" />
      <path d="m17 9.5-5 5M12 9.5l5 5" />
    </>
  ),
  /* A dog-eared square: the universal "sticker" shape. */
  sticker: (
    <>
      <path d="M14.5 3.5H6.5a2.5 2.5 0 0 0-2.5 2.5v12a2.5 2.5 0 0 0 2.5 2.5h5.4L20 12.4V9Z" />
      <path d="M13.5 20.4V15a2 2 0 0 1 2-2h4.8" />
      <path d="M9 9.5h.01M13 9.5h.01" />
    </>
  ),
};

export const iconNames = Object.keys(paths);

export default function Icon({ name, size = 18, strokeWidth = 1.75, className, ...rest }) {
  const glyph = paths[name];
  if (!glyph) return null;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {glyph}
    </svg>
  );
}
