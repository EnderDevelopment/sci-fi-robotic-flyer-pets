import { world, system, EntityDamageCause } from "@minecraft/server";

const ROBOTS = new Set([
  "mbr:mini_ares",
  "mbr:mini_apollo",
  "mbr:mini_artemis",
  "mbr:mini_thanatos"
]);

const LASER_DAMAGE = 4;
const LASER_RANGE = 16;
const FIRE_INTERVAL_TICKS = 30;
const cooldowns = new Map(); // robot id -> ticks until next shot

function getTamedOwner(entity) {
  // Tamed pets store their owner id in dynamic properties set at tame time.
  if (entity.getDynamicProperty("mbr:owner_id")) {
    return entity.getDynamicProperty("mbr:owner_id");
  }
  return undefined;
}

function findTarget(robot, owner) {
  const loc = robot.location;
  const targets = robot.dimension.getEntities({
    location: loc,
    maxDistance: LASER_RANGE,
    families: ["monster"]
  });
  let best = undefined;
  let bestDist = LASER_RANGE + 1;
  for (const t of targets) {
    if (t.id === robot.id) continue;
    if (owner && t.id === owner.id) continue;
    if (t.typeId === "minecraft:player") continue;
    const d = Math.sqrt(
      (t.location.x - loc.x) ** 2 +
      (t.location.y - loc.y) ** 2 +
      (t.location.z - loc.z) ** 2
    );
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}

function shootLaser(robot, target) {
  const dim = robot.dimension;
  const from = {
    x: robot.location.x,
    y: robot.location.y + 0.4,
    z: robot.location.z
  };
  const to = { x: target.location.x, y: target.location.y + target.height * 0.6, z: target.location.z };

  // Beam of particles from the robot to the target.
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const p = {
      x: from.x + (to.x - from.x) * (i / steps),
      y: from.y + (to.y - from.y) * (i / steps),
      z: from.z + (to.z - from.z) * (i / steps)
    };
    try {
      dim.spawnParticle("minecraft:redstone_wire_dust_particle", p);
    } catch (e) { /* particle may be unavailable on some versions */ }
  }

  try {
    target.applyDamage(LASER_DAMAGE, { cause: EntityDamageCause.magic, damagingEntity: robot });
  } catch (e) {
    try {
      target.applyDamage(LASER_DAMAGE);
    } catch (e2) { /* target may have died already */ }
  }
}

system.runInterval(() => {
  const dims = [world.getDimension("overworld"), world.getDimension("nether"), world.getDimension("the_end")];
  for (const dim of dims) {
    let robots;
    try {
      robots = dim.getEntities({ families: ["mini_robot"] });
    } catch (e) { continue; }
    for (const robot of robots) {
      if (!ROBOTS.has(robot.typeId)) continue;

      // Cooldown bookkeeping.
      const left = cooldowns.get(robot.id) ?? 0;
      if (left > 0) {
        cooldowns.set(robot.id, left - 1);
        continue;
      }

      // Only tamed robots fight. Sitting robots stand down.
      const ownerId = getTamedOwner(robot);
      if (!ownerId) continue;
      let isSitting = false;
      try {
        isSitting = robot.getDynamicProperty("mbr:sitting") === true;
      } catch (e) { /* not set */ }
      if (isSitting) continue;

      let owner;
      try {
        const owners = dim.getEntities({ type: "minecraft:player" });
        owner = owners.find((p) => p.id === ownerId) ?? undefined;
      } catch (e) { owner = undefined; }

      const target = findTarget(robot, owner);
      if (target) {
        shootLaser(robot, target);
        cooldowns.set(robot.id, FIRE_INTERVAL_TICKS);
      }
    }
  }
}, 10); // run twice per second; effective fire rate is FIRE_INTERVAL_TICKS

// Record owner + sitting state when a robot is tamed or interacted with.
world.afterEvents.entityHitEntity.subscribe((ev) => {
  const player = ev.damagingEntity;
  const robot = ev.hitEntity;
  if (!player || player.typeId !== "minecraft:player") return;
  if (!ROBOTS.has(robot.typeId)) return;
  // Toggling sitting: punch (hit) a tamed robot to make it sit / stand.
  if (robot.getDynamicProperty("mbr:owner_id") === player.id) {
    const now = !(robot.getDynamicProperty("mbr:sitting") === true);
    system.run(() => {
      robot.setDynamicProperty("mbr:sitting", now);
      player.onScreenDisplay.setActionBar(now ? `${robot.nameTag || robot.typeId}: sitting` : `${robot.nameTag || robot.typeId}: following`);
    });
  }
});

world.afterEvents.entitySpawn.subscribe((ev) => {
  const robot = ev.entity;
  if (robot && ROBOTS.has(robot.typeId)) {
    cooldowns.set(robot.id, 0);
  }
});

// When a robot is tamed, remember who owns it.
world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
  const robot = ev.targetEntity;
  const player = ev.player;
  if (!robot || !ROBOTS.has(robot.typeId)) return;
  system.run(() => {
    if (robot.getDynamicProperty("mbr:owner_id")) return; // already tamed
    // The tameable component consumes the iron block; check right after interaction.
    const item = player.getComponent("minecraft:equippable")?.getEquipment("Mainhand");
    if (item && item.typeId === "minecraft:iron_block") {
      robot.setDynamicProperty("mbr:owner_id", player.id);
      player.onScreenDisplay.setActionBar("Robot tamed! Punch it to make it sit or follow.");
    }
  });
});
