'use strict';

let session = null;
let current = null;
let abortEvents = null;
let localStream = new MediaStream();
const peers = new Map();
const pendingSignals = [];
const $ = id => document.getElementById(id);
const element = (tag, content, className) => {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
};
function error(message) { $('error').textContent = message || ''; }
async function request(path, data, authenticated = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (authenticated && session) headers.Authorization = 'Bearer' + ' ' + session.token;
  const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
async function action(data) {
  try { await request(`/api/lobbies/${session.code}/action`, data); error(''); }
  catch (e) { error(e.message); }
}
async function enter(create) {
  try {
    const code = $('code').value.trim().toUpperCase();
    session = await request(create ? '/api/lobbies' : `/api/lobbies/${encodeURIComponent(code)}/join`, { name: $('name').value }, false);
    $('welcome').hidden = true;
    $('lobby').hidden = false;
    $('lobby-code').textContent = session.code;
    abortEvents = new AbortController();
    events(abortEvents.signal);
  } catch (e) { error(e.message); }
}
async function events(signal) {
  while (!signal.aborted) {
    try {
      const response = await fetch(`/api/lobbies/${session.code}/events`, { headers: { Authorization: 'Bearer' + ' ' + session.token }, signal });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 404 ? 'Lobby session expired. Please rejoin.' : 'Connection lost. Reconnecting…');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const type = event.match(/^event: (.+)$/m)?.[1];
          const data = event.match(/^data: (.+)$/m)?.[1];
          if (type && data) {
            if (type === 'state') update(JSON.parse(data));
            if (type === 'signal') receiveSignal(JSON.parse(data));
          }
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      error(e.message);
      if (e.message.startsWith('Lobby session expired')) return;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}
function button(label, fn) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', fn);
  return node;
}
function update(next) {
  const oldRoom = current?.players.find(p => p.id === session.id)?.room;
  current = next;
  const me = current.players.find(p => p.id === session.id);
  if (!me) return;
  const isHost = current.host === session.id;
  $('status').textContent = `${current.players.length}/20 participants · ${isHost ? 'You are the storyteller' : 'Storyteller: ' + (current.players.find(p => p.id === current.host)?.name || '')}`;
  $('phase').textContent = current.phase;
  $('phase-button').hidden = !isHost;
  $('phase-button').textContent = `Change to ${current.phase === 'Day' ? 'Night' : 'Day'}`;
  $('script-controls').hidden = !isHost;
  $('rooms').replaceChildren();
  for (const room of current.rooms) {
    const section = element('div', undefined, 'room');
    section.append(element('h3', room.name));
    section.append(element('p', current.players.filter(p => p.room === room.id).map(p => p.name).join(', ') || 'Empty'));
    section.append(button(me.room === room.id ? 'You are here' : 'Join room', () => action({ type: 'move', room: room.id })));
    if (isHost && room.id !== 'town') section.append(' ', button('Remove room', () => action({ type: 'deleteRoom', room: room.id })));
    $('rooms').append(section);
  }
  $('players').replaceChildren();
  for (const player of current.players) {
    const section = element('div', undefined, 'player');
    section.append(element('h3', `${player.name}${player.id === current.host ? ' · Storyteller' : ''}`));
    section.append(element('p', `${player.alive ? 'Alive' : 'Dead'} · ${player.ghostVote ? 'Ghost vote available' : 'Ghost vote used'}${player.role ? ' · ' + player.role : ''}`));
    if (isHost) {
      const role = document.createElement('select');
      role.append(new Option('No character', ''));
      for (const character of current.script) role.append(new Option(character.name, character.name));
      role.value = player.role;
      const alive = document.createElement('input'); alive.type = 'checkbox'; alive.checked = player.alive;
      const vote = document.createElement('input'); vote.type = 'checkbox'; vote.checked = player.ghostVote;
      const reminders = document.createElement('input'); reminders.maxLength = 500; reminders.value = player.reminders; reminders.placeholder = 'Storyteller reminders';
      for (const [label, input] of [['Character', role], ['Alive', alive], ['Ghost vote available', vote], ['Reminders', reminders]]) {
        const wrapper = element('label', label); wrapper.append(input); section.append(wrapper);
      }
      section.append(button('Save player', () => action({ type: 'player', player: player.id, role: role.value, alive: alive.checked, ghostVote: vote.checked, reminders: reminders.value })));
    }
    $('players').append(section);
  }
  $('script').replaceChildren();
  if (!current.script.length) $('script').append(element('p', 'No characters loaded. The storyteller can load a custom script.'));
  for (const character of current.script) {
    const section = element('div', undefined, 'role');
    section.append(element('h3', character.name), element('p', [character.team, character.ability].filter(Boolean).join(' — ')));
    $('script').append(section);
  }
  if (oldRoom && oldRoom !== me.room) closePeers();
  syncPeers(me.room);
  for (const signal of pendingSignals.splice(0)) {
    if (current.players.some(p => p.id === signal.from && p.room === me.room)) receiveSignal(signal);
  }
}
function closePeer(id) {
  const peer = peers.get(id);
  if (!peer) return;
  peer.pc.close();
  peer.figure.remove();
  peers.delete(id);
}
function closePeers() { for (const id of peers.keys()) closePeer(id); }
function syncPeers(room) {
  const others = current.players.filter(p => p.room === room && p.id !== session.id);
  for (const id of peers.keys()) if (!others.some(p => p.id === id)) closePeer(id);
  for (const other of others) if (!peers.has(other.id)) makePeer(other);
}
function makePeer(other) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  const figure = element('figure');
  const video = document.createElement('video'); video.autoplay = true; video.playsInline = true;
  const remoteStream = new MediaStream();
  video.srcObject = remoteStream;
  figure.append(video, element('figcaption', other.name)); $('videos').append(figure);
  const peer = { pc, figure, candidates: [], senders: {} };
  peers.set(other.id, peer);
  pc.ontrack = event => { remoteStream.addTrack(event.track); };
  pc.onicecandidate = event => { if (event.candidate) action({ type: 'signal', to: other.id, data: { candidate: event.candidate } }); };
  if (session.id < other.id) {
    for (const kind of ['audio', 'video']) {
      const transceiver = pc.addTransceiver(kind, { direction: 'sendrecv' });
      peer.senders[kind] = transceiver.sender;
      const track = localStream.getTracks().find(t => t.kind === kind);
      if (track) transceiver.sender.replaceTrack(track);
    }
    pc.createOffer().then(offer => pc.setLocalDescription(offer)).then(() => action({ type: 'signal', to: other.id, data: { description: pc.localDescription } })).catch(e => error(e.message));
  }
}
async function receiveSignal({ from, data }) {
  const me = current?.players.find(p => p.id === session.id);
  const other = current?.players.find(p => p.id === from && p.room === me?.room);
  if (!other) {
    if (pendingSignals.length < 100) pendingSignals.push({ from, data });
    return;
  }
  if (!peers.has(from)) makePeer(other);
  const peer = peers.get(from);
  try {
    if (data.description) {
      await peer.pc.setRemoteDescription(data.description);
      for (const transceiver of peer.pc.getTransceivers()) {
        const kind = transceiver.receiver.track.kind;
        peer.senders[kind] = transceiver.sender;
        const track = localStream.getTracks().find(t => t.kind === kind);
        if (track) await transceiver.sender.replaceTrack(track);
      }
      for (const candidate of peer.candidates) await peer.pc.addIceCandidate(candidate);
      peer.candidates = [];
      if (data.description.type === 'offer') {
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        await action({ type: 'signal', to: from, data: { description: peer.pc.localDescription } });
      }
    } else if (data.candidate) {
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
      else peer.candidates.push(data.candidate);
    }
  } catch (e) { error(`Media connection: ${e.message}`); }
}
async function toggleMedia(kind) {
  try {
    const existing = localStream.getTracks().find(track => track.kind === kind);
    let track = null;
    if (existing) { existing.stop(); localStream.removeTrack(existing); }
    else {
      const stream = await navigator.mediaDevices.getUserMedia({ [kind]: true });
      track = stream.getTracks()[0]; localStream.addTrack(track);
    }
    for (const peer of peers.values()) if (peer.senders[kind]) await peer.senders[kind].replaceTrack(track);
    $(kind === 'audio' ? 'mic' : 'camera').textContent = `${track ? 'Disable' : 'Enable'} ${kind === 'audio' ? 'microphone' : 'camera'}`;
    error('');
  } catch (e) { error(`Could not access ${kind}: ${e.message}`); }
}
$('create').onclick = () => enter(true);
$('join').onclick = () => enter(false);
$('leave').onclick = async () => {
  await action({ type: 'leave' });
  abortEvents.abort(); closePeers();
  for (const track of localStream.getTracks()) track.stop();
  localStream = new MediaStream(); current = null; session = null; pendingSignals.length = 0;
  $('mic').textContent = 'Enable microphone'; $('camera').textContent = 'Enable camera';
  $('lobby').hidden = true; $('welcome').hidden = false;
};
$('room-form').onsubmit = event => { event.preventDefault(); action({ type: 'createRoom', name: $('room-name').value }); $('room-name').value = ''; };
$('phase-button').onclick = () => action({ type: 'phase', phase: current.phase === 'Day' ? 'Night' : 'Day' });
$('mic').onclick = () => toggleMedia('audio');
$('camera').onclick = () => toggleMedia('video');
$('script-file').onchange = async event => {
  try {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 128 * 1024) throw new Error('Script file is too large.');
    const roles = JSON.parse(await file.text());
    await action({ type: 'script', roles });
  } catch (e) { error(`Could not load script: ${e.message}`); }
  event.target.value = '';
};
