/** Invented ATS payloads matching the live Greenhouse, Lever, Ashby, and Teamtailor schemas. */

export function greenhousePayload(
  jobs: Array<{
    title?: string;
    url?: string;
    location?: string | null;
    content?: string;
    firstPublished?: string;
    updatedAt?: string;
  }> = [
    {
      title: 'Fullstack TypeScript Engineer',
      url: 'https://jobs.example.org/gh/1',
      location: 'Remote - Europe',
      content: '&lt;p&gt;Build TypeScript web apps and Docker services.&lt;/p&gt;',
      firstPublished: '2026-11-20T09:00:00Z',
    },
  ],
): string {
  return JSON.stringify({
    jobs: jobs.map((job, index) => ({
      id: 100 + index,
      title: job.title ?? 'Fullstack TypeScript Engineer',
      absolute_url: job.url ?? `https://jobs.example.org/gh/${index + 1}`,
      location: job.location === null ? null : { name: job.location ?? 'Remote - Europe' },
      content: job.content ?? '&lt;p&gt;Build TypeScript web apps.&lt;/p&gt;',
      first_published: job.firstPublished ?? '2026-11-20T09:00:00Z',
      updated_at: job.updatedAt ?? '2026-11-21T09:00:00Z',
    })),
    meta: { total: jobs.length },
  });
}

export function leverPayload(
  jobs: Array<{
    text?: string;
    url?: string;
    applyUrl?: string;
    location?: string;
    workplaceType?: string;
    createdAt?: number;
    description?: string;
    lists?: Array<{ text: string; content: string }>;
  }> = [
    {
      text: 'Backend Engineer',
      url: 'https://jobs.example.org/lever/1',
      applyUrl: 'https://jobs.example.org/lever/1/apply',
      location: 'Europe',
      workplaceType: 'remote',
      createdAt: Date.UTC(2026, 10, 22, 10, 0, 0),
      description: '<p>Design distributed APIs with Node.js and Docker.</p>',
      lists: [{ text: 'Requirements', content: '<li>TypeScript</li><li>PostgreSQL</li>' }],
    },
  ],
): string {
  return JSON.stringify(
    jobs.map((job, index) => ({
      id: `lever-${index + 1}`,
      text: job.text ?? 'Backend Engineer',
      hostedUrl: job.url ?? `https://jobs.example.org/lever/${index + 1}`,
      applyUrl: job.applyUrl ?? `https://jobs.example.org/lever/${index + 1}/apply`,
      categories: { location: job.location ?? 'Europe', allLocations: [job.location ?? 'Europe'] },
      workplaceType: job.workplaceType ?? 'remote',
      createdAt: job.createdAt ?? Date.UTC(2026, 10, 22, 10, 0, 0),
      description: job.description ?? '<p>Design distributed APIs.</p>',
      lists: job.lists ?? [],
      additional: '<p>Equal opportunity employer.</p>',
    })),
  );
}

export function ashbyPayload(
  jobs: Array<{
    title?: string;
    url?: string;
    location?: string;
    isRemote?: boolean;
    workplaceType?: string;
    isListed?: boolean;
    publishedAt?: string;
    descriptionHtml?: string;
  }> = [
    {
      title: 'AI Product Engineer',
      url: 'https://jobs.example.org/ashby/1',
      location: 'Europe',
      isRemote: true,
      workplaceType: 'Remote',
      isListed: true,
      publishedAt: '2026-11-23T08:00:00Z',
      descriptionHtml: '<p>Build LLM tools with TypeScript and Docker.</p>',
    },
  ],
): string {
  return JSON.stringify({
    apiVersion: '1',
    jobs: jobs.map((job, index) => ({
      id: `ashby-${index + 1}`,
      title: job.title ?? 'AI Product Engineer',
      jobUrl: job.url ?? `https://jobs.example.org/ashby/${index + 1}`,
      applyUrl: `${job.url ?? `https://jobs.example.org/ashby/${index + 1}`}/application`,
      location: job.location ?? 'Europe',
      secondaryLocations: [],
      isRemote: job.isRemote ?? false,
      workplaceType: job.workplaceType ?? 'OnSite',
      isListed: job.isListed ?? true,
      publishedAt: job.publishedAt ?? '2026-11-23T08:00:00Z',
      descriptionHtml: job.descriptionHtml ?? '<p>Build LLM tools.</p>',
    })),
  });
}

export function teamtailorPayload(
  items: Array<{
    title?: string;
    url?: string;
    city?: string;
    country?: string;
    remoteStatus?: string;
    description?: string;
    pubDate?: string;
  }> = [
    {
      title: 'Frontend Developer',
      url: 'https://example-tt.teamtailor.com/jobs/1-frontend-developer',
      city: 'Exampleville',
      country: 'Italy',
      remoteStatus: 'hybrid',
      description: '<p>React and TypeScript product work.</p>',
      pubDate: 'Thu, 24 Nov 2026 09:00:00 +0100',
    },
  ],
): string {
  const xmlItems = items
    .map(
      (item, index) => `
    <item>
      <title>${item.title ?? 'Frontend Developer'}</title>
      <description><![CDATA[${item.description ?? '<p>React and TypeScript product work.</p>'}]]></description>
      <pubDate>${item.pubDate ?? 'Thu, 24 Nov 2026 09:00:00 +0100'}</pubDate>
      <link>${item.url ?? `https://example-tt.teamtailor.com/jobs/${index + 1}`}</link>
      <remoteStatus>${item.remoteStatus ?? 'none'}</remoteStatus>
      <tt:locations>
        <tt:location>
          <tt:city>${item.city ?? 'Exampleville'}</tt:city>
          <tt:country>${item.country ?? 'Italy'}</tt:country>
        </tt:location>
      </tt:locations>
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:tt="https://teamtailor.com/locations">
  <channel>
    <title>Example</title>
    <link>https://example-tt.teamtailor.com/jobs</link>
    ${xmlItems}
  </channel>
</rss>`;
}
