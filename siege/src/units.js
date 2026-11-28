// Every unit on the board, drawn in code as tiny pixel maps.
//
// Pixel alphabet used by the maps below:
//   .  empty
//   #  body  (white; pink when the lookout has flagged the unit)
//   o  ink   (black detail inside the body)
//   p  trim  (always white: the thing a figure carries, so it still shows
//             on a pink body)
// Pink is spent on one thing only: a body the lookout has called out. Nothing
// is pink at rest, and a defender is never pink.
//
// A black halo is added around every sprite automatically so it reads on any
// ground: 1 px normally, 2 px for units that stand on white stone, and 2 px
// on the sides and underneath for flagged units so that pink bodies standing
// in a knot stay apart. Holes fully enclosed by a sprite are filled black, so
// nothing behind shows through. Sprites are baked to small offscreen canvases
// the first time they are drawn, so drawUnit is one drawImage call.
//
// All art faces right. dir = -1 mirrors it. Anything that tells two units
// apart therefore has to be about how the kit sits on the figure, never about
// which side of the screen it is on.
//
// The swarm and the festival crowd are formations: one sprite is a knot of
// four figures, so a road never has to carry dozens of overlapping singles.

const PINK = [243, 134, 161];
const WHITE = [255, 255, 255];

class Grid {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.d = new Array(w * h).fill('.');
  }
  px(x, y, c = '#') {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = c;
    return this;
  }
  rect(x, y, w, h, c = '#') {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c);
    return this;
  }
  line(x0, y0, x1, y1, c = '#') {
    let dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.px(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return this;
  }
  /** Paste rows of pixel art with its top-left at (x, y). swap renames characters. */
  art(x, y, rows, swap) {
    for (let j = 0; j < rows.length; j++) {
      const row = rows[j];
      for (let i = 0; i < row.length; i++) {
        let c = row[i];
        if (c === '.' || c === ' ') continue;
        if (swap && swap[c]) c = swap[c];
        this.px(x + i, y + j, c);
      }
    }
    return this;
  }
  /** Paste art like art(), but cut a 1 px ink keyline around it first, so it stays apart from whatever it overlaps. */
  stamp(x, y, rows, swap) {
    for (let j = 0; j < rows.length; j++) {
      for (let i = 0; i < rows[j].length; i++) {
        const c = rows[j][i];
        if (c === '.' || c === ' ') continue;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const X = x + i + a, Y = y + j + b;
          if (X >= 0 && Y >= 0 && X < this.w && Y < this.h && this.d[Y * this.w + X] !== '.') this.d[Y * this.w + X] = 'o';
        }
      }
    }
    return this.art(x, y, rows, swap);
  }
}

/** A sprite made of two hand-written frames, bottom-aligned in a w x h grid. */
function frames(w, h, a, b, swap) {
  return (frame) => {
    const rows = frame ? b : a;
    return new Grid(w, h).art(0, h - rows.length, rows, swap);
  };
}

// ---------------------------------------------------------------- foot units

const VILLAGER = [
  [
    '..##...',
    '.#####.',
    '..###..',
    '.####..',
    '##.###.',
    '##.##..',
    '.#.##..',
    '..###..',
    '..#.#..',
    '.#...#.',
  ],
  [
    '..##...',
    '.#####.',
    '..###..',
    '.####..',
    '##.##..',
    '##.###.',
    '.#.##..',
    '..###..',
    '...#...',
    '..##...',
  ],
];

// The swarm and the festival crowd are the same small figure with one arm up,
// four to a knot. What differs is the shape of what they carry: a torch flame
// is a compact 2 x 2 block floating clear of the fist (it leans left, then
// right, and throws a spark, but never shrinks), a festival pennant is a long
// triangle on a taller pole, attached and trailing back over the head.
const TORCH = [
  [
    '...pp.',
    '...pp.',
    '......',
    '....#.',
    '.#..#.',
    '###.#.',
    '.####.',
    '.##...',
    '.#.#..',
    '#..#..',
  ],
  [
    '..p...',
    '......',
    '....pp',
    '....pp',
    '......',
    '....#.',
    '.#..#.',
    '###.#.',
    '.####.',
    '.##...',
    '.##...',
    '.#.#..',
  ],
];

