// What is attacking right now: the card in the black space left of the board in
// the talk view, so the room can follow which attacker is coming and what real
// attack it stands for. Pure, apart from paint().
//
//   attackNow(events, t, hold) -> { event, fresh } | null
//       the attack visitor that started last at or before t (events sorted by
//       t, as show.events is); fresh while it started at most `hold` seconds
//       ago, after that the card keeps it, dimmed, until the next one comes.
//   nowWords(event)            -> { name, real, family, wave }  from cast.js
//   paint(ctx, event, t)       -> the attacker's own sprite, walking

import { CAST } from "./cast.js";
import { isAttack } from "./rules.js";
import { drawFigure } from "./figures.js";

export const HOLD_S = 6;

export function attackNow(events, t, hold = HOLD_S) {
  let last = null;
  for (const e of events ?? []) {
    if (e.t > t) break;
    if (isAttack(e.truth)) last = e;
  }
  return last ? { event: last, fresh: t - last.t <= hold } : null;
}

export function nowWords(event) {
  const c = CAST[event.truth];
  return { name: c.name, real: c.real, family: c.family, wave: event.wave ?? null };
}

/** The attacker's sprite on a small canvas, feet near the bottom middle, walking with t. */
export function paint(ctx, event, t) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  drawFigure(ctx, Math.round(width / 2), height - 6, event.truth, { t, walkT: t });
}
