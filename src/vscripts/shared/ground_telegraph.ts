// Imported by the precache VM and by both modifier VMs. Only server callers spawn
// effects. Each returned handle belongs to the cast, thinker or zone that requested it.
export const GROUND_FX = {
    gravityPull: "particles/units/heroes/hero_enigma/enigma_black_hole_scepter.vpcf",
    gravityDistortion: "particles/units/heroes/hero_enigma/enigma_black_hole_scepter_projection.vpcf",
    gravityCore: "particles/units/heroes/hero_enigma/enigma_midnight_pulse_projection.vpcf",
    hostileCore: "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe_projected.vpcf",
    crystal: "particles/creatures/aghanim/aghanim_crystal_attack_telegraph.vpcf",
    meteor: "particles/events/crownfall/survivors/meteor_dot_tell.vpcf",
    discharge: "particles/units/heroes/hero_disruptor/disruptor_kf_wall_floorground.vpcf",
    silence: "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodritual_ring.vpcf",
    shelter: "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_aoe.vpcf",
} as const;

function groundParticle(path: string, center: Vector, cp1: Vector): ParticleID {
    const pfx = ParticleManager.CreateParticle(path, ParticleAttachment.WORLDORIGIN, undefined);
    ParticleManager.SetParticleControl(pfx, 0, center);
    ParticleManager.SetParticleControl(pfx, 1, cp1);
    return pfx;
}

export function createGravityField(
    layer: "gravityPull" | "gravityDistortion" | "gravityCore" | "hostileCore",
    center: Vector,
    radius: number,
): ParticleID {
    return groundParticle(GROUND_FX[layer], center, Vector(radius, 0, 0));
}

// Aghanim's crystal contracts over CP1.y. The rim reads its tint from CP15/16.
export function createCrystalWarning(center: Vector, radius: number, delay: number, color: Vector): ParticleID {
    const pfx = groundParticle(GROUND_FX.crystal, center, Vector(radius, delay, 1));
    ParticleManager.SetParticleControl(pfx, 15, color);
    ParticleManager.SetParticleControl(pfx, 16, Vector(1, 0, 0));
    return pfx;
}

export function createMeteorWarning(center: Vector, radius: number, delay: number, color: Vector): ParticleID {
    const pfx = groundParticle(GROUND_FX.meteor, center, Vector(radius, 0, 0));
    ParticleManager.SetParticleControl(pfx, 2, Vector(delay, 0, 0));
    ParticleManager.SetParticleControl(pfx, 9, color);
    ParticleManager.SetParticleControl(pfx, 61, Vector(0, 0, 0));
    return pfx;
}

// The ground arcs alone mark a boundary without suggesting an impassable wall.
export function createChargedPerimeter(center: Vector, radius: number, duration: number): ParticleID {
    const pfx = groundParticle(GROUND_FX.discharge, center, Vector(radius, 0, 0));
    ParticleManager.SetParticleControl(pfx, 2, Vector(duration, 0, 0));
    return pfx;
}

export function createSilenceRite(center: Vector, radius: number, hostile: boolean): ParticleID {
    const pfx = groundParticle(GROUND_FX.silence, center, Vector(radius, radius, radius));
    if (!hostile) {
        ParticleManager.SetParticleControl(pfx, 60, Vector(129, 244, 224));
        ParticleManager.SetParticleControl(pfx, 61, Vector(1, 0, 0));
    }
    return pfx;
}

// Solar Guardian uses a second world point at CP1. Its actual edge reads CP2.x.
export function createSolarShelter(center: Vector, radius: number): ParticleID {
    const pfx = groundParticle(GROUND_FX.shelter, center, center);
    ParticleManager.SetParticleControl(pfx, 2, Vector(radius, radius, 0));
    ParticleManager.SetParticleControl(pfx, 3, center);
    ParticleManager.SetParticleControl(pfx, 4, center);
    ParticleManager.SetParticleControl(pfx, 5, center);
    return pfx;
}

/**
 * Ground-snapped linear corridor telegraph (verified KV3: `range_finder_structured_reticle_universal.vpcf`).
 * Caller must track and tear down via `destroyAndClearParticle` (`DestroyParticle(id, true)`).
 */
export function createLinearCorridorPfx(
    startPos: Vector,
    endPos: Vector,
    halfWidth: number,
    rgb: Vector,
): ParticleID {
    const pfx = ParticleManager.CreateParticle(
        "particles/ui_mouseactions/range_finder_structured_reticle_universal.vpcf",
        ParticleAttachment.WORLDORIGIN,
        undefined,
    );
    const cpScale = halfWidth / 0.9;
    ParticleManager.SetParticleControl(pfx, 0, startPos);
    ParticleManager.SetParticleControl(pfx, 1, startPos);
    ParticleManager.SetParticleControl(pfx, 2, endPos);
    ParticleManager.SetParticleControl(pfx, 3, Vector(cpScale, cpScale, 0));
    ParticleManager.SetParticleControl(pfx, 4, rgb);
    ParticleManager.SetParticleControl(pfx, 6, Vector(1, 0, 0));
    return pfx;
}
