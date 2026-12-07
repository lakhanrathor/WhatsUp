# WhatsNew

Selective-visibility messaging: group chat where the sender chooses who can see
each message, branch restricted messages into private threads, schedule messages
for later, and control who is allowed to post.

React (Vite) front end + Express / Socket.IO / MongoDB back end.

## Requirements

- Node.js 18+
- A MongoDB instance (local or Atlas)

## Setup

```bash
npm install
```

Create a `.env` in the project root:

```ini
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/whatsup
JWT_SECRET=change-me

# Optional — only needed for profile-photo uploads
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
```

## Running

**Development** (Vite dev server with HMR + API server together):

```bash
npm run dev
```

Open http://localhost:5173. Vite proxies `/api` and the Socket.IO websocket to
the Node server on port 5000.

**Production** (build the client, then serve everything from Express):

```bash
npm run serve      # vite build + node server/server.js
```

Open http://localhost:5000. `npm start` skips the build and serves the existing
`dist/`.

## Features

| Feature | Where |
| --- | --- |
| Email/password auth, 7-day JWT | `/login`, `/signup` |
| Direct chats, created lazily on first message | Sidebar → **New chat** |
| Group chats | Sidebar → **New group** |
| **Selective visibility** — restrict one message to "only these people" or "everyone except" | Composer → lock button |
| **Private threads** — continue a restricted message with just its audience | Restricted bubble → **Continue privately** |
| **Scheduled messages** — queue, reschedule, cancel | Composer → clock button |
| **Messaging permissions** — everyone / admins only / selected members / everyone except | Group info → Messaging permissions |
| Group admin: rename, add/remove members, delete group, leave group | Group info |
| Live delivery, typing indicators, sent/delivered/read receipts, presence | Socket.IO |
| Unread counts, search and filters, per-user chat removal | Sidebar |
| Multi-select delete for messages and chats | Right-click (desktop) / long-press (mobile) |
| Profile photos (Cloudinary) | Sidebar avatar |
| Light/dark theme, desktop notifications | Settings |

Restricted messages are enforced **cryptographically**: a member who isn't in
the audience holds no decryption key for the message and never receives its
ciphertext over the API or the websocket. See below.

## End-to-end encryption

**Status: complete.** Direct chats, groups, selectively-visible messages,
private threads and scheduled messages are all end-to-end encrypted. The server
stores ciphertext and never holds a key.

### Scheme

Per-message ECIES envelopes:

- **Identity key** — one ECDH P-256 keypair per user. The public key is stored
  openly (other members need it to address messages). The private key is sealed
  with an AES-256-GCM key derived from the user's password via PBKDF2-SHA-256
  (310,000 iterations) and only the *sealed* blob reaches the server.
- **Message** — a fresh AES-256-GCM content key encrypts the text, then that
  content key is wrapped once per recipient using a KEK from
  `ECDH(ephemeral sender key, recipient public key)` → HKDF-SHA-256. Each wrap
  is one "envelope".

The envelope list **is** the audience, so selective visibility becomes
cryptographically enforced rather than server-enforced: an excluded member has
no envelope and cannot decrypt. A member added later has no envelopes for older
messages, which already matches how this app treats group history.

P-256 is used because it is the only ECDH curve WebCrypto supports in every
current browser. Encryption needs a secure context — HTTPS in production
(localhost is fine for development). Where it isn't available, the app degrades
to unencrypted operation instead of failing.

### What users see

- A standing notice at the top of every conversation: *"Messages in this chat are
  end-to-end encrypted. Only the people in this conversation can read them — not
  even the server can."* It is a button, and opens the encryption dialog.
- The notice **tells the truth per conversation**. If a participant has no key
  yet it says so, names them, and explains that encryption switches on by itself
  once they sign in. The header lock disappears in that state too, so the UI
  never claims protection the messages don't have.
- A **security code** for direct chats — six groups of five digits derived from
  both public keys. Both people see the same code, so reading it aloud confirms
  nobody swapped a key. Groups list each member's key fingerprint instead, which
  matches what that member sees in their own Settings.
- Reachable from the notice, the conversation menu (**Encryption**), and group
  info (**Privacy → Encryption**).

See [src/components/chat/EncryptionNotice.jsx](src/components/chat/EncryptionNotice.jsx)
and [src/components/modals/EncryptionInfoModal.jsx](src/components/modals/EncryptionInfoModal.jsx).

### Login credentials never carry the password

The password must not reach the server, or the server could repeat the
key-unwrapping derivation and read everything. So the browser derives two
independent values from it:

```
authSecret = PBKDF2(password, "whatsup/auth/v1" || authSalt)   → sent, bcrypt'd server-side
wrapKey    = PBKDF2(password, keySalt)                         → never leaves the browser
```

`POST /api/auth/salt` hands out the salt before sign-in (returning a
deterministic decoy for unknown addresses, so it can't be used to enumerate
accounts). Accounts created before this send their password one final time, with
a freshly derived credential attached; the server swaps them over the moment the
password verifies — and never on a failed attempt.

Because the server only ever stores `bcrypt(PBKDF2(password))`, a stolen
database is *harder* to attack than it was before.

### What Phase 1 does

- Generates an identity at signup; accounts created earlier get one on their
  next sign-in (`PUT /api/auth/keys`, which refuses to overwrite an existing
  key so messages can never be orphaned).
