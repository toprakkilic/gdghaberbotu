import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDraftText } from '../src/content/formatter.js';
import {
  escapeHtml,
  isSafeHttpUrl,
  renderTelegramHtml,
  buildWhatsAppLink,
  renderEmail,
} from '../src/services/render.js';

function makeDraft(overrides = {}) {
  const base = {
    id: 'a'.repeat(64),
    category: 'ai',
    title: 'Yeni Yapay Zeka Aracı',
    summary: 'Geliştiriciler için açık kaynaklı araç duyuruldu.',
    question: 'Sizce ekip içinde kullanışlı olur mu?',
    url: 'https://example.com/haber?a=1&b=2',
    source: 'Example Tech',
    ...overrides,
  };
  return {
    ...base,
    text: overrides.text ?? formatDraftText(base),
  };
}

describe('render helpers', () => {
  it('escapeHtml özel HTML karakterlerini (&, <, >, ") escape eder', () => {
    assert.equal(
      escapeHtml('<b title="x&y">a > b</b>'),
      '&lt;b title=&quot;x&amp;y&quot;&gt;a &gt; b&lt;/b&gt;',
    );
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
  });

  it('renderTelegramHtml başlık, özet, kaynak ve metindeki özel karakterleri escape eder', () => {
    const draft = makeDraft({
      title: 'A < B & C > "D"',
      summary: 'Özet <script>alert("x")</script> & detay.',
      source: 'Tech & "Dev" <Blog>',
      question: 'Sizce A < B mi?',
      url: 'https://example.com/a?x=1&y="2"',
    });

    const html = renderTelegramHtml(draft);

    assert.match(html, /^🤖 <b>A &lt; B &amp; C &gt; &quot;D&quot;<\/b>/);
    assert.ok(html.includes('Özet &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; detay.'));
    assert.ok(
      html.includes(
        '🔗 Detaylı bilgi için: <a href="https://example.com/a?x=1&amp;y=&quot;2&quot;">Tech &amp; &quot;Dev&quot; &lt;Blog&gt;</a>',
      ),
    );
    assert.ok(html.includes('💬 Sizce A &lt; B mi?'));
    assert.ok(html.includes('📋 <i>Kopyalanacak metin:</i>'));
    assert.ok(html.includes(`<pre>${escapeHtml(draft.text)}</pre>`));
    assert.ok(html.includes('*A &lt; B &amp; C &gt; &quot;D&quot;*'));
    assert.ok(!html.includes('<script>'));
  });

  it('renderTelegramHtml sharedBy, sharedAt, closedNote, lateNote ve slowNotice seçeneklerini ekler', () => {
    const draft = makeDraft({ category: 'dev' });

    const shared = renderTelegramHtml(draft, { sharedBy: 'Ali <Admin>', sharedAt: '09:15' });
    assert.match(shared, /^💻 <b>/);
    assert.ok(shared.endsWith("\n\n✅ <b>Ali &lt;Admin&gt;</b> tarafından WhatsApp'a paylaşıldı · 09:15"));

    const sharedNoTime = renderTelegramHtml(draft, { sharedBy: 'Veli' });
    assert.ok(sharedNoTime.endsWith("\n\n✅ <b>Veli</b> tarafından WhatsApp'a paylaşıldı"));

    const closed = renderTelegramHtml(draft, { closedNote: true });
    assert.ok(closed.endsWith('\n\nℹ️ Bugünün haberi paylaşıldı.'));

    const late = renderTelegramHtml(draft, { lateNote: true });
    assert.ok(late.startsWith('⏱️ <i>Geç gelen taslak:</i>\n\n💻 <b>'));

    const slow = renderTelegramHtml(draft, { slowNotice: true });
    assert.ok(slow.endsWith('\n\n⏳ Hâlâ hazırlanıyor…'));
  });

  it('buildWhatsAppLink emoji, Türkçe karakter ve satır sonlarını bozmadan encode eder', () => {
    const text = '🤖 *Yapay Zeka & Geliştirme*\nğüşıöç ĞÜŞİÖÇ ile yeni haber.\n🔗 https://example.com\n💬 Sizce nasıl?';
    const link = buildWhatsAppLink(text);

    assert.ok(link.startsWith('https://api.whatsapp.com/send?text='));
    const encoded = link.slice('https://api.whatsapp.com/send?text='.length);
    assert.ok(!encoded.includes('\n'));
    assert.ok(!encoded.includes('🤖'));
    assert.equal(decodeURIComponent(encoded), text);
  });

  it('gerçek formatDraftText çıktısıyla uzun taslak 4096 karakteri aşmaz', () => {
    const longDraft = makeDraft({
      title: 'Çok Uzun Başlık Örneği: Yapay Zeka ve Açık Kaynak Ekosisteminde Yeni Sürüm',
      summary:
        'Bu özet, gerçek bir taslakta oluşabilecek üst sınıra yakın uzunlukta Türkçe karakterler (ğüşıöçĞÜŞİÖÇ) ve & < > " sembolleri içeren iki cümleden oluşmaktadır. Geliştiriciler yeni sürümde performans ve bellek iyileştirmeleri elde ediyor.',
      url: `https://example.com/blog/${'uzun-haber-yolu-'.repeat(5)}detay?utm_source=test&ref=1`,
      question:
        'Bu yeniliklerin üniversite projelerinde ve gerçek dünya uygulamalarında nasıl bir fark yaratacağını düşünüyorsunuz?',
    });

    assert.ok(longDraft.text.length <= 600, `draft.text beklenenden uzun: ${longDraft.text.length}`);
    const html = renderTelegramHtml(longDraft, {
      lateNote: true,
      sharedBy: 'GDG Core Team Üyesi',
      sharedAt: '09:30',
      closedNote: true,
      slowNotice: true,
    });
    assert.ok(html.length <= 4096, `HTML 4096 sınırını aştı: ${html.length}`);
  });

  it('renderEmail konu, düz metin ve escape edilmiş HTML döndürür', () => {
    const draft = makeDraft({
      title: 'Node 24 <LTS> & Yenilikler',
      summary: 'Yeni sürüm "kararlı" olarak yayımlandı.',
      category: 'career',
    });

    const email = renderEmail(draft);
    assert.equal(email.subject, '[GDG Haber] Node 24 <LTS> & Yenilikler');
    assert.equal(email.text, draft.text);
    assert.ok(email.html.includes('🎓 <b>Node 24 &lt;LTS&gt; &amp; Yenilikler</b>'));
    assert.ok(email.html.includes('&quot;kararlı&quot;'));
    assert.ok(email.html.includes(escapeHtml(draft.text)));
  });

  it('isSafeHttpUrl yalnızca http/https kabul eder; güvensiz URL için <a> üretilmez', () => {
    assert.equal(isSafeHttpUrl('https://example.com/haber'), true);
    assert.equal(isSafeHttpUrl('http://example.com/haber'), true);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('not-a-url'), false);

    const unsafeDraft = makeDraft({
      url: 'javascript:alert(1)',
      source: 'Unsafe <Source>',
    });
    const tgHtml = renderTelegramHtml(unsafeDraft);
    const email = renderEmail(unsafeDraft);

    assert.ok(!tgHtml.includes('<a '));
    assert.ok(tgHtml.includes('🔗 Detaylı bilgi için: Unsafe &lt;Source&gt;'));
    assert.ok(!email.html.includes('<a '));
    assert.ok(email.html.includes('🔗 Detaylı bilgi için: Unsafe &lt;Source&gt;'));
  });
});
