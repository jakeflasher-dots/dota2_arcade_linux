// The same eye is spelled differently on Lanaya, Phantom Assassin and carnival Lich.
const RIGHT_EYE = ["attach_eyeR", "attach_eye_r", "attach_eye_R", "attach_eye_r_fx", "eye_r"] as const;
const LEFT_EYE = ["attach_eyeL", "attach_eye_l", "attach_eye_L", "attach_eye_l_fx", "eye_l"] as const;

// Registered by the server dresser. Modifier and precache VMs do not import the roster.
type WearableSocket = (unit: CBaseAnimatingActivity, name: string) => CBaseAnimatingActivity | undefined;
let wearableSocket: WearableSocket | undefined;
export function registerWearableSocketResolver(resolve: WearableSocket): void {
    if (IsServer()) wearableSocket = resolve;
}

export function resolvePfxAttachment(this: void, ent: CBaseAnimatingActivity, name: string): string {
    if (ent.ScriptLookupAttachment(name) > 0) return name;
    const aliases =
        name === "attach_eyeR" || name === "attach_eye_r" || name === "attach_eye_R" || name === "attach_eye_r_fx" || name === "eye_r"
            ? RIGHT_EYE
            : name === "attach_eyeL" || name === "attach_eye_l" || name === "attach_eye_L" || name === "attach_eye_l_fx" || name === "eye_l"
              ? LEFT_EYE
              : undefined;
    if (aliases !== undefined) {
        for (const alternate of aliases) {
            if (alternate !== name && ent.ScriptLookupAttachment(alternate) > 0) return alternate;
        }
    }
    return "";
}

// Called by server-side emitters. The caller owns the returned particle.
export function setPfxControlEntAttachment(
    pfx: ParticleID,
    cp: number,
    ent: CBaseAnimatingActivity,
    name: string,
    pos?: Vector,
): void {
    let owner: CBaseAnimatingActivity = ent;
    let attachment = resolvePfxAttachment(ent, name);
    if (attachment === "" && wearableSocket !== undefined) {
        const prop = wearableSocket(ent, name);
        if (prop !== undefined && !prop.IsNull()) {
            owner = prop;
            attachment = resolvePfxAttachment(prop, name);
        }
    }
    if (attachment !== "") {
        const origin = pos ?? ent.GetAbsOrigin();
        ParticleManager.SetParticleControlEnt(
            pfx, cp, owner, ParticleAttachment.POINT_FOLLOW, attachment, origin, true,
        );
    } else {
        setPfxControlEntHitloc(pfx, cp, ent, pos);
    }
}

export function setPfxControlEntHitloc(
    pfx: ParticleID,
    cp: number,
    ent: CBaseAnimatingActivity,
    pos?: Vector,
): void {
    const hasHitloc = ent.ScriptLookupAttachment("attach_hitloc") > 0;
    const attach = hasHitloc ? ParticleAttachment.POINT_FOLLOW : ParticleAttachment.ABSORIGIN_FOLLOW;
    const point = hasHitloc ? "attach_hitloc" : "";
    const origin = pos ?? ent.GetAbsOrigin();
    ParticleManager.SetParticleControlEnt(pfx, cp, ent, attach, point, origin, true);
}
