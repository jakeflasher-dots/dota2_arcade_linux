type EnemyKind = "C" | "N" | "H" | "M" | "B";
type EncounterKind = EnemyKind | "E";
type StopKind = "S" | EncounterKind;
type FigureKind = "C" | "L" | "N" | "NM" | "H" | "B" | "E";
type RosterKind = FigureKind | "M";
interface RouteStop {
    id: string;
    facing: number;
    row: number;
    lane: number;
    region: number;
    kind: StopKind;
    mega: boolean;
    x: number;
    y: number;
    z: number;
    radius: number;
    bow: number;
    scale: number;
    crossing: "cut" | "timber" | "viaduct";
    to: number[];
}

interface Mountain {
    route: { stride: number; seat: number; encounters: number; throneOffset: number; throneRadius: number; throneHeight: number };
    stops: RouteStop[];
}

interface Journey {
    commander: string;
    mountain: string;
    stage: number;
    actCount: number;
    next: string;
    rev: number;
    current: number;
    cleared: number;
    trail: string;
}

interface Climber {
    uid: string;
    heroNpc: string;
    primaryAttr: "STR" | "AGI" | "INT" | "ALL";
    ranged: boolean;
    skills: string[];
    name: string;
}

interface ClimberStats {
    level: number;
    hp: number;
    mana: number;
    attackAvg: number;
    baseAttackMin: number;
    baseAttackMax: number;
    attackSpeed: number;
    attackInterval: number;
    attackRange: number;
    armor: number;
    magicResist: number;
    statusResist: number;
    evasion: number;
    cooldownReduction: number;
    castRangeBonus: number;
    hpRegen: number;
    manaRegen: number;
    primary: number;
    speed: number;
    str: number;
    agi: number;
    int: number;
    strGrowth: number;
    agiGrowth: number;
    intGrowth: number;
    spellAmp: number;
    directPotency: string;
    attributePotency: string;
}

interface CustomNetTableDeclarations {
    lotus_route: {
        journey: Journey;
        pick: { uid: string; locked: 0 | 1; error: string };
        stats: ClimberStats;
        gear: { list: string };
    };
}

interface CustomGameEventDeclarations {
    lotus_choose: { uid: string; alloc?: OtRpgAllocWire };
    lotus_blink: { rev: number; destination: number };
    lotus_skip: { rev: number };
    lotus_restart: { rev: number };
    lotus_next: { rev: number };
}
