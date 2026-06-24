import { CARDS, CARD_KIND, buildDeck } from './cards.js';
import { shuffle, pickRandom, makeCardId } from './util.js';

const HAND_LIMIT = 4;
const MIN_PLAYERS = 4;
const MAX_PLAYERS = 12;
const REACTION_TIMEOUT_MS = 40000; // окно для карт защиты / ответа на обмен
const TURN_TIMEOUT_MS = 150000;    // защита от зависания, если игрок ушёл

// Роли
const ROLE = { HUMAN: 'human', THING: 'thing', INFECTED: 'infected' };

export class GameRoom {
  /**
   * @param {string} id код комнаты
   * @param {object} bus { toPlayer(clientId, channel, payload), broadcast(room, channel, payload) }
   */
  constructor(id, bus) {
    this.id = id;
    this.bus = bus;
    this.players = []; // {id, name, socketId, seat, hand:[{uid,key}], role, alive, connected, isHost, quarantine}
    this.phase = 'lobby'; // lobby | act | exchange-response | defense | resolve | gameover
    this.deck = [];
    this.discard = [];
    this.doors = new Set(); // "a|b" (a<b) — между физическими местами
    this.direction = 1; // 1 по часовой, -1 против
    this.currentSeat = 0;
    this.pending = null; // объект текущего ожидаемого взаимодействия
    this.log = [];
    this.winner = null; // 'humans' | 'thing'
    this._reactionTimer = null;
    this._turnTimer = null;
  }

  // ---------- ИГРОКИ / ЛОББИ ----------

  addPlayer(clientId, name, socketId) {
    let p = this.players.find((x) => x.id === clientId);
    if (p) {
      // переподключение
      p.connected = true;
      p.socketId = socketId;
      if (name) p.name = name;
      this._broadcast();
      return p;
    }
    if (this.phase !== 'lobby') {
      throw new Error('Игра уже идёт — к этой комнате нельзя присоединиться.');
    }
    if (this.players.length >= MAX_PLAYERS) {
      throw new Error('Комната заполнена (максимум 12 игроков).');
    }
    p = {
      id: clientId,
      name: (name || 'Полярник').slice(0, 24),
      socketId,
      seat: this.players.length,
      hand: [],
      role: ROLE.HUMAN,
      alive: true,
      connected: true,
      isHost: this.players.length === 0,
      quarantine: 0,
    };
    this.players.push(p);
    this._pushLog(`${p.name} вошёл на станцию.`);
    this._broadcast();
    return p;
  }

  markDisconnected(clientId) {
    const p = this.players.find((x) => x.id === clientId);
    if (!p) return;
    p.connected = false;
    if (this.phase === 'lobby') {
      // в лобби — убираем совсем
      this.players = this.players.filter((x) => x.id !== clientId);
      this._reassignSeats();
      if (this.players.length && !this.players.some((x) => x.isHost)) {
        this.players[0].isHost = true;
      }
    }
    this._broadcast();
  }

  _reassignSeats() {
    this.players.forEach((p, i) => (p.seat = i));
  }

  start(clientId) {
    const host = this.players.find((x) => x.id === clientId);
    if (!host || !host.isHost) throw new Error('Запустить игру может только хост.');
    if (this.phase !== 'lobby') throw new Error('Игра уже запущена.');
    if (this.players.length < MIN_PLAYERS) {
      throw new Error(`Нужно минимум ${MIN_PLAYERS} игрока, сейчас ${this.players.length}.`);
    }

    this._reassignSeats();
    // колода
    this.deck = shuffle(buildDeck(this.players.length, makeCardId));
    this.discard = [];
    this.doors = new Set();
    this.direction = 1;
    this.winner = null;

    // роли
    this.players.forEach((p) => {
      p.role = ROLE.HUMAN;
      p.alive = true;
      p.quarantine = 0;
      p.hand = [];
    });
    const thing = pickRandom(this.players);
    thing.role = ROLE.THING;

    // раздача: у всех по 4 карты. У Нечто одна из четырёх — карта «Нечто»
    // (её можно увидеть Анализом/Подозрением, но нельзя сыграть/отдать/сбросить).
    for (const p of this.players) {
      const normal = p.role === ROLE.THING ? HAND_LIMIT - 1 : HAND_LIMIT;
      for (let i = 0; i < normal; i++) p.hand.push(this._draw());
    }
    thing.hand.push({ uid: makeCardId(), key: 'thing' });

    this.currentSeat = thing.seat; // Нечто ходит первым
    this.phase = 'act';
    this._pushLog('🚪 Двери станции запечатаны. Игра началась. Среди вас — Нечто…');
    this._beginTurn(true);
  }

