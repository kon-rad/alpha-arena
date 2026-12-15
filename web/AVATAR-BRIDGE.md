# Hosted talking avatar bridge

The default call renders a speaking portrait in the browser. To receive a hosted avatar's synchronized video and audio instead, configure a bridge URL, a shared secret of at least 32 characters and a TTS provider in the Arena server environment. The optional TURN variables in [.env.example](.env.example) support coturn REST credentials. Restart the server after editing these values.

The browser negotiates a receive-only WebRTC peer with the bridge. Signalling goes through the signed-in user's same-origin call routes. The media path can use a direct connection or TURN. The bridge receives the character ID, SDP offer and synthesized reply audio. The separate camera-frame toggle and microphone controls send their data to the configured vision and transcription providers. The bridge does not receive the user's webcam, microphone, wallet address or private transcript.

## Implementing a bridge

Expose the following HTTP endpoints beneath the configured base URL. Use HTTPS for remote endpoints. Loopback also supports HTTP. Call IDs are server-generated UUIDs. Map the supplied character ID to a renderer and its licensed avatar assets. Keep session resources ephemeral.

| POST path | Request | Successful reply |
| --- | --- | --- |
| /sessions/{callId}/offer | JSON with `personaId`, `type: "offer"` and complete, non-trickle ICE `sdp` | JSON with `type: "answer"` and complete ICE `sdp` |
| /sessions/{callId}/audio | MP3 bytes with `Content-Type: audio/mpeg` and integer `X-Playback-Sequence` | 204 when queued for rendering |
| /sessions/{callId}/extend | JSON with the renewed UTC `expiresAt` for the identified peer | 204 for an active peer, 404 or 410 if it must reconnect |
| /sessions/{callId}/stop | JSON `{}` with integer `X-Playback-Sequence` | 204 after cancelling playback |
| /sessions/{callId}/close | JSON `{}` | 204 after release, including duplicate closes |

1. Verify the bearer JWT signature with HS256 and the UTF-8 bytes of the shared secret. Require `iss=alphaarena`, `aud=avatar-bridge`, the call ID as `sub`, and the action from the URL as `act`. Validate `iat` and `exp` with a 30-second lifetime and reject reused `jti` values during that window. Each request has a fresh token. Keep the secret exclusively with the two servers.
2. Answer the browser's two receive-only transceivers with send-only video and audio tracks. Start both tracks immediately with the idle face and silence. Include complete ICE candidates in the answer and provision reachable ICE addresses or TURN on the bridge host. Support browser-negotiated media codecs. Finish ICE negotiation within 25 seconds.
3. For an audio command, decode the MP3 and use its audio clock to drive the face, sending the rendered video and synchronized audio over the established peer. Transmit silence while idle. Limit audio input to 6 MiB per command. Prioritize the latest playback sequence, including a stop received before an older delayed audio upload arrives.
4. Correlate each negotiated peer through the `peerId` claim and matching `X-Arena-Peer` header. Allow one active peer per call and replace the older peer on a new offer. Commands carrying an older peer ID apply only to that peer. A close with a peer ID terminates that peer. A close without a peer ID terminates the entire call. Make both close operations idempotent. Release peer, track, decoder, renderer, and queue resources on close, failed negotiation or ICE loss. Expire unanswered negotiations within 30 seconds. Retain a short close tombstone for at least the negotiation timeout to handle reordered requests.

The application switches to its browser portrait and local audio playback if signalling, media playback or the bridge service fails. An answered turn remains readable in the private transcript. A provider that interrupts mid-utterance can leave the last reply partially spoken. The call window's replay control can read it again.

Paid offers carry a signed server-to-server request with an additional `expiresAt` UTC timestamp in its JSON body. Enforce that absolute deadline at the bridge, including when the Arena API disconnects. Release the peer and stop billing at expiry. An authorized extend changes the deadline for the current peer. If the peer expired, a later authorized offer can establish a fresh session for its new deadline. Treat an explicit close as terminal for its current negotiation. TURN credentials also expire by the paid deadline.
