/**
 * Canonical 3-Location Battleground Layout Contract (`0` static sectors + `2` startup-mounted submaps):
 * - West `(-10880, 0)` (playable `Z = 128`): Single startup-selected Official Dota 2 7.42 Rectangular Stage (`0..10`, `10,624 x 7,040u`, clamp `±5184 x ±3392u`).
 * - Center `(0, 0, 128)`: Home Tavern Sanctuary (`outworld_tavern.vmap`).
 * - East `(+10880, 0)` (playable `Z = 128`): Overthrow 3 8-Octa Arena (`ot_biome_11`, clamp `±4608 x ±4608u`).
 */

export interface BgLocalPos {
    readonly dx: number;
    readonly dy: number;
    readonly z: number;
}

export interface BgAmbushPocket {
    readonly id: string;
    readonly lane: 0 | 1 | 2;
    readonly depth: 0 | 1 | 2 | 3;
    readonly dx: number;
    readonly dy: number;
    readonly z: number;
}

export interface BattlegroundSectorLayout {
    readonly index: number;
    readonly originX: number;
    readonly originY: number;
    readonly walkHalfX?: number;
    readonly walkHalfY?: number;
    readonly orderClampHalfX?: number;
    readonly orderClampHalfY?: number;
    /** Solo Main Commander Frontline start (`Z = 128`). */
    readonly commanderPos: BgLocalPos;
    /** 8 Mid-Lane River Crossing vanguard anvil slots (`Z = 0..128`) where enemy tanks hold the river (`卡位`). */
    readonly chokeVanguardSlots: readonly BgLocalPos[];
    /** 10 elevated Dota 2 highground ambush perches (`Z = 256`) overlooking river, Roshan & triangles (`高地打低地`). */
    readonly cliffAmbushPerches: readonly BgLocalPos[];
    /** 8 NE Dire Twin Gate Citadel & approach slots (`Z = 128..256`) for Elite Captains & Boss guards. */
    readonly summitCitadelSlots: readonly BgLocalPos[];
    /** Primary Boss / Outworld Sovereign high-bastion spawn (`Z = 256` NE Dire Twin Gate). */
    readonly bossSummitPos: BgLocalPos;
    /** The milestone gauntlet uses the eight radial camp hubs on the eastern arena. */
    readonly neutralCampHubs: readonly BgLocalPos[];
    /** 3-column `.gnv`-verified `3x3`-clear lane marching polylines (`Lane 0 NW`, `Lane 1 Mid`, `Lane 2 SE`). */
    readonly laneWaypoints: readonly [readonly BgLocalPos[], readonly BgLocalPos[], readonly BgLocalPos[]];
    /** 3 farthest NE Dire Twin Gate approach termini (`G0 NW`, `G1 Mid`, `G2 SE`). */
    readonly lanePortalGates: readonly [BgLocalPos, BgLocalPos, BgLocalPos];
    /** 2 outer side-lane Roshan river waypoint seals (`NW Roshan` & `SE Roshan`). */
    readonly sideLaneCornerSeals: readonly [BgLocalPos, BgLocalPos];
    /** Central Mid-River wait anchor (`(+32,+32,0)`) for dormant Act Boss / Sovereign provocation. */
    readonly bossCentralWaitPos: BgLocalPos;
    /** `.gnv`-verified `3x3`-clear ground-connected Dota 2 ambush pockets across Lanes `0..2` and Depths `0..3`. */
    readonly neAmbushPockets: readonly BgAmbushPocket[];
}

export const BG_WALK_HALF_X = 5312;
export const BG_WALK_HALF_Y = 3520;
export const BG_VISTA_HALF_X = 5440;
export const BG_VISTA_HALF_Y = 3648;
export const BG_ORDER_CLAMP_HALF_X = 5184;
export const BG_ORDER_CLAMP_HALF_Y = 3392;
export const BG_OVERTHROW_ORDER_CLAMP_HALF = 4608;
export const STATIC_SECTOR_COUNT = 0;
export const OVERTHROW_BIOME_MIN = 11;

export const RING_ORIGINS: readonly [number, number][] = [
    [-10880, 0],
];