  // ---------- ВСПОМОГАТЕЛЬНОЕ ----------

  _draw() {
    if (!this.deck.length) {
      if (!this.discard.length) {
        // совсем пусто — подстраховка
        this.deck = shuffle(buildDeck(this.players.length, makeCardId));
      } else {
        this.deck = shuffle(this.discard.splice(0));
        this._pushLog('Колода замешана заново.');
      }
    }
    return this.deck.pop();
  }

  _toDiscard(card) {
    if (card) this.discard.push(card);
  }

  _playerBySeat(seat) {
    return this.players.find((p) => p.seat === seat);
  }
  _playerById(id) {
    return this.players.find((p) => p.id === id);
  }
  _current() {
    return this._playerBySeat(this.currentSeat);
  }
  _alivePlayers() {
    return this.players.filter((p) => p.alive);
  }
  _maxSeat() {
    return this.players.length;
  }

  // следующее живое место в направлении dir, начиная от fromSeat
  _nextAliveSeat(fromSeat, dir) {
    const n = this._maxSeat();
    for (let step = 1; step <= n; step++) {
      const s = ((fromSeat + dir * step) % n + n) % n;
      const p = this._playerBySeat(s);
      if (p && p.alive) return s;
    }
    return fromSeat;
  }

  // соседи (живые) текущего места
  _neighbors(seat) {
    return {
      left: this._nextAliveSeat(seat, -1),
      right: this._nextAliveSeat(seat, 1),
    };
  }

