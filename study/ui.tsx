import { lazy } from 'react';
import type { ModuleUI } from '../../apps/web/src/lib/module-ui.ts';
import { BookOpenIcon } from '@phosphor-icons/react';
import { m } from './copy.ts';
import { studyDays } from './records.ts';
import { useStudyDaySummary, useStudyTodayLines } from './today-line.ts';
import { useStudyCalendarItems } from './calendar.ts';
import { StudyWidget } from './widget.tsx';
import { StudyTile } from './deck.tsx';

const StudyZone = lazy(() => import('./zone.tsx').then((mod) => ({ default: mod.StudyZone })));
const RedoCard = lazy(() => import('./redo-card.tsx').then((mod) => ({ default: mod.RedoCard })));
const StudyPlan = lazy(() => import('./plan.tsx').then((mod) => ({ default: mod.StudyPlan })));
const StudyReview = lazy(() => import('./review.tsx').then((mod) => ({ default: mod.StudyReview })));
const StudyLibrary = lazy(() => import('./library.tsx').then((mod) => ({ default: mod.StudyLibrary })));
const StudyPlans = lazy(() => import('./plans.tsx').then((mod) => ({ default: mod.StudyPlans })));
const StudyBacklog = lazy(() => import('./backlog.tsx').then((mod) => ({ default: mod.StudyBacklog })));
export default {
  name: 'study',
  copy: { title: m.zone_study() },
  // The plan and its material. The exam is a conversation with the assistant, so it stays out.
  keeps: {
    active: true,
    index: true,
    progress: true,
    daysById: true,
    backlog: true,
    errors: true,
    review: true,
    paused: true,
    placement: true,
    resources: true,
    resourceSubjects: true,
    library: true,
  },
  todayItems: useStudyTodayLines,
  daySummary: useStudyDaySummary,
  records: studyDays,
  proposals: { 'study.redoDay': RedoCard },
  calendarItems: useStudyCalendarItems,
  zone: { id: 'studio', label: m.zone_study, icon: BookOpenIcon, page: StudyZone, ownTabs: true },
  sections: [
    { zone: 'studio', id: 'piano', label: m.study_plan, component: StudyPlan },
    { zone: 'studio', id: 'ripasso', label: m.study_review, component: StudyReview },
    { zone: 'studio', id: 'libreria', label: m.study_library, component: StudyLibrary },
    { zone: 'studio', id: 'piani', label: m.study_subjects, component: StudyPlans },
    { zone: 'studio', id: 'backlog', label: m.study_backlog, component: StudyBacklog },
  ],
  deck: { id: 'study', label: m.zone_study, tiles: [StudyTile] },
  widgets: [{ id: 'study', label: m.zone_study, sizes: ['small', 'medium', 'large'], component: StudyWidget }],
} satisfies ModuleUI;