const PENNANT = [
  [
    'pppp#.',
    '.ppp#.',
    '..pp#.',
    '....#.',
    '....#.',
    '....#.',
    '.#..#.',
    '###.#.',
    '.####.',
    '.##...',
    '.#.#..',
    '#..#..',
  ],
  [
    '.ppp#.',
    'pppp#.',
    '..pp#.',
    '....#.',
    '....#.',
    '....#.',
    '.#..#.',
    '###.#.',
    '.####.',
    '.##...',
    '.##...',
    '.#.#..',
  ],
];

/** Four of the same figure in a loose knot: two behind, two in front, out of step. */
function knot(poses) {
  const tall = Math.max(poses[0].length, poses[1].length);
  const spots = [[5, 0], [15, 0], [0, 4], [10, 4]]; // back row first
  return (frame) => {
    const g = new Grid(21, tall + 4);
    spots.forEach(([x, y], n) => {
      const rows = poses[(n + frame) % 2];
      g.stamp(x, y + tall - rows.length, rows);
    });
    return g;
  };
}

// Light and low: a runner leaning far forward with a cloak streaming out
// behind. No weapon line, so the only long horizontal shape on the road.
const SCOUTS = [
  [
    '.........##.',
    '.........##.',
    '.......###..',
    '.....#####.#',
    '...######.#.',
    '#########...',
    '....####....',
    '...##.##....',
    '..##...##...',
    '.##.....##..',
  ],
  [
    '.........##.',
    '.........##.',
    '.......###..',
    '.....######.',
    '..#######.#.',
    '.#######....',
    '.....###....',
    '.....##.....',
    '....###.....',
    '....#.##....',
  ],
];

// The heaviest thing on foot, and the only one that charges: the body leans
// into it, a long lance is levelled straight ahead at shoulder height, a kite
// shield leads and a plume streams back off the helm. The second frame is a
// long stride, so the charge reads as a charge.
const KNIGHTS = [
  [
    '....qq............',
    '......####........',
    '......#oo#........',
    '......####.###....',
    '.#################',
    '....######.#oo#...',
    '...######..#oo#...',
    '...######..####...',
    '..######....##....',
    '..#####.....#.....',
    '..###.###.........',
    '.###....###.......',
    '.##.......##......',
    '###.......###.....',
  ],
  [
    '.....qq...........',
    '......####........',
    '......#oo#........',
    '......####.###....',
    '..################',
    '....######.#oo#...',
    '...######..#oo#...',
    '...######..####...',
    '..######....##....',
    '..#####.....#.....',
    '...####...........',
    '...###............',
    '..####............',
    '..##.##...........',
  ],
];

// They shoot over the wall: the bow is a closed D tilted up 45 degrees (thick
// limb, thin straight string), with the arrow sticking out past it. The D
// stays whole in both frames; on the second the arrow has gone.
function archers(frame) {
  const g = new Grid(14, 14);
  // the man, leaning back a little to aim high
  g.art(0, 5, frame
    ? ['.##.', '.##.', '###.', '####', '.##.', '.##.', '.##.', '..#.', '.##.']
    : ['.##.', '.##.', '###.', '####', '.##.', '.##.', '.##.', '.#.#', '#..#']);
  // the limb: a thick quarter-round from top-left over to bottom-right
  g.rect(5, 1, 5, 2).rect(10, 2, 2, 2).rect(11, 3, 2, 6);
  g.px(10, 1, '.').px(12, 3, '.');
  // the string closes the D
  g.line(5, 2, 11, 8);
  if (!frame) {
    // drawn: the arrow runs up through the D and out past the limb
    g.line(5, 8, 13, 0, 'p');
  } else {
    g.px(4, 8).px(5, 7);
  }
  return g;
}

// The defenders' own foot soldier: plume at the back of the helmet, spear
// carried in front. q is the plume.
const SOLDIER = [
  [
    'q....#..',
    '.q...###',
    '.###.##.',
    '.##o.#..',
    '.###.#..',
    '######..',
    '.###.#..',
    '.ooo.#..',
    '.###.#..',
    '.###.#..',
    '.#.#.#..',
    '.#.#.#..',
  ],
  [
    '.q...#..',
    '.q...###',
    '.###.##.',
    '.##o.#..',
    '.###.#..',
    '.#####..',
    '####.#..',
    '.ooo.#..',
    '.###.#..',
    '.###.#..',
    '..#..#..',
    '.##..#..',
  ],
];

