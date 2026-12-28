<p align="center"><img src="logo/png/icon-512.png" width="128" alt="Velvo logosu"></p>

<h1 align="center">Velvo</h1>

<p align="center"><b>LG webOS televizyonlar için altyazı ve ses dilini seçebildiğin, ücretsiz ve açık kaynak IPTV oynatıcı.</b></p>

<p align="center"><a href="README.md">English</a> · Türkçe</p>

---

## Neden Velvo?

LG televizyonlardaki birçok IPTV oynatıcı, **dosyanın içindeki (gömülü) altyazı ve ses kanallarını** değiştiremiyor. Filmde on altyazı dili olsa bile ilk açılanla kalıyorsun. Velvo bu sorunu çözmek için yazıldı:

- Dosyanın içindeki kanalları okur.
- Hangi dillerin olduğunu sen oynatmaya basmadan gösterir.
- Oynatıcıdan değiştirmene izin verir.

Velvo ücretsizdir. Reklam, üyelik ya da takip yoktur.

## Özellikler

- **Kendi listen**: Xtream Codes API (sunucu, kullanıcı adı, şifre) ya da M3U/M3U8 liste adresi
- **Altyazı ve ses**:
  - İzlerken gömülü altyazı ve ses kanalını değiştirme
  - Detay sayfasında dil rozetleri (MKV dosyalarında oynatmadan önce tespit edilir)
  - Altyazı görünümü: boyut, renk, konum
  - Dizi başına ses/altyazı hafızası: seçimin sonraki bölümlerde otomatik uygulanır
