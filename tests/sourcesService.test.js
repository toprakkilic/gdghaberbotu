import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '../src/services/logger.js';
import { createSourcesService, normalizeCategory } from '../src/services/sourcesService.js';

function createLogSpy() {
  /** @type {string[]} */
  const lines = [];
  return {
    logger: createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-20T09:00:00.000Z'),
    }),
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

function makeSeedFixture(initialSources) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gdg-sources-test-'));
  const seedPath = path.join(tempRoot, 'seed', 'sources.json');
  const sourcesPath = path.join(tempRoot, 'storage', 'sources.json');
  fs.mkdirSync(path.dirname(seedPath), { recursive: true });
  fs.writeFileSync(
    seedPath,
    `${JSON.stringify(
      initialSources ?? [
        {
          name: 'OpenAI News',
          url: 'https://openai.com/news/rss.xml',
          category: 'ai',
          weight: 1.2,
        },
        {
          name: 'GitHub Blog',
          url: 'https://github.blog/feed/',
          category: 'dev',
          weight: 1.0,
        },
      ],
      null,
      2,
    )}\n`,
    'utf8',
  );
  return {
    tempRoot,
    seedPath,
    sourcesPath,
    cleanup: () => fs.rmSync(tempRoot, { recursive: true, force: true }),
  };
}