// The impostor wears the same kit, put on wrong: his spear is upside down
// (pennant at the foot, bare butt at the top) and his plume stands up at the
// front of the helmet instead of sweeping back. Both are about how the kit
// sits on the man, so they hold whichever way he faces.
const IMPOSTOR = [
  [
    '...q.#..',
    '...q.#..',
    '.###.#..',
    '.##o.#..',
    '.###.#..',
    '######..',
    '.###.#..',
    '.ooo.#..',
    '.###.#..',
    '.###.##.',
    '.#.#.###',
    '.#.#.#..',
  ],
  [
    '...q.#..',
    '...q.#..',
    '.###.#..',
    '.##o.#..',
    '.###.#..',
    '.#####..',
    '####.#..',
    '.ooo.#..',
    '.###.#..',
    '.###.##.',
    '..#..###',
    '.##..#..',
  ],
];

// The gatekeeper is the plain soldier with a lantern held low between body
// and spear, inside the outline.
const GATEKEEPER = [
  [
    'q....#..',
    '.q...###',
    '.###.##.',
    '.##o.#..',
    '.###.#..',
    '######..',
    '.#####..',
    '.ooo##..',
    '.###.#..',
    '.###.#..',
    '.#.#.#..',
    '.#.#.#..',
  ],
  [
    '.q...#..',
    '.q...###',
    '.###.##.',
    '.##o.#..',
    '.###.#..',
    '######..',
    '.###.#..',
    '.ooo##..',
    '.#####..',
    '.###.#..',
    '..#..#..',
    '.##..#..',
  ],
];

// The scout sent out to look when the lookout is unsure. He carries a lantern
// hanging from a short pole held out in front, clear of the body, so he never
// reads as one more villager.
const LONE_SCOUT = [
  [
    'q..........',
    '.q.........',
    '..###......',
    '..##o......',
    '..###.####.',
    '.####....#.',
    '#.##....ppp',
    '..###...ppp',
    '..#.#......',
    '.#...#.....',
    '#....#.....',
  ],
  [
    '.q.........',
    '.q.........',
    '..###......',
    '..##o......',
    '..###.####.',
    '.####....#.',
    '#.##....ppp',
    '..###...ppp',
    '..##.#.....',
    '..##..#....',
    '..#........',
  ],
];

// Wall archers are half-figures behind the parapet: head, shoulders, and a
// small bow held out to one side with the arrow drawn back across it. The
// wall hides the rest. On the second frame the bow has straightened and the
// arrow gone.
const DEF_ARCHERS = [
  [
    '.##.......',
    '.##...##..',
    '####..#.#.',
    '#######.#.',
    '####..#.#.',
    '####..##..',
    '####......',
  ],
  [
    '.##.......',
    '.##....#..',
    '####...#..',
    '#####..#..',
    '####...#..',
    '####...#..',
    '####......',
  ],
];

const MASON = [
  [
    '####.....',
    '#o#o.##..',
    '####.###.',
    '..#..##..',
    '...#.##..',
    '...####.#',
    '....##.##',
    '....###..',
    '....##...',
    '....#.#..',
    '...#...#.',
  ],
  [
    '####.....',
    'o#o#.##..',
    '####.###.',
    '..#..##..',
    '...#.##..',
    '...###...',
    '....####.',
    '....###.#',
    '....##...',
    '....##...',
    '....#....',
  ],
];

// The king: a crown of three spikes, a robe that widens to the ground and a
// sceptre. Two more poses show harm on the body itself (they are not in the
// catalogue; the castle picks them from the king's hit points): hurt, bowed
// with the sceptre gone and the crown slipping, and down, on his knees with
// the crown beside him.
const KING = [
  [
    '.p.p.p...',
    '.ppppp..p',
    '..###...#',
    '..###...#',
    '.#####..#',
    '#########',
    '.#####..#',
    '.#####..#',
    '.#####..#',
    '#######.#',
    '#######.#',
    '#######..',
    '#######..',
  ],
  [
    '.p.p.p..p',
    '.ppppp..#',
    '..###...#',
    '..###...#',
    '.########',
    '######..#',
    '.#####..#',
    '.#####..#',
    '.#####..#',
    '#######.#',
    '#######..',
    '#######..',
    '#######..',
  ],
];

