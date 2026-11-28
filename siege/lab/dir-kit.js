// Direction "kit": the baseline. It wraps the figures the kit draws today
// (drawUnit in siege/src/units.js) behind the lab contract, unchanged, so a
// new style is always seen next to what exists.
//
// THE LAB CONTRACT, as this module reads it (dir-a.js, dir-b.js and dir-c.js
// export the same four names):
//
//   META       { key, name, pitch, pixel }. pixel is 2 or 3: how many screen
//              pixels one stage pixel becomes. The lab sizes every stage
//              canvas from it, so a panel is the same size on screen in
//              every direction.
//   drawFigure (ctx, sx, sy, id, { t = 0, flagged = false, dir = 1 } = {})
//              draws one figure on the low-resolution stage. (sx, sy) are
//              whole stage pixels: sx is the middle of the figure, sy the
//              ground under its feet (the lowest body row is sy - 1). The
//              lab draws back to front, so do not clear anything, and it
//              wraps every call in save() / restore(). t is seconds and the
//              only source of motion; t = 0 has to be the pose a figure is
//              best recognised by, because three of the five panels hold it.
//   SIZE       { [id]: { w, h } } in stage pixels, halo and anything carried
//              included. The lab uses it to warn when a figure does not fit
//              its slot.
//   present    (ctx, width, height), optional. Absent here on purpose: the
//              lab then runs the kit's own dither pass. A module that brings
//              its own present() gets the kit's ground and castle in the
//              same picture, drawn in the kit's flat greys, and has to turn
//              those into its final look as well; kitPresent below is the
//              kit's pass for whoever wants to start from it.
//
// Nothing here reads a clock or a random source.

import { UNITS, drawUnit } from '../src/units.js';
import { createStage } from '../src/draw.js';

export const META = {
  key: 'kit',
  name: 'The kit as it stands',
  pitch: 'The flat two-frame pixel maps the board uses today, unchanged: the baseline every new style is measured against.',
  pixel: 2,
};

/** The eleven ids every direction draws, in line-up order. */
const IDS = ['scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival', 'gatekeeper'];

export function drawFigure(ctx, sx, sy, id, { t = 0, flagged = false, dir = 1 } = {}) {
  // units.js ignores `flagged` for defenders, so the gatekeeper is never pink
  drawUnit(ctx, sx, sy, id, { t, flagged, dir });
}

/** Body size from the kit's catalogue plus its 1 px black halo all round. */
export const SIZE = Object.fromEntries(IDS.map((id) => [id, { w: UNITS[id].w + 2, h: UNITS[id].h + 2 }]));

const scratch = new Map();

/**
 * The kit's dither pass (black, white and pink through a 4x4 ordered matrix)
 * for any 2D context: the same code the stage runs, borrowed through a
 * scratch stage, so it cannot drift from draw.js. Not part of the contract;
 * a direction with its own present() may import it and call it first.
 */
export function kitPresent(ctx, width, height) {
  const key = width + 'x' + height;
  let stage = scratch.get(key);
  if (!stage) {
    stage = createStage(document.createElement('canvas'), { width, height });
    scratch.set(key, stage);
  }
  stage.ctx.drawImage(ctx.canvas, 0, 0);
  stage.present();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(stage.canvas, 0, 0);
  ctx.restore();
}
