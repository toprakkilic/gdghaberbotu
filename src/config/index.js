import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, '../../config.json');

/**
 * İç içe nesneleri ve dizileri özyinelemeli olarak dondurur.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return Object.freeze(obj);
}

/**
 * Boşlukları temizler; boşsa boş string döner.
 * @param {unknown} value
 * @returns {string}
 */
function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Pozitif milisaniye ayarını doğrular; eksikse varsayılanı döndürür.
 * @param {unknown} value
 * @param {number} fallback
 * @param {string} name
 * @returns {number}
 */
function resolvePositiveMs(value, fallback, name) {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} pozitif bir sayı (ms) olmalıdır. Verilen: ${String(value)}.`);
  }
  return value;
}

/**
 * Ortam değişkenleri ve config.json içeriğini birleştirip doğrular,
 * dondurulmuş bir yapılandırma nesnesi döndürür.
 *
 * @param {{ env?: NodeJS.ProcessEnv | Record<string, string | undefined>, fileConfig?: Record<string, any> }} params
 */
export function buildConfig({ env = {}, fileConfig = {} } = {}) {
  const telegramBotToken = cleanString(env.TELEGRAM_BOT_TOKEN);
  if (!telegramBotToken) {
    throw new Error('TELEGRAM_BOT_TOKEN eksik. Lütfen .env dosyasına BotFather token değerini ekleyin.');
  }

  const telegramChatId = cleanString(env.TELEGRAM_CHAT_ID);
  const brevoApiKey = cleanString(env.BREVO_API_KEY);
  const nodeEnv = cleanString(env.NODE_ENV) || 'development';
  const isProduction = nodeEnv === 'production';
  const scheduleOverride = cleanString(env.SCHEDULE_OVERRIDE);
  const rawDbPath = cleanString(env.DB_PATH);
  const dbPath =
    rawDbPath === ':memory:'
      ? ':memory:'
      : path.resolve(rawDbPath || './storage/haber-botu.sqlite');
  const rawSourcesPath = cleanString(env.SOURCES_PATH);
  const sourcesPath = path.resolve(
    rawSourcesPath ||
      (dbPath === ':memory:'
        ? './storage/sources.json'
        : path.join(path.dirname(dbPath), 'sources.json')),
  );
  const telegramAdminIds = cleanString(env.TELEGRAM_ADMIN_IDS)
    .split(',')
    .map(cleanString)
    .filter(Boolean);

  const baseSchedule = cleanString(fileConfig.schedule) || '0 9 * * *';
  const schedule = scheduleOverride || baseSchedule;
  if (!cron.validate(schedule)) {
    throw new Error(`Geçersiz cron zamanlama ifadesi (schedule): "${schedule}".`);
  }

  const morningStart = cleanString(fileConfig.morningStart) || '09:00';
  const catchUpUntil = cleanString(fileConfig.catchUpUntil) || '12:00';
  if (!HHMM_RE.test(morningStart)) {
    throw new Error(`Geçersiz morningStart biçimi (HH:MM bekleniyor): "${morningStart}".`);
  }
  if (!HHMM_RE.test(catchUpUntil)) {
    throw new Error(`Geçersiz catchUpUntil biçimi (HH:MM bekleniyor): "${catchUpUntil}".`);
  }
  if (morningStart >= catchUpUntil) {
    throw new Error(
      `morningStart (${morningStart}) değeri catchUpUntil (${catchUpUntil}) değerinden küçük olmalıdır.`,
    );
  }

  const timezone = cleanString(fileConfig.timezone) || 'Europe/Istanbul';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw new Error(`Geçersiz saat dilimi (timezone): "${timezone}".`);
  }

  const slowNoticeMs = resolvePositiveMs(fileConfig.slowNoticeMs, 45000, 'slowNoticeMs');
  const hardTimeoutMs = resolvePositiveMs(fileConfig.hardTimeoutMs, 180000, 'hardTimeoutMs');
  const retryDelayMs = resolvePositiveMs(fileConfig.retryDelayMs, 120000, 'retryDelayMs');
  const manualCooldownMs =
    Number.isFinite(fileConfig.manualCooldownMs) && fileConfig.manualCooldownMs >= 0
      ? fileConfig.manualCooldownMs
      : 30000;
  const dailyManualLimit =
    Number.isFinite(fileConfig.dailyManualLimit) && fileConfig.dailyManualLimit >= 0
      ? fileConfig.dailyManualLimit
      : 15;

  const warnings = [];

  const fileChannels = fileConfig.channels ?? {};
  const telegramEnabled = fileChannels.telegram?.enabled !== false;

  const fileEmail = fileChannels.email ?? {};
  const emailTo = Array.isArray(fileEmail.to)
    ? fileEmail.to.map(cleanString).filter(Boolean)
    : [];
  const emailFrom = cleanString(fileEmail.from);
  let emailEnabled = fileEmail.enabled === true;

  if (emailEnabled) {
    const missing = [];
    if (!brevoApiKey) missing.push('BREVO_API_KEY');
    if (!emailFrom) missing.push('channels.email.from');
    if (emailTo.length === 0) missing.push('channels.email.to');
    if (missing.length > 0) {
      emailEnabled = false;
      warnings.push(`E-posta kanalı kapatıldı; eksik ayarlar: ${missing.join(', ')}.`);
    }
  }

  return deepFreeze({
    nodeEnv,
    isProduction,
    dbPath,
    sourcesPath,
    schedule,
    scheduleOverridden: Boolean(scheduleOverride),
    morningStart,
    timezone,
    slowNoticeMs,
    hardTimeoutMs,
    catchUpUntil,
    retryDelayMs,
    manualCooldownMs,
    dailyManualLimit,
    telegramBotToken,
    telegramChatId,
    telegramAdminIds,
    idOnlyMode: !telegramChatId,
    brevoApiKey,
    channels: {
      telegram: { enabled: telegramEnabled },
      email: {
        enabled: emailEnabled,
        to: emailTo,
        from: emailFrom,
      },
    },
    warnings,
  });
}

/**
 * Repo kökündeki config.json dosyasını okuyup process.env ile birleştirir.
 * @param {string} [configPath]
 */
export function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const raw = fs.readFileSync(configPath, 'utf8');
  const fileConfig = JSON.parse(raw);
  return buildConfig({ env: process.env, fileConfig });
}