const KING_HURT = [
  [
    '...p.p.p.',
    '...ppppp.',
    '....###..',
    '....###..',
    '...####..',
    '..#####..',
    '.#####...',
    '.#####...',
    '#######..',
    '#######..',
    '#######..',
  ],
  [
    '.........',
    '...p.p.p.',
    '...ppppp.',
    '....###..',
    '...####..',
    '..#####..',
    '.#####...',
    '.#####...',
    '#######..',
    '#######..',
    '#######..',
  ],
];

const KING_DOWN = [
  [
    '...###......',
    '...###......',
    '..#####.....',
    '.#######....',
    '.#######.p.p',
    '#########ppp',
  ],
  [
    '............',
    '...###......',
    '..#####.....',
    '.#######....',
    '.#######.p.p',
    '#########ppp',
  ],
];

// ------------------------------------------------------------------- riders

const PATROL = [
  [
    '........#......',
    '....q...###....',
    '....q...#......',
    '...###..#......',
    '...##o..#......',
    '...###..#...#..',
    '..#######..###.',
    '...###..#.#####',
    '.############..',
    '#.###o######...',
    '#.###o#####....',
    '..##......##...',
    '..#.#....#.#...',
    '.#...#..#...#..',
  ],
  [
    '........#......',
    '....q...###....',
    '....q...#......',
    '...###..#......',
    '...##o..#......',
    '...###..#...#..',
    '..#######..###.',
    '...###..#.#####',
    '.############..',
    '#.###o######...',
    '.####o#####....',
    '..##......##...',
    '...##....##....',
    '...#......#....',
  ],
];

const SORTIE_HORSE = [
  '..............#....',
  '.............###...',
  '............#####..',
  '...........######..',
  '.##############....',
  '#.#############....',
  '#.##o##o##o##o#....',
  '..#############....',
  '..#.#.#.#.#.#.#....',
];

function sortie(frame) {
  const g = new Grid(19, 15);
  g.art(0, 4, SORTIE_HORSE);
  g.art(0, 13, frame ? ['....##....##.......', '....#......#.......'] : ['...##.......##.....', '..#..#.....#..#....']);
  // the rider: flat-topped helm, round shield, lance held low and forward
  g.art(6, 0, ['###', '#oo', '###']);
  g.rect(7, 3, 3, 5);
  g.art(3, 4, ['.##.', '####', '####', '.##.']).px(5, 5, 'o').rect(7, 4, 1, 4, 'o');
  g.line(9, 5, 18, 0);
  return g;
}

// ----------------------------------------------------------------- machines
//
// Each machine is one big plain shape: a gabled shed with a log through it,
// an open trestle with a long arm, a tilted ladder on two carriers.

const WHEEL_S = [
  ['.###.', '#####', '##o##', '#####', '.###.'],
  ['.###.', '##o##', '#ooo#', '##o##', '.###.'],
];

function ram(frame) {
  // A steep tent of a shed on wheels with the log slung through it. The log
  // sticks out at both ends; the iron head at the front is square and heavy.
  const g = new Grid(30, 14);
  const t = frame ? 3 : 0; // the log is thrust forward on the second frame
  for (let r = 0; r <= 8; r++) g.rect(12 - r, r, 2 * r + 3, 1); // the shed: a plain triangle
  g.rect(9, 4, 9, 1, 'o').rect(7, 7, 13, 1, 'o'); // the slot the log swings in
  g.rect(1 + t, 5, 22, 2); // the log
  g.rect(23 + t, 4, 4, 4, 'p'); // iron head
  g.rect(4, 9, 19, 1); // chassis
  g.art(5, 9, WHEEL_S[frame]).art(17, 9, WHEEL_S[frame]);
  return g;
}

