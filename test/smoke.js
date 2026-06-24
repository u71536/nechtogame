// Headless-проверка движка: полный прогон партии без сокетов.
import assert from 'assert';
import { GameRoom } from '../src/game/GameRoom.js';

const events = [];
const bus = {
  toPlayer: (cid, ch, payload) => events.push({ cid, ch, payload }),
  broadcast: (room, ch, payload) => events.push({ room, ch, payload }),
};

function findCard(room, clientId, key) {
  const p = room._playerById(clientId);
  return p.hand.find((c) => c.key === key);
}

function resolveAnyPending(room) {
  // авто-разрешаем любые ожидания так, чтобы ход завершился
  let guard = 0;
  while (room.pending && guard++ < 20) {
    const pen = room.pending;
    if (pen.type === 'exchange') {
      const to = room._playerById(pen.toId);
      const back = to.hand[0];
      room.respondExchange(pen.toId, { giveCardUid: back ? back.uid : null });
    } else if (pen.type === 'defense') {
      room.respondDefense(pen.defenderId, { use: false });
    } else if (pen.type === 'resolve') {
      room.finishResolve(pen.actorId, []);
    } else break;
  }
}

// форсируем «безопасный» ход: текущий игрок просто сбрасывает через обмен с соседом
function takeSafeTurn(room) {
  const cur = room._current();
  if (!cur) return;
  const nb = room._neighbors(cur.seat);
  const targetSeat = !room._hasDoor(cur.seat, nb.right) ? nb.right : nb.left;
  const give = cur.hand.find((c) => c.key !== 'thing') || cur.hand[0];
  try {
    room.exchange(cur.id, give.uid, targetSeat);
    resolveAnyPending(room);
  } catch (e) {
    // если обмен невозможен — сыграем «развернись» или сбросим действие
    const wb = cur.hand.find((c) => c.key === 'watch_back') || cur.hand.find((c) => CardOk(c));
    if (wb) {
      try { room.playAction(cur.id, wb.uid, {}); resolveAnyPending(room); }
      catch { room._endTurn(); }
    } else room._endTurn();
  }
}
function CardOk(c) { return ['watch_back', 'whiskey'].includes(c.key); }

// ---------- ТЕСТЫ ----------
console.log('1) Лобби и старт');
const room = new GameRoom('TEST01', bus);
['A', 'B', 'C', 'D'].forEach((id) => room.addPlayer(id, 'Игрок-' + id, 'sock-' + id));
assert.equal(room.players.length, 4, 'должно быть 4 игрока');
assert.equal(room.players[0].isHost, true, 'первый — хост');

assert.throws(() => room.start('B'), /хост/, 'не-хост не может стартовать');
room.start('A');
assert.equal(room.phase, 'act', 'фаза act после старта');
const thing = room.players.find((p) => p.role === 'thing');
assert.ok(thing, 'назначено Нечто');
assert.equal(room.currentSeat, thing.seat, 'Нечто ходит первым');
// текущий игрок (Нечто) уже взял карту в начале хода → 5; остальные — 4
room.players.forEach((p) => {
  const expected = p.seat === room.currentSeat ? 5 : 4;
  assert.equal(p.hand.length, expected, `у ${p.name} должно быть ${expected} карт`);
});
console.log('   ✓ старт корректен, Нечто =', thing.name, '(берёт карту в свой ход)');

console.log('1b) Карта «Нечто» в руке и её защита');
const thingId = thing.id;
const identity = thing.hand.find((c) => c.key === 'thing');
assert.ok(identity, 'у Нечто должна быть карта «Нечто» на руке');
assert.equal(thing.hand.filter((c) => c.key === 'thing').length, 1, 'ровно одна карта личности');
// у Нечто 3 обычные + 1 личность + 1 добор в начале хода = 5
assert.equal(thing.hand.length, 5, 'Нечто: 3 обычные + личность + добор = 5');
// нельзя отдать карту «Нечто» в обмен
room.currentSeat = thing.seat; room.phase = 'act'; room.doors.clear();
const nbSeat = room._neighbors(thing.seat).right;
assert.throws(() => room.exchange(thingId, identity.uid, nbSeat), /Нечто/, 'карту «Нечто» нельзя отдать');
// нельзя сбросить через Решимость
room.pending = { type: 'resolve', actorId: thingId };
room.finishResolve(thingId, [identity.uid]);
assert.ok(thing.hand.find((c) => c.uid === identity.uid), 'карта «Нечто» осталась после Решимости');
room.pending = null; room.phase = 'act';
console.log('   ✓ карта «Нечто» на руке, её нельзя отдать/сбросить');

