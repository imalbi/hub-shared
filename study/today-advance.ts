type Block = { key: string; subject: string; openSteps: number };

/**
 * The block offered under "Anticipa": the first open block of a later day, once today's blocks of the
 * same subject are all done. Scoped to the subject because a day can mix subjects, and finishing one
 * must not wait for the others.
 */
export function advanceBlock<T extends Block>(
  todayBlocks: T[],
  laterBlocks: T[],
  subject: string | undefined,
): T | null {
  const scoped = subject === undefined ? todayBlocks : todayBlocks.filter((block) => block.subject === subject);
  if (scoped.length === 0 || scoped.some((block) => block.openSteps > 0)) return null;
  return (
    laterBlocks.find((block) => block.openSteps > 0 && (subject === undefined || block.subject === subject)) ?? null
  );
}
