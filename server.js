'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const publicDir = path.join(__dirname, 'public');
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8']
};
const text = (value, max = 80) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const id = () => crypto.randomBytes(16).toString('hex');

function createApp() {
  const lobbies = new Map();

  function state(lobby, viewer) {
    return {
      code: lobby.code,
      host: lobby.host,
      rooms: lobby.rooms,
      phase: lobby.phase,
      script: lobby.script,
      players: [...lobby.players.values()].map(player => ({
        id: player.id, name: player.name, room: player.room,
        alive: player.alive, ghostVote: player.ghostVote,
        role: viewer.id === lobby.host || viewer.id === player.id ? player.role : '',
        reminders: viewer.id === lobby.host ? player.reminders : ''
      }))
    };
  }

  function send(player, type, data) {
    if (player.response && !player.response.destroyed) {
      player.response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  function broadcast(lobby) {
    for (const player of lobby.players.values()) send(player, 'state', state(lobby, player));
  }

  function removePlayer(lobby, player) {
    if (!lobby.players.delete(player.id)) return;
    clearTimeout(player.timer);
    if (player.response) player.response.end();
    if (!lobby.players.size) {
      lobbies.delete(lobby.code);
      return;
    }
    if (lobby.host === player.id) lobby.host = lobby.players.keys().next().value;
    broadcast(lobby);
  }

  function addPlayer(lobby, name) {
    const player = {
      id: id(), token: id(), name, room: 'town', alive: true,
      ghostVote: true, role: '', reminders: '', response: null, timer: null
    };
    lobby.players.set(player.id, player);
    player.timer = setTimeout(() => removePlayer(lobby, player), 30000);
    player.timer.unref();
    return player;
  }

  function json(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  async function body(req) {
    let data = '';
    for await (const chunk of req) {
      data += chunk;
      if (Buffer.byteLength(data) > 128 * 1024) throw new Error('Request too large');
    }
    return JSON.parse(data || '{}');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        res.writeHead(200, {
          'Content-Type': type,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; media-src 'self' blob:; img-src 'self' data:"
        });
        return fs.createReadStream(path.join(publicDir, file)).pipe(res);
      }
      if (req.method === 'POST' && url.pathname === '/api/lobbies') {
        const input = await body(req);
        const name = text(input.name, 40);
        if (!name) return json(res, 400, { error: 'Enter your name.' });
        if (lobbies.size >= 1000) return json(res, 503, { error: 'Server is full.' });
        let code;
        do { code = crypto.randomBytes(4).toString('hex').toUpperCase(); } while (lobbies.has(code));
        const lobby = { code, players: new Map(), rooms: [{ id: 'town', name: 'Town Square' }], host: '', phase: 'Day', script: [] };
        const player = addPlayer(lobby, name);
        lobby.host = player.id;
        lobbies.set(code, lobby);
        return json(res, 201, { code, id: player.id, token: player.token });
      }
      const match = url.pathname.match(/^\/api\/lobbies\/([A-F0-9]{8})\/(join|events|action)$/);
      if (!match) return json(res, 404, { error: 'Not found.' });
      const lobby = lobbies.get(match[1]);
      if (!lobby) return json(res, 404, { error: 'Lobby not found.' });
      if (req.method === 'POST' && match[2] === 'join') {
        const input = await body(req);
        const name = text(input.name, 40);
        if (!name) return json(res, 400, { error: 'Enter your name.' });
        if (lobby.players.size >= 20) return json(res, 409, { error: 'Lobby is full (20 participants).'});
        const player = addPlayer(lobby, name);
        return json(res, 201, { code: lobby.code, id: player.id, token: player.token });
      }
      const authorization = req.headers.authorization || '';
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const player = [...lobby.players.values()].find(p => p.token === token);
      if (!player) return json(res, 401, { error: 'Not authorized.' });
      if (req.method === 'GET' && match[2] === 'events') {
        if (player.response) player.response.end();
        clearTimeout(player.timer);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        player.response = res;
        send(player, 'state', state(lobby, player));
        broadcast(lobby);
        req.on('close', () => {
          if (player.response !== res) return;
          player.response = null;
          player.timer = setTimeout(() => removePlayer(lobby, player), 30000);
          player.timer.unref();
        });
        return;
      }
      if (req.method !== 'POST' || match[2] !== 'action') return json(res, 404, { error: 'Not found.' });
      const input = await body(req);
      const host = player.id === lobby.host;
      switch (input.type) {
        case 'leave':
          removePlayer(lobby, player);
          return json(res, 200, { ok: true });
        case 'createRoom': {
          const name = text(input.name, 40);
          if (!name || lobby.rooms.length >= 20) return json(res, 400, { error: 'Enter a room name (maximum 20 rooms).' });
          lobby.rooms.push({ id: id(), name });
          break;
        }
        case 'move':
          if (!lobby.rooms.some(room => room.id === input.room)) return json(res, 400, { error: 'Room not found.' });
          player.room = input.room;
          break;
        case 'deleteRoom':
          if (!host) return json(res, 403, { error: 'Storyteller only.' });
          if (input.room === 'town' || !lobby.rooms.some(room => room.id === input.room)) return json(res, 400, { error: 'Room not found.' });
          lobby.rooms = lobby.rooms.filter(room => room.id !== input.room);
          for (const p of lobby.players.values()) if (p.room === input.room) p.room = 'town';
          break;
        case 'phase':
          if (!host) return json(res, 403, { error: 'Storyteller only.' });
          if (!['Day', 'Night'].includes(input.phase)) return json(res, 400, { error: 'Invalid phase.' });
          lobby.phase = input.phase;
          break;
        case 'player': {
          if (!host) return json(res, 403, { error: 'Storyteller only.' });
          const target = lobby.players.get(input.player);
          if (!target || typeof input.alive !== 'boolean' || typeof input.ghostVote !== 'boolean') return json(res, 400, { error: 'Invalid player.' });
          const role = text(input.role, 80);
          if (role && !lobby.script.some(r => r.name === role)) return json(res, 400, { error: 'Role not in script.' });
          target.alive = input.alive;
          target.ghostVote = input.ghostVote;
          target.role = role;
          target.reminders = text(input.reminders, 500);
          break;
        }
        case 'script': {
          if (!host) return json(res, 403, { error: 'Storyteller only.' });
          if (!Array.isArray(input.roles) || input.roles.length > 100) return json(res, 400, { error: 'Script must contain at most 100 roles.' });
          const roles = input.roles.filter(r => r && r.id !== '_meta').map(r => ({
            name: text(typeof r === 'string' ? r : r.name, 80),
            team: text(r.team, 40),
            ability: text(r.ability, 500)
          }));
          if (roles.some(r => !r.name) || new Set(roles.map(r => r.name)).size !== roles.length) return json(res, 400, { error: 'Each role needs a unique name. Use full role objects, not IDs.' });
          lobby.script = roles;
          for (const p of lobby.players.values()) if (!roles.some(r => r.name === p.role)) p.role = '';
          break;
        }
        case 'signal': {
          const target = lobby.players.get(input.to);
          if (!target || target.id === player.id || target.room !== player.room || !input.data || typeof input.data !== 'object') return json(res, 400, { error: 'Invalid signal recipient.' });
          send(target, 'signal', { from: player.id, data: input.data });
          return json(res, 200, { ok: true });
        }
        default:
          return json(res, 400, { error: 'Unknown action.' });
      }
      broadcast(lobby);
      return json(res, 200, { ok: true });
    } catch (error) {
      if (!res.headersSent) json(res, 400, { error: 'Invalid request.' });
      else res.end();
    }
  });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`Virtual Clocktower listening on port ${port}`));
}

module.exports = { createApp };
