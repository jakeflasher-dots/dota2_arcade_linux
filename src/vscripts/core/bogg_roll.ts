/** Server-only visual for the Howling Mass. Movement and orders stay on the summon. */
import { UnitStateSoA, uEntIdx, type BoggRoll } from "./unit_state_soa";
import { setBoggBodyOpacity } from "./nodraw_lease";
import { safeRemoveOverhaulUnit, spawnVisualProp } from "../units/abilities/ot_overhaul_common";

// The rig's repeating blend has its root at the centre of the ball. The
// similarly named roll sequences have lifted roots and do not loop.
const BALL_IDLE = "idle_2D_new";
let warned = false;

function nearestAngle(degrees: number, previous: number): number {
    return degrees - 360 * math.floor((degrees - previous + 180) / 360);
}

class RollingBogg implements BoggRoll {
    public nativeAppearance = false;
    private pitch: number;
    private yaw: number;
    private roll = 0;
    private qx: number;
    private qy: number;
    private qz: number;
    private qw: number;
    private readonly headingX: number;
    private readonly headingY: number;
    private readonly inverseRadius: number;
    private readonly maxStepSq: number;
    private biting = false;
    private shouting = false;
    private released = false;

    constructor(
        readonly body: CDOTA_BaseNPC,
        readonly prop: CBaseAnimatingActivity,
        private readonly idx: number,
        private readonly alpha: number,
        private readonly centre: Vector,
        private readonly model: string,
        private readonly radius: number,
        private readonly tumble: number,
        tilt: number,
    ) {
        this.inverseRadius = 1 / radius;
        // A sample covering more than half a turn is ambiguous to client
        // interpolation. Rebase teleports instead of spinning across the map.
        this.maxStepSq = math.pi * math.pi * radius * radius;
        const facing = body.GetForwardVector();
        const yaw = math.atan2(facing.y, facing.x);
        this.pitch = -tilt;
        this.yaw = math.deg(yaw);
        this.headingX = math.cos(yaw);
        this.headingY = math.sin(yaw);
        const sy = math.sin(yaw * 0.5), cy = math.cos(yaw * 0.5);
        const sp = math.sin(math.rad(this.pitch) * 0.5), cp = math.cos(math.rad(this.pitch) * 0.5);
        this.qx = -sy * sp;
        this.qy = cy * sp;
        this.qz = sy * cp;
        this.qw = cy * cp;
        prop.SetAbsAngles(this.pitch, this.yaw, 0);
    }

    syncAppearance(): void {
        if (this.released || this.body.IsNull()) return;
        // Let the engine handle Hex and team-specific invisibility. An
        // independent world prop must never disclose a hidden enemy.
        const native = this.body.IsOutOfGame() || this.body.IsInvisible() || this.body.GetModelName() !== this.model;
        if (native === this.nativeAppearance && (native || this.body.GetRenderAlpha() === 0)) return;
        if (!native && this.nativeAppearance && !this.prop.IsNull()) this.prop.SetAbsOrigin(this.centre);
        this.nativeAppearance = native;
        setBoggBodyOpacity(this.body, native ? this.alpha : 0);
    }

    move(px: number, py: number, pz: number): void {
        if (this.released) return;
        if (this.prop.IsNull()) {
            this.release();
            return;
        }
        const dx = px - this.centre.x;
        const dy = py - this.centre.y;
        const d2 = dx * dx + dy * dy;
        if (d2 === 0 && this.centre.z === pz + this.radius) return;
        this.centre.x = px;
        this.centre.y = py;
        this.centre.z = pz + this.radius;
        if (this.nativeAppearance) return;
        this.prop.SetAbsOrigin(this.centre);
        if (d2 === 0 || d2 > this.maxStepSq) return;

        // Advance the wheel about up × travel, in world space. Apply the
        // slower axial tumble in the original model frame. A reversal inverts
        // both rotations, even after a turn. Never use the caster's aim as motion.
        const distance = math.sqrt(d2);
        const u = dx / distance;
        const v = dy / distance;
        const half = distance * this.inverseRadius * 0.5;
        const s = math.sin(half);
        const c = math.cos(half);
        const a = -v * s;
        const b = u * s;
        const x = c * this.qx + a * this.qw + b * this.qz;
        const y = c * this.qy + b * this.qw - a * this.qz;
        const z = c * this.qz + a * this.qy - b * this.qx;
        const w = c * this.qw - a * this.qx - b * this.qy;
        const st = math.sin(half * this.tumble);
        const ct = math.cos(half * this.tumble);
        const tx = (u * this.headingX + v * this.headingY) * st;
        const ty = (v * this.headingX - u * this.headingY) * st;
        this.qx = x * ct + w * tx - z * ty;
        this.qy = y * ct + w * ty + z * tx;
        this.qz = z * ct + x * ty - y * tx;
        this.qw = w * ct - x * tx - y * ty;
        this.orient();
    }

