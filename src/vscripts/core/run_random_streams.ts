import { deriveSubSeed, SeededRng } from "./seeded_rng";

/** Fixed domain IDs are part of the seeded challenge format. Never seed by draw order. */
export function createRunStreams(root: number) {
    const domain = (salt: number) => new SeededRng(deriveSubSeed(root, salt));
    return {
        forgeRarity: domain(0x1201),
        forgeStat: domain(0x1202),
        forgeLegendary: domain(0x1203),
        encounterDrops: domain(0x1301),
    };
}