export const DYNAMIC_STAGE_ORIGINS: readonly [number, number][] = [
    [-10880, 0],
];

/** Split lunar reliefs on the northeast gate. Z is relative to the submap mount. */
export const SOVEREIGN_PLAQUES: readonly BgLocalPos[] = [
    { dx: 2310, dy: 2464, z: 188 },
    { dx: 2710, dy: 2064, z: 188 },
];
export const SOVEREIGN_PLAQUE_FX =
    "particles/units/heroes/hero_winter_wyvern/wyvern_arctic_burn_start_dust_hit_shock.vpcf";

export const OVERTHROW_STAGE_ORIGINS: readonly [number, number][] = [
    [10880, 0],
];

/** West 7.42 Beat-2 Warhorn Flank reinforcement ramp anchors (NW Mid-River Ramp & SE Mid-River Ramp). */
export const WARHORN_FLANK_OFFSETS: readonly [BgLocalPos, BgLocalPos] = [
    { dx: -760, dy: 880, z: 0 },
    { dx: 920, dy: -520, z: 0 },
];

const OVERTHROW_THRONE_RING_CHOKE: readonly BgLocalPos[] = [
    { dx: -640, dy: 640, z: 128 },
    { dx: 0, dy: 768, z: 128 },
    { dx: 640, dy: 640, z: 128 },
    { dx: 768, dy: 0, z: 128 },
    { dx: 640, dy: -640, z: 128 },
    { dx: 0, dy: -768, z: 128 },
    { dx: -640, dy: -640, z: 128 },
    { dx: -768, dy: 0, z: 128 },
];