- Returns the sealed bundle at login so **any** device can unwrap it with the
  password — no key export/import ceremony.
- Keeps the unwrapped private key non-extractable in IndexedDB, so a reload
  doesn't prompt for the password and page scripts can use the key but never
  read it out. Cleared on sign-out.
- Shows status and a key fingerprint under Settings → End-to-end encryption.
  Two people comparing fingerprints out of band can detect a swapped key.

### What Phase 2 does

- Direct messages are sealed in the browser before they are sent. A stored row
  has **no `text` field at all** — only `ciphertext`, `iv`,
  `ephemeralPublicKey` and one envelope per participant.
- Reads hand each member **only their own envelope**; other members' envelopes
  are never shipped. Realtime delivery sends a per-member payload for the same
  reason.
- The sidebar preview, the message list and toast notifications all decrypt
  client-side. Decrypted text is cached in memory per message and cleared when
  the account changes.
- Any conversation that can't be encrypted — someone who hasn't signed in since
  keys were introduced and so has no public key — still works and is sent in
  plaintext. The header only claims "Encrypted" when it is true.
- A message this device holds no key for renders as "can't be decrypted" rather
  than as an empty bubble.

### What Phase 3 does

- **Groups** use the same envelopes, one per active member.
- **Selective visibility is now cryptographic.** A message limited to some
  members is sealed only for them: the excluded members hold no envelope, so
  they cannot decrypt it — and because holding an envelope is what the server's
  visibility filter checks, they never receive the ciphertext either. The
  restriction no longer depends on that filter being bug-free.
- **Private threads** inherit their audience from the parent message and are
  sealed to exactly those participants.
- **Scheduled messages** are sealed when queued, so nothing readable waits on
  the server. The delivery worker copies the sealed body across without ever
  holding a key.
- **A member added later cannot read earlier messages.** They hold no envelopes
  for them, so those messages don't appear at all. This is inherent to
  end-to-end encryption (WhatsApp behaves the same way) and is a deliberate
  change from the previous plaintext behaviour, where new members could read all
  history.
- If **any** active member lacks a key, the whole conversation falls back to
  plaintext and the lock indicator disappears — rather than silently locking
  that person out.

Core files: [src/lib/crypto.js](src/lib/crypto.js) (primitives),
[src/lib/messageCrypto.js](src/lib/messageCrypto.js) (addressing, sealing,
opening, caching), [src/lib/keystore.js](src/lib/keystore.js) (session storage),
[src/context/AuthContext.jsx](src/context/AuthContext.jsx) (key + credential
lifecycle), [src/context/ChatContext.jsx](src/context/ChatContext.jsx) (send and
read paths), [server/lib/envelope.js](server/lib/envelope.js) (shared schema,
validation and per-recipient projection),
[server/routes/authRoutes.js](server/routes/authRoutes.js) (key and salt
endpoints, JWT-guarded by
[server/middleware/auth.js](server/middleware/auth.js)),
[server/lib/realtime.js](server/lib/realtime.js) (per-member fan-out).

### Limitations (deliberately not hidden)

- **The server ships the JavaScript**, so a compromised server could serve code
  that leaks keys. No web app can fully solve this; native or extension clients
  with pinned code can.
- **Forward secrecy is sender-side only.** Ephemeral sender keys mean messages
  aren't linkable, but if a recipient's identity key is stolen their past
  messages are readable. A double ratchet (Signal) would fix this.
- **Losing the password loses the history** — there is no recovery key yet.
- **Metadata stays visible**: who talks to whom, when, and how often.
- **One legacy sign-in still sends the password**, unavoidably: the server has
  to verify the old bcrypt hash once before it can be replaced.
- **Message history from before encryption stays plaintext.** It can't be
  retroactively encrypted — the server has no keys to do it with.
- **A scheduled message is sealed for the audience as it stood when queued**, so
  someone who joins the group in between won't be able to read it.
- **Message search covers only what's decrypted in memory.** Full-history search
  would need a client-side index.

## Layout

```
index.html            Vite entry
src/
  main.jsx            React entry, imports the stylesheets
  App.jsx             routes + provider stack
  pages/              Login, Signup, ChatApp (app shell)
  components/         auth/, sidebar/, chat/, thread/, modals/, ui/
  context/            Auth, Socket, Chat, Theme, Toast, Dialog
  hooks/              media queries, debounce, user search, viewport height
  lib/                api client, chat/domain helpers, formatting, prefs
  styles/             design tokens + per-area stylesheets
server/
  server.js           Express app, Socket.IO, SPA fallback, scheduler tick
  routes/             auth, chat, thread, scheduled
  models/             User, Chat, Message, Thread, ThreadMessage, ScheduledMessage
  lib/realtime.js     audience-aware socket fan-out
  workers/            scheduled-message dispatcher
```

## Design

A single neutral canvas with one indigo→violet brand ramp; amber is reserved
exclusively for privacy/selective-visibility affordances so the signature
feature is always readable at a glance. Tokens live in
`src/styles/tokens.css` — both themes are defined there, and every component
reads from them. The layout is a responsive 2/3-pane grid that collapses to
single-pane with slide transitions below 860px, where dialogs become bottom
sheets.
