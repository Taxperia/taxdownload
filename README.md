# TaxDownload

IDM alternatifi, çok parçalı indirme yöneticisi. Electron + Node.js ile yazılmıştır; harici çalışma zamanı bağımlılığı yoktur (tüm ikonlar/dosyalar kodla üretilir).

## Özellikler

- **Çok parçalı indirme:** HTTP Range ile dosya başına 1–32 bağlantı; bir segment bitince en büyük kalan segment otomatik ikiye bölünür (IDM tarzı dinamik bölme). Dosya önceden tam boyut ayrılır, segmentler kendi offset'ine yazar — birleştirme adımı yoktur.
- **Duraklat / Sürdür / Yeniden başlatmada devam:** Segment ilerlemesi diske yazılır; uygulama çökse bile kaldığı yerden devam eder. Resume öncesi ETag/Last-Modified/boyut doğrulaması yapılır, kaynak değiştiyse baştan başlar.
- **Kuyruk:** Eşzamanlı indirme sayısı ayarlanabilir (vars. 3), sürükle-bırak önceliklendirme, tekil/toplu duraklat-sürdür-iptal, hız/ETA/bağlantı sayısı görünümü.
- **Hız sınırı:** Tüm indirmeleri kapsayan global token-bucket sınırı (KB/s, 0 = sınırsız), ayar değişimi anında uygulanır.
- **Zamanlama:** İndirme başına tek seferlik tarih-saat; günlük indirme penceresi (ör. 02:00–08:00, kapanınca otomatik duraklatma opsiyonu). Uygulama kapalıyken kaçırılan zamanlamalar açılışta yakalanır.
- **Tarayıcı entegrasyonu (Chrome + Edge + Firefox):** MV3 uzantı + Native Messaging. Bağlam menüsü "TaxDownload ile indir", tarayıcı indirmelerini yakalayıp devretme, URL başına cookie/referrer iletme, popup'tan hızlı ekleme. Registry kayıtları HKCU'ya yapılır (admin gerekmez), uygulama içinden "Kaydet/Onar".
- **Panoya izleme:** Kopyalanan indirme bağlantısını algılar (kapalı / sor / otomatik ekle modları).
- **Tepsi:** Kapatınca tepsiye küçülür; tepsi menüsünden toplu duraklat/sürdür/çıkış.

## Mimari

```
src/
  main/
    main.js              # pencere, tepsi, IPC, pipe sunucusu, ayar uygulama
    preload.js           # contextBridge köprüsü (kanal beyaz listesi)
    ipc.js               # renderer ↔ ana süreç handler'ları
    pipeServer.js        # \\.\pipe\taxdownload(-<pid>) — native host köprüsü
    httpServer.js        # 127.0.0.1:58321 — uzantılar için kurulumsuz köprü
    clipboard.js         # panoya izleme (worker penceresinde çalışır*)
    native/
      nmh-host.js        # native messaging host — saf Node script'i
      register.js        # launcher.cmd + manifest üretimi + HKCU registry
    engine/
      downloadTask.js    # probe, segment planlama, dinamik bölme, resume
      segment.js         # tek Range worker'ı (retry/backoff/stall)
      throttle.js        # global token-bucket hız sınırı + Speedometer
      queue.js           # kuyruk durum makinesi, kalıcılık
      scheduler.js       # tek seferlik + günlük pencere zamanlayıcı
      store.js           # atomic-write JSON kalıcılık (userData)
    clipboard/worker.*   # panoya izci penceresi
  renderer/              # vanilla HTML/CSS/JS arayüz (koyu tema, Türkçe)
extension/               # Chromium MV3 uzantısı
extension/firefox/       # Firefox (MV3 background.scripts) varyantı
scripts/
  gen-icons.js           # PNG/ICO üretimi (bağımlılıksız)
  smoke-test.js          # motor duman testi (lokal HTTP sunucusuyla)
  e2e-test.js            # pipe + native host + indirme uçtan uca testi
  register-test.js       # launcher/manifest/registry testi
```

