const REDACTED_KEY_RE = /^(?:token|telegrambottoken|apikey|api_key|brevoapikey|geminiapikey|secret|password|authorization)$/i;

/**
 * Serbest metin içindeki yaygın API anahtarı, token ve yetkilendirme bilgilerini maskeler.
 * `Bearer` başlığı, `authorization:` kalıbından önce işlenerek `Bearer [REDACTED]` biçimi korunur.
 * @param {unknown} text
 * @returns {string}
 */
export function redactSecrets(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/\bBearer\s+[^\s"',}]+/gi, 'Bearer [REDACTED]')
    .replace(/xkeysib-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/(?<!\d)\d{6,}:[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .replace(/([?&](?:key|api[_-]?key|token)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(
      /(["']?(?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)(?!Bearer\s+\[REDACTED\])(?!\[REDACTED\])[^"',\s}]+/gi,
      '$1[REDACTED]',
    );
}

/**
 * Error nesnelerini ve iç içe verileri JSON'a serileştirilebilir, sırları maskelenmiş biçime dönüştürür.
 * Döngüsel referanslarda `'[Circular]'` döndürür.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
function serializeValue(value, seen = new WeakSet()) {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  seen.add(value);
  try {
    if (value instanceof Error) {
      const anyErr = /** @type {any} */ (value);
      /** @type {Record<string, unknown>} */
      const out = {
        name: value.name,
        message: redactSecrets(value.message),
      };
      if ('code' in anyErr && anyErr.code !== undefined) {
        out.code = serializeValue(anyErr.code, seen);
      }
      if ('status' in anyErr && anyErr.status !== undefined) {
        out.status = serializeValue(anyErr.status, seen);
      }
      if ('cause' in anyErr && anyErr.cause !== undefined) {
        const cause = anyErr.cause;
        if (cause !== null && typeof cause === 'object') {
          if (seen.has(cause)) {
            out.cause = '[Circular]';
          } else {
            /** @type {Record<string, unknown>} */
            const causeOut = {};
            if (cause instanceof Error) {
              causeOut.name = cause.name;
              causeOut.message = redactSecrets(cause.message);
              if ('code' in cause && cause.code !== undefined) {
                causeOut.code = serializeValue(cause.code, seen);
              }
              if ('status' in cause && cause.status !== undefined) {
                causeOut.status = serializeValue(cause.status, seen);
              }
            } else {
              for (const prop of ['name', 'message', 'code', 'status']) {
                if (prop in cause && cause[prop] !== undefined) {
                  causeOut[prop] = serializeValue(cause[prop], seen);
                }
              }
            }
            if (Object.keys(causeOut).length > 0) {
              out.cause = causeOut;
            }
          }
        } else {
          out.cause = serializeValue(cause, seen);
        }
      }
      return out;
    }

    if (Array.isArray(value)) {
      return value.map((item) => serializeValue(item, seen));
    }

    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (REDACTED_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = serializeValue(v, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Tek satır JSON log yazan yapılandırılmış logger üretir.
 * @param {{ writer?: (line: string) => void, errorWriter?: (line: string) => void, now?: () => Date }} [options]
 */
export function createLogger({
  writer = (line) => console.log(line),
  errorWriter = (line) => console.error(line),
  now = () => new Date(),
} = {}) {
  /**
   * @param {'info'|'warn'|'error'} level
   * @param {string} event
   * @param {Record<string, unknown>} [fields]
   */
  function emit(level, event, fields = {}) {
    const entry = {
      ts: now().toISOString(),
      level,
      event,
      .../** @type {Record<string, unknown>} */ (serializeValue(fields)),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      errorWriter(line);
    } else {
      writer(line);
    }
  }

  return {
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

export const log = createLogger();
