import { createHash } from 'node:crypto';
import { isNull, sql } from '../../apps/server/src/core/module-db.ts';
import { localDay, type ModuleSearchSource, type SearchRow } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { applicationStatusLabels } from './application-status.ts';
import { bandoTexts, jobApplied, jobDeleted, jobInterview, jobs } from './schema.ts';

const ZONE = '/desk/ricerca';

function postingHref(key: string): string {
  return `${ZONE}?${new URLSearchParams({ job: key })}`;
}

function applicationHref(key: string): string {
  return `${ZONE}?${new URLSearchParams({ tab: 'candidature', job: key })}`;
}

function lavoroDigest(db: Db): string {
  const jobStats = db
    .select({
      n: sql<number>`count(*)`,
      first: sql<number>`coalesce(max(${jobs.firstSeen}), 0)`,
      imp: sql<number>`coalesce(max(${jobs.importedAt}), 0)`,
      len: sql<number>`coalesce(sum(length(${jobs.title}) + length(${jobs.company}) + length(${jobs.location}) + length(coalesce(${jobs.description}, '')) + length(${jobs.reasons})), 0)`,
    })
    .from(jobs)
    .get();
  const bandoStats = db
    .select({
      n: sql<number>`count(*)`,
      fetched: sql<number>`coalesce(max(${bandoTexts.fetchedAt}), 0)`,
      len: sql<number>`coalesce(sum(length(${bandoTexts.text})), 0)`,
    })
    .from(bandoTexts)
    .get();
  const deletedStats = db
    .select({
      n: sql<number>`count(*)`,
      at: sql<number>`coalesce(max(${jobDeleted.at}), 0)`,
    })
    .from(jobDeleted)
    .get();
  const appliedStats = db
    .select({
      n: sql<number>`count(*)`,
      at: sql<number>`coalesce(max(${jobApplied.appliedAt}), 0)`,
      closed: sql<number>`coalesce(max(${jobApplied.closedAt}), 0)`,
      len: sql<number>`coalesce(sum(length(${jobApplied.status}) + length(coalesce(${jobApplied.notes}, '')) + length(coalesce(${jobApplied.reason}, ''))), 0)`,
    })
    .from(jobApplied)
    .get();
  const interviewStats = db
    .select({
      n: sql<number>`count(*)`,
      rc: sql<number>`count(${jobInterview.removedAt})`,
      sched: sql<number>`coalesce(max(${jobInterview.scheduledAt}), 0)`,
      rm: sql<number>`coalesce(max(${jobInterview.removedAt}), 0)`,
      len: sql<number>`coalesce(sum(length(${jobInterview.label})), 0)`,
    })
    .from(jobInterview)
    .get();
  return createHash('sha256')
    .update(JSON.stringify({ jobStats, bandoStats, deletedStats, appliedStats, interviewStats }))
    .digest('hex');
}

export function createLavoroSearchSource(db: Db): ModuleSearchSource {
  return {
    version: () => lavoroDigest(db),
    rows(): SearchRow[] {
      const out: SearchRow[] = [];
      const deletedKeys = new Set(
        db
          .select({ key: jobDeleted.key })
          .from(jobDeleted)
          .all()
          .map((row) => row.key),
      );
      const bandoByKey = new Map(
        db
          .select({ key: bandoTexts.key, text: bandoTexts.text })
          .from(bandoTexts)
          .all()
          .map((row) => [row.key, row.text]),
      );
      const appliedByKey = new Map(
        db
          .select()
          .from(jobApplied)
          .all()
          .map((row) => [row.key, row]),
      );
      const jobRows = db.select().from(jobs).all();
      const jobByKey = new Map(jobRows.map((row) => [row.key, row]));

      for (const job of jobRows) {
        if (deletedKeys.has(job.key)) continue;
        const applied = appliedByKey.get(job.key);
        const bando = bandoByKey.get(job.key);
        if (applied) {
          const text = [
            job.title,
            job.company,
            job.location,
            applied.status,
            applicationStatusLabels[applied.status],
            applied.reason,
            applied.notes,
            job.description,
            bando,
          ]
            .filter((part): part is string => typeof part === 'string' && part.length > 0)
            .join(' ');
          out.push({
            id: `application:${job.key}`,
            title: `${job.title} - ${job.company}`,
            text,
            day: localDay(applied.appliedAt),
            href: applicationHref(job.key),
          });
        } else {
          const text = [job.title, job.company, job.location, job.site, job.reasons.join(' '), job.description, bando]
            .filter((part): part is string => typeof part === 'string' && part.length > 0)
            .join(' ');
          out.push({
            id: `posting:${job.key}`,
            title: `${job.title} - ${job.company}`,
            text,
            day: localDay(job.postedAt ?? job.firstSeen),
            href: postingHref(job.key),
          });
        }
      }

      for (const interview of db.select().from(jobInterview).where(isNull(jobInterview.removedAt)).all()) {
        if (deletedKeys.has(interview.key)) continue;
        const job = jobByKey.get(interview.key);
        const text = [interview.label, job?.title, job?.company, job?.location]
          .filter((part): part is string => typeof part === 'string' && part.length > 0)
          .join(' ');
        out.push({
          id: `interview:${interview.id}`,
          title: job ? `${interview.label} - ${job.company}` : interview.label,
          text,
          day: localDay(interview.scheduledAt),
          href: applicationHref(interview.key),
        });
      }

      return out;
    },
  };
}
