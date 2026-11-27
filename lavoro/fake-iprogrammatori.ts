/** Invented iProgrammatori RSS and detail fixtures matching the live XML layout. */

export function iprogrammatoriFeed(
  items: Array<{
    title?: string;
    url?: string;
    company?: string;
    category?: string;
    pubDate?: string;
    description?: string;
  }> = [
    {
      title: 'TypeScript Developer',
      url: 'https://www.iprogrammatori.it/lavoro/ricerca_typescript-developer_1001.aspx',
      company: 'Example Tech Srl',
      category: 'Offerte di lavoro',
      pubDate: 'Fri, 27 Nov 2026 10:00:00 GMT',
      description: '<p>Sviluppo web in Exampleville con TypeScript e Docker.</p>',
    },
  ],
): string {
  const body = items
    .map(
      (item, index) => `
  <item>
    <title><![CDATA[${item.title ?? `Developer ${index + 1}`}]]></title>
    <link>${item.url ?? `https://www.iprogrammatori.it/lavoro/ricerca_dev_${index + 1}.aspx`}</link>
    <category>${item.category ?? 'Offerte di lavoro'}</category>
    <dc:creator><![CDATA[${item.company ?? 'Example Tech Srl'}]]></dc:creator>
    <pubDate>${item.pubDate ?? 'Fri, 27 Nov 2026 10:00:00 GMT'}</pubDate>
    <description><![CDATA[${item.description ?? ''}]]></description>
  </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>IProgrammatori.it - Offerte di lavoro</title>
    <link>https://www.iprogrammatori.it</link>
    ${body}
  </channel>
</rss>`;
}

export function iprogrammatoriDetail(text = 'Descrizione completa con TypeScript e Docker in Exampleville.'): string {
  return `<!doctype html><html><body><main><p>${text}</p></main></body></html>`;
}