  _doorKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }
  _hasDoor(a, b) {
    return this.doors.has(this._doorKey(a, b));
  }

  _isAdjacent(seatA, seatB) {
    const { left, right } = this._neighbors(seatA);
    return seatB === left || seatB === right;
  }

  _removeFromHand(player, uid) {
    const i = player.hand.findIndex((c) => c.uid === uid);
    if (i === -1) return null;
    return player.hand.splice(i, 1)[0];
  }

  // Карта «Нечто» — личность: её нельзя сыграть, отдать или сбросить.
  _isLocked(card) {
    return card && card.key === 'thing';
  }
  _assertGivable(card) {
    if (this._isLocked(card)) throw new Error('Карту «Нечто» нельзя отдать или сбросить.');
  }

  _pushLog(text) {
    this.log.push({ text, ts: Date.now() });
    if (this.log.length > 60) this.log.shift();
  }

  // ---------- ХОД ----------

  // Начало хода. Цикл (а не рекурсия): подряд идущие ходы «паники»
  // автоматически проматываются без роста стека вызовов.
  _beginTurn() {
    this._clearReactionTimer();
    let guard = 0;
    while (guard++ < this._maxSeat() * 4 + 8) {
      let player = this._current();
      if (!player || !player.alive) {
        this.currentSeat = this._nextAliveSeat(this.currentSeat, this.direction);
        player = this._current();
        if (!player) return;
      }

      const drawn = this._draw();
      if (drawn && CARDS[drawn.key].kind === CARD_KIND.PANIC) {
        this._pushLog(`${player.name} тянет карту ПАНИКИ: «${CARDS[drawn.key].name}».`);
        this._resolvePanic(drawn, player);
        this._toDiscard(drawn);
        if (this._checkWin()) return;
        if (player.quarantine > 0) player.quarantine -= 1;
        this.currentSeat = this._nextAliveSeat(this.currentSeat, this.direction);
        continue; // ход паники завершён — переходим к следующему игроку
      }

      if (drawn) {
        player.hand.push(drawn);
        this.bus.toPlayer(player.id, 'reveal', {
          title: 'Вы взяли карту',
          cards: [this._cardView(drawn)],
        });
      }
      this.phase = 'act';
      this._pushLog(`Ход игрока ${player.name}.`);
      this._armTurnTimer();
      this._broadcast();
      return;
    }
  }

  _endTurn() {
    this._clearReactionTimer();
    this.pending = null;
    if (this.winner) return;
    // карантин считаем по ходам самого игрока
    const cur = this._current();
    if (cur && cur.quarantine > 0) cur.quarantine -= 1;

    this.currentSeat = this._nextAliveSeat(this.currentSeat, this.direction);
    this._beginTurn();
  }

  _armTurnTimer() {
    this._clearTurnTimer();
    this._turnTimer = setTimeout(() => {
      const cur = this._current();
      if (!cur) return;
      this._pushLog(`${cur.name} слишком долго думает — ход пропущен.`);
      // безопасное авто-действие: сбросить случайную карту (кроме личности «Нечто»)
      const droppable = cur.hand.filter((c) => !this._isLocked(c));
      if (droppable.length) this._toDiscard(this._removeFromHand(cur, pickRandom(droppable).uid));
      this._endTurn();
    }, TURN_TIMEOUT_MS);
  }
  _clearTurnTimer() {
    if (this._turnTimer) clearTimeout(this._turnTimer);
    this._turnTimer = null;
  }
  _armReactionTimer(fn) {
    this._clearReactionTimer();
    this._reactionTimer = setTimeout(fn, REACTION_TIMEOUT_MS);
  }
  _clearReactionTimer() {
    if (this._reactionTimer) clearTimeout(this._reactionTimer);
    this._reactionTimer = null;
  }

  // ---------- ДЕЙСТВИЯ ИГРОКА ----------

  // Разыграть карту действия/препятствия
  playAction(clientId, uid, params = {}) {
    this._assertActor(clientId);
    const player = this._current();
    const card = player.hand.find((c) => c.uid === uid);
    if (!card) throw new Error('Такой карты нет на руке.');
    const def = CARDS[card.key];
    if (![CARD_KIND.ACTION, CARD_KIND.OBSTACLE].includes(def.kind)) {
      throw new Error('Эту карту нельзя разыграть как действие.');
    }
    this._clearTurnTimer();

    switch (card.key) {
      case 'flamethrower':
        return this._actFlamethrower(player, card, params);
      case 'analysis':
        return this._actPeek(player, card, params, 'all');
      case 'suspicion':
        return this._actPeek(player, card, params, 'one');
      case 'whiskey':
        return this._actWhiskey(player, card, params);
      case 'axe':
        return this._actAxe(player, card, params);
      case 'resolve':
        return this._actResolve(player, card);
      case 'swap_seats':
        return this._actMove(player, card, params, 'adjacent');
      case 'run':
        return this._actMove(player, card, params, 'any');
      case 'seduction':
        return this._actSeduction(player, card, params);
      case 'watch_back':
        return this._actWatchBack(player, card);
      case 'barred_door':
        return this._actDoor(player, card, params);
      case 'quarantine':
        return this._actQuarantine(player, card, params);
      default:
        throw new Error('Неизвестная карта.');
    }
  }

  _assertActor(clientId) {
    if (this.phase === 'gameover') throw new Error('Игра окончена.');
    const cur = this._current();
    if (!cur || cur.id !== clientId) throw new Error('Сейчас не ваш ход.');
    if (this.phase !== 'act') throw new Error('Сейчас нельзя совершить это действие.');
  }

  _targetFromParams(player, params, mode) {
    const target = this._playerBySeat(params.targetSeat);
    if (!target || !target.alive) throw new Error('Выберите живого игрока.');
    if (target.id === player.id) throw new Error('Нельзя выбрать самого себя.');
    if (mode === 'adjacent') {
      if (!this._isAdjacent(player.seat, target.seat)) throw new Error('Можно выбрать только соседа.');
      if (this._hasDoor(player.seat, target.seat)) throw new Error('Между вами заколоченная дверь.');
    }
    return target;
  }

  _actFlamethrower(player, card, params) {
    const target = this._targetFromParams(player, params, 'adjacent');
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this._pushLog(`🔥 ${player.name} направляет Огнемёт на ${target.name}!`);
    // окно защиты "Шашлык отменяется"
    this.phase = 'defense';
    this.pending = {
      type: 'defense',
      reactsTo: 'flamethrower',
      defenderId: target.id,
      actorId: player.id,
    };
    this._broadcast();
    this.bus.toPlayer(target.id, 'prompt', {
      kind: 'defense-flamethrower',
      text: `${player.name} поджигает вас! Сыграть «Шашлык отменяется»?`,
    });
    this._armReactionTimer(() => this._resolveFlamethrower(false));
  }

  _resolveFlamethrower(blocked) {
    this._clearReactionTimer();
    const target = this._playerById(this.pending.defenderId);
    if (blocked) {
      this._pushLog(`🧯 ${target.name} тушит пламя — «Шашлык отменяется»!`);
    } else {
      target.alive = false;
      const roleName = this._roleName(target.role);
      this._pushLog(`💀 ${target.name} сожжён. Это был… ${roleName}!`);
      this.bus.broadcast(this.id, 'flash', { text: `${target.name} сожжён. Роль: ${roleName}.` });
      // карты сгоревшего уходят в сброс (карта «Нечто» просто исчезает, не попадая в колоду)
      target.hand.forEach((c) => { if (!this._isLocked(c)) this._toDiscard(c); });
      target.hand = [];
    }
    this.pending = null;
    if (this._checkWin()) return;
    this._endTurn();
  }

  _actPeek(player, card, params, scope) {
    const target = this._targetFromParams(player, params, 'adjacent');
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    let cards;
    if (scope === 'all') {
      cards = target.hand.map((c) => this._cardView(c));
      this._pushLog(`🔬 ${player.name} анализирует руку игрока ${target.name}.`);
    } else {
      const one = pickRandom(target.hand);
      cards = one ? [this._cardView(one)] : [];
      this._pushLog(`🔎 ${player.name} подозревает ${target.name} и заглядывает в одну карту.`);
    }
    this.bus.toPlayer(player.id, 'reveal', {
      title: `Карты игрока ${target.name}`,
      cards,
    });
    this._endTurn();
  }

  _actWhiskey(player, card, params = {}) {
    // Виски можно сыграть на себя или на любого игрока: выбранный
    // раскрывает все свои карты всем (включая возможную карту «Нечто»).
    let target = player;
    if (params.targetSeat !== undefined && params.targetSeat !== null) {
      const t = this._playerBySeat(params.targetSeat);
      if (!t || !t.alive) throw new Error('Выберите живого игрока.');
      target = t;
    }
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    const who = target.id === player.id ? `${player.name} выкладывает свои карты` : `${player.name} заставляет ${target.name} раскрыться (Виски)`;
    this._pushLog(`🥃 ${who}.`);
    const cards = target.hand.map((c) => this._cardView(c));
    this.bus.broadcast(this.id, 'reveal', {
      title: `Рука игрока ${target.name} (Виски)`,
      cards,
      everyone: true,
    });
    this._endTurn();
  }

  _actAxe(player, card, params) {
    // либо снять свой карантин, либо сломать соседнюю дверь
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    if (params.removeQuarantine && player.quarantine > 0) {
      player.quarantine = 0;
      this._pushLog(`🪓 ${player.name} прорубается из карантина.`);
    } else if (params.targetSeat !== undefined) {
      const neighborSeat = params.targetSeat;
      if (!this._hasDoor(player.seat, neighborSeat)) throw new Error('Здесь нет двери.');
      this.doors.delete(this._doorKey(player.seat, neighborSeat));
      this._pushLog(`🪓 ${player.name} выламывает заколоченную дверь.`);
    } else {
      throw new Error('Нечего ломать.');
    }
    this._endTurn();
  }

  _actResolve(player, card) {
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this.phase = 'resolve';
    this.pending = { type: 'resolve', actorId: player.id };
    this._pushLog(`🧠 ${player.name} собирается с мыслями (Решимость).`);
    this._broadcast();
    this.bus.toPlayer(player.id, 'prompt', {
      kind: 'resolve',
      text: 'Сбросьте до 3 карт — столько же доберёте.',
    });
    this._armReactionTimer(() => this._finishResolve(player.id, []));
  }

  finishResolve(clientId, uids = []) {
    if (!this.pending || this.pending.type !== 'resolve' || this.pending.actorId !== clientId) {
      throw new Error('Сейчас нельзя.');
    }
    this._finishResolve(clientId, uids);
  }
  _finishResolve(clientId, uids) {
    this._clearReactionTimer();
    const player = this._playerById(clientId);
    const toDrop = uids.slice(0, 3);
    let n = 0;
    for (const uid of toDrop) {
      const card = player.hand.find((c) => c.uid === uid);
      if (this._isLocked(card)) continue; // карту «Нечто» сбросить нельзя
      const c = this._removeFromHand(player, uid);
      if (c) {
        this._toDiscard(c);
        n++;
      }
    }
    const fresh = [];
    for (let i = 0; i < n; i++) {
      const d = this._draw();
      if (d) {
        player.hand.push(d);
        fresh.push(this._cardView(d));
      }
    }
    this._pushLog(`${player.name} меняет ${n} карт(ы).`);
    if (fresh.length) this.bus.toPlayer(player.id, 'reveal', { title: 'Новые карты', cards: fresh });
    this.pending = null;
    this._endTurn();
  }

  _actMove(player, card, params, mode) {
    const target = this._targetFromParams(player, params, mode === 'adjacent' ? 'adjacent' : 'any');
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this._pushLog(`${CARDS[card.key].icon} ${player.name} хочет поменяться местами с ${target.name}.`);
    this.phase = 'defense';
    this.pending = {
      type: 'defense',
      reactsTo: 'move',
      defenderId: target.id,
      actorId: player.id,
    };
    this._broadcast();
    this.bus.toPlayer(target.id, 'prompt', {
      kind: 'defense-move',
      text: `${player.name} меняется с вами местами. Сыграть «Мимо!»?`,
    });
    this._armReactionTimer(() => this._resolveMove(false));
  }

  _resolveMove(blocked) {
    this._clearReactionTimer();
    const actor = this._playerById(this.pending.actorId);
    const target = this._playerById(this.pending.defenderId);
    if (blocked) {
      this._pushLog(`💨 ${target.name} уворачивается — «Мимо!». Перемещение отменено.`);
    } else {
      const tmp = actor.seat;
      actor.seat = target.seat;
      target.seat = tmp;
      this.currentSeat = actor.seat; // ход продолжает тот же игрок, на новом месте
      this._pushLog(`${actor.name} и ${target.name} поменялись местами.`);
    }
    this.pending = null;
    this._endTurn();
  }

  _actSeduction(player, card, params) {
    // обмен с любым игроком (не только соседом)
    const giveUid = params.cardUid;
    const target = this._playerBySeat(params.targetSeat);
    if (!target || !target.alive || target.id === player.id) throw new Error('Выберите живого игрока.');
    const give = giveUid ? player.hand.find((c) => c.uid === giveUid && c.uid !== card.uid) : null;
    if (!give) throw new Error('Выберите карту для обмена.');
    this._assertGivable(give);
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this._pushLog(`💋 ${player.name} соблазняет ${target.name} на обмен.`);
    this._startExchange(player, give, target);
  }

  // Обычный обмен (альтернатива действию)
  exchange(clientId, uid, targetSeat) {
    this._assertActor(clientId);
    const player = this._current();
    const give = player.hand.find((c) => c.uid === uid);
    if (!give) throw new Error('Такой карты нет на руке.');
    this._assertGivable(give);
    const target = this._playerBySeat(targetSeat);
    if (!target || !target.alive) throw new Error('Выберите живого соседа.');
    if (target.id === player.id) throw new Error('Нельзя обменяться с собой.');
    if (!this._isAdjacent(player.seat, target.seat)) throw new Error('Обмен возможен только с соседом.');
    if (this._hasDoor(player.seat, target.seat)) throw new Error('Между вами заколоченная дверь.');
    this._clearTurnTimer();
    this._startExchange(player, give, target);
  }

  _startExchange(player, giveCard, target) {
    this._removeFromHand(player, giveCard.uid); // карта «висит» в обмене
    this.phase = 'exchange-response';
    this.pending = {
      type: 'exchange',
      fromId: player.id,
      toId: target.id,
      offer: giveCard,
    };
    this._broadcast();
    this.bus.toPlayer(target.id, 'prompt', {
      kind: 'exchange',
      text: `${player.name} предлагает вам обмен. Принять и отдать карту в ответ, либо сыграть «Нет, спасибо»/«Ужас».`,
    });
    this._armReactionTimer(() => {
      // авто: принять, отдать случайную карту
      const t = this._playerById(this.pending.toId);
      const back = pickRandom(t.hand);
      this._resolveExchangeAccept(back ? back.uid : null);
    });
  }

  // Ответ цели на обмен
  respondExchange(clientId, payload = {}) {
    if (!this.pending || this.pending.type !== 'exchange' || this.pending.toId !== clientId) {
      throw new Error('Сейчас вы не отвечаете на обмен.');
    }
    if (payload.defenseUid) {
      const target = this._playerById(clientId);
      const def = target.hand.find((c) => c.uid === payload.defenseUid);
      if (!def) throw new Error('Нет такой карты защиты.');
      if (def.key === 'no_thanks') return this._resolveExchangeNoThanks(def);
      if (def.key === 'terror') return this._resolveExchangeTerror(def);
      throw new Error('Эта карта не подходит как ответ на обмен.');
    }
    return this._resolveExchangeAccept(payload.giveCardUid);
  }

  _resolveExchangeNoThanks(defCard) {
    this._clearReactionTimer();
    const from = this._playerById(this.pending.fromId);
    const to = this._playerById(this.pending.toId);
    this._removeFromHand(to, defCard.uid);
    this._toDiscard(defCard);
    // карта возвращается инициатору
    from.hand.push(this.pending.offer);
    this.direction *= -1;
    this._pushLog(`🙅 ${to.name}: «Нет, спасибо!» Обмен отменён, направление хода изменилось.`);
    this.pending = null;
    this._endTurn();
  }

  _resolveExchangeTerror(defCard) {
    this._clearReactionTimer();
    const from = this._playerById(this.pending.fromId);
    const to = this._playerById(this.pending.toId);
    this._removeFromHand(to, defCard.uid);
    this._toDiscard(defCard);
    from.hand.push(this.pending.offer); // обмен отменён, карта возвращается
    // защищающийся подсматривает случайную карту инициатора
    const peek = pickRandom(from.hand);
    this.bus.toPlayer(to.id, 'reveal', {
      title: `Вы в ужасе заглянули в карты ${from.name}`,
      cards: peek ? [this._cardView(peek)] : [],
    });
    this._pushLog(`😱 ${to.name} играет «Ужас»: обмен сорван, ${to.name} подсмотрел карту.`);
    this.pending = null;
    this._endTurn();
  }

  _resolveExchangeAccept(giveBackUid) {
    this._clearReactionTimer();
    const from = this._playerById(this.pending.fromId);
    const to = this._playerById(this.pending.toId);
    const offer = this.pending.offer;
    if (giveBackUid && this._isLocked(to.hand.find((c) => c.uid === giveBackUid))) {
      throw new Error('Карту «Нечто» нельзя отдать в ответ.');
    }
    const back = giveBackUid ? this._removeFromHand(to, giveBackUid) : null;

    // совершаем обмен
    to.hand.push(offer);
    if (back) from.hand.push(back);

    // карантин: обмен в открытую
    const exposed = from.quarantine > 0 || to.quarantine > 0;
    if (exposed) {
      this.bus.broadcast(this.id, 'reveal', {
        title: `Обмен под карантином: ${from.name} ⇄ ${to.name}`,
        cards: [this._cardView(offer), back ? this._cardView(back) : { name: '—', icon: '∅' }],
        everyone: true,
      });
      this._pushLog(`☣️ Карантинный обмен ${from.name} ⇄ ${to.name} прошёл в открытую.`);
    } else {
      this._pushLog(`🤝 ${from.name} и ${to.name} обменялись картами.`);
    }

    // заражение
    this._maybeInfect(to, offer, from);
    if (back) this._maybeInfect(from, back, to);

    this.pending = null;
    if (this._checkWin()) return;
    this._endTurn();
  }

  _maybeInfect(receiver, card, giver) {
    if (card.key !== 'infected') return;
    if (![ROLE.THING, ROLE.INFECTED].includes(giver.role)) return;
    if (receiver.role === ROLE.THING) return;
    if (receiver.role === ROLE.INFECTED) return;
    receiver.role = ROLE.INFECTED;
    this._pushLog(`🦠 Кто-то был заражён…`);
    this.bus.toPlayer(receiver.id, 'flash', {
      text: 'Вы ЗАРАЖЕНЫ! Теперь вы в команде Нечто. Защищайте Нечто и заражайте остальных.',
    });
    // заражённый узнаёт, кто Нечто
    const thing = this.players.find((p) => p.role === ROLE.THING);
    if (thing) this.bus.toPlayer(receiver.id, 'knowThing', { name: thing.name, seat: thing.seat });
  }

  _actWatchBack(player, card) {
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this.direction *= -1;
    this._pushLog(`🔃 ${player.name} разворачивает ход (направление сменилось).`);
    this._endTurn();
  }

  _actDoor(player, card, params) {
    const target = this._targetFromParams(player, params, 'adjacent');
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    this.doors.add(this._doorKey(player.seat, target.seat));
    this._pushLog(`🚪 ${player.name} заколачивает дверь между собой и ${target.name}.`);
    this._endTurn();
  }

  _actQuarantine(player, card, params) {
    const target = this._targetFromParams(player, params, 'adjacent');
    this._removeFromHand(player, card.uid);
    this._toDiscard(card);
    target.quarantine = 2;
    this._pushLog(`☣️ ${player.name} помещает ${target.name} в карантин (2 хода).`);
    this._endTurn();
  }

  // ---------- ОТВЕТЫ НА ЗАЩИТУ (огнемёт / перемещение) ----------

  respondDefense(clientId, payload = {}) {
    if (!this.pending || this.pending.type !== 'defense' || this.pending.defenderId !== clientId) {
      throw new Error('Сейчас вы не можете защищаться.');
    }
    const defender = this._playerById(clientId);
    if (payload.use && payload.defenseUid) {
      const def = defender.hand.find((c) => c.uid === payload.defenseUid);
      if (!def) throw new Error('Нет такой карты защиты.');
      const need = this.pending.reactsTo === 'flamethrower' ? 'no_barbecue' : 'missed';
      if (def.key !== need) throw new Error('Эта карта здесь не сработает.');
      this._removeFromHand(defender, def.uid);
      this._toDiscard(def);
      if (this.pending.reactsTo === 'flamethrower') return this._resolveFlamethrower(true);
      return this._resolveMove(true);
    }
    // отказ от защиты
    if (this.pending.reactsTo === 'flamethrower') return this._resolveFlamethrower(false);
    return this._resolveMove(false);
  }

  // ---------- ПАНИКА ----------

  _resolvePanic(card, player) {
    const alive = this._alivePlayers();
    switch (card.key) {
      case 'revelations': {
        for (const p of alive) {
          const c = pickRandom(p.hand);
          if (c) {
            this.bus.broadcast(this.id, 'reveal', {
              title: `Откровения: карта игрока ${p.name}`,
              cards: [this._cardView(c)],
              everyone: true,
            });
          }
        }
        this._pushLog('🌀 Откровения: все приоткрыли по карте.');
        break;
      }
      case 'chain_reaction': {
        for (const p of alive) {
          const leftSeat = this._nextAliveSeat(p.seat, -1);
          const left = this._playerBySeat(leftSeat);
          const c = pickRandom(p.hand);
          if (c && left) {
            this.bus.toPlayer(left.id, 'reveal', {
              title: `Цепная реакция: ${p.name} показал вам карту`,
              cards: [this._cardView(c)],
            });
          }
        }
        this._pushLog('⛓️ Цепная реакция: все шепнули карту соседу слева.');
        break;
      }
      case 'get_out': {
        // все живые сдвигаются на одно место по часовой
        const aliveSeats = alive.map((p) => p.seat).sort((a, b) => a - b);
        const ids = aliveSeats.map((s) => this._playerBySeat(s).id);
        const rotated = [ids[ids.length - 1], ...ids.slice(0, -1)];
        aliveSeats.forEach((s, i) => {
          this._playerById(rotated[i]).seat = s;
        });
        this.currentSeat = player.seat; // сам игрок мог сместиться — берём актуальное
        this._pushLog('🚨 Все наружу! Полярники сдвинулись на место по часовой.');
        break;
      }
      default:
        break;
    }
  }

  // ---------- ПОБЕДА ----------

  _checkWin() {
    const alive = this._alivePlayers();
    const thing = this.players.find((p) => p.role === ROLE.THING);
    if (!thing || !thing.alive) {
      this._declareWinner('humans', 'Нечто сожжено! Люди выжили.');
      return true;
    }
    const allInfected = alive.every((p) => p.role === ROLE.THING || p.role === ROLE.INFECTED);
    if (allInfected) {
      this._declareWinner('thing', 'Все выжившие заражены. Нечто победило.');
      return true;
    }
    return false;
  }

  _declareWinner(side, reason) {
    this.winner = side;
    this.phase = 'gameover';
    this._clearReactionTimer();
    this._clearTurnTimer();
    this.pending = null;
    this._pushLog(`🏁 ${reason}`);
    this._broadcast();
  }

  restart(clientId) {
    const host = this.players.find((x) => x.id === clientId);
    if (!host || !host.isHost) throw new Error('Перезапустить может только хост.');
    this.phase = 'lobby';
    this.winner = null;
    this.pending = null;
    this.deck = [];
    this.discard = [];
    this.doors = new Set();
    this.direction = 1;
    this.players.forEach((p) => {
      p.hand = [];
      p.role = ROLE.HUMAN;
      p.alive = true;
      p.quarantine = 0;
    });
    this._reassignSeats();
    this._pushLog('Возвращение в лобби. Готовьтесь к новой партии.');
    this._broadcast();
  }

  // ---------- ВИДЫ / СЕРИАЛИЗАЦИЯ ----------

  _roleName(role) {
    if (role === ROLE.THING) return 'Нечто';
    if (role === ROLE.INFECTED) return 'Заражённый';
    return 'Человек';
  }

  _cardView(card) {
    const def = CARDS[card.key];
    return { uid: card.uid, key: card.key, name: def.name, icon: def.icon, kind: def.kind, desc: def.desc };
  }

  isEmpty() {
    return this.players.length === 0 || this.players.every((p) => !p.connected);
  }

  _broadcast() {
    for (const p of this.players) {
      if (p.connected) this.bus.toPlayer(p.id, 'state', this.getStateFor(p.id));
    }
  }

  getStateFor(clientId) {
    const me = this._playerById(clientId);
    const cur = this._current();
    const neighbors = me && this.phase !== 'lobby' ? this._neighbors(me.seat) : { left: null, right: null };

    const publicPlayers = this.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        alive: p.alive,
        connected: p.connected,
        isHost: p.isHost,
        handCount: p.hand.length,
        quarantine: p.quarantine,
        // роль раскрывается только для выбывших или в конце игры
        role: !p.alive || this.phase === 'gameover' ? p.role : null,
        isCurrent: cur ? p.seat === cur.seat : false,
      }));

    const pending = this._pendingView(clientId);

    return {
      roomId: this.id,
      phase: this.phase,
      direction: this.direction,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      players: publicPlayers,
      doors: Array.from(this.doors),
      currentSeat: this.currentSeat,
      winner: this.winner,
      log: this.log.slice(-30),
      pending,
      you: me
        ? {
            id: me.id,
            name: me.name,
            seat: me.seat,
            role: this.phase === 'lobby' ? null : me.role,
            alive: me.alive,
            isHost: me.isHost,
            quarantine: me.quarantine,
            hand: me.hand.map((c) => this._cardView(c)),
            isCurrent: cur ? cur.seat === me.seat : false,
            neighbors: {
              left: neighbors.left,
              right: neighbors.right,
              leftDoor: neighbors.left != null ? this._hasDoor(me.seat, neighbors.left) : false,
              rightDoor: neighbors.right != null ? this._hasDoor(me.seat, neighbors.right) : false,
            },
          }
        : null,
      config: { min: MIN_PLAYERS, max: MAX_PLAYERS, handLimit: HAND_LIMIT },
    };
  }

  _pendingView(clientId) {
    if (!this.pending) return null;
    const base = { type: this.pending.type };
    if (this.pending.type === 'exchange') {
      return {
        ...base,
        forYou: this.pending.toId === clientId,
        fromName: this._playerById(this.pending.fromId)?.name,
        toName: this._playerById(this.pending.toId)?.name,
      };
    }
    if (this.pending.type === 'defense') {
      return {
        ...base,
        reactsTo: this.pending.reactsTo,
        forYou: this.pending.defenderId === clientId,
        actorName: this._playerById(this.pending.actorId)?.name,
        defenderName: this._playerById(this.pending.defenderId)?.name,
      };
    }
    if (this.pending.type === 'resolve') {
      return { ...base, forYou: this.pending.actorId === clientId };
    }
    return base;
  }
}