function catapult(frame) {
  // An open A-frame on a low bed with small wheels. Cocked: the long arm lies
  // back at about 30 degrees with the stone in its cup. Loosed: the arm stands
  // straight up, cup empty.
  const g = new Grid(26, 24);
  g.rect(2, 18, 22, 2); // bed
  for (let r = 0; r <= 7; r++) g.rect(12 - r, 10 + r, 2, 1).rect(13 + r, 10 + r, 2, 1); // trestle legs
  g.art(3, 19, WHEEL_S[frame]).art(18, 19, WHEEL_S[frame]);
  if (!frame) {
    g.line(13, 10, 1, 16).line(13, 11, 1, 17); // long arm, back and down
    g.px(0, 16).px(0, 15).px(4, 14); // the cup
    g.rect(1, 12, 3, 3, 'p'); // the stone
    g.line(13, 10, 18, 7).line(14, 10, 19, 7); // short arm
    g.rect(17, 3, 5, 5); // counterweight, up
  } else {
    g.rect(13, 1, 2, 10); // arm straight up
    g.rect(11, 1, 6, 1).px(11, 0).px(16, 0); // empty cup
    g.rect(12, 14, 4, 3); // counterweight, dropped inside the trestle
  }
  return g;
}

function ladderCrew(frame) {
  // A real ladder: two rails with rungs between them, tilted, longer than the
  // crew is wide. The front man holds it overhead, the back man on his shoulder.
  const g = new Grid(26, 16);
  const top = (x) => 8 - Math.round((x * 8) / 25);
  g.art(4, 9, ['.##', '.##', '###', '###', '###']).art(4, 14, frame ? ['.#.', '.##'] : ['#.#', '#.#']);
  g.art(18, 6, ['#.#', '#.#', '###', '.##', '###', '###', '###', '###']).art(18, 14, frame ? ['#.#', '#.#'] : ['.#.', '.##']);
  for (let x = 0; x < 26; x++) {
    const y = top(x);
    const rung = x % 4 === 1 ? '#' : 'o';
    g.px(x, y).px(x, y + 1, rung).px(x, y + 2, rung).px(x, y + 3);
  }
  return g;
}

// ---------------------------------------------------------- defenders' works

function shields(frame) {
  // One roof of three overlapping shields: a single slab with a sawtooth
  // along the top, and nothing under it but three pairs of legs.
  const g = new Grid(18, 9);
  for (let b = 0; b < 3; b++) {
    const x = b * 6;
    g.art(x, 0, ['.....#', '...###', '.#####', '######', '######', '######']);
    if (b) g.rect(x, 3, 1, 3, 'o'); // the seam where one shield laps the next
    g.art(x, 6, (b + frame) % 2 ? ['.#..#.', '.#..#.', '.#..#.'] : ['..##..', '..##..', '..#.#.']);
  }
  return g;
}

function barricade(frame) {
  // Solid, not a lattice: four pointed stakes with two heavy rails across
  // them. A rag on the end stake flaps, so the two frames differ.
  const g = new Grid(21, 12);
  for (let k = 0; k < 4; k++) {
    const x = k * 5;
    g.px(x + 2, 1).rect(x + 1, 2, 3, 10);
  }
  g.rect(0, 5, 19, 2).rect(0, 9, 19, 2);
  if (frame) g.px(18, 1, 'p').px(19, 2, 'p').px(20, 2, 'p');
  else g.px(18, 1, 'p').px(19, 1, 'p').px(20, 0, 'p');
  return g;
}

function brace(frame) {
  const g = new Grid(17, 12);
  const lean = frame ? 1 : 0;
  const upper = ['q..', '.q.', '###', '##o', '###', '.#.', '###', '###', '###'];
  const legs = ['#.#', '#.#'];
  // two men shoving a raking beam against the gate (the gate is to the right)
  g.art(0, 1, upper, { q: '#' }).art(0, 10, legs);
  g.art(4 + lean, 1, upper, { q: '#' }).art(4, 10, legs);
  g.px(3, 7);
  g.rect(7 + lean, 7, 4 - lean, 1);
  g.rect(15, 0, 2, 12); // the post flat against the gate
  for (let r = 1; r <= 11; r++) {
    const x = 14 - ((r - 1) >> 1);
    g.px(x, r).px(x - 1, r);
  }
  g.rect(9, 11, 8, 1);
  return g;
}

