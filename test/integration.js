// Интеграционная проверка через реальные сокеты: 4 клиента входят, хост стартует,
// каждый получает персональное состояние, текущий игрок совершает обмен.
import { io } from 'socket.io-client';

const URL = process.env.URL || 'http://localhost:3000';

function mkClient(cid, name) {
  const sock = io(URL, { transports: ['websocket'] });
  const c = { sock, cid, name, state: null, reveals: 0 };
  sock.on('state', (s) => (c.state = s));
  sock.on('reveal', () => (c.reveals++));
  sock.on('error_msg', (e) => console.log(`[${name}] error:`, e.text));
  return c;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (c, ev, p) => new Promise((res) => c.sock.emit(ev, p, res));

async function main() {
  // создаём комнату
  const res = await fetch(`${URL}/api/new-room`).then((r) => r.json());
  const roomId = res.roomId;
  console.log('Комната:', roomId);

  const clients = ['A', 'B', 'C', 'D'].map((id) => mkClient('cid_' + id, 'Игрок-' + id));
  for (const c of clients) {
    const r = await emit(c, 'join', { roomId, clientId: c.cid, name: c.name });
    if (!r.ok) throw new Error('join failed: ' + r.error);
  }
  await wait(200);
  console.log('Вошли игроки:', clients[0].state.players.length);
  if (clients[0].state.players.length !== 4) throw new Error('ожидалось 4 игрока');

  // старт хостом (первый клиент)
  const sr = await emit(clients[0], 'start', {});
  if (!sr.ok) throw new Error('start failed: ' + sr.error);
  await wait(200);

  // у всех фаза act, ровно один current
  const phases = clients.map((c) => c.state.phase);
  console.log('Фазы:', phases.join(','));
  const currents = clients.filter((c) => c.state.you.isCurrent);
  console.log('Текущих игроков:', currents.length, '→', currents[0]?.name);
  if (currents.length !== 1) throw new Error('должен быть ровно один current');

  // роли видны только себе
  const roles = clients.map((c) => c.state.you.role);
  const thingCount = roles.filter((r) => r === 'thing').length;
  console.log('Роли (видны себе):', roles.join(','), '— Нечто:', thingCount);
  if (thingCount !== 1) throw new Error('должно быть ровно одно Нечто');

  // другие игроки НЕ видят чужих ролей
  const leaked = clients[0].state.players.some((p) => p.id !== clients[0].state.you.id && p.role !== null);
  if (leaked) throw new Error('УТЕЧКА: видна чужая роль!');
  console.log('Скрытность ролей: ✓ (чужие роли = null)');

  // текущий игрок делает обмен с соседом справа
  const cur = currents[0];
  const targetSeat = cur.state.you.neighbors.right;
  const give = cur.state.you.hand[0];
  const ex = await emit(cur, 'exchange', { uid: give.uid, targetSeat });
  if (!ex.ok) throw new Error('exchange failed: ' + ex.error);
  await wait(150);

  // у соседа должно быть ожидание ответа на обмен
  const targetClient = clients.find((c) => c.state.you.seat === targetSeat);
  const pend = targetClient.state.pending;
  console.log('Ожидание у соседа:', pend?.type, 'forYou=', pend?.forYou);
  if (!(pend && pend.type === 'exchange' && pend.forYou)) throw new Error('сосед должен отвечать на обмен');

  // сосед принимает обмен
  const back = targetClient.state.you.hand[0];
  const rr = await emit(targetClient, 'respondExchange', { giveCardUid: back.uid });
  if (!rr.ok) throw new Error('respond failed: ' + rr.error);
  await wait(150);

  // ход перешёл дальше, ожиданий нет
  const moved = clients.some((c) => c.state.you.isCurrent && c.name !== cur.name);
  console.log('Ход перешёл к следующему игроку:', moved);
  if (!moved) throw new Error('ход должен был перейти дальше');

  console.log('\n✅ Интеграционный тест пройден.');
  clients.forEach((c) => c.sock.close());
  process.exit(0);
}

main().catch((e) => {
  console.error('❌', e.message);
  process.exit(1);
});
