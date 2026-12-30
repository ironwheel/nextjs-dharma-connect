/**
 * @file packages/api/lib/mantra.ts
 * @copyright Robert E. Taylor, Extropic Systems, 2026
 * @license MIT
 * @description Combines mantra accumulations from the current counter with those still held in the
 * legacy counting site, so the dashboard shows a practitioner's whole practice and the community's
 * whole total. Both systems are live, so a person may hold a record in each; the link map says which
 * records belong to the same person and how to combine them.
 */

import { listAll, getOne, putOne } from './dynamoClient';

/** Legacy column -> mantra id. Verified against the ported data: of 120 possible permutations this
 *  is the only one that both matches the ported records and never leaves a ported value above its
 *  legacy source. */
export const LEGACY_FIELD_MAP: Record<string, string> = {
    mcount: 'medicine-buddha',
    c1count: 'seven-line-supplication',
    c2count: 'condensed-supplication-tara',
    c3count: 'pacifying-turmoil-mamos',
    c4count: 'condensed-dispelling-obstacles'
};

/** Single-item keys. Both tables are pk 'key'.
 *  The link map is curated by hand and lives in the read-only config table, so the app can never
 *  rewrite the joins it is trusted to apply. The totals are derived and app-written, so they live in
 *  a table of their own: granting write there risks nothing but a wrong public number. */
const LINK_MAP_KEY = 'mantraLegacyLinkMap';
const TOTALS_KEY = 'combinedTotals';

/** How stale the stored community total may get before the next reader recomputes it. Both systems
 *  together take roughly one write a day, so an hour's lag is invisible on a total in the millions. */
export const TOTALS_TTL_MS = 60 * 60 * 1000;

/**
 * How a legacy record combines with the dashboard record of the same person.
 *  'max' - the dashboard record was seeded from this legacy record during the port, so the two share
 *          a history. Taking the larger keeps whichever system the person kept using, without
 *          counting the shared baseline twice.
 *  'sum' - the two records have no common history (typically a second account made on the old site
 *          after the port). Their counts are disjoint and add together.
 */
export type LinkRule = 'max' | 'sum';

export interface LegacyLink {
    legacyId: string;
    rule: LinkRule;
}

export interface MantraLinkMap {
    /** pid -> the legacy records belonging to that same person */
    links: Record<string, LegacyLink[]>;
    reviewedAt?: string;
}

export interface CombinedTotals {
    counts: Record<string, number>;
    distinctCountries: string[];
    /** Distinct practitioners behind the totals: dashboard records plus unlinked legacy records. */
    participants: number;
    computedAt: string;
}

const num = (v: any): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

const configTable = (): string => {
    const t = process.env.DYNAMODB_TABLE_CONFIG;
    if (!t) throw new Error('Missing env var: DYNAMODB_TABLE_CONFIG');
    return t;
};

const currentTable = (): string => {
    const t = process.env.DYNAMODB_TABLE_MANTRA_COUNT;
    if (!t) throw new Error('Missing env var: DYNAMODB_TABLE_MANTRA_COUNT');
    return t;
};

const totalsTable = (): string => {
    const t = process.env.DYNAMODB_TABLE_MANTRA_TOTALS;
    if (!t) throw new Error('Missing env var: DYNAMODB_TABLE_MANTRA_TOTALS');
    return t;
};

const legacyTable = (): string => {
    const t = process.env.DYNAMODB_TABLE_MANTRA_COUNT_LEGACY;
    if (!t) throw new Error('Missing env var: DYNAMODB_TABLE_MANTRA_COUNT_LEGACY');
    return t;
};

/**
 * @description A legacy record whose counts have already been copied into a dashboard record is
 * spent: its numbers now live in both tables, so counting it again would double them. The merge
 * writes mergedIntoPid when it moves counts across, and that mark is permanent.
 */
export const isMergedAway = (legacyRow: any): boolean => Boolean(legacyRow?.mergedIntoPid);

/**
 * @async
 * @function loadLinkMap
 * @description Read the curated pid -> legacy-record map. Curated rather than derived at runtime:
 * matching needs email and name comparisons that a person signed off on, and the result must not
 * change silently underneath the totals.
 */
