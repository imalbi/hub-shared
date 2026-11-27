import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  atsBoardUrl,
  isRemoteCard,
  mapWorkMode,
  readAtsBoard,
  readAshby,
  readGreenhouse,
  readLever,
  readTeamtailor,
} from './ats.ts';
import { ashbyPayload, greenhousePayload, leverPayload, teamtailorPayload } from './fake-ats.ts';

void test('DEV2 atsBoardUrl builds canonical endpoints and custom Teamtailor host', () => {
  assert.equal(
    atsBoardUrl({ provider: 'greenhouse', slug: 'example-gh', company: 'Alpha' }),
    'https://boards-api.greenhouse.io/v1/boards/example-gh/jobs?content=true',
  );
  assert.equal(
    atsBoardUrl({ provider: 'lever', slug: 'example-lv', company: 'Beta' }),
    'https://api.lever.co/v0/postings/example-lv?mode=json',
  );
  assert.equal(
    atsBoardUrl({ provider: 'ashby', slug: 'example-ab', company: 'Gamma' }),
    'https://api.ashbyhq.com/posting-api/job-board/example-ab',
  );
  assert.equal(
    atsBoardUrl({ provider: 'teamtailor', slug: 'example-tt', company: 'Delta' }),
    'https://example-tt.teamtailor.com/jobs.rss',
  );
  assert.equal(
    atsBoardUrl({ provider: 'teamtailor', slug: 'example-tt', host: 'careers.example.org', company: 'Delta' }),
    'https://careers.example.org/jobs.rss',
  );
});

void test('DEV2 readGreenhouse decodes entity-encoded HTML and sets postedAt', () => {
  const board = { provider: 'greenhouse' as const, slug: 'example-gh', company: 'Alpha' };
  const cards = readGreenhouse(greenhousePayload(), board, atsBoardUrl(board));
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.title, 'Fullstack TypeScript Engineer');
  assert.equal(cards[0]?.company, 'Alpha');
  assert.equal(cards[0]?.location, 'Remote - Europe');
  assert.equal(cards[0]?.site, 'ats');
  assert.equal(cards[0]?.description, 'Build TypeScript web apps and Docker services.');
  assert.equal(cards[0]?.descriptionHtml, '<p>Build TypeScript web apps and Docker services.</p>');
  assert.equal(cards[0]?.postedAt?.toISOString(), '2026-11-20T09:00:00.000Z');
});

void test('DEV2 readLever maps workplaceType, lists, applyUrl, and createdAt', () => {
  const board = { provider: 'lever' as const, slug: 'example-lv', company: 'Beta' };
  const cards = readLever(
    leverPayload([
      {
        text: 'Backend Engineer',
        url: 'https://jobs.example.org/lever/1',
        applyUrl: 'https://jobs.example.org/lever/1/apply',
        location: 'Europe',
        workplaceType: 'remote',
        createdAt: Date.UTC(2026, 10, 22, 10, 0, 0),
        description: '<p>Design APIs.</p>',
        lists: [{ text: 'Stack', content: '<li>TypeScript</li>' }],
      },
      {
        text: 'Platform Engineer',
        url: 'https://jobs.example.org/lever/2',
        location: 'Exampleville',
        workplaceType: 'on-site',
        createdAt: Date.UTC(2026, 10, 22, 11, 0, 0),
      },
    ]),
    board,
    atsBoardUrl(board),
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0]?.declaredMode, 'remote');
  assert.equal(cards[0]?.remote, true);
  assert.equal(cards[0]?.applyUrl, 'https://jobs.example.org/lever/1/apply');
  assert.ok(cards[0]?.description?.includes('Stack'));
  assert.ok(cards[0]?.description?.includes('TypeScript'));
  assert.equal(cards[0]?.postedAt?.getTime(), Date.UTC(2026, 10, 22, 10, 0, 0));
  assert.equal(cards[1]?.declaredMode, 'onsite');
  assert.equal(cards[1]?.remote, undefined);
});

void test('DEV2 readAshby skips unlisted roles and maps isRemote/workplaceType', () => {
  const board = { provider: 'ashby' as const, slug: 'example-ab', company: 'Gamma' };
  const cards = readAshby(
    ashbyPayload([
      {
        title: 'AI Product Engineer',
        url: 'https://jobs.example.org/ashby/1',
        location: 'Europe',
        isRemote: true,
        workplaceType: 'Remote',
        isListed: true,
      },
      {
        title: 'Hidden Role',
        url: 'https://jobs.example.org/ashby/2',
        isListed: false,
      },
    ]),
    board,
    atsBoardUrl(board),
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.declaredMode, 'remote');
  assert.equal(cards[0]?.remote, true);
  assert.equal(cards[0]?.location, 'Europe');
  assert.equal(cards[0]?.postedAt?.toISOString(), '2026-11-23T08:00:00.000Z');
});

void test('DEV2 readTeamtailor reads tt:locations and remoteStatus', () => {
  const board = { provider: 'teamtailor' as const, slug: 'example-tt', company: 'Delta' };
  const cards = readTeamtailor(
    teamtailorPayload([
      {
        title: 'Frontend Developer',
        url: 'https://example-tt.teamtailor.com/jobs/1',
        city: 'Exampleville',
        country: 'Italy',
        remoteStatus: 'fully',
      },
    ]),
    board,
    atsBoardUrl(board),
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.location, 'Exampleville, Italy');
  assert.equal(cards[0]?.declaredMode, 'remote');
  assert.equal(cards[0]?.remote, true);
  assert.equal(cards[0]?.description, 'React and TypeScript product work.');
});

void test('DEV3 remoteOnly filters out onsite cards while keeping declaredMode remote with Europe location', () => {
  const board = { provider: 'ashby' as const, slug: 'example-ab', company: 'Gamma', remoteOnly: true };
  const payload = ashbyPayload([
    {
      title: 'Remote EU Engineer',
      url: 'https://jobs.example.org/ashby/remote',
      location: 'Europe',
      isRemote: true,
      workplaceType: 'Remote',
    },
    {
      title: 'Office Engineer',
      url: 'https://jobs.example.org/ashby/onsite',
      location: 'London',
      isRemote: false,
      workplaceType: 'OnSite',
    },
  ]);
  const cards = readAtsBoard(payload, board, atsBoardUrl(board));
  assert.deepEqual(
    cards.map((c) => c.title),
    ['Remote EU Engineer'],
  );
  assert.equal(cards[0]?.declaredMode, 'remote');
  assert.equal(isRemoteCard({ declaredMode: 'onsite', location: 'London' }), false);
  assert.equal(mapWorkMode('Hybrid'), 'hybrid');
});

void test('readAtsBoard rejects malformed JSON and truncated RSS', () => {
  assert.throws(
    () => readGreenhouse('{"bad":true}', { provider: 'greenhouse', slug: 'x', company: 'A' }, 'https://example.org'),
    /ats: greenhouse layout changed/,
  );
  assert.throws(
    () => readLever('{}', { provider: 'lever', slug: 'x', company: 'A' }, 'https://example.org'),
    /ats: lever layout changed/,
  );
  assert.throws(
    () =>
      readTeamtailor(
        '<rss><channel><item></channel>',
        { provider: 'teamtailor', slug: 'x', company: 'A' },
        'https://example.org',
      ),
    /ats: teamtailor layout changed/,
  );
});