- **Sahne bilgisi**: filmi ya da bölümü duraklatıp çekim yeri gibi kaynaklı birkaç bilgi gösterir. [Kendi Mac'inde çalışan isteğe bağlı bir hizmet](companion/scene-facts/README.md) gerekir. Bkz. [Sahne bilgisi](#sahne-bilgisi).
- **TV'ye göre tasarım**:
  - Sinema tarzı, dinamik satırlı ana sayfa
  - Filmler, sezon ve bölümleriyle diziler, canlı TV, arama, Listem ve "izlemeye devam et"
  - Magic Remote ve normal kumandayla çalışır
- **Profiller**: herkesin kendi dil tercihleri, izleme ilerlemesi ve listesi
- **Arayüz dilleri**: Türkçe ve İngilizce. Uygulama, TV'nin diline göre birini otomatik seçer. [Kendi dilini ekle!](#çeviriler)

## Sorumluluk reddi

**Velvo yalnızca bir medya oynatıcıdır. Hiçbir kanal, film, dizi ya da liste içermez, sağlamaz, satmaz ve bunlara bağlantı vermez.**

Kullanma hakkına sahip olduğun bir sağlayıcıdan kendi listeni edinmen gerekir. Velvo projesi korsanlığı desteklemez. Hak sahibinin izni olmadan içerik izlemek ülkende yasa dışı olabilir; ne oynattığının sorumluluğu sana aittir. Projeyle gelen [demo liste](docs/demo.m3u) yalnızca açık lisanslı filmler ve herkese açık test yayınları içerir.

## Demo listeyle dene

Giriş ekranında **M3U**'yu seç ve şu adresi gir:

```
https://ftanborn.github.io/velvo/demo.m3u
```

Demo listedeki *Sintel* filminde 1 ses ve 10 gömülü altyazı dili var. Altyazı değiştirmeyi hemen deneyebilirsin.

Velvo ayrıca M3U listelerinde isteğe bağlı iki alanı okur: `tvg-backdrop` (ana sayfa ve detay için yatay görsel) ve `tvg-plot` (kısa özet). Nasıl kullanıldıklarını demo listede görebilirsin.

## TV kurulumu ve sürüm dağıtımı

Velvo'nun TV sürümleri LG'nin ücretsiz geliştirici araçlarıyla kurulur.

1. [webostv.developer.lge.com](https://webostv.developer.lge.com) adresinde ücretsiz bir hesap aç.
2. TV'de LG Content Store'dan **Developer Mode** uygulamasını kur. Bu hesapla giriş yap, *Dev Mode Status*'u aç ve TV'yi yeniden başlat.
3. Developer Mode uygulamasını tekrar aç ve *Key Server*'ı aç.
4. Dağıtım için kullanılan Mac'e Node.js 24 LTS, GitHub CLI (`gh`) ve webOS CLI kur.

```bash
npm install -g @webos-tools/cli@3.2.6
```

```bash
ares-setup-device
```

TV'yi `lg-tv` adıyla, IP adresi, `9922` portu ve `prisoner` kullanıcısıyla ekle.

```bash
ares-novacom --device lg-tv --getkey
```

Developer Mode uygulamasında görünen parolayı gir.

Dağıtım betiğini Mac'te, deponun kök dizininden çalıştır. `fork` adlı Git uzak deposu, Velvo sürümlerini yayımlayan GitHub fork'unu göstermeli. `gh` bu depodaki Actions çalıştırmalarını okuyabilmeli.

- `node scripts/tv-release.cjs` komutu `fork/main` dalının güncel sürümünü geçici bir dizine çıkarır, kontrolleri çalıştırır, uygulama ve servisi birlikte paketler ve CI durumunu bildirir. CI beklemedeyken veya durumuna erişilemediğinde yerel kontroller başarılı olabilir. Komut geçici paketi siler ve TV'ye bağlanmaz.
- `node scripts/tv-release.cjs --deploy --playback-cleared` komutu Velvo'yu `lg-tv` cihazına kurar. Bu Mac'ten dağıtım için açık izin aldıktan ve TV'de kimsenin izlemediğini doğruladıktan veya izlemeyi kesmek için o anda izin aldıktan sonra çalıştır. Betik, `fork/main` dalının güncel commit'i için başarılı bir **Velvo CI** push çalıştırması gerektirir. Paketi o commit'ten oluşturur ve uygulamayı yerinde güncellemeden önce CI durumuyla dalın ucunu tekrar kontrol eder. Ardından Velvo'yu açıp çalıştığını doğrular.

Geliştirme sırasında yerel bir paket oluşturmak için şu komutu çalıştır. Test kurulumları dahil TV'ye yapılan tüm kurulumlarda Mac'teki dağıtım betiğini kullan.

```bash
ares-package app service -o dist
```

Geliştirici Modu oturumu yaklaşık 50 saat sonra biter. Uygulamanın silinmemesi için Developer Mode uygulamasından *Extend* ile süreyi uzat.

## Uyumluluk

- Chrome 38 web motorlu LG 55SK7900 (2018) üzerinde test edildi. Daha yeni webOS TV'lerde de çalışması beklenir.
- **Ses değiştirme**, standart HTML5 `audioTracks` API'sini kullanır.
- **Gömülü altyazı**, webOS medya servisini (`luna://com.webos.media`) kullanır. Diğer açık kaynak webOS oynatıcıları da aynı yolu izler.
  - Bu servis resmi olarak belgelenmemiştir.
  - Desteklemeyen bir TV'de Velvo seçeneği gizler ve bunu açıkça söyler; sessizce hata vermez.

## Geliştirme

- Her şey `app/` klasöründen çalışır. Düz HTML, CSS ve JavaScript'tir; derleme adımı ya da framework yoktur.
- **Kod ES5 kalmalı.** Eski webOS TV'ler Chrome 38 kullandığı için bunlar orada çalışmaz:
  - JavaScript: `let`/`const`, ok fonksiyonları, template string, `Object.assign`, `Array.prototype.find`, `includes`, `startsWith`, `closest`
  - CSS: değişkenler, grid, flex `gap`
- Hızlı deneme için `app/index.html` dosyasını masaüstü tarayıcıda açabilirsin.
- TV'de hata ayıklamak için şunu çalıştır:

```bash
ares-inspect --device lg-tv --app io.github.ftanborn.velvo --open
```

## Çeviriler

Arayüz Türkçe yazılır ve çalışırken çevrilir. Yeni bir dil eklemek için (örneğin Almanca):

1. `app/js/i18n.js` içine bir `DICT.de` sözlüğü ekle. `DICT.en`'i kopyalayıp değerleri çevir.
2. Bölüm numarası, süre gibi sayı içeren cümleler için `RULES.de` ekle.
3. `A.UI_LANGS` listesine `['de', 'Deutsch']` satırını ekle.

Katkılara (pull request) açığız.

## Yol haritası

- Canlı kanallar için yayın akışı (EPG)
- Daha fazla arayüz dili
- Samsung Tizen sürümü

## Lisans

Velvo, [GNU Genel Kamu Lisansı v3.0](LICENSE) ile lisanslanmıştır. Kullanabilir, inceleyebilir, paylaşabilir ve değiştirebilirsin. Değiştirilmiş bir sürümü dağıtırsan, o sürüm de aynı lisansla açık kaynak kalmalıdır.

Üçüncü taraf bileşenler ve demo içerik kaynakları [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) dosyasında listelenir.

## Gizlilik

Velvo hiçbir veri toplamaz. Liste bilgilerin ve tercihlerin TV'nde kalır. [Gizlilik politikasını](PRIVACY.md) oku (çevrim içi: [ftanborn.github.io/velvo/privacy.html](https://ftanborn.github.io/velvo/privacy.html)).

### Sahne bilgisi

Film ya da bölüm oynarken kontrollerden **Sahne bilgisi**'ni seç. Velvo duraklatır ve bir panel açar. Panelde yalnızca duraklattığın ana ait bilgiler, kaynaklarıyla birlikte gösterilir ve sayılır. Yoksa **Bu an için sahne bilgisi yok** yazar. Bulunan diğer bilgiler, **Film bilgileri** gibi kendi adını taşıyan bir satırın arkasındadır. OK o satırı açar, Geri sahneye döner. Toplamda en fazla altı kart vardır. Sahnedeyken Geri tuşu paneli kapatır, önceden oynuyorsa video devam eder. Canlı TV'de bu düğme yoktur ve sen basmadan hiçbir şey aranmaz.

Bilgiler Mac'inde çalıştırdığın bir hizmetten gelir: kendi notlarından ve orada açarsan web aramasından. Yerel modda Mac’indeki Apple Vision (ya da orada kurup seçtiysen bir Qwen3-VL modeli), duraklattığın görüntüdeki nesneleri tanımaya çalışır ve mevcut notlarını bu tahminlere göre sıralar. Yerel modda bulut hizmeti veya API anahtarı kullanılmaz. Orada açar ve TV'de izin verirsen Mac, not ya da anahtar olmadan da çekim yerlerini Wikidata'da arayabilir. Oraya yalnızca yapımın adı, sonra da bulunan kayıtların herkese açık numaraları gider. Bu numaralar aynı adlı yapımlardan hangisinin seçildiğini Wikimedia'ya belli edebilir. Mac'in duraklatılan görüntüde tanıdıkları Mac'te kalır ve hangi yerin önce gösterileceğini belirler. Bu yer yalnızca belki ilgili olarak gösterilir, hiçbir zaman bu sahne olarak değil. [Hizmeti kur](companion/scene-facts/README.md) (İngilizce), sonra TV'yi **Ayarlar → Sahne bilgisi** bölümünden eşleştir. TV, Mac'le yalnızca TLS üzerinden konuşur ve doğrulayabildiği bir sertifika ister; kurulum bunu anlatır. Bu henüz bir TV'de denenmedi. Velvo her basışta önce Mac'in ve kullandığı hizmetlerin onayladıklarınla aynı olduğunu denetler. Buluta bir şey gitmeden önce izin ister; altyazı satırları ve sahne görüntüsü için ayrıca sorar. LG C3 dahil birçok TV uygulamanın görüntüyü ekrandan okumasına izin vermez, bu yüzden sonuçlar genellikle görüntüsüz bulunur.

Ayrı bir izin olan **Görüntü için videoyu bellekte tut** varsayılan olarak kapalıdır. Açarsan Velvo oynayan sıkıştırılmış videonun en çok 24 MiB kadarını TV'nin belleğinde tutar ve görüntüyü ondan hazırlar. Bazı MP4 dosyalarında çalışır. Bazı MKV dosyalarında da çalışır. Sarınca görüntü ancak oynatıcı videoyu baştan okumaya başlarsa geri gelir. Sağlayıcının da dosyalarını açıkça tanımlaması gerekir. Bir tarayıcıda çevrimdışı denendi, TV'de denenmedi. Diske bir şey yazılmaz ve fazladan veri istenmez. [Neyin tutulduğu ve ne zaman silindiği](docs/relay-frame.md) (İngilizce).

TV, HEVC ile sıkıştırılmış filmlerden görüntü hazırlayamaz. [Mac'inde açarsan](companion/scene-facts/README.md#films-in-hevc-decoded-on-this-mac) (İngilizce) üçüncü bir izin olan **HEVC videoyu çözmesi için Mac'ime gönder** ile her basışta duraklatılan anın sıkıştırılmış videosu oraya gider: en çok 8 MiB, 360 kare ve 10 saniye, ses olmadan. Mac tek bir küçük görüntüyü geri verir ve videoyu saklamaz. Varsayılan olarak kapalıdır, bazı MKV dosyalarında çalışır ve yalnızca çevrimdışı denendi.

- **Sahne bilgisi**: yalnızca bu an için yazdığın notlar. Kartlarında **Bu sahne** yazar.
- **Olası eşleşmeler**: Mac'in görüntüden tahminiyle eşleşenler. Bu ana ait oldukları doğrulanmadı. Bir tahmin hiçbir bilgiyi sahne bilgisi yapmaz.
- **Film bilgileri** ya da **Dizi ve bölüm bilgileri**: yapımın geneliyle ilgili. Bu kartların bazıları, köprü gibi bir ipucu duraklattığın sahneyle ortak olan bir sahne ya da eşya hakkındadır. Kaynak hangi sahne olduğunu belirtmez ve kart bunu yazar.

Ad ve yıl kesin değilse arama yapılmaz, kaynağı olmayan hiçbir şey gösterilmez. Bu yüzden birçok yapımda bilgi çıkmaz.

### Altyazı zamanlaması

Altyazı erken veya geç geliyorsa film ya da bölüm oynarken **Altyazı → Altyazı zamanlaması** bölümünü aç. Altyazıyı 0,1 saniyelik adımlarla en çok 120 saniye kaydırabilirsin: sol daha geç, sağ daha erken gösterir. Hızlanmak için tuşu basılı tut veya sayıyı seçip saniyeyi yaz. OK uygular, Geri vazgeçer. Ayar, oynatıcıdan çıkana, kaynağı değiştirene veya başka bir bölüme geçene kadar o altyazı için geçerlidir. İndirilen altyazılarda ve Velvo'nun kendi çizdiği gömülü altyazılarda çalışır, televizyonun çizdiklerinde çalışmaz. Gömülü altyazının önizlemesi yalnızca yüklenmiş metni gösterir. Kalanı OK'e bastıktan sonra yüklenir.

Aynı paneldeki **Otomatik eşitle**, indirilen altyazının ne kadar kaydığını bulmaya çalışır. Satırların başlama anlarını aynı videonun içindeki altyazılarla karşılaştırır (dil farklı olabilir) ve sonucu önizler. Sabit bir kaydırma uymazsa 23,976, 24 ve 25 kare/saniye arasındaki altı dönüşümü dener; bu, konuşmadan gittikçe uzaklaşan altyazılar içindir. O zaman hız ve kalan kaydırma birlikte gösterilir, örneğin “Hız 23,976 → 25 fps · 0,2 sn erken”. Konuşmayla karşılaştır, sonra OK ile uygula veya Geri ile vazgeç. Önerilen değeri uyguladıysan **Eşitlemeyi geri al**, zamanlamayı veya altyazıyı değiştirene kadar önceki değere döner. Öneriyi uygulamadan önce elle değiştirirsen bu senin ayarın sayılır ve geri alma sunulmaz. Karşılaştırma yalnızca sen istediğinde TV'de yapılır. Altyazı metnini veya sesi okumaz ve sağlayıcına bağlantı açmaz. Velvo güvenilir bir eşleşme bulamazsa, eksik bir bölüm ya da zamanlamada bir değişiklik saptarsa mevcut ayarı korur. Kısa bir sahnedeki kaymayı gözden kaçırabilir. Önizlemeyi videonun birkaç farklı yerinde kontrol et. MKV dosyalarında, satırların bitişini de içeren altyazı dizininin TV'de hazır olması gerekir. Dizin dosyanın başındaysa, video yerel aktarıcıyla oynadığı sürece baştan başlatıldığında da çalışır. Dizin dosyanın sonundaysa yalnızca video 30 saniyeden sonraki kayıtlı bir yerden devam ettiyse ve aktarıcı dizini yükleyebildiyse hazırdır; yani kaldığın yerden devam etmek tek başına yetmeyebilir. Aynı oynatmada daha önce açtığın bir gömülü altyazının dizini de kullanılır. Yüklenmediyse bir gömülü altyazıyı bir kez açıp indirilen altyazıyı yeniden seçebilirsin. Bu, zamanlamayı sıfırlar ve gömülü altyazıya her geçişte olabileceği gibi sağlayıcıdan okuma yapabilir. Farklı kurgu veya eksik satırlar bu ayarla düzelmez.

Hız düzeltmesi her satırın hem başlangıcını hem bitişini taşır. Kayıtlı altyazı dosyası ve videonun hızı değişmez. Kaydırıcı, yazılan saniye ve Geç/Erken yalnızca kaydırmayı değiştirir. **Sıfırla** her zaman hem kaydırmayı hem hızı kaldırır. **Eşitlemeyi geri al** ikisini de eşitlemeden önceki hâline döndürür; bu, daha önceki bir hız düzeltmesi olabilir. Gösterilen kare hızları zamanlamadan çıkarılır, videodan veya altyazıdan okunmaz; bu altısı dışında bir hız önerilmez. Öneri için tek bir hızın baştan sona uyması, başka bir hızın ona yaklaşmaması ve videodaki kullanılabilir hiçbir altyazının buna ters düşmemesi gerekir. Yaklaşık 17 dakikadan kısa altyazılarda 23,976 ile 24 ayırt edilemediği için hız düzeltmesi önerilmez.

### İngilizce altyazıları otomatik bulma

**Ayarlar → Dil ve altyazı** bölümündeki **İngilizce altyazıları otomatik bul** seçeneği varsayılan olarak açıktır. Tercih edilen altyazı dili İngilizce ise, ses de İngilizce olsa bile Velvo önce gömülü, ardından kayıtlı altyazıyı kullanır. İkisi de yoksa ve OpenSubtitles API anahtarı kayıtlıysa, oynatma başladıktan sonra arka planda eşleşen bir İngilizce altyazı arar. Bölümlerde dizinin IMDb kimliği eşleşmelidir. Bir film kopyasında otomatik arama ve kayıtlı altyazıyı yeniden kullanma, güvenilir kimlik ve sürüm bilgisi gerektirir. Elle yaptığın altyazı seçimi ve bir dizi için kaydettiğin altyazı tercihi (**Kapalı** dahil) önceliklidir. Anahtarı oynatma sırasında **Altyazı → İnternette altyazı bul** menüsünden kaydedebilirsin.

Velvo, sonuçlar arasından seçim yapmak için en çok üç altyazıyı sırayla indirir ve satırların başlama anlarını videonun içindeki altyazılarla karşılaştırır (dil farklı olabilir). En iyi uyanı gösterir ve yalnızca onu saklar. Birkaç parçadan biri olarak veya yalnızca yabancı dildeki satırlar için listelenen sonuçları almaz. Karşılaştırmada kaymış sahneler, değişen gecikme veya eksik bölümler saptarsa o sonucu eler; kısa olanlar gözden kaçabilir. En iyi sonucun yine de kaydırılması gerekiyorsa veya Velvo'nun düzeltebildiği başka bir hıza göre hazırlanmışsa Velvo ona dokunmaz, Altyazı listesinde **Zamanlama önerisini dene** seçeneğini sunar. Önizleme, uygulama ve geri alma **Otomatik eşitle** ile aynıdır. Gömülü altyazı zamanlaması, o düğme için yukarıda anlatılan koşullarda kullanılabilir. Yoksa Velvo en üst sıradaki sonucu alır ve zamanlamasının denetlenmediğini belirtir.

- Listedeki **Daha fazla denetle**, başka sonuçları da karşılaştırır. Bir kopya için toplam en çok on indirme yapılır. O kopya için elinde olan dosyalar yeniden indirilmez. Eski bir sürümün kaydettiği altyazıların dosya numarası yoktur. Velvo bu durumda sürüm adı birebir aynı olan sonuçları atlar, böyle bir sonuç bulamazsa hiçbir şey indirmeden önce seni uyarır. Kendi seçtiğin veya kaydettiğin altyazı, zamanlamasını ayarladığın altyazı ve Kapalı seçimi, sen **Daha iyi eşleşeni kullan** seçeneğini seçene kadar değişmez.
- Velvo bir film kopyası veya bölüm için hangi dosyaları indirdiğini hatırlar, yeniden oynatınca onları tekrar indirmez. Bu, şifren değiştiğinde veya başka bir hesaba geçip geri döndüğünde de geçerlidir. Yol içeren bir sunucu adresi veya olağan `get.php` adresi dışındaki bir liste adresi gizli bilgi içerebileceğinden tanınmaz. Bunlara yeniden giriş yapmak yeni bir sayım başlatır. Otomatik kaydedilen altyazıyı indirme yapmadan TV'de yeniden karşılaştırır.
- OpenSubtitles indirme hakkının bittiğini bildirirse veya yavaşlamasını isterse durur. Her durumda yaklaşık 90 saniyelik çalışmadan sonra durur. Duraklatma, sarma ve arabelleğe alma sırasında, video yeniden oynayana kadar bekler.
- Eşleşme, satırların gömülü altyazılarla aynı anda başladığını gösterir. Her satırın veya çevirinin doğru olduğunu kanıtlamaz.
