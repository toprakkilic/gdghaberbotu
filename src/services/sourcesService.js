import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SOURCES_PATH,
  VALID_CATEGORIES,
  collectRssItems,
  fetchSourceFeed,
  loadSources,
  normalizeUrl,
} from '../content/rssCollector.js';
import { log } from './logger.js';

const MAX_SOURCE_NAME_LENGTH = 80;
const RENAME_RETRY_DELAYS_MS = [30, 60, 120];
const INVALID_CATEGORY_MESSAGE =
  'Geçersiz kategori. Kullanılabilir: ai (Yapay Zekâ), dev (Yazılım), gaming (Oyun), career (Kariyer).';
const CATEGORY_ALIASES = new Map([
  ['ai', 'ai'],
  ['yz', 'ai'],
  ['yapayzeka', 'ai'],
  ['yapay-zeka', 'ai'],
  ['yapay_zeka', 'ai'],
  ['dev', 'dev'],
  ['yazilim', 'dev'],
  ['gelistirme', 'dev'],
  ['gaming', 'gaming'],
  ['oyun', 'gaming'],
  ['career', 'career'],
  ['kariyer', 'career'],
]);

/**
 * Kategori girdisini Türkçe büyük/küçük harf ve diakritik uyumlu şekilde canonical koda eşler.
 * Geçersizse `null` döner.
 *
 * @param {unknown} input
 * @returns {SourceEntry['category'] | null}
 */
export function normalizeCategory(input) {
  const normalized = String(input ?? '')
    .trim()
    .normalize('NFC')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a');
  const canonical = CATEGORY_ALIASES.get(normalized) ?? null;
  return canonical && VALID_CATEGORIES.has(canonical)
    ? /** @type {SourceEntry['category']} */ (canonical)
    : null;
}

/**
 * @typedef {{ name: string, url: string, category: 'ai'|'dev'|'gaming'|'career', weight: number }} SourceEntry
 */

/**
 * Çalışma anında RSS kaynak dosyasını (`storage/sources.json`) seed'den başlatma,
 * listeleme, doğrulayarak ekleme, silme ve toplu test etme servisini oluşturur (ADR-020).
 *
 * @param {{
 *   sourcesPath: string,
 *   seedPath?: string,
 *   fetchFeed?: typeof fetchSourceFeed,
 *   collectRss?: typeof collectRssItems,
 *   loadFn?: typeof loadSources,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} options
 */