> \* Windows'ta Electron main process'ten sık `clipboard.readText()` çağrıları named pipe sunucusunun `connection` olaylarını sessizce bozuyor; panoya okumaları bu yüzden gizli bir worker penceresinde (renderer süreci) yapılır. Aynı şekilde Electron GUI modu stdout'a başlangıçta bir CRLF bastığı ve `process.stdin`'i bozuk olduğu için native messaging host'u `ELECTRON_RUN_AS_NODE=1` ile saf Node olarak çalışır (bkz. `native/nmh-host.js` + `register.js` içindeki launcher üretimi).

## Çalıştırma

```bash
npm install
npm start          # uygulamayı geliştirme modunda başlat
npm run smoke      # motor duman testi (ağ gerektirmez)
npm run e2e        # çalışan uygulamaya karşı uçtan uca test (uygulama açıkken)
npm run icons      # ikonları yeniden üret
npm run ext:build  # uzantıları senkronla + zip/xpi paketle
npm run dist       # NSIS kurulum paketi (dist/TaxDownload Setup x.y.z.exe)
```

## Firefox indirmelerini TaxDownload’a aktarma

1. TaxDownload’da **Tarayıcılar → Mozilla Firefox → Native kaydet** düğmesine tıklayın. Eski bir kurulumdan geçiyorsanız **Native kaydı onar** düğmesini kullanın.
2. Firefox’ta `about:debugging#/runtime/this-firefox` adresini açın. **Geçici Eklenti Yükle** ile `extension/firefox/manifest.json` dosyasını veya `taxdownload-firefox-1.1.1.xpi` paketini seçin. TaxDownload’daki **Uzantı klasörünü aç** düğmesi `manifest.json` dosyasının bulunduğu klasörü açar.
3. Firefox araç çubuğundan TaxDownload eklentisini açın. **Bağlı** durumunu ve **İndirmeleri yakala** ayarını kontrol edin. Ayarlardan **Tüm dosya türlerini yakala** seçeneğini açarak dosya uzantısı filtresini kaldırabilirsiniz.
4. Bir dosya bağlantısına normal şekilde tıklayın. Firefox indirmeyi başlatır ve eklenti kısa süreliğine duraklatır. TaxDownload isteği kabul edince indirme onun kuyruğunda görünür. Uygulamaya ulaşılamazsa Firefox indirmeye devam eder.

Çok küçük dosyalar, eklenti duraklatamadan Firefox’ta tamamlanabilir. Doğrudan HTTP(S) dosya bağlantısında **sağ tık → TaxDownload ile indir** seçeneği, aktarımı baştan TaxDownload’da başlatır.

Geçici eklenti Firefox yeniden başlatılınca kaldırılır. Kalıcı kurulum için XPI paketinin Mozilla tarafından imzalanması gerekir. [Mozilla’nın geçici kurulum kılavuzu](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) · [Mozilla’nın imzalama kuralları](https://support.mozilla.org/en-US/kb/add-on-signing-in-firefox).

## Chrome ve Edge uzantısı

`chrome://extensions` veya `edge://extensions` sayfasında **Geliştirici modu → Paketlenmemiş öğe yükle** ile `extension/` klasörünü seçin. Uzantı önce yerel HTTP alıcısını dener. TaxDownload kapalıyken otomatik açılabilmesi için uygulamanın **Tarayıcılar** bölümünde ilgili tarayıcının Native kaydını yapın.

Uzantı kaynağı `extension/` klasöründedir. `npm run ext:build` ortak dosyaları `extension/firefox/` altına kopyalar ve `dist-ext/` altında Chromium ZIP ve Firefox XPI paketlerini üretir.

## Notlar

- Kalıcılık `%APPDATA%\taxdownload\` altındadır (settings.json, downloads.json, native-host/, pipe-name.txt).
- Native host, çalışan uygulamayı `\\.\pipe\taxdownload-<pid>` (benzersiz ad; sabit ad yedek) üzerinden bulur; uygulama kapalıysa onu başlatıp tekrar dener.
- Yükleme klasörü, bağlantı sayısı, hız sınırı, proxy ve zamanlama penceresi Ayarlar'dan değiştirilir.

## Logo alternatifleri

20 tasarımın önizlemesi ve ayrı PNG dosyaları [logo galerisinde](logos/README.md).
