# Privacy

P2P Drive does **not** make you anonymous. This page states exactly what is exchanged and with whom.

## What is exchanged when connecting

The invite and response codes contain:

- a random session id and a timestamp
- DTLS certificate fingerprints (new for every connection, so they don't identify you across sessions)
- ICE credentials (random, single-use)
- **ICE candidates: the network addresses the other browser can try.** With default settings these are local addresses, which Chrome, Edge and Safari replace with random `*.local` names. Firefox may include your real local IP address. With STUN turned on, your **public IP address** is included too.

Anyone who sees a code (for example, the chat service you pasted it into) can read these details. No file data is ever in a code.

## The short-code server

When you use a short code, both browsers talk to the rendezvous server (hosted on Deno Deploy) for a few seconds.

- **It receives:** your IP address (any website gets it from every request), a room id derived from the code, and the encrypted invite or response.
- **It cannot read:** the short code, the connection details, or anything about your files. Files never go through it.
- **It keeps:** the encrypted data until it is collected, and at most 15 minutes. For rate limiting it stores a salted hash of your IP address for about two minutes. Nothing is logged by the app.
- **Its host:** Deno, the hosting company, may keep its own standard request logs, as every hosting provider does.

If you don't want to contact this server at all, use the long codes (under "Use a long code instead").

## Who can see your IP address

| Setting | The other person sees | Google sees | Your TURN server sees |
|---|---|---|---|
| Default (no servers) | your local-network address | — | — |
| Google public STUN on | your public IP address | your public IP address, when the browser asks | — |
| Your own TURN, "Relay only" | the relay's address only | — | your IP address and the traffic volume (encrypted) |

A **direct connection** means packets go straight between the two devices, so each learns the other's address. A **TURN-relayed connection** sends the encrypted packets through the relay. The relay cannot decrypt them, but it knows both endpoints and the timing and volume of traffic. The app shows which kind of route is in use once connected.

## What networks can see

Your internet provider, Wi-Fi operator and networks along the path can see that your device exchanged UDP (or TCP) traffic with another address, and when and how much. They cannot see file names or contents: these travel only inside the encrypted channel. If that metadata matters, use a VPN or Tor-based tools; this app does not hide it.

## What this website receives

GitHub Pages serves the app's static files. GitHub sees the usual web request (IP address, browser, time) when you load the page, as for any website. After that, the app makes no requests to GitHub or anywhere else. There are no analytics, trackers, fonts or scripts from other sites. The Content Security Policy blocks any such request.

## What is stored on your device

- **Network settings** in `localStorage`: whether public STUN is on, and a custom server URL. TURN usernames and passwords are never stored.
- **Received files**, in the browser's private site storage (OPFS) or in memory until you save them, delete them, or close the tab. Leftovers from a crashed tab are deleted on the next visit.
- Nothing else. There are no cookies, and no history is kept after the page closes.
