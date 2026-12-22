import { firstMatchingRule, type BlacklistPosting, type BlacklistRule } from './blacklist.ts';
import { createKeyedMemo } from './keyed-memo.ts';
import { isProtectedCategory } from './protected-category.ts';
import type { Posting } from './server.ts';

// Three passes over every posting per request: the regexes run once per text, not once per pass.
const blacklistedMemo = createKeyedMemo<boolean>();
const ruleSignatures = new WeakMap<readonly BlacklistRule[], string>();

function rulesSignature(rules: readonly BlacklistRule[]): string {
  let signature = ruleSignatures.get(rules);
  if (signature === undefined) {
    signature = JSON.stringify(rules.map((r) => [r.id, r.enabled, r.field, r.matchType, r.value]));
    ruleSignatures.set(rules, signature);
  }
  return signature;
}

export type PostingTab = 'applications' | 'trash' | 'blacklisted' | 'archive' | 'review';

export type UserState = {
  archive?: ReadonlySet<string>;
  trash?: ReadonlySet<string>;
  applications?: ReadonlySet<string>;
};

/**
 * Calculates which tab a posting belongs to based on fixed precedence:
 * 1. Has application? -> 'applications'
 * 2. In trash? -> 'trash'
 * 3. Has blacklist rule (saved or matches active enabled rule) or reserved for protected category? -> 'blacklisted'
 * 4. Archived? -> 'archive'
 * 5. Default -> 'review' (Da valutare)
 */
export function tabOf(posting: Posting, userState?: UserState, rules?: readonly BlacklistRule[]): PostingTab {
  if (posting.application !== null || userState?.applications?.has(posting.key)) return 'applications';
  if (posting.deletedAt !== null || userState?.trash?.has(posting.key)) return 'trash';

  // Check saved blacklist rule, protected category position, or dynamic matching rule
  if (posting.blacklistRule !== null) return 'blacklisted';
  const fields = [
    posting.title,
    posting.company,
    posting.description,
    posting.location,
    posting.site,
    posting.workMode,
    rules ? rulesSignature(rules) : '',
  ];
  const blacklisted = blacklistedMemo(posting.key, fields, () => {
    if (isProtectedCategory(posting.title, posting.description)) return true;
    if (!rules || rules.length === 0) return false;
    const candidate: BlacklistPosting = {
      company: posting.company,
      title: posting.title,
      description: posting.description,
      location: posting.location,
      site: posting.site,
      work_mode: posting.workMode,
      key: posting.key,
    };
    return firstMatchingRule(rules, candidate) !== undefined;
  });
  if (blacklisted) return 'blacklisted';

  if (posting.archivedAt !== null || userState?.archive?.has(posting.key)) return 'archive';
  return 'review';
}