function portcullis(frame) {
  // A slab as wide as the gate arch: a solid white head, bars, and pointed
  // teeth along the bottom. It is drawn already skewed along the wall (it
  // falls 1 px every 2 px to the right). Frame 0 hangs half-way down with the
  // teeth in the black arch, frame 1 has shut to the ground.
  const W = 9, H = 11;
  const g = new Grid(W, H + 4);
  const drop = frame ? H : 5;
  for (let x = 0; x < W; x++) {
    const sk = x >> 1;
    for (let r = 0; r < drop; r++) {
      const bar = x % 2 === 0;
      const solid = r < 2 || (frame && r === 6);
      if (r === drop - 1 && !bar) continue; // teeth only under the bars
      g.px(x, r + sk, bar || solid ? '#' : 'o');
    }
  }
  return g;
}

// ------------------------------------------------------------------ registry

const DEFS = {
  // attackers
  scouts: { label: 'Scouts', role: 'attacker', build: frames(12, 10, SCOUTS[0], SCOUTS[1]), period: 0.3 },
  swarm: { label: 'Swarm', role: 'attacker', build: knot(TORCH), period: 0.3 },
  ram: { label: 'Battering ram', role: 'attacker', build: ram, period: 0.6 },
  knights: { label: 'Knights', role: 'attacker', build: frames(18, 14, KNIGHTS[0], KNIGHTS[1], { q: '#' }), period: 0.36 },
  ladder_crew: { label: 'Ladder crew', role: 'attacker', build: ladderCrew, period: 0.45 },
  archers: { label: 'Archers', role: 'attacker', build: archers, period: 0.7, duty: 0.6 },
  impostor: { label: 'Impostor', role: 'attacker', build: frames(8, 12, IMPOSTOR[0], IMPOSTOR[1], { q: '#' }), period: 0.45 },
  catapult: { label: 'Catapult', role: 'attacker', build: catapult, period: 1.6, duty: 0.7 },
  // not attackers
  villager: { label: 'Villager', role: 'neutral', build: frames(7, 10, VILLAGER[0], VILLAGER[1]), period: 0.45 },
  festival: { label: 'Festival crowd', role: 'neutral', build: knot(PENNANT), period: 0.5 },
  // defenders
  patrol: { label: 'Patrol', role: 'defender', build: frames(15, 14, PATROL[0], PATROL[1], { q: '#' }), period: 0.3 },
  barricade: { label: 'Barricade', role: 'defender', build: barricade, period: 0.8 },
  brace: { label: 'Gate brace', role: 'defender', build: brace, period: 0.6 },
  portcullis: { label: 'Portcullis', role: 'defender', build: portcullis, period: 0.8, ay: 2 },
  def_archers: { label: 'Wall archers', role: 'defender', build: frames(10, 7, DEF_ARCHERS[0], DEF_ARCHERS[1]), period: 0.7, duty: 0.6 },
  shields: { label: 'Shield roof', role: 'defender', build: shields, period: 0.6 },
  mason: { label: 'Mason', role: 'defender', build: frames(9, 11, MASON[0], MASON[1]), period: 0.5, halo: 2 },
  gatekeeper: { label: 'Gatekeeper', role: 'defender', build: frames(8, 12, GATEKEEPER[0], GATEKEEPER[1], { q: '#' }), period: 0.6 },
  sortie: { label: 'Sortie', role: 'defender', build: sortie, period: 0.3 },
  lone_scout: { label: 'Lone scout', role: 'defender', build: frames(11, 11, LONE_SCOUT[0], LONE_SCOUT[1], { q: '#' }), period: 0.3 },
  king: { label: 'King', role: 'defender', build: frames(9, 13, KING[0], KING[1]), period: 1.2, halo: 2 },
  // poses of the king that the castle draws as his hit points fall; not in the catalogue
  king_hurt: { label: 'King, hurt', role: 'defender', build: frames(9, 11, KING_HURT[0], KING_HURT[1]), period: 1.2, halo: 2, hidden: true },
  king_down: { label: 'King, down', role: 'defender', build: frames(12, 6, KING_DOWN[0], KING_DOWN[1]), period: 1.6, halo: 2, hidden: true },
};

