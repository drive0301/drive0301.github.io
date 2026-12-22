# Git IO user guide

Git IO sends files and text **straight from one device to another**, inside your web browser. There is no account, no upload to a cloud, and no server of ours in the middle. When you close the page, everything is gone.

Open it at **https://git-io403.github.io/**, or use the offline version (see [Use it without visiting the website](#use-it-without-visiting-the-website)).

---

## Contents

1. [What you need](#what-you-need)
2. [Connect two devices](#connect-two-devices)
3. [Send and receive files](#send-and-receive-files)
4. [Write together: the Shared pad](#write-together-the-shared-pad)
5. [Extra privacy options](#extra-privacy-options)
6. [How Git IO keeps you safe](#how-git-io-keeps-you-safe)
7. [Who can see what](#who-can-see-what)
8. [How Git IO compares](#how-git-io-compares)
9. [What Git IO cannot do](#what-git-io-cannot-do)
10. [Problems and fixes](#problems-and-fixes)

---

## What you need

- Two devices (computer, laptop, phone or tablet) with an up-to-date **Chrome, Edge or Firefox**. (Safari should work too, but it is not part of our tests.)
- A **phone call** (WhatsApp, normal call, or meeting in person) to say a short code and check a safety number.
- Both people must have the page open **at the same time**. Nothing is stored for later.

You do not need to install anything, create an account, or give an email address.

---

## Connect two devices

**Person A**

1. Press **Create code**.
2. You get an **8-character code**, for example `K7MX-3QPA`. Tell it to Person B on the phone.

**Person B**

3. Press **Enter code**, type the code, and press **Connect**.

**Both people**

4. A **safety code** of 8 digits appears, for example `4815 1623`. Read it to each other on the phone.
   - **Same digits on both screens:** press **Codes match**.
   - **Different digits:** press **They don't match**. Someone may be trying to listen in. The connection closes at once.

When both people have pressed **Codes match**, the top of the page shows **Connected · verified** and a green badge **End-to-end encrypted · post-quantum**.

Good to know:

- A short code works **once**, and must be typed within **10 minutes** of creating it.
- **Once you are connected there is no time limit.** The connection stays open for as long as both pages are open: one hour or ten hours.
- Never skip the safety code check. It is the step that proves nobody is sitting in the middle.
- Check the safety code **by voice or in person**, not in the same chat where you sent the short code.

---

## Send and receive files

**To send:** open the **Files** tab, then drop files on the box or press **Choose files**. You can send many files at once, of any type. Both people can send at the same time.

**To receive:** files appear under **Received files** after their check passes. Press **Download** to save one to your device.

- Every file is checked with **SHA-256** when it arrives. If even one byte changed on the way, the file is refused.
- Files up to **16 GB** each are supported in most browsers.
- A received file waits **encrypted** inside the browser until you press **Download**. If you close the page without downloading, it can't be opened any more (the key was only in the page's memory), and the leftover is deleted on your next visit.
- **Active transfers** shows progress and speed. Press **×** to cancel. **History** lists what happened in this visit only.

---

## Write together: the Shared pad

Open the **Shared pad** tab. It is a live text and code editor for two people.

- **When connected:** you both see the same text and each other's cursor as you type. The friend's cursor is labelled **Friend**.
- **When not connected:** you can still type. The text stays on your device only.
- **Every new connection starts with an empty pad.** Old text never goes to the next person. Press **Save** first if you want to keep it.

Tools:

| Button | What it does |
|---|---|
| Language list | Colours the text for 14 programming languages (Python, JavaScript, HTML, SQL and more) or plain text |
| **Wrap** | Long lines wrap onto the next line |
| **Copy** | Copies all the text. Git IO tries to empty the clipboard again after 60 seconds |
| **Save** | Downloads the text as a file |
| **Clear** | Press twice to empty the pad (for both people when connected). **Ctrl+Z** brings it back |

Also: **Ctrl+F** to search, **Ctrl+Z / Ctrl+Y** to undo and redo, **Tab** to indent. The pad holds up to 1,000,000 characters.

The pad turns off spell-check, auto-correct, translation and writing-helper extensions such as Grammarly, so they can't read what you type.

---

## Extra privacy options

| Option | Where | What it does | Cost |
|---|---|---|---|
| **Private route** | Connection card, before connecting | Everything goes through a relay, so the other person never sees your IP address. Both people should turn it on to hide both addresses. | Slower (about 1 MB/s) |
| **Hide when files are sent** | Connection card, after connecting | Sends a constant stream of encrypted filler, so the network can't tell when, or how much, you send. | Uses about 1.8 GB per hour; files go up to 512 KB/s |
| **Remove hidden photo info** | Files tab (on by default) | Removes location, camera and date details from JPEG, PNG and WebP photos before sending. | None |
| **Wipe all** | Top right corner | Disconnects and deletes everything right away: connection, keys, received files, codes, pad and saved settings. | None |
| **Long codes** | "Use long codes instead" link | Connect without any meeting point. You copy and paste two long codes instead of saying a short one. | Less convenient |

---

## How Git IO keeps you safe

**1. Files go directly from device to device.**
They are never uploaded to a cloud. There is no copy anywhere for someone to steal later.

**2. Two layers of encryption.**
The browser encrypts the connection (DTLS). Inside that, Git IO encrypts every message again with **AES-256-GCM**, using keys that exist only on the two devices. File names, file contents, pad text and messages are all inside both layers.

**3. Post-quantum keys.**
The keys for the inner layer come from two different methods combined: **P-256** (the usual one) and **ML-KEM-768** (the new NIST standard made to resist quantum computers). Someone who records your traffic today hoping to break it years later with a quantum computer would have to break **both**.

**4. The safety code stops a hidden middleman.**
If someone secretly sits between you, the two screens show **different** digits. They can't choose their way to a match: they get one try in 100,000,000, and you see it.

**5. New keys every time.**
Each connection makes fresh keys and throws them away at the end. Even if a device is stolen later, old transfers can't be decrypted.

**6. Nothing is kept.**
No accounts, no logs, no analytics, no cookies for tracking. Received files are encrypted while they wait, and unreadable once you leave. The app writes nothing to the browser's developer console.

**7. Every message is checked.**
Anything changed, repeated, reordered or out of place closes the connection at once.

**8. The code is open.**
Anyone can read and check the full source code on GitHub.

For the technical details, see [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

---

## Who can see what

| Who | Can see | Can't see |
|---|---|---|
| **The other person** | Your IP address (unless you use Private route) | Anything you didn't send |
| **Your Wi-Fi, school, office or internet provider** | That you opened this website, and that your device exchanged encrypted data with another address, when, and roughly how much (use "Hide when files are sent" to hide the timing and amount) | File names, file contents, pad text, codes |
| **Meeting points** (only with short codes) | Both IP addresses and the time, plus encrypted messages | The code, file names, file contents |
| **Google's address service (STUN)** | Your public IP address when your browser asks for it | Anything else |
| **The relay** (only when needed, or with Private route) | Both IP addresses and how much encrypted data passes | File names, file contents, pad text, codes |
| **GitHub** (hosts the website) | A normal page visit | Anything after the page loads |
| **The makers of Git IO** | Nothing. We run no server and keep no logs. | — |

---

## How Git IO compares

| | Cloud storage and transfer services | Browser file-sharing sites | Online shared editors (for example Rustpad) | **Git IO** |
|---|---|---|---|---|
| Where your data goes | Uploaded to and stored on the company's servers | Usually straight between devices | Through the site's server, which holds the text | **Straight between devices** |
| Who can read it | The company, unless the service offers end-to-end encryption | Protected by the browser's encryption | The server operator can read every keystroke | **Only the two devices** |
| Checks for a hidden middleman | No | Usually no | No | **Yes, the 8-digit safety code** |
| Post-quantum protection | Varies | Usually no | No | **Yes, P-256 + ML-KEM-768** |
| Account needed | Usually | No | No | **No** |
| Kept after you finish | Yes, until deleted | No | Rustpad keeps documents in its database | **No, nothing is kept** |
| Files and live text in one place | Files only | Files only | Text only | **Both** |
| Works without the website | No | No | No | **Yes, offline version** |

What we found about Rustpad, from its source code: one central server receives every edit in plain text, saves documents to a database, and anyone with the link can read and change a document. Git IO's pad has no server at all.

---

## What Git IO cannot do

We would rather tell you the limits than over-promise:

- **Both people must be online at the same time.** There is no "send now, download tomorrow".
- **A network can see that you visited the website.** It can't see what you sent. The offline version avoids the visit.
- **Your device must be safe.** Malware, a screen recorder, a browser extension with full access, or an administrator who controls the computer can see what is on the screen.
- **IP addresses are visible** to the other person and to the services listed above, unless you use Private route.
- **Very strict networks** (some offices and schools) can block the connection completely.
- **Phones may pause the page** when the screen turns off. Keep the screen on during big transfers.

---

## Use it without visiting the website

At the bottom of the page, press **Download the offline version**. You get one file, `git-io-offline.html`. Open it in a browser by double-clicking. It works the same way, and the network never sees a visit to the website. Both people can use the offline version, the website, or one of each.

---

## Problems and fixes

| Problem | Try this |
|---|---|
| "The devices could not reach each other" | Both people check they are online and try again. On strict networks, turn on **Private route** on both sides. |
| The short code is refused | It may be older than 10 minutes, already used, or mistyped. Create a new code. |
| The safety codes are different | Press **They don't match**. Do not continue. Connect again, and check that you typed the right short code. |
| Transfer is slow | Private route and "Hide when files are sent" make things slower. Turn them off if you don't need them. Wi-Fi is usually faster than mobile data. |
| A transfer stopped on a phone | Keep the screen on and the page open until it finishes. If the other device stops answering for a full minute, that transfer is stopped (the connection stays) and you can send it again. |
| I closed the page by mistake | Everything is gone, by design. Connect again with a new code. |