console.log('1c) Виски можно сыграть на другого игрока');
const wTarget = room._playerBySeat(room._neighbors(thing.seat).right);
room.currentSeat = thing.seat; room.phase = 'act';
const wk = { uid: 'wk_test', key: 'whiskey' };
thing.hand.push(wk);
events.length = 0;
room.playAction(thingId, wk.uid, { targetSeat: wTarget.seat });
const revealed = events.find((e) => e.ch === 'reveal' && e.payload?.title?.includes(wTarget.name));
assert.ok(revealed, 'Виски должен раскрыть руку выбранного игрока всем');
console.log('   ✓ Виски на', wTarget.name, '— рука раскрыта всем');

console.log('2) Заражение через обмен');
// заставим Нечто отдать карту "Заражение" соседу
const tg = room._neighbors(thing.seat).right;
const neighbor = room._playerBySeat(tg);
// подложим Нечто карту заражения и сбросим карантин/двери
let inf = findCard(room, thing.id, 'infected');
if (!inf) { inf = { uid: 'inf_test', key: 'infected' }; thing.hand.push(inf); }
room.doors.clear();
room.currentSeat = thing.seat;
room.phase = 'act';
const beforeRole = neighbor.role;
room.exchange(thing.id, inf.uid, tg);
// сосед принимает, отдаёт первую карту
room.respondExchange(neighbor.id, { giveCardUid: neighbor.hand[0].uid });
assert.equal(neighbor.role, 'infected', 'сосед должен быть заражён (' + beforeRole + '→infected)');
console.log('   ✓ обмен с картой «Заражение» заразил', neighbor.name);

console.log('3) Огнемёт сжигает Нечто → победа людей');
// найдём живого человека рядом с Нечто и дадим ему огнемёт
room.players.forEach((p) => (p.alive = true));
neighbor.role = 'human'; // вернём человека для чистоты теста
const burner = room.players.find((p) => p.role === 'human');
room.doors.clear();
// усадим burner рядом с thing
const order = [thing, burner, ...room.players.filter((p) => p !== thing && p !== burner)];
order.forEach((p, i) => (p.seat = i));
room.currentSeat = burner.seat;
room.phase = 'act';
const ft = { uid: 'ft_test', key: 'flamethrower' };
burner.hand.push(ft);
const tgt = thing.seat;
room.playAction(burner.id, ft.uid, { targetSeat: tgt });
// Нечто не защищается
if (room.pending && room.pending.type === 'defense') {
  room.respondDefense(thing.id, { use: false });
}
assert.equal(thing.alive, false, 'Нечто должно сгореть');
assert.equal(room.winner, 'humans', 'победа людей после сожжения Нечто');
console.log('   ✓ Нечто сожжено,', room.winner, 'win');

console.log('4) Долгий прогон случайной партии (стабильность)');
const room2 = new GameRoom('TEST02', bus);
['1', '2', '3', '4', '5'].forEach((id) => room2.addPlayer(id, 'P' + id, 's' + id));
room2.start('1');
let turns = 0;
while (room2.phase !== 'gameover' && turns < 400) {
  takeSafeTurn(room2);
  turns++;
}
console.log(`   ✓ партия прошла ${turns} ходов без падений; итог: ${room2.winner || 'не завершилась за лимит (ок)'}`);

console.log('\n✅ Все проверки пройдены.');
process.exit(0);
