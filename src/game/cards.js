// Определения карт игры «Нечто».
// Каждая карта описывается данными — движок (GameRoom) интерпретирует их по `kind`/`key`.
//
// kind:
//   'thing'    — идентичность «Нечто» (раздаётся при старте, не входит в колоду добора)
//   'infected' — карта заражения (передаётся при обмене только от Нечто/Заражённого)
//   'action'   — разыгрывается в свой ход вместо обмена
//   'obstacle' — выкладывается на стол (двери/карантин)
//   'defense'  — разыгрывается в ответ, когда вас выбрали целью
//   'panic'    — «паника»: срабатывает немедленно при доборе

export const CARD_KIND = {
  THING: 'thing',
  INFECTED: 'infected',
  ACTION: 'action',
  OBSTACLE: 'obstacle',
  DEFENSE: 'defense',
  PANIC: 'panic',
};

// Справочник всех карт.
export const CARDS = {
  // — Идентичность —
  thing: {
    key: 'thing',
    kind: CARD_KIND.THING,
    name: 'Нечто',
    icon: '👁',
    desc: 'Вы — Нечто. Заражайте людей при обмене, передавая карту «Заражение». Победа, когда все живые заражены.',
  },

  // — Заражение —
  infected: {
    key: 'infected',
    kind: CARD_KIND.INFECTED,
    name: 'Заражение',
    icon: '🦠',
    desc: 'Только Нечто (или Заражённый) может передать эту карту при обмене, чтобы заразить соседа.',
  },

  // — Действия —
  flamethrower: {
    key: 'flamethrower',
    kind: CARD_KIND.ACTION,
    name: 'Огнемёт',
    icon: '🔥',
    target: 'adjacent',
    desc: 'Сожгите соседа слева или справа. Он выбывает из игры (его роль раскрывается).',
  },
  analysis: {
    key: 'analysis',
    kind: CARD_KIND.ACTION,
    name: 'Анализ',
    icon: '🔬',
    target: 'adjacent',
    desc: 'Тайно посмотрите все карты на руке у соседа.',
  },
  suspicion: {
    key: 'suspicion',
    kind: CARD_KIND.ACTION,
    name: 'Подозрение',
    icon: '🔎',
    target: 'adjacent',
    desc: 'Тайно посмотрите одну случайную карту с руки соседа.',
  },
  whiskey: {
    key: 'whiskey',
    kind: CARD_KIND.ACTION,
    name: 'Виски',
    icon: '🥃',
    target: 'any-self',
    desc: 'Выбранный игрок (вы или любой другой) показывает все свои карты всем.',
  },
  axe: {
    key: 'axe',
    kind: CARD_KIND.ACTION,
    name: 'Топор',
    icon: '🪓',
    target: 'door',
    desc: 'Сломайте заколоченную дверь рядом с собой или снимите с себя карантин.',
  },
  resolve: {
    key: 'resolve',
    kind: CARD_KIND.ACTION,
    name: 'Решимость',
    icon: '🧠',
    target: 'self',
    desc: 'Сбросьте до 3 карт с руки и доберите столько же.',
  },
  swap_seats: {
    key: 'swap_seats',
    kind: CARD_KIND.ACTION,
    name: 'Смена мест',
    icon: '🔁',
    target: 'adjacent',
    desc: 'Поменяйтесь местами с соседом (если между вами нет двери).',
  },
  run: {
    key: 'run',
    kind: CARD_KIND.ACTION,
    name: 'Беги!',
    icon: '🏃',
    target: 'any',
    desc: 'Поменяйтесь местами с любым игроком за столом.',
  },
  seduction: {
    key: 'seduction',
    kind: CARD_KIND.ACTION,
    name: 'Соблазнение',
    icon: '💋',
    target: 'any',
    desc: 'Обменяйтесь картой с любым игроком, а не только с соседом.',
  },
  watch_back: {
    key: 'watch_back',
    kind: CARD_KIND.ACTION,
    name: 'Развернись',
    icon: '🔃',
    target: 'self',
    desc: 'Смените направление хода за столом на противоположное.',
  },

  // — Препятствия (на стол) —
  barred_door: {
    key: 'barred_door',
    kind: CARD_KIND.OBSTACLE,
    name: 'Заколоченная дверь',
    icon: '🚪',
    target: 'adjacent',
    desc: 'Заблокируйте обмен и перемещение между вами и соседом, пока дверь не сломают.',
  },
  quarantine: {
    key: 'quarantine',
    kind: CARD_KIND.OBSTACLE,
    name: 'Карантин',
    icon: '☣️',
    target: 'adjacent',
    desc: 'Поместите соседа в карантин на 2 его хода: его обмены проходят в открытую.',
  },

  // — Защита (в ответ) —
  no_barbecue: {
    key: 'no_barbecue',
    kind: CARD_KIND.DEFENSE,
    name: 'Шашлык отменяется',
    icon: '🧯',
    reactsTo: 'flamethrower',
    desc: 'Отмените направленный на вас Огнемёт.',
  },
  no_thanks: {
    key: 'no_thanks',
    kind: CARD_KIND.DEFENSE,
    name: 'Нет, спасибо',
    icon: '🙅',
    reactsTo: 'exchange',
    desc: 'Откажитесь принять карту при обмене. Обмен отменяется, направление хода меняется.',
  },
  terror: {
    key: 'terror',
    kind: CARD_KIND.DEFENSE,
    name: 'Ужас',
    icon: '😱',
    reactsTo: 'exchange',
    desc: 'Когда с вами хотят обменяться: отмените обмен и тайно подсмотрите карту инициатора.',
  },
  missed: {
    key: 'missed',
    kind: CARD_KIND.DEFENSE,
    name: 'Мимо!',
    icon: '💨',
    reactsTo: 'move',
    desc: 'Отмените «Смена мест» или «Беги!», направленные на вас.',
  },

  // — Паника (срабатывает при доборе) —
  revelations: {
    key: 'revelations',
    kind: CARD_KIND.PANIC,
    name: 'Откровения',
    icon: '🌀',
    desc: 'Паника! Каждый игрок открывает одну случайную карту со своей руки всем.',
  },
  chain_reaction: {
    key: 'chain_reaction',
    kind: CARD_KIND.PANIC,
    name: 'Цепная реакция',
    icon: '⛓️',
    desc: 'Паника! Каждый игрок тайно показывает одну карту своему соседу слева.',
  },
  get_out: {
    key: 'get_out',
    kind: CARD_KIND.PANIC,
    name: 'Все наружу!',
    icon: '🚨',
    desc: 'Паника! Все игроки одновременно сдвигаются на одно место по часовой стрелке.',
  },
};

// Список ключей действий/защит/препятствий, формирующих основную колоду (без идентичности).
// Возвращает массив инстансов карт {uid, key} с учётом числа игроков.
export function buildDeck(playerCount, makeId) {
  const n = Math.max(4, playerCount);

  // Базовые количества (примерно масштабируются под партию 4–12 игроков).
  const composition = {
    // действия
    flamethrower: 2 + Math.floor(n / 4),
    analysis: 2,
    suspicion: 4,
    whiskey: 1,
    axe: 2,
    resolve: 3,
    swap_seats: 3,
    run: 2,
    seduction: 2,
    watch_back: 2,
    // препятствия
    barred_door: 2,
    quarantine: 1,
    // защита
    no_barbecue: 2,
    no_thanks: 3,
    terror: 2,
    missed: 2,
    // заражение — масштабируется от числа игроков
    infected: Math.max(3, n - 1),
    // паника
    revelations: 1,
    chain_reaction: 1,
    get_out: 1,
  };

  const deck = [];
  for (const [key, count] of Object.entries(composition)) {
    for (let i = 0; i < count; i++) {
      deck.push({ uid: makeId(), key });
    }
  }
  return deck;
}

export function cardInfo(key) {
  return CARDS[key];
}
