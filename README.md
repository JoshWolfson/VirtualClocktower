# VirtualClocktower

An unofficial, browser-based tabletop for playing Blood on the Clocktower.

## Run

Requires Node.js 20 or later. Run `npm start` and open <http://localhost:3000>. Set `PORT` to change the listening port. Share the eight-character lobby code with the other participants. The creator is the storyteller; a lobby holds up to 20 participants including the storyteller. If the storyteller leaves, the next participant becomes storyteller.

The storyteller can load a JSON script, assign characters, maintain private reminders, mark players alive or dead, track ghost votes, and switch between day and night. Each participant sees their own character; the storyteller sees all characters and reminders. Room names and membership are visible to the entire lobby. Anyone can create and join a breakout room; the storyteller can remove rooms. Microphone and camera are opt-in and connect only to participants in the same room.

Scripts are JSON arrays of full character objects, for example:

```json
[
  { "id": "_meta", "name": "My script" },
  { "name": "Example character", "team": "townsfolk", "ability": "An example ability." }
]
```

Character names must be unique. Scripts containing only character IDs are not resolved against an official character database; supply the names and abilities yourself. No official scripts or artwork are included.

Run the focused server tests with `npm test`.

## Deployment and limitations

This is a small, single-process tabletop, not a production hosting service. Lobbies and scripts live in memory and disappear on restart; there are no accounts, persistence, moderation, automatic rules, or recovery after a prolonged disconnect. Anyone with a lobby code can join until it is full. Use a trusted group and a private deployment. Connections are removed after 30 seconds without an event stream.

Browsers require HTTPS for microphone and camera access except on localhost. Put the server behind an HTTPS reverse proxy that supports long-lived server-sent events. Media uses peer-to-peer WebRTC with a public STUN server, without a TURN relay. Restrictive networks may prevent connections, and a 20-person room can require substantial bandwidth and CPU; use smaller breakout rooms or deploy a suitable media server for reliable large calls. Room separation is not a security guarantee against a modified client recording or sharing media.