export async function loadLinkMap(appRole: string, oidcToken?: string): Promise<MantraLinkMap> {
    const item = await getOne(configTable(), 'key', LINK_MAP_KEY, appRole, oidcToken);
    if (!item || !item.links) return { links: {} };
    return { links: item.links as Record<string, LegacyLink[]>, reviewedAt: item.reviewedAt };
}

/**
 * @description What a person's legacy records contribute, split by rule and kept separate from the
 * dashboard record's own numbers.
 *
 * The split matters because the dashboard record is what gets saved. If the merged figure were
 * stored, a 'sum' link would add its legacy counts again on every subsequent load. Keeping the base
 * unmerged and re-deriving the contribution each time makes the combination idempotent, and leaves
 * the legacy records untouched until they are deliberately migrated.
 */
export interface LegacyContribution {
    /** Per mantra, the largest value among records sharing this person's ported history. */
    max: Record<string, number>;
    /** Per mantra, the total of records with no shared history. */
    sum: Record<string, number>;
}

/**
 * @function legacyContribution
 * @description Reduce a person's legacy records to the two quantities the merge needs. Records whose
 * counts have already been migrated into the dashboard record are skipped.
 */
export function legacyContribution(
    links: LegacyLink[],
    legacyById: Map<string, any>
): LegacyContribution {
    const contribution: LegacyContribution = { max: {}, sum: {} };

    for (const link of links || []) {
        const row = legacyById.get(link.legacyId);
        if (!row || isMergedAway(row)) continue;

        for (const [field, mantraId] of Object.entries(LEGACY_FIELD_MAP)) {
            const value = num(row[field]);
            if (link.rule === 'sum') {
                contribution.sum[mantraId] = num(contribution.sum[mantraId]) + value;
            } else {
                contribution.max[mantraId] = Math.max(num(contribution.max[mantraId]), value);
            }
        }
    }
    return contribution;
}

/**
 * @function applyContribution
 * @description The figure a practitioner should see: the shared history resolved to whichever system
 * holds more, plus any separate accumulation that overlaps with neither.
 */
export function applyContribution(
    base: Record<string, any>,
    contribution: LegacyContribution
): Record<string, number> {
    const merged: Record<string, number> = {};
    const mantraIds = Array.from(new Set(
        Object.keys(base || {})
            .concat(Object.keys(contribution.max))
            .concat(Object.keys(contribution.sum))
    ));
    for (const mantraId of mantraIds) {
        merged[mantraId] =
            Math.max(num((base || {})[mantraId]), num(contribution.max[mantraId]))
            + num(contribution.sum[mantraId]);
    }
    return merged;
}

/**
 * @function mergeLegacyIntoCounts
 * @description Fold a person's legacy records into their dashboard counts, per mantra.
 */
export function mergeLegacyIntoCounts(
    counts: Record<string, any>,
    links: LegacyLink[],
    legacyById: Map<string, any>
): Record<string, number> {
    return applyContribution(counts, legacyContribution(links, legacyById));
}

/**
 * @async
 * @function personalMergedCounts
 * @description One practitioner's counts with their legacy accumulations folded in, returned as both
 * the combined figure and the parts it was built from. The caller needs the parts: the dashboard
 * record is what it will save back, and it has to recombine locally as the practitioner adds to it.
 * Returns null when they have no record in either system.
 */
export async function personalMergedCounts(
    pid: string,
    appRole: string,
    oidcToken?: string
): Promise<{
    counts: Record<string, number>;
    base: Record<string, number>;
    legacy: LegacyContribution;
    legacyIds: string[];
} | null> {
    const [record, linkMap] = await Promise.all([
        getOne(currentTable(), 'id', pid, appRole, oidcToken),
        loadLinkMap(appRole, oidcToken)
    ]);

    const links = linkMap.links[pid] || [];
    if (!record && links.length === 0) return null;

    const rows = await Promise.all(
        links.map(l => getOne(legacyTable(), 'id', l.legacyId, appRole, oidcToken))
    );
    const legacyById = new Map<string, any>();
    rows.forEach((row, i) => { if (row) legacyById.set(links[i].legacyId, row); });

    const base: Record<string, number> = {};
    for (const [k, v] of Object.entries((record?.counts || {}) as Record<string, any>)) base[k] = num(v);

    const legacy = legacyContribution(links, legacyById);
    return {
        counts: applyContribution(base, legacy),
        base,
        legacy,
        legacyIds: links
            .filter(l => legacyById.has(l.legacyId) && !isMergedAway(legacyById.get(l.legacyId)))
            .map(l => l.legacyId)
    };
}