describe('createSourcesService', () => {
  it('ensureInitialized hedef dosya yoksa üst klasörü oluşturur, seed kopyalar ve mevcut dosyayı ezmez', async () => {
    const fixture = makeSeedFixture();
    const logSpy = createLogSpy();
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        logger: logSpy.logger,
      });

      assert.equal(fs.existsSync(fixture.sourcesPath), false);
      await service.ensureInitialized();
      assert.equal(fs.existsSync(fixture.sourcesPath), true);

      const initial = await service.list();
      assert.equal(initial.length, 2);
      assert.equal(initial[0].name, 'OpenAI News');
      assert.ok(logSpy.entries().some((e) => e.event === 'sources_initialized'));

      // Mevcut dosya değiştirilirse ikinci ensureInitialized üzerine yazmamalıdır.
      const custom = [
        { name: 'Custom Feed', url: 'https://custom.example/rss.xml', category: 'dev', weight: 1.0 },
      ];
      fs.writeFileSync(fixture.sourcesPath, JSON.stringify(custom, null, 2), 'utf8');
      await service.ensureInitialized();

      const after = await service.list();
      assert.equal(after.length, 1);
      assert.equal(after[0].name, 'Custom Feed');
    } finally {
      fixture.cleanup();
    }
  });

  it('add geçerli kaynağı doğrular, atomik kaydeder, loglar ve geçici dosya bırakmaz', async () => {
    const fixture = makeSeedFixture();
    const logSpy = createLogSpy();
    const fetched = [];
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        logger: logSpy.logger,
        fetchFeed: async (src) => {
          fetched.push(src);
          return [{ id: '1' }, { id: '2' }, { id: '3' }];
        },
      });

      const result = await service.add({
        category: 'DEV',
        url: 'https://example.com/feed/?utm_source=test&b=2&a=1#frag',
        name: '  Örnek Blog  ',
      });

      assert.equal(fetched.length, 1);
      assert.equal(result.source.category, 'dev');
      assert.equal(result.source.name, 'Örnek Blog');
      assert.equal(result.source.url, 'https://example.com/feed?a=1&b=2');
      assert.equal(result.itemCount, 3);
      assert.equal(result.total, 3);

      const list = await service.list();
      assert.equal(list.length, 3);
      assert.equal(list[2].name, 'Örnek Blog');

      const storageFiles = fs.readdirSync(path.dirname(fixture.sourcesPath));
      assert.deepEqual(storageFiles, ['sources.json']);
      assert.ok(logSpy.entries().some((e) => e.event === 'source_added' && e.name === 'Örnek Blog'));
    } finally {
      fixture.cleanup();
    }
  });

  it('add geçersiz kategori, URL, ad ve yinelenen kaynaklarda Türkçe hata fırlatır', async () => {
    const fixture = makeSeedFixture();
    let fetchCalled = 0;
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        fetchFeed: async () => {
          fetchCalled += 1;
          return [{ id: '1' }];
        },
      });

      await assert.rejects(
        () => service.add({ category: 'sports', url: 'https://example.com/rss', name: 'Spor' }),
        (err) =>
          err instanceof Error &&
          err.message ===
            'Geçersiz kategori. Kullanılabilir: ai (Yapay Zekâ), dev (Yazılım), gaming (Oyun), career (Kariyer).',
      );
      await assert.rejects(
        () => service.add({ category: 'dev', url: 'not-a-url', name: 'Bozuk URL' }),
        /Geçersiz URL/,
      );
      await assert.rejects(
        () => service.add({ category: 'dev', url: 'ftp://example.com/rss', name: 'FTP' }),
        /Geçersiz URL/,
      );
      await assert.rejects(
        () => service.add({ category: 'dev', url: 'https://example.com/rss', name: '   ' }),
        /boş olamaz/,
      );
      await assert.rejects(
        () => service.add({ category: 'dev', url: 'https://example.com/rss', name: 'a'.repeat(81) }),
        /80 karakter/,
      );
      await assert.rejects(
        () => service.add({ category: 'ai', url: 'https://other.example/rss', name: 'openai news' }),
        /Bu kaynak zaten listede: OpenAI News/,
      );
      await assert.rejects(
        () =>
          service.add({
            category: 'dev',
            url: 'https://github.blog/feed?utm_campaign=x#top',
            name: 'Farklı İsim',
          }),
        /Bu kaynak zaten listede: GitHub Blog/,
      );

      assert.equal(fetchCalled, 0);
      assert.equal((await service.list()).length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it('add canlı RSS doğrulaması başarısız olursa kaydetmez', async () => {
    const fixture = makeSeedFixture();
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        fetchFeed: async () => {
          throw new Error('HTTP 404 Not Found');
        },
      });

      await assert.rejects(
        () => service.add({ category: 'gaming', url: 'https://example.com/bad.xml', name: 'Bozuk RSS' }),
        /RSS kaynağı doğrulanamadı: HTTP 404 Not Found/,
      );

      assert.equal((await service.list()).length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it('remove ad ve normalize URL ile siler; bulunamayan ve son kaynak durumlarını korur', async () => {
    const fixture = makeSeedFixture();
    const logSpy = createLogSpy();
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        logger: logSpy.logger,
      });

      await assert.rejects(() => service.remove('   '), /belirtilmelidir/);
      await assert.rejects(
        () => service.remove('Olmayan Kaynak'),
        /Kaynak bulunamadı: Olmayan Kaynak/,
      );

      const first = await service.remove('openai news');
      assert.equal(first.removed.name, 'OpenAI News');
      assert.equal(first.total, 1);

      await assert.rejects(
        () => service.remove('https://github.blog/feed?utm_source=abc'),
        /En az 1 haber kaynağı kalmalıdır\./,
      );

      // Bir kaynak daha ekleyip URL ile silmeyi doğrula
      const serviceWithFetch = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        logger: logSpy.logger,
        fetchFeed: async () => [{ id: '1' }],
      });
      await serviceWithFetch.add({
        category: 'career',
        url: 'https://career.example/rss.xml',
        name: 'Career Feed',
      });
      const second = await serviceWithFetch.remove('https://github.blog/feed?utm_source=abc');
      assert.equal(second.removed.name, 'GitHub Blog');
      assert.equal(second.total, 1);
      assert.equal(logSpy.entries().filter((e) => e.event === 'source_removed').length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it('eşzamanlı add çağrıları promise kuyruğunda kaybolmadan kaydedilir', async () => {
    const fixture = makeSeedFixture();
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        fetchFeed: async () => {
          await new Promise((r) => setTimeout(r, 10));
          return [{ id: '1' }];
        },
      });

      await Promise.all([
        service.add({ category: 'ai', url: 'https://a.example/rss', name: 'Kaynak A' }),
        service.add({ category: 'dev', url: 'https://b.example/rss', name: 'Kaynak B' }),
        service.add({ category: 'gaming', url: 'https://c.example/rss', name: 'Kaynak C' }),
      ]);

      const list = await service.list();
      assert.equal(list.length, 5);
      assert.deepEqual(
        list.slice(2).map((s) => s.name).sort(),
        ['Kaynak A', 'Kaynak B', 'Kaynak C'],
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('testAll seed dosyasını hazırlar ve collectRss fonksiyonunu sourcesPath ile çağırır', async () => {
    const fixture = makeSeedFixture();
    let capturedOpts = null;
    try {
      const expected = {
        items: [],
        errors: [],
        sourceStats: [{ name: 'OpenAI News', ok: true, count: 5 }],
      };
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        collectRss: async (opts) => {
          capturedOpts = opts;
          return expected;
        },
      });

      const res = await service.testAll();
      assert.equal(fs.existsSync(fixture.sourcesPath), true);
      assert.deepEqual(capturedOpts, { sourcesPath: fixture.sourcesPath });
      assert.deepEqual(res, expected);
    } finally {
      fixture.cleanup();
    }
  });
});

