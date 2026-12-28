/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Velvo — arayüz çevirisi.
 *
 * Kaynak dil Türkçe. Ekrana eklenen her metin düğümü, seçili dil Türkçe değilse
 * sözlükten (tam eşleşme) ya da kurallardan (sayı içeren kalıplar) çevrilir.
 * Film adı, özet, kategori adı gibi içerik alanları "nt" sınıfıyla işaretlenir ve çevrilmez.
 *
 * Yeni dil eklemek için: DICT ve RULES'a aynı anahtarlarla bir giriş ekleyin ve
 * A.UI_LANGS listesine dili yazın.
 */
(function (A) {
  'use strict';

  var DICT = {
    en: {
      // genel
      'Yükleniyor…': 'Loading…',
      'Bağlantı hatası': 'Connection error',
      'Zaman aşımı': 'Timed out',
      'Sunucu yanıtı okunamadı': "Couldn't read the server response",
      'Vazgeç': 'Cancel',
      'Kaydet': 'Save',
      'Bitti': 'Done',
      'Düzenle': 'Edit',
      // sahne bilgisi
      'Sahne bilgisi': 'Scene facts',
      'Sahne henüz hazır değil. Biraz sonra dene.': 'The scene isn\'t ready yet. Try again shortly.',
      'Mekân': 'Location',
      'Aksesuar': 'Prop',
      'Yapım': 'Production',
      'Çekim yeri': 'Filming location',
      'Bir sahnenin çekim yeri': 'Where one scene was filmed',
      'Yapan': 'Made by',
      'Görüntü yönetmeni': 'Cinematographer',
      'Yapım tasarımcısı': 'Production designer',
      'Kostüm tasarımcısı': 'Costume designer',
      'Besteci': 'Composer',
      'Bu sahne': 'This scene',
      'Yapımın geneli': 'The title in general',
      'Köprü': 'Bridge',
      'Kale': 'Castle',
      'Kilise': 'Church',
      'Deniz feneri': 'Lighthouse',
      'Liman': 'Harbor',
      'Plaj': 'Beach',
      'Çöl': 'Desert',
      'Orman': 'Forest',
      'Dağ': 'Mountain',
      'Şelale': 'Waterfall',
      'Kule': 'Tower',
      'Saray': 'Palace',
      'Müze': 'Museum',
      'Kütüphane': 'Library',
      'İstasyon': 'Station',
      'Havalimanı': 'Airport',
      'Otel': 'Hotel',
      'Okul': 'School',
      'Pazar': 'Market',
      'Tren': 'Train',
      'Araba': 'Car',
      'Motosiklet': 'Motorcycle',
      'Bisiklet': 'Bicycle',
      'Tekne': 'Boat',
      'Gemi': 'Ship',
      'Uçak': 'Aircraft',
      'Piyano': 'Piano',
      'Saat': 'Clock',
      'Kılıç': 'Sword',
      'Maske': 'Mask',
      'Telefon': 'Telephone',
      'Heykel': 'Statue',
      'Mac bağlantısı kurulmadı. Ayarlar → Sahne bilgisi bölümünden eşleştir.': 'No Mac is paired. Pair one in Settings → Scene facts.',
      'Bu yapımın adı ve yılı kesin değil. Yanlış bilgi göstermemek için arama yapılmadı.': 'The name and year of this title are not certain. Nothing was looked up, to avoid showing wrong facts.',
      'Mac\'e ulaşılamadı. Açık olduğunu ve aynı ağda olduğunu denetle.': 'Couldn\'t reach the Mac. Check that it is on and on the same network.',
      'Mac zamanında yanıt vermedi.': 'The Mac took too long to answer.',
      'Mac bu TV\'yi tanımıyor. Ayarlar → Sahne bilgisi bölümünden yeniden eşleştir.': 'The Mac doesn\'t know this TV. Pair it again in Settings → Scene facts.',
      'Mac şu anda meşgul. Biraz sonra yeniden dene.': 'The Mac is busy. Try again shortly.',
      'Mac\'in yanıtı kullanılamadı.': 'The Mac\'s answer couldn\'t be used.',
      'Mac\'in sertifikası doğrulanamadı, hiçbir şey gönderilmedi. Ayarlar → Sahne bilgisi bölümünden eşleştirmeyi yenile.': 'The Mac\'s certificate couldn\'t be verified, so nothing was sent. Pair again in Settings → Scene facts.',
      'Bu TV\'de güvenli bağlantı hizmeti yok.': 'This TV has no service for a secure connection.',
      'Oynatma ya da profil değişti. Kapatıp yeniden aç.': 'Playback or the profile changed. Close this and open it again.',
      'Arama hizmeti Mac\'teki anahtarı kabul etmedi.': 'The search service did not accept the key on the Mac.',
      'Arama sınırına ulaşıldı.': 'The search limit was reached.',
      'Arama zamanında bitmedi.': 'The search took too long.',
      'Mac arama hizmetine ulaşamadı.': 'The Mac couldn\'t reach the search service.',
      'Arama hizmetinin yanıtı kullanılamadı.': 'The search service\'s answer couldn\'t be used.',
      'Arama durduruldu.': 'The search was stopped.',
      'Web araması için izin gerekiyor': 'Web research needs your permission',
      'Yapımın adı, yılı, IMDb numarası ve bölümü Mac\'ine gider. Mac adı, yılı, bölümü ve sahneden tanınan bir sözcüğü şu hizmette arar:': 'The name, year, IMDb number and episode go to your Mac. The Mac searches for the name, year, episode and one word recognized in the scene with:',
      'Son altyazı satırlarını da kullan': 'Also use the last subtitle lines',
      'En çok iki satır Mac\'ine gider ve orada kalır. Yalnızca "köprü" gibi tek bir sözcük aranabilir.': 'Up to two lines go to your Mac and stay there. Only a single word such as "bridge" may be searched for.',
      'Bu anın küçük bir görüntüsünü de kullan': 'Also use a small picture of this moment',
      'Mac üzerinden şuna gönderilir:': 'Sent through the Mac to:',
      'Bu TV\'de okunamayabilir. Saklanmaz.': 'It may not be readable on this TV. Velvo does not store it.',
      'İzin ver ve ara': 'Allow and search',
      'Yalnızca Mac notları': 'Only notes on my Mac',
      'Mac notlarında bu sahne için bir şey yok.': 'The notes on the Mac have nothing for this scene.',
      'Kaynağı belli ve kesin bir bilgi bulunamadı.': 'No certain fact with a source was found.',
      'Bulunan bilgiler:': 'Facts found:',
      'Kaynak hangi sahne olduğunu belirtmiyor. Duraklattığın sahneyle ilgisi bilinmiyor.': 'The source does not say which scene it means. Whether it has to do with the one you paused is not known.',
      'Kaynak, yapımda kullanılan bir eşyadan söz ediyor. Ekrandaki olduğu bilinmiyor.': 'The source is about an object used in the production. Whether it is the one on screen is not known.',
      'Kaynak:': 'Source:',
      'Yapay zekânın görüntü tahmini, bilgi değil:': 'AI guess from the picture, not a fact:',
      'Altyazıda geçen sözcük:': 'Word in the subtitles:',
      'Web araması:': 'Web search:',
      'Görüntü okunamadı, onsuz arandı.': 'The picture couldn\'t be read, so the search went on without it.',
      'Kaynaklar aranıyor…': 'Searching sources…',
      'Mac denetleniyor…': 'Checking the Mac…',
      'Mac\'teki ayarlar değişti. Yeniden dene, gerekirse izin yeniden sorulur.': 'The settings on the Mac have changed. Try again. You may be asked for permission anew.',
      'Mac notlarına bakılıyor…': 'Checking the notes on the Mac…',
      'Kapat': 'Close',
      'İzinler': 'Permissions',
      'Duraklatılan film ya da bölüm için birkaç kaynaklı bilgi gösterir. Kendi Mac\'inde çalışan ayrı bir hizmet gerekir. Kurulum: companion/scene-facts/README.md': 'Shows a few facts with sources for the paused movie or episode. It needs a separate service that runs on your own Mac. Setup: companion/scene-facts/README.md',
      'Bağlantı şifrelidir ve yalnızca Mac geçerli bir sertifika gösterirse kurulur. Sertifika yoksa bu özellik kullanılamaz.': 'The connection is encrypted and made only if the Mac shows a valid certificate. Without one this feature cannot be used.',
      'Sertifikadaki ad': 'Name in the certificate',
      'Kendi CA sertifikan (base64), genel sertifikada boş': 'Your own CA certificate (base64), empty for a public one',
      'Bu, tek bir CA sertifikası değil.': 'This is not a single CA certificate.',
      'Karakter:': 'Characters:',
      'Son 8:': 'Last 8:',
      'Sertifikadaki adı yaz, ör. mac.home.arpa': 'Enter the name in the certificate, such as mac.home.arpa',
      'Mac\'in sertifikası doğrulanamadı. Adı, CA\'yı ve süresini denetle.': 'The Mac\'s certificate couldn\'t be verified. Check the name, the CA and when it expires.',
      'Mac eşleştirilmedi': 'No Mac is paired',
      'Eşleştirilen Mac:': 'Paired Mac:',
      'Mac adresi': 'Mac address',
      'Mac\'te görünen 8 haneli kod': '8-digit code shown on the Mac',
      'Eşleştir': 'Pair',
      'Eşleştiriliyor…': 'Pairing…',
      'Eşleştirildi': 'Paired',
      'Eşleştirmeyi kaldır': 'Remove pairing',
      'Ev ağındaki bir adres yaz, ör. 192.168.1.20': 'Enter an address of your home network, such as 192.168.1.20',
      'Kod yanlış ya da süresi dolmuş.': 'The code is wrong or has expired.',
      'Web araması Mac\'te kapalı. Yalnızca Mac notları kullanılır.': 'Web research is off on the Mac. Only its notes are used.',
      'Bu profil için izinler': 'Permissions for this profile',
      'Web araması': 'Web research',
      'Altyazı satırları': 'Subtitle lines',
      'Sahne görüntüsü': 'Picture of the scene',
      'Görüntü için videoyu bellekte tut': 'Keep video in memory for the picture',
      'Film ya da bölüm oynarken gelen sıkıştırılmış videonun en çok 24 MiB kadarı bu TV\'nin belleğinde kalır, görüntü ondan hazırlanır. Diske yazılmaz. Sarınca, çıkınca ya da izni kapatınca silinir. Bazı MP4 dosyalarında çalışır. Bazı MKV dosyalarında da çalışır. Sarınca görüntü ancak oynatıcı videoyu baştan okumaya başlarsa geri gelir.': 'While a movie or episode plays, up to 24 MiB of the compressed video it receives stays in this TV\'s memory, and the picture is made from it. Nothing is written to storage. It is cleared when you seek, leave or turn this off. Works with some MP4 files. It also works with some MKV files. After a seek, MKV pictures can return only if the player reads the video again from the start.',
      // sol menü
      'Profil': 'Profile',
      'Ara': 'Search',
      'Ana sayfa': 'Home',
      'Filmler': 'Movies',
      'Diziler': 'Series',
      'Canlı TV': 'Live TV',
      'Listem': 'My List',
      'Ayarlar': 'Settings',
      // klavye
      'Boşluk': 'Space',
      'Sil': 'Delete',
      'Temizle': 'Clear',
      // profiller
      'Kim izliyor?': "Who's watching?",
      'Profilleri yönet': 'Manage profiles',
      'Profil ekle': 'Add profile',
      'Profili düzenle': 'Edit profile',
      'Yeni profil': 'New profile',
      'Renk': 'Color',
      'Ad yaz': 'Type a name',
      'Profil için bir ad yaz.': 'Type a name for the profile.',
      'Profil güncellendi': 'Profile updated',
      'Profili sil': 'Delete profile',
      'Evet, sil': 'Yes, delete',
      'Profil silindi': 'Profile deleted',
      'Profil değiştir': 'Switch profile',
      // ana sayfa ve kartlar
      'Dizi': 'Series',
      'Film': 'Movie',
      'İzle': 'Play',
      'Detaylar': 'Details',
      'Listeme eklendi': 'Added to My List',
      'Listemden çıkarıldı': 'Removed from My List',
      'Kaldığın yerden devam et': 'Continue watching',
      'Uzun versiyon': 'Extended version',
      // detay
      'Fragman': 'Trailer',
      'YouTube açılamadı': "Couldn't open YouTube",
      'Ses ve altyazı okunuyor…': 'Reading audio and subtitles…',
      'İnternette altyazı bul': 'Find subtitles online',
      'Geri': 'Back',
      'API anahtarı gerekli': 'An API key is required',
      'Yanıt okunamadı': 'Could not read the server response',
      'İndirilen altyazı': 'Downloaded subtitles',
      'Başka sonuç seç': 'Choose another result',
      'OpenSubtitles anahtarı': 'OpenSubtitles key',
      'Film puanları': 'Movie Ratings',
      "IMDb ve Rotten Tomatoes puanları için omdbapi.com adresinden bir API anahtarı al. Anahtar TV'de saklanır ve film eşleştirmeleri için yalnızca OMDb'ye gönderilir.": 'Get an API key from omdbapi.com for IMDb and Rotten Tomatoes scores. Velvo stores the key on your TV and sends it only to OMDb to look up movies.',
      'OMDb anahtarı kayıtlı': 'OMDb key saved',
      'OMDb anahtarı eklenmedi': 'No OMDb key saved',
      'Anahtarı kaldır': 'Remove key',
      'OpenSubtitles API anahtarını girin.': 'Enter your OpenSubtitles API key.',
      'Kaydet ve ara': 'Save and search',
      'Geçerli bir API anahtarı girin': 'Enter a valid API key',
      'Altyazı aranıyor…': 'Searching for subtitles…',
      'Sürüme uygun altyazıyı seçin.': 'Choose subtitles for this release.',
      'Tam dosya eşleşmesi': 'Exact file match',
      'Eşleşen altyazı bulunamadı': 'No matching subtitles found',
      'Altyazı indiriliyor…': 'Downloading subtitles…',
      'Altyazı indirildi ve kaydedildi': 'Subtitles downloaded and saved',
      'Altyazı açıldı, ancak kaydedilemedi': 'Subtitles loaded. TV storage is full.',
      'Yeniden dene': 'Try again',
      'İndirme adresi geçersiz': 'Invalid download address',
      'Yanıt çok büyük': 'Response too large',
      'Altyazı yok': 'No CC',
      'Gömülü altyazı yok': 'No embedded subtitles',
      'Gömülü altyazı var': 'Embedded subtitles available',
      'Altyazı durumu doğrulanamadı': 'Subtitle availability could not be checked',
      'Oyuncular': 'Cast',
      'Oyuncular:': 'Cast:',
      'Yönetmen': 'Director',
      'Baştan izle': 'Start over',
      'Benzer içerikler': 'More like this',
      'Özel': 'Specials',
      'Bu dizide bölüm bulunamadı': 'No episodes found for this series',
      'Bölümler yükleniyor…': 'Loading episodes…',
      'Dizi bilgisi alınamadı': "Couldn't load the series",
      // listeler
      'Bu kategoride içerik yok.': 'Nothing in this category.',
      'Kategoriler alınamadı': "Couldn't load categories",
      'Kategoriler yükleniyor…': 'Loading categories…',
      'Kategoriler': 'Categories',
      'En yeni filmler': 'Latest movies',
      'En yeni diziler': 'Latest series',
      'Son çıkanlardan seçkiler': 'Top recent picks',
      'Trend filmler': 'Trending movies',
      'Trend diziler': 'Trending series',
      'Türe göre göz at': 'Browse by genre',
      'Daha fazla göster': 'Show more',
      'Tür bulunamadı': 'Genre unavailable',
      'İçerik yüklenemedi': 'Could not load titles',
      'Listen boş. Bir film ya da dizinin detayında kalp düğmesine basarak ekleyebilirsin.': 'Your list is empty. Add a movie or series with the heart button on its detail page.',
      // arama
      'Sesle ara': 'Voice search',
      'TV klavyesi açılınca mikrofon düğmesini basılı tut.': 'Hold the mic button when the TV keyboard opens.',
      'Film, dizi ve kanal adlarında arar.': 'Searches movie, series and channel names.',
      'Film, dizi ve kanal adlarını veya türleri ara.': 'Search movie, series and channel titles, or genres.',
      'Türler': 'Genres',
      'Bazı sonuçlar yüklenemedi.': 'Some results could not be loaded.',
      'Arşiv hazırlanıyor… (ilk aramada birkaç saniye sürer)': 'Preparing the library… (the first search takes a few seconds)',
      'En az 2 harf yaz.': 'Type at least 2 letters.',
      "Kumandayla harfleri seçip OK'a bas.": 'Pick letters with the remote and press OK.',
      // ayarlar
      'Dil ve altyazı': 'Language and subtitles',
      'Altyazı görünümü': 'Subtitle style',
      'IPTV hesabı': 'IPTV account',
      'Hakkında': 'About',
      'Uygulama dili': 'App language',
      'Menülerin dili': 'Language of menus and buttons',
      'Otomatik': 'Automatic',
      'Ana sayfa rafları': 'Home rows',
      "Ana sayfada hangi kategorilerin hangi sırayla görüneceğini seç. Bir rafın üzerinde OK'a basınca taşıyabilir ya da kaldırabilirsin.": 'Choose which categories appear on Home and in what order. Press OK on a row to move or remove it.',
      'OK: düzenle': 'OK: edit',
      'Yukarı taşı': 'Move up',
      'Aşağı taşı': 'Move down',
      'Ana sayfadan kaldır': 'Remove from Home',
      'Varsayılana dön': 'Reset to default',
      'Varsayılan raflar geri yüklendi': 'Default rows restored',
      'Eklenebilir kategoriler': 'Categories you can add',
      'Tercih edilen ses': 'Preferred audio',
      'Önce İngilizce, sonra Hintçe': 'English, then Hindi',
      'Film açılınca bu dil varsa otomatik seçilir': 'Selected automatically when available',
      'Tercih edilen altyazı': 'Preferred subtitles',
      'İngilizce altyazıları otomatik bul': 'Automatically find English subtitles',
      'İngilizce tercih edildiğinde, ses İngilizce olsa bile altyazı açılır. Gerekirse oynatma başladıktan sonra OpenSubtitles kullanılır.': 'Shows preferred English subtitles even with English audio. Uses OpenSubtitles after playback starts if needed.',
      'Önce dosyanın içinde aranır': 'Looked for inside the video file first',
      'Ses altyazı dilindeyse altyazıyı kapat': 'Skip subtitles on matching audio',
      'Dublajlı izlerken altyazı açılmaz': 'Subtitles stay off when you watch dubbed',
      'İzlerken Ses ve Altyazı düğmeleriyle dili her zaman değiştirebilirsin. Sarı tuş sesi, mavi tuş altyazıyı hızlıca değiştirir. Bir dizide yaptığın seçim sonraki bölümlerde de uygulanır.': 'While watching you can always change languages with the Audio and Subtitles buttons. The yellow key switches audio, the blue key switches subtitles. Your choice for a series carries over to its next episodes.',
      'Bu akşam partiye kimler geliyor, biliyor musun?': "Do you know who's coming to the party tonight?",
      'Boyut': 'Size',
      'Yazı rengi': 'Text color',
      'Konum': 'Position',
      'Küçük': 'Small',
      'Normal': 'Normal',
      'Büyük': 'Large',
      'Çok büyük': 'Extra large',
      'Beyaz': 'White',
      'Sarı': 'Yellow',
      'Yeşil': 'Green',
      'Mavi': 'Blue',
      'Gri': 'Gray',
      'Yok': 'None',
      'Yarı saydam': 'Semi-transparent',
      'Siyah kutu': 'Black box',
      'Daha aşağı': 'Lower',
      'Biraz yukarı': 'Slightly higher',
      'Yukarı': 'Higher',
      'Önizleme yaklaşıktır. Ayarlar altyazı açıldığında uygulanır. İzlerken Altyazı düğmesinin penceresinden de boyutu, rengi ve konumu anında değiştirebilirsin.': 'The preview is approximate. Settings apply when subtitles turn on. While watching you can also change size, color and position instantly from the Subtitles button.',
      'İzleme geçmişi, Listem, dil ve altyazı ayarları ile ana sayfa düzeni her profile özeldir.': 'Watch history, My List, language and subtitle settings and the Home layout are separate for each profile.',
      // IPTV hesabı
      'Sunucu': 'Server',
      'Sunucu adresi': 'Server address',
      'Kullanıcı adı': 'Username',
      'Şifre': 'Password',
      'Abonelik': 'Subscription',
      'Bilgi alınıyor…': 'Loading…',
      'Bilgi alınamadı': "Couldn't load",
      'Durum': 'Status',
      'Aktif': 'Active',
      'Aktif · deneme': 'Active · trial',
      'Bitiş tarihi': 'Expires',
      'Süresiz': 'Never',
      'Bağlantı': 'Connections',
      'Hesap bilgilerini düzenle': 'Edit account details',
      'Hesaptan çık': 'Sign out',
      'IPTV hesabından çıkılsın mı?': 'Sign out of the IPTV account?',
      'Evet, çık': 'Yes, sign out',
      "Hesap bilgileri bu TV'deki tüm profillerde ortak kullanılır.": 'Account details are shared by all profiles on this TV.',
      'Uygulama': 'App',
      'Not': 'Note',
      'Kaynak kodu': 'Source code',
      'Lisans': 'License',
      'Bu uygulama içerik sağlamaz; kendi IPTV hesabınla çalışır.': 'This app provides no content; it works with your own IPTV account.',
      'Ücretsiz ve açık kaynaklıdır. Hiçbir kişisel veri toplanmaz; hesap bilgileri yalnızca bu TV\'de saklanır.': 'Free and open source. No personal data is collected; account details are stored only on this TV.',
      // giriş
      'IPTV hesabını düzenle': 'Edit IPTV account',
      'IPTV hesabını bağla': 'Connect your IPTV account',
      'Sağlayıcının verdiği sunucu adresi, kullanıcı adı ve şifre.': 'The server address, username and password from your provider.',
      'http://sunucu:8080': 'http://server:8080',
      'Test et ve kaydet': 'Test and save',
      'Bağlan': 'Connect',
      'Üç alanı da doldur.': 'Fill in all three fields.',
      'Bağlanıyor…': 'Connecting…',
      'Kullanıcı adı veya şifre hatalı.': 'Wrong username or password.',
      'Hesap bilgileri kaydedildi': 'Account details saved',
      'Xtream (sunucu + kullanıcı)': 'Xtream (server + user)',
      'M3U listesi': 'M3U playlist',
      'Sağlayıcının verdiği M3U liste adresi.': 'The M3U playlist address from your provider.',
      'Liste adresi (M3U)': 'Playlist address (M3U)',
      'Liste adresi': 'Playlist address',
      'http://ornek.com/liste.m3u': 'http://example.com/playlist.m3u',
      'Liste adresini yaz.': 'Enter the playlist address.',
      'Listede oynatılabilir bir kayıt bulunamadı.': 'No playable entries found in the playlist.',
      'Bu adres bir M3U listesi değil': "This address isn't an M3U playlist",
      'Tür': 'Type',
      'Diğer': 'Other',
      'Bulunamadı': 'Not found',
      "Bu TV'de gömülü altyazı desteklenmiyor": "This TV doesn't support embedded subtitles",
      // oynatıcı
      'Ses': 'Audio',
      'Altyazı': 'Subtitles',
      'Altyazı kapalı': 'Subtitles off',
      'altyazı kapalı': 'subtitles off',
      'Kapalı': 'Off',
      'Ses bilgisi yok': 'No audio information',
      'Altyazılar okunuyor…': 'Reading subtitles…',
      'Bu dosya türünde altyazı okunamıyor': "Subtitles can't be read from this file type",
      'Urduca': 'Urdu',
      'Altyazılar okunamadı': 'Could not read subtitle tracks. Try reopening this video.',
      'Özel altyazı okunamadı; TV altyazısına geçiliyor': 'Could not load custom subtitles. Switching to TV subtitles.',
      'Bağlantı kesildi. Yeniden bağlanılıyor…': 'Connection lost. Reconnecting…',
      'Bağlantı kesildi. Devam etmek için Oynat tuşuna basın.': 'Connection lost. Press Play to try again.',
      'Altyazı seçilemedi': 'Could not select this subtitle track',
      'Bu içerikte altyazı yok': 'No subtitles in this video',
      'Ayarlar · ◀ ▶ ile değiştir': 'Settings · change with ◀ ▶',
      'Sonraki bölüm': 'Next episode',
      // altyazı zamanlaması
      'Altyazı zamanlaması': 'Subtitle timing',
      'Geç': 'Later',
      'Erken': 'Earlier',
      'Geride': 'Behind',
      'İleride': 'Ahead',
      'Sıfırla': 'Reset',
      'Uygula': 'Keep',
      'Saniye': 'Seconds',
      'sn': 's',
      'Eşzamanlı': 'In sync',
      'Hız': 'Speed',
      'kaydırma yok': 'no shift',
      'Bas: 0,1 sn · Basılı tut: hızlan': 'Tap for 0.1 s · Hold to speed up',
      'Henüz yüklenmedi · Uygula ile yüklenir': 'Not loaded yet · Keep to load it',
      '0–120 sn arası, en çok bir ondalık': 'Enter 0–120 s · 1 decimal',
      'Otomatik eşitle': 'Sync automatically',
      'Eşitlemeyi geri al': 'Undo sync',
      'Zamanlama karşılaştırılıyor…': 'Comparing timing…',
      'Önizleme hazır. Konuşmayla karşılaştır, sonra OK ile uygula.': 'Preview ready. Check it against the dialogue, then press OK to keep it.',
      'Hız düzeltmeli önizleme hazır. Başta, ortada ve sonda konuşmayla karşılaştır, sonra OK ile uygula.': 'Preview ready with a speed correction. Check the dialogue early, midway and late, then press OK to keep it.',
      'Gömülü altyazılarla zaten uyumlu.': 'Already matches the built-in subtitles.',
      'Otomatik eşitleme geri alındı.': 'Automatic sync undone.',
      'Bu videoda karşılaştırılacak gömülü altyazı yok. Elle ayarla.': 'This video has no built-in subtitles to compare with. Adjust by hand.',
      'Bu videonun altyazı kanalları okunamadı. Elle ayarla.': 'The subtitle tracks of this video could not be read. Adjust by hand.',
      'Videonun altyazı kanalları hâlâ okunuyor. Birazdan yeniden dene.': 'Still reading the subtitle tracks of this video. Try again shortly.',
      'Gömülü altyazı var ama zamanlaması okunamıyor. Elle ayarla.': 'There are built-in subtitles, but their timing cannot be read. Adjust by hand.',
      'Gömülü altyazı zamanlaması yüklenmedi. Elle ayarla veya bir gömülü altyazıyı açıp buna geri dön.': 'Built-in subtitle timing is not loaded. Adjust by hand, or turn on a built-in subtitle once and come back.',
      'Karşılaştırmak için çok az altyazı var. Elle ayarla.': 'There are too few captions to compare. Adjust by hand.',
      'Net bir eşleşme bulunamadı. Elle ayarla veya başka bir altyazı dene.': 'No clear match found. Adjust by hand or try another subtitle.',
      'Fark video boyunca değişiyor: başka bir kurgu veya hız olabilir. Başka bir altyazı dene.': 'The difference changes during the video, so it may be another cut or speed. Try another subtitle.',
      'Altyazılardan biri videonun yalnızca bir bölümünü kapsıyor. Elle ayarla veya başka bir altyazı dene.': 'One of the subtitles covers only part of the video. Adjust by hand or try another subtitle.',
      'Fark 120 saniyeden büyük. Başka bir altyazı dene.': 'The difference is over 120 seconds. Try another subtitle.',
      'Gömülü altyazıların zamanlaması birbiriyle çelişiyor. Elle ayarla.': 'The built-in subtitles disagree about the timing. Adjust by hand.',
      'Kullanılamıyor': 'Unavailable',
      'Önce bir altyazı seç.': 'Choose a subtitle track first.',
      'Bu altyazıyı TV çiziyor; Velvo zamanlamasını değiştiremez.': 'The TV draws these subtitles, so Velvo cannot change their timing.',
      'Bağlantı yenilenince ayarlanabilir.': 'Available once the video reconnects.',
      // İngilizce altyazı seçimi
      'Gömülü altyazı zamanlaması bekleniyor…': 'Waiting for built-in subtitle timing…',
      'Altyazı zamanlaması denetleniyor…': 'Checking subtitle timing…',
      'Zamanlaması gömülü altyazılarla eşleşiyor.': 'Timing matches the built-in subtitles.',
      'Gömülü altyazılarla eşleşiyor, ama zamanlaması ayarlanmalı.': 'Matches the built-in subtitles, but needs a timing change.',
      'Daha iyi eşleşen bir altyazı bulundu.': 'Found subtitles that fit better.',
      'Daha iyi eşleşen bir altyazı bulundu. Altyazı menüsünden seçebilirsin.': 'Found subtitles that fit better. Choose them in the Subtitles menu.',
      'Zamanlama önerisi hazır. Altyazı menüsünden deneyebilirsin.': 'A timing suggestion is ready. Try it in the Subtitles menu.',
      'Bu altyazı gömülü altyazıların zamanlamasıyla eşleşmedi.': 'These subtitles do not match the timing of the built-in ones.',
      'Denetlenen altyazıların hiçbiri bu videoya uymadı.': 'None of the subtitles checked fit this video.',
      'Şu anki altyazı hâlâ en iyi eşleşme.': 'The current subtitles are still the best match.',
      'Kayıtlı altyazı hâlâ en iyi eşleşme.': 'The saved subtitles are still the best match.',
      'Zamanlama denetlenemedi: gömülü altyazı zamanlaması henüz yüklenmedi.': 'Timing not checked: built-in subtitle timing has not loaded yet.',
      'Zamanlama denetlenemedi: gömülü altyazılar birbiriyle çelişiyor.': 'Timing not checked: the built-in subtitles disagree.',
      'Zamanlama denetlenemedi: karşılaştırılacak gömülü altyazı zamanlaması yok.': 'Timing not checked: no built-in subtitle timing to compare with.',
      'OpenSubtitles indirme sınırına ulaşıldı. Daha sonra yeniden dene.': 'OpenSubtitles download limit reached. Try again later.',
      'Denetim süresi doldu. Yeniden deneyebilirsin.': 'The check ran out of time. You can try again.',
      "OpenSubtitles'a ulaşılamadı.": 'Could not reach OpenSubtitles.',
      'OpenSubtitles anahtarı kabul edilmedi.': 'OpenSubtitles did not accept the API key.',
      'TV depolaması kullanılamıyor; indirme yapılmadı.': 'TV storage is unavailable, so nothing was downloaded.',
      'Bu video için otomatik indirmeler kullanıldı.': 'The automatic downloads for this video are used up.',
      'Daha iyi eşleşeni kullan': 'Use the better match',
      'Zamanlama önerisini dene': 'Try suggested timing',
      'Hız düzeltmesi': 'Speed change',
      'Denetimi durdur': 'Stop checking',
      'Daha fazla denetle': 'Check more subtitles',
      'Yine de denetle': 'Check anyway',
      'Kayıtlı altyazının numarası bilinmiyor; bu yüzden aynı dosya yeniden indirilebilir.': 'The number of your saved subtitles is unknown, so this may download the same file again.',
      "Velvo'nun bulduğu altyazı": 'Found by Velvo',
      'Altyazılar video oynarken denetlenebilir.': 'Subtitles can be checked while the video plays.',
      'CANLI': 'LIVE',
      'Orijinal': 'Original',
      // diller
      'Türkçe': 'Turkish',
      'İngilizce': 'English',
      'Arapça': 'Arabic',
      'İspanyolca': 'Spanish',
      'Almanca': 'German',
      'Fransızca': 'French',
      'Rusça': 'Russian',
      'İtalyanca': 'Italian',
      'Japonca': 'Japanese',
      'Korece': 'Korean',
      'Portekizce': 'Portuguese',
      'Felemenkçe': 'Dutch',
      'Lehçe': 'Polish',
      'Hintçe': 'Hindi',
      'Çince': 'Chinese',
      'Vietnamca': 'Vietnamese',
      'İsveççe': 'Swedish',
      'Yunanca': 'Greek',
      'İbranice': 'Hebrew',
      'Farsça': 'Persian',
      'Bilinmeyen dil': 'Unknown language'
    }
  };

  // Sayı ya da içerik barındıran kalıplar. Fonksiyonlar eşleşen grupları alır; t() iç içe çeviri yapar.
  var RULES = {
    en: [
      [/^(\d+)\. Sezon · (\d+)\. Bölüm · sıradaki$/, function (m, s, e) { return 'S' + s + ' · E' + e + ' · up next'; }],
      [/^(\d+)\. Sezon · (\d+)\. Bölüm · (.*)$/, function (m, s, e, rest) { return 'S' + s + ' · E' + e + ' · ' + rest; }],
      [/^(\d+)\. Sezon · (\d+)\. Bölüm$/, function (m, s, e) { return 'S' + s + ' · E' + e; }],
      [/^Devam et · (\d+)\. Sezon (\d+)\. Bölüm$/, function (m, s, e) { return 'Continue · S' + s + ' E' + e; }],
      [/^İzle · (\d+)\. Sezon (\d+)\. Bölüm$/, function (m, s, e) { return 'Play · S' + s + ' E' + e; }],
      [/^Devam et · (.+)$/, function (m, t) { return 'Continue · ' + t; }],
      [/^Sıradaki bölüm başlıyor: (\d+)\. Sezon (\d+)\. Bölüm$/, function (m, s, e) { return 'Next episode starting: S' + s + ' E' + e; }],
      [/^Sezon (\d+)$/, function (m, s) { return 'Season ' + s; }],
      [/^Bölüm (\d+)$/, function (m, n) { return 'Episode ' + n; }],
      [/^(\d+) altyazı dili$/, function (m, n) { return n + (n === '1' ? ' subtitle language' : ' subtitle languages'); }],
      [/^(\d+),(\d) sn (geç|erken)$/, function (m, n, d, way) { return n + '.' + d + ' s ' + (way === 'geç' ? 'later' : 'earlier'); }],
      [/^Altyazı zamanlaması denetleniyor… \((\d+)\/(\d+)\)$/, function (m, n, of) { return 'Checking subtitle timing… (' + n + '/' + of + ')'; }],
      [/^En çok (\d+) indirme$/, function (m, n) { return 'Up to ' + n + (n === '1' ? ' download' : ' downloads'); }],
      [/^(\d+) sezon$/, function (m, n) { return n + (n === '1' ? ' season' : ' seasons'); }],
      [/^Kalan (.+)$/, function (m, d) { return dur(d) + ' left'; }],
      [/^(\d+ sa )?\d+ dk$/, function (m) { return dur(m); }],
      [/^(.+) · (\d+ sa \d+ dk|\d+ dk)$/, function (m, a, d) { return a + ' · ' + dur(d); }],
      [/^(\d\d\.\d\d\.\d{4}) · (\d+) gün kaldı$/, function (m, d, n) { return d + ' · ' + n + (n === '1' ? ' day left' : ' days left'); }],
      [/^(\d\d\.\d\d\.\d{4}) · süresi doldu$/, function (m, d) { return d + ' · expired'; }],
      [/^(\d+) \/ (\d+) cihaz kullanımda$/, function (m, a, b) { return a + ' / ' + b + ' devices in use'; }],
      [/^Velvo · sürüm (.+)$/, function (m, v) { return 'Velvo · version ' + v; }],
      [/^İlk (\d+) \/ (\d+) gösteriliyor · tamamı için Ara$/, function (m, a, b) { return 'Showing the first ' + a + ' of ' + b + ' · use Search for the rest'; }],
      [/^"(.*)" için sonuç yok\.$/, function (m, q) { return 'No results for "' + q + '".'; }],
      [/^(Diziler|Filmler|Canlı TV) · (\d+)$/, function (m, g, n) { return t(g) + ' · ' + n; }],
      [/^Ana sayfada · (\d+) raf$/, function (m, n) { return 'On Home · ' + n + (n === '1' ? ' row' : ' rows'); }],
      [/^Bilgi alınamadı: (.*)$/, function (m, e) { return "Couldn't load: " + t(e); }],
      [/^Yüklenemedi: (.*)$/, function (m, e) { return "Couldn't load: " + t(e); }],
      [/^Bağlanamadı: (.*)$/, function (m, e) { return "Couldn't connect: " + t(e); }],
      [/^Video açılamadı \(hata (.+)\)$/, function (m, c) { return "Couldn't play the video (error " + c + ')'; }],
      [/^(.+) profili oluşturuldu$/, function (m, n) { return 'Profile ' + n + ' created'; }],
      [/^(.+) silinsin mi\? İzleme geçmişi ve listesi de silinir\.$/, function (m, n) { return 'Delete ' + n + '? Their watch history and list will be deleted too.'; }],
      [/^(.+) ana sayfaya eklendi$/, function (m, n) { return n + ' added to Home'; }],
      [/^(.+) kaldırıldı$/, function (m, n) { return n + ' removed'; }],
      [/^Son seçimin: (.+)$/, function (m, rest) { return 'Your last choice: ' + rest.split(' · ').map(t).join(' · '); }],
      [/^(.+) altyazı açıldı$/, function (m, l) { return t(l) + ' subtitles on'; }],
      [/^(.+) · işitme engelliler için$/, function (m, l) { return t(l) + ' · SDH'; }],
      [/^(.+) · zorunlu$/, function (m, l) { return t(l) + ' · forced'; }],
      [/^(.+) · (.+) (ses|altyazı)$/, function (m, a, l, k) { return t(a) + ' · ' + t(l + ' ' + k); }],
      [/^(.+) ses$/, function (m, l) { return t(l) + ' audio'; }],
      [/^(.+) altyazı$/, function (m, l) { return t(l) + ' subtitles'; }]
    ]
  };

  function dur(s) { return String(s).replace(/(\d+) sa/, '$1 h').replace(/(\d+) dk/, '$1 min'); }

  A.UI_LANGS = [['auto', 'Otomatik'], ['tr', 'Türkçe'], ['en', 'English']];
  A.lang = 'tr';

  // Bir metni seçili dile çevirir (bulunamazsa olduğu gibi döner)
  function t(s) {
    if (A.lang === 'tr' || s == null) return s;
    var str = String(s), key = str.trim();
    if (!key) return str;
    var d = DICT[A.lang] || {}, lead = str.slice(0, str.indexOf(key)), trail = str.slice(str.indexOf(key) + key.length);
    if (d.hasOwnProperty(key)) return lead + d[key] + trail;
    var rules = RULES[A.lang] || [];
    for (var i = 0; i < rules.length; i++) {
      var m = rules[i][0].exec(key);
      if (m) return lead + rules[i][1].apply(null, m) + trail;
    }
    return str;
  }
  A.t = t;

  A.detectLang = function () {
    var l = String(navigator.language || '').toLowerCase();
    return l.indexOf('tr') === 0 ? 'tr' : 'en';
  };

  A.applyLang = function () {
    var p = (A.prefs && A.prefs.uiLang) || 'auto';
    A.lang = p === 'auto' ? A.detectLang() : p;
    if (!DICT[A.lang] && A.lang !== 'tr') A.lang = 'en';
    document.documentElement.lang = A.lang;
  };

  // ---- ekrana eklenen metinleri otomatik çevir
  function skip(node) {
    for (var e = node.parentNode; e && e !== document; e = e.parentNode) {
      if (e.classList && e.classList.contains('nt')) return true;
      if (e.tagName === 'SCRIPT' || e.tagName === 'STYLE') return true;
    }
    return false;
  }
  function textNode(n) {
    if (n._tv === n.nodeValue || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(n.nodeValue) || skip(n)) return;
    var v = t(n.nodeValue);
    if (v !== n.nodeValue) n.nodeValue = v;
    n._tv = n.nodeValue;
  }
  function tree(root) {
    if (A.lang === 'tr') return;
    if (root.nodeType === 3) { textNode(root); return; }
    if (root.nodeType !== 1) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false), list = [], n;
    while ((n = w.nextNode())) list.push(n);
    list.forEach(textNode);
    var ph = root.querySelectorAll ? root.querySelectorAll('[placeholder]') : [];
    for (var i = 0; i < ph.length; i++) ph[i].setAttribute('placeholder', t(ph[i].getAttribute('placeholder')));
  }
  A.translateTree = tree;

  if (window.MutationObserver) {
    new MutationObserver(function (muts) {
      if (A.lang === 'tr') return;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'characterData') textNode(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) tree(m.addedNodes[j]);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  A.applyLang();
}(App));
