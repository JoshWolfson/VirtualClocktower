'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');

async function setup(t) {
  const server = createApp();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(path, data, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer' + ' ' + token;
    const response = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  }
  async function stream(session) {
    const response = await fetch(`${base}/api/lobbies/${session.code}/events`, { headers: { Authorization: 'Bearer' + ' ' + session.token } });
    assert.equal(response.status, 200);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    return async function next() {
      while (!buffer.includes('\n\n')) {
        const result = await reader.read();
        if (result.done) throw new Error('Stream closed');
        buffer += result.value;
      }
      const end = buffer.indexOf('\n\n');
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return { type: event.match(/^event: (.+)$/m)[1], data: JSON.parse(event.match(/^data: (.+)$/m)[1]) };
    };
  }
  return { post, stream };
}

test('enforces lobby capacity and credentials', async t => {
  const { post } = await setup(t);
  const host = (await post('/api/lobbies', { name: 'Storyteller' })).data;
  for (let i = 0; i < 19; i++) {
    assert.equal((await post(`/api/lobbies/${host.code}/join`, { name: `Player ${i}` })).status, 201);
  }
  assert.equal((await post(`/api/lobbies/${host.code}/join`, { name: 'One too many' })).status, 409);
  assert.equal((await post(`/api/lobbies/${host.code}/action`, { type: 'phase', phase: 'Night' }, 'wrong')).status, 401);
});

test('isolates private game state and restricts storyteller controls', async t => {
  const { post, stream } = await setup(t);
  const host = (await post('/api/lobbies', { name: 'Storyteller' })).data;
  const guest = (await post(`/api/lobbies/${host.code}/join`, { name: 'Guest' })).data;
  const other = (await post(`/api/lobbies/${host.code}/join`, { name: 'Other' })).data;
  const guestEvents = await stream(guest);
  const hostEvents = await stream(host);
  const api = `/api/lobbies/${host.code}/action`;
  assert.equal((await post(api, { type: 'phase', phase: 'Night' }, guest.token)).status, 403);
  assert.equal((await post(api, { type: 'script', roles: [{ id: '_meta', name: 'Example' }, { name: 'Seer', team: 'townsfolk', ability: 'Learn something.' }] }, host.token)).status, 200);
  assert.equal((await post(api, { type: 'player', player: other.id, role: 'Seer', reminders: 'Secret reminder', alive: false, ghostVote: true }, host.token)).status, 200);
  assert.equal((await post(api, { type: 'player', player: guest.id, role: 'Unknown', alive: true, ghostVote: true }, host.token)).status, 400);
  let guestState;
  do { guestState = (await guestEvents()).data; } while (!guestState.players.find(p => p.id === other.id && !p.alive));
  const visibleOther = guestState.players.find(p => p.id === other.id);
  assert.equal(visibleOther.role, '');
  assert.equal(visibleOther.reminders, '');
  let hostState;
  do { hostState = (await hostEvents()).data; } while (!hostState.players.find(p => p.id === other.id && !p.alive));
  assert.equal(hostState.players.find(p => p.id === other.id).role, 'Seer');
  assert.equal(hostState.players.find(p => p.id === other.id).reminders, 'Secret reminder');
});

test('makes breakout membership visible and limits signaling to the same room', async t => {
  const { post, stream } = await setup(t);
  const host = (await post('/api/lobbies', { name: 'Host' })).data;
  const guest = (await post(`/api/lobbies/${host.code}/join`, { name: 'Guest' })).data;
  const hostEvents = await stream(host);
  const api = `/api/lobbies/${host.code}/action`;
  await post(api, { type: 'createRoom', name: 'Garden' }, guest.token);
  let state;
  do { state = (await hostEvents()).data; } while (state.rooms.length < 2);
  const room = state.rooms.find(r => r.name === 'Garden').id;
  await post(api, { type: 'move', room }, guest.token);
  assert.equal((await post(api, { type: 'signal', to: host.id, data: { candidate: 'test' } }, guest.token)).status, 400);
  do { state = (await hostEvents()).data; } while (state.players.find(p => p.id === guest.id).room !== room);
  assert.equal(state.players.find(p => p.id === guest.id).room, room);
  await post(api, { type: 'move', room }, host.token);
  assert.equal((await post(api, { type: 'signal', to: host.id, data: { candidate: 'test' } }, guest.token)).status, 200);
  assert.equal((await post(api, { type: 'deleteRoom', room }, host.token)).status, 200);
  do {
    const event = await hostEvents();
    if (event.type === 'state') state = event.data;
  } while (state.rooms.length !== 1);
  assert.ok(state.players.every(p => p.room === 'town'));
});