describe('normalizeCategory ve Türkçe kategori takma adları', () => {
  it('canonical kodları ve Türkçe takma adları büyük/küçük harf ve diakritik uyumlu eşler', () => {
    const cases = [
      ['ai', 'ai'],
      ['AI', 'ai'],
      ['yz', 'ai'],
      ['YZ', 'ai'],
      ['yapayzeka', 'ai'],
      ['yapay-zeka', 'ai'],
      ['yapay_zeka', 'ai'],
      ['YAPAY-ZEKÂ', 'ai'],
      ['dev', 'dev'],
      ['DEV', 'dev'],
      ['yazilim', 'dev'],
      ['yazılım', 'dev'],
      ['YAZILIM', 'dev'],
      ['yazılım'.normalize('NFD'), 'dev'],
      ['gelistirme', 'dev'],
      ['GELİŞTİRME', 'dev'],
      ['gaming', 'gaming'],
      ['GAMING', 'gaming'],
      ['oyun', 'gaming'],
      ['  OYUN  ', 'gaming'],
      ['career', 'career'],
      ['CAREER', 'career'],
      ['kariyer', 'career'],
      ['KARİYER', 'career'],
    ];
    for (const [input, expected] of cases) {
      assert.equal(normalizeCategory(input), expected, `Girdi: ${input}`);
    }

    for (const invalid of ['', '   ', null, undefined, 'sports', 'yapay zeka', 'teknoloji']) {
      assert.equal(normalizeCategory(invalid), null, `Geçersiz girdi: ${String(invalid)}`);
    }
  });

  it('add Türkçe takma adları kabul eder ve sources.json dosyasına canonical kodu yazar', async () => {
    const fixture = makeSeedFixture([]);
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        fetchFeed: async () => [{ id: '1' }],
      });

      const inputs = [
        { category: 'yazılım', name: 'Yazılım TR', expected: 'dev', url: 'https://dev1.example/rss' },
        { category: 'YAZILIM', name: 'Yazılım Büyük', expected: 'dev', url: 'https://dev2.example/rss' },
        { category: 'oyun', name: 'Oyun TR', expected: 'gaming', url: 'https://game.example/rss' },
        { category: 'kariyer', name: 'Kariyer TR', expected: 'career', url: 'https://career.example/rss' },
        { category: 'yapay-zeka', name: 'YZ Tire', expected: 'ai', url: 'https://ai1.example/rss' },
        { category: 'yz', name: 'YZ Kısa', expected: 'ai', url: 'https://ai2.example/rss' },
      ];

      for (const item of inputs) {
        const res = await service.add({ category: item.category, url: item.url, name: item.name });
        assert.equal(res.source.category, item.expected);
      }

      const persisted = JSON.parse(fs.readFileSync(fixture.sourcesPath, 'utf8'));
      assert.deepEqual(
        persisted.map((s) => ({ name: s.name, category: s.category })),
        inputs.map((i) => ({ name: i.name, category: i.expected })),
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('add çok satırlı ve fazla boşluklu kaynak adını tek satıra indirger', async () => {
    const fixture = makeSeedFixture([]);
    try {
      const service = createSourcesService({
        sourcesPath: fixture.sourcesPath,
        seedPath: fixture.seedPath,
        fetchFeed: async () => [{ id: '1' }],
      });

      const res = await service.add({
        category: 'dev',
        url: 'https://multiline.example/rss',
        name: '  Örnek\n  Teknoloji\t  Blogu  ',
      });
      assert.equal(res.source.name, 'Örnek Teknoloji Blogu');

      const list = await service.list();
      assert.equal(list[0].name, 'Örnek Teknoloji Blogu');
    } finally {
      fixture.cleanup();
    }
  });
});
