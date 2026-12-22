# Privacy

Git IO hides **what** you send from everyone except the other person. It can't hide **that** two devices connected. This page says exactly who can see what.

## Short answer

| Who | Can see | Can't see |
|---|---|---|
| **The other person** | Your IP address (the files come straight from you) | Anything you didn't send |
| **Your Wi-Fi / office / school network, your internet provider** | The websites you load (this site, the meeting points), that your device exchanged encrypted traffic with another address, when, and roughly how much | File names, file contents, codes, the safety number |
| **Meeting-point relays** (short codes only) | Both devices' IP addresses, that they used the same meeting place at the same time, and encrypted messages | File names, file contents, the code, the network addresses inside the messages |
| **Google's STUN server** (on by default; not used with Private route) | Your public IP address, when your browser asks for it | Anything else |
| **The relay, ExpressTURN** (only when a direct connection is blocked, or always with Private route) | Both IP addresses, when, and how much encrypted data passes | File names, file contents, codes |
| **GitHub** (hosts the website) | A normal page visit (IP address, browser, time) | Anything after the page has loaded |
| **The makers of this app** | Nothing. There is no server of ours, no account, no logs, no analytics. | — |
| **The computer's own administrator** (school or office PC) | Possibly everything on that computer, including the screen | — |

## Private route

Turn on **Private route** (start screen or Network settings) and everything goes through the relay, like a VPN for this app only:

- The other person sees only the relay's address, **never your IP address**. To hide both people's addresses, both turn it on.
- Your network sees a connection to the relay (encrypted, usually on port 443, like secure web traffic), not to the other person.
- The relay company (ExpressTURN) sees both IP addresses and the amount of data, but not the files: they stay double-encrypted.
- If the relay can't be reached, nothing is sent. The app never falls back to a direct connection on its own.
- It's slower than a direct connection (about 1 MB/s in tests), and the free relay allows 1 TB a month for everyone using this site together (ExpressTURN's own figure).

## The meeting points (short codes)

When you use an 8-character code, both browsers talk to public Nostr relays for a few seconds to find each other ([SIGNALING.md](SIGNALING.md)).

- The messages are **encrypted with a key made from the code**. The relays see only random-looking text, all messages the same size.
- Each message is signed by a **new one-time key**, so messages are not linked to your device.
- **But a relay operator sees both IP addresses** connecting and using the same meeting-place id at the same time. So they can tell that those two addresses were introduced to each other. Relays may keep logs.
- Most relays **keep the encrypted messages** for a while, and ignore the request to delete them after 10 minutes. The code protects them. Without the code they are useless, and the slow key derivation (PBKDF2, 300,000 rounds) makes guessing it expensive. Someone with very large computing power who recorded a message could in theory guess the code later (it is 39 bits). They would learn what was inside: the two devices' network addresses for that connection. They would **not** get any file: files never go through the relays, and the connection keys are gone.
- Don't want any of this? Choose **Use long codes instead**. Then nothing goes to any relay.

## What the network can see, and the "hide when files are sent" option

Everything you send is inside two layers of encryption (DTLS, and AES-256-GCM with keys only the two devices have). The inner keys are post-quantum: they come from P-256 and ML-KEM-768 together, so recordings made today can't be opened later with a quantum computer. On top of that:

- **Padding.** Every message is padded, so exact file-name lengths don't show. Each file's chunk count is also padded up (Padmé padding, at most about 12% extra), so the exact file size doesn't show.
- **"Hide when files are sent"** (on the connected screen). The app keeps a steady stream of same-size encrypted messages in both directions, about 512 KB/s, whether or not a file is moving. Real file data replaces filler, so from outside you can't tell when a file is sent or how big it is, only how long the connection stayed open. It uses about 1.8 GB per hour while connected, so it is off by default. Either person can turn it on, and it then runs in both directions.

The network can still see the **website names** you load (this site, the meeting points) and **that** your device is connected to another address. No code inside a web page can hide those. A VPN can.

## Shared pad

The shared pad is a live text editor for the two connected people. Compared with a server-based pad such as Rustpad (checked 2026-12-22 from its source code: every keystroke goes to its server as plain text, documents are saved to a database with no delete, anyone with the link can read and edit):

- **No server sees the text.** It travels only between your two devices, inside both encryption layers, after the safety-number check.
- **Never saved.** The text lives only in the tab's memory. It is not written to disk, browser storage or any server. **Save** writes a file only when you press it.
- **Without a connection** the pad still works, on your device only: you can read and type, and nothing is sent. When a connection ends, the text stays and you can keep editing it.
- **Every new connection starts a new, empty pad.** The old text is wiped first, so text from before never reaches the next person. **Wipe all** and closing the tab also erase it.
- **No names.** Nothing about you is sent: no name, colour or account. The other person is simply "Friend" on your screen, and you are "Friend" on theirs.
- **Your browser can't read it either.** Spellcheck, autocorrect, Chrome's writing suggestions and page translation are switched off in the pad (some of these send text to Google or Microsoft), and so are Grammarly and LanguageTool.
- **Typing rhythm.** Typing is sent in batches at most every 150 ms, padded like other messages, so single keystrokes aren't sent one by one. Someone watching the network can still see roughly *when* someone is typing, unless **Hide when files are sent** is on.
- **Copy** clears the clipboard again after one minute.

## Hidden information in photos

Phone photos usually contain hidden data: **GPS location**, phone model, date and time, sometimes your name. With **Remove hidden photo info** (on by default) the app removes this from JPEG, PNG and WebP pictures **before** they are sent. The picture itself is not changed, and its rotation is kept. Other file types are sent exactly as they are. If a picture can't be read safely, it is sent unchanged and the app says so.

## What is stored on your device

- **Received files** stay inside the app. They are **encrypted** (AES-256-GCM, a new key for every file, kept only in the tab's memory) in the browser's private site storage, or in memory. If the browser crashes, what is left on disk can't be read, and it is deleted on the next visit. A file is decrypted only when you press **Download**: files up to 64 MB in memory only; bigger files into a temporary copy in the browser's storage that is deleted again after a minute. The downloaded file in your Downloads folder is yours to delete.
- **Network settings**, only if you changed them: whether STUN is on, and a custom server URL. TURN usernames and passwords are never stored.
- Nothing else. No cookies, no history, no codes, no keys, no shared-pad text.
- The app writes nothing to the browser's developer console on the live site (checked by the end-to-end tests). The browser itself may still add its own notes there, for example when a meeting point can't be reached; no web page can turn those off. They never contain codes, keys, file names or pad text.

**Wipe all** (top right) does everything at once: it ends the connection, destroys all keys, deletes all received and queued files, clears a copied code from the clipboard, removes saved settings and reloads a blank page.

A code you copy is also cleared from the clipboard after 60 seconds, and as soon as the connection opens (browsers allow this only while the page is in focus). Windows clipboard history (Win+V), if you turned it on, keeps its own copy, which a web page can't clear.

For no browser history at all, use a private/Incognito window.

## The offline version

**Download the offline version** (bottom of the page) gives you the whole app as one HTML file. Open it from your computer and it loads nothing from any website, so even the page visit doesn't appear on the network. It still uses the meeting points (short codes) and STUN, unless you turn them off. In Chrome and Edge, a page opened from disk gets no private site storage, so there the offline version keeps received files in memory (still encrypted), up to 512 MiB per file. Firefox gives it private storage, so the normal 16 GiB limit applies (checked 2026-12-20).
