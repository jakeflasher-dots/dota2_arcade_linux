// Both the Panorama reveal and the native world-order guard use this duration.
export const INTRO_SECONDS = 2;

export function isEnemy(this: void, kind: StopKind): kind is EnemyKind {
    return kind !== "S" && kind !== "E";
}

export function figureKey(this: void, kind: Exclude<EncounterKind, "M">, mega?: boolean): FigureKind {
    if (mega) {
        if (kind === "C") return "L";
        if (kind === "N") return "NM";
    }
    return kind;
}

export function rosterKey(this: void, kind: EncounterKind, mega?: boolean): RosterKind {
    return kind === "M" ? "M" : figureKey(kind, mega);
}
