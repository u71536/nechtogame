import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { customAlphabet } from 'nanoid';
import path from 'path';
import { fileURLToPath } from 'url';
import { GameRoom } from './src/game/GameRoom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// Короткие, читаемые коды комнат (без похожих символов).
const newRoomId = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);

/** @type {Map<string, GameRoom>} */
const rooms = new Map();
/** roomId -> Map(clientId -> socketId) */
const roomClients = new Map();
/** roomId -> timeout для очистки пустой комнаты */
const cleanupTimers = new Map();

function busFor(roomId) {
  return {
    toPlayer(clientId, channel, payload) {
      const sid = roomClients.get(roomId)?.get(clientId);
      if (sid) io.to(sid).emit(channel, payload);
    },
    broadcast(room, channel, payload) {
      io.to(`room:${room}`).emit(channel, payload);
    },
  };
}

function getOrCreateRoom(roomId) {
  let room = rooms.get(roomId);
  if (!room) {
    room = new GameRoom(roomId, busFor(roomId));
    rooms.set(roomId, room);
    roomClients.set(roomId, new Map());
  }
  return room;
}

function scheduleCleanup(roomId) {
  clearTimeout(cleanupTimers.get(roomId));
  const t = setTimeout(() => {
    const room = rooms.get(roomId);
    if (room && room.isEmpty()) {
      rooms.delete(roomId);
      roomClients.delete(roomId);
      cleanupTimers.delete(roomId);
      console.log(`[room ${roomId}] удалена (пустая).`);
    }
  }, 5 * 60 * 1000); // 5 минут
  cleanupTimers.set(roomId, t);
}

// ---------- HTTP ----------

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Создать новую комнату — возвращает уникальный код.
app.get('/api/new-room', (_req, res) => {
  let id = newRoomId();
  while (rooms.has(id)) id = newRoomId();
  getOrCreateRoom(id);
  scheduleCleanup(id);
  res.json({ roomId: id });
});

// Существует ли комната (для UI).
app.get('/api/room/:id', (req, res) => {
  const room = rooms.get(req.params.id.toUpperCase());
  res.json({ exists: !!room, phase: room?.phase || null, players: room?.players.length || 0 });
});

// SPA: ссылка вида /r/<CODE> отдаёт ту же страницу.
app.get('/r/:id', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------- SOCKET.IO ----------

io.on('connection', (socket) => {
  // безопасная обёртка обработчиков
  const guard = (fn) => (payload, ack) => {
    try {
      const result = fn(payload) || {};
      if (typeof ack === 'function') ack({ ok: true, ...result });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
      socket.emit('error_msg', { text: err.message });
    }
  };

  socket.on(
    'join',
    guard(({ roomId, clientId, name }) => {
      if (!roomId || !clientId) throw new Error('Некорректные данные входа.');
      roomId = String(roomId).toUpperCase();
      const room = getOrCreateRoom(roomId);
      clearTimeout(cleanupTimers.get(roomId));

      socket.data = { roomId, clientId };
      socket.join(`room:${roomId}`);
      roomClients.get(roomId).set(clientId, socket.id);

      const player = room.addPlayer(clientId, name, socket.id);
      socket.emit('joined', { roomId, you: player.id });
      socket.emit('state', room.getStateFor(clientId));
      return { roomId };
    })
  );

  const withRoom = (handler) =>
    guard((payload) => {
      const { roomId, clientId } = socket.data || {};
      const room = rooms.get(roomId);
      if (!room) throw new Error('Комната не найдена.');
      return handler(room, clientId, payload || {});
    });

  socket.on('start', withRoom((room, clientId) => room.start(clientId)));
  socket.on('restart', withRoom((room, clientId) => room.restart(clientId)));
  socket.on('play', withRoom((room, clientId, p) => room.playAction(clientId, p.uid, p.params || {})));
  socket.on('exchange', withRoom((room, clientId, p) => room.exchange(clientId, p.uid, p.targetSeat)));
  socket.on('respondExchange', withRoom((room, clientId, p) => room.respondExchange(clientId, p)));
  socket.on('respondDefense', withRoom((room, clientId, p) => room.respondDefense(clientId, p)));
  socket.on('finishResolve', withRoom((room, clientId, p) => room.finishResolve(clientId, p.uids || [])));

  socket.on('disconnect', () => {
    const { roomId, clientId } = socket.data || {};
    if (!roomId) return;
    const map = roomClients.get(roomId);
    if (map && map.get(clientId) === socket.id) map.delete(clientId);
    const room = rooms.get(roomId);
    if (room) {
      room.markDisconnected(clientId);
      if (room.isEmpty()) scheduleCleanup(roomId);
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n❄  «Нечто» онлайн — сервер запущен`);
  console.log(`   Откройте: http://localhost:${PORT}\n`);
});