    private orient(): void {
        const x = this.qx, y = this.qy, z = this.qz, w = this.qw;
        const scale = 2 / (x * x + y * y + z * z + w * w);
        const fx = 1 - scale * (y * y + z * z);
        const fy = scale * (x * y + w * z);
        const flat = math.sqrt(fx * fx + fy * fy);
        // Source pitch, yaw, roll. At a vertical pole only their combined
        // heading is defined. Keep the quaternion for the next step.
        let pitch = math.deg(math.atan2(scale * (w * y - x * z), flat));
        let yaw = this.yaw;
        let roll: number;
        if (flat > 1e-6) {
            yaw = nearestAngle(math.deg(math.atan2(fy, fx)), this.yaw);
            roll = math.deg(math.atan2(scale * (y * z + w * x), 1 - scale * (x * x + y * y)));
            // The equivalent second Euler branch avoids a 180° yaw and roll
            // flip whenever a face passes through the top or bottom.
            if (math.abs(yaw - this.yaw) > 90) {
                pitch = 180 - pitch;
                yaw += 180;
                roll += 180;
            }
        } else {
            const heading = math.deg(math.atan2(scale * (w * z - x * y), 1 - scale * (x * x + z * z)));
            roll = (yaw - heading) * (pitch > 0 ? 1 : -1);
        }
        this.pitch = nearestAngle(pitch, this.pitch);
        this.yaw = nearestAngle(yaw, this.yaw);
        this.roll = nearestAngle(roll, this.roll);
        this.prop.SetAbsAngles(this.pitch, this.yaw, this.roll);
    }

    bite(active: boolean): void {
        if (this.released || this.biting === active || this.prop.IsNull()) return;
        this.biting = active;
        this.prop.SetPoseParameter("biting", active ? 1 : 0);
    }

    shriek(active: boolean): void {
        if (this.released || this.shouting === active || this.prop.IsNull()) return;
        this.shouting = active;
        this.prop.SetPoseParameter("shriek", active ? 1 : 0);
    }

    release(): void {
        if (this.released) return;
        this.released = true;
        if (UnitStateSoA.boggRoll[this.idx] === this) {
            UnitStateSoA.boggRoll[this.idx] = undefined;
            if (!this.body.IsNull() && this.body.IsAlive()) setBoggBodyOpacity(this.body, this.alpha);
        }
        safeRemoveOverhaulUnit(this.prop);
    }
}

export function mountBoggRoll(body: CDOTA_BaseNPC, radius: number, tumble: number, tilt: number): BoggRoll | undefined {
    if (!IsServer() || radius <= 0) return undefined;
    const idx = uEntIdx(body);
    if (idx < 0) return undefined;
    UnitStateSoA.boggRoll[idx]?.release();
    let spawned: CBaseAnimatingActivity | undefined;
    let roll: RollingBogg | undefined;
    const [ok, mounted] = pcall(() => {
        const origin = body.GetAbsOrigin();
        const scale = body.GetModelScale();
        if (scale <= 0 || typeof body.SetRenderMode !== "function" || typeof body.SetRenderAlpha !== "function") return false;
        const centre = Vector(origin.x, origin.y, origin.z + radius * scale);
        // A parent or a bone merge would rotate the ball in place on every
        // mirrored cast. Use the same position samples for origin and angle.
        const model = body.GetModelName();
        const prop = spawnVisualProp("npc_ot_bex_bogg_shuggoth", model, centre, scale, BALL_IDLE);
        spawned = prop;
        if (!prop || typeof prop.SetAbsOrigin !== "function" || body.IsNull() || !body.IsAlive() ||
            uEntIdx(body) !== idx || UnitStateSoA.boggRoll[idx] !== undefined) return false;
        prop.ResetSequence(BALL_IDLE);
        if (prop.GetSequence() !== BALL_IDLE && prop.SequenceDuration(BALL_IDLE) <= 0) return false;
        prop.SetPoseParameter("biting", 0);
        prop.SetPoseParameter("shriek", 0);
        roll = new RollingBogg(body, prop, idx, body.GetRenderAlpha(), centre, model, radius * scale, tumble, tilt);
        UnitStateSoA.boggRoll[idx] = roll;
        roll.syncAppearance();
        return true;
    });
    if (!ok || !mounted) {
        if (roll) roll.release();
        else safeRemoveOverhaulUnit(spawned);
        if (!warned) {
            warned = true;
            Warning("[OT_BOGG] Retaining the summon mesh. Could not mount rolling visual: " + tostring(mounted) + "\n");
        }
        return undefined;
    }
    return roll;
}
