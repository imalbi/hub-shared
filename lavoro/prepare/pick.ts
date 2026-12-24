export type PickPossibility = 'alta' | 'media' | 'bassa' | 'fuori';

/** Minimal shape structurally compatible with Lavoro's Posting rows. */
export type PickPosting = {
  key: string;
  total: number;
  firstSeen: number;
  archivedAt: number | null;
  deletedAt: number | null;
  blacklistRule: number | null;
  application: unknown;
  opinion: { possibility: PickPossibility } | null;
};

export type PickOptions = {
  appliedKeys?: ReadonlySet<string>;
  preparedKeys?: ReadonlySet<string>;
  limit?: number;
};

export const DEFAULT_PICK_LIMIT = 3;

// Matches lavoro/sort.ts: alta, media, no opinion yet, bassa, fuori.
const possibilityRank: Record<PickPossibility, number> = {
  alta: 0,
  media: 1,
  bassa: 3,
  fuori: 4,
};

function opinionRank(posting: PickPosting): number {
  return posting.opinion ? possibilityRank[posting.opinion.possibility] : 2;
}

function isEligible(
  posting: PickPosting,
  appliedKeys: ReadonlySet<string>,
  preparedKeys: ReadonlySet<string>,
): boolean {
  if (posting.application !== null || appliedKeys.has(posting.key)) return false;
  if (posting.archivedAt !== null || posting.deletedAt !== null || posting.blacklistRule !== null) return false;
  if (preparedKeys.has(posting.key)) return false;
  return true;
}

/**
 * Selects up to `limit` unanswered postings to prepare, ordered by Possibilita then Interesse (`total`)
 * then `firstSeen` descending. Pure, never picks the same key twice.
 */
export function pickToPrepare<T extends PickPosting>(postings: readonly T[], options: PickOptions = {}): T[] {
  const limit = options.limit ?? DEFAULT_PICK_LIMIT;
  if (limit <= 0) return [];
  const appliedKeys = options.appliedKeys ?? new Set<string>();
  const preparedKeys = options.preparedKeys ?? new Set<string>();

  const seen = new Set<string>();
  const eligible: T[] = [];
  for (const posting of postings) {
    if (seen.has(posting.key)) continue;
    if (!isEligible(posting, appliedKeys, preparedKeys)) continue;
    seen.add(posting.key);
    eligible.push(posting);
  }

  return eligible
    .toSorted((a, b) => {
      const rank = opinionRank(a) - opinionRank(b);
      if (rank !== 0) return rank;
      const diff = b.total - a.total;
      if (diff !== 0) return diff;
      return b.firstSeen - a.firstSeen;
    })
    .slice(0, limit);
}
