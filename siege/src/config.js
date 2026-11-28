// The numbers of the game, in one place. Fix them before the live round and do
// not retune them per result: every castle plays by the same config.

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

export const CONFIG = deepFreeze({
  // hostile >= alarm rings the bell; unsure <= hostile < alarm sends one scout;
  // below unsure the visitor is let through.
  thresholds: { alarm: 0.7, unsure: 0.3 },

  // The purse has to hold the defenders. Sending the right counter against all
  // 72 attackers of siege-v1 costs 2,880 gold with one squad each and 8,640
  // with three, and no castle can field what it cannot pay for. With the
  // purse at 10,000 a lookout that is right about everyone can pay for every
  // counter at any squad size, so what is left to tell lookouts apart is how
  // often they are right, how fast they answer and what a look costs.
  startGold: 10000,
  // Gold a harmless visitor pays when they get in (benign and festival alike).
  // A trickle beside the purse: 128 harmless visitors bring in 2,560.
  incomePerBenign: 20,
  // Turning the festival away loses this many visitors' income on top of the
  // counter that was wasted on it.
  festivalPenaltyIncomes: 5,

  // Look cost in gold = the answer's recorded cost_usd * goldPerDollar.
  // 12500 makes a $0.00008 look cost 1 gold, so a 200-event round costs that
  // lookout 200 gold, far less than visitors bring in. A lookout 20 times the
  // price pays 20 gold a look, 4,000 a round: it can still watch everyone,
  // but looking costs it about as much as its defenders. One 60 times the
  // price pays 60 gold a look, 12,000 a round; with the defenders on top that
  // is more than the purse and the visitors together, so it runs dry in the
  // second half and has to start skipping.
  goldPerDollar: 12500,

  kingHp: 100,
  wallHp: 300,
  // A counter that arrives late still halves the damage.
  lateDamageFactor: 0.5,

  // The stage speed dial: recorded latency is multiplied by this.
  latencyScale: 1,
  // Seconds from the lookout's answer to defenders standing in the way.
  spawnS: 0.5,
  // Seconds from an attacker appearing to reaching the wall. Heavy units are
  // slow, light ones fast; a slow lookout loses the fast ones first.
  travelS: {
    scouts: 2,
    swarm: 5,
    ram: 7,
    knights: 5,
    ladder_crew: 4,
    archers: 3,
    impostor: 3.5,
    catapult: 8,
  },
});