/**
 * @async
 * @function computeCombinedTotals
 * @description Scan both counters and reduce them to one set of community totals. Deliberately does
 * not touch the participant table: the link map already carries the pid -> legacy-record joins, so
 * no student data is read to produce a public number.
 */
export async function computeCombinedTotals(appRole: string, oidcToken?: string): Promise<CombinedTotals> {
    const [currentRows, legacyRows, linkMap] = await Promise.all([
        listAll(currentTable(), appRole, oidcToken),
        listAll(legacyTable(), appRole, oidcToken),
        loadLinkMap(appRole, oidcToken)
    ]);

    const legacyById = new Map<string, any>();
    for (const row of legacyRows as any[]) legacyById.set(row.id, row);

    const counts: Record<string, number> = {};
    const countries = new Set<string>();
    const consumed = new Set<string>();
    let participants = 0;

    for (const record of currentRows as any[]) {
        const links = linkMap.links[record.id] || [];
        const merged = mergeLegacyIntoCounts((record.counts || {}) as Record<string, any>, links, legacyById);
        for (const [mantraId, value] of Object.entries(merged)) {
            counts[mantraId] = num(counts[mantraId]) + num(value);
        }
        for (const link of links) consumed.add(link.legacyId);
        if (record.country) countries.add(record.country);
        participants += 1;
    }

    // Legacy records belonging to nobody on the dashboard stand on their own. Their practice is real
    // and uncounted anywhere else, so it joins the community total even though it has no owner here.
    for (const row of legacyRows as any[]) {
        if (consumed.has(row.id) || isMergedAway(row)) continue;
        for (const [field, mantraId] of Object.entries(LEGACY_FIELD_MAP)) {
            counts[mantraId] = num(counts[mantraId]) + num(row[field]);
        }
        if (row.country) countries.add(row.country);
        participants += 1;
    }

    return {
        counts,
        distinctCountries: Array.from(countries).sort(),
        participants,
        computedAt: new Date().toISOString()
    };
}

/**
 * @async
 * @function readStoredTotals
 * @description The last computed community totals, or null when none have been stored yet.
 */
export async function readStoredTotals(appRole: string, oidcToken?: string): Promise<CombinedTotals | null> {
    const item = await getOne(totalsTable(), 'key', TOTALS_KEY, appRole, oidcToken);
    if (!item || !item.counts || !item.computedAt) return null;
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(item.counts as Record<string, any>)) counts[k] = num(v);
    return {
        counts,
        distinctCountries: (item.distinctCountries || []) as string[],
        participants: num(item.participants),
        computedAt: String(item.computedAt)
    };
}

/**
 * @async
 * @function writeStoredTotals
 */
export async function writeStoredTotals(
    totals: CombinedTotals,
    appRole: string,
    oidcToken?: string
): Promise<void> {
    await putOne(totalsTable(), { key: TOTALS_KEY, ...totals }, appRole, oidcToken);
}

/**
 * @function isStale
 */
export const isStale = (totals: CombinedTotals | null, ttlMs: number = TOTALS_TTL_MS): boolean => {
    if (!totals) return true;
    const age = Date.now() - Date.parse(totals.computedAt);
    return !Number.isFinite(age) || age >= ttlMs;
};

/**
 * @async
 * @function getCombinedTotals
 * @description Community totals, recomputing them when the stored copy has aged past the TTL. A
 * recompute that fails still serves the stored copy: a stale total is better than none.
 */
export async function getCombinedTotals(
    appRole: string,
    oidcToken?: string
): Promise<CombinedTotals & { recomputed: boolean }> {
    const stored = await readStoredTotals(appRole, oidcToken);
    if (!isStale(stored)) return { ...(stored as CombinedTotals), recomputed: false };

    try {
        const fresh = await computeCombinedTotals(appRole, oidcToken);
        await writeStoredTotals(fresh, appRole, oidcToken);
        return { ...fresh, recomputed: true };
    } catch (error) {
        console.error('MANTRA: combined totals recompute failed:', error);
        if (stored) return { ...stored, recomputed: false };
        throw error;
    }
}