export const BATTLEGROUND_LAYOUTS: readonly BattlegroundSectorLayout[] = (() => {
    // Keep WEST_742_BASE inside the initializer before Biome 1 so both map-builder scrapers
    // extract their exact canonical clear-zone coordinate sets without cross-talk.
    const WEST_742_BASE: Omit<BattlegroundSectorLayout, "index"> = {
        originX: -10880,
        originY: 0,
        commanderPos: { dx: -1760, dy: -1184, z: 128 },
        chokeVanguardSlots: [
            { dx: -288, dy: 352, z: 0 },
            { dx: -160, dy: 288, z: 0 },
            { dx: -96, dy: 160, z: 0 },
            { dx: -32, dy: 32, z: 0 },
            { dx: 32, dy: -32, z: 0 },
            { dx: 96, dy: -96, z: 0 },
            { dx: 160, dy: 160, z: 0 },
            { dx: 160, dy: 288, z: 9 },
        ],
        cliffAmbushPerches: [
            { dx: -1440, dy: 3040, z: 256 },
            { dx: -288, dy: 2656, z: 240 },
            { dx: 3040, dy: 416, z: 256 },
            { dx: 2848, dy: -96, z: 256 },
            { dx: 2656, dy: -800, z: 256 },
            { dx: 3232, dy: -96, z: 256 },
            { dx: 3488, dy: -928, z: 256 },
            { dx: -3360, dy: 608, z: 256 },
            { dx: -3872, dy: 1312, z: 256 },
            { dx: 288, dy: -1888, z: 240 },
        ],
        summitCitadelSlots: [
            { dx: 2656, dy: 2592, z: 256 },
            { dx: 2784, dy: 2400, z: 256 },
            { dx: 2528, dy: 2784, z: 256 },
            { dx: 2912, dy: 2336, z: 256 },
            { dx: 2272, dy: 2208, z: 128 },
            { dx: 2400, dy: 2080, z: 128 },
            { dx: 2144, dy: 2080, z: 128 },
            { dx: 2272, dy: 1952, z: 128 },
        ],
        bossSummitPos: { dx: 2720, dy: 2464, z: 256 },
        neutralCampHubs: [
            { dx: -2784, dy: 2208, z: 0 },
            { dx: 2528, dy: -2016, z: 0 },
            { dx: 1184, dy: 2976, z: 128 },
        ],
        laneWaypoints: [
            [
                { dx: -2016, dy: -1184, z: 128 },
                { dx: -2720, dy: -992, z: 128 },
                { dx: -2912, dy: -800, z: 256 },
                { dx: -3680, dy: -288, z: 256 },
                { dx: -3936, dy: -288, z: 256 },
                { dx: -4192, dy: -96, z: 256 },
                { dx: -4256, dy: -32, z: 256 },
                { dx: -4192, dy: 544, z: 256 },
                { dx: -3872, dy: 1312, z: 256 },
                { dx: -3616, dy: 1184, z: 256 },
                { dx: -3296, dy: 1184, z: 256 },
                { dx: -3104, dy: 1376, z: 97 },
                { dx: -2784, dy: 2208, z: 0 },
                { dx: -1952, dy: 1760, z: 0 },
                { dx: -1504, dy: 1504, z: 0 },
                { dx: -992, dy: 1504, z: 17 },
                { dx: -352, dy: 1952, z: 128 },
                { dx: -32, dy: 2336, z: 128 },
                { dx: 224, dy: 2400, z: 128 },
                { dx: 672, dy: 2848, z: 138 },
                { dx: 736, dy: 3104, z: 134 },
                { dx: 992, dy: 3232, z: 132 },
                { dx: 1184, dy: 2976, z: 128 },
                { dx: 1568, dy: 3104, z: 128 },
                { dx: 1760, dy: 2784, z: 128 },
                { dx: 2016, dy: 2720, z: 128 },
                { dx: 2272, dy: 2848, z: 128 },
            ],
            [
                { dx: -1888, dy: -1312, z: 128 },
                { dx: -1120, dy: -864, z: 128 },
                { dx: -480, dy: -224, z: 128 },
                { dx: -288, dy: -32, z: 33 },
                { dx: -32, dy: 160, z: 0 },
                { dx: 160, dy: 352, z: 22 },
                { dx: 608, dy: 864, z: 128 },
                { dx: 992, dy: 1248, z: 128 },
                { dx: 1632, dy: 1888, z: 128 },
                { dx: 1888, dy: 2208, z: 128 },
                { dx: 1888, dy: 2528, z: 128 },
                { dx: 2144, dy: 2720, z: 128 },
                { dx: 2400, dy: 2784, z: 209 },
                { dx: 2720, dy: 2464, z: 256 },
            ],
            [
                { dx: -1760, dy: -1440, z: 128 },
                { dx: -1184, dy: -1376, z: 128 },
                { dx: -864, dy: -1888, z: 128 },
                { dx: -672, dy: -2336, z: 128 },
                { dx: -928, dy: -3168, z: 134 },
                { dx: -1120, dy: -3232, z: 133 },
                { dx: -224, dy: -3104, z: 134 },
                { dx: 224, dy: -3104, z: 256 },
                { dx: 544, dy: -2656, z: 256 },
                { dx: 1312, dy: -2656, z: 256 },
                { dx: 1504, dy: -2464, z: 97 },
                { dx: 1184, dy: -1632, z: 0 },
                { dx: 1824, dy: -1824, z: 0 },
                { dx: 2528, dy: -2016, z: 0 },
                { dx: 2464, dy: -1248, z: 0 },
                { dx: 2656, dy: -1056, z: 161 },
                { dx: 3168, dy: -864, z: 256 },
                { dx: 3104, dy: -224, z: 256 },
                { dx: 3232, dy: -96, z: 256 },
                { dx: 2976, dy: 352, z: 256 },
                { dx: 2784, dy: 544, z: 128 },
                { dx: 2528, dy: 800, z: 128 },
                { dx: 2528, dy: 1184, z: 128 },
                { dx: 2784, dy: 1376, z: 128 },
                { dx: 2912, dy: 1376, z: 128 },
                { dx: 3104, dy: 1568, z: 128 },
                { dx: 3232, dy: 2016, z: 128 },
                { dx: 2976, dy: 2080, z: 128 },
            ],
        ],
        lanePortalGates: [
            { dx: 2272, dy: 2848, z: 128 },
            { dx: 2720, dy: 2464, z: 256 },
            { dx: 2976, dy: 2080, z: 128 },
        ],
        sideLaneCornerSeals: [
            { dx: -2784, dy: 2208, z: 0 },
            { dx: 2528, dy: -2016, z: 0 },
        ],
        bossCentralWaitPos: { dx: 32, dy: 32, z: 0 },
        neAmbushPockets: [
            { id: "b0_l0_front_0", lane: 0, depth: 0, dx: -760, dy: 880, z: 0 },
            { id: "b0_l0_front_1", lane: 0, depth: 0, dx: -1184, dy: 1248, z: 0 },
            { id: "b0_l0_front_2", lane: 0, depth: 0, dx: -1504, dy: 1504, z: 0 },
            { id: "b0_l0_mid_0", lane: 0, depth: 1, dx: -640, dy: 1568, z: 128 },
            { id: "b0_l0_mid_1", lane: 0, depth: 1, dx: -352, dy: 1600, z: 128 },
            { id: "b0_l0_mid_2", lane: 0, depth: 1, dx: 128, dy: 1376, z: 128 },
            { id: "b0_l0_deep_0", lane: 0, depth: 2, dx: 1184, dy: 2976, z: 128 },
            { id: "b0_l0_deep_1", lane: 0, depth: 2, dx: 1760, dy: 2912, z: 128 },
            { id: "b0_l0_cliff_0", lane: 0, depth: 3, dx: -1440, dy: 3040, z: 256 },
            { id: "b0_l0_cliff_1", lane: 0, depth: 3, dx: -288, dy: 2656, z: 240 },
            { id: "b0_l1_front_0", lane: 1, depth: 0, dx: 160, dy: 352, z: 22 },
            { id: "b0_l1_front_1", lane: 1, depth: 0, dx: 480, dy: 736, z: 128 },
            { id: "b0_l1_mid_0", lane: 1, depth: 1, dx: 608, dy: 864, z: 128 },
            { id: "b0_l1_mid_1", lane: 1, depth: 1, dx: 864, dy: 480, z: 128 },
            { id: "b0_l1_mid_2", lane: 1, depth: 1, dx: 512, dy: 1056, z: 128 },
            { id: "b0_l1_deep_0", lane: 1, depth: 2, dx: 2080, dy: 2016, z: 128 },
            { id: "b0_l1_deep_1", lane: 1, depth: 2, dx: 2400, dy: 2144, z: 128 },
            { id: "b0_l1_cliff_0", lane: 1, depth: 3, dx: 2656, dy: 2592, z: 256 },
            { id: "b0_l1_cliff_1", lane: 1, depth: 3, dx: 2848, dy: 2400, z: 256 },
            { id: "b0_l2_front_0", lane: 2, depth: 0, dx: 352, dy: -224, z: 0 },
            { id: "b0_l2_front_1", lane: 2, depth: 0, dx: 920, dy: -520, z: 0 },
            { id: "b0_l2_front_2", lane: 2, depth: 0, dx: 1312, dy: -800, z: 0 },
            { id: "b0_l2_mid_0", lane: 2, depth: 1, dx: 1184, dy: -224, z: 128 },
            { id: "b0_l2_mid_1", lane: 2, depth: 1, dx: 1120, dy: 192, z: 128 },
            { id: "b0_l2_deep_0", lane: 2, depth: 2, dx: 4384, dy: 416, z: 256 },
            { id: "b0_l2_deep_1", lane: 2, depth: 2, dx: 4576, dy: -864, z: 128 },
            { id: "b0_l2_cliff_0", lane: 2, depth: 3, dx: 2656, dy: -800, z: 256 },
            { id: "b0_l2_cliff_1", lane: 2, depth: 3, dx: 3040, dy: 416, z: 256 },
        ],
    };

    return [
        { index: 0, ...WEST_742_BASE },
        { index: 1, ...WEST_742_BASE },
        { index: 2, ...WEST_742_BASE },
        { index: 3, ...WEST_742_BASE },
        { index: 4, ...WEST_742_BASE },
        { index: 5, ...WEST_742_BASE },
        { index: 6, ...WEST_742_BASE },
        { index: 7, ...WEST_742_BASE },
        { index: 8, ...WEST_742_BASE },
        { index: 9, ...WEST_742_BASE },
        { index: 10, ...WEST_742_BASE },
        {
            index: 11,
            originX: 10880,
            originY: 0,
            walkHalfX: 4864,
            walkHalfY: 4800,
            orderClampHalfX: 4608,
            orderClampHalfY: 4608,
            commanderPos: { dx: 0, dy: 576, z: 128 },
            chokeVanguardSlots: OVERTHROW_THRONE_RING_CHOKE,
            cliffAmbushPerches: [
                { dx: 2176, dy: -64, z: 128 },
                { dx: 0, dy: 2240, z: 128 },
                { dx: -2176, dy: -64, z: 128 },
                { dx: 0, dy: -2240, z: 128 },
            ],
            summitCitadelSlots: [
                { dx: -256, dy: 3392, z: 128 },
                { dx: 2560, dy: 1984, z: 128 },
                { dx: -2688, dy: 2624, z: 128 },
                { dx: 2432, dy: -2496, z: 128 },
            ],
            bossSummitPos: { dx: -256, dy: 3392, z: 128 },
            neutralCampHubs: [
                { dx: 2176, dy: -64, z: 128 },
                { dx: 2560, dy: 1984, z: 128 },
                { dx: 0, dy: 2240, z: 128 },
                { dx: -2688, dy: 2624, z: 128 },
                { dx: -2176, dy: -64, z: 128 },
                { dx: -1792, dy: -2880, z: 128 },
                { dx: 0, dy: -2240, z: 128 },
                { dx: 2432, dy: -2496, z: 128 },
            ],
            laneWaypoints: [
                [
                    { dx: -384, dy: 384, z: 128 },
                    { dx: -960, dy: 960, z: 128 },
                    { dx: -1536, dy: 1472, z: 128 },
                    { dx: -2688, dy: 2624, z: 128 },
                ],
                [
                    { dx: 0, dy: 416, z: 128 },
                    { dx: 0, dy: 1152, z: 128 },
                    { dx: 0, dy: 2240, z: 128 },
                    { dx: -256, dy: 3392, z: 128 },
                ],
                [
                    { dx: 384, dy: 384, z: 128 },
                    { dx: 960, dy: 960, z: 128 },
                    { dx: 1536, dy: 1472, z: 128 },
                    { dx: 2560, dy: 1984, z: 128 },
                ],
            ],
            lanePortalGates: [
                { dx: -2688, dy: 2624, z: 128 },
                { dx: -256, dy: 3392, z: 128 },
                { dx: 2560, dy: 1984, z: 128 },
            ],
            sideLaneCornerSeals: [
                { dx: -2176, dy: -64, z: 128 },
                { dx: 2176, dy: -64, z: 128 },
            ],
            bossCentralWaitPos: { dx: 0, dy: 416, z: 128 },
            neAmbushPockets: [
                { id: "b11_l0_mid_0", lane: 0, depth: 1, dx: -1536, dy: 1472, z: 128 },
                { id: "b11_l1_mid_0", lane: 1, depth: 1, dx: 0, dy: 2240, z: 128 },
                { id: "b11_l2_mid_0", lane: 2, depth: 1, dx: 1536, dy: 1472, z: 128 },
            ],
        },
    ];
})();

export function getSectorOrderClamp(biomeIndex: number): { halfX: number; halfY: number } {
    const idx = Math.floor(biomeIndex);
    const layout = idx >= 0 && idx < BATTLEGROUND_LAYOUTS.length ? BATTLEGROUND_LAYOUTS[idx] : undefined;
    const isOverthrow = idx >= OVERTHROW_BIOME_MIN;
    return {
        halfX: layout?.orderClampHalfX ?? (isOverthrow ? BG_OVERTHROW_ORDER_CLAMP_HALF : BG_ORDER_CLAMP_HALF_X),
        halfY: layout?.orderClampHalfY ?? (isOverthrow ? BG_OVERTHROW_ORDER_CLAMP_HALF : BG_ORDER_CLAMP_HALF_Y),
    };
}