/** Turn every hole a sprite fully encloses into ink, so the ground never shows through a body. */
function sealed(grid) {
  const { w, h, d } = grid;
  const open = new Uint8Array(w * h);
  const stack = [];
  const visit = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const k = y * w + x;
    if (open[k] || d[k] !== '.') return;
    open[k] = 1;
    stack.push(k);
  };
  for (let x = 0; x < w; x++) { visit(x, 0); visit(x, h - 1); }
  for (let y = 0; y < h; y++) { visit(0, y); visit(w - 1, y); }
  while (stack.length) {
    const k = stack.pop(), x = k % w, y = (k - x) / w;
    visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1);
  }
  for (let k = 0; k < d.length; k++) if (d[k] === '.' && !open[k]) d[k] = 'o';
  return grid;
}

/**
 * Unit catalogue: id -> { label, role, w, h, period }.
 * w and h are the body size in internal pixels (the halo adds 1 or 2 px all
 * round); period is the length in seconds of the two-frame cycle.
 */
export const UNITS = {};
const GRIDS = {};
for (const id of Object.keys(DEFS)) {
  const d = DEFS[id];
  GRIDS[id] = [sealed(d.build(0)), sealed(d.build(1))];
  if (d.hidden) continue;
  UNITS[id] = { label: d.label, role: d.role, w: GRIDS[id][0].w, h: GRIDS[id][0].h, period: d.period };
}
Object.freeze(UNITS);

/** Which of the two frames a unit shows at time t (seconds). */
export function unitFrame(id, t = 0) {
  const d = DEFS[id];
  const phase = t / d.period;
  return phase - Math.floor(phase) < (d.duty || 0.5) ? 0 : 1;
}

const baked = new Map();

function bake(id, frame, flagged, dir) {
  const grid = GRIDS[id][frame];
  // halo reach in pixels: above, to each side, below
  const up = DEFS[id].halo || 1;
  const out = flagged ? 2 : up, down = flagged ? 2 : up;
  const W = grid.w + 2 * out, H = grid.h + up + down;
  const cell = (x, y) => (x < 0 || y < 0 || x >= grid.w || y >= grid.h ? '.' : grid.d[y * grid.w + x]);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  const im = c.createImageData(W, H);
  const body = flagged ? PINK : WHITE;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const gx = (dir < 0 ? W - 1 - x : x) - out, gy = y - up;
      const ch = cell(gx, gy);
      let rgb = null;
      if (ch === '#') rgb = body;
      else if (ch === 'p') rgb = WHITE;
      else if (ch === 'o') rgb = [0, 0, 0];
      else {
        // halo: an empty pixel near a drawn one (the far corners of a 2 px reach are left round)
        search: for (let j = -down; j <= up; j++) for (let i = -out; i <= out; i++) {
          if (Math.abs(i) === 2 && Math.abs(j) === 2) continue;
          if (cell(gx + i, gy + j) !== '.') { rgb = [0, 0, 0]; break search; }
        }
      }
      if (!rgb) continue;
      const p = (y * W + x) * 4;
      im.data[p] = rgb[0]; im.data[p + 1] = rgb[1]; im.data[p + 2] = rgb[2]; im.data[p + 3] = 255;
    }
  }
  c.putImageData(im, 0, 0);
  return { canvas, dx: (grid.w >> 1) + out, dy: grid.h + up };
}

/**
 * Draw unit `id` with its feet at canvas pixel (sx, sy).
 *   t        seconds; picks the animation frame (no clock is read here)
 *   flagged  draw the body in pink: the lookout called it out. Ignored for
 *            defenders, so a pink body always means a visitor the lookout named.
 *   dir      1 faces right, -1 faces left
 *   frame    optional 0 or 1 to hold one frame instead of using t
 */
export function drawUnit(ctx, sx, sy, id, { t = 0, flagged = false, dir = 1, frame } = {}) {
  const d = DEFS[id];
  if (!d) throw new Error(`unknown unit "${id}"`);
  const f = frame === 0 || frame === 1 ? frame : unitFrame(id, t);
  const hot = flagged && d.role !== 'defender';
  const key = `${id}|${f}|${hot ? 1 : 0}|${dir < 0 ? -1 : 1}`;
  let img = baked.get(key);
  if (!img) {
    img = bake(id, f, hot, dir);
    baked.set(key, img);
  }
  ctx.drawImage(img.canvas, Math.round(sx) - img.dx, Math.round(sy) - img.dy + (d.ay || 0));
}
