// Небольшие утилиты движка.

// Тасование Фишера–Йетса (на месте), возвращает тот же массив.
export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function pickRandom(arr) {
  if (!arr.length) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

// Простой генератор коротких идентификаторов карт (uid).
let counter = 0;
export function makeCardId() {
  counter += 1;
  return `c${counter}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}