export function createSourcesService({
  sourcesPath,
  seedPath = DEFAULT_SOURCES_PATH,
  fetchFeed = fetchSourceFeed,
  collectRss = collectRssItems,
  loadFn = loadSources,
  logger = log,
}) {
  if (!sourcesPath) {
    throw new Error('createSourcesService için sourcesPath zorunludur.');
  }

  /** @type {Promise<void>} */
  let writeQueue = Promise.resolve();

  /**
   * Yazma işlemlerini (`add` / `remove`) sırayla çalıştırarak eşzamanlı çakışmaları önler.
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  function enqueueWrite(task) {
    const result = writeQueue.then(task, task);
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Kaynak listesini aynı dizinde geçici dosyaya yazıp atomik olarak hedef dosyanın yerine taşır.
   * @param {SourceEntry[]} sources
   */
  async function writeSourcesAtomic(sources) {
    fs.mkdirSync(path.dirname(sourcesPath), { recursive: true });
    const tmpPath = `${sourcesPath}.${process.pid}.${Date.now()}.tmp`;
    const payload = `${JSON.stringify(sources, null, 2)}\n`;
    await fs.promises.writeFile(tmpPath, payload, 'utf8');
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await fs.promises.rename(tmpPath, sourcesPath);
          break;
        } catch (err) {
          const code = /** @type {NodeJS.ErrnoException} */ (err)?.code;
          const canRetry =
            (code === 'EPERM' || code === 'EBUSY') && attempt < RENAME_RETRY_DELAYS_MS.length;
          if (!canRetry) {
            throw err;
          }
          await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt]));
        }
      }
    } catch (err) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  /**
   * Hedef `sourcesPath` dosyası yoksa üst klasörü oluşturup `seedPath` dosyasını kopyalar.
   * Var olan dosya hiçbir koşulda ezilmez.
   */
  async function ensureInitialized() {
    if (fs.existsSync(sourcesPath)) {
      return;
    }
    fs.mkdirSync(path.dirname(sourcesPath), { recursive: true });
    try {
      await fs.promises.copyFile(seedPath, sourcesPath, fs.constants.COPYFILE_EXCL);
      logger.info('sources_initialized', { sourcesPath, seedPath });
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== 'EEXIST') {
        throw err;
      }
    }
  }

  /**
   * Mevcut aktif RSS kaynak listesini okur.
   * @returns {Promise<SourceEntry[]>}
   */
  async function list() {
    await ensureInitialized();
    return await loadFn(sourcesPath);
  }

  /**
   * Yinelenen URL veya kaynak adı kontrolü yapar; çakışma varsa Türkçe hata fırlatır.
   * @param {SourceEntry[]} sources
   * @param {string} normalizedUrl
   * @param {string} trimmedName
   */
  function assertNoDuplicate(sources, normalizedUrl, trimmedName) {
    const targetUrl = normalizeUrl(normalizedUrl);
    const targetName = trimmedName.toLowerCase();
    const existing = sources.find(
      (src) => normalizeUrl(src.url) === targetUrl || src.name.toLowerCase() === targetName,
    );
    if (existing) {
      throw new Error(`Bu kaynak zaten listede: ${existing.name}`);
    }
  }

  /**
   * Yeni bir RSS kaynağını doğrular (kategori, URL, ad, yinelenen ve canlı besleme testi)
   * ve başarılıysa listeye atomik olarak ekler.
   *
   * @param {{ category: string, url: string, name: string, weight?: number }} input
   * @returns {Promise<{ source: SourceEntry, itemCount: number, total: number }>}
   */
  async function add({ category, url, name, weight = 1.0 }) {
    const cat = normalizeCategory(category);
    if (!cat) {
      throw new Error(INVALID_CATEGORY_MESSAGE);
    }

    const rawUrl = String(url ?? '').trim();
    /** @type {URL} */
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error('Geçersiz URL biçimi. Lütfen http:// veya https:// ile başlayan tam bir adres girin.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Geçersiz URL protokolü. Yalnızca http:// veya https:// adresleri kabul edilir.');
    }
    const normalizedUrl = normalizeUrl(parsedUrl.toString());

    const trimmedName = String(name ?? '').replace(/\s+/g, ' ').trim();
    if (!trimmedName) {
      throw new Error('Kaynak adı boş olamaz.');
    }
    if (trimmedName.length > MAX_SOURCE_NAME_LENGTH) {
      throw new Error(`Kaynak adı en fazla ${MAX_SOURCE_NAME_LENGTH} karakter olabilir.`);
    }

    const normalizedWeight =
      typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1.0;

    await ensureInitialized();
    const initialSources = await loadFn(sourcesPath);
    assertNoDuplicate(initialSources, normalizedUrl, trimmedName);

    /** @type {SourceEntry} */
    const source = {
      name: trimmedName,
      url: normalizedUrl,
      category: /** @type {SourceEntry['category']} */ (cat),
      weight: normalizedWeight,
    };

    let items;
    try {
      items = await fetchFeed(source);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`RSS kaynağı doğrulanamadı: ${msg}`);
    }

    const itemCount = Array.isArray(items) ? items.length : 0;

    return enqueueWrite(async () => {
      await ensureInitialized();
      const currentSources = await loadFn(sourcesPath);
      assertNoDuplicate(currentSources, normalizedUrl, trimmedName);

      const nextList = [...currentSources, source];
      await writeSourcesAtomic(nextList);

      logger.info('source_added', {
        name: source.name,
        url: source.url,
        category: source.category,
        itemCount,
        total: nextList.length,
      });

      return { source, itemCount, total: nextList.length };
    });
  }

  /**
   * Kaynak adı (büyük/küçük harf duyarsız) veya normalize edilmiş URL ile eşleşen kaynağı siler.
   * Listede en az 1 kaynak kalmasını zorunlu kılar.
   *
   * @param {string} identifier
   * @returns {Promise<{ removed: SourceEntry, total: number }>}
   */
  async function remove(identifier) {
    const trimmed = String(identifier ?? '').trim();
    if (!trimmed) {
      throw new Error('Silinecek kaynak adı veya URL belirtilmelidir.');
    }

    const idLower = trimmed.toLowerCase();
    const idNormUrl = normalizeUrl(trimmed);

    return enqueueWrite(async () => {
      await ensureInitialized();
      const currentSources = await loadFn(sourcesPath);
      const index = currentSources.findIndex(
        (src) => src.name.toLowerCase() === idLower || normalizeUrl(src.url) === idNormUrl,
      );

      if (index === -1) {
        throw new Error(`Kaynak bulunamadı: ${trimmed}`);
      }
      if (currentSources.length <= 1) {
        throw new Error('En az 1 haber kaynağı kalmalıdır.');
      }

      const removed = currentSources[index];
      const nextList = currentSources.filter((_, idx) => idx !== index);
      await writeSourcesAtomic(nextList);

      logger.info('source_removed', {
        name: removed.name,
        url: removed.url,
        category: removed.category,
        total: nextList.length,
      });

      return { removed, total: nextList.length };
    });
  }

  /**
   * `sourcesPath` içindeki tüm RSS kaynaklarını canlı olarak test eder.
   */
  async function testAll() {
    await ensureInitialized();
    return await collectRss({ sourcesPath });
  }

  return { ensureInitialized, list, add, remove, testAll };
}
